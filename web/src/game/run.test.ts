import { describe, expect, it } from 'vitest';
import { Run, RunLog, MAX_BEATS, bumpAudible, type BeatResult } from './run';
import { ROOMS } from './rooms';
import { EV } from './simbridge';
import { InputBuffer, type Taken } from './input';
import { loadNodeSim } from '../test/nodesim';

const cellar = ROOMS[0]!;
const leap = ROOMS.find((r) => r.slug === 'leap')!;
const press = (action: number): Taken => ({ action, source: 'press' });
const held = (action: number): Taken => ({ action, source: 'held' });
const none: Taken = { action: 0, source: 'none' };

describe('RunLog', () => {
  it('records one char per beat', () => {
    const log = new RunLog();
    for (const a of [2, 0, 6, 1]) log.push(a);
    expect(log.text).toBe('2061');
    expect(log.length).toBe(4);
  });

  it('fixes the last char for late grace', () => {
    const log = new RunLog();
    log.push(2);
    log.push(0);
    log.fixLast(3);
    expect(log.text).toBe('23');
  });

  it('ends on the winning beat and refuses more', () => {
    const log = new RunLog();
    log.push(2);
    log.end();
    expect(log.ended).toBe(true);
    expect(() => log.push(0)).toThrow(/ended/);
    expect(() => log.fixLast(1)).toThrow(/ended/);
    expect(log.text).toBe('2');
  });

  it('takes a lower cap', () => {
    const log = new RunLog(3);
    for (let i = 0; i < 3; i++) log.push(0);
    expect(log.full).toBe(true);
    expect(() => log.push(0)).toThrow(/full/);
    expect(() => new RunLog(MAX_BEATS + 1)).toThrow(/cap/);
    expect(() => new RunLog(0)).toThrow(/cap/);
  });

  it('rejects actions outside 0-8 and caps at the sim limit', () => {
    const log = new RunLog();
    expect(() => log.push(9)).toThrow(/action/);
    for (let i = 0; i < MAX_BEATS; i++) log.push(0);
    expect(log.full).toBe(true);
    expect(() => log.push(0)).toThrow(/full/);
  });
});

describe('Run', () => {
  it('stays armed until the first action, then logs every beat', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    expect(run.beat(none)).toBeNull();
    expect(run.beat(none)).toBeNull();
    expect(run.state).toBe('armed');
    expect(run.log.text).toBe('');
    const r = run.beat(press(2))!;
    expect(run.state).toBe('playing');
    expect(r.snap.hx).toBe(2);
    run.beat(none);
    expect(run.log.text).toBe('20');
    expect(run.history.map((s) => s.beat)).toEqual([0, 1, 2]);
    run.free();
  });

  it('an explicit wait starts the run and logs 0', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    expect(run.beat(none)).toBeNull();
    const r = run.beat(press(0))!;
    expect(r.snap.beat).toBe(1);
    expect(run.state).toBe('playing');
    run.beat(held(0));
    expect(run.log.text).toBe('00');
    run.free();
  });

  it('an explicit wait arriving late on an armed beat starts the run on that beat', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(none);
    expect(run.late(press(0))?.late).toBe(true);
    expect(run.log.text).toBe('0');
    run.free();
  });

  it('plays the Brutes Gate proof with its opening waits character for character', async () => {
    const gate = ROOMS.find((r) => r.slug === 'gate')!;
    expect(gate.proof.startsWith('00')).toBe(true);
    const run = new Run(await loadNodeSim(), gate, 0);
    for (const c of gate.proof) run.beat(press(Number(c)));
    expect(run.state).toBe('won');
    expect(run.log.text).toBe(gate.proof);
    run.free();
  });

  it('plays the Cellar proof to a win and the log ends on the winning beat', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    let last: BeatResult | null = null;
    for (const c of cellar.proof) last = run.beat(press(Number(c)));
    expect(run.state).toBe('won');
    expect(last!.snap.ev & EV.Win).toBeTruthy();
    expect(run.log.text).toBe(cellar.proof);
    expect(run.log.ended).toBe(true);
    expect(run.beat(press(2))).toBeNull();
    expect(run.log.text).toBe(cellar.proof);
    run.free();
  });

  it('drives the proof through the InputBuffer with taps, holds and late keys', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    const input = new InputBuffer();
    const P = 160;
    // Group the proof into runs of one direction and hold each run's key.
    const groups = cellar.proof.match(/(.)\1*/g)!;
    let beat = 0;
    let facing = 2;
    for (const [gi, g] of groups.entries()) {
      const dir = Number(g[0]) as 1 | 2 | 3 | 4;
      if (gi % 2 === 1) {
        // Odd groups: the key comes 30 ms late, after a beat that waited.
        const t = beat * P;
        const r = run.beat(input.take(t, facing as 1 | 2 | 3 | 4));
        expect(r?.taken.source ?? 'none').toBe('none');
        const late = input.down(dir, t + 30)!;
        expect(late).not.toBeNull();
        run.late(late);
      } else {
        input.down(dir, beat * P - 80);
        run.beat(input.take(beat * P, facing as 1 | 2 | 3 | 4));
      }
      beat++;
      for (let i = 1; i < g.length; i++, beat++) run.beat(input.take(beat * P, dir));
      input.up(dir);
      facing = dir;
    }
    expect(run.log.text).toBe(cellar.proof);
    expect(run.state).toBe('won');
    run.free();
  });

  it('late grace replaces a wait: same state as if the key had been on time', async () => {
    const sim = await loadNodeSim();
    const a = new Run(sim, cellar, 0);
    const b = new Run(sim, cellar, 0);
    a.beat(press(2));
    b.beat(press(2));
    a.beat(none); // waited
    const fixed = a.late(press(2))!;
    const direct = b.beat(press(2))!;
    expect(fixed.late).toBe(true);
    expect(a.log.text).toBe('22');
    expect(fixed.snap).toEqual(direct.snap);
    expect(fixed.prev).toEqual(direct.prev);
    expect(a.history).toHaveLength(3);
    expect(a.late(press(3))).toBeNull(); // once per beat
    a.free();
    b.free();
  });

  it('late grace on an armed beat starts the run on that beat', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(none);
    const r = run.late(press(2))!;
    expect(r.late).toBe(true);
    expect(run.state).toBe('playing');
    expect(run.log.text).toBe('2');
    run.free();
  });

  it('refuses late grace after a beat that acted', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(press(2));
    expect(run.late(press(3))).toBeNull();
    expect(run.log.text).toBe('2');
    run.free();
  });

  it('dies in a pit and restarts armed from the spawn', async () => {
    const run = new Run(await loadNodeSim(), leap, 0);
    run.beat(press(2));
    const r = run.beat(press(2))!;
    expect(run.state).toBe('dead');
    expect(run.endReason).toBe('fall');
    expect(r.snap.ev & EV.Fall).toBeTruthy();
    expect(run.beat(press(2))).toBeNull();
    run.restart();
    expect(run.state).toBe('armed');
    expect(run.log.text).toBe('');
    expect(run.history).toHaveLength(1);
    expect(run.snap.beat).toBe(0);
    expect([run.snap.hx, run.snap.hy]).toEqual([1, 7]);
    run.free();
  });

  it('runs out of time at the sim beat cap', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(press(2));
    for (let i = 1; i < MAX_BEATS; i++) run.beat(none);
    expect(run.log.length).toBe(MAX_BEATS);
    expect(run.state).toBe('dead');
    expect(run.endReason).toBe('time');
    run.free();
  });

  it('a descent floor starts from the carried hp, runs out of time at its own cap, and keeps both on restart', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0, { hp: 1, maxBeats: 20 });
    expect([run.snap.hp, run.snap.maxHp]).toEqual([1, 3]);
    run.beat(press(2));
    for (let i = 1; i < 20; i++) run.beat(press(i % 2 ? 4 : 2));
    expect(run.log.length).toBe(20);
    expect(run.state).toBe('dead');
    expect(run.endReason).toBe('time');
    run.restart();
    expect(run.snap.hp).toBe(1);
    run.beat(press(2));
    for (let i = 1; i < 20; i++) run.beat(press(i % 2 ? 4 : 2));
    expect(run.endReason).toBe('time');
    run.free();
  });
});

describe('bumpAudible', () => {
  const res = (taken: Taken, ev: number): BeatResult =>
    ({ taken, late: false, prev: {} as BeatResult['prev'], snap: { ev } as BeatResult['snap'] });

  it('plays the first bump and mutes repeats from a held key', () => {
    const first = res(press(1), EV.Bump);
    expect(bumpAudible(null, first)).toBe(true);
    const again = res(held(1), EV.Bump);
    expect(bumpAudible(first, again)).toBe(false);
    expect(bumpAudible(again, res(held(1), EV.Bump))).toBe(false);
  });

  it('plays again for a fresh press or a different direction', () => {
    const first = res(held(1), EV.Bump);
    expect(bumpAudible(first, res(press(1), EV.Bump))).toBe(true);
    expect(bumpAudible(first, res(held(2), EV.Bump))).toBe(true);
    expect(bumpAudible(res(held(1), EV.Move), res(held(1), EV.Bump))).toBe(true);
  });
});
