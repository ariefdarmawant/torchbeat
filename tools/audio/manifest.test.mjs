import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'public', 'audio')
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
    assert.ok(e.gain > 0)
    assert.ok(seconds(e.file) < (name === 'fall' ? 1.6 : 1.2))
  })
}

test('all sixteen sfx are present', () => {
  assert.equal(Object.keys(manifest.sfx).length, 16)
})
