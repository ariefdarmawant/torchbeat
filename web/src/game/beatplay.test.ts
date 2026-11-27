// The beat loop as main.ts drives it: a fake clock, the real BeatJudge and the
// real Run over a launch room or a descent floor. Frames poll the clock and
// judge every due beat; key handlers press with the event's own time stamp.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeatLoop, COUNT_IN, LOCK_WAIT_MS, type Stepped } from './beatloop';
import { Clock, type TimeSource } from './clock';
import { Run } from './run';
import { ROOMS } from './rooms';
import { DescentStore, descentRules } from './descent';
import { DescentSession } from './descentsession';
import { saveOffset, type PressKey } from './judge';
import { loadNodeSim } from '../test/nodesim';
import type { SimApi } from './simbridge';

const P = 319.15;
const cellar = ROOMS[0]!;

/** World time: perf ms. The clock reads it directly (muted, before the lock) or through a heard-time source. */
class World {
  t = 1000;
  /** Heard time stands still while the audio context is suspended (a pause). */
  frozen: number | null = null;
  readonly perf: TimeSource = { now: () => this.t };
  /** Heard time: another domain, 5000 ms ahead of perf. */
  readonly heard: TimeSource = { now: () => this.frozen ?? this.t + 5000 };
}

/** A game as main.ts runs it: frames poll the clock and judge each due beat while the run is live. */
class Game {
  readonly w = new World();
  readonly clock = new Clock(P, this.w.perf);
  readonly loop: BeatLoop;
  readonly steps: Stepped[] = [];
  paused = false;

  constructor(
    public run: Run,
    offsetMs?: number,
  ) {
    this.loop = new BeatLoop(this.clock, () => this.run, () => this.w.t, offsetMs);
  }

  /** The run takes beats while it is armed or playing (main's 'play' mode). */
  get live(): boolean {
    return this.run.state === 'armed' || this.run.state === 'playing';
  }

  /** Frames every ~16 ms up to world time `to`. */
  frames(to: number): void {
    while (this.w.t < to) {
      this.w.t = Math.min(to, this.w.t + 16);
      this.frame();
    }
  }

  frame(): void {
    const due = this.clock.poll();
    if (due === 'stall') throw new Error('unexpected stall');
    for (const b of due) {
      const s = this.loop.beat(b, this.live);
      if (s) this.steps.push(s);
    }
  }

  /** World (perf) time at which beat n is due. */
  at(n: number): number {
    return this.w.t + (this.clock.beatTime(n) - this.clock.now());
  }

  /**
   * A key handler: the event happened at perf `stamp`; the handler runs at
   * `handlerAt` (no frame in between). A late press may replay a beat while the
   * run plays or is dying (main's 'play' and 'dying' modes).
   */
  press(key: PressKey, stamp: number, handlerAt = stamp, release = true): Stepped | null {
    this.w.t = handlerAt;
    const r = this.loop.press(key, stamp, this.run.state !== 'won', 'src');
    if (release) this.loop.release(key, 'src');
    if (r) this.steps.push(r);
    return r;
  }

  /** Presses on beat n (at its due time, offset by `by` ms), framing up to just before it. */
  onBeat(key: PressKey, n: number, by = 0): void {
    const t = this.at(n) + by;
    this.frames(t - 1);
    this.press(key, t);
  }

  /** Plays log action a on beat n: a direction, a wait, or Shift plus a direction for a dash. */
  act(a: number, n: number): void {
    if (a === 0) return this.onBeat('wait', n);
    if (a > 4) this.onBeat('dash', n);
    this.onBeat((((a - 1) & 3) + 1) as 1 | 2 | 3 | 4, n);
  }

  verdictOf(n: number): string | undefined {
    return this.steps.filter((s) => s.beat === n).at(-1)?.judged.verdict;
  }
}

/** Starts the clock with no audio: the count-in runs on the perf grid. */
function muted(g: Game): void {
  g.clock.start();
  g.loop.countIn();
}

let sim: SimApi;
beforeEach(async () => {
  sim = await loadNodeSim();
});

describe('the beat loop', () => {
  it('one early press does not cost a step', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.onBeat(4, COUNT_IN + 1, P / 2); // one stray press between two beats
    g.onBeat(2, COUNT_IN + 2);
    g.frames(g.at(COUNT_IN + 3) + 1);
    expect([g.verdictOf(COUNT_IN + 1), g.verdictOf(COUNT_IN + 2)]).toEqual(['none', 'hit']);
    expect(g.steps.some((s) => s.judged.verdict === 'miss')).toBe(false);
    g.run.free();
  });

  it('mashing costs a step', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.onBeat(4, COUNT_IN + 1, P / 2);
    g.onBeat(2, COUNT_IN + 1, P / 2 + 30);
    g.onBeat(2, COUNT_IN + 2);
    g.frames(g.at(COUNT_IN + 3) + 1);
    expect(g.verdictOf(COUNT_IN + 2)).toBe('miss');
    expect(g.run.log.text.slice(0, 2)).toBe('20');
    g.run.free();
  });

  it('a run with stumbles logs 0 on the stumbled beat, and the descent session accepts the floor log', async () => {
    const day = 20783;
    const m = new Map<string, string>();
    const store = new DescentStore({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }, () => day * 86_400_000);
    const rules = descentRules(sim);
    const session = new DescentSession(sim, store, rules, day);
    const p = session.play();
    const g = new Game(new Run(sim, p.room, p.relic, { hp: p.hp, maxBeats: rules.maxBeats }));
    muted(g);
    const plan = '344' + '841144444333344'; // floor 1's clear, with a stumble after the third step
    let n = COUNT_IN;
    for (const [i, c] of [...plan].entries()) {
      if (i === 3) {
        // Two presses off the beat between two beats (mashing): the next beat stumbles, and a press on it is ignored.
        g.onBeat(4, n - 1, P / 2);
        g.onBeat(2, n - 1, P / 2 + 30);
        g.onBeat(4, n);
        expect(g.verdictOf(n)).toBe(undefined); // not stepped yet: the press waits for the beat
        g.frames(g.at(n) + 1);
        expect(g.verdictOf(n)).toBe('miss');
        n++;
      }
      g.act(Number(c), n);
      n++;
    }
    g.frames(g.at(n));
    expect(g.run.state).toBe('won');
    expect(g.run.log.text).toBe('3440841144444333344');
    const card = session.cleared(p.room.id, g.run.log.text)!;
    expect(card.stamp).toBe('FLOOR 1');
    expect(card.lines[0]).toBe('19 beats, 1 damage.');
    g.run.free();
  });

  it('a press whose handler runs 80 ms late is judged at its event time', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.frames(g.at(COUNT_IN) + 16);
    // Locked to heard time: the clock reads another domain than the event stamps.
    g.clock.lockTo(g.w.heard, g.clock.beatTime(COUNT_IN + 1) + 5000);
    const n = COUNT_IN + 2;
    g.frames(g.at(n) + 10); // beat n stepped: armed, nothing pressed yet
    expect(g.run.state).toBe('armed');
    const due = g.at(n);
    // The key went down 40 ms after the beat, but its handler ran at +120 (outside the window).
    const r = g.press(2, due + 40, due + 120);
    expect(r?.beat).toBe(n);
    expect(r?.judged).toEqual({ action: 2, verdict: 'hit' });
    expect(r?.res?.late).toBe(true);
    expect(g.run.log.text).toBe('2');
    g.frames(g.at(n + 1) + 1);
    expect(g.verdictOf(n + 1)).toBe('none'); // no stumble: it was never judged as a miss
    expect(g.run.log.text).toBe('20');
    g.run.free();
  });

  it('pause then resume never judges a miss and keeps the grid', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.onBeat(2, COUNT_IN + 1);
    // A modal opens mid-beat: the clock holds; keys during the hold, some off the beat.
    g.frames(g.at(COUNT_IN + 2) - P / 2);
    expect(g.run.log.text).toBe('22');
    const grid = [20, 40, 80].map((k) => g.clock.beatTime(k));
    g.clock.hold();
    g.press(3, g.w.t + 40);
    g.press(4, g.w.t + 3000);
    g.frames(g.w.t + 5000);
    const log = g.run.log.text;
    expect(log).toBe('22'); // no beats while held
    // Resume: two beats of count-in, judging from the third.
    g.clock.resume();
    g.loop.countIn();
    const last = g.clock.lastBeat;
    expect(g.loop.info().countIn).toBe(COUNT_IN);
    g.frames(g.at(last + 1) + 1);
    expect(g.loop.info().countIn).toBe(1);
    g.press(4, g.at(last + 1) + P / 2); // off the beat during the count-in: not a miss
    g.onBeat(3, last + 3);
    g.frames(g.at(last + 3) + 1);
    expect(g.verdictOf(last + 3)).toBe('hit');
    expect(g.steps.some((s) => s.judged.verdict === 'miss')).toBe(false);
    expect(g.run.log.text).toBe('223'); // the count-in beats did not step the run
    expect([20, 40, 80].map((k) => g.clock.beatTime(k))).toEqual(grid);
    g.run.free();
  });

  it('muted: judging works on the perf grid', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    expect(g.loop.info().countIn).toBe(COUNT_IN);
    g.press(2, g.at(0)); // during the count-in: ignored
    g.frames(g.at(COUNT_IN) - 200);
    expect(g.run.state).toBe('armed');
    g.onBeat(2, COUNT_IN, -90); // early in the window
    g.onBeat(2, COUNT_IN + 1, 100); // late in the window: a replay
    g.onBeat('wait', COUNT_IN + 2);
    g.frames(g.at(COUNT_IN + 3) + 1); // nothing pressed: a plain wait
    expect(g.run.log.text).toBe('2200');
    expect([COUNT_IN, COUNT_IN + 1, COUNT_IN + 2, COUNT_IN + 3].map((n) => g.verdictOf(n))).toEqual(['hit', 'hit', 'hit', 'none']);
    g.run.free();
  });

  it('catch-up beats in one long frame are judged like any beat: a held key never repeats', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.w.t = g.at(COUNT_IN + 3) + 5; // one long frame: three beats due at once
    g.frame();
    expect(g.run.log.text).toBe('2000');
    g.run.free();
  });

  it('counts the on-beat streak: hits add, a stumble or an empty beat resets, a late replay counts', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.onBeat(2, COUNT_IN + 1, 80);
    expect(g.loop.info()).toMatchObject({ streak: 2, lastVerdict: 'hit' });
    g.onBeat(4, COUNT_IN + 2, P / 2); // mashing between beats
    g.onBeat(2, COUNT_IN + 2, P / 2 + 30);
    g.frames(g.at(COUNT_IN + 3) + 1);
    expect(g.loop.info()).toMatchObject({ streak: 0, lastVerdict: 'miss' });
    g.onBeat(4, COUNT_IN + 4);
    g.frames(g.at(COUNT_IN + 4) + 1);
    expect(g.loop.info()).toMatchObject({ streak: 1, lastVerdict: 'hit' });
    g.frames(g.at(COUNT_IN + 5) + 1);
    expect(g.loop.info()).toMatchObject({ streak: 0, lastVerdict: 'none' });
    g.run.free();
  });

  it('reports the next beat in performance time, whatever the clock domain', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.frames(g.w.t + 400);
    g.clock.lockTo(g.w.heard, g.clock.beatTime(g.clock.lastBeat + 1) + 5000);
    const i = g.loop.info();
    expect(i.period).toBe(P);
    expect(i.next).toBe(g.clock.lastBeat + 1);
    expect(i.nextAt).toBeCloseTo(g.at(i.next), 6);
    expect(i.nextAt).toBeGreaterThan(g.w.t);
    expect(i.nextAt - g.w.t).toBeLessThanOrEqual(P);
    g.run.free();
  });

  it('a restart forgets presses, the facing and the streak, and keeps the count-in', () => {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.frames(g.at(COUNT_IN) + 1);
    g.press(4, g.at(COUNT_IN + 1) - 50);
    g.run.restart();
    g.loop.reset();
    expect(g.loop.info()).toMatchObject({ streak: 0, lastVerdict: 'none' });
    g.frames(g.at(COUNT_IN + 2) + 1);
    expect(g.run.state).toBe('armed');
    g.run.free();
  });
});

describe('pauses and late presses', () => {
  /** Locked to heard time; a hit on beat COUNT_IN, then an empty beat; the clock holds 30 ms after it, heard time frozen. */
  function pausedAfter20(): Game {
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.frames(g.at(1) + 1);
    g.clock.lockTo(g.w.heard, g.clock.beatTime(2) + 5000, 2);
    g.onBeat(2, COUNT_IN);
    g.frames(g.at(COUNT_IN + 1) + 30);
    expect(g.run.log.text).toBe('20');
    g.clock.hold();
    g.loop.pause();
    g.w.frozen = g.w.heard.now();
    g.w.t += 4000; // in the sign-in modal
    return g;
  }

  it('a press while the clock is paused, before the resume and the count-in, judges nothing', () => {
    const g = pausedAfter20();
    expect(g.press(3, g.w.t)).toBeNull(); // the hold lifted; audio.resume() has not resolved
    expect(g.press('dash', g.w.t + 5, g.w.t + 5, false)).toBeNull(); // Shift held through the resume
    expect(g.run.log.text).toBe('20');
    g.w.frozen = null;
    g.clock.lockTo(g.w.heard, g.clock.beatTime(g.clock.lastBeat + 1), g.clock.lastBeat + 1); // heard time runs on from here
    g.clock.resume();
    g.loop.countIn();
    const last = g.clock.lastBeat;
    g.onBeat(3, last + 3);
    g.frames(g.at(last + 4) + 1);
    expect(g.steps.some((s) => s.judged.verdict === 'miss')).toBe(false);
    expect(g.run.log.text).toBe('2070'); // Shift was still held: a dash south
    g.run.free();
  });

  it('a press after the clock resumes but before the count-in starts judges nothing either', () => {
    const g = pausedAfter20();
    g.w.frozen = null;
    g.clock.resume();
    expect(g.press(3, g.w.t)).toBeNull();
    g.frames(g.w.t + 2 * P);
    expect(g.run.log.text).toBe('20');
    expect(g.steps.some((s) => s.judged.verdict === 'miss')).toBe(false);
    g.run.free();
  });

  it('a late press replays the death beat while dying, within its window', () => {
    const g = new Game(new Run(sim, ROOMS.find((r) => r.slug === 'leap')!, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.onBeat(2, COUNT_IN + 1);
    g.frames(g.at(COUNT_IN + 1) + 1);
    expect([g.run.state, g.run.endReason]).toEqual(['dead', 'fall']);
    const r = g.press('dash', g.at(COUNT_IN + 1) + 60);
    expect(r?.beat).toBe(COUNT_IN + 1);
    expect(r?.res?.late).toBe(true);
    expect(g.run.state).toBe('playing'); // the dash leapt the pit
    expect(g.run.log.text).toBe('26');
    g.run.free();
  });

  it('refuses a replay of the death beat once the next beat has stepped', () => {
    const g = new Game(new Run(sim, ROOMS.find((r) => r.slug === 'leap')!, 0));
    muted(g);
    g.onBeat(2, COUNT_IN);
    g.onBeat(2, COUNT_IN + 1);
    g.frames(g.at(COUNT_IN + 2) + 1); // beat COUNT_IN + 2 stepped while dying
    // The key went down 60 ms after the death beat, but its handler ran after the next beat.
    expect(g.press('dash', g.at(COUNT_IN + 1) + 60, g.w.t)).toBeNull();
    // A press in the next beat's window is not a replay of the death beat either.
    expect(g.press(1, g.at(COUNT_IN + 2) + 30, g.w.t + 30)).toBeNull();
    expect([g.run.state, g.run.log.text]).toEqual(['dead', '22']);
    g.run.free();
  });
});

describe('the music lock', () => {
  it('judging waits for the lock, then counts in from the music beat', () => {
    const g = new Game(new Run(sim, cellar, 0));
    g.clock.start();
    g.loop.awaitLock();
    expect(g.loop.info().locking).toBe(true);
    g.onBeat(2, 1);
    g.onBeat(2, 3);
    g.frames(g.at(4) + 1);
    expect(g.run.state).toBe('armed'); // nothing is judged before the lock
    // The music starts on beat 6 (a quarter note), heard time; beats 5 and 6 count in.
    g.clock.lockTo(g.w.heard, g.clock.beatTime(6) + 5000, 6);
    g.loop.locked(6);
    expect(g.loop.info()).toMatchObject({ locking: false, countIn: COUNT_IN });
    g.onBeat(2, 6);
    g.frames(g.at(7) - 200);
    expect(g.run.state).toBe('armed');
    g.onBeat(2, 7);
    g.frames(g.at(7) + 1);
    expect(g.run.log.text).toBe('2');
    g.run.free();
  });

  it('a lock on the next beat still leaves a two-beat count-in; a later music beat waits for it', () => {
    const g = new Game(new Run(sim, cellar, 0));
    g.clock.start();
    g.loop.awaitLock();
    g.frames(g.at(3) + 1);
    g.loop.locked(4);
    expect(g.loop.info().countIn).toBe(COUNT_IN); // judging from beat 6
    g.loop.awaitLock();
    g.loop.locked(10);
    expect(g.loop.info().countIn).toBe(6); // judging from the music's first beat, 10
    g.run.free();
  });

  it('gives up waiting after LOCK_WAIT_MS and judges on the perf grid', () => {
    const g = new Game(new Run(sim, cellar, 0));
    g.clock.start();
    g.loop.awaitLock();
    g.frames(1000 + LOCK_WAIT_MS - 1);
    expect(g.loop.info().locking).toBe(true);
    g.frames(1000 + LOCK_WAIT_MS + P + 1); // checked on the next beat
    const i = g.loop.info();
    expect(i.locking).toBe(false);
    const from = i.next + i.countIn;
    g.onBeat(2, from);
    g.frames(g.at(from) + 1);
    expect(g.run.log.text).toBe('2');
    g.run.free();
  });

  it('a pause while waiting keeps waiting for the lock', () => {
    const g = new Game(new Run(sim, cellar, 0));
    g.clock.start();
    g.loop.awaitLock();
    g.frames(1300);
    g.clock.hold();
    g.frames(1000 + LOCK_WAIT_MS + 500);
    g.clock.resume();
    g.loop.countIn();
    expect(g.loop.info().locking).toBe(true);
    g.run.free();
  });
});

describe('the timing offset moves the window and the step together', () => {
  // The player hears beat n `-off` ms after its grid time and presses `delta` from what they hear.
  const n = COUNT_IN + 1;
  for (const off of [-300, -250, 0, 200, 300]) {
    for (const delta of [-100, 0, 100]) {
      it(`offset ${off}: a press ${delta} ms from the heard beat is a hit${delta > 0 ? ', replayed' : ''}`, () => {
        const g = new Game(new Run(sim, cellar, 0), off);
        muted(g);
        const heard = g.at(n) - off;
        g.frames(heard + delta - 1);
        const r = g.press(2, heard + delta);
        if (delta > 0) expect(r?.res?.late).toBe(true); // the beat stepped on the heard beat, then the press replayed it
        else expect(r).toBeNull();
        g.frames(g.at(n + 2) - off + 1);
        expect(g.verdictOf(n)).toBe('hit');
        expect(g.run.log.text).toBe('200');
        g.run.free();
      });
    }
    it(`offset ${off}: one press just outside the window costs nothing; a second stumbles the next beat`, () => {
      const early = new Game(new Run(sim, cellar, 0), off);
      muted(early);
      early.frames(early.at(n) - off - 126);
      early.press(2, early.at(n) - off - 200);
      early.press(4, early.at(n) - off - 125);
      early.frames(early.at(n + 1) - off + 1);
      expect([early.verdictOf(n), early.run.state]).toEqual(['miss', 'armed']);
      const single = new Game(new Run(sim, cellar, 0), off);
      muted(single);
      single.frames(single.at(n) - off - 126);
      single.press(2, single.at(n) - off - 125);
      single.frames(single.at(n + 1) - off + 1);
      expect([single.verdictOf(n), single.run.state]).toEqual(['none', 'armed']);
      single.run.free();
      const late = new Game(new Run(sim, cellar, 0), off);
      muted(late);
      late.frames(late.at(n) - off + 124);
      expect(late.press(2, late.at(n) - off + 125)).toBeNull();
      late.press(4, late.at(n) - off + 190);
      late.frames(late.at(n + 1) - off + 1);
      expect([late.verdictOf(n), late.verdictOf(n + 1), late.run.state]).toEqual(['none', 'miss', 'armed']);
      early.run.free();
      late.run.free();
    });
  }

  for (const off of [-300, 0, 300]) {
    it(`offset ${off}: a player keeping rhythm through an audio stall and the fall back to perf time still hits`, () => {
      const g = new Game(new Run(sim, cellar, 0), off);
      muted(g);
      g.frames(g.at(1) + 1 - off);
      g.clock.lockTo(g.w.heard, g.clock.beatTime(2) + 5000, 2);
      const n = COUNT_IN + 1;
      const heard0 = g.at(n) - off; // the rhythm the player keeps, in perf time
      const beatAt = (k: number) => heard0 + (k - n) * P;
      g.frames(beatAt(n) - 1);
      g.press(2, beatAt(n));
      g.frames(beatAt(n + 1) + 150);
      g.clock.handOver(g.w.perf); // the audio stalled mid-beat
      for (let k = n + 2; k <= n + 5; k++) {
        g.frames(beatAt(k) - 1);
        g.press(k % 2 ? 2 : 4, beatAt(k) + 20);
      }
      g.frames(beatAt(n + 6));
      expect([n + 2, n + 3, n + 4, n + 5].map((k) => g.verdictOf(k))).toEqual(['hit', 'hit', 'hit', 'hit']);
      expect(g.steps.some((s) => s.judged.verdict === 'miss')).toBe(false);
      g.run.free();
    });
  }

  it('reports the next beat as it steps: with offset -200, 200 ms after its grid time', () => {
    const g = new Game(new Run(sim, cellar, 0), -200);
    muted(g);
    g.frames(g.w.t + 500);
    const i = g.loop.info();
    expect(i.nextAt).toBeCloseTo(g.at(i.next) + 200, 6);
    g.run.free();
  });

  it('a new offset applies to the steps at once', () => {
    const g = new Game(new Run(sim, cellar, 0), 0);
    muted(g);
    g.frames(g.at(4) + 1);
    expect(g.clock.lastBeat).toBe(4);
    g.loop.offsetMs = -300;
    g.frames(g.at(5) + 1);
    expect(g.clock.lastBeat).toBe(4); // beat 5 now steps 300 ms after its grid time
    g.frames(g.at(5) + 300);
    expect(g.clock.lastBeat).toBe(5);
    g.run.free();
  });
});

describe('the timing offset', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offset is loaded and applied', () => {
    saveOffset(-200); // the window 200 ms later: Bluetooth headphones
    const g = new Game(new Run(sim, cellar, 0));
    expect(g.loop.offsetMs).toBe(-200);
    muted(g);
    g.onBeat(2, COUNT_IN, 200);
    g.frames(g.at(COUNT_IN + 1) + 201); // beats step 200 ms after their grid time
    expect(g.verdictOf(COUNT_IN)).toBe('hit');
    expect(g.run.log.text).toBe('20');
    g.run.free();
  });

  it('a press on the beat is off it with a -200 ms offset', () => {
    saveOffset(-200);
    const g = new Game(new Run(sim, cellar, 0));
    muted(g);
    g.onBeat(2, COUNT_IN + 1); // judged 200 ms early: between beats
    g.onBeat(4, COUNT_IN + 1, 70); // a second press in the same gap
    g.frames(g.at(COUNT_IN + 1) + 201); // the beat steps 200 ms after its grid time
    expect(g.verdictOf(COUNT_IN + 1)).toBe('miss');
    expect(g.run.state).toBe('armed');
    g.run.free();
  });

  it('setting the offset applies and saves it, clamped', () => {
    const g = new Game(new Run(sim, cellar, 0));
    g.loop.offsetMs = -1000;
    expect(g.loop.offsetMs).toBe(-300);
    expect(store.get('torchbeat.offsetMs')).toBe('-300');
    g.run.free();
  });
});
