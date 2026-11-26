import { describe, expect, it } from 'vitest';
import { applyTiles, parseSnapshot, SimGame, EV } from './simbridge';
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
