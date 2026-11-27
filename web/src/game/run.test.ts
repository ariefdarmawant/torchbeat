import { describe, expect, it } from 'vitest';
import { Run, RunLog, MAX_BEATS, type BeatResult } from './run';
import { ROOMS } from './rooms';
import { EV } from './simbridge';
import { BeatJudge, type Grid, type Judged } from './judge';
import { loadNodeSim } from '../test/nodesim';

const cellar = ROOMS[0]!;
const leap = ROOMS.find((r) => r.slug === 'leap')!;
const press = (action: number): Judged => ({ action, verdict: 'hit' });
const none: Judged = { action: 0, verdict: 'none' };
const miss: Judged = { action: 0, verdict: 'miss' };

describe('RunLog', () => {
  it('records one char per beat', () => {
    const log = new RunLog();
    for (const a of [2, 0, 6, 1]) log.push(a);
    expect(log.text).toBe('2061');
    expect(log.length).toBe(4);
  });

  it('fixes the last char for a late in-window press', () => {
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
    run.beat(press(0));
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

  it('a stumble keeps an armed run armed: only a hit starts it', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    expect(run.beat(miss)).toBeNull();
    expect(run.state).toBe('armed');
    expect(run.log.text).toBe('');
    expect(run.beat(press(2))).not.toBeNull();
    expect(run.log.text).toBe('2');
    run.free();
  });

  it('a stumble while playing logs 0 on that beat', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(press(2));
    const r = run.beat(miss)!;
    expect(r.taken).toEqual(miss);
    expect(run.log.text).toBe('20');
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

  it('drives the proof through the BeatJudge, one press per beat, some late in the window', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    const grid: Grid = { beatTime: (n) => 1000 + n * 320, period: 320 };
    const judge = new BeatJudge(grid);
    let facing: 1 | 2 | 3 | 4 = 2;
    let replays = 0;
    for (const [n, c] of [...cellar.proof].entries()) {
      const a = Number(c) as 1 | 2 | 3 | 4;
      if (n % 3 === 1) {
        // Late in the window: the beat steps as a wait, then the press replays it.
        expect(run.beat(judge.take(n, facing))?.taken.verdict ?? 'none').toBe('none');
        const late = judge.down(a, grid.beatTime(n) + 70, n)!;
        expect(late.beat).toBe(n);
        expect(run.late(late.judged)?.late).toBe(true);
        replays++;
      } else {
        judge.down(a, grid.beatTime(n) - 60, n - 1);
        run.beat(judge.take(n, facing));
      }
      facing = a;
    }
    expect(replays).toBeGreaterThan(3);
    expect(run.log.text).toBe(cellar.proof);
    expect(run.state).toBe('won');
    run.free();
  });

  it('a late in-window press replaces a wait: same state as if the key had been on time', async () => {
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
    expect(a.late(press(3))).toBeNull(); // a step is never turned into another step
    a.free();
    b.free();
  });

  it('a late press on an armed beat starts the run on that beat', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(none);
    const r = run.late(press(2))!;
    expect(r.late).toBe(true);
    expect(run.state).toBe('playing');
    expect(run.log.text).toBe('2');
    run.free();
  });

  it('refuses a late press that would turn a step into another step', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(press(2));
    expect(run.late(press(3))).toBeNull();
    expect(run.late(press(6 + 1))).toBeNull(); // a dash another way
    expect(run.log.text).toBe('2');
    run.free();
  });

  it('refuses to replay a stumble or an explicit wait', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    run.beat(press(2));
    run.beat(miss);
    expect(run.late(press(2))).toBeNull();
    run.beat(press(0));
    expect(run.late(press(2))).toBeNull();
    expect(run.log.text).toBe('200');
    run.free();
  });

  it('late replaces a facing dash with a directional dash', async () => {
    const sim = await loadNodeSim();
    const a = new Run(sim, cellar, 0);
    const b = new Run(sim, cellar, 0);
    a.beat(press(2));
    b.beat(press(2));
    a.beat(press(6)); // Shift alone: a dash the facing way (east)
    const fixed = a.late(press(7))!; // then a direction arrived in the window: dash south
    const direct = b.beat(press(7))!;
    expect(fixed.late).toBe(true);
    expect(a.log.text).toBe('27');
    expect(fixed.snap).toEqual(direct.snap);
    a.free();
    b.free();
  });

  it('late turns a step into a dash the same way (Shift arriving after the direction)', async () => {
    const sim = await loadNodeSim();
    const a = new Run(sim, cellar, 0);
    const b = new Run(sim, cellar, 0);
    a.beat(press(2));
    b.beat(press(6));
    expect(a.late(press(6))?.snap).toEqual(b.snap);
    expect(a.log.text).toBe('6');
    a.free();
    b.free();
  });

  it('replays a wait twice in one window: a direction, then Shift turning it into a dash', async () => {
    const sim = await loadNodeSim();
    const a = new Run(sim, cellar, 0);
    const b = new Run(sim, cellar, 0);
    a.beat(press(2));
    b.beat(press(2));
    a.beat(none);
    a.late(press(2));
    const r = a.late(press(6))!;
    expect(r.snap).toEqual(b.beat(press(6))!.snap);
    expect(a.log.text).toBe('26');
    expect(a.history).toHaveLength(3);
    a.free();
    b.free();
  });

  it('refuses a late press once the run is won', async () => {
    const run = new Run(await loadNodeSim(), cellar, 0);
    for (const c of cellar.proof) run.beat(press(Number(c)));
    expect(run.state).toBe('won');
    expect(run.late(press(3))).toBeNull();
    expect(run.log.text).toBe(cellar.proof);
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
