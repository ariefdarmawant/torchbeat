import { describe, expect, it } from 'vitest';
import {
  DescentRun,
  DescentStore,
  betterSummary,
  descentRules,
  floorGhost,
  floorRoom,
  localBest,
  maxHp,
  todayUTC,
  type DescentRules,
  type DescentSummary,
} from './descent';
import { SimGame, descentFloor, replay, type DescentFloor, type RunResult, type SimApi } from './simbridge';
import { loadNodeSim } from '../test/nodesim';

// The descent realm's test vectors (gno/r/tbdev/torchbeat/descent/descent_test.gno),
// copied verbatim: the same logs replayed on the same floors must move the
// attempt exactly as the realm's tests pin, so the two cannot drift silently.
const dayD = 20783; // 2026-11-26, odd: the chest holds Ironheart (relic 2)
const wD1 = '344841144444333344';
const d1D1 = '0' + wD1; // 19 beats, 1 damage
const dead1 = '48';
const wD2 = '222322222221222211612';
const wD3 = '441144334444411811122221144441';
const wD4 = '2333344444441144444414';
const wD5 = '23222112222211122222223333233';
const wD6 = '334447334413384111122514444434433444414'; // the chest floor
const cwD6 = '33444732234448004404481440000000000000022223300017040122225122244454404442833444414';
const wD7 = '233343332222232220011115122233222212';
const wD8 = '3333333222212202111002222222212';
const wD9 = '121112221112230223302333322222222112';
const wD10 = '223633202227332222337223441161212222';
// 2026-11-27, even: the chest (floor 4) holds Featherboots (relic 1).
const wE1 = '14444444411444';
const wE2 = '44144444333344444110444';
const wE3 = '1144841440433333444333';
const cwE4 = '1144444433033334441122211118444440333300444333';
const wE5 = '23222122222222111122221';

const RULES: DescentRules = { floors: 10, maxBeats: 240 };

/** Replays log on the attempt's current floor from its HP and relic, as the realm's Reveal does, and applies it. */
function play(sim: SimApi, run: DescentRun, log: string): ReturnType<DescentRun['next']> {
  const f = descentFloor(sim, run.day, run.floor);
  const res = replay(sim, f, run.relic, log, run.hp);
  return run.next(log, res, f);
}

function playAll(sim: SimApi, run: DescentRun, ...logs: string[]): void {
  for (const l of logs) expect(play(sim, run, l)).not.toBe('dead');
}

const clear = (beats: number, damage: number, chest = false): RunResult => ({
  cleared: true,
  beats,
  damage,
  kills: 0,
  chest,
  route: 0,
  failBeat: 0,
  reason: '',
});
const plain: Pick<DescentFloor, 'hasChest' | 'chestRelic'> = { hasChest: false, chestRelic: 2 };

describe('DescentRun against the realm vectors (real wasm)', () => {
  it('reads the rules from the sim', async () => {
    expect(descentRules(await loadNodeSim())).toEqual(RULES);
  });

  it('carries HP and heals 1 on arriving at floor 4 (TestFloorClearAdvancesAndCarriesHP, TestHealOnFloors4And8)', async () => {
    const sim = await loadNodeSim();
    const a = new DescentRun(dayD, 1, RULES);
    expect([a.floor, a.hp, a.relic]).toEqual([1, 3, 0]);
    expect(play(sim, a, d1D1)).toBe('next');
    expect([a.floor, a.hp, a.beats, a.damage]).toEqual([2, 2, 19, 1]);
    // HP carries into floor 2, and a zero-damage clear keeps it.
    expect(play(sim, a, wD2)).toBe('next');
    expect([a.floor, a.hp, a.beats, a.damage]).toEqual([3, 2, 40, 1]);
    play(sim, a, wD3);
    expect([a.floor, a.hp]).toEqual([4, 3]);
    // Ironheart (max 4) from the floor 6 chest, then floor 8 heals to 4.
    playAll(sim, a, wD4, wD5, cwD6);
    expect([a.relic, a.hp]).toEqual([2, 3]);
    play(sim, a, wD7);
    expect([a.floor, a.hp]).toEqual([8, 4]);
    expect(a.logs).toEqual([d1D1, wD2, wD3, wD4, wD5, cwD6, wD7]);
    // Each clear keeps the relic and HP it started from (what a ghost or dare replays).
    expect(a.clears.map((c) => [c.floor, c.relic, c.hp])).toEqual([
      [1, 0, 3],
      [2, 0, 2],
      [3, 0, 2],
      [4, 0, 3],
      [5, 0, 3],
      [6, 0, 3],
      [7, 2, 3],
    ]);

    // A heal never passes the relic's max HP.
    const b = new DescentRun(dayD, 1, RULES);
    playAll(sim, b, wD1, wD2, wD3);
    expect([b.floor, b.hp]).toEqual([4, 3]);
  });

  it('clears all 10 floors on the witnesses and ends done (TestFullDescent)', async () => {
    const sim = await loadNodeSim();
    const a = new DescentRun(dayD, 1, RULES);
    const logs = [wD1, wD2, wD3, wD4, wD5, wD6, wD7, wD8, wD9];
    playAll(sim, a, ...logs);
    expect(play(sim, a, wD10)).toBe('done');
    expect(a.ended).toBe('cleared');
    expect(a.floor).toBe(10);
    expect(a.cleared).toBe(10);
    expect(a.relic).toBe(0); // the witness skips the chest
    expect(a.beats).toBe([...logs, wD10].join('').length);
    expect(a.damage).toBe(0);
    expect(() => a.next(wD1, clear(18, 0), plain)).toThrow(/ended/);
  });

  it('a death ends the attempt and adds nothing (TestDeathEndsAttempt)', async () => {
    const sim = await loadNodeSim();
    const a = new DescentRun(dayD, 1, RULES);
    expect(play(sim, a, dead1)).toBe('dead');
    expect(a.ended).toBe('dead');
    expect(a.reason).toBe('dead');
    expect([a.floor, a.cleared, a.beats, a.damage, a.hp]).toEqual([1, 0, 0, 0, 0]);
    expect(() => play(sim, a, wD1)).toThrow(/ended/);

    // A death after a clear keeps the clear; the dying run adds nothing to the totals.
    const b = new DescentRun(dayD, 1, RULES);
    play(sim, b, wD1);
    expect(b.next('22', { ...clear(2, 3), cleared: false, reason: 'dead' }, plain)).toBe('dead');
    expect([b.cleared, b.beats, b.damage]).toEqual([1, 18, 0]);
  });

  it('the chest relic carries and clamps HP to its max (TestChestRelicCarries)', async () => {
    const sim = await loadNodeSim();
    const a = new DescentRun(dayD + 1, 1, RULES);
    playAll(sim, a, wE1, wE2, wE3);
    expect(a.hp).toBe(3);
    play(sim, a, cwE4);
    expect([a.relic, a.hp, a.floor]).toEqual([1, 2, 5]); // clamped to Featherboots' max
    play(sim, a, wE5);
    expect([a.floor, a.relic]).toEqual([6, 1]);
    expect(a.clears.slice(3).map((c) => [c.floor, c.relic, c.hp])).toEqual([
      [4, 0, 3],
      [5, 1, 2],
    ]);

    // Passing the chest by leaves the relic alone.
    const c = new DescentRun(dayD + 1, 1, RULES);
    playAll(sim, c, wE1, wE2, wE3, '1144444433841131128144333300444333');
    expect(c.relic).toBe(0);
  });

  // Deliberately not the realm's outcome: the realm refuses a full-length log that
  // does not clear (TestLogCapBoundary: "run:unfinished", the attempt stays live),
  // while the client ends the attempt there, out of time (controller ruling 2).
  it('a floor run that uses every beat without clearing ends the attempt out of time (the client side of TestLogCapBoundary)', async () => {
    const sim = await loadNodeSim();
    const a = new DescentRun(dayD, 1, RULES);
    expect(play(sim, a, '0'.repeat(RULES.maxBeats))).toBe('dead');
    expect(a.ended).toBe('dead');
    expect(a.reason).toBe('time');
    // A shorter unfinished run is refused, as the realm refuses it (run:unfinished), and changes nothing.
    const b = new DescentRun(dayD, 1, RULES);
    expect(() => play(sim, b, '0')).toThrow(/run:unfinished/);
    expect([b.ended, b.floor]).toEqual(['', 1]);
    expect(() => b.next('0'.repeat(RULES.maxBeats + 1), clear(1, 0), plain)).toThrow(/log/);
    expect(() => b.next('9', clear(1, 0), plain)).toThrow(/log/);
  });

  it('only an unfinished run at exactly the cap is out of time; any other reason is refused', () => {
    const notCleared = (reason: string): RunResult => ({ ...clear(0, 0), cleared: false, reason });
    const full = '0'.repeat(RULES.maxBeats);
    for (const reason of ['trailing', 'map:size', 'char']) {
      const a = new DescentRun(dayD, 1, RULES);
      expect(() => a.next(full, notCleared(reason), plain), reason).toThrow(`run:${reason}`);
      expect(a.ended).toBe('');
    }
    const d = new DescentRun(dayD, 1, RULES);
    expect(d.next(full, notCleared('dead'), plain)).toBe('dead');
    expect(d.reason).toBe('dead');
  });

  it('a forfeit ends the attempt like a death and keeps the clears', () => {
    const a = new DescentRun(dayD, 1, RULES);
    a.next('22', clear(2, 1), plain);
    a.forfeit();
    expect([a.ended, a.reason, a.hp, a.cleared, a.beats]).toEqual(['dead', 'forfeit', 0, 1, 2]);
    expect(() => a.forfeit()).toThrow(/ended/);
    expect(() => a.next('2', clear(1, 0), plain)).toThrow(/ended/);
  });

  it('a chest result on a floor without the chest takes no relic', () => {
    const a = new DescentRun(dayD, 1, RULES);
    a.next('1', clear(1, 0, true), plain);
    expect(a.relic).toBe(0);
  });

  it('max HP per relic matches the sim', async () => {
    const sim = await loadNodeSim();
    const f = descentFloor(sim, dayD, 1);
    for (const relic of [0, 1, 2]) {
      const g = new SimGame(sim, f, relic);
      expect(maxHp(relic)).toBe(g.initial.maxHp);
      g.free();
    }
  });

  it('floorRoom names the floor n/10 and starts nothing from the witness', async () => {
    const sim = await loadNodeSim();
    const f = descentFloor(sim, dayD, 6);
    const r = floorRoom(dayD, 6, f, RULES, 2);
    expect(r.id).toBe(`descent:${dayD}:6`);
    expect(r.name).toBe('Descent floor 6/10, Ironheart');
    expect(floorRoom(dayD, 1, descentFloor(sim, dayD, 1), RULES, 0).name).toBe('Descent floor 1/10');
    expect(r.grid).toBe(f.grid.replace(/^\n/, ''));
    expect(r.chest).toBe(2);
    expect(r.proof).toBe('');
  });
});

describe('board order', () => {
  const s = (floors: number, beats: number, damage: number, at: number): DescentSummary => ({ day: dayD, attempt: 1, floors, beats, damage, at });

  it('ranks like the realm: floors desc, beats asc, damage asc, earliest (TestBoardOrder)', () => {
    const a = s(3, 90, 0, 10);
    const b = s(4, 200, 2, 11);
    const c = s(3, 90, 1, 9);
    const e = s(3, 90, 0, 8);
    const sorted = [a, b, c, e].sort((x, y) => (betterSummary(x, y) ? -1 : betterSummary(y, x) ? 1 : 0));
    expect(sorted).toEqual([b, e, a, c]);
    expect(betterSummary(a, a)).toBe(false);
  });
});

describe('todayUTC', () => {
  it('is whole days since 1970 in UTC', () => {
    expect(todayUTC(Date.UTC(2026, 10, 26, 0, 0, 0))).toBe(dayD);
    expect(todayUTC(Date.UTC(2026, 10, 26, 23, 59, 59))).toBe(dayD);
    expect(todayUTC(Date.UTC(2026, 10, 27))).toBe(dayD + 1);
    expect(Number.isInteger(todayUTC())).toBe(true);
  });
});

function memStore(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
  };
}

/** An attempt with the given floor clears (synthetic results), recorded in store. */
function recorded(store: DescentStore, day: number, clears: [number, number][], at: number): DescentRun {
  const run = new DescentRun(day, store.nextAttempt(day), RULES);
  for (const [beats, damage] of clears) {
    run.next('2'.repeat(beats), clear(beats, damage), plain);
    store.noteClear(run, at);
  }
  return run;
}

describe('DescentStore and localBest', () => {
  it('numbers attempts per day and keeps the best attempt in board order', () => {
    const mem = memStore();
    const store = new DescentStore(mem);
    expect(localBest(dayD, mem)).toBeNull();
    recorded(store, dayD, [[10, 0], [12, 1]], 100);
    expect(localBest(dayD, mem)).toEqual({ day: dayD, attempt: 1, floors: 2, beats: 22, damage: 1, at: 100 });
    // Fewer floors never replaces it, even if faster.
    recorded(store, dayD, [[5, 0]], 200);
    expect(localBest(dayD, mem)!.attempt).toBe(1);
    // Same floors, fewer beats does.
    recorded(store, dayD, [[8, 0], [9, 0]], 300);
    expect(localBest(dayD, mem)).toMatchObject({ attempt: 3, floors: 2, beats: 17 });
    // A fresh store over the same storage reads the same.
    expect(new DescentStore(mem).best(dayD)).toMatchObject({ attempt: 3 });
    expect(new DescentStore(mem).nextAttempt(dayD)).toBe(4);
    expect(new DescentStore(mem).nextAttempt(dayD + 1)).toBe(1);
  });

  it("adds each day's best floors to all-time totals that outlive the kept days", () => {
    const mem = memStore();
    const store = new DescentStore(mem);
    expect(store.totals()).toEqual({ floors: 0, days: 0 });
    recorded(store, dayD, [[10, 0], [12, 1]], 100);
    expect(store.totals()).toEqual({ floors: 2, days: 1 });
    recorded(store, dayD, [[5, 0]], 200); // fewer floors: nothing new
    recorded(store, dayD, [[8, 0], [9, 0]], 250); // same floors, faster: nothing new
    expect(store.totals()).toEqual({ floors: 2, days: 1 });
    recorded(store, dayD, [[8, 0], [9, 0], [7, 0]], 300);
    expect(store.totals()).toEqual({ floors: 3, days: 1 });
    recorded(store, dayD + 1, [[5, 0]], 400);
    expect(new DescentStore(mem).totals()).toEqual({ floors: 4, days: 2 });
    // Days drop out of storage after a week; the totals stay.
    const later = new DescentStore(mem, () => (dayD + 30) * 86400000);
    recorded(later, dayD + 30, [[6, 0]], 500);
    expect(new DescentStore(mem).totals()).toEqual({ floors: 5, days: 3 });
  });

  it('keeps each floor best with the relic and HP it started from, and serves it as the ghost', () => {
    const mem = memStore();
    const store = new DescentStore(mem);
    recorded(store, dayD, [[10, 1], [12, 0]], 100);
    recorded(store, dayD, [[9, 0]], 200);
    recorded(store, dayD, [[9, 0]], 300); // a tie keeps the earlier run
    expect(store.floorBest(dayD, 1)).toEqual({ beats: 9, damage: 0, log: '2'.repeat(9), relic: 0, hp: 3, at: 200 });
    expect(store.floorBest(dayD, 2)).toMatchObject({ beats: 12, hp: 2 });
    expect(store.floorBest(dayD, 3)).toBeNull();
    expect(floorGhost(store, dayD, 2)).toEqual({ log: '2'.repeat(12), relic: 0, hp: 2, beats: 12, source: 'local' });
    expect(floorGhost(store, dayD, 3)).toBeNull();
  });

  it("races the chain's best of a floor when there is one, and this browser's when it is better", () => {
    const store = new DescentStore(memStore());
    recorded(store, dayD, [[10, 1], [12, 0]], 100);
    const owner = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    const chain = (beats: number, damage = 0) => ({ owner, beats, damage, height: 7, log: '3'.repeat(beats), relic: 1, hp: 2 });
    expect(floorGhost(store, dayD, 1, chain(9))).toEqual({ log: '3'.repeat(9), relic: 1, hp: 2, beats: 9, source: 'chain', owner });
    expect(floorGhost(store, dayD, 1, chain(10, 1))).toMatchObject({ source: 'chain' }); // a tie goes to the chain
    expect(floorGhost(store, dayD, 1, chain(11))).toMatchObject({ source: 'local', beats: 10 });
    expect(floorGhost(store, dayD, 1, null)).toMatchObject({ source: 'local' });
    expect(floorGhost(store, dayD, 3, chain(20))).toMatchObject({ source: 'chain', beats: 20 });
  });

  it('numbers attempts from storage, so two tabs opened together never share a number, and gives every run its own id', () => {
    const mem = memStore();
    const tabA = new DescentStore(mem);
    const tabB = new DescentStore(mem); // loaded before either tab started a run
    const a = new DescentRun(dayD, tabA.nextAttempt(dayD), RULES);
    const b = new DescentRun(dayD, tabB.nextAttempt(dayD), RULES);
    expect([a.attempt, b.attempt]).toEqual([1, 2]);
    expect(a.id).toMatch(/^[0-9a-f]{16}$/);
    expect(a.id).not.toBe(b.id);
  });

  it('keeps the best run of the day with its floors, to hand over after sign-in', () => {
    const mem = memStore();
    const store = new DescentStore(mem);
    expect(store.bestRun(dayD)).toBeNull();
    const r1 = recorded(store, dayD, [[10, 0], [12, 1]], 100);
    recorded(store, dayD, [[9, 0]], 200); // fewer floors: not the best
    const best = new DescentStore(mem).bestRun(dayD)!;
    expect(best).toEqual({ day: dayD, attempt: r1.attempt, id: r1.id, ended: false, clears: r1.clears });
    expect(best.clears.map((c) => c.log)).toEqual(['2'.repeat(10), '2'.repeat(12)]);
  });

  it("a clear in a tab loaded earlier never erases another tab's records (M7)", () => {
    const mem = memStore();
    const tabA = new DescentStore(mem);
    const tabB = new DescentStore(mem);
    const a = new DescentRun(dayD, tabA.nextAttempt(dayD), RULES);
    // Tab B plays a better run to its end, and a run of the day before.
    const b = recorded(tabB, dayD, [[8, 0], [9, 0]], 100);
    tabB.noteEnd(b);
    recorded(tabB, dayD - 1, [[7, 0]], 50);
    // Tab A, still holding the day as it loaded it, clears a slower floor 1.
    a.next('2'.repeat(10), clear(10, 0), plain);
    tabA.noteClear(a, 200);
    const fresh = new DescentStore(mem);
    expect(fresh.bestRun(dayD)).toMatchObject({ id: b.id, ended: true });
    expect(fresh.floorBest(dayD, 1)).toMatchObject({ beats: 8 });
    expect(fresh.floorBest(dayD, 2)).toMatchObject({ beats: 9 });
    expect(fresh.best(dayD - 1)).toMatchObject({ beats: 7 });
    expect(fresh.nextAttempt(dayD)).toBe(3);
    // And tab A reads what tab B wrote.
    expect(tabA.bestRun(dayD)).toMatchObject({ id: b.id });
  });

  it('records that the best run has ended, in storage every tab shares', () => {
    const mem = memStore();
    const store = new DescentStore(mem);
    const r = recorded(store, dayD, [[10, 0], [12, 0]], 100);
    expect(new DescentStore(mem).bestRun(dayD)?.ended).toBe(false); // still being played
    store.noteEnd(r);
    expect(new DescentStore(mem).bestRun(dayD)).toMatchObject({ id: r.id, ended: true });
    // A run that is not the best changes nothing.
    const other = recorded(store, dayD, [[9, 0]], 200);
    store.noteEnd(other);
    expect(new DescentStore(mem).bestRun(dayD)).toMatchObject({ id: r.id, ended: true });
  });

  it('keeps only the last 7 days, counted from today', () => {
    const mem = memStore();
    let now = dayD * 86_400_000;
    const store = new DescentStore(mem, () => now);
    for (let d = dayD; d < dayD + 9; d++) {
      now = d * 86_400_000 + 1000;
      recorded(store, d, [[10, 0]], d);
    }
    const fresh = new DescentStore(mem, () => now);
    expect(fresh.best(dayD)).toBeNull();
    expect(fresh.best(dayD + 1)).toBeNull();
    expect(fresh.best(dayD + 2)).not.toBeNull();
    expect(fresh.best(dayD + 8)).not.toBeNull();
    expect(Object.keys(JSON.parse(mem.data.get('torchbeat/descent/v1')!).days)).toHaveLength(7);
  });

  it('a far-future day (a clock that was wrong) never wipes the real days', () => {
    const mem = memStore();
    const today = dayD + 3;
    const store = new DescentStore(mem, () => today * 86_400_000);
    recorded(store, dayD + 2, [[10, 0]], 1);
    recorded(store, today, [[10, 0]], 2);
    recorded(store, dayD + 5000, [[10, 0]], 3);
    const fresh = new DescentStore(mem, () => today * 86_400_000);
    expect(fresh.best(dayD + 2)).not.toBeNull();
    expect(fresh.best(today)).not.toBeNull();
    // The bogus day goes on the next write.
    recorded(fresh, today, [[9, 0]], 4);
    expect(new DescentStore(mem, () => today * 86_400_000).best(dayD + 5000)).toBeNull();
  });

  it('survives storage that throws or holds junk', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => undefined,
    };
    expect(localBest(dayD, broken)).toBeNull();
    const store = new DescentStore(broken);
    recorded(store, dayD, [[10, 0]], 1);
    // Kept in memory for this page.
    expect(store.best(dayD)).toMatchObject({ floors: 1 });

    const junk = memStore();
    for (const v of ['{', '[]', '{"days":5}', '{"days":{"20783":{"a":"x","b":{"floors":"9"},"f":{"1":{"log":"99","beats":2}}}}}']) {
      junk.data.set('torchbeat/descent/v1', v);
      expect(localBest(dayD, junk)).toBeNull();
      expect(new DescentStore(junk).floorBest(dayD, 1)).toBeNull();
      expect(new DescentStore(junk).nextAttempt(dayD)).toBe(1);
    }
    expect(localBest(dayD, null)).toBeNull();
  });
});
