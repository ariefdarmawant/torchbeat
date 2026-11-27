// Pure scene rules the renderer reads: which sprite a wall shows, where torches
// hang, what the spikes and monsters are about to do. No canvas here.

import { KIND, T, type Mon } from '../game/simbridge';
import { BANDS } from './light';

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
  /** Placed to light a dark part of the room (TORCH_FILL), not one of the hashed set dressing (TORCH). */
  fill?: boolean;
}

/** A torch's light: radius in game px and strength, as the renderer draws it. */
export interface TorchGlow {
  r: number;
  k: number;
}

/** The hashed torches. */
export const TORCH: TorchGlow = { r: 46, k: 0.85 };
/** A fill torch reaches further and burns softer, so a deep room needs few and keeps its dim mood. */
export const TORCH_FILL: TorchGlow = { r: 80, k: 0.5 };
/** The renderer flickers each torch's radius by up to this share. */
export const TORCH_FLICKER = 0.05;

export function torchGlow(t: Torch): TorchGlow {
  return t.fill ? TORCH_FILL : TORCH;
}

const TILE = 16;

/** Where a torch's light sits, in game px (the flame, near the top of its wall tile). */
export function torchLight(t: Torch): { x: number; y: number } {
  return { x: t.x * TILE + 8, y: t.y * TILE + 5 };
}

/**
 * How far a torch lights a tile, in game px: the distance at which its light
 * (k * (1 - d^2 / r^2), see light.ts) still rounds up to the first of the
 * BANDS light bands, at the low point of the flicker. Past it the tile is in
 * the full dark.
 */
export function torchReach(t: Torch): number {
  const { r, k } = torchGlow(t);
  return r * (1 - TORCH_FLICKER) * Math.sqrt(1 - 0.5 / BANDS / k);
}

/** Tiles the light must reach: every one that is not wall or pit (floor, hazards, gates, the exit, a chest). */
function needsLight(tiles: Uint8Array, i: number): boolean {
  return tiles[i] !== T.Wall && tiles[i] !== T.Pit;
}

function lights(t: Torch, x: number, y: number): boolean {
  const c = torchLight(t);
  const dx = x * TILE + 8 - c.x;
  const dy = y * TILE + 8 - c.y;
  const reach = torchReach(t);
  return dx * dx + dy * dy <= reach * reach;
}

/** Tile indexes that need light and that no torch in `torches` reaches. */
export function uncoveredTiles(w: number, h: number, tiles: Uint8Array, torches: readonly Torch[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (needsLight(tiles, i) && !torches.some((t) => lights(t, i % w, Math.floor(i / w)))) out.push(i);
  }
  return out;
}

/**
 * The set-dressing torches: a deterministic subset of wall faces (walls with
 * open floor below), at least 4 tiles apart. Rooms with faces always get at
 * least one.
 */
export function hashedTorches(w: number, h: number, tiles: Uint8Array): Torch[] {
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

/**
 * Torches for a room: the hashed ones, then more until every tile that needs
 * light is within reach of one (torchReach), so no part of a room (a generated
 * descent floor above all) sits in the dark. Each extra (fill) torch goes on
 * the wall that lights the most dark tiles, a face preferred over a wall top
 * or side, and keeps FILL_GAP tiles from the others when it can. Fill torches
 * burn softer (TORCH_FILL), so the room keeps its pools and shadows.
 * Deterministic from the grid; a room the hashed torches already light gets
 * no more.
 */
export function placeTorches(w: number, h: number, tiles: Uint8Array): Torch[] {
  const out = hashedTorches(w, h, tiles);
  let dark = uncoveredTiles(w, h, tiles, out);
  if (!dark.length) return out;
  // Candidates: wall faces (a sconce on the brick), then other walls that border the room.
  const pool: { t: Torch; face: boolean }[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (tiles[y * w + x] !== T.Wall) continue;
      const face = !isWall(w, h, tiles, x, y + 1);
      if (face || !isWall(w, h, tiles, x, y - 1) || !isWall(w, h, tiles, x - 1, y) || !isWall(w, h, tiles, x + 1, y)) pool.push({ t: { x, y, fill: true }, face });
    }
  }
  // Fill torches keep FILL_GAP tiles from every other torch, unless only a closer one can reach a dark tile.
  const apart = (t: Torch) => out.every((q) => Math.max(Math.abs(t.x - q.x), Math.abs(t.y - q.y)) >= FILL_GAP);
  while (dark.length) {
    let best: { t: Torch; face: boolean } | null = null;
    let bestScore = 0;
    for (const strict of [true, false]) {
      for (const c of pool) {
        if (strict && !apart(c.t)) continue;
        let n = 0;
        for (const i of dark) if (lights(c.t, i % w, Math.floor(i / w))) n++;
        // A face is preferred: a sconce reads better on brick than on a wall top.
        const score = n * (c.face ? 1 : SIDE_WEIGHT);
        if (score > bestScore) [best, bestScore] = [c, score];
      }
      if (best) break;
    }
    if (!best) break; // nothing on a wall reaches the rest
    pool.splice(pool.indexOf(best), 1);
    const t = best.t;
    out.push(t);
    dark = dark.filter((i) => !lights(t, i % w, Math.floor(i / w)));
  }
  return out;
}

/** Fill torches keep at least this many tiles (in either axis) from every other torch when they can. */
const FILL_GAP = 3;
/** A torch on a wall top or side counts this much of a face's worth of dark tiles. */
const SIDE_WEIGHT = 0.75;

/** How much of a monster shows above the dark in full darkness (it is drawn under the light, then again on top at this alpha). */
export const MON_DARK_LIFT = 0.6;

/**
 * The alpha a monster is drawn with above the dark layer, from the quantized
 * light level of its tile (0 unlit .. 1 full): a threat in the dark still
 * reads, dimmer than one in torchlight; in full light nothing is added.
 */
export function darkLift(level: number): number {
  return MON_DARK_LIFT * (1 - Math.min(1, Math.max(0, level)));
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

/** The ghost's opacity once it is clear of the hero: faint, so it never reads as the hero. */
export const GHOST_ALPHA = 0.25;

/**
 * The race ghost's opacity at `dist` tiles from the hero: hidden within 2
 * tiles, easing in to GHOST_ALPHA at 3, times the end-of-run `fade` (0 to 1).
 */
export function ghostAlpha(dist: number, fade: number): number {
  const s = Math.min(1, Math.max(0, dist - 2));
  return fade * GHOST_ALPHA * s * s * (3 - 2 * s);
}
