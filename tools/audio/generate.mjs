#!/usr/bin/env node
// Generates Torchbeat's sound effects and music loop with ElevenLabs, then
// trims, loudness-normalizes and loops them with ffmpeg. Needs ELEVENLABS_API_KEY
// in the environment (node --env-file=...). Generates only missing files unless
// `--force <name>` (repeatable) is given. --force re-bills the API (new take) unless
// --reuse-raw is also passed, which reprocesses the cached raw in tools/audio/.raw.
// Manifest sfx gain = 10^((target_lufs + offset_db - fileLUFS)/20), capped at 1.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const OUT = join(here, '..', '..', 'web', 'public', 'audio')
const RAW = join(here, '.raw')
const cfg = JSON.parse(readFileSync(join(here, 'prompts.json'), 'utf8'))
const BPM = cfg.bpm
const LOOP_SECONDS = (cfg.bars * 4 * 60) / BPM
const XFADE = 0.08
const SFX_LUFS = -16
const MUSIC_LUFS = -20
const PEAK_DB = -1

const KEY = process.env.ELEVENLABS_API_KEY
const redact = (s) => (KEY ? String(s).split(KEY).join('[redacted]') : String(s))
const args = process.argv.slice(2)
const forced = new Set()
let keepRaw = false
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--force') forced.add(args[++i])
  else if (args[i] === '--reuse-raw') keepRaw = true
}
const known = new Set([cfg.music.name, ...cfg.sfx.map((x) => x.name)])
for (const f of forced) {
  if (!known.has(f)) { console.error(`unknown --force name: ${f ?? '(missing)'}; known: ${[...known].join(', ')}`); process.exit(2) }
}
const wanted = (name, file) => forced.has(name) || !existsSync(file)

const cleanEnv = { ...process.env }
delete cleanEnv.ELEVENLABS_API_KEY
const sp = (cmd, a, o = {}) => spawnSync(cmd, a, { env: cleanEnv, ...o })

function run(cmd, a) {
  const r = sp(cmd, a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`${cmd} failed: ${redact(r.stderr).slice(-600)}`)
  return r
}

async function api(path, body, tries = 3) {
  if (!KEY) throw new Error('ELEVENLABS_API_KEY is not set; run with node --env-file=<env file>')
  for (let n = 1; ; n++) {
    try {
      const res = await fetch(`https://api.elevenlabs.io${path}`, {
        method: 'POST',
        headers: { 'xi-api-key': KEY, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
      })
      if (res.ok) return Buffer.from(await res.arrayBuffer())
      const text = redact(await res.text()).slice(0, 400)
      if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(`HTTP ${res.status}: ${text}`), { fatal: true })
      throw new Error(`HTTP ${res.status}: ${text}`)
    } catch (e) {
      if (e.fatal || n >= tries) throw new Error(redact(e.message))
      await new Promise((r) => setTimeout(r, 1000 * 2 ** n))
    }
  }
}

function measure(file) {
  const r = sp('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' })
  const s = r.stderr
  const sum = s.slice(s.lastIndexOf('Summary:'))
  const lufs = Number((/I:\s+(-?[\d.]+|-inf)\s+LUFS/.exec(sum) || [])[1])
  const peak = Number((/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/.exec(sum) || [])[1])
  return { lufs, peak }
}

function duration(file) {
  return Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).stdout)
}

const stats = {}

async function makeSfx(s) {
  const out = join(OUT, `${s.name}.mp3`)
  const raw = join(RAW, `${s.name}.mp3`)
  if (!(keepRaw && existsSync(raw))) {
    const buf = await api('/v1/sound-generation?output_format=mp3_44100_128', {
      text: s.prompt, duration_seconds: s.duration, prompt_influence: s.prompt_influence,
    })
    writeFileSync(raw, buf)
  }
  const max = s.max ?? 0.58
  const tmp = join(RAW, `${s.name}.trim.wav`)
  // Strip leading silence so the transient sits at 0 ms, then cap the length with a short tail fade.
  run('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-ac', '1', '-af',
    `silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0,atrim=0:${max},afade=t=out:st=${(max - 0.05).toFixed(3)}:d=0.05`, tmp])
  const dur = duration(tmp)
  const m = measure(tmp)
  // Bring the file to about -16 LUFS, then squash transients under a -1 dBFS limiter,
  // pushing harder (up to +18 dB) for peaky sounds until they reach -17 LUFS. Per-sound
  // balance is then set by the manifest gain, never above 1.
  if (m.peak < -60) throw new Error(`${s.name}: generated audio is silent`)
  const base = Number.isFinite(m.lufs) ? SFX_LUFS - m.lufs : PEAK_DB - m.peak
  let best
  for (let boost = 0; boost <= 18; boost += 1.5) {
    run('ffmpeg', ['-y', '-v', 'error', '-i', tmp, '-af',
      `volume=${(base + boost).toFixed(2)}dB,alimiter=limit=0.79:attack=2:release=40:level=false`, '-ar', '44100', '-ac', '1', '-b:a', '128k', out])
    best = measure(out)
    if (best.lufs >= SFX_LUFS - 1) break
  }
  const mode = 'to -16 LUFS, limiter -2 dBFS (MP3 overshoot stays under -1)'
  stats[s.name] = { seconds: +duration(out).toFixed(3), mode, lufs: best.lufs, peak: best.peak }
}

// ---- music: tempo / downbeat analysis in plain JS over a decoded low band ----
const SR = 8000
function decodeLow(file) {
  const r = sp('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-af', 'lowpass=f=140', '-f', 'f32le', '-'],
    { maxBuffer: 256 * 1024 * 1024 })
  if (r.status !== 0) throw new Error('decode failed')
  return new Float32Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.byteLength / 4))
}

// Onset strength at 200 Hz: energy-rise of the low band.
function onsetEnv(x) {
  const hop = SR / 200
  const n = Math.floor(x.length / hop)
  const e = new Float64Array(n)
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < hop; j++) s += x[i * hop + j] ** 2; e[i] = Math.sqrt(s / hop) }
  const o = new Float64Array(n)
  for (let i = 1; i < n; i++) o[i] = Math.max(0, e[i] - e[i - 1])
  return { o, e, rate: 200 }
}

// Best comb score over bpm candidates; returns {bpm, phase(s), score, score at 94}.
function analyzeTempo(file) {
  const { o, e, rate } = onsetEnv(decodeLow(file))
  const sec = o.length / rate
  const score = (bpm, withPhase) => {
    const period = (60 / bpm) * rate
    let best = -1, bestPhase = 0
    const steps = Math.round(period)
    for (let p = 0; p < steps; p++) {
      let s = 0, k = 0
      for (let t = p; t < o.length - 2; t += period, k++) {
        const i = Math.round(t)
        s += Math.max(o[i], o[i + 1] ?? 0, o[i - 1] ?? 0)
      }
      s /= k
      if (s > best) { best = s; bestPhase = p / rate }
    }
    return withPhase ? { best, bestPhase } : best
  }
  let top = { bpm: 0, best: -1, bestPhase: 0 }
  for (let bpm = 80; bpm <= 110; bpm += 0.1) {
    const r = score(bpm, true)
    if (r.best > top.best) top = { bpm, ...r }
  }
  return { bpm: +top.bpm.toFixed(1), score: top.best, phase: top.bestPhase, seconds: sec, o, e, rate, score94: score(BPM) }
}

// Among the 4 beats of a bar, the one with the most low energy is taken as the downbeat.
function pickDownbeat(a, bpm, phase, needLen) {
  const beat = 60 / bpm
  const energy = [0, 0, 0, 0]
  const cnt = [0, 0, 0, 0]
  for (let k = 0; phase + k * beat + 0.05 < a.seconds; k++) {
    const i = Math.round((phase + k * beat) * a.rate)
    let s = 0
    for (let j = 0; j < 20 && i + j < a.e.length; j++) s += a.e[i + j]
    energy[k % 4] += s; cnt[k % 4]++
  }
  const avg = energy.map((v, i) => v / Math.max(1, cnt[i]))
  const slot = avg.indexOf(Math.max(...avg))
  let t = phase + slot * beat
  while (t - beat * 4 >= 0) t -= beat * 4
  // Prefer the earliest downbeat that leaves room for the loop plus the crossfade.
  if (t + needLen > a.seconds) throw new Error(`music: not enough audio after first downbeat (${t.toFixed(2)} s of ${a.seconds.toFixed(2)} s)`)
  return { start: t, slot, avg }
}

async function makeMusic() {
  const m = cfg.music
  const out = join(OUT, `${m.name}.mp3`)
  const raw = join(RAW, `${m.name}.mp3`)
  if (!(keepRaw && existsSync(raw))) {
    const body = { prompt: m.prompt, music_length_ms: m.generate_ms, force_instrumental: true, model_id: 'music_v1' }
    writeFileSync(raw, await api('/v1/music?output_format=mp3_44100_128', body))
  }
  let a = analyzeTempo(raw)
  const info = { measuredBpm: a.bpm, combScore: +a.score.toFixed(5), combScoreAt94: +a.score94.toFixed(5) }
  // Time-stretch to exactly 94 BPM when the take is close (pitch-preserving atempo).
  let src = raw
  const factor = BPM / a.bpm
  if (Math.abs(factor - 1) > 0.001) {
    if (Math.abs(factor - 1) > 0.06) throw new Error(`music: take is ${a.bpm} BPM, too far from ${BPM}; regenerate with --force ${m.name}`)
    src = join(RAW, `${m.name}.stretched.wav`)
    run('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-af', `atempo=${factor.toFixed(5)}`, src])
    a = analyzeTempo(src)
    info.stretch = +factor.toFixed(5)
    info.bpmAfterStretch = a.bpm
  }
  const need = LOOP_SECONDS + XFADE
  const d = pickDownbeat(a, BPM, a.phase, need)
  info.downbeatStart = +d.start.toFixed(3)
  info.beatSlotLowEnergy = d.avg.map((v) => +v.toFixed(4))
  const seg = join(RAW, `${m.name}.seg.wav`)
  const L = LOOP_SECONDS.toFixed(6)
  // out = acrossfade(tail, body): tail = seg[L, L+X] flows into body = seg[0, L]; result is exactly L long and loops cleanly.
  run('ffmpeg', ['-y', '-v', 'error', '-ss', d.start.toFixed(6), '-i', src, '-t', need.toFixed(6), seg])
  const loop = join(RAW, `${m.name}.loop.wav`)
  run('ffmpeg', ['-y', '-v', 'error', '-i', seg, '-filter_complex',
    `[0:a]atrim=start=${L},asetpts=PTS-STARTPTS[t];[0:a]atrim=0:${L},asetpts=PTS-STARTPTS[b];[t][b]acrossfade=d=${XFADE}:c1=qsin:c2=qsin,atrim=0:${L}`, loop])
  const mm = measure(loop)
  let gainDb = MUSIC_LUFS - mm.lufs
  if (mm.peak + gainDb > -1) gainDb = -1 - mm.peak
  run('ffmpeg', ['-y', '-v', 'error', '-i', loop, '-af', `volume=${gainDb.toFixed(2)}dB`, '-ar', '44100', '-b:a', '128k', out])
  const f = measure(out)
  // Re-analyze the final file to report beat alignment evidence.
  const fin = analyzeTempo(out)
  info.finalBpm = fin.bpm
  info.finalFirstBeatOffsetMs = +((fin.phase % (60 / BPM)) * 1000).toFixed(0)
  stats[m.name] = { seconds: +duration(out).toFixed(3), lufs: f.lufs, peak: f.peak, ...info }
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  mkdirSync(RAW, { recursive: true })
  for (const s of cfg.sfx) {
    if (!wanted(s.name, join(OUT, `${s.name}.mp3`))) continue
    console.log(`sfx ${s.name}`)
    await makeSfx(s)
  }
  if (wanted(cfg.music.name, join(OUT, `${cfg.music.name}.mp3`))) {
    console.log('music')
    await makeMusic()
  }
  const manifest = {
    bpm: BPM,
    music: { file: `${cfg.music.name}.mp3`, loopStart: 0, loopEnd: +LOOP_SECONDS.toFixed(3), gain: cfg.music.gain },
    sfx: Object.fromEntries(cfg.sfx.map((s) => {
      const lufs = measure(join(OUT, `${s.name}.mp3`)).lufs
      const gain = Math.min(1, 10 ** ((cfg.target_lufs + s.offset_db - lufs) / 20))
      return [s.name, { file: `${s.name}.mp3`, gain: +gain.toFixed(3) }]
    })),
    credits: cfg.credits,
  }
  const lines = [cfg.credits, '', 'Files (web/public/audio):', `  ${cfg.music.name}.mp3 (music loop, ${BPM} BPM)`, ...cfg.sfx.map((x) => `  ${x.name}.mp3`), '']
  writeFileSync(join(OUT, 'CREDITS.txt'), lines.join('\n'))
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log(JSON.stringify(stats, null, 2))
}

main().catch((e) => { console.error(redact(e.message)); process.exit(1) })
