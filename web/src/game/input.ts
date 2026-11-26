// Beat-quantized input. Keys arrive any time; the clock takes one action per
// beat. Rules (design section 11):
// - the latest press is buffered for the next beat, so a tap is never lost;
// - a held direction repeats every beat; the newest held direction wins and
//   releasing it falls back to the one held before;
// - dash (Shift/Space) is a press only and never repeats;
// - late grace: a press up to GRACE_MS after a beat that waited replaces that
//   wait (the caller undoes the beat and re-steps).

/** Sim directions: N E S W are actions 1-4; a dash is the direction + 4. */
export type Dir = 1 | 2 | 3 | 4;
export const N: Dir = 1;
export const E: Dir = 2;
export const S: Dir = 3;
export const W: Dir = 4;

export type Source = 'press' | 'held' | 'none';
export interface Taken {
  action: number;
  source: Source;
}

export const GRACE_MS = 50;

export class InputBuffer {
  /** Held directions, oldest first. */
  private held: Dir[] = [];
  private pressDir: Dir | 0 = 0;
  private dashPending = false;
  private lastTakeT = -Infinity;
  private lastWasWait = false;
  private lastFacing: Dir = E;

  constructor(private readonly graceMs = GRACE_MS) {}

  /**
   * A key went down at time t. Returns the action to re-play on the last beat
   * when late grace applies, else null (the press is buffered for the next beat).
   */
  down(key: Dir | 'dash', t: number): Taken | null {
    if (key === 'dash') {
      this.dashPending = true;
    } else {
      if (this.held.includes(key)) return null; // auto-repeat or a missed keyup
      this.held.push(key);
      this.pressDir = key;
    }
    if (this.lastWasWait && t >= this.lastTakeT && t - this.lastTakeT <= this.graceMs) {
      const taken = this.consume(this.lastFacing);
      this.lastWasWait = false;
      return taken;
    }
    return null;
  }

  up(dir: Dir): void {
    const i = this.held.indexOf(dir);
    if (i >= 0) this.held.splice(i, 1);
  }

  /** The action for the beat at time t. facing is the dash direction when no key says otherwise. */
  take(t: number, facing: Dir): Taken {
    this.lastTakeT = t;
    this.lastFacing = facing;
    const taken = this.consume(facing);
    this.lastWasWait = taken.source === 'none';
    return taken;
  }

  /** Newest held direction, or 0. */
  get heldDir(): Dir | 0 {
    return this.held[this.held.length - 1] ?? 0;
  }

  /** Drops buffered presses (on restart); held keys keep working. */
  clearPresses(): void {
    this.pressDir = 0;
    this.dashPending = false;
    this.lastWasWait = false;
  }

  /** Forgets every key (window blur: keyups may never arrive). */
  releaseAll(): void {
    this.held = [];
    this.clearPresses();
  }

  private consume(facing: Dir): Taken {
    const dir = this.pressDir || this.heldDir;
    if (this.dashPending) {
      this.dashPending = false;
      this.pressDir = 0;
      return { action: (dir || facing) + 4, source: 'press' };
    }
    if (this.pressDir) {
      this.pressDir = 0;
      return { action: dir, source: 'press' };
    }
    if (dir) return { action: dir, source: 'held' };
    return { action: 0, source: 'none' };
  }
}
