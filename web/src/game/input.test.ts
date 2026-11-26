import { describe, expect, it } from 'vitest';
import { InputBuffer, N, E, S, W } from './input';

// Beats land every 160 ms in these tests; t is in ms.
describe('InputBuffer', () => {
  it('applies a tap exactly once', () => {
    const b = new InputBuffer();
    b.down(E, 10);
    b.up(E);
    expect(b.take(160, E)).toEqual({ action: E, source: 'press' });
    expect(b.take(320, E)).toEqual({ action: 0, source: 'none' });
  });

  it('keeps the latest press when several land in one beat', () => {
    const b = new InputBuffer();
    b.down(E, 10);
    b.up(E);
    b.down(S, 40);
    b.up(S);
    expect(b.take(160, E).action).toBe(S);
    expect(b.take(320, E).action).toBe(0);
  });

  it('repeats a held direction every beat', () => {
    const b = new InputBuffer();
    b.down(E, 10);
    expect(b.take(160, E)).toEqual({ action: E, source: 'press' });
    expect(b.take(320, E)).toEqual({ action: E, source: 'held' });
    expect(b.take(480, E)).toEqual({ action: E, source: 'held' });
    b.up(E);
    expect(b.take(640, E)).toEqual({ action: 0, source: 'none' });
  });

  it('lets the newest held direction win and falls back on release', () => {
    const b = new InputBuffer();
    b.down(E, 10);
    expect(b.take(160, E).action).toBe(E);
    b.down(N, 200);
    expect(b.take(320, E)).toEqual({ action: N, source: 'press' });
    expect(b.take(480, N)).toEqual({ action: N, source: 'held' });
    b.up(N);
    expect(b.take(640, N)).toEqual({ action: E, source: 'held' });
  });

  it('falls back to an older held key when the newest is released before the beat, after its tap applies', () => {
    const b = new InputBuffer();
    b.down(E, 10);
    b.take(160, E);
    b.down(S, 200);
    b.up(S);
    expect(b.take(320, E)).toEqual({ action: S, source: 'press' });
    expect(b.take(480, S)).toEqual({ action: E, source: 'held' });
  });

  it('ignores a second down for a key that is already held (OS auto-repeat)', () => {
    const b = new InputBuffer();
    b.down(E, 10);
    expect(b.take(160, E).source).toBe('press');
    expect(b.down(E, 170)).toBeNull();
    expect(b.take(320, E)).toEqual({ action: E, source: 'held' });
  });

  it('never repeats a dash, even with the key held', () => {
    const b = new InputBuffer();
    b.down('dash', 10);
    expect(b.take(160, W)).toEqual({ action: 8, source: 'press' }); // dash in the facing direction
    expect(b.take(320, W)).toEqual({ action: 0, source: 'none' });
    expect(b.down('dash', 400)).toBeNull(); // a fresh press (outside late grace) dashes again
    expect(b.take(480, W).action).toBe(8);
  });

  it('dashes toward the held or buffered direction, then keeps walking the held one', () => {
    const b = new InputBuffer();
    b.down(N, 10);
    b.take(160, E);
    b.down('dash', 200);
    expect(b.take(320, N)).toEqual({ action: 5, source: 'press' });
    expect(b.take(480, N)).toEqual({ action: N, source: 'held' });

    const c = new InputBuffer();
    c.down('dash', 10);
    c.down(S, 20);
    c.up(S);
    expect(c.take(160, E).action).toBe(7);
    expect(c.take(320, S).action).toBe(0);
  });

  describe('late grace', () => {
    it('re-plays a wait when a direction arrives within 50 ms after the beat', () => {
      const b = new InputBuffer();
      expect(b.take(160, E).source).toBe('none');
      expect(b.down(E, 210)).toEqual({ action: E, source: 'press' });
      b.up(E);
      // Consumed by the late beat, so not applied again.
      expect(b.take(320, E)).toEqual({ action: 0, source: 'none' });
    });

    it('does not apply after 50 ms: the press waits for the next beat', () => {
      const b = new InputBuffer();
      b.take(160, E);
      expect(b.down(E, 211)).toBeNull();
      b.up(E);
      expect(b.take(320, E)).toEqual({ action: E, source: 'press' });
    });

    it('only replaces a wait, never a beat that already moved', () => {
      const b = new InputBuffer();
      b.down(E, 10);
      b.take(160, E);
      expect(b.down(S, 170)).toBeNull();
      expect(b.take(320, E).action).toBe(S);
    });

    it('applies once per beat; a second late key is buffered', () => {
      const b = new InputBuffer();
      b.take(160, E);
      expect(b.down(E, 170)).not.toBeNull();
      b.up(E);
      expect(b.down(S, 180)).toBeNull();
      b.up(S);
      expect(b.take(320, E).action).toBe(S);
    });

    it('covers a late dash too', () => {
      const b = new InputBuffer();
      b.take(160, W);
      expect(b.down('dash', 190)).toEqual({ action: 8, source: 'press' });
      expect(b.take(320, W).action).toBe(0);
    });

    it('a held key that came late keeps repeating afterwards', () => {
      const b = new InputBuffer();
      b.take(160, E);
      expect(b.down(N, 175)?.action).toBe(N);
      expect(b.take(320, N)).toEqual({ action: N, source: 'held' });
    });
  });

  describe('wait key', () => {
    it('a tap is a real wait action, applied once', () => {
      const b = new InputBuffer();
      b.down('wait', 10);
      b.up('wait');
      expect(b.take(160, E)).toEqual({ action: 0, source: 'press' });
      expect(b.take(320, E)).toEqual({ action: 0, source: 'none' });
    });

    it('held, it repeats a wait every beat', () => {
      const b = new InputBuffer();
      b.down('wait', 10);
      expect(b.take(160, E)).toEqual({ action: 0, source: 'press' });
      expect(b.take(320, E)).toEqual({ action: 0, source: 'held' });
      expect(b.take(480, E)).toEqual({ action: 0, source: 'held' });
    });

    it('a direction pressed while wait is held wins, and releasing it falls back to waiting', () => {
      const b = new InputBuffer();
      b.down('wait', 10);
      b.take(160, E);
      expect(b.down(N, 260)).toBeNull(); // past late grace: buffered for the next beat
      expect(b.take(320, E)).toEqual({ action: N, source: 'press' });
      expect(b.take(480, N)).toEqual({ action: N, source: 'held' });
      b.up(N);
      expect(b.take(640, N)).toEqual({ action: 0, source: 'held' });
    });

    it('a dash while wait is held goes the facing way', () => {
      const b = new InputBuffer();
      b.down('wait', 10);
      b.down('dash', 20);
      expect(b.take(160, S).action).toBe(7);
      expect(b.take(320, S)).toEqual({ action: 0, source: 'held' });
    });

    it('late grace also replaces an explicit wait', () => {
      const b = new InputBuffer();
      b.down('wait', 10);
      b.up('wait');
      b.take(160, E);
      expect(b.down(E, 190)).toEqual({ action: E, source: 'press' });
    });
  });

  describe('catch-up beats (a long frame stepping several beats)', () => {
    it('use held keys only and never consume a buffered press', () => {
      const b = new InputBuffer();
      b.down(E, 10);
      b.down(S, 20);
      b.up(S);
      b.down('dash', 30);
      expect(b.take(160, E, true)).toEqual({ action: E, source: 'held' });
      expect(b.take(320, E)).toEqual({ action: 7, source: 'press' }); // the buffered dash south is still there
    });

    it('allow no late grace after them', () => {
      const b = new InputBuffer();
      b.take(160, E);
      b.take(320, E, true);
      expect(b.down(E, 330)).toBeNull();
    });
  });

  it('clearPresses drops buffered taps but keeps held keys; releaseAll drops held keys', () => {
    const b = new InputBuffer();
    b.down(E, 10);
    b.down('dash', 20);
    b.clearPresses();
    expect(b.take(160, E)).toEqual({ action: E, source: 'held' });
    b.releaseAll();
    expect(b.take(320, E)).toEqual({ action: 0, source: 'none' });
  });
});
