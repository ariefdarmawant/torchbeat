// Contract tests for the sprite atlas. Run: node --test tools/art/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decodePNG } from './png.mjs';
import { PALETTE, TRANSPARENT, hexToRgb } from './palette.mjs';
import { buildAtlas } from './build.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const atlasJson = JSON.parse(readFileSync(root + 'web/src/render/atlas.json', 'utf8'));
const atlasPng = decodePNG(readFileSync(root + 'web/public/atlas.png'));
const spritesJson = JSON.parse(readFileSync(root + 'tools/art/out/sprites.json', 'utf8'));

// The renderer depends on exactly these names.
const SKINS = ['ember', 'ash', 'moss', 'gold'];
const HERO_POSES = ['idle0', 'idle1', 'step0', 'step1', 'dash', 'hurt'];
const range = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const REQUIRED = [
  ...SKINS.flatMap((s) => HERO_POSES.map((p) => `hero_${s}_${p}`)),
  'slime_idle0', 'slime_idle1', 'slime_squash', 'slime_hit',
  'archer_idle', 'archer_aim_h', 'archer_aim_v', 'archer_fire', 'archer_hit',
  'brute_idle', 'brute_windup', 'brute_strike', 'brute_hit',
  'gargoyle_idle', 'gargoyle_glow',
  ...range('floor', 4), ...range('wall', 3), 'wall_top', 'pit', 'pit_edge',
  'spikes_down', 'spikes_rattle', 'spikes_up', 'crumble0', 'crumble1',
  'plate_up', 'plate_down', 'gate_closed', 'gate_open', 'chest_closed', 'chest_open',
  'exit_closed', 'exit_open', 'start', ...range('torch', 3),
  'arrow_h', 'arrow_v', 'fireball0', 'fireball1', ...range('dust', 3), ...range('spark', 3),
  'aim_dot', 'target_glow',
  'heart_full', 'heart_empty', 'dash_pip', 'star', 'star_empty',
  'relic_featherboots', 'relic_ironheart',
];
const REQUIRED_ANIMS = [
  ...SKINS.flatMap((s) => [`hero_${s}_idle`, `hero_${s}_step`]),
  'slime_idle', 'torch', 'fireball', 'dust', 'spark',
];

const paletteRgb = new Set(Object.values(PALETTE).map((hex) => hexToRgb(hex).join(',')));

test('atlas.json declares 16px frames', () => {
  assert.equal(atlasJson.size, 16);
});

test('every required frame exists, is 16x16 and lies inside the PNG', () => {
  for (const name of REQUIRED) {
    const f = atlasJson.frames[name];
    assert.ok(f, `missing frame ${name}`);
    assert.equal(f.w, 16, `${name} width`);
    assert.equal(f.h, 16, `${name} height`);
    assert.ok(Number.isInteger(f.x) && Number.isInteger(f.y) && f.x >= 0 && f.y >= 0, `${name} origin`);
    assert.ok(f.x + f.w <= atlasPng.width && f.y + f.h <= atlasPng.height, `${name} out of PNG bounds`);
  }
});

test('frames do not overlap', () => {
  const seen = new Map();
  for (const [name, f] of Object.entries(atlasJson.frames)) {
    for (let y = f.y; y < f.y + f.h; y++) {
      for (let x = f.x; x < f.x + f.w; x++) {
        const k = y * atlasPng.width + x;
        assert.ok(!seen.has(k), `${name} overlaps ${seen.get(k)}`);
        seen.set(k, name);
      }
    }
  }
});

test('every required anim exists and references real frames', () => {
  for (const name of REQUIRED_ANIMS) {
    const a = atlasJson.anims[name];
    assert.ok(Array.isArray(a) && a.length >= 2, `anim ${name}`);
  }
  for (const [name, list] of Object.entries(atlasJson.anims)) {
    for (const fr of list) assert.ok(atlasJson.frames[fr], `anim ${name} -> missing ${fr}`);
  }
});

test('every atlas pixel is a palette color or fully transparent', () => {
  const { width, height, data } = atlasPng;
  for (let i = 0; i < width * height; i++) {
    const a = data[i * 4 + 3];
    if (a === 0) continue;
    assert.equal(a, 255, `semi-transparent pixel at ${i % width},${Math.floor(i / width)}`);
    const rgb = `${data[i * 4]},${data[i * 4 + 1]},${data[i * 4 + 2]}`;
    assert.ok(paletteRgb.has(rgb), `off-palette rgb(${rgb}) at ${i % width},${Math.floor(i / width)}`);
  }
});

test('every sprite matrix is 16x16 and uses only palette keys', () => {
  const keys = new Set([TRANSPARENT, ...Object.keys(spritesJson.palette)]);
  assert.deepEqual(spritesJson.palette, PALETTE);
  for (const name of REQUIRED) assert.ok(spritesJson.sprites[name], `sprites.json missing ${name}`);
  for (const [name, rows] of Object.entries(spritesJson.sprites)) {
    assert.equal(rows.length, 16, `${name} rows`);
    for (const row of rows) {
      assert.equal(row.length, 16, `${name} row length`);
      for (const ch of row) assert.ok(keys.has(ch), `${name} uses unknown key '${ch}'`);
    }
  }
});

test('committed outputs match a fresh build (no stale atlas)', () => {
  const fresh = buildAtlas();
  assert.deepEqual(atlasJson, fresh.json);
  assert.deepEqual(spritesJson, fresh.sprites);
  const png = decodePNG(fresh.png);
  assert.equal(png.width, atlasPng.width);
  assert.equal(png.height, atlasPng.height);
  assert.ok(Buffer.from(png.data).equals(Buffer.from(atlasPng.data)), 'atlas.png pixels differ from a fresh build');
});
