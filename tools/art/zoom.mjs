// Close-up QA sheet: node tools/art/zoom.mjs <out.png> <scale> name1 name2 ...  (each sprite over floor0)
import { writeFileSync } from 'node:fs';
import { PALETTE, TRANSPARENT, hexToRgb } from './palette.mjs';
import { SPRITES } from './sprites.mjs';
import { encodePNG } from './png.mjs';
const [out, scaleArg, ...names] = process.argv.slice(2);
const S = Number(scaleArg), cols = Math.min(names.length, 6), gap = 4;
const W = cols * (16 * S + gap) + gap, H = Math.ceil(names.length / cols) * (16 * S + gap) + gap;
const rgba = new Uint8Array(W * H * 4);
const bg = hexToRgb(PALETTE.K);
for (let i = 0; i < W * H; i++) rgba.set([...bg, 255], i * 4);
const paint = (rows, ox, oy) => rows.forEach((row, y) => [...row].forEach((ch, x) => {
  if (ch === TRANSPARENT) return;
  const c = hexToRgb(PALETTE[ch]);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) rgba.set([...c, 255], ((oy + y * S + j) * W + ox + x * S + i) * 4);
}));
names.forEach((n, k) => {
  const ox = gap + (k % cols) * (16 * S + gap), oy = gap + Math.floor(k / cols) * (16 * S + gap);
  if (!n.startsWith('floor') && !n.startsWith('wall') && !n.startsWith('pit')) paint(SPRITES.floor0, ox, oy);
  paint(SPRITES[n], ox, oy);
});
writeFileSync(out, encodePNG(W, H, rgba));
