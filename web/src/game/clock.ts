// The beat clock. Beat n is due at anchorT + (n - anchorBeat) * period in the
// current time source's domain. Before the music runs the source is
// performance.now(); once it runs, the clock locks to the audio output time so
// beats stay on the music. poll() is called every frame. A long frame that
// leaves up to MAX_CATCH_UP beats due returns them all, to be judged and stepped
// in order like any beat; more than that is a stall, which pauses
// the clock and drops the backlog like a hidden tab does. A paused clock emits
// nothing and drops what fell due while paused. leadMs (the manual timing
// offset) moves when beats step without moving the grid: beat n steps once
// now + leadMs reaches its grid time, as the judge's window does.

export interface TimeSource {
  /** Current time in ms. */
  now(): number;
}

export const perfTime: TimeSource = { now: () => performance.now() };

/** Most beats one frame may step; a longer gap pauses instead. */
export const MAX_CATCH_UP = 4;

export class Clock {
  private anchorT = 0;
  private anchorBeat = 0;
  private last = -1;
  private started = false;
  private hidden = false;
  private held = false; // paused until resume(), set when hidden
  /** Beats step when now + leadMs reaches their grid time (the judge adds the same offset to presses). */
  leadMs = 0;

  constructor(
    readonly period: number,
    private src: TimeSource = perfTime,
  ) {}

  /** Starts the grid with beat 0 due now. */
  start(): void {
    this.anchorT = this.src.now();
    this.anchorBeat = 0;
    this.last = -1;
    this.started = true;
    this.held = false;
  }

  get running(): boolean {
    return this.started;
  }

  get paused(): boolean {
    return this.held;
  }

  /** Index of the last emitted beat (-1 before the first). */
  get lastBeat(): number {
    return this.last;
  }

  now(): number {
    return this.src.now();
  }

  /** Time of beat n in the current source's domain. */
  beatTime(n: number): number {
    return this.anchorT + (n - this.anchorBeat) * this.period;
  }

  /** Milliseconds since the last emitted beat stepped (its grid time, moved by leadMs). */
  sinceBeat(): number {
    return this.src.now() + this.leadMs - this.beatTime(this.last);
  }

  /** Beats that fell due since the last poll, oldest first, or 'stall' (now paused) when too many did. */
  poll(): number[] | 'stall' {
    if (!this.started || this.held) return [];
    const due = this.dueIndex();
    if (due <= this.last) return [];
    if (due - this.last > MAX_CATCH_UP) {
      this.last = due;
      this.held = true;
      return 'stall';
    }
    const out: number[] = [];
    for (let b = this.last + 1; b <= due; b++) out.push(b);
    this.last = due;
    return out;
  }

  /**
   * Switches to another time source: beat `beat` (default lastBeat + 1) falls
   * at `at` in that source's ms, and the grid continues from there.
   */
  lockTo(src: TimeSource, at: number, beat = this.last + 1): void {
    this.src = src;
    this.anchorT = at;
    this.anchorBeat = beat;
  }

  /**
   * Hands the grid over to another time source (the audio stalled: back to
   * perf time), keeping the step times continuous: the next beat steps when it
   * would have, at most a period from now, and the steps after it keep their
   * spacing. With a lead the step falls leadMs before the grid time, so the
   * remaining time is measured to the step, not to the grid time.
   */
  handOver(src: TimeSource): void {
    const next = this.last + 1;
    const toStep = Math.min(Math.max(0, this.beatTime(next) - this.leadMs - this.src.now()), this.period);
    this.lockTo(src, src.now() + toStep + this.leadMs, next);
  }

  /** Hiding pauses; showing again does not resume (the player's next key does). */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) this.held = true;
  }

  /** Pauses a started clock until resume() (the page holds the beats: a modal, a text field). */
  hold(): void {
    if (this.started) this.held = true;
  }

  /** Resumes after a pause. Beats that fell due meanwhile are dropped, not caught up. */
  resume(): void {
    if (this.hidden || !this.held) return;
    this.held = false;
    if (this.started) this.last = Math.max(this.last, this.dueIndex());
  }

  private dueIndex(): number {
    return this.anchorBeat + Math.floor((this.src.now() + this.leadMs - this.anchorT) / this.period);
  }
}
