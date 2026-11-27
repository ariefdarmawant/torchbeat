import { describe, expect, it, vi } from 'vitest';
import { FrameLoop } from './loop';
import { Run } from './run';
import { ROOMS } from './rooms';
import type { SimApi } from './simbridge';
import { loadNodeSim } from '../test/nodesim';

/** A frame scheduler the test drives by hand. */
function manualFrames() {
  const queue: ((t: number) => void)[] = [];
  return {
    raf: (cb: (t: number) => void) => {
      queue.push(cb);
      return queue.length;
    },
    tick(t: number) {
      const cb = queue.shift();
      cb?.(t);
      return !!cb;
    },
    get pending() {
      return queue.length;
    },
  };
}

describe('FrameLoop', () => {
  it('runs a frame per animation frame', () => {
    const f = manualFrames();
    const step = vi.fn();
    new FrameLoop(step, () => {}, f.raf).start();
    f.tick(16);
    f.tick(33);
    expect(step.mock.calls.map((c) => c[0])).toEqual([16, 33]);
    expect(f.pending).toBe(1);
  });

  it('a sim exception stops the loop and reports once instead of leaving a dead page', async () => {
    // A bridge whose step throws, as a crashed Go runtime does ("Go program has already exited").
    const real = await loadNodeSim();
    const broken: SimApi = {
      ...real,
      tbNew: real.tbNew,
      tbSnap: real.tbSnap,
      tbStep: () => {
        throw new Error('Go program has already exited');
      },
    };
    const run = new Run(broken, ROOMS[0]!, 0);
    const f = manualFrames();
    const fatal = vi.fn();
    new FrameLoop(() => void run.beat({ action: 2, source: 'press' }), fatal, f.raf).start();
    f.tick(16);
    expect(fatal).toHaveBeenCalledTimes(1);
    expect(String(fatal.mock.calls[0]![0])).toMatch(/already exited/);
    expect(f.pending).toBe(0); // stopped: no error spam every frame
  });

  it('guard() routes event-handler exceptions to the same fatal path', () => {
    const f = manualFrames();
    const fatal = vi.fn();
    const loop = new FrameLoop(() => {}, fatal, f.raf);
    loop.start();
    loop.guard(() => {
      throw new Error('boom');
    });
    expect(fatal).toHaveBeenCalledTimes(1);
    expect(f.tick(16)).toBe(true); // the queued frame sees the loop stopped
    expect(f.pending).toBe(0);
    loop.guard(() => {
      throw new Error('again');
    });
    expect(fatal).toHaveBeenCalledTimes(1);
  });
});
