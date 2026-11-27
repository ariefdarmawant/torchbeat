import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine, heardNow, MAX_EXTRAPOLATE_MS, stepMs, type AudioClockSample } from './audio';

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

describe('the beat', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is an 8th note: stepMs at 94 BPM is 319.15 ms', () => {
    expect(stepMs(94)).toBeCloseTo(319.15, 2);
  });

  it('beatMs at 94 BPM is 319.15 ms', async () => {
    const manifest = { bpm: 94, music: { file: 'm.ogg', loopStart: 0, loopEnd: 1, gain: 1 }, sfx: {} };
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => manifest }));
    vi.stubGlobal('window', {}); // no AudioContext: the engine loads without one
    const a = await AudioEngine.load('/');
    expect(a.beatMs).toBeCloseTo(319.15, 2);
  });
});
