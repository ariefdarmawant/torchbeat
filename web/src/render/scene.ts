// Pure scene rules the renderer reads: which sprite a wall shows, where torches
// hang, what the spikes and monsters are about to do. No canvas here.

import { KIND, T, type Mon } from '../game/simbridge';

/** Stable per-tile hash for set dressing (wall variants, floor cracks, torches). */
export function tileHash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function isWall(w: number, h: number, tiles: Uint8Array, x: number, y: number): boolean {
  return x < 0 || y < 0 || x >= w || y >= h || tiles[y * w + x] === T.Wall;
}

/** A wall shows its brick face when the tile below is open, its dark top otherwise. */
export function wallSprite(w: number, h: number, tiles: Uint8Array, x: number, y: number): string {
  if (isWall(w, h, tiles, x, y + 1)) return 'wall_top';
  const v = tileHash(x, y);
  return v % 3 === 0 ? `wall${(tileHash(y, x) % 2) + 1}` : 'wall0';
}

export interface Torch {
  x: number;
  y: number;
}

/**
 * Torches hang on a deterministic subset of wall faces (walls with open floor
 * below), at least 4 tiles apart. Rooms with faces always get at least one.
 */
export function placeTorches(w: number, h: number, tiles: Uint8Array): Torch[] {
  const faces: Torch[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (isWall(w, h, tiles, x, y) && !isWall(w, h, tiles, x, y + 1)) faces.push({ x, y });
    }
  }
  const out: Torch[] = [];
  const far = (p: Torch) => out.every((q) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y) >= 4);
  // Preferred spots first (hash picks about one face in three), then fill gaps.
  for (const p of faces) if (tileHash(p.x + 17, p.y + 5) % 3 === 0 && far(p)) out.push(p);
  for (const p of faces) if (out.length < 2 && far(p)) out.push(p);
  return out;
}

export type SpikeState = 'down' | 'rattle' | 'up';

/**
 * Spikes as shown after a step. The display shows the beat that just ran
 * (snapshot beat - 1): up when (beat + x + y) % 4 >= 2, rattling the beat
 * before they rise.
 */
export function spikeState(snapBeat: number, x: number, y: number): SpikeState {
  const p = (((snapBeat - 1 + x + y) % 4) + 4) % 4;
  return p >= 2 ? 'up' : p === 1 ? 'rattle' : 'down';
}

/** Whether a slime, brute or gargoyle acts on the next step (sim beat snapBeat). */
export function actsNext(m: Mon, snapBeat: number): boolean {
  if (!m.alive) return false;
  switch (m.k) {
    case KIND.Slime:
    case KIND.Brute:
      return (snapBeat + m.phase) % 2 === 0;
    case KIND.Gargoyle:
      return (snapBeat + m.phase) % 4 === 0;
  }
  return false;
}

export const FACING: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/** Tiles an archer's shot will cross: from beside it along its facing, until a wall or closed gate. */
export function aimLine(w: number, h: number, tiles: Uint8Array, m: Mon): [number, number][] {
  const [dx, dy] = FACING[m.facing & 3]!;
  const out: [number, number][] = [];
  for (let x = m.x + dx, y = m.y + dy; x >= 0 && y >= 0 && x < w && y < h; x += dx, y += dy) {
    const t = tiles[y * w + x];
    if (t === T.Wall || t === T.Gate) break;
    out.push([x, y]);
  }
  return out;
}
