import { describe, expect, it } from 'vitest';
import { aheadTime, BeatSounds, type SoundSink } from './sounds';
import { Run, type BeatResult } from './run';
import { ROOMS } from './rooms';
import { Clock } from './clock';
import { EV, KIND, T, type Mon, type Snapshot } from './simbridge';
import type { Taken } from './input';
import type { Sfx } from '../audio/audio';
import { AHEAD_VOICES, nextCues, trapCues, type TrapCue, type TrapVoice } from '../audio/traps';
import { loadNodeSim } from '../test/nodesim';

const room = (slug: string) => ROOMS.find((r) => r.slug === slug)!;
const width = (slug: string) => room(slug).grid.indexOf('\n');
const press = (action: number): Taken => ({ action, source: 'press' });
const held = (action: number): Taken => ({ action, source: 'held' });
/** A tick in the fake sink's ms. */
const P = 160;

interface Sched {
  key: TrapVoice | Sfx;
  /** When it sounds (fake context ms). */
  t: number;
  ahead: boolean;
  cancelled: boolean;
}

/**
 * Records what BeatSounds asks of the audio engine, on a fake context clock
 * (`now`, ms). Like the engine, a time that has passed plays now, and
 * cancelAhead drops whatever has not started yet.
 */
class Sink implements SoundSink {
  now = 0;
  plays: Sfx[] = [];
  sched: Sched[] = [];
  cancels = 0;
  /** False like a muted engine or a context that is not running: nothing gets scheduled. */
  accepting = true;
  get nowMs(): number {
    return this.now;
  }
  play(name: Sfx): void {
    this.plays.push(name);
  }
  trapAt(cues: readonly TrapCue[], atMs: number): boolean {
    if (!this.accepting) return false;
    const t = Math.max(this.now, atMs);
    for (const c of cues) this.sched.push({ key: c.voice, t, ahead: t > this.now, cancelled: false });
    return true;
  }
  sfxAt(name: Sfx, atMs: number): boolean {
    if (!this.accepting) return false;
    const t = Math.max(this.now, atMs);
    this.sched.push({ key: name, t, ahead: t > this.now, cancelled: false });
    return true;
  }
  cancelAhead(): void {
    this.cancels++;
    for (const s of this.sched) if (s.t > this.now) s.cancelled = true;
  }
  /** What will sound (or has), by tick index. */
  live(): Map<number, (TrapVoice | Sfx)[]> {
    const out = new Map<number, (TrapVoice | Sfx)[]>();
    for (const s of this.sched) {
      if (s.cancelled) continue;
      const b = Math.floor(s.t / P);
      out.set(b, [...(out.get(b) ?? []), s.key].sort());
    }
    return out;
  }
}

/**
 * The glide build's hero sounds (main.ts sounds() at 69b8ba8), without the
 * gargoyle's fireball and the spike rattle (trap voices now) and the arrow
 * release (scheduled a tick ahead now).
 */
function glideHero(res: BeatResult, undone: BeatResult | null, bumpQuiet: boolean): Sfx[] {
  const out: Sfx[] = [];
  const ev = undone ? res.snap.ev & ~undone.snap.ev : res.snap.ev;
  if (ev & EV.Shove) out.push('shove');
  else if (ev & EV.Dash) out.push('dash');
  else if (ev & EV.Move) out.push('step');
  if (ev & EV.Bump && !bumpQuiet) out.push('bump');
  if (ev & EV.Kill) out.push('kill');
  else if (ev & EV.Hit) out.push('hit');
  if (ev & EV.Hurt) out.push('hurt');
  if (ev & EV.Fall) out.push('fall');
  if (ev & EV.Chest) out.push('chest');
  if (ev & EV.Gate) out.push('gate');
  if (ev & EV.Crumble) out.push('crumble');
  return out;
}

/** An arrow left an archer on this tick (the glide build's arrow rule). */
function arrowLeft(res: BeatResult): boolean {
  const snap = res.snap;
  if (!(snap.ev & EV.Fire)) return false;
  const fresh = snap.projs.filter((p) => snap.mons.some((m) => m.alive && m.x === p.x && m.y === p.y));
  return fresh.some((p) => !p.fire);
}

/** Steps a room's proof one tick per P ms through BeatSounds; tick b steps at b * P + 5 (just after it is heard). */
async function playProof(slug: string, sink: Sink, each?: (res: BeatResult, b: number) => void): Promise<BeatResult[]> {
  const r = room(slug);
  const run = new Run(await loadNodeSim(), r, 0);
  const bs = new BeatSounds(sink);
  const out: BeatResult[] = [];
  let b = 0;
  for (const ch of r.proof) {
    b++;
    sink.now = b * P + 5;
    const res = run.beat(press(Number(ch)))!;
    bs.step(res, { undone: null, bumpQuiet: false, w: width(slug), beat: b, nextAt: (b + 1) * P, ends: run.state !== 'playing' });
    each?.(res, b);
    out.push(res);
  }
  run.free();
  return out;
}

const predictable = (cues: TrapCue[]) => cues.filter((c) => AHEAD_VOICES.has(c.voice)).map((c) => c.voice);

describe('BeatSounds', () => {
  it('a muted tick schedules nothing ahead, so the next tick still sounds its beat-bound voices', async () => {
    const r = room('waltz');
    const w = width('waltz');
    const sim = await loadNodeSim();
    // The first tick with a beat-bound cue (spikes), from a dry run.
    const dry = new Run(sim, r, 0);
    let k = 0;
    let want: TrapVoice[] = [];
    for (const ch of r.proof) {
      k++;
      const res = dry.beat(press(Number(ch)))!;
      want = predictable(trapCues(res.prev, res.snap, w));
      if (want.length > 0 && k > 1) break;
    }
    dry.free();
    expect(want.length).toBeGreaterThan(0);

    const run = new Run(sim, r, 0);
    const sink = new Sink();
    const bs = new BeatSounds(sink);
    sink.accepting = false; // muted: every tick before k schedules nothing ahead
    for (let b = 1; b <= k; b++) {
      if (b === k) sink.accepting = true; // unmuted just before tick k
      sink.now = b * P + 5;
      sink.sched = [];
      const res = run.beat(press(Number(r.proof[b - 1])))!;
      bs.step(res, { undone: null, bumpQuiet: false, w, beat: b, nextAt: (b + 1) * P, ends: false });
    }
    run.free();
    expect(sink.sched.filter((x) => !x.ahead).map((x) => x.key)).toEqual(expect.arrayContaining(want));
  });

  it('hero sounds unchanged, the arrow release a tick ahead', async () => {
    let arrows = 0;
    for (const r of ROOMS) {
      const sink = new Sink();
      const results = await playProof(r.slug, sink, (res, b) => {
        expect(sink.plays, `${r.slug} tick ${b}`).toEqual(glideHero(res, null, false));
        expect(sink.plays).not.toContain('fireball');
        expect(sink.plays).not.toContain('spike_rattle');
        expect(sink.plays).not.toContain('arrow');
        sink.plays = [];
      });
      // Every arrow that left on tick b sounds once, at tick b's time.
      const live = sink.live();
      results.forEach((res, i) => {
        const b = i + 1;
        const n = (live.get(b) ?? []).filter((k) => k === 'arrow').length;
        expect(n, `${r.slug} tick ${b}`).toBe(arrowLeft(res) ? 1 : 0);
        if (n) arrows++;
      });
    }
    expect(arrows).toBeGreaterThan(0); // the gallery's archers release
  });

  describe('an aiming archer on its release tick', () => {
    const W = 12;
    const base = (beat: number, hx: number, o: Partial<Snapshot> = {}): Snapshot => ({
      beat, hx, hy: 0, hp: 3, maxHp: 3, inv: 0, dashCd: 0, dashMax: 3, won: false, dead: false, ev: 0,
      damage: 0, kills: 0, chest: false, mons: [], projs: [], tiles: new Uint8Array(W).fill(T.Floor), ...o,
    });
    const archer = (o: Partial<Mon> = {}): Mon => ({ k: KIND.Archer, x: 8, y: 0, hp: 1, alive: true, facing: 3, phase: 0, wind: 1, aim: true, cd: 0, ...o });
    const taken = press(0);
    /** Steps the tick before the release (hero at hx), then the release tick as the sim gave it. */
    function release(hx: number, outcome: 'fire' | 'kill') {
      const sink = new Sink();
      const bs = new BeatSounds(sink);
      const opts = (b: number) => ({ undone: null, bumpQuiet: false, w: W, beat: b, nextAt: (b + 1) * P, ends: false });
      const before = base(3, 5, { mons: [archer({ wind: 2 })] });
      const aiming = base(4, hx, { mons: [archer()] });
      sink.now = 4 * P + 5;
      bs.step({ prev: before, snap: aiming, taken, late: false }, opts(4));
      const aheadArrows = sink.sched.filter((x) => x.key === 'arrow').length;
      sink.plays = [];
      sink.sched = [];
      sink.now = 5 * P + 5;
      const done =
        outcome === 'fire'
          ? base(5, hx, { ev: EV.Fire, mons: [archer({ wind: 0, aim: false })], projs: [{ x: 8, y: 0, dx: -1, dy: 0, fire: false }] })
          : base(5, 7, { ev: EV.Kill | EV.Move, mons: [archer({ alive: false, wind: 0, aim: false })] });
      bs.step({ prev: aiming, snap: done, taken, late: false }, opts(5));
      const arrows = sink.plays.filter((k) => k === 'arrow').length + sink.sched.filter((x) => x.key === 'arrow').length;
      return { aheadArrows, arrows };
    }

    it('a far archer: the arrow is scheduled a tick ahead and not sounded twice', () => {
      expect(release(2, 'fire')).toEqual({ aheadArrows: 1, arrows: 0 });
    });
    it('a close archer that fires: exactly one arrow, on its own tick', () => {
      for (const hx of [6, 7]) expect(release(hx, 'fire'), `hero at ${hx}`).toEqual({ aheadArrows: 0, arrows: 1 });
    });
    it('a close archer the hero kills: no arrow at all', () => {
      for (const hx of [6, 7]) expect(release(hx, 'kill'), `hero at ${hx}`).toEqual({ aheadArrows: 0, arrows: 0 });
    });
    it('a close archer still sounds its arrow when other cues were scheduled ahead', () => {
      // A gargoyle acting next tick makes the tick before schedule a snare ahead (aheadFor is set).
      const sink = new Sink();
      const bs = new BeatSounds(sink);
      const gargoyle = (phase: number): Mon => ({ ...archer(), k: KIND.Gargoyle, x: 0, phase, wind: 0, aim: false });
      const phase = [0, 1, 2, 3].find((ph) => nextCues(base(4, 7, { mons: [gargoyle(ph)] }), W).length > 0)!;
      const aiming = base(4, 7, { mons: [archer(), gargoyle(phase)] });
      sink.now = 4 * P + 5;
      bs.step({ prev: base(3, 7), snap: aiming, taken, late: false }, { undone: null, bumpQuiet: false, w: W, beat: 4, nextAt: 5 * P, ends: false });
      expect(sink.sched.some((x) => x.ahead)).toBe(true);
      sink.plays = [];
      sink.now = 5 * P + 5;
      const done = base(5, 7, { ev: EV.Fire, mons: [archer({ wind: 0, aim: false }), gargoyle(phase)], projs: [{ x: 8, y: 0, dx: -1, dy: 0, fire: false }] });
      bs.step({ prev: aiming, snap: done, taken, late: false }, { undone: null, bumpQuiet: false, w: W, beat: 5, nextAt: 6 * P, ends: false });
      expect(sink.plays.filter((k) => k === 'arrow')).toHaveLength(1);
    });
  });

  it('a quiet bump stays quiet', async () => {
    const run = new Run(await loadNodeSim(), room('cellar'), 0);
    const res = run.beat(press(1))!; // into the wall
    expect(res.snap.ev & EV.Bump).toBeTruthy();
    for (const quiet of [false, true]) {
      const sink = new Sink();
      new BeatSounds(sink).step(res, { undone: null, bumpQuiet: quiet, w: width('cellar'), beat: 1, nextAt: 2 * P, ends: false });
      expect(sink.plays.includes('bump')).toBe(!quiet);
    }
    run.free();
  });

  it('predicted cues are scheduled one tick ahead at the next beat time', async () => {
    const run = new Run(await loadNodeSim(), room('waltz'), 0);
    const sink = new Sink();
    sink.now = 1005;
    const res = run.beat(press(1))!;
    new BeatSounds(sink).step(res, { undone: null, bumpQuiet: false, w: width('waltz'), beat: 6, nextAt: 1120, ends: false });
    const ahead = sink.sched.filter((s) => s.ahead);
    expect(ahead.length).toBeGreaterThan(0);
    for (const s of ahead) expect(s.t).toBe(1120);
    expect(ahead.map((s) => s.key)).toContain('hat');
    run.free();
  });

  it('no double play: every tick sounds exactly the beat-bound voices it gave, once', async () => {
    for (const r of ROOMS) {
      const sink = new Sink();
      const w = width(r.slug);
      const results = await playProof(r.slug, sink);
      const live = sink.live();
      results.forEach((res, i) => {
        const b = i + 1;
        const got = (live.get(b) ?? []).filter((k) => AHEAD_VOICES.has(k as TrapVoice));
        expect(new Set(got).size, `${r.slug} tick ${b}: ${got}`).toBe(got.length);
        const truth = predictable(trapCues(res.prev, res.snap, w)).sort();
        // Accepted: a monster killed (or the room won) on a tick still gives its predicted cue.
        // The shaker's 2-tile reach is judged from where the hero stood a tick earlier.
        const fuzzy = res.snap.won || !!(res.snap.ev & EV.Kill);
        const firm = (v: string[]) => v.filter((k) => k !== 'shaker' || b === 1);
        if (fuzzy) expect(got, `${r.slug} tick ${b}`).toEqual(expect.arrayContaining(firm(truth)));
        else expect(firm(got), `${r.slug} tick ${b}`).toEqual(firm(truth));
      });
      // Nothing is left scheduled past the last tick.
      expect([...live.keys()].every((b) => b <= results.length), r.slug).toBe(true);
    }
  });

  it('the first tick, with nothing scheduled ahead, sounds its own cues now', async () => {
    const run = new Run(await loadNodeSim(), room('waltz'), 0);
    const sink = new Sink();
    sink.now = 805;
    const res = run.beat(press(1))!;
    new BeatSounds(sink).step(res, { undone: null, bumpQuiet: false, w: width('waltz'), beat: 5, nextAt: 960, ends: false });
    const nowKeys = sink.sched.filter((s) => !s.ahead).map((s) => s.key);
    expect(nowKeys).toContain('hat');
    run.free();
  });

  it('reactive cues (aim, windup, strike) sound now, on their own tick', async () => {
    const sink = new Sink();
    await playProof('gallery', sink);
    const clicks = sink.sched.filter((s) => s.key === 'click');
    expect(clicks.length).toBeGreaterThan(0);
    for (const c of clicks) expect(c.ahead).toBe(false);
    const gate = new Sink();
    await playProof('gate', gate);
    const toms = gate.sched.filter((s) => s.key === 'tom' || s.key === 'tomroll');
    expect(toms.map((s) => s.key).sort()).toEqual(['tom', 'tomroll']);
    for (const c of toms) expect(c.ahead).toBe(false);
  });

  it('late grace does not repeat trap cues', async () => {
    const sim = await loadNodeSim();
    const w = width('waltz');
    // Spike Waltz: tick 1 moves, tick 2 waits (scheduling tick 3 ahead), then a
    // late left re-plays tick 2. Tick 2's own cues are not sounded again; tick
    // 3's are re-scheduled from the re-play, once; the hero's step plays.
    const run = new Run(sim, room('waltz'), 0);
    const sink = new Sink();
    const bs = new BeatSounds(sink);
    sink.now = P + 5;
    bs.step(run.beat(press(1))!, { undone: null, bumpQuiet: false, w, beat: 1, nextAt: 2 * P, ends: false });
    sink.now = 2 * P + 5;
    const wait = run.beat(press(0))!;
    bs.step(wait, { undone: null, bumpQuiet: false, w, beat: 2, nextAt: 3 * P, ends: false });
    const before = sink.live();
    sink.plays = [];
    sink.now = 2 * P + 60;
    const late = run.late(press(4))!;
    expect(late.late).toBe(true);
    bs.step(late, { undone: wait, bumpQuiet: false, w, beat: 2, nextAt: 3 * P, ends: false });
    const after = sink.live();
    expect(after.get(2)).toEqual(before.get(2)); // nothing new on the re-played tick
    const t3 = after.get(3) ?? [];
    expect(t3.length).toBeGreaterThan(0);
    expect(new Set(t3).size).toBe(t3.length); // each voice once
    expect(sink.plays).toContain('step');
    run.free();

    // Archers Gallery: a wait out of sight, then a late dash into the archers'
    // row. The wait gave no click; the re-play does, once, now.
    const g = new Run(sim, room('gallery'), 0);
    const gw = width('gallery');
    const gs = new Sink();
    const gb = new BeatSounds(gs);
    for (const [b, a] of [[1, 1], [2, 1]] as const) {
      gs.now = b * P + 5;
      gb.step(g.beat(press(a))!, { undone: null, bumpQuiet: false, w: gw, beat: b, nextAt: (b + 1) * P, ends: false });
    }
    gs.now = 3 * P + 5;
    const gWait = g.beat(press(0))!;
    gb.step(gWait, { undone: null, bumpQuiet: false, w: gw, beat: 3, nextAt: 4 * P, ends: false });
    expect(gs.sched.map((s) => s.key)).not.toContain('click');
    gs.now = 3 * P + 60;
    const gLate = g.late(press(5))!;
    gb.step(gLate, { undone: gWait, bumpQuiet: false, w: gw, beat: 3, nextAt: 4 * P, ends: false });
    expect(gs.sched.filter((s) => s.key === 'click').map((s) => s.ahead)).toEqual([false]);
    g.free();
  });

  it('cancel (restart, room change, pause) drops the cues scheduled ahead', async () => {
    const run = new Run(await loadNodeSim(), room('waltz'), 0);
    const w = width('waltz');
    const sink = new Sink();
    const bs = new BeatSounds(sink);
    sink.now = P + 5;
    bs.step(run.beat(press(1))!, { undone: null, bumpQuiet: false, w, beat: 1, nextAt: 2 * P, ends: false });
    expect(sink.sched.some((s) => s.ahead && !s.cancelled)).toBe(true);
    bs.cancel();
    expect(sink.cancels).toBe(1);
    expect(sink.sched.filter((s) => s.ahead).every((s) => s.cancelled)).toBe(true);
    // The next step finds nothing scheduled for it, so it sounds its own cues now.
    sink.now = 2 * P + 5;
    const n = sink.sched.length;
    bs.step(run.beat(held(4))!, { undone: null, bumpQuiet: false, w, beat: 2, nextAt: 3 * P, ends: false });
    expect(sink.sched.slice(n).filter((s) => !s.ahead).map((s) => s.key)).toContain('hat');
    run.free();
  });

  it('a run that ends schedules nothing ahead', async () => {
    const sink = new Sink();
    const results = await playProof('cellar', sink);
    expect(results.at(-1)!.snap.won).toBe(true);
    expect(sink.sched.every((s) => s.t < (results.length + 1) * P)).toBe(true);
  });

  it('catch-up beats still give one schedule per beat time', async () => {
    const run = new Run(await loadNodeSim(), room('waltz'), 0);
    const w = width('waltz');
    const sink = new Sink();
    const bs = new BeatSounds(sink);
    sink.now = P + 5;
    bs.step(run.beat(press(1))!, { undone: null, bumpQuiet: false, w, beat: 1, nextAt: 2 * P, ends: false });
    // A long frame: ticks 2 and 3 step together, late.
    sink.now = 3 * P + 40;
    for (const b of [2, 3]) {
      bs.step(run.beat(held(4))!, { undone: null, bumpQuiet: false, w, beat: b, nextAt: (b + 1) * P, ends: false });
    }
    const live = sink.live();
    for (const b of [2, 3, 4]) {
      const v = live.get(b) ?? [];
      expect(v.length, `tick ${b}`).toBeGreaterThan(0);
      expect(new Set(v).size, `tick ${b}: ${v}`).toBe(v.length);
    }
    // The two steps scheduled ahead for their own next beats, one tick apart.
    const aheadCalls = [...new Set(sink.sched.filter((s) => s.t >= 3 * P).map((s) => s.t))];
    expect(aheadCalls).toEqual([3 * P + 40, 4 * P]);
    run.free();
  });
});

describe('aheadTime', () => {
  it('locked to the music: the beat time itself (heard ms)', () => {
    const clock = new Clock(160, { now: () => 5000 });
    clock.start();
    expect(aheadTime(clock, true, 123_456, 7)).toBe(clock.beatTime(7));
  });

  it('before the lock: the context clock now, plus what is left until the beat', () => {
    let now = 1000;
    const clock = new Clock(160, { now: () => now });
    clock.start(); // beat 0 at 1000 perf ms
    now = 1100;
    expect(aheadTime(clock, false, 7000, 1)).toBe(7000 + 60);
    now = 1200; // beat 1 already passed: now
    expect(aheadTime(clock, false, 7000, 1)).toBe(7000);
  });
});
