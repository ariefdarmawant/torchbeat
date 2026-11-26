import { describe, expect, it } from 'vitest';
import { surroundGrid, surroundShade, SHADE_NEAR, SHADE_FAR } from './surround';
import { T } from '../game/simbridge';

describe('surroundGrid', () => {
  // A 40 x 24 tile window with a 12 x 8 board at tile (14, 8).
  const g = surroundGrid(40, 24, 14, 8, 12, 8);
  const at = (x: number, y: number) => g[y * 40 + x];

  it('keeps the board and a one-tile ring around it solid', () => {
    for (let y = 7; y <= 16; y++) for (let x = 13; x <= 26; x++) expect(at(x, y)).toBe(T.Wall);
  });

  it('carves floor beyond the ring, only wall and floor', () => {
    const kinds = new Set(g);
    expect([...kinds].sort()).toEqual([T.Wall, T.Floor].sort());
    const floor = [...g].filter((t) => t === T.Floor).length;
    expect(floor).toBeGreaterThan(40 * 24 * 0.1);
    expect(floor).toBeLessThan(40 * 24 * 0.6);
  });

  it('is the same dungeon wherever the board sits in the window', () => {
    // Shift the window by 3 tiles left and 2 up: board-relative cells match.
    const h = surroundGrid(40, 24, 17, 10, 12, 8);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 35; x++) expect(h[(y + 2) * 40 + x + 3]).toBe(at(x, y));
  });
});

describe('surroundShade', () => {
  it('starts at the room’s own unlit dark and steps to near black', () => {
    expect(surroundShade(0, 100)).toBeCloseTo(SHADE_NEAR);
    expect(surroundShade(100, 100)).toBeCloseTo(SHADE_FAR);
    expect(surroundShade(500, 100)).toBeCloseTo(SHADE_FAR);
  });

  it('falls off in a few flat bands, never lighter further out', () => {
    const vals = Array.from({ length: 101 }, (_, d) => surroundShade(d, 100));
    for (let i = 1; i < vals.length; i++) expect(vals[i]!).toBeGreaterThanOrEqual(vals[i - 1]!);
    expect(new Set(vals.map((v) => v.toFixed(4))).size).toBeLessThanOrEqual(7);
  });
});
