// One attempt at a room: the sim game, its input log and its snapshot history.
// Pure logic (no DOM), so it is tested against the real sim in Node.

import type { Room } from './rooms';
import { EV, SimGame, type SimApi, type Snapshot } from './simbridge';
import type { Judged } from './judge';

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

  /** Rewrites the last beat's char (a late in-window press replayed it). */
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
  /** The judged press (or its absence) the beat stepped with. */
  taken: Judged;
  /** Replayed by a press late in the beat's window. */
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
 * A run starts armed: beats pass without stepping until the first on-beat
 * press (a hit), so the log (and the beat count against par) starts with the
 * player's first move. A stumble or an empty beat keeps it armed.
 */
export class Run {
  state: RunState = 'armed';
  endReason: EndReason = '';
  log: RunLog;
  /** history[0] is the spawn; history[n] is the state after beat n. */
  history: Snapshot[];
  private game: SimGame;
  /** What the last clock beat did: passed armed, stepped with this press, or nothing a late press may replay. */
  private lastBeat: 'armed' | Judged | null = null;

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

  /** Called on every clock beat with that beat's judged press. Returns null when nothing stepped. */
  beat(judged: Judged): BeatResult | null {
    if (this.state === 'won' || this.state === 'dead') {
      this.lastBeat = null;
      return null;
    }
    if (this.state === 'armed') {
      // Only an on-beat press starts the run; the wait key counts (it logs '0').
      if (judged.verdict !== 'hit') {
        this.lastBeat = 'armed';
        return null;
      }
      this.state = 'playing';
    }
    this.lastBeat = judged;
    return this.apply(judged, false);
  }

  /**
   * A press late in the last beat's window replays that beat (the judge decides
   * the window). It starts an armed run on that beat, or replaces what the beat
   * stepped when the press adds to it: an empty beat gains an action, a dash the
   * facing way turns into a dash the pressed way, or a step turns into a dash
   * the same way. A stumble, a wait on purpose, a step turned into another
   * step and a won run are never replayed.
   */
  late(judged: Judged): BeatResult | null {
    if (judged.verdict !== 'hit') return null;
    const last = this.lastBeat;
    if (last === 'armed' && this.state === 'armed') {
      this.state = 'playing';
      this.lastBeat = judged;
      return this.apply(judged, true);
    }
    if (last === null || last === 'armed' || this.state === 'won' || !replaces(last, judged.action) || !this.game.undo()) return null;
    this.lastBeat = judged;
    this.history.pop();
    this.state = 'playing';
    this.endReason = '';
    return this.apply(judged, true, true);
  }

  /** Back to the spawn, armed. */
  restart(): void {
    this.game.free();
    this.game = new SimGame(this.sim, this.room, this.relic, this.opts.hp ?? 0);
    this.history = [this.game.initial];
    this.log = new RunLog(this.opts.maxBeats);
    this.state = 'armed';
    this.endReason = '';
    this.lastBeat = null;
  }

  free(): void {
    this.game.free();
  }

  private apply(taken: Judged, late: boolean, replace = false): BeatResult {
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

/** A late press may turn the beat `was` into `action`: it only ever adds to what the beat did. */
function replaces(was: Judged, action: number): boolean {
  if (action === was.action) return false;
  if (was.verdict === 'none') return true; // an empty beat gains an action
  if (was.verdict !== 'hit' || was.action === 0) return false; // a stumble, or a wait on purpose
  if (was.action > 4) return action > 4; // a facing dash turns into a dash the pressed way
  return action === was.action + 4; // a step turns into a dash the same way
}
