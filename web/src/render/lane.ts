// The beat lane under the board: the next few beats with the kick, and a
// countdown for each threat the board already telegraphs. Pure: it reads a
// sim snapshot with the sim's own timing rules (sim/monsters.gno, game.gno)
// and never decides anything the sim does not.

import { KIND, T, type Snapshot } from '../game/simbridge';
import { FACING } from './scene';

export interface LaneWarning {
  label: string;
  /** Steps until it happens: 1 is the next beat. */
  inBeats: number;
}

export interface LaneTick {
  /** A quarter-note beat of the music (the kick): every second 8th-note step. */
  kick: boolean;
  /** A warning lands on this beat. */
  threat: boolean;
  /** The beat now, taken by an on-beat press. */
  hit: boolean;
}

/** Warnings look this many beats ahead: every threat is telegraphed at least 2 beats before it lands. */
export const LANE_HORIZON = 2;
/** Spikes count only this close to the hero (Manhattan tiles): what a step or a dash reaches. */
const NEAR = 2;
/** The sim's projectile slots (map.gno MaxProjs): a gargoyle with none free does not fire. */
const MAX_PROJS = 8;

/** Labels in the order they are listed on a tie. */
const ORDER = ['Arrow hits', 'Fireball hits', 'Spikes rise', 'Archer fires', 'Brute strikes', 'Gargoyle fires', 'Slime attacks'] as const;
type Label = (typeof ORDER)[number];

/**
 * Threats due within LANE_HORIZON beats, soonest first, one per kind.
 * beat is the sim beat the next step runs (the snapshot's beat), w the room's width.
 *
 * - Spikes near the hero: up on beat b when (b+x+y)%4 >= 2, so they rise in 1
 *   when the next beat's phase is 2 (the board shows their rattle) and in 2 when it is 1.
 * - An aiming archer fires when its aim runs out (wind beats); a winding brute strikes likewise.
 * - A gargoyle whose fire line reaches the hero fires on beats where (b+phase)%4 == 0
 *   (its tile glows the beat before), if a projectile slot is free.
 * - A slime next to the hero acts on beats where (b+phase)%2 == 0 and then attacks a hero who stayed.
 * - An arrow or fireball in flight hits a hero on its line after as many beats as tiles
 *   between them (it moves one tile a beat and hits on its next tile), if nothing blocks it.
 */
export function laneWarnings(snap: Snapshot, beat: number, w: number): LaneWarning[] {
  if (snap.won || snap.dead) return [];
  const soonest = new Map<Label, number>();
  const add = (label: Label, k: number) => {
    if (k < 1 || k > LANE_HORIZON) return;
    const prev = soonest.get(label);
    if (prev === undefined || k < prev) soonest.set(label, k);
  };
  const dist = (x: number, y: number) => Math.abs(x - snap.hx) + Math.abs(y - snap.hy);
  const near = (x: number, y: number) => dist(x, y) <= NEAR;
  const h = w > 0 ? snap.tiles.length / w : 0;
  const monAt = (x: number, y: number) => snap.mons.some((m) => m.alive && m.x === x && m.y === y);
  /** Steps from (x, y) along (dx, dy) to the hero when nothing stops a shot on the way, else 0. */
  const shotTo = (x: number, y: number, dx: number, dy: number): number => {
    for (let k = 1, cx = x + dx, cy = y + dy; cx >= 0 && cy >= 0 && cx < w && cy < h; k++, cx += dx, cy += dy) {
      if (cx === snap.hx && cy === snap.hy) return k;
      const t = snap.tiles[cy * w + cx];
      if (t === T.Wall || t === T.Gate || monAt(cx, cy)) return 0;
    }
    return 0;
  };

  if (w > 0) {
    for (let i = 0; i < snap.tiles.length; i++) {
      if (snap.tiles[i] !== T.Spikes) continue;
      const x = i % w;
      const y = Math.floor(i / w);
      if (!near(x, y)) continue;
      const p = (beat + x + y) % 4;
      if (p === 2) add('Spikes rise', 1);
      else if (p === 1) add('Spikes rise', 2);
    }
  }
  for (const m of snap.mons) {
    if (!m.alive) continue;
    switch (m.k) {
      case KIND.Archer:
        if (m.aim) add('Archer fires', m.wind);
        break;
      case KIND.Brute:
        if (m.wind > 0) add('Brute strikes', m.wind);
        break;
      case KIND.Gargoyle:
        if (snap.projs.length < MAX_PROJS && w > 0 && shotTo(m.x, m.y, FACING[m.facing & 3]![0], FACING[m.facing & 3]![1]) > 0) {
          add('Gargoyle fires', ((4 - ((beat + m.phase) % 4)) % 4) + 1);
        }
        break;
      case KIND.Slime:
        if (dist(m.x, m.y) === 1) add('Slime attacks', (beat + m.phase) % 2 === 0 ? 1 : 2);
        break;
    }
  }
  if (w > 0) {
    for (const p of snap.projs) {
      const label = p.fire ? 'Fireball hits' : 'Arrow hits';
      // On the hero's own tile it hits on the next beat; else after as many beats as tiles to go.
      if (p.x === snap.hx && p.y === snap.hy) add(label, 1);
      else add(label, shotTo(p.x, p.y, p.dx, p.dy));
    }
  }
  return [...soonest]
    .map(([label, inBeats]) => ({ label, inBeats }))
    .sort((a, b) => a.inBeats - b.inBeats || ORDER.indexOf(a.label as Label) - ORDER.indexOf(b.label as Label));
}

/**
 * The lane's n ticks, from the clock beat now (-1 before the clock runs, drawn
 * from beat 0): the kick on every second beat, a quarter note of the 8th-note
 * steps (the music starts on an even beat, syncMusic), the beats the warnings
 * land on, and, when hit, the beat now lit.
 */
export function laneTicks(beat: number, n: number, warnings: readonly LaneWarning[], hit = false): LaneTick[] {
  const b0 = Math.max(0, beat);
  const due = new Set(warnings.map((x) => x.inBeats));
  return Array.from({ length: n }, (_, i) => ({ kick: (b0 + i) % 2 === 0, threat: due.has(i), hit: hit && i === 0 }));
}
