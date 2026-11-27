import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeatJudge, BOUNCE_MS, OFFSET_KEY, WINDOW_MS, eventTime, loadOffset, nudgeOffset, offsetLabel, saveOffset, type Grid } from './judge';
import { E, N, S, W } from './input';

const grid: Grid = { beatTime: (n) => 1000 + n * 320, period: 320 };
const t = (n: number) => grid.beatTime(n);

let j: BeatJudge;
beforeEach(() => {
  j = new BeatJudge(grid);
});

describe('constants', () => {
  it('uses the designed window and bounce', () => {
    expect(WINDOW_MS).toBe(110);
    expect(BOUNCE_MS).toBe(60);
  });

  it('directions are the sim actions N E S W = 1-4 (a dash adds 4)', () => {
    expect([N, E, S, W]).toEqual([1, 2, 3, 4]);
  });
});

describe('judging a press', () => {
  it('an early press in the window is that beat\'s action', () => {
    expect(j.down(E, t(3) - 100, 2)).toBeNull();
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('a late press in the window replays the stepped beat', () => {
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'none' });
    expect(j.down(N, t(3) + 90, 3)).toEqual({ beat: 3, judged: { action: 1, verdict: 'hit' } });
  });

  it('a press exactly on the window edge is a hit', () => {
    j.down(E, t(3) - 110, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('one gap press is ignored: the next beat takes its in-window press as a hit', () => {
    expect(j.down(E, t(3) + 111, 3)).toBeNull();
    j.down(W, t(4) - 20, 3);
    expect(j.take(4, E)).toEqual({ action: 4, verdict: 'hit' });
  });

  it('one gap press just before a window costs nothing', () => {
    j.down(E, t(3) - 111, 2);
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('two gap presses stumble the next beat, and an in-window press for it is ignored', () => {
    j.down(E, t(3) + 120, 3);
    j.down(W, t(3) + 200, 3);
    expect(j.down(N, t(4), 3)).toBeNull();
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'miss' });
    expect(j.take(5, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('two same-key gap presses more than the bounce time apart stumble the next beat', () => {
    j.down(E, t(3) + 120, 3);
    j.down(E, t(3) + 120 + BOUNCE_MS + 1, 3);
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'miss' });
  });

  it('a gap press and a bounce of it is still one press', () => {
    j.down(E, t(3) + 120, 3);
    j.down(E, t(3) + 120 + BOUNCE_MS, 3);
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('the count resets when a window opens: one gap press on each side of a beat is no stumble', () => {
    j.down(E, t(3) + 120, 3);
    j.down(E, t(4), 3);
    j.down(E, t(4) + 120, 3);
    expect(j.take(4, E)).toEqual({ action: 2, verdict: 'hit' });
    expect(j.take(5, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a second press in a window is ignored', () => {
    j.down(E, t(3) - 50, 2);
    j.down(W, t(3) - 10, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('a late second press does not replay', () => {
    j.down(E, t(3) - 50, 2);
    expect(j.take(3, E).action).toBe(2);
    expect(j.down(W, t(3) + 50, 3)).toBeNull();
  });

  it('a press in a window already stepped by a long frame is ignored, not a miss', () => {
    expect(j.down(E, t(3) + 20, 4)).toBeNull();
    expect(j.take(5, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a stumbled beat takes no replay', () => {
    j.down(E, t(3) + 111, 3);
    j.down(W, t(3) + 160, 3);
    expect(j.take(4, E).verdict).toBe('miss');
    expect(j.down(N, t(4) + 50, 4)).toBeNull();
  });
});

describe('bounce', () => {
  it('a same-key press in a gap, 190 ms after a hit, is one gap press: no stumble', () => {
    j.down(E, t(3) - 50, 2);
    j.down(E, t(3) + 140, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a same-key press within the bounce time is ignored', () => {
    j.down(E, t(3) + 5, 2);
    j.down(E, t(3) + 40, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a same-key press 30 ms after a gap press is not a second press', () => {
    j.down(E, t(3) + 140, 3);
    j.down(E, t(3) + 170, 3);
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a different key within the bounce time is judged as the second press', () => {
    j.down(E, t(3) + 140, 3);
    j.down(W, t(3) + 170, 3);
    expect(j.take(4, E).verdict).toBe('miss');
  });
});

describe('held keys', () => {
  it('never repeat', () => {
    j.down(E, t(3), 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
    expect(j.take(5, E)).toEqual({ action: 0, verdict: 'none' });
  });
});

describe('dash chords', () => {
  it('shift then a direction in one window is that direction\'s dash', () => {
    j.down('dash', t(3) - 80, 2);
    j.down(E, t(3) - 30, 2);
    expect(j.take(3, S)).toEqual({ action: 6, verdict: 'hit' });
  });

  it('a direction then shift in one window is that direction\'s dash', () => {
    j.down(E, t(3) - 80, 2);
    j.down('dash', t(3) - 30, 2);
    expect(j.take(3, S)).toEqual({ action: 6, verdict: 'hit' });
  });

  it('shift held from before the window, then a direction, is a dash', () => {
    j.down('dash', t(2), 1);
    expect(j.take(2, S)).toEqual({ action: 7, verdict: 'hit' });
    j.down(E, t(3) - 20, 2);
    expect(j.take(3, S)).toEqual({ action: 6, verdict: 'hit' });
  });

  it('releasing shift stops the dash', () => {
    j.down('dash', t(2), 1);
    j.up('dash');
    j.down(E, t(3), 2);
    expect(j.take(3, S)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('shift alone dashes the facing direction', () => {
    j.down('dash', t(3), 2);
    expect(j.take(3, S)).toEqual({ action: 7, verdict: 'hit' });
  });

  it('shift alone stepped, then a direction late in the window, replays as that dash', () => {
    j.down('dash', t(3) - 10, 2);
    expect(j.take(3, S)).toEqual({ action: 7, verdict: 'hit' });
    expect(j.down(W, t(3) + 60, 3)).toEqual({ beat: 3, judged: { action: 8, verdict: 'hit' } });
  });

  it('a direction stepped, then shift late in the same window, replays as that dash', () => {
    j.down(E, t(3) - 80, 2);
    expect(j.take(3, S)).toEqual({ action: 2, verdict: 'hit' });
    expect(j.down('dash', t(3) + 30, 3)).toEqual({ beat: 3, judged: { action: 6, verdict: 'hit' } });
  });

  it('the Space variant (a second dash key) replays the same way', () => {
    j.down(W, t(3) - 40, 2);
    j.take(3, S);
    expect(j.down('dash', t(3) + 50, 3)).toEqual({ beat: 3, judged: { action: 8, verdict: 'hit' } });
  });

  it('a second shift late in a window already dashing changes nothing', () => {
    j.down(E, t(3) - 80, 2);
    j.down('dash', t(3) - 70, 2);
    j.take(3, S);
    expect(j.down('dash', t(3) + 30, 3)).toBeNull();
  });

  it('releasing one of two held dash keys keeps the dash', () => {
    j.down('dash', t(1), 0, 'ShiftLeft');
    j.down('dash', t(1) + 20, 0, 'Space');
    j.up('dash', 'ShiftLeft'); // Space still held
    j.down(E, t(3), 2);
    expect(j.take(3, S)).toEqual({ action: 6, verdict: 'hit' });
    j.up('dash', 'Space');
    j.down(E, t(4), 3);
    expect(j.take(4, S)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('a repeated dash down followed by one up leaves nothing held', () => {
    j.down('dash', t(1), 0, 'ShiftLeft');
    j.down('dash', t(1) + 200, 0, 'ShiftLeft'); // auto-repeat that slipped through
    j.up('dash', 'ShiftLeft');
    j.up('dash', 'ShiftLeft'); // a repeated up is harmless
    j.down(E, t(3), 2);
    expect(j.take(3, S)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('releaseKeys after a lost keyup makes the next direction a plain step', () => {
    j.down('dash', t(1), 0, 'ShiftLeft');
    j.releaseKeys(); // window blur: the keyup never arrives
    j.down(E, t(3), 2);
    expect(j.take(3, S)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('a dash key noted while nothing is judged (a pause) is still held for the next press, and judges nothing', () => {
    j.noteHeld('dash', 'ShiftLeft');
    j.noteHeld(E, 'ArrowRight');
    expect(j.take(3, S)).toEqual({ action: 0, verdict: 'none' }); // the direction was not a press
    j.down(E, t(4), 3);
    expect(j.take(4, S)).toEqual({ action: 6, verdict: 'hit' });
    j.up('dash', 'ShiftLeft');
    j.down(E, t(5), 4);
    expect(j.take(5, S)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('a late direction equal to the facing dash changes nothing', () => {
    j.down('dash', t(3) - 10, 2);
    j.take(3, S);
    expect(j.down(S, t(3) + 60, 3)).toBeNull();
  });
});

describe('wait key', () => {
  it('on the beat is a hit with action 0', () => {
    j.down('wait', t(3), 2);
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'hit' });
  });

  it('decides the beat: a later direction in the window is ignored', () => {
    j.down('wait', t(3) - 40, 2);
    j.down(E, t(3) + 10, 2);
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'hit' });
  });
});

describe('offset', () => {
  it('shifts judging by the manual offset', () => {
    j.offsetMs = -200;
    j.down(E, t(3) + 200, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('is a gap press with no offset: ignored, no stumble', () => {
    j.down(E, t(3) + 200, 2);
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'none' });
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
  });
});

describe('before beat 0 and holdUntil', () => {
  it('a press before beat 0\'s window is ignored, not a miss', () => {
    j.down(E, t(0) - 400, -1);
    j.down(E, t(0) - 111, -1);
    expect(j.take(0, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a press in beat 0\'s window counts', () => {
    j.down(E, t(0) - 100, -1);
    expect(j.take(0, E)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('holdUntil ignores earlier presses without a miss and judges its beat normally', () => {
    j.holdUntil(5);
    j.down(E, t(4), 3);
    j.down(E, t(4) + 150, 3);
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
    j.down(W, t(5) - 60, 4);
    expect(j.take(5, E)).toEqual({ action: 4, verdict: 'hit' });
    expect(j.take(6, E)).toEqual({ action: 0, verdict: 'none' });
  });
});

describe('clear', () => {
  it('forgets presses and pending misses', () => {
    j.down(E, t(3) - 50, 2);
    j.down(E, t(5) + 140, 5);
    j.clear();
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'none' });
    expect(j.take(6, E)).toEqual({ action: 0, verdict: 'none' });
  });
});

describe('determinism and memory', () => {
  it('keeps no history for beats long past', () => {
    for (let n = 0; n < 2000; n++) {
      j.down(E, t(n), n - 1);
      j.take(n, E);
    }
    expect(j.take(2000, E)).toEqual({ action: 0, verdict: 'none' });
    expect(j.pending).toBeLessThanOrEqual(3);
  });
});

describe('eventTime', () => {
  it('moves a key event back by how late its handler ran, into the clock domain', () => {
    // Clock in heard time (5000 ahead of perf); the handler runs 80 ms after the event.
    expect(eventTime(6000, 1080, 1000)).toBe(5920);
  });

  it('is clock now when the handler ran at once', () => {
    expect(eventTime(6000, 1000, 1000)).toBe(6000);
  });

  it('never moves a press into the future: a stamp after perf now, or no stamp, is now', () => {
    expect(eventTime(6000, 1000, 1030)).toBe(6000);
    expect(eventTime(6000, 1000, Number.NaN)).toBe(6000);
  });
});

describe('the saved timing offset', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is 0 when nothing is saved', () => {
    expect(loadOffset()).toBe(0);
  });

  it('round-trips through its key', () => {
    saveOffset(-200);
    expect(store.get(OFFSET_KEY)).toBe('-200');
    expect(OFFSET_KEY).toBe('torchbeat.offsetMs');
    expect(loadOffset()).toBe(-200);
  });

  it('is clamped to -300..300 in 10 ms steps, saved and loaded', () => {
    saveOffset(1000);
    expect(loadOffset()).toBe(300);
    saveOffset(-1000);
    expect(loadOffset()).toBe(-300);
    saveOffset(24);
    expect(loadOffset()).toBe(20);
    store.set(OFFSET_KEY, '-37');
    expect(loadOffset()).toBe(-40);
    store.set(OFFSET_KEY, 'loud');
    expect(loadOffset()).toBe(0);
  });

  it('works without storage: loads 0 and saving does not throw', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(loadOffset()).toBe(0);
    expect(() => saveOffset(50)).not.toThrow();
  });
});

describe('the timing control', () => {
  it('Later moves the window later: offsetMs goes down, so a later press is on the beat', () => {
    const later = nudgeOffset(0, 'later');
    expect(later).toBe(-10);
    j.offsetMs = nudgeOffset(nudgeOffset(later, 'later'), 'later'); // -40
    j.down(E, t(3) + 140, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
  });

  it('Earlier moves the window earlier, and both stop at the range', () => {
    expect(nudgeOffset(0, 'earlier')).toBe(10);
    expect(nudgeOffset(300, 'earlier')).toBe(300);
    expect(nudgeOffset(-300, 'later')).toBe(-300);
  });

  it('labels the window shift: later is plus', () => {
    expect(offsetLabel(-20)).toBe('Timing +20 ms');
    expect(offsetLabel(30)).toBe('Timing -30 ms');
    expect(offsetLabel(0)).toBe('Timing 0 ms');
  });
});
