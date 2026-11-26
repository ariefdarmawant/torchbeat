import { describe, expect, it } from 'vitest';
import { aimLine, actsNext, placeTorches, spikeState, tileHash, wallSprite } from './scene';
import { KIND, T, type Mon } from '../game/simbridge';

const grid = (rows: string[]) => ({
  w: rows[0]!.length,
  h: rows.length,
  tiles: new Uint8Array(rows.join('').split('').map((c) => c.charCodeAt(0))),
});

const mon = (m: Partial<Mon>): Mon => ({ k: KIND.Slime, x: 0, y: 0, hp: 1, alive: true, facing: 0, phase: 0, wind: 0, aim: false, cd: 0, ...m });

describe('placeTorches', () => {
  const room = grid([
    '##############',
    '#............#',
    '#....#####...#',
    '#............#',
    '##############',
  ]);

  it('is deterministic and only uses wall faces above floor', () => {
    const a = placeTorches(room.w, room.h, room.tiles);
    expect(placeTorches(room.w, room.h, room.tiles)).toEqual(a);
    expect(a.length).toBeGreaterThanOrEqual(2);
    for (const { x, y } of a) {
      expect(String.fromCharCode(room.tiles[y * room.w + x]!)).toBe('#');
      expect(String.fromCharCode(room.tiles[(y + 1) * room.w + x]!)).not.toBe('#');
    }
  });

  it('keeps torches apart', () => {
    const a = placeTorches(room.w, room.h, room.tiles);
    for (const p of a) for (const q of a) if (p !== q) expect(Math.abs(p.x - q.x) + Math.abs(p.y - q.y)).toBeGreaterThanOrEqual(4);
  });

  it('places none when no wall faces floor', () => {
    const solid = grid(['#######', '#######']);
    expect(placeTorches(solid.w, solid.h, solid.tiles)).toEqual([]);
  });
});

describe('wallSprite', () => {
  it('shows a face above floor and the top above more wall', () => {
    const r = grid(['###', '#.#', '###']);
    expect(wallSprite(r.w, r.h, r.tiles, 1, 0)).toMatch(/^wall[012]$/);
    expect(wallSprite(r.w, r.h, r.tiles, 0, 0)).toBe('wall_top');
    expect(wallSprite(r.w, r.h, r.tiles, 1, 2)).toBe('wall_top'); // bottom edge
  });

  it('varies faces by a stable hash', () => {
    expect(tileHash(3, 4)).toBe(tileHash(3, 4));
    expect(tileHash(3, 4)).not.toBe(tileHash(4, 3));
  });
});

describe('spikeState', () => {
  // The display shows the beat that just ran, snapshot beat - 1.
  it('is up on phases 2 and 3 and rattles on phase 1', () => {
    expect(spikeState(1, 0, 0)).toBe('down'); // last beat 0: phase 0
    expect(spikeState(2, 0, 0)).toBe('rattle'); // phase 1: rises next beat
    expect(spikeState(3, 0, 0)).toBe('up');
    expect(spikeState(4, 0, 0)).toBe('up');
    expect(spikeState(5, 0, 0)).toBe('down');
    expect(spikeState(2, 1, 0)).toBe('up'); // x shifts the wave
  });

  it('before the first beat it shows phase beat -1, so spikes rising at beat 0 rattle', () => {
    expect(spikeState(0, 2, 0)).toBe('rattle'); // (0 + 2) % 4 == 2: up at beat 0
    expect(spikeState(0, 1, 0)).toBe('down');
    expect(spikeState(0, 3, 0)).toBe('up');
  });
});

describe('actsNext', () => {
  it('slimes and brutes act on (beat + phase) % 2 == 0, gargoyles on % 4', () => {
    expect(actsNext(mon({ k: KIND.Slime, phase: 0 }), 4)).toBe(true);
    expect(actsNext(mon({ k: KIND.Slime, phase: 1 }), 4)).toBe(false);
    expect(actsNext(mon({ k: KIND.Brute, phase: 1 }), 5)).toBe(true);
    expect(actsNext(mon({ k: KIND.Gargoyle, phase: 1 }), 3)).toBe(true);
    expect(actsNext(mon({ k: KIND.Gargoyle, phase: 1 }), 5)).toBe(false);
    expect(actsNext(mon({ k: KIND.Archer }), 0)).toBe(false);
    expect(actsNext(mon({ k: KIND.Slime, alive: false }), 4)).toBe(false);
  });
});

describe('aimLine', () => {
  const r = grid([
    '#########',
    '#a....#.#',
    '#.......#',
    '#|......#',
    '#########',
  ]);

  it('runs from the archer along its facing until a wall', () => {
    expect(aimLine(r.w, r.h, r.tiles, mon({ k: KIND.Archer, x: 1, y: 1, facing: 1 }))).toEqual([
      [2, 1], [3, 1], [4, 1], [5, 1],
    ]);
  });

  it('stops at a closed gate and passes an open one', () => {
    const a = mon({ k: KIND.Archer, x: 1, y: 1, facing: 2 });
    expect(aimLine(r.w, r.h, r.tiles, a)).toEqual([[1, 2]]);
    const open = r.tiles.slice();
    open[3 * r.w + 1] = T.GateOpen;
    expect(aimLine(r.w, r.h, open, a)).toEqual([[1, 2], [1, 3]]);
  });
});
