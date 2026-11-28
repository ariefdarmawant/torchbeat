import { describe, expect, it } from 'vitest';
import { chainConfig } from './config';
import { DescentReader } from './descent';
import { NetError } from './rpc';

const cfg = chainConfig({ network: 'local' });
const D = 'gno.land/r/tbdev/torchbeat/descent';
const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';

/** A qeval stub: answers `<pkg>.<expr>` from a table; anything else is a network error. */
function fakeQuery(table: Record<string, string | (() => string)>) {
  const asked: string[] = [];
  return {
    asked,
    qevalString: async (pkg: string, expr: string) => {
      asked.push(`${pkg}.${expr}`);
      const v = table[`${pkg}.${expr}`];
      if (v === undefined) throw new NetError(`no answer for ${expr}`);
      return typeof v === 'function' ? v() : v;
    },
  };
}

describe('DescentReader', () => {
  it("reads the chain's day from Today() on the descent realm", async () => {
    const q = fakeQuery({ [`${D}.Today()`]: '{"day":20784,"floors":10}' });
    expect(await new DescentReader(q, cfg).today()).toBe(20784);
  });

  it('reads an attempt, its pending commit, and none', async () => {
    const a = '{"day":20784,"attempt":3,"floor":5,"floors":4,"hp":2,"relic":1,"beats":91,"damage":1,"ended":"","pending":{"hash":"' + 'ab'.repeat(32) + '","height":120}}';
    const q = fakeQuery({ [`${D}.Attempt("${ME}")`]: a, [`${D}.Attempt("g1other")`]: 'null' });
    const r = new DescentReader(q, cfg);
    expect(await r.attempt(ME)).toEqual({
      day: 20784, attempt: 3, floor: 5, floors: 4, hp: 2, relic: 1, beats: 91, damage: 1, ended: '', pending: { hash: 'ab'.repeat(32), height: 120 },
    });
    expect(await r.attempt('g1other')).toBeNull();
  });

  it("finds the player's best of a day in Player()", async () => {
    const p = '{"deepest":5,"streak":1,"longest":1,"days":[{"day":20784,"floors":4,"beats":91,"damage":1,"height":120},{"day":20783,"floors":2,"beats":40,"damage":0,"height":9}]}';
    const r = new DescentReader(fakeQuery({ [`${D}.Player("${ME}")`]: p }), cfg);
    expect(await r.dayBest(ME, 20783)).toEqual({ day: 20783, floors: 2, beats: 40, damage: 0, height: 9 });
    expect(await r.dayBest(ME, 20782)).toBeNull();
  });

  it("reads the player's deepest floor from Player(), 0 for a stranger", async () => {
    const q = fakeQuery({
      [`${D}.Player("${ME}")`]: '{"deepest":5,"streak":1,"longest":1,"total":7,"played":2,"days":[]}',
      [`${D}.Player("g1other")`]: '{"deepest":0,"streak":0,"longest":0,"total":0,"played":0,"days":[]}',
    });
    const r = new DescentReader(q, cfg);
    expect(await r.deepest(ME)).toBe(5);
    expect(await r.deepest('g1other')).toBe(0);
  });

  it('prefetches a floor best, keeps it per day and floor, and serves it synchronously', async () => {
    let calls = 0;
    const fb = '{"owner":"' + ME + '","beats":18,"damage":0,"height":44,"log":"344841144444333344","relic":0,"hp":3}';
    const q = fakeQuery({ [`${D}.FloorBest(20784, 2)`]: () => (calls++, fb), [`${D}.FloorBest(20784, 3)`]: 'null' });
    const r = new DescentReader(q, cfg);
    expect(r.cachedFloorBest(20784, 2)).toBeNull(); // not fetched yet
    await r.prefetchFloorBest(20784, 2);
    await r.prefetchFloorBest(20784, 3);
    expect(r.cachedFloorBest(20784, 2)).toEqual({ owner: ME, beats: 18, damage: 0, height: 44, log: '344841144444333344', relic: 0, hp: 3 });
    expect(r.cachedFloorBest(20784, 3)).toBeNull();
    // Each prefetch reads again (a floor best only improves); a failed read keeps the last one and never throws.
    await r.prefetchFloorBest(20784, 2);
    expect(calls).toBe(2);
    await r.prefetchFloorBest(20784, 4);
    expect(r.cachedFloorBest(20784, 4)).toBeNull();
    expect(r.cachedFloorBest(20784, 2)).not.toBeNull();
  });

  it('drops a floor best that a ghost or a dare could not replay', async () => {
    const bad = (o: Record<string, unknown>) =>
      JSON.stringify({ owner: ME, beats: 2, damage: 0, height: 1, log: '22', relic: 0, hp: 3, ...o });
    const cases = [bad({ log: '29' }), bad({ log: '' }), bad({ log: '1'.repeat(241) }), bad({ relic: 3 }), bad({ hp: 0 }), bad({ hp: 4 }), bad({ beats: -1 }), '{"owner":1}'];
    const table: Record<string, string> = {};
    cases.forEach((c, i) => (table[`${D}.FloorBest(20784, ${i + 1})`] = c));
    const r = new DescentReader(fakeQuery(table), cfg);
    for (let i = 1; i <= cases.length; i++) {
      await r.prefetchFloorBest(20784, i);
      expect(r.cachedFloorBest(20784, i), cases[i - 1]).toBeNull();
    }
  });

  it("reads a day's board, best first, and refuses a shape it does not know", async () => {
    const row = (o: Record<string, unknown> = {}) => ({ owner: ME, floors: 4, beats: 91, damage: 1, height: 120, ...o });
    const q = fakeQuery({
      [`${D}.Board(20784)`]: JSON.stringify([row(), row({ owner: 'g1other', floors: 2, beats: 40, damage: 0, height: 9 })]),
      [`${D}.Board(20783)`]: '[]',
      [`${D}.Board(20782)`]: JSON.stringify([row({ beats: -1 })]),
      [`${D}.Board(20781)`]: '{"rows":[]}',
      [`${D}.Board(20780)`]: JSON.stringify(Array.from({ length: 51 }, () => row())),
    });
    const r = new DescentReader(q, cfg);
    expect(await r.board(20784)).toEqual([
      { owner: ME, floors: 4, beats: 91, damage: 1, height: 120 },
      { owner: 'g1other', floors: 2, beats: 40, damage: 0, height: 9 },
    ]);
    expect(await r.board(20783)).toEqual([]);
    await expect(r.board(20782)).rejects.toThrow(/Board/);
    await expect(r.board(20781)).rejects.toThrow(/Board/);
    await expect(r.board(20780)).rejects.toThrow(/Board/);
  });

  it('reads nothing when the build has no descent', async () => {
    const q = fakeQuery({});
    const r = new DescentReader(q, chainConfig({ network: 'onyx' }));
    await expect(r.today()).rejects.toThrow(/descent/);
    await r.prefetchFloorBest(20784, 1);
    expect(q.asked).toEqual([]);
  });
});
