import { describe, expect, it } from 'vitest';
import { heardNow, MAX_EXTRAPOLATE_MS, type AudioClockSample } from './audio';

const sample = (o: Partial<AudioClockSample>): AudioClockSample => ({
  running: true,
  contextTime: 2,
  performanceTime: 1000,
  currentTime: 2.04,
  latency: 0.04,
  ...o,
});

describe('heardNow', () => {
  it('extrapolates the output timestamp with performance time while running', () => {
    expect(heardNow(sample({}), 1010)).toBe(2010);
  });

  it('caps the extrapolation, so a stale timestamp cannot run time ahead', () => {
    expect(heardNow(sample({}), 1000 + 5000)).toBe(2000 + MAX_EXTRAPOLATE_MS);
  });

  it('does not extrapolate while suspended: heard time stands still through a pause', () => {
    // Chromium keeps returning the last timestamp while the context is suspended.
    expect(heardNow(sample({ running: false }), 1000 + 60_000)).toBe(2000);
  });

  it('falls back to currentTime minus output latency before the first timestamp', () => {
    expect(heardNow(sample({ performanceTime: 0, contextTime: 0 }), 5000)).toBeCloseTo(2000);
  });
});
