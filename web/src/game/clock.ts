// The beat clock. Beat n is due at anchorT + (n - anchorBeat) * period in the
// current time source's domain. Before the music runs the source is
// performance.now(); once it runs, the clock locks to the audio output time so
// beats stay on the music. poll() is called every frame and emits at most one
// beat: a stalled frame drops beats instead of bursting, and a paused clock
// (hidden tab) emits nothing and drops what fell due while paused.

export interface TimeSource {
  /** Current time in ms. */
  now(): number;
}

export const perfTime: TimeSource = { now: () => performance.now() };

export class Clock {
  private anchorT = 0;
  private anchorBeat = 0;
  private last = -1;
  private started = false;
  private hidden = false;
  private held = false; // paused until resume(), set when hidden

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

  /** Milliseconds since the last emitted beat's grid time. */
  sinceBeat(): number {
    return this.src.now() - this.beatTime(this.last);
  }

  /** The newest due beat not yet emitted, or null. */
  poll(): number | null {
    if (!this.started || this.held) return null;
    const due = this.dueIndex();
    if (due <= this.last) return null;
    this.last = due;
    return due;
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

  /** Hiding pauses; showing again does not resume (the player's next key does). */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) this.held = true;
  }

  /** Resumes after a pause. Beats that fell due meanwhile are dropped, not caught up. */
  resume(): void {
    if (this.hidden || !this.held) return;
    this.held = false;
    if (this.started) this.last = Math.max(this.last, this.dueIndex());
  }

  private dueIndex(): number {
    return this.anchorBeat + Math.floor((this.src.now() - this.anchorT) / this.period);
  }
}
