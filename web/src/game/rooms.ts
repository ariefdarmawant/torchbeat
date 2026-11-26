// The six launch rooms, embedded so the game starts instantly and works
// offline. Copied from gno/r/tbdev/torchbeat/rooms/*/room.gno (rooms.test.ts
// checks they still match). Task 14 swaps in live data from the chain.

export type Objective = 'EXIT' | 'SLAY';

export interface Room {
  /** Folder name under gno/r/tbdev/torchbeat/rooms. */
  slug: string;
  /** The room's realm path, which the hub uses as its ID. */
  id: string;
  name: string;
  objective: Objective;
  grid: string;
  /** One hex char per monster, row-major: facing in bits 3-2, phase in bits 1-0. */
  props: string;
  /** Relic in the chest: 0 none, 1 Featherboots, 2 Ironheart. */
  chest: number;
  /** The author's clearing log; par is its length. */
  proof: string;
  par: number;
}

type RoomSource = Omit<Room, 'par' | 'objective'> & { objective: Objective };

const SOURCES: RoomSource[] = [
  {
    slug: 'cellar',
    id: 'gno.land/r/tbdev/torchbeat/rooms/cellar',
    name: 'Cellar Door',
    objective: 'EXIT',
    grid: [
      '##########',
      '#@.......#',
      '#######..#',
      '#....s...#',
      '#..#######',
      '#.......E#',
      '##########',
    ].join('\n'),
    props: '0',
    chest: 0,
    proof: '2222223344444433222222',
  },
  {
    slug: 'leap',
    id: 'gno.land/r/tbdev/torchbeat/rooms/leap',
    name: 'The Leap',
    objective: 'EXIT',
    grid: [
      '############',
      '#########E##',
      '#########.##',
      '#########.##',
      '#########s##',
      '#########.##',
      '#########.##',
      '#@.~......~#',
      '#..~.....###',
      '############',
    ].join('\n'),
    props: '0',
    chest: 0,
    proof: '262222611115',
  },
  {
    slug: 'waltz',
    id: 'gno.land/r/tbdev/torchbeat/rooms/waltz',
    name: 'Spike Waltz',
    objective: 'EXIT',
    grid: [
      '#############',
      '#E^^^^^^^^^^#',
      '#^^^^^^^^^^^#',
      '#########^^^#',
      '#.^.^.^.^.^.#',
      '#^^##########',
      '#^^^^^^^^^^^#',
      '#^^^^^^^^^^@#',
      '#############',
    ].join('\n'),
    props: '',
    chest: 0,
    proof: '1444444444112222222011144444444',
  },
  {
    slug: 'gallery',
    id: 'gno.land/r/tbdev/torchbeat/rooms/gallery',
    name: 'Archers Gallery',
    objective: 'SLAY',
    grid: [
      '#####E#####',
      '#a.......a#',
      '#.#.#.#.#.#',
      '#.........#',
      '#.#.#.#.#.#',
      '#C...@....#',
      '###########',
    ].join('\n'),
    props: '4c',
    chest: 1,
    proof: '11500000100000',
  },
  {
    slug: 'gate',
    id: 'gno.land/r/tbdev/torchbeat/rooms/gate',
    name: 'Brutes Gate',
    objective: 'EXIT',
    grid: [
      '###############',
      '#####E........#',
      '##_##|#######.#',
      '#.b.......###.#',
      '#.........###.#',
      '#.........###.#',
      '#....@........#',
      '###############',
    ].join('\n'),
    props: '8',
    chest: 0,
    proof: '0054404502225',
  },
  {
    slug: 'bridge',
    id: 'gno.land/r/tbdev/torchbeat/rooms/bridge',
    name: 'The Crumbling Bridge',
    objective: 'EXIT',
    grid: [
      '#############',
      '######g######',
      '#@.%%%%%%%.s#',
      '#~~~~~~~~~..#',
      '#~~~~~~~~~..#',
      '#..%%%%%%%.C#',
      '#..~~~~~~~~~#',
      '#..~~~~~~~~~#',
      '#s.%%%%%%%.E#',
      '#############',
    ].join('\n'),
    props: '900',
    chest: 2,
    proof: '22622226333448440483332622226',
  },
];

export const ROOMS: readonly Room[] = SOURCES.map((r) => ({ ...r, par: r.proof.length }));

export function roomSize(room: Room): { w: number; h: number } {
  const rows = room.grid.split('\n');
  return { w: rows[0]!.length, h: rows.length };
}
