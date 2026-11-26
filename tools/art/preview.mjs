// Visual QA renders. Run: node tools/art/preview.mjs
//  tools/art/out/preview-atlas.png  every frame at 4x on the page background, labeled
//  tools/art/out/preview-scene.png  the Cellar Door room at 3x with monsters mid-threat and a warm light mask
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PALETTE, TRANSPARENT, hexToRgb } from './palette.mjs';
import { SPRITES } from './sprites.mjs';
import { encodePNG } from './png.mjs';

const OUT = fileURLToPath(new URL('./out/', import.meta.url));
const RGB = Object.fromEntries(Object.entries(PALETTE).map(([k, hex]) => [k, hexToRgb(hex)]));
const BG = hexToRgb(PALETTE.K);

/** RGB float canvas (0..255) with nearest-neighbor upscale on export. */
class Canvas {
  constructor(w, h, fill = BG) {
    this.w = w;
    this.h = h;
    this.px = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) this.px.set(fill, i * 3);
  }
  set(x, y, rgb) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.px.set(rgb, (y * this.w + x) * 3);
  }
  sprite(name, x, y, { flip = false, scale = 1 } = {}) {
    const rows = SPRITES[name];
    if (!rows) throw new Error(`no sprite ${name}`);
    rows.forEach((row, sy) => {
      [...row].forEach((ch, sx) => {
        if (ch === TRANSPARENT) return;
        const dx = flip ? 15 - sx : sx;
        for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) this.set(x + dx * scale + i, y + sy * scale + j, RGB[ch]);
      });
    });
  }
  /** Multiplies an ellipse by k (contact shadows). */
  shade(cx, cy, rx, ry, k) {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) {
      for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
        if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 > 1) continue;
        if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue;
        const i = (y * this.w + x) * 3;
        for (let c = 0; c < 3; c++) this.px[i + c] *= k;
      }
    }
  }
  png(scale) {
    const W = this.w * scale, H = this.h * scale;
    const rgba = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = (Math.floor(y / scale) * this.w + Math.floor(x / scale)) * 3;
        const d = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) rgba[d + c] = Math.max(0, Math.min(255, Math.round(this.px[s + c])));
        rgba[d + 3] = 255;
      }
    }
    return encodePNG(W, H, rgba);
  }
}

// 3x5 pixel font for labels.
const GLYPHS = {
  a: ['.#.', '#.#', '###', '#.#', '#.#'], b: ['##.', '#.#', '##.', '#.#', '##.'], c: ['.##', '#..', '#..', '#..', '.##'],
  d: ['##.', '#.#', '#.#', '#.#', '##.'], e: ['###', '#..', '##.', '#..', '###'], f: ['###', '#..', '##.', '#..', '#..'],
  g: ['.##', '#..', '#.#', '#.#', '.##'], h: ['#.#', '#.#', '###', '#.#', '#.#'], i: ['###', '.#.', '.#.', '.#.', '###'],
  j: ['..#', '..#', '..#', '#.#', '.#.'], k: ['#.#', '#.#', '##.', '#.#', '#.#'], l: ['#..', '#..', '#..', '#..', '###'],
  m: ['#.#', '###', '###', '#.#', '#.#'], n: ['##.', '#.#', '#.#', '#.#', '#.#'], o: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  p: ['##.', '#.#', '##.', '#..', '#..'], q: ['.#.', '#.#', '#.#', '##.', '.##'], r: ['##.', '#.#', '##.', '#.#', '#.#'],
  s: ['.##', '#..', '.#.', '..#', '##.'], t: ['###', '.#.', '.#.', '.#.', '.#.'], u: ['#.#', '#.#', '#.#', '#.#', '###'],
  v: ['#.#', '#.#', '#.#', '#.#', '.#.'], w: ['#.#', '#.#', '###', '###', '#.#'], x: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  y: ['#.#', '#.#', '.#.', '.#.', '.#.'], z: ['###', '..#', '.#.', '#..', '###'], 0: ['###', '#.#', '#.#', '#.#', '###'],
  1: ['.#.', '##.', '.#.', '.#.', '###'], 2: ['##.', '..#', '.#.', '#..', '###'], 3: ['##.', '..#', '.#.', '..#', '##.'],
  _: ['...', '...', '...', '...', '###'],
};
function text(cv, str, x, y, rgb, scale = 1) {
  [...str].forEach((ch, n) => {
    (GLYPHS[ch] ?? GLYPHS._).forEach((row, gy) => {
      [...row].forEach((p, gx) => {
        if (p !== '#') return;
        for (let j = 0; j < scale; j++) for (let k = 0; k < scale; k++) cv.set(x + (n * 4 + gx) * scale + k, y + gy * scale + j, rgb);
      });
    });
  });
}

// ---------- (a) atlas sheet ----------

function atlasSheet() {
  const names = Object.keys(SPRITES);
  const S = 4, cols = 8, cellW = 152, cellH = 16 * S + 22;
  const cv = new Canvas(cols * cellW + 16, Math.ceil(names.length / cols) * cellH + 16);
  names.forEach((name, i) => {
    const x = 8 + (i % cols) * cellW;
    const y = 8 + Math.floor(i / cols) * cellH;
    cv.sprite(name, x, y, { scale: S });
    text(cv, name, x, y + 16 * S + 6, RGB.a, 2);
  });
  return cv.png(1);
}

// ---------- (b) gameplay scene ----------

const CELLAR = [
  '##########',
  '#@.......#',
  '#######..#',
  '#....s...#',
  '#..#######',
  '#.......E#',
  '##########',
];

function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function scene() {
  const T = 16, HUD = 18;
  const W = CELLAR[0].length * T, H = CELLAR.length * T;
  const cv = new Canvas(W, H + HUD);
  const at = (tx, ty) => [tx * T, HUD + ty * T];
  const isWall = (x, y) => y < 0 || y >= CELLAR.length || x < 0 || x >= CELLAR[0].length || CELLAR[y][x] === '#';

  // Tiles. A wall shows its face when floor lies below it, its top otherwise.
  // Extra set dressing on Cellar floor tiles: a pit (drawn as its lip, since floor lies above it), hazards, a chest.
  const tileOverride = { '6,5': 'spikes_up', '7,5': 'spikes_rattle', '7,2': 'crumble1', '8,2': 'plate_up', '1,5': 'chest_closed', '2,4': 'pit_edge' };
  CELLAR.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      const [px, py] = at(x, y);
      let name;
      if (ch === '#') name = isWall(x, y + 1) ? 'wall_top' : `wall${hash(x, y) % 3 === 0 ? (hash(y, x) % 2) + 1 : 0}`;
      else if (ch === '@') name = 'start';
      else if (ch === 'E') name = 'exit_open';
      else name = tileOverride[`${x},${y}`] ?? `floor${hash(x, y) % 4}`;
      cv.sprite(name, px, py);
    });
  });

  const actors = [];
  const put = (name, tx, ty, opts = {}) => actors.push({ name, tx, ty, ...opts });

  // wall torches on wall faces
  put('torch1', 5, 0, { glow: true });
  put('torch2', 4, 2, { glow: true });
  put('torch0', 8, 0, { glow: true });
  put('torch1', 4, 4, { glow: true });

  // telegraphs: drawn above the light mask so a threat always reads, even in the dark
  put('target_glow', 4, 5, { glow: true });
  for (const tx of [5, 6]) put('aim_dot', tx, 1, { glow: true });

  // monsters and hero
  put('hero_ember_step0', 2, 1, { shadow: true });
  put('dust1', 1, 1, { fx: true, dy: 2 });
  put('archer_aim_h', 8, 1, { flip: true, shadow: true });
  put('arrow_h', 4, 1, { flip: true, fx: true });
  put('slime_squash', 5, 3, { shadow: true });
  put('gargoyle_glow', 1, 3, { shadow: true });
  put('fireball0', 3, 3, { glow: true });
  put('brute_windup', 3, 5, { shadow: true });

  for (const a of actors) {
    const [px, py] = at(a.tx, a.ty);
    if (a.shadow) cv.shade(px + 8, py + 15, 6, 1.6, 0.45);
  }
  const draw = (a) => {
    const [px, py] = at(a.tx, a.ty);
    cv.sprite(a.name, px, py + (a.dy ?? 0), { flip: a.flip });
  };
  actors.filter((a) => !a.glow).forEach(draw);

  // Light mask, computed per game pixel and quantized into bands so it stays pixel-crisp.
  const lights = [
    { x: 2 * T + 13, y: HUD + T + 4, r: 70, k: 1.0 }, // hero torch
    { x: 5 * T + 8, y: HUD + 4, r: 44, k: 0.9 },
    { x: 4 * T + 8, y: HUD + 2 * T + 4, r: 44, k: 0.9 },
    { x: 8 * T + 8, y: HUD + 4, r: 40, k: 0.75 },
    { x: 4 * T + 8, y: HUD + 4 * T + 4, r: 44, k: 0.8 },
    { x: 3 * T + 8, y: HUD + 3 * T + 8, r: 30, k: 0.8 }, // fireball
    { x: 1 * T + 10, y: HUD + 3 * T + 9, r: 18, k: 0.5 }, // gargoyle maw
    { x: 8 * T + 8, y: HUD + 5 * T + 8, r: 26, k: 0.45, tint: [0.7, 1.0, 0.75] }, // open exit
  ];
  const AMBIENT = 0.22, WARM = [1.0, 0.86, 0.66];
  for (let y = HUD; y < cv.h; y++) {
    for (let x = 0; x < cv.w; x++) {
      const col = [AMBIENT * 0.9, AMBIENT * 0.85, AMBIENT];
      for (const l of lights) {
        const d = Math.hypot(x + 0.5 - l.x, y + 0.5 - l.y) / l.r;
        if (d >= 1) continue;
        const f = l.k * (1 - d * d);
        const t = l.tint ?? WARM;
        for (let c = 0; c < 3; c++) col[c] += f * t[c];
      }
      const i = (y * cv.w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const v = Math.min(1.1, Math.round(col[c] * 6) / 6);
        cv.px[i + c] *= v;
      }
    }
  }

  actors.filter((a) => a.glow).forEach(draw);

  // HUD (unlit)
  cv.sprite('heart_full', 2, 1);
  cv.sprite('heart_full', 16, 1);
  cv.sprite('heart_empty', 30, 1);
  cv.sprite('dash_pip', 50, 1);
  cv.sprite('dash_pip', 62, 1);
  cv.sprite('relic_featherboots', 82, 1);
  cv.sprite('star', 112, 1);
  cv.sprite('star', 126, 1);
  cv.sprite('star_empty', 140, 1);
  return cv.png(3);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(OUT + 'preview-atlas.png', atlasSheet());
writeFileSync(OUT + 'preview-scene.png', scene());
console.log('wrote tools/art/out/preview-atlas.png, tools/art/out/preview-scene.png');
