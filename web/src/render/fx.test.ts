import { describe, expect, it } from 'vitest';
import { ringPhase, ringPoints } from './fx';

describe('ringPhase', () => {
  const period = 319;
  const nextAt = 10_000;

  it('is 1 at the previous beat and closes to 0 at the next', () => {
    expect(ringPhase(nextAt - period, nextAt, period)).toBe(1);
    expect(ringPhase(nextAt - period / 2, nextAt, period)).toBe(0.5);
    expect(ringPhase(nextAt, nextAt, period)).toBe(0);
  });

  it('clamps outside the beat', () => {
    expect(ringPhase(nextAt - 3 * period, nextAt, period)).toBe(1);
    expect(ringPhase(nextAt + 50, nextAt, period)).toBe(0);
  });

  it('is 0 for a period or time it cannot use', () => {
    expect(ringPhase(nextAt - 10, nextAt, 0)).toBe(0);
    expect(ringPhase(nextAt - 10, nextAt, -5)).toBe(0);
    expect(ringPhase(Number.NaN, nextAt, period)).toBe(0);
    expect(ringPhase(nextAt - 10, Number.NaN, period)).toBe(0);
  });
});

describe('ringPoints', () => {
  it('draws a closed pixel ellipse, symmetric, with no pixel twice', () => {
    for (const [rx, ry] of [
      [6, 2],
      [9, 4],
      [14, 6],
    ] as const) {
      const pts = ringPoints(rx, ry);
      const keys = new Set(pts.map(([x, y]) => `${x},${y}`));
      expect(keys.size).toBe(pts.length);
      for (const [x, y] of pts) {
        expect(keys.has(`${-x},${y}`)).toBe(true);
        expect(keys.has(`${x},${-y}`)).toBe(true);
      }
      // The extremes are on it.
      expect(keys.has(`${rx},0`)).toBe(true);
      expect(keys.has(`0,${ry}`)).toBe(true);
      // Closed: every pixel touches another (8-connected) on both sides of the loop.
      for (const [x, y] of pts) {
        let n = 0;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if ((dx || dy) && keys.has(`${x + dx},${y + dy}`)) n++;
        expect(n).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('is a single pixel at radius 0', () => {
    expect(ringPoints(0, 0)).toEqual([[0, 0]]);
  });
});
