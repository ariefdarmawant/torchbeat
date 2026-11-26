// Beat-quantized input. Keys arrive any time; the clock takes one action per
// beat. Rules (design section 11):
// - the latest press is buffered for the next beat, so a tap is never lost;
// - a held direction repeats every beat; the newest held direction wins and
//   releasing it falls back to the one held before;
// - the wait key (Z or .) is a real action 0: it starts a run, logs '0', and
//   held it repeats like a direction (a direction pressed over it wins);
// - dash (Shift/Space) is a press only and never repeats;
// - late grace: a press up to GRACE_MS after a beat that waited replaces that
//   wait (the caller undoes the beat and re-steps).

/** Sim directions: N E S W are actions 1-4; a dash is the direction + 4. */
export type Dir = 1 | 2 | 3 | 4;
export const N: Dir = 1;
export const E: Dir = 2;
export const S: Dir = 3;
export const W: Dir = 4;

/** Keys that can be held: the four directions and wait. */
export type Hold = Dir | 'wait';

export type Source = 'press' | 'held' | 'none';
export interface Taken {
  action: number;
  source: Source;
}

export const GRACE_MS = 50;

export class InputBuffer {
  /** Held directions and wait, oldest first. */
  private held: Hold[] = [];
  private pressKey: Hold | null = null;
  private dashPending = false;
  private lastTakeT = -Infinity;
  private lastWasWait = false;
  private lastFacing: Dir = E;

  constructor(private readonly graceMs = GRACE_MS) {}

  /**
   * A key went down at time t. Returns the action to re-play on the last beat
   * when late grace applies, else null (the press is buffered for the next beat).
   */
  down(key: Hold | 'dash', t: number): Taken | null {
    if (key === 'dash') {
      this.dashPending = true;
    } else {
      if (this.held.includes(key)) return null; // auto-repeat or a missed keyup
      this.held.push(key);
      this.pressKey = key;
    }
    if (this.lastWasWait && t >= this.lastTakeT && t - this.lastTakeT <= this.graceMs) {
      const taken = this.consume(this.lastFacing);
      this.lastWasWait = false;
      return taken;
    }
    return null;
  }

  up(key: Hold): void {
    const i = this.held.indexOf(key);
    if (i >= 0) this.held.splice(i, 1);
  }

  /**
   * The action for the beat at time t. facing is the dash direction when no key
   * says otherwise. A catch-up beat (stepped late in a long frame) reads held
   * keys only, leaves buffered presses for the next live beat, and allows no
   * late grace.
   */
  take(t: number, facing: Dir, catchUp = false): Taken {
    this.lastTakeT = t;
    this.lastFacing = facing;
    if (catchUp) {
      this.lastWasWait = false;
      const k = this.held[this.held.length - 1];
      return k === undefined ? { action: 0, source: 'none' } : { action: k === 'wait' ? 0 : k, source: 'held' };
    }
    const taken = this.consume(facing);
    this.lastWasWait = taken.action === 0;
    return taken;
  }

  /** Drops buffered presses (on restart); held keys keep working. */
  clearPresses(): void {
    this.pressKey = null;
    this.dashPending = false;
    this.lastWasWait = false;
  }

  /** Forgets every key (window blur: keyups may never arrive). */
  releaseAll(): void {
    this.held = [];
    this.clearPresses();
  }

  private consume(facing: Dir): Taken {
    const key = this.pressKey ?? this.held[this.held.length - 1] ?? null;
    if (this.dashPending) {
      this.dashPending = false;
      this.pressKey = null;
      // Dash toward the pressed or newest held direction (never "wait"), else the facing.
      const dir = typeof key === 'number' ? key : ([...this.held].reverse().find((k): k is Dir => k !== 'wait') ?? facing);
      return { action: dir + 4, source: 'press' };
    }
    const action = (k: Hold) => (k === 'wait' ? 0 : k);
    if (this.pressKey !== null) {
      this.pressKey = null;
      return { action: action(key!), source: 'press' };
    }
    if (key !== null) return { action: action(key), source: 'held' };
    return { action: 0, source: 'none' };
  }
}
