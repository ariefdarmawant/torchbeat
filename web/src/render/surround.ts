// The dungeon around the room. The window is filled with the atlas's own
// brick faces (and a few loose floor tiles) at the board's integer scale, on
// the board's tile grid, so the room reads as set into one continuous dungeon
// wall. The dimming is the torchlight layer's own (light.ts): the same dark
// color in the same flat bands, from the room's unlit level outward to near
// black, so nothing outside is ever lighter than the room's own dark. A one art
// pixel dark rim marks where the board ends.
//
// Drawn once per layout (window size, board place or scale), never per frame;
// window resizes are debounced.

import type { Atlas } from './atlas';
import { BANDS, DARK, DARK_ALPHA } from './light';
import { tileHash } from './scene';
import { T } from '../game/simbridge';

const TILE = 16;
/** Solid stone around the board, in tiles, before any floor shows. */
export const SOLID_BAND = 3;
/** One tile in this many beyond the band is a loose floor tile. */
const FLOOR_EVERY = 9;
const RIM = '#0c0a09';
const RESIZE_DEBOUNCE_MS = 120;

/** The dark at the board's edge: the room's own unlit level. */
export const SHADE_NEAR = DARK_ALPHA;
/** The dark at the falloff radius and beyond. */
export const SHADE_FAR = 0.94;

/** Wall or floor at a tile relative to the board's top-left corner. */
function cellAt(rx: number, ry: number, bw: number, bh: number): number {
  if (rx >= -SOLID_BAND && rx < bw + SOLID_BAND && ry >= -SOLID_BAND && ry < bh + SOLID_BAND) return T.Wall;
  return tileHash(rx + 7919, ry + 104729) % FLOOR_EVERY === 0 ? T.Floor : T.Wall;
}

/**
 * The surroundings as tiles (T.Wall or T.Floor), cols x rows, for a board of
 * bw x bh tiles whose top-left is tile (bx, by). The pattern is fixed to the
 * board's corner, so it does not change when the window moves around it.
 */
export function surroundGrid(cols: number, rows: number, bx: number, by: number, bw: number, bh: number): Uint8Array {
  const out = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) out[y * cols + x] = cellAt(x - bx, y - by, bw, bh);
  return out;
}

/** The atlas frame for a surround tile: stone is always a brick face, never the flat dark top. */
export function surroundFrame(kind: number, h: number): string {
  h >>>= 0;
  if (kind === T.Wall) return h % 3 === 0 ? `wall${((h >>> 4) % 2) + 1}` : 'wall0';
  const v = h % 10;
  return `floor${v < 6 ? 0 : v < 8 ? 1 : v < 9 ? 2 : 3}`;
}

/** The dark's alpha at d game px from the board, falling off over r px in the light layer's bands. */
export function surroundShade(d: number, r: number): number {
  const f = r > 0 ? Math.max(0, 1 - (d / r) ** 2) : 0;
  const q = Math.round(f * BANDS) / BANDS;
  return SHADE_FAR - (SHADE_FAR - SHADE_NEAR) * q;
}

type Args = [W: number, H: number, bx: number, by: number, bw: number, bh: number, s: number, dpr: number];

export class Surround {
  private key = '';
  /** The window size last drawn for, to tell a window resize (debounced) from a board change (drawn at once). */
  private size = '';
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly atlas: Atlas,
  ) {}

  /**
   * Fills the W x H device px canvas around a board of bw x bh tiles drawn at
   * scale s with its top-left at device px (bx, by). Skips the work when
   * nothing changed; while the window is being resized it waits for the size
   * to settle.
   */
  draw(...a: Args): void {
    const key = a.join(',');
    clearTimeout(this.timer);
    if (key === this.key) return;
    const size = `${a[0]},${a[1]}`;
    if (this.size && size !== this.size) {
      this.timer = setTimeout(() => this.paint(a, key, size), RESIZE_DEBOUNCE_MS);
      return;
    }
    this.paint(a, key, size);
  }

  private paint([W, H, bx, by, bw, bh, s, dpr]: Args, key: string, size: string): void {
    this.key = key;
    this.size = size;
    const c = this.canvas;
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    c.style.width = `${W / dpr}px`;
    c.style.height = `${H / dpr}px`;

    const t = TILE * s;
    const kx = Math.ceil(bx / t);
    const ky = Math.ceil(by / t);
    const cols = kx + bw + Math.max(0, Math.ceil((W - bx - bw * t) / t));
    const rows = ky + bh + Math.max(0, Math.ceil((H - by - bh * t) / t));
    const grid = surroundGrid(cols, rows, kx, ky, bw, bh);

    // Tiles at art resolution, then scaled up once.
    const art = document.createElement('canvas');
    art.width = cols * TILE;
    art.height = rows * TILE;
    const g = art.getContext('2d')!;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const kind = grid[y * cols + x]!;
        this.atlas.draw(g, surroundFrame(kind, tileHash(x - kx + 4099, y - ky + 6151)), x * TILE, y * TILE);
        // A loose floor tile sits under the stone above it: the same contact shade the room bakes.
        if (kind === T.Floor && y > 0 && grid[(y - 1) * cols + x] === T.Wall) {
          g.fillStyle = 'rgba(10, 7, 5, 0.45)';
          g.fillRect(x * TILE, y * TILE, TILE, 2);
        }
      }
    }

    // The dark, banded by distance from the board, reaching SHADE_FAR at the farthest window edge.
    const x0 = kx * TILE;
    const y0 = ky * TILE;
    const x1 = x0 + bw * TILE;
    const y1 = y0 + bh * TILE;
    const reach = Math.max(x0, y0, art.width - x1, art.height - y1);
    const r = Math.max(3 * TILE, reach * 0.9);
    const img = g.createImageData(art.width, art.height);
    const d = img.data;
    for (let y = 0; y < art.height; y++) {
      const dy = y < y0 ? y0 - y : y >= y1 ? y - y1 + 1 : 0;
      for (let x = 0; x < art.width; x++) {
        const dx = x < x0 ? x0 - x : x >= x1 ? x - x1 + 1 : 0;
        const o = (y * art.width + x) * 4;
        d[o] = DARK[0];
        d[o + 1] = DARK[1];
        d[o + 2] = DARK[2];
        d[o + 3] = 255 * surroundShade(Math.hypot(dx, dy), r);
      }
    }
    const shade = document.createElement('canvas');
    shade.width = art.width;
    shade.height = art.height;
    shade.getContext('2d')!.putImageData(img, 0, 0);

    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || RIM;
    ctx.fillRect(0, 0, W, H);
    const ox = bx - kx * t;
    const oy = by - ky * t;
    ctx.drawImage(art, ox, oy, cols * t, rows * t);
    ctx.drawImage(shade, ox, oy, cols * t, rows * t);
    // The rim: one art pixel of near black around the board, so its edge reads against the stone.
    ctx.fillStyle = RIM;
    const bwp = bw * t;
    const bhp = bh * t;
    ctx.fillRect(bx - s, by - s, bwp + 2 * s, s);
    ctx.fillRect(bx - s, by + bhp, bwp + 2 * s, s);
    ctx.fillRect(bx - s, by, s, bhp);
    ctx.fillRect(bx + bwp, by, s, bhp);
  }
}
