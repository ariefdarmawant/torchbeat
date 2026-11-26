import { describe, expect, it } from 'vitest';
import { SOLID_BAND, surroundFrame, surroundGrid, surroundShade, SHADE_NEAR, SHADE_FAR } from './surround';
import { DARK_ALPHA } from './light';
import { T } from '../game/simbridge';

describe('surroundGrid', () => {
  // A 40 x 24 tile window with a 12 x 8 board at tile (14, 8).
  const g = surroundGrid(40, 24, 14, 8, 12, 8);
  const at = (x: number, y: number) => g[y * 40 + x];

  it('keeps the board and a solid band of at least 3 tiles around it', () => {
    expect(SOLID_BAND).toBeGreaterThanOrEqual(3);
    for (let y = 8 - SOLID_BAND; y < 16 + SOLID_BAND; y++) for (let x = 14 - SOLID_BAND; x < 26 + SOLID_BAND; x++) expect(at(x, y)).toBe(T.Wall);
  });

  it('is mostly stone with a few loose floor tiles beyond the band', () => {
    expect([...new Set(g)].sort()).toEqual([T.Wall, T.Floor].sort());
    const floor = [...g].filter((t) => t === T.Floor).length;
    expect(floor).toBeGreaterThan(40 * 24 * 0.03);
    expect(floor).toBeLessThan(40 * 24 * 0.2);
  });

  it('is the same dungeon wherever the board sits in the window', () => {
    const h = surroundGrid(40, 24, 17, 10, 12, 8);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 35; x++) expect(h[(y + 2) * 40 + x + 3]).toBe(at(x, y));
  });
});

describe('surroundFrame', () => {
  it('draws stone as brick faces, never the flat dark top, and floor as floor', () => {
    const walls = new Set(Array.from({ length: 200 }, (_, i) => surroundFrame(T.Wall, i * 2654435761)));
    expect([...walls].every((n) => /^wall[012]$/.test(n))).toBe(true);
    expect(walls.has('wall0')).toBe(true);
    const floors = new Set(Array.from({ length: 200 }, (_, i) => surroundFrame(T.Floor, i * 2654435761)));
    expect([...floors].every((n) => /^floor[0-3]$/.test(n))).toBe(true);
  });
});

describe('surroundShade', () => {
  it('starts at the room’s own unlit dark and steps to near black', () => {
    expect(SHADE_NEAR).toBe(DARK_ALPHA);
    expect(surroundShade(0, 100)).toBeCloseTo(SHADE_NEAR);
    expect(surroundShade(100, 100)).toBeCloseTo(SHADE_FAR);
    expect(surroundShade(500, 100)).toBeCloseTo(SHADE_FAR);
  });

  it('is never lighter than the room’s unlit level, falls off in a few flat bands', () => {
    const vals = Array.from({ length: 101 }, (_, d) => surroundShade(d, 100));
    for (const v of vals) expect(v).toBeGreaterThanOrEqual(DARK_ALPHA);
    for (let i = 1; i < vals.length; i++) expect(vals[i]!).toBeGreaterThanOrEqual(vals[i - 1]!);
    expect(new Set(vals.map((v) => v.toFixed(4))).size).toBeLessThanOrEqual(7);
  });
});
