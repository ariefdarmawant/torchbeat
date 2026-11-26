// The frame loop with a fatal-error guard. One exception (a sim bridge error,
// a crashed Go runtime) must not leave a frozen page: the loop stops, reports
// once, and the app shows a message instead of spamming an error every frame.

export type Raf = (cb: (t: number) => void) => number;

export class FrameLoop {
  private stopped = false;

  constructor(
    private readonly frame: (now: number) => void,
    private readonly onFatal: (err: unknown) => void,
    private readonly raf: Raf = (cb) => requestAnimationFrame(cb),
  ) {}

  start(): void {
    this.raf((t) => this.tick(t));
  }

  get running(): boolean {
    return !this.stopped;
  }

  /** Runs an event handler under the same guard. */
  guard(fn: () => void): void {
    if (this.stopped) return;
    try {
      fn();
    } catch (e) {
      this.fail(e);
    }
  }

  private tick(t: number): void {
    if (this.stopped) return;
    try {
      this.frame(t);
    } catch (e) {
      this.fail(e);
      return;
    }
    this.raf((n) => this.tick(n));
  }

  private fail(e: unknown): void {
    if (this.stopped) return;
    this.stopped = true;
    this.onFatal(e);
  }
}
