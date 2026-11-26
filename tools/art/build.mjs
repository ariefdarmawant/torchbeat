// Packs every sprite into web/public/atlas.png and writes the frame index the renderer reads.
// Run: node tools/art/build.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { PALETTE, TRANSPARENT, hexToRgb } from './palette.mjs';
import { SPRITES, ANIMS } from './sprites.mjs';
import { encodePNG } from './png.mjs';

export const SIZE = 16;
export const COLS = 16;
// Each frame sits in an 18px cell with a 1px transparent gutter, so a renderer that scales a frame
// (squash and stretch) never samples its neighbor.
const PAD = 1;
const CELL = SIZE + PAD * 2;

const RGB = Object.fromEntries(Object.entries(PALETTE).map(([k, hex]) => [k, hexToRgb(hex)]));

/** Draws a sprite matrix into an RGBA buffer of the given width at (ox, oy). */
export function blit(rgba, width, rows, ox, oy) {
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === TRANSPARENT) return;
      const i = ((oy + y) * width + ox + x) * 4;
      const [r, g, b] = RGB[ch];
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    });
  });
}

export function buildAtlas() {
  const names = Object.keys(SPRITES);
  const rowsCount = Math.ceil(names.length / COLS);
  const width = COLS * CELL;
  const height = rowsCount * CELL;
  const rgba = new Uint8Array(width * height * 4);
  const frames = {};
  names.forEach((name, i) => {
    const x = (i % COLS) * CELL + PAD;
    const y = Math.floor(i / COLS) * CELL + PAD;
    blit(rgba, width, SPRITES[name], x, y);
    frames[name] = { x, y, w: SIZE, h: SIZE };
  });
  return {
    png: encodePNG(width, height, rgba),
    json: { size: SIZE, frames, anims: ANIMS },
    sprites: { palette: PALETTE, transparent: TRANSPARENT, sprites: SPRITES, anims: ANIMS },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { png, json, sprites } = buildAtlas();
  const out = (p, data) => {
    mkdirSync(dirname(root + p), { recursive: true });
    writeFileSync(root + p, data);
    console.log(`wrote ${p}`);
  };
  out('web/public/atlas.png', png);
  out('web/src/render/atlas.json', JSON.stringify(json, null, 2) + '\n');
  out('tools/art/out/sprites.json', JSON.stringify(sprites) + '\n');
  console.log(`${Object.keys(json.frames).length} frames, ${Object.keys(PALETTE).length} colors`);
}
