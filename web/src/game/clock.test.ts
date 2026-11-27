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
    if (b === 'stall') throw new Error('unexpected stall');
    out.push(...b);
  }
  return out;
}

/** One poll that must yield exactly one beat (or none). */
function one(clock: Clock): number | null {
  const b = clock.poll();
  if (b === 'stall' || b.length > 1) throw new Error(`expected at most one beat, got ${String(b)}`);
  return b[0] ?? null;
}

describe('Clock', () => {
  it('emits beat 0 on start and then one beat per period', () => {
    const time = new FakeTime(1000);
    const clock = new Clock(160, time);
    clock.start();
    expect(one(clock)).toBe(0);
    expect(one(clock)).toBeNull();
    time.t = 1159;
    expect(one(clock)).toBeNull();
    time.t = 1160;
    expect(one(clock)).toBe(1);
    expect(run(clock, time, 1000 + 160 * 10 - 1)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('emits nothing before start', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    expect(run(clock, time, 1000)).toEqual([]);
  });

  it('a long frame with up to four beats due steps them all, in order', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    clock.start();
    one(clock);
    time.t = 500; // beats 1, 2, 3 fell due in one frame (k = 3)
    expect(clock.poll()).toEqual([1, 2, 3]);
    expect(clock.poll()).toEqual([]);
    time.t = 640;
    expect(clock.poll()).toEqual([4]);
    time.t = 640 + 4 * 160; // k = 4 is still stepped
    expect(clock.poll()).toEqual([5, 6, 7, 8]);
  });

  it('more than four beats due is a stall: it pauses and drops the backlog', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    clock.start();
    one(clock);
    time.t = 1000; // beats 1-6 due (k = 6)
    expect(clock.poll()).toBe('stall');
    expect(clock.paused).toBe(true);
    time.t = 3000;
    expect(clock.poll()).toEqual([]);
    clock.resume();
    expect(clock.poll()).toEqual([]); // the backlog is dropped, not caught up
    time.t = 3040; // beat 19 at 3040
    expect(clock.poll()).toEqual([19]);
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

  it('hold() pauses a running clock until resume(), dropping what fell due (F2)', () => {
    const time = new FakeTime(0);
    const clock = new Clock(160, time);
    clock.hold(); // not started: nothing to hold
    expect(clock.paused).toBe(false);
    clock.start();
    expect(run(clock, time, 500)).toEqual([0, 1, 2, 3]);
    clock.hold();
    expect(clock.paused).toBe(true);
    expect(run(clock, time, 30_000)).toEqual([]); // a long sign-in: no beats, no stall
    clock.resume();
    expect(clock.paused).toBe(false);
    time.t = 30_080; // beat 188 at 30080: the next grid point, no burst
    expect(clock.poll()).toEqual([188]);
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
    expect(one(clock)).toBeNull(); // 5000 sits inside beat 31's window: dropped, no burst
    time.t = 5119;
    expect(one(clock)).toBeNull();
    time.t = 5120;
    expect(one(clock)).toBe(32);
  });

  it('a pause never moves the grid: beatTime(n) is the same before and after hold and resume', () => {
    const time = new FakeTime(0);
    const clock = new Clock(319.15, time);
    clock.start();
    run(clock, time, 1000);
    const before = [10, 50, 200].map((n) => clock.beatTime(n));
    clock.hold();
    time.t = 9000;
    clock.resume();
    expect([10, 50, 200].map((n) => clock.beatTime(n))).toEqual(before);
    expect(clock.lastBeat).toBe(Math.floor(9000 / 319.15)); // the beat just past, not a burst
  });

  it('a negative lead steps each beat that much later, a positive one that much earlier, on the same grid', () => {
    const time = new FakeTime(0);
    const clock = new Clock(320, time);
    clock.start();
    clock.leadMs = -200;
    expect(one(clock)).toBeNull(); // beat 0 is due at 200 now
    time.t = 199;
    expect(one(clock)).toBeNull();
    time.t = 200;
    expect(one(clock)).toBe(0);
    time.t = 519;
    expect(one(clock)).toBeNull();
    time.t = 520;
    expect(one(clock)).toBe(1);
    expect(clock.beatTime(1)).toBe(320); // the grid itself does not move
    clock.leadMs = 300;
    time.t = 640 - 300;
    expect(one(clock)).toBe(2);
    time.t = 960 - 301;
    expect(one(clock)).toBeNull();
    time.t = 960 - 300;
    expect(one(clock)).toBe(3);
  });

  it('a resume drops beats by the same lead', () => {
    const time = new FakeTime(0);
    const clock = new Clock(320, time);
    clock.start();
    clock.leadMs = -200;
    clock.poll();
    clock.hold();
    time.t = 3300; // beat 9 due at 2880 + 200 = 3080, beat 10 at 3400
    clock.resume();
    expect(clock.lastBeat).toBe(9);
    time.t = 3399;
    expect(clock.poll()).toEqual([]);
    time.t = 3400;
    expect(clock.poll()).toEqual([10]);
  });

  it('reports the time since the last emitted beat, from the grid time', () => {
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
      expect(one(clock)).toBeNull();
      audio.t = 5000;
      expect(one(clock)).toBe(2);
      audio.t = 5159;
      expect(one(clock)).toBeNull();
      audio.t = 5160;
      expect(one(clock)).toBe(3);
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
      expect(one(clock)).toBe(1);
      for (let i = 0; i < 50; i++) expect(one(clock)).toBeNull(); // audio frozen
      audio.t = 320;
      expect(one(clock)).toBe(2);
    });

    it('can anchor a later beat, keeping the beats before it on the same grid', () => {
      const perf = new FakeTime(0);
      const clock = new Clock(160, perf);
      clock.start();
      clock.poll(); // beat 0
      const audio = new FakeTime(1000);
      clock.lockTo(audio, 1480, 4); // music starts on beat 4; beat 1 is then due at 1000
      expect(one(clock)).toBe(1);
      audio.t = 1160;
      expect(one(clock)).toBe(2);
      audio.t = 1480;
      expect(clock.poll()).toEqual([3, 4]); // a skipped frame still lands on the grid
    });

    describe('handOver: the audio stalls and the clock falls back to perf time', () => {
      const P = 319.15;
      for (const lead of [-300, 0, 300]) {
        for (const phase of [1, 150, 310]) {
          it(`lead ${lead}, ${phase} ms after a step: the next step is one period on, and the steps keep their grid`, () => {
            let t = 1000;
            const perf: TimeSource = { now: () => t };
            const heard: TimeSource = { now: () => t + 5000 };
            const clock = new Clock(P, perf);
            clock.start();
            clock.lockTo(heard, clock.beatTime(2) + 5000, 2);
            clock.leadMs = lead;
            const steps: number[] = [];
            const frames = (to: number) => {
              for (; t < to; ) {
                t = Math.min(to, t + 1);
                const d = clock.poll();
                if (d === 'stall') throw new Error('stall');
                for (const _ of d) steps.push(t);
              }
            };
            frames(3000);
            const lastStep = steps.at(-1)!;
            frames(lastStep + phase);
            clock.handOver(perf);
            const before = steps.length;
            frames(t + 4 * P);
            const after = steps.slice(before);
            expect(after.length).toBeGreaterThanOrEqual(3);
            // Every step after the switch sits on the same grid as the steps before it (1 ms frames).
            after.forEach((s, k) => expect(Math.abs(s - (lastStep + (k + 1) * P))).toBeLessThanOrEqual(2));
          });
        }
      }

      it('reads the clock as it hands over: the next beat falls at most a period ahead', () => {
        let t = 0;
        const perf: TimeSource = { now: () => t };
        const clock = new Clock(320, perf);
        clock.start();
        clock.poll();
        const frozen: TimeSource = { now: () => 100 }; // a stalled audio clock, far behind
        clock.lockTo(frozen, 320, 1);
        t = 5000;
        clock.handOver(perf);
        expect(clock.beatTime(1)).toBeLessThanOrEqual(5000 + 320);
        expect(clock.beatTime(1)).toBeGreaterThanOrEqual(5000);
      });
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
      expect(one(clock)).toBeNull();
    });
  });
});
