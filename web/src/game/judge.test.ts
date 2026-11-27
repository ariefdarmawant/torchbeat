import { beforeEach, describe, expect, it } from 'vitest';
import { BeatJudge, BOUNCE_MS, WINDOW_MS, type Grid } from './judge';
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

  it('a press just past the edge is a miss that stumbles the next beat, even if a press follows on it', () => {
    expect(j.down(E, t(3) + 111, 3)).toBeNull();
    j.down(E, t(4), 3);
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'miss' });
    expect(j.take(5, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a press in the gap before a beat stumbles that beat', () => {
    j.down(E, t(3) - 111, 2);
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'miss' });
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
    expect(j.take(4, E).verdict).toBe('miss');
    expect(j.down(N, t(4) + 50, 4)).toBeNull();
  });
});

describe('bounce', () => {
  it('a same-key press in a gap, 190 ms after a hit, is a miss', () => {
    j.down(E, t(3) - 50, 2);
    j.down(E, t(3) + 140, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'miss' });
  });

  it('a same-key press within the bounce time is ignored', () => {
    j.down(E, t(3) + 5, 2);
    j.down(E, t(3) + 40, 2);
    expect(j.take(3, E)).toEqual({ action: 2, verdict: 'hit' });
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a same-key press 30 ms after a gap press is not a second miss', () => {
    j.down(E, t(3) + 140, 3);
    j.down(E, t(3) + 170, 3);
    expect(j.take(4, E).verdict).toBe('miss');
    expect(j.take(5, E)).toEqual({ action: 0, verdict: 'none' });
  });

  it('a different key within the bounce time is judged', () => {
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

  it('is a miss with no offset', () => {
    j.down(E, t(3) + 200, 2);
    expect(j.take(3, E)).toEqual({ action: 0, verdict: 'none' });
    expect(j.take(4, E)).toEqual({ action: 0, verdict: 'miss' });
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
