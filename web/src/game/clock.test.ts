import { describe, expect, it } from 'vitest';
import { Clock, type TimeSource } from './clock';

class FakeTime implements TimeSource {
  constructor(public t = 0) {}
  now(): number {
    return this.t;
  }
}

/** Polls like a 60 fps frame loop from the current time up to `until`, collecting emitted beats. */
function run(clock: Clock, time: FakeTime, until: number, frame = 1000 / 60): number[] {
  const out: number[] = [];
  for (; time.t <= until; time.t += frame) {
    const b = clock.poll();
    if (b !== null) out.push(b);
  }
  return out;
}

describe('Clock', () => {
  it('emits beat 0 on start and then one beat per period', () => {
    const time = new FakeTime(1000);
    const clock = new Clock(160, time);
    clock.start();
    expect(clock.poll()).toBe(0);
    expect(clock.poll()).toBeNull();
    time.t = 1159;
    expect(clock.poll()).toBeNull();
    time.t = 1160;
    expect(clock.poll()).toBe(1);
    expect(run(clock, time, 1000 + 160 * 10 - 1)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('emits nothing before start', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    expect(run(clock, time, 1000)).toEqual([]);
  });

  it('never bursts: a stalled frame yields one beat, then the grid continues', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    clock.start();
    clock.poll();
    time.t = 1000; // a 1 s stall
    expect(clock.poll()).toBe(6);
    expect(clock.poll()).toBeNull();
    time.t = 1119;
    expect(clock.poll()).toBeNull();
    time.t = 1120;
    expect(clock.poll()).toBe(7);
  });

  it('emits no beats while hidden, and none until resumed', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    clock.start();
    expect(run(clock, time, 500)).toEqual([0, 1, 2, 3]);
    clock.setHidden(true);
    expect(clock.paused).toBe(true);
    expect(run(clock, time, 5000)).toEqual([]);
    clock.setHidden(false);
    expect(clock.paused).toBe(true); // visible again, but waits for input
    expect(run(clock, time, 6000)).toEqual([]);
  });

  it('does not catch up after resume: the next beat is the next grid point', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    clock.start();
    run(clock, time, 500);
    clock.setHidden(true);
    time.t = 5000;
    clock.setHidden(false);
    clock.resume();
    expect(clock.paused).toBe(false);
    expect(clock.poll()).toBeNull(); // 5000 sits inside beat 31's window: dropped, no burst
    time.t = 5119;
    expect(clock.poll()).toBeNull();
    time.t = 5120;
    expect(clock.poll()).toBe(32);
  });

  it('reports the time since the last emitted beat for late grace', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    clock.start();
    clock.poll();
    time.t = 170;
    clock.poll(); // beat 1, emitted 10 ms late by the frame loop
    time.t = 200;
    expect(clock.sinceBeat()).toBe(40); // measured from the grid time, not the frame
  });

  describe('audio clock mode', () => {
    it('hands over without a gap and then follows the audio time only', () => {
      const perf = new FakeTime(0);
      const clock = new Clock(160, perf);
      clock.start();
      expect(run(clock, perf, 300)).toEqual([0, 1]);
      // Music starts at audio time 5000 ms, aligned to beat 2 (due at perf 320).
      const audio = new FakeTime(4985);
      clock.lockTo(audio, 5000);
      perf.t = 400; // perf time no longer matters
      expect(clock.poll()).toBeNull();
      audio.t = 5000;
      expect(clock.poll()).toBe(2);
      audio.t = 5159;
      expect(clock.poll()).toBeNull();
      audio.t = 5160;
      expect(clock.poll()).toBe(3);
      expect(clock.now()).toBe(5160);
    });

    it('stops when the audio clock stops (a suspended context) and resumes on its grid', () => {
      const perf = new FakeTime(0);
      const clock = new Clock(160, perf);
      clock.start();
      clock.poll();
      const audio = new FakeTime(100);
      clock.lockTo(audio, 160);
      audio.t = 160;
      expect(clock.poll()).toBe(1);
      for (let i = 0; i < 50; i++) expect(clock.poll()).toBeNull(); // audio frozen
      audio.t = 320;
      expect(clock.poll()).toBe(2);
    });

    it('can anchor a later beat, keeping the beats before it on the same grid', () => {
      const perf = new FakeTime(0);
      const clock = new Clock(160, perf);
      clock.start();
      clock.poll(); // beat 0
      const audio = new FakeTime(1000);
      clock.lockTo(audio, 1480, 4); // music starts on beat 4; beat 1 is then due at 1000
      expect(clock.poll()).toBe(1);
      audio.t = 1160;
      expect(clock.poll()).toBe(2);
      audio.t = 1480;
      expect(clock.poll()).toBe(4); // a skipped frame still lands on the grid
    });

    it('can lock while paused and stays paused', () => {
      const perf = new FakeTime(0);
      const clock = new Clock(160, perf);
      clock.start();
      clock.poll();
      clock.setHidden(true);
      const audio = new FakeTime(0);
      clock.lockTo(audio, 160);
      audio.t = 2000;
      expect(clock.poll()).toBeNull();
    });
  });
});
