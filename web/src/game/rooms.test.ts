import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROOMS, roomSize } from './rooms';
import { loadNodeSim } from '../test/nodesim';

const GNO = new URL('../../../gno/r/tbdev/torchbeat/rooms/', import.meta.url);

/** Reads a string or number constant from a room.gno const block. */
function gnoConst(src: string, name: string): string {
  const raw = new RegExp(`\\n\\t${name}\\s*=\\s*\`([^\`]*)\``).exec(src);
  if (raw) return raw[1]!;
  const str = new RegExp(`\\n\\t${name}\\s*=\\s*"([^"]*)"`).exec(src);
  if (str) return str[1]!;
  const num = new RegExp(`\\n\\t${name}\\s*=\\s*(-?\\d+)`).exec(src);
  if (num) return num[1]!;
  throw new Error(`no const ${name}`);
}

describe('embedded launch rooms', () => {
  it('lists the six launch rooms in publish order', () => {
    expect(ROOMS.map((r) => r.slug)).toEqual(['cellar', 'leap', 'waltz', 'gallery', 'gate', 'bridge']);
  });

  for (const room of ROOMS) {
    it(`${room.slug} matches its room.gno`, () => {
      const src = readFileSync(new URL(`${room.slug}/room.gno`, GNO), 'utf8');
      expect(room.id).toBe(gnoConst(src, 'roomID'));
      expect(room.name).toBe(gnoConst(src, 'name'));
      expect(room.objective).toBe(gnoConst(src, 'objective'));
      expect(room.grid).toBe(gnoConst(src, 'grid').replace(/^\n/, ''));
      expect(room.props).toBe(gnoConst(src, 'props'));
      expect(room.chest).toBe(Number(gnoConst(src, 'chest')));
      expect(room.proof).toBe(gnoConst(src, 'proof'));
      expect(room.par).toBe(room.proof.length);
      expect([room.x, room.y]).toEqual([Number(gnoConst(src, 'cellX')), Number(gnoConst(src, 'cellY'))]);
    });
  }

  it('every proof clears in the real sim', async () => {
    const sim = await loadNodeSim();
    for (const room of ROOMS) {
      const r = JSON.parse(sim.tbRun(room.grid, room.props, room.objective, 0, room.proof)) as { cleared: boolean; beats: number };
      expect(r, room.slug).toMatchObject({ cleared: true, beats: room.par });
    }
  });

  it('reports the grid size', () => {
    expect(roomSize(ROOMS[0]!)).toEqual({ w: 10, h: 7 });
  });
});
