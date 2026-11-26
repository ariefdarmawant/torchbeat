import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'public', 'audio')
const prompts = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'prompts.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
const seconds = (file) =>
  Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(dir, file)], { encoding: 'utf8' }).stdout)

test('manifest declares 94 BPM and an 8-bar loop', () => {
  assert.equal(manifest.bpm, 94)
  assert.equal(manifest.music.loopStart, 0)
  assert.ok(Math.abs(manifest.music.loopEnd - (8 * 4 * 60) / 94) < 0.001)
})

test('music file exists and matches loopEnd within 0.05 s', () => {
  assert.ok(existsSync(join(dir, manifest.music.file)))
  assert.ok(Math.abs(seconds(manifest.music.file) - manifest.music.loopEnd) <= 0.05)
})

for (const [name, e] of Object.entries(manifest.sfx)) {
  test(`sfx ${name}: file exists and is short`, () => {
    assert.ok(existsSync(join(dir, e.file)))
    assert.ok(e.gain > 0 && e.gain <= 1)
    assert.ok(seconds(e.file) < (name === 'fall' ? 1.6 : 1.2))
  })
}

test('sfx names equal prompts.json and each file is declared', () => {
  assert.deepEqual(Object.keys(manifest.sfx).sort(), prompts.sfx.map((x) => x.name).sort())
  for (const [name, e] of Object.entries(manifest.sfx)) assert.equal(e.file, `${name}.mp3`)
})

test('at least 12 sfx are 0.65 s or shorter', () => {
  const short = Object.values(manifest.sfx).filter((e) => seconds(e.file) <= 0.65)
  assert.ok(short.length >= 12, `only ${short.length} short`)
})

test('credits are shipped', () => {
  assert.match(manifest.credits, /ElevenLabs/)
  const txt = readFileSync(join(dir, 'CREDITS.txt'), 'utf8')
  assert.match(txt, /ElevenLabs/)
  for (const e of Object.values(manifest.sfx)) assert.ok(txt.includes(e.file))
  assert.ok(txt.includes(manifest.music.file))
})
