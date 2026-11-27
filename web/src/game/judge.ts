// The beat judge: decides each beat's action from timestamped presses and the
// beat grid, so a step happens only when the player presses on the beat
// (design section 5). Pure and deterministic: no DOM, timers or Date.
//
// - A press within WINDOW_MS of a beat's due time counts for that beat. The
//   first press decides it; a direction plus Shift in one window is a dash.
// - A press outside every window is a miss: the next beat is a stumble (a wait).
// - A same-key press within BOUNCE_MS of the last one is key bounce: ignored.
// - Held keys never repeat; there is no per-beat carry-over of any press.
// Times given to down() are in the grid's clock domain, before offsetMs.

import type { Dir } from './input';

export const WINDOW_MS = 110;
export const BOUNCE_MS = 60;

/** The beat grid the judge reads; the Clock satisfies it. */
export interface Grid {
  beatTime(n: number): number;
  readonly period: number;
}

export type PressKey = Dir | 'wait' | 'dash';
/** none: no press in the window; miss: a stumble. */
export type Verdict = 'hit' | 'miss' | 'none';
export interface Judged {
  action: number;
  verdict: Verdict;
}

/** What was pressed inside one beat's window. */
interface Win {
  dir: Dir | null;
  dash: boolean;
  wait: boolean;
}

const NONE: Judged = { action: 0, verdict: 'none' };

export class BeatJudge {
  /** Manual timing offset in ms, added to every press time. */
  offsetMs = 0;

  private readonly windowMs: number;
  private readonly bounceMs: number;
  private wins = new Map<number, Win>();
  private stumbles = new Set<number>();
  private lastDown = new Map<PressKey, number>();
  private shiftHeld = false;
  private floor = 0;
  private taken: { n: number; judged: Judged; facing: Dir } | null = null;

  constructor(
    private readonly grid: Grid,
    opts: { windowMs?: number; bounceMs?: number } = {},
  ) {
    this.windowMs = opts.windowMs ?? WINDOW_MS;
    this.bounceMs = opts.bounceMs ?? BOUNCE_MS;
  }

  /** Windows and pending stumbles still held (bounded: only the current and next beats). */
  get pending(): number {
    return this.wins.size + this.stumbles.size;
  }

  /**
   * A key went down at time t. `stepped` is the last beat already stepped.
   * Returns a replay for that beat only when the press lands in its window and
   * changes its action (an empty beat gaining one, or a facing-dash turning
   * into a dash in the pressed direction); otherwise null.
   */
  down(key: PressKey, t: number, stepped: number): { beat: number; judged: Judged } | null {
    if (key === 'dash') this.shiftHeld = true;
    const adj = t + this.offsetMs;
    const { grid, windowMs } = this;
    // Before beat 0's window, or before a held beat's window: not judged, not a miss.
    if (adj < grid.beatTime(this.floor) - windowMs) return null;
    const last = this.lastDown.get(key);
    if (last !== undefined && Math.abs(adj - last) <= this.bounceMs) return null;
    this.lastDown.set(key, adj);

    const beat0 = grid.beatTime(0);
    const nearest = Math.round((adj - beat0) / grid.period);
    if (Math.abs(adj - grid.beatTime(nearest)) > windowMs) {
      const stumble = Math.floor((adj - beat0) / grid.period) + 1; // first beat due after the press
      if (stumble > stepped) this.stumbles.add(stumble);
      return null;
    }
    if (nearest < stepped || this.stumbles.has(nearest)) return null;
    this.prune(stepped);

    let win = this.wins.get(nearest);
    if (!win) this.wins.set(nearest, (win = { dir: null, dash: false, wait: false }));
    const before = { ...win };
    if (!this.apply(win, key) || nearest > stepped) return null;

    const fromEmpty = !before.dir && !before.dash && !before.wait;
    const fromFacingDash = before.dash && !before.dir && !before.wait && win.dir !== null;
    if (!fromEmpty && !fromFacingDash) return null;
    const rec = this.taken?.n === nearest ? this.taken : null;
    const facing = rec?.facing ?? 2;
    const action = actionOf(win, facing);
    if (action === (rec?.judged.action ?? 0)) return null;
    const judged: Judged = { action, verdict: 'hit' };
    this.taken = { n: nearest, judged, facing };
    return { beat: nearest, judged };
  }

  up(key: PressKey): void {
    if (key === 'dash') this.shiftHeld = false;
  }

  /** Beat n's action from the presses in its window so far; a Shift-alone dash uses `facing`. */
  take(n: number, facing: Dir): Judged {
    let judged: Judged = NONE;
    if (this.stumbles.has(n)) {
      judged = { action: 0, verdict: 'miss' };
    } else {
      const win = this.wins.get(n);
      if (win && (win.dir || win.dash || win.wait)) judged = { action: actionOf(win, facing), verdict: 'hit' };
    }
    this.taken = { n, judged, facing };
    this.prune(n);
    return judged;
  }

  /** Presses before beat n's window are neither judged nor misses (count-in after a pause). */
  holdUntil(n: number): void {
    this.floor = Math.max(0, n);
  }

  /** Forgets presses and pending misses. Held-key state survives: its keyup still comes. */
  clear(): void {
    this.wins.clear();
    this.stumbles.clear();
    this.lastDown.clear();
    this.taken = null;
    this.floor = 0;
  }

  /** Adds the press to the window by the first-press-decides rule; false when it changed nothing. */
  private apply(win: Win, key: PressKey): boolean {
    if (win.wait) return false;
    if (key === 'wait') {
      if (win.dir || win.dash) return false;
      win.wait = true;
      return true;
    }
    if (key === 'dash') {
      if (win.dash) return false;
      win.dash = true;
      return true;
    }
    if (win.dir) return false;
    win.dir = key;
    if (this.shiftHeld) win.dash = true;
    return true;
  }

  /** Drops state for beats before n; beat n keeps its window for a late replay. */
  private prune(n: number): void {
    for (const k of this.wins.keys()) if (k < n) this.wins.delete(k);
    for (const k of this.stumbles) if (k < n) this.stumbles.delete(k);
  }
}

function actionOf(win: Win, facing: Dir): number {
  if (win.wait) return 0;
  if (win.dir) return win.dir + (win.dash ? 4 : 0);
  return win.dash ? facing + 4 : 0;
}
