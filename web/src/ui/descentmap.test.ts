import { describe, expect, it } from 'vitest';
import { floorState } from './descentmap';

describe('floorState', () => {
  it('marks floors cleared by the best attempt today, the next one open, the rest locked', () => {
    expect([1, 2, 3, 4, 5].map((n) => floorState(n, 3, null))).toEqual(['cleared', 'cleared', 'cleared', 'next', 'locked']);
  });

  it('with no attempt today, floor 1 is next', () => {
    expect([1, 2].map((n) => floorState(n, 0, null))).toEqual(['next', 'locked']);
  });

  it('marks the live attempt floor current, over a cleared or locked mark', () => {
    expect([1, 2, 3, 4, 5].map((n) => floorState(n, 4, 2))).toEqual(['cleared', 'current', 'cleared', 'cleared', 'next']);
    expect([5, 6].map((n) => floorState(n, 2, 5))).toEqual(['current', 'locked']);
  });

  it('a full clear leaves nothing next', () => {
    expect(floorState(10, 10, null)).toBe('cleared');
  });
});
