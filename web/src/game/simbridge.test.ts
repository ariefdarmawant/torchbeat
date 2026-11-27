import { describe, expect, it } from 'vitest';
import { applyTiles, descentFloor, parseSnapshot, replay, SimGame, EV } from './simbridge';
import { ROOMS } from './rooms';
import { loadNodeSim } from '../test/nodesim';

const cellar = ROOMS[0]!;
const bridge = ROOMS.find((r) => r.slug === 'bridge')!;

describe('applyTiles', () => {
  it('returns a patched copy and leaves the base alone', () => {
    const base = new Uint8Array([46, 46, 46, 35]);
    const next = applyTiles(base, [[1, 126], [3, 46]]);
    expect([...next]).toEqual([46, 126, 46, 46]);
    expect([...base]).toEqual([46, 46, 46, 35]);
  });

  it('copies on an empty diff', () => {
    const base = new Uint8Array([1, 2]);
    const next = applyTiles(base, []);
    expect(next).not.toBe(base);
    expect([...next]).toEqual([1, 2]);
  });

  it('rejects an index outside the room', () => {
    expect(() => applyTiles(new Uint8Array(4), [[4, 46]])).toThrow(/tile index/);
  });
});

describe('parseSnapshot', () => {
  it('throws on a bridge error string', () => {
    expect(() => parseSnapshot('error:id', new Uint8Array(70))).toThrow(/error:id/);
  });
});

describe('SimGame against the real wasm', () => {
  it('starts with every tile and the spawn state', async () => {
    const g = new SimGame(await loadNodeSim(), cellar, 0);
    const s = g.initial;
    expect(s.beat).toBe(0);
    expect([s.hx, s.hy, s.hp, s.maxHp]).toEqual([1, 1, 3, 3]);
    expect(s.tiles.length).toBe(70);
    expect(String.fromCharCode(s.tiles[0]!)).toBe('#');
    expect(String.fromCharCode(s.tiles[11]!)).toBe('.'); // the start tile is floor at runtime
    expect(s.mons).toHaveLength(1);
    g.free();
  });

  it('keeps full tiles across diffs and restores them on undo', async () => {
    const g = new SimGame(await loadNodeSim(), bridge, 0);
    const w = 13;
    g.step(2);
    g.step(2); // on the first crumble (3,2)
    const marked = g.step(2);
    expect(String.fromCharCode(marked.tiles[2 * w + 3]!)).toBe('m');
    expect(String.fromCharCode(marked.tiles[0]!)).toBe('#'); // untouched tiles carried over
    const wait = g.step(0);
    expect(String.fromCharCode(wait.tiles[2 * w + 3]!)).toBe('~');
    expect(g.undo()).toBe(true);
    expect(g.undo()).toBe(false);
    const again = g.step(2);
    expect(String.fromCharCode(again.tiles[2 * w + 3]!)).toBe('~');
    expect(String.fromCharCode(again.tiles[2 * w + 4]!)).toBe('m');
    expect(again.ev & EV.Crumble).toBeTruthy();
    g.free();
  });

  it('throws a readable error for a broken room', async () => {
    const sim = await loadNodeSim();
    expect(() => new SimGame(sim, { ...cellar, grid: '###' }, 0)).toThrow(/map:/);
  });
});

// Floors as the descent realm draws them: the realm's test vectors for
// 2026-11-26 (gno/r/tbdev/torchbeat/descent/descent_test.gno).
const dayD = 20783;
const wD1 = '344841144444333344';

describe('descent floors from the real wasm', () => {
  it('draws the realm\'s floors, with the witness, pattern and chest', async () => {
    const sim = await loadNodeSim();
    const f = descentFloor(sim, dayD, 1);
    expect(f.witness).toBe(wD1);
    expect(f.patternName).toBe('dash gap');
    expect(f.chestRelic).toBe(2);
    expect(f.objective === 'EXIT' || f.objective === 'SLAY').toBe(true);
    const chests = Array.from({ length: 10 }, (_, i) => descentFloor(sim, dayD, i + 1).hasChest);
    expect(chests.indexOf(true)).toBe(5); // floor 6
    expect(chests.filter(Boolean)).toHaveLength(1);
    expect(descentFloor(sim, dayD + 1, 4)).toMatchObject({ hasChest: true, chestRelic: 1 });
    // Same day and floor, same floor.
    expect(descentFloor(sim, dayD, 3)).toEqual(descentFloor(sim, dayD, 3));
  });

  it('refuses a floor or day out of range', async () => {
    const sim = await loadNodeSim();
    expect(() => descentFloor(sim, dayD, 0)).toThrow(/error:floor/);
    expect(() => descentFloor(sim, dayD, 11)).toThrow(/error:floor/);
    expect(() => descentFloor(sim, -1, 1)).toThrow(/error:day/);
    expect(() => descentFloor(sim, 2.5, 1)).toThrow(/error:day/);
    expect(sim.tbDescentMaxBeats()).toBe(240);
    expect(sim.tbDescentFloors()).toBe(10);
  });

  it('starts a game and replays a log from a carried hp', async () => {
    const sim = await loadNodeSim();
    const f = descentFloor(sim, dayD, 1);
    const g = new SimGame(sim, f, 0, 1);
    expect([g.initial.hp, g.initial.maxHp]).toEqual([1, 3]);
    g.free();
    // One wait inserted: 1 damage. From 3 HP it clears, from 1 HP it dies.
    expect(replay(sim, f, 0, '0' + wD1)).toMatchObject({ cleared: true, beats: 19, damage: 1 });
    expect(replay(sim, f, 0, '0' + wD1, 1)).toMatchObject({ cleared: false, reason: 'dead' });
    expect(replay(sim, f, 0, wD1, 1)).toMatchObject({ cleared: true, damage: 0 });
  });
});
