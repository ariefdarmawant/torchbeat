import { describe, expect, it } from 'vitest';
import { quarterPulse } from './fx';

const P = 160;

describe('quarterPulse', () => {
  it('is 1 at a quarter-note tick, fading below half by half a tick later and gone a tick later', () => {
    expect(quarterPulse(1000, 1000, P, 8)).toBe(1);
    expect(quarterPulse(1000 + P / 2, 1000, P, 8)).toBeLessThan(0.5);
    expect(quarterPulse(1000 + P / 2, 1000, P, 8)).toBeGreaterThan(0);
    expect(quarterPulse(1000 + P, 1000, P, 8)).toBe(0);
    expect(quarterPulse(1000 + 3 * P, 1000, P, 8)).toBe(0);
  });

  it('is 0 on ticks that are not quarter notes', () => {
    for (const beat of [1, 2, 3, 5, 6, 7]) expect(quarterPulse(1000, 1000, P, beat), `beat ${beat}`).toBe(0);
    expect(quarterPulse(1000, 1000, P, 0)).toBe(1);
    expect(quarterPulse(1000, 1000, P, 4)).toBe(1);
  });

  it('is 0 before the tick is due', () => {
    expect(quarterPulse(990, 1000, P, 8)).toBe(0);
  });

  it('is 0 with no beat yet (negative beat)', () => {
    expect(quarterPulse(1000, 1000, P, -1)).toBe(0);
  });
});
