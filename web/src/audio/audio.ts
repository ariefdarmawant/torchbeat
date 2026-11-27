// WebAudio: a sample-accurate music loop, event sound effects, a small synth
// for UI blips, and the heard-time clock the beat locks to.
//
// The AudioContext is created (suspended) and every file decoded at boot, so
// the first key only has to resume it: creating a context costs ~90 ms of main
// thread on a cold start, which would hitch the first step and bunch keys.

import type { TimeSource } from '../game/clock';
import { TrapKit, type TrapCue } from './traps';

export interface Manifest {
  bpm: number;
  music: { file: string; loopStart: number; loopEnd: number; gain: number };
  sfx: Record<string, { file: string; gain: number }>;
}

/**
 * The sound effects the game plays. Only these are downloaded: the manifest
 * (written by tools/audio from its prompts) may list more.
 */
export const SFX = [
  'step', 'bump', 'dash', 'shove', 'hit', 'kill', 'hurt', 'fall', 'arrow',
  'gate', 'crumble', 'chest', 'clear_stamp', 'verified_stamp',
] as const;

export type Sfx = (typeof SFX)[number];

/** The sound-effect files to download: the manifest's entries for SFX. */
export function sfxFiles(m: Manifest): string[] {
  return SFX.flatMap((n) => (m.sfx[n] ? [m.sfx[n].file] : []));
}

const MUTE_KEY = 'torchbeat.muted';

/** One reading of the audio output clock. */
export interface AudioClockSample {
  running: boolean;
  /** getOutputTimestamp(): context time (s) of the sample leaving the speakers, and when (perf ms); 0 when unknown. */
  contextTime: number;
  performanceTime: number;
  currentTime: number;
  /** Output plus base latency (s). */
  latency: number;
}

/** Longest stretch (ms) heard time may be extrapolated past the last output timestamp. */
export const MAX_EXTRAPOLATE_MS = 50;

/**
 * Heard time now, in ms of context time. While running, the last output
 * timestamp is extrapolated with performance time, capped so a stale timestamp
 * cannot run ahead. While suspended there is no extrapolation: Chromium keeps
 * returning the last timestamp, and extrapolating it would count the pause as
 * elapsed music time.
 */
export function heardNow(s: AudioClockSample, perfNow: number): number {
  if (s.performanceTime > 0) {
    const ext = s.running ? Math.min(MAX_EXTRAPOLATE_MS, Math.max(0, perfNow - s.performanceTime)) : 0;
    return s.contextTime * 1000 + ext;
  }
  return (s.currentTime - s.latency) * 1000;
}

const RESUME_TIMEOUT_MS = 500;
const MASTER = 0.8;
/**
 * The trap voices' bus. With the kit's levels, a voice at full gain sits 8 to
 * 11 dB (K-weighted, 50 ms) under the music's median level, and far under the
 * hero's sounds (measured on an offline render of Spike Waltz and The
 * Crumbling Bridge).
 */
export const TRAP_BUS = 0.25;
/** One voice is never scheduled twice closer than this (s): cues clamped to now in one long frame do not stack. */
const TRAP_MIN_GAP_S = 0.05;
/** How long (s) a started sound stays on the schedule list for that check. */
const SCHEDULE_KEEP_S = 0.2;

const LIMIT_DB = -3;
const LIMIT_RATIO = 20;

/**
 * The master bus limiter, into dest: fast, hard and just under full scale, so
 * stacked sounds never clip. A DynamicsCompressorNode adds a fixed makeup gain
 * (Web Audio spec: 0.6 x the gain its curve takes off a full-scale signal,
 * about +1.7 dB here); a trim after it takes that back, so everything under the
 * threshold plays as loud as without the limiter. Returns the limiter's input.
 */
export function limitInto(ctx: BaseAudioContext, dest: AudioNode): AudioNode {
  const l = ctx.createDynamicsCompressor();
  l.threshold.value = LIMIT_DB;
  l.knee.value = 0;
  l.ratio.value = LIMIT_RATIO;
  l.attack.value = 0.001;
  l.release.value = 0.05;
  const trim = ctx.createGain();
  const makeupDb = -0.6 * LIMIT_DB * (1 - 1 / LIMIT_RATIO);
  trim.gain.value = Math.pow(10, -makeupDb / 20);
  l.connect(trim).connect(dest);
  return l;
}

/** A sound on the schedule: its start (context s) and sources, kept until shortly after it starts. */
interface Scheduled {
  key: string;
  t: number;
  nodes: AudioScheduledSourceNode[];
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private music: AudioBufferSourceNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private decoded: Promise<void> = Promise.resolve();
  private lastHeard = 0;
  private kit: TrapKit | null = null;
  /** Trap voices and sound effects scheduled through trapAt and sfxAt, recent and ahead. */
  private scheduled: Scheduled[] = [];
  muted = false;

  private constructor(readonly manifest: Manifest) {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      // storage blocked: default to sound on
    }
  }

  /** Loads the manifest, creates the (suspended) context and starts decoding every file. */
  static async load(base: string): Promise<AudioEngine> {
    const res = await fetch(`${base}audio/manifest.json`);
    if (!res.ok) throw new Error(`audio manifest: HTTP ${res.status}`);
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const a = AudioEngine.create((await res.json()) as Manifest, AC ? new AC({ latencyHint: 'interactive' }) : null);
    const ctx = a.ctx;
    if (!ctx) return a;
    const files = [a.manifest.music.file, ...sfxFiles(a.manifest)];
    a.decoded = Promise.all(
      files.map(async (f) => {
        try {
          const r = await fetch(`${base}audio/${f}`);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          a.buffers.set(f, await ctx.decodeAudioData(await r.arrayBuffer()));
        } catch (e) {
          console.warn(`audio: could not load ${f}`, e);
        }
      }),
    ).then(() => undefined);
    return a;
  }

  /** An engine on ctx (null: no Web Audio, every call is a no-op): the master and trap buses, no files yet. */
  static create(manifest: Manifest, ctx: AudioContext | null): AudioEngine {
    const a = new AudioEngine(manifest);
    if (!ctx) return a;
    a.ctx = ctx;
    a.master = ctx.createGain();
    a.master.gain.value = a.muted ? 0 : MASTER;
    a.master.connect(limitInto(ctx, ctx.destination));
    const traps = ctx.createGain();
    traps.gain.value = TRAP_BUS;
    traps.connect(a.master);
    a.kit = new TrapKit(ctx, traps);
    return a;
  }

  /**
   * The beat: a 16th note at the manifest's BPM (159.57 ms at 94 BPM, the
   * nominal 160 ms). The decoded loop is exactly 128 of them, so the clock and
   * the music never drift apart.
   */
  get beatMs(): number {
    return 60000 / this.manifest.bpm / 4;
  }

  /** Resumes the context. Call from a key handler. Resolves when every file is decoded. */
  unlock(): Promise<void> {
    void this.resume();
    return this.decoded;
  }

  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  /** The output clock is actually advancing (a just-resumed context reports zeros for a while). */
  get clockReady(): boolean {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || ctx.currentTime <= 0) return false;
    return typeof ctx.getOutputTimestamp !== 'function' || (ctx.getOutputTimestamp().performanceTime ?? 0) > 0;
  }

  get hasMusic(): boolean {
    return this.buffers.has(this.manifest.music.file);
  }

  private sample(): AudioClockSample | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
    return {
      running: ctx.state === 'running',
      contextTime: ts?.contextTime ?? 0,
      performanceTime: ts?.performanceTime ?? 0,
      currentTime: ctx.currentTime,
      latency: (ctx.outputLatency || 0) + (ctx.baseLatency || 0),
    };
  }

  /**
   * Maps a performance time (possibly in the future) to heard time, for
   * scheduling. Only meaningful while the context runs (see clockReady).
   */
  heardAt(perfMs: number): number {
    const s = this.sample();
    if (!s) return 0;
    if (s.performanceTime > 0) return s.contextTime * 1000 + (perfMs - s.performanceTime);
    return (s.currentTime - s.latency) * 1000 + (perfMs - performance.now());
  }

  /** A TimeSource on heard time, for Clock.lockTo. Monotonic, frozen while suspended. */
  timeSource(): TimeSource {
    return {
      now: () => {
        const s = this.sample();
        if (!s) return this.lastHeard;
        const t = heardNow(s, performance.now());
        if (t > this.lastHeard) this.lastHeard = t;
        return this.lastHeard;
      },
    };
  }

  /** Context time (s) by which a sound must be scheduled to be heard on time. */
  get scheduleHorizon(): number {
    return (this.ctx?.currentTime ?? 0) + 0.03;
  }

  /** Starts the loop so its first sample is heard at heard-time atMs. Restarts if playing. */
  startMusic(atMs: number): void {
    const ctx = this.ctx;
    const buf = this.buffers.get(this.manifest.music.file);
    if (!ctx || !buf || !this.master) return;
    this.stopMusic();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = this.manifest.music.loopStart;
    src.loopEnd = Math.min(this.manifest.music.loopEnd, buf.duration);
    const g = ctx.createGain();
    g.gain.value = this.manifest.music.gain;
    src.connect(g).connect(this.master);
    src.start(Math.max(ctx.currentTime, atMs / 1000), this.manifest.music.loopStart);
    this.music = src;
  }

  stopMusic(): void {
    try {
      this.music?.stop();
    } catch {
      // never started
    }
    this.music = null;
  }

  play(name: Sfx, gainScale = 1, delayS = 0): void {
    const ctx = this.ctx;
    const info = this.manifest.sfx[name];
    if (!ctx || !info || !this.master || ctx.state !== 'running') return;
    const buf = this.buffers.get(info.file);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = info.gain * gainScale;
    src.connect(g).connect(this.master);
    src.start(ctx.currentTime + delayS);
  }

  /** The context clock now, in ms (0 without one): the clock trapAt and sfxAt take. */
  get nowMs(): number {
    return (this.ctx?.currentTime ?? 0) * 1000;
  }

  /**
   * Schedules trap voices to be heard at heard-time atMs (context ms), or now
   * if that has passed. Nothing while muted or before the context runs. A voice
   * already on the schedule within TRAP_MIN_GAP_S is skipped, so cues clamped
   * to now in one long frame sound each voice once.
   */
  trapAt(cues: readonly TrapCue[], atMs: number): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.kit || this.muted || ctx.state !== 'running') return false;
    const t = Math.max(ctx.currentTime, atMs / 1000);
    this.prune(ctx.currentTime);
    for (const c of cues) {
      if (this.scheduled.some((e) => e.key === c.voice && Math.abs(e.t - t) < TRAP_MIN_GAP_S)) continue;
      this.scheduled.push({ key: c.voice, t, nodes: this.kit.play(c.voice, c.gain, t) });
    }
    return true;
  }

  /** A sound effect heard at heard-time atMs (context ms), or now if that has passed; cancelAhead can stop it. */
  sfxAt(name: Sfx, atMs: number): boolean {
    const ctx = this.ctx;
    const info = this.manifest.sfx[name];
    if (!ctx || !info || !this.master || ctx.state !== 'running') return false;
    const buf = this.buffers.get(info.file);
    if (!buf) return false;
    const t = Math.max(ctx.currentTime, atMs / 1000);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = info.gain;
    src.connect(g).connect(this.master);
    src.start(t);
    this.prune(ctx.currentTime);
    this.scheduled.push({ key: name, t, nodes: [src] });
    return true;
  }

  /** Stops every trap voice and sound effect scheduled ahead that has not started yet. */
  cancelAhead(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    this.scheduled = this.scheduled.filter((e) => {
      if (e.t <= now) return true;
      for (const n of e.nodes) {
        try {
          n.stop();
        } catch {
          // already stopped
        }
        n.disconnect();
      }
      return false;
    });
  }

  private prune(now: number): void {
    this.scheduled = this.scheduled.filter((e) => e.t > now - SCHEDULE_KEEP_S);
  }

  /** A short square-wave blip for UI (menu select, stars). */
  blip(freq = 660, durS = 0.06, delayS = 0, gain = 0.12): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return;
    const t = ctx.currentTime + delayS;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 1.5, t + durS);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + durS);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + durS + 0.02);
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      // not persisted
    }
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : MASTER, this.ctx.currentTime, 0.02);
    return this.muted;
  }

  suspend(): void {
    this.ctx?.suspend().catch(() => {
      // closed or never started: nothing to pause
    });
  }

  /** Resumes the context; resolves once it runs, or after a timeout (the caller then falls back). */
  resume(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve();
    return Promise.race([
      ctx.resume().catch(() => undefined),
      new Promise<void>((r) => setTimeout(r, RESUME_TIMEOUT_MS)),
    ]).then(() => undefined);
  }
}
