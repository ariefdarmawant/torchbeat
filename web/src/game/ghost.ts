// The ghost in a race: a recorded run replayed in its own sim game (separate
// from the player's), reduced to where its hero stood on each beat. Only the
// hero is drawn; its monsters and tiles stay in its own game.

import type { Room } from './rooms';
import { SimGame, type SimApi } from './simbridge';

export interface GhostFrame {
  x: number;
  y: number;
  /** Sim event bits of the beat that ended here (dash, move, ...). */
  ev: number;
}

export class GhostPath {
  private constructor(
    /** frames[0] is the spawn; frames[n] is the hero after beat n. */
    readonly frames: GhostFrame[],
    readonly cleared: boolean,
    readonly relic: number,
    readonly log: string,
  ) {}

  /**
   * Replays `log` with `relic` from `hp` (0: the relic's max; a descent floor
   * passes the HP its run started with) in a fresh sim game, stopping when the
   * run wins or dies.
   */
  static fromLog(sim: SimApi, room: Pick<Room, 'grid' | 'props' | 'objective'>, relic: number, log: string, hp = 0): GhostPath {
    const game = new SimGame(sim, room, relic, hp);
    try {
      const frames: GhostFrame[] = [{ x: game.initial.hx, y: game.initial.hy, ev: 0 }];
      let cleared = false;
      for (const c of log) {
        const s = game.step(Number(c));
        frames.push({ x: s.hx, y: s.hy, ev: s.ev });
        if (s.won) {
          cleared = true;
          break;
        }
        if (s.dead) break;
      }
      return new GhostPath(frames, cleared, relic, log);
    } finally {
      game.free();
    }
  }

  get pos(): { x: number; y: number }[] {
    return this.frames.map(({ x, y }) => ({ x, y }));
  }

  /** Beats the ghost's run took (its last frame's beat). */
  get beats(): number {
    return this.frames.length - 1;
  }

  /** The ghost at beat t (it stays on its last tile once its run is over). */
  at(t: number): GhostFrame {
    return this.frames[Math.max(0, Math.min(t, this.frames.length - 1))]!;
  }
}

/**
 * Live split against the ghost, in beats: how much earlier (positive) or later
 * (negative) the ghost stood on the tile you stand on now. Matching moves
 * forward along the ghost's route, so a route that crosses itself reads in
 * order. Off the route, the last split holds.
 */
export class Split {
  current: number | null = null;
  private lastG = 0;

  constructor(private readonly path: { pos: readonly { x: number; y: number }[] }) {}

  update(t: number, x: number, y: number): number | null {
    const pos = this.path.pos;
    let g = -1;
    for (let i = this.lastG; i < pos.length; i++) {
      if (pos[i]!.x === x && pos[i]!.y === y) {
        g = i;
        break;
      }
    }
    if (g < 0) {
      // Walked back along the route: take the latest earlier match.
      for (let i = this.lastG - 1; i >= 0; i--) {
        if (pos[i]!.x === x && pos[i]!.y === y) {
          g = i;
          break;
        }
      }
    }
    if (g >= 0) {
      this.lastG = g;
      this.current = t - g;
    }
    return this.current;
  }

  reset(): void {
    this.current = null;
    this.lastG = 0;
  }
}

export type RaceOutcome = 'won' | 'lost' | 'tie';

/** The result at the finish: you won by N beats, lost by N, or tied. */
export function raceVerdict(yourBeats: number, ghostBeats: number): { outcome: RaceOutcome; by: number } {
  const d = ghostBeats - yourBeats;
  return { outcome: d > 0 ? 'won' : d < 0 ? 'lost' : 'tie', by: Math.abs(d) };
}
