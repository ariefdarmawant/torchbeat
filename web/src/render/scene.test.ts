import { describe, expect, it } from 'vitest';
import { aimLine, actsNext, darkLift, ghostAlpha, GHOST_ALPHA, hashedTorches, placeTorches, spikeState, tileHash, torchLight, torchReach, uncoveredTiles, wallSprite, TORCH, TORCH_FILL } from './scene';
import { BANDS } from './light';
import { KIND, T, descentFloor, type Mon } from '../game/simbridge';
import { ROOMS } from '../game/rooms';
import { loadNodeSim } from '../test/nodesim';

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

  it('hashes torches deterministically onto wall faces above floor', () => {
    const a = hashedTorches(room.w, room.h, room.tiles);
    expect(hashedTorches(room.w, room.h, room.tiles)).toEqual(a);
    expect(a.length).toBeGreaterThanOrEqual(2);
    for (const { x, y } of a) {
      expect(String.fromCharCode(room.tiles[y * room.w + x]!)).toBe('#');
      expect(String.fromCharCode(room.tiles[(y + 1) * room.w + x]!)).not.toBe('#');
    }
  });

  it('keeps hashed torches apart', () => {
    const a = hashedTorches(room.w, room.h, room.tiles);
    for (const p of a) for (const q of a) if (p !== q) expect(Math.abs(p.x - q.x) + Math.abs(p.y - q.y)).toBeGreaterThanOrEqual(4);
  });

  it('lights every tile a player can stand on or must read: more torches until each is within reach of one (P1)', () => {
    // A wide hall: the hashed spots alone leave its middle and far side in the dark.
    const hall = grid([
      '####################',
      '#..................#',
      '#..................#',
      '#..................#',
      '#.......~~.........#',
      '#..................#',
      '#..................#',
      '####################',
    ]);
    const a = placeTorches(hall.w, hall.h, hall.tiles);
    expect(uncoveredTiles(hall.w, hall.h, hall.tiles, a)).toEqual([]);
    expect(placeTorches(hall.w, hall.h, hall.tiles)).toEqual(a); // deterministic
    // Every torch hangs on a wall that borders the room.
    for (const { x, y } of a) {
      expect(String.fromCharCode(hall.tiles[y * hall.w + x]!)).toBe('#');
      const open = [[0, 1], [0, -1], [1, 0], [-1, 0]].some(([dx, dy]) => hall.tiles[(y + dy!) * hall.w + x + dx!] !== T.Wall);
      expect(open).toBe(true);
    }
    expect(a.some((t) => t.fill)).toBe(true);
    expect(torchLight(a[0]!)).toEqual({ x: a[0]!.x * 16 + 8, y: a[0]!.y * 16 + 5 });
  });

  it('counts a tile as lit where the light still reaches the first band at the low point of the flicker', () => {
    for (const glow of [TORCH, TORCH_FILL]) {
      const reach = torchReach({ x: 0, y: 0, fill: glow === TORCH_FILL });
      const r = glow.r * 0.95;
      const at = (d: number) => Math.round(glow.k * (1 - (d * d) / (r * r)) * BANDS);
      expect(at(reach - 0.01)).toBeGreaterThanOrEqual(1);
      expect(at(reach + 1)).toBe(0);
    }
  });

  it('starts from the hashed torches, so a room they already light keeps its look', () => {
    const base = hashedTorches(room.w, room.h, room.tiles);
    const a = placeTorches(room.w, room.h, room.tiles);
    expect(a.slice(0, base.length)).toEqual(base);
    expect(a.slice(base.length).every((t) => t.fill)).toBe(true);
    expect(uncoveredTiles(room.w, room.h, room.tiles, a)).toEqual([]);
    // A room the hashed torches already light gets none.
    const small = grid(['#####', '#...#', '#####']);
    expect(placeTorches(small.w, small.h, small.tiles)).toEqual(hashedTorches(small.w, small.h, small.tiles));
  });

  it('places none when no wall faces floor', () => {
    const solid = grid(['#######', '#######']);
    expect(placeTorches(solid.w, solid.h, solid.tiles)).toEqual([]);
  });
});

describe('darkLift', () => {
  it('lifts a monster above the dark by how dark its tile is: none in full light, most in the dark', () => {
    expect(darkLift(1)).toBe(0);
    expect(darkLift(0)).toBeGreaterThanOrEqual(0.5);
    expect(darkLift(0)).toBeLessThan(1); // still dimmer than in torchlight
    expect(darkLift(0.5)).toBeLessThan(darkLift(1 / 6));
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

describe('torch coverage over real rooms (P1)', () => {
  const tilesOf = (g: string) => {
    const rows = g.replace(/^\n/, '').split('\n');
    return { w: rows[0]!.length, h: rows.length, tiles: new Uint8Array(rows.join('').split('').map((c) => c.charCodeAt(0))) };
  };

  it('leaves no tile of a launch room unlit', () => {
    for (const r of ROOMS) {
      const g = tilesOf(r.grid);
      expect(uncoveredTiles(g.w, g.h, g.tiles, placeTorches(g.w, g.h, g.tiles)), r.slug).toEqual([]);
    }
  });

  it('leaves no tile of 60 days of descent floors unlit', async () => {
    const sim = await loadNodeSim();
    const first = 20784;
    for (let day = first; day < first + 60; day++) {
      for (let n = 1; n <= sim.tbDescentFloors(); n++) {
        const g = tilesOf(descentFloor(sim, day, n).grid);
        expect(uncoveredTiles(g.w, g.h, g.tiles, placeTorches(g.w, g.h, g.tiles)), `day ${day} floor ${n}`).toEqual([]);
      }
    }
  });
});

describe('ghostAlpha', () => {
  it('hides the ghost within 2 tiles of the hero', () => {
    expect(ghostAlpha(0, 1)).toBe(0);
    expect(ghostAlpha(1, 1)).toBe(0);
    expect(ghostAlpha(2, 1)).toBe(0);
  });

  it('is faint at full strength from 3 tiles out, and rises in between', () => {
    expect(GHOST_ALPHA).toBeLessThanOrEqual(0.25);
    expect(ghostAlpha(3, 1)).toBeCloseTo(GHOST_ALPHA);
    expect(ghostAlpha(9, 1)).toBeCloseTo(GHOST_ALPHA);
    const mid = ghostAlpha(2.5, 1);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(GHOST_ALPHA);
  });

  it('scales with the end-of-run fade', () => {
    expect(ghostAlpha(5, 0.5)).toBeCloseTo(GHOST_ALPHA / 2);
    expect(ghostAlpha(5, 0)).toBe(0);
  });
});
