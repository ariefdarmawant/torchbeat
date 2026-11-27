// The beat loop between the clock, the judge and the run (design section 5).
// main.ts polls the clock each frame and hands every due beat to beat(); key
// handlers hand presses to press() with the event's own time stamp. Pure of
// the DOM, so it is tested with a fake clock against the real sim.
//
// - Every due beat is judged, catch-up beats of a long frame included; held
//   keys never repeat.
// - A press late in the window of the beat the run last took replays it.
// - The manual offset moves the judge's window and the clock's steps together
//   (Clock.leadMs), so a press late by ear is never dropped by a step that came first.
// - Nothing is judged from a pause() until the count-in after the resume.
// - Judging starts after a count-in: COUNT_IN beats after a resume or a muted
//   start, and, when the music will lock the grid, only once it has (the grid
//   never shifts under a waiting player), or after LOCK_WAIT_MS if it never does.
//   Count-in beats neither judge presses nor step the run.

import type { Clock } from './clock';
import { E, type Dir } from './input';
import { BeatJudge, clampOffset, eventTime, loadOffset, saveOffset, type Judged, type PressKey, type Verdict } from './judge';
import type { BeatResult, Run } from './run';

/** Beats of count-in before judging starts (or restarts after a pause). */
export const COUNT_IN = 2;
/** Longest wait for the music lock before judging starts on the perf grid. */
export const LOCK_WAIT_MS = 2000;

/** The beat as the visuals and the smoke helper read it (meaningful once the clock runs). */
export interface BeatInfo {
  period: number;
  /** The next beat to fall due. */
  next: number;
  /** When it steps, in performance.now() time (whatever the clock's domain): its grid time moved by the offset. */
  nextAt: number;
  /** The verdict of the last beat the run took. */
  lastVerdict: Verdict;
  /** On-beat presses in a row (client-only flavour). */
  streak: number;
  /** Beats left before judging starts: 0 while judging. */
  countIn: number;
  /** Waiting for the music to lock the grid: nothing is judged yet. */
  locking: boolean;
}

/** One judged beat: what the run did with it, and for a replay the result it undid. */
export interface Stepped {
  beat: number;
  judged: Judged;
  res: BeatResult | null;
  undone: BeatResult | null;
}

export class BeatLoop {
  readonly judge: BeatJudge;
  /** The dash direction for Shift alone: the last direction stepped. */
  facing: Dir = E;
  private streak = 0;
  /** The streak before the last taken beat, so a replay of it recounts. */
  private streakBefore = 0;
  private verdict: Verdict = 'none';
  /** The clock beat last handed to the run: only it can be replayed. */
  private fed = -Infinity;
  private last: BeatResult | null = null;
  /** The first beat judged; Infinity while the lock is pending. */
  private from = 0;
  private lockPending = false;
  private lockDeadline = 0;
  /** Paused: presses are not judged until countIn() after the resume. */
  private held = false;

  constructor(
    private readonly clock: Clock,
    private readonly run: () => Run,
    private readonly perf: () => number = () => performance.now(),
    offsetMs: number = loadOffset(),
  ) {
    this.judge = new BeatJudge(clock);
    this.applyOffset(offsetMs);
  }

  get offsetMs(): number {
    return this.judge.offsetMs;
  }

  /** Applies and saves the manual offset (clamped to the control's range). */
  set offsetMs(ms: number) {
    this.applyOffset(ms);
    saveOffset(this.judge.offsetMs);
  }

  /**
   * Beat n fell due. Judges it and, while `live` (the run is in play), past
   * the count-in and not paused, steps the run with it. Null when the run did
   * not take it.
   */
  beat(n: number, live: boolean): Stepped | null {
    if (this.lockPending && this.perf() >= this.lockDeadline) this.lockFailed();
    const judged = this.judge.take(n, this.facing);
    if (n < this.from || !live || this.held) return null;
    const res = this.run().beat(judged);
    this.fed = n;
    this.streakBefore = this.streak;
    this.streak = judged.verdict === 'hit' ? this.streak + 1 : 0;
    this.verdict = judged.verdict;
    if (res) this.took(res);
    return { beat: n, judged, res, undone: null };
  }

  /**
   * A key went down; `stamp` is the event's performance.now() time. Returns
   * the replay when the press, late in the window of the beat the run last
   * took, changed it and `lateOk` (the run may still take it), else null.
   */
  press(key: PressKey, stamp: number, lateOk: boolean, source?: string): Stepped | null {
    // Paused, or resumed but not counted in yet: the heard clock may stand still, so judge nothing.
    if (this.held || this.clock.paused) {
      this.judge.noteHeld(key, source);
      return null;
    }
    const t = eventTime(this.clock.now(), this.perf(), stamp);
    const replay = this.judge.down(key, t, this.clock.lastBeat, source);
    if (!replay || !lateOk || replay.beat !== this.fed) return null;
    const undone = this.last;
    const res = this.run().late(replay.judged);
    if (!res) return null;
    this.streak = this.streakBefore + 1;
    this.verdict = 'hit';
    this.took(res);
    return { beat: replay.beat, judged: replay.judged, res, undone };
  }

  release(key: PressKey, source?: string): void {
    this.judge.up(key, source);
  }

  /** Forgets held dash keys: window blur or a hidden tab, when keyups may never arrive. */
  releaseKeys(): void {
    this.judge.releaseKeys();
  }

  /** Drops presses and pending stumbles, keeping the count-in. */
  clearPresses(): void {
    this.judge.clear();
    this.judge.holdUntil(this.from);
  }

  /** A fresh run of the room: no presses, facing east, no streak. */
  reset(): void {
    this.clearPresses();
    this.facing = E;
    this.streak = 0;
    this.streakBefore = 0;
    this.verdict = 'none';
    this.fed = -Infinity;
    this.last = null;
  }

  /** The game paused (a hidden tab, a hold, a stall): judge nothing until countIn(). */
  pause(): void {
    this.held = true;
  }

  /** Counts in after a start or a resume: judging starts COUNT_IN beats on (or once the pending lock lands). */
  countIn(): void {
    this.held = false;
    if (this.lockPending) {
      this.lockDeadline = this.perf() + LOCK_WAIT_MS; // the wait starts over: the audio was suspended too
      return this.judgeFrom(Infinity);
    }
    this.judgeFrom(this.clock.lastBeat + 1 + COUNT_IN);
  }

  /** The music will lock the grid: judge nothing until locked() (or LOCK_WAIT_MS passes). */
  awaitLock(): void {
    this.lockPending = true;
    this.lockDeadline = this.perf() + LOCK_WAIT_MS;
    this.judgeFrom(Infinity);
  }

  /** The grid is locked to the music from beat n on: count in to it, at least COUNT_IN beats. */
  locked(n: number): void {
    if (!this.lockPending) return;
    this.lockPending = false;
    this.judgeFrom(Math.max(n, this.clock.lastBeat + 1 + COUNT_IN));
  }

  /** The music will not lock (no music, or it took too long): count in on the current grid. */
  lockFailed(): void {
    if (!this.lockPending) return;
    this.lockPending = false;
    this.countIn();
  }

  info(): BeatInfo {
    const next = this.clock.lastBeat + 1;
    return {
      period: this.clock.period,
      next,
      nextAt: this.perf() + (this.clock.beatTime(next) - this.judge.offsetMs - this.clock.now()),
      lastVerdict: this.verdict,
      streak: this.streak,
      countIn: this.lockPending ? COUNT_IN : Math.max(0, this.from - next),
      locking: this.lockPending,
    };
  }

  private applyOffset(ms: number): void {
    this.judge.offsetMs = clampOffset(ms);
    this.clock.leadMs = this.judge.offsetMs;
  }

  private judgeFrom(n: number): void {
    this.from = n;
    this.clearPresses();
  }

  private took(res: BeatResult): void {
    const a = res.taken.action;
    if (a > 0) this.facing = (((a - 1) & 3) + 1) as Dir;
    this.last = res;
  }
}
