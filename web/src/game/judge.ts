// The beat judge: decides each beat's action from timestamped presses and the
// beat grid, so a step happens only when the player presses on the beat
// (design section 5). Pure and deterministic: no DOM, timers or Date.
//
// - A press within WINDOW_MS of a beat's due time counts for that beat. The
//   first press decides it; a direction plus Shift in one window is a dash.
// - A single press outside every window does nothing. A second press between
//   the same two windows (mashing) makes the next beat a stumble (a wait).
// - A same-key press within BOUNCE_MS of the last one is key bounce: ignored.
// - Held keys never repeat; there is no per-beat carry-over of any press.
// Times given to down() are in the grid's clock domain, before offsetMs
// (eventTime converts a key event's stamp). The saved manual offset is read and
// written by loadOffset and saveOffset, the only functions here that touch storage.

import type { Dir } from './input';

export const WINDOW_MS = 110;
export const BOUNCE_MS = 60;

/**
 * A key event's time in the clock's domain: clock now, minus how long ago the
 * event happened (perf now minus its stamp, both performance.now() time). A
 * handler that ran late (a long frame, a GC pause) still judges the press when
 * it happened. A stamp from the future, or none, counts as now.
 */
export function eventTime(clockNow: number, perfNow: number, eventStamp: number): number {
  const lag = perfNow - eventStamp;
  return Number.isFinite(lag) && lag > 0 ? clockNow - lag : clockNow;
}

/** localStorage key of the manual timing offset (ms, added to press times). */
export const OFFSET_KEY = 'torchbeat.offsetMs';
export const OFFSET_MAX_MS = 300;
export const OFFSET_STEP_MS = 10;

/** An offset on the 10 ms steps within -300..300; anything unreadable is 0. */
export function clampOffset(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  const stepped = Math.round(ms / OFFSET_STEP_MS) * OFFSET_STEP_MS;
  return Math.max(-OFFSET_MAX_MS, Math.min(OFFSET_MAX_MS, stepped)) || 0; // never -0
}

/** The saved offset, or 0 when nothing (or nothing readable) is saved or storage is blocked. */
export function loadOffset(): number {
  try {
    const v = globalThis.localStorage?.getItem(OFFSET_KEY);
    return v == null || v === '' ? 0 : clampOffset(Number(v));
  } catch {
    return 0;
  }
}

/** Saves the offset (clamped) for this browser; blocked storage keeps it for the page only. */
export function saveOffset(ms: number): void {
  try {
    globalThis.localStorage?.setItem(OFFSET_KEY, String(clampOffset(ms)));
  } catch {
    // storage blocked: the offset lasts until the page closes
  }
}

/**
 * The Earlier and Later buttons. Later is for a beat heard late (Bluetooth
 * headphones): presses come later, so the window moves later, which lowers
 * offsetMs (it is added to press times).
 */
export function nudgeOffset(ms: number, way: 'earlier' | 'later'): number {
  return clampOffset(ms + (way === 'earlier' ? OFFSET_STEP_MS : -OFFSET_STEP_MS));
}

/** The offset as the shift of the window: "Timing +20 ms" is a window 20 ms later (offsetMs -20). */
export function offsetLabel(ms: number): string {
  const shift = -clampOffset(ms) || 0;
  return `Timing ${shift > 0 ? '+' : ''}${shift} ms`;
}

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
  /** Off-window presses so far in each gap, keyed by the beat due after it; a window opening ends its gap. */
  private gapPresses = new Map<number, number>();
  private lastDown = new Map<PressKey, number>();
  /** Dash keys (Shift, Space) currently down, by source id: idempotent, so a repeated down or up cannot stick it. */
  private dashHeld = new Set<string>();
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
   * changes its action: an empty beat gaining one, a facing-dash turning into a
   * dash in the pressed direction, or a plain direction turning into a dash
   * (Shift or Space arriving after it); otherwise null.
   *
   * Call take(stepped) before down(..., stepped) can replay that beat: take
   * records the facing a Shift-alone dash used. For 'dash', pass the physical key
   * (e.code, such as 'ShiftLeft' or 'Space') as `source`: held dash keys are a
   * set, so a repeated down is harmless and Shift plus Space release independently.
   *
   * Known limit: a miss whose stumble beat has already stepped (a long frame
   * delivering the press event late) is dropped, not applied retroactively.
   */
  down(key: PressKey, t: number, stepped: number, source = 'dash'): { beat: number; judged: Judged } | null {
    if (key === 'dash') this.dashHeld.add(source); // before the bounce check: Shift and Space are different keys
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
      if (stumble > stepped) {
        const count = (this.gapPresses.get(stumble) ?? 0) + 1;
        this.gapPresses.set(stumble, count);
        if (count >= 2) this.stumbles.add(stumble);
      }
      return null;
    }
    if (nearest < stepped || this.stumbles.has(nearest)) return null;
    this.prune(stepped);

    let win = this.wins.get(nearest);
    if (!win) this.wins.set(nearest, (win = { dir: null, dash: false, wait: false }));
    const before = { ...win };
    if (!this.apply(win, key) || nearest > stepped) return null;

    const fromEmpty = !before.dir && !before.dash && !before.wait;
    const fromDirOnly = before.dir !== null && !before.dash && !before.wait && win.dash;
    const fromFacingDash = before.dash && !before.dir && !before.wait && win.dir !== null;
    if (!fromEmpty && !fromFacingDash && !fromDirOnly) return null;
    const rec = this.taken?.n === nearest ? this.taken : null;
    const facing = rec?.facing ?? 2;
    const action = actionOf(win, facing);
    if (action === (rec?.judged.action ?? 0)) return null;
    const judged: Judged = { action, verdict: 'hit' };
    this.taken = { n: nearest, judged, facing };
    return { beat: nearest, judged };
  }

  /** A key went down while nothing is judged (a pause): a dash key is still held for the next press; nothing else counts. */
  noteHeld(key: PressKey, source = 'dash'): void {
    if (key === 'dash') this.dashHeld.add(source);
  }

  up(key: PressKey, source = 'dash'): void {
    if (key === 'dash') this.dashHeld.delete(source);
  }

  /** Forgets every held dash key: call on window blur and visibilitychange, when keyups may never arrive. */
  releaseKeys(): void {
    this.dashHeld.clear();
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

  /**
   * Presses before beat n's window are neither judged nor misses (count-in
   * after a pause). On resume call clear() first, then holdUntil(n): clear()
   * resets the hold.
   */
  holdUntil(n: number): void {
    this.floor = Math.max(0, n);
  }

  /** Forgets presses and pending misses. Held dash keys survive (their keyups still come); releaseKeys() drops them. */
  clear(): void {
    this.wins.clear();
    this.stumbles.clear();
    this.gapPresses.clear();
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
    if (this.dashHeld.size > 0) win.dash = true;
    return true;
  }

  /** Drops state for beats before n; beat n keeps its window for a late replay. */
  private prune(n: number): void {
    for (const k of this.wins.keys()) if (k < n) this.wins.delete(k);
    for (const k of this.stumbles) if (k < n) this.stumbles.delete(k);
    for (const k of this.gapPresses.keys()) if (k < n) this.gapPresses.delete(k);
  }
}

function actionOf(win: Win, facing: Dir): number {
  if (win.wait) return 0;
  if (win.dir) return win.dir + (win.dash ? 4 : 0);
  return win.dash ? facing + 4 : 0;
}
