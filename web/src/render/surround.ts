// The dungeon around the room. The window is filled with the atlas's own wall
// and floor tiles at the board's integer scale, on the board's tile grid, so
// the room reads as one chamber of a larger dungeon: a solid ring, then
// chambers and corridors that fade into the dark. The dimming is the torchlight
// layer's own (light.ts): the same dark color, quantized into the same flat
// bands, stepping outward from the room's unlit level to near black.
//
// Drawn once per layout (window size, board place or scale), never per frame.

import type { Atlas } from './atlas';
import { BANDS, DARK, DARK_ALPHA } from './light';
import { tileHash } from './scene';
import { T } from '../game/simbridge';

const TILE = 16;
/** Chambers sit on a grid of blocks this many tiles wide and tall, from the board's corner. */
const BLOCK_W = 7;
const BLOCK_H = 5;

/** The dark at the board's edge: a band lighter than the room's own unlit level, so the stone next to the room still reads. */
export const SHADE_NEAR = DARK_ALPHA - 0.8 / BANDS;
/** The dark at the falloff radius and beyond. */
export const SHADE_FAR = 0.94;

const hash = (kx: number, ky: number) => tileHash(kx + 7919, ky + 104729);
const chamber = (kx: number, ky: number) => hash(kx, ky) % 5 < 3;
/** A corridor joins chamber (kx, ky) to the next block east (dir 0) or south (dir 1). */
const linked = (kx: number, ky: number, dir: 0 | 1) =>
  chamber(kx, ky) && (dir === 0 ? chamber(kx + 1, ky) : chamber(kx, ky + 1)) && ((hash(kx, ky) >>> (9 + dir)) & 1) === 1;

/** Wall or floor at a tile relative to the board's top-left corner. */
function cellAt(rx: number, ry: number, bw: number, bh: number): number {
  if (rx >= -1 && rx <= bw && ry >= -1 && ry <= bh) return T.Wall; // the board and its ring
  const kx = Math.floor(rx / BLOCK_W);
  const ky = Math.floor(ry / BLOCK_H);
  const lx = rx - kx * BLOCK_W;
  const ly = ry - ky * BLOCK_H;
  if (chamber(kx, ky)) {
    const h = hash(kx, ky);
    const x0 = 1 + ((h >>> 3) & 1);
    const x1 = BLOCK_W - 2 - ((h >>> 5) & 1);
    const y1 = BLOCK_H - 2 - ((h >>> 7) & 1);
    if (lx >= x0 && lx <= x1 && ly >= 1 && ly <= y1) return T.Floor;
  }
  const cx = 3;
  const cy = 2;
  if (ly === cy && ((lx >= cx && linked(kx, ky, 0)) || (lx <= cx && linked(kx - 1, ky, 0)))) return T.Floor;
  if (lx === cx && ((ly >= cy && linked(kx, ky, 1)) || (ly <= cy && linked(kx, ky - 1, 1)))) return T.Floor;
  return T.Wall;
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

/** The dark's alpha at d game px from the board, falling off over r px in the light layer's bands. */
export function surroundShade(d: number, r: number): number {
  const f = r > 0 ? Math.max(0, 1 - (d / r) ** 2) : 0;
  const q = Math.round(f * BANDS) / BANDS;
  return SHADE_FAR - (SHADE_FAR - SHADE_NEAR) * q;
}

export class Surround {
  private key = '';

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly atlas: Atlas,
  ) {}

  /**
   * Fills the W x H device px canvas around a board of bw x bh tiles drawn at
   * scale s with its top-left at device px (bx, by). Skips the work when
   * nothing changed since the last call.
   */
  draw(W: number, H: number, bx: number, by: number, bw: number, bh: number, s: number, dpr: number): void {
    const key = [W, H, bx, by, bw, bh, s, dpr].join(',');
    if (key === this.key) return;
    this.key = key;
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
    const wall = (x: number, y: number) => x < 0 || y < 0 || x >= cols || y >= rows || grid[y * cols + x] === T.Wall;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const h = tileHash(x - kx + 4099, y - ky + 6151);
        if (wall(x, y)) {
          const name = wall(x, y + 1) ? 'wall_top' : h % 3 === 0 ? `wall${(h >>> 4) % 2 + 1}` : 'wall0';
          this.atlas.draw(g, name, x * TILE, y * TILE);
          continue;
        }
        const v = h % 10;
        this.atlas.draw(g, `floor${v < 6 ? 0 : v < 8 ? 1 : v < 9 ? 2 : 3}`, x * TILE, y * TILE);
        if (wall(x, y - 1)) {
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
    ctx.fillStyle = '#14110f';
    ctx.fillRect(0, 0, W, H);
    const ox = bx - kx * t;
    const oy = by - ky * t;
    ctx.drawImage(art, ox, oy, cols * t, rows * t);
    ctx.drawImage(shade, ox, oy, cols * t, rows * t);
  }
}
