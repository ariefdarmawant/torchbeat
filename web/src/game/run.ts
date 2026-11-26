// One attempt at a room: the sim game, its input log and its snapshot history.
// Pure logic (no DOM), so it is tested against the real sim in Node.

import type { Room } from './rooms';
import { EV, SimGame, type SimApi, type Snapshot } from './simbridge';
import type { Taken } from './input';

/** The sim's log cap (map.gno MaxBeats). */
export const MAX_BEATS = 240;

/** The input log: one char '0'-'8' per beat, ending on the winning beat. */
export class RunLog {
  private chars: string[] = [];
  private done = false;

  /** cap: the most beats a run may take, at most the sim's MAX_BEATS (a descent floor takes fewer). */
  constructor(private readonly cap = MAX_BEATS) {
    if (!Number.isInteger(cap) || cap < 1 || cap > MAX_BEATS) throw new Error(`bad beat cap ${cap}`);
  }

  push(action: number): void {
    if (this.done) throw new Error('log ended');
    if (this.full) throw new Error('log full');
    this.chars.push(actionChar(action));
  }

  /** Rewrites the last beat's char (late grace). */
  fixLast(action: number): void {
    if (this.done) throw new Error('log ended');
    if (this.chars.length === 0) throw new Error('log empty');
    this.chars[this.chars.length - 1] = actionChar(action);
  }

  /** Freezes the log on the winning beat. */
  end(): void {
    this.done = true;
  }

  get ended(): boolean {
    return this.done;
  }

  get full(): boolean {
    return this.chars.length >= this.cap;
  }

  get length(): number {
    return this.chars.length;
  }

  get text(): string {
    return this.chars.join('');
  }
}

function actionChar(a: number): string {
  if (!Number.isInteger(a) || a < 0 || a > 8) throw new Error(`bad action ${a}`);
  return String(a);
}

export type RunState = 'armed' | 'playing' | 'won' | 'dead';
export type EndReason = '' | 'dead' | 'fall' | 'time';

export interface BeatResult {
  prev: Snapshot;
  snap: Snapshot;
  taken: Taken;
  /** Re-played by late grace, replacing a wait. */
  late: boolean;
}

/** A run that is not the room's default: a descent floor's carried HP and shorter beat cap. */
export interface RunOpts {
  /** Starting HP; 0 or absent starts at the relic's max. */
  hp?: number;
  /** Beats before the run is out of time; absent means the sim's MAX_BEATS. */
  maxBeats?: number;
}

/**
 * A run starts armed: beats pass without stepping until the first action, so
 * the log (and the beat count against par) starts with the player's first move.
 */
export class Run {
  state: RunState = 'armed';
  endReason: EndReason = '';
  log: RunLog;
  /** history[0] is the spawn; history[n] is the state after beat n. */
  history: Snapshot[];
  private game: SimGame;
  /** What the last clock beat did: only a wait or an armed beat can take late grace. */
  private lastKind: 'armed' | 'wait' | 'other' = 'other';

  constructor(
    private readonly sim: SimApi,
    readonly room: Room,
    readonly relic: number,
    readonly opts: RunOpts = {},
  ) {
    this.log = new RunLog(opts.maxBeats);
    this.game = new SimGame(sim, room, relic, opts.hp ?? 0);
    this.history = [this.game.initial];
  }

  get snap(): Snapshot {
    return this.history[this.history.length - 1]!;
  }

  /** Called on every clock beat with that beat's input. Returns null when nothing stepped. */
  beat(taken: Taken): BeatResult | null {
    if (this.state === 'won' || this.state === 'dead') {
      this.lastKind = 'other';
      return null;
    }
    if (this.state === 'armed') {
      // Only a key starts the run; the wait key counts (it logs '0').
      if (taken.source === 'none') {
        this.lastKind = 'armed';
        return null;
      }
      this.state = 'playing';
    }
    this.lastKind = taken.action === 0 ? 'wait' : 'other';
    return this.apply(taken, false);
  }

  /** Late grace: a key just after a beat that waited (or passed while armed) re-plays that beat. */
  late(taken: Taken): BeatResult | null {
    if (this.lastKind === 'armed' && this.state === 'armed') {
      this.state = 'playing';
      this.lastKind = 'other';
      return this.apply(taken, true);
    }
    // Replacing a wait with a wait changes nothing.
    if (taken.action === 0 || this.lastKind !== 'wait' || !this.game.undo()) return null;
    this.lastKind = 'other';
    this.history.pop();
    this.state = 'playing';
    this.endReason = '';
    const res = this.apply(taken, true, true);
    return res;
  }

  /** Back to the spawn, armed. */
  restart(): void {
    this.game.free();
    this.game = new SimGame(this.sim, this.room, this.relic, this.opts.hp ?? 0);
    this.history = [this.game.initial];
    this.log = new RunLog(this.opts.maxBeats);
    this.state = 'armed';
    this.endReason = '';
    this.lastKind = 'other';
  }

  free(): void {
    this.game.free();
  }

  private apply(taken: Taken, late: boolean, replace = false): BeatResult {
    const prev = this.snap;
    const snap = this.game.step(taken.action);
    this.history.push(snap);
    if (replace) this.log.fixLast(taken.action);
    else this.log.push(taken.action);
    if (snap.won) {
      this.state = 'won';
      this.log.end();
    } else if (snap.dead) {
      this.state = 'dead';
      this.endReason = snap.ev & EV.Fall ? 'fall' : 'dead';
    } else if (this.log.full) {
      this.state = 'dead';
      this.endReason = 'time';
    }
    return { prev, snap, taken, late };
  }
}

/** Holding into a wall bumps once: repeats from the same held key stay silent. */
export function bumpAudible(prev: BeatResult | null, cur: BeatResult): boolean {
  if (!(cur.snap.ev & EV.Bump)) return false;
  if (cur.taken.source !== 'held' || prev === null) return true;
  return !(prev.taken.action === cur.taken.action && prev.snap.ev & EV.Bump);
}
