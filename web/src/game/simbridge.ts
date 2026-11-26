// Bridge to the Go sim compiled to WASM (wasm/main.go). The sim is the same
// code the realm runs, so the client never re-implements a rule.

import type { Room } from './rooms';

/** Globals that wasm/main.go installs. */
export interface SimApi {
  /** hp: carried in from an earlier floor; absent or 0 starts at the relic's max. */
  tbNew(grid: string, props: string, objective: string, relic: number, hp?: number): number | string;
  tbSnap(id: number): string;
  tbStep(id: number, action: number): string;
  tbUndo(id: number): boolean;
  tbFree(id: number): void;
  tbRun(grid: string, props: string, objective: string, relic: number, log: string, hp?: number): string;
  /** Floor n (1..10) of a UTC day as gen draws it: DescentFloor JSON, or "error:<code>". */
  tbFloor(day: number, n: number): string;
  tbDescentMaxBeats(): number;
  tbDescentFloors(): number;
}

/** The sim's Result (tbRun). */
export interface RunResult {
  cleared: boolean;
  beats: number;
  damage: number;
  kills: number;
  chest: boolean;
  route: number;
  failBeat: number;
  /** "" on a clear, else "dead", "unfinished", "trailing", "map:<code>", ... */
  reason: string;
}

/** A generated descent floor (gen.Make plus the day's chest relic). */
export interface DescentFloor {
  grid: string;
  props: string;
  objective: 'EXIT' | 'SLAY';
  /** A log that clears the floor with zero damage under every relic from 1 HP. */
  witness: string;
  pattern: number;
  patternName: string;
  hasChest: boolean;
  /** The relic the day's chest holds (1 Featherboots, 2 Ironheart). */
  chestRelic: number;
}

/** Floor n of a UTC day, from the same generator the descent realm runs. Throws on a bad day or floor. */
export function descentFloor(api: SimApi, day: number, n: number): DescentFloor {
  const json = api.tbFloor(day, n);
  if (json.startsWith('error:')) throw new Error(`sim ${json}`);
  return JSON.parse(json) as DescentFloor;
}

/** Replays log on a room from hp (0: the relic's max), as a realm verifies it. */
export function replay(api: SimApi, room: Pick<Room, 'grid' | 'props' | 'objective'>, relic: number, log: string, hp = 0): RunResult {
  return JSON.parse(api.tbRun(room.grid, room.props, room.objective, relic, log, hp)) as RunResult;
}

/** Event bits, the sim's Ev* constants (game.gno). */
export const EV = {
  Move: 1 << 0,
  Bump: 1 << 1,
  Dash: 1 << 2,
  Shove: 1 << 3,
  Hit: 1 << 4,
  Kill: 1 << 5,
  Hurt: 1 << 6,
  Fall: 1 << 7,
  Chest: 1 << 8,
  Gate: 1 << 9,
  Crumble: 1 << 10,
  Fire: 1 << 11,
  Win: 1 << 12,
  Die: 1 << 13,
} as const;

/** Monster kinds (map.gno). */
export const KIND = { Slime: 1, Archer: 2, Brute: 3, Gargoyle: 4 } as const;

/** Runtime tile bytes (map.gno, game.gno). */
export const T = {
  Floor: 46, // .
  Wall: 35, // #
  Pit: 126, // ~
  Spikes: 94, // ^
  Crumble: 37, // %
  Plate: 95, // _
  Gate: 124, // |
  Chest: 67, // C
  Start: 64, // @
  Exit: 69, // E
  GateOpen: 111, // o
  CrumbleMark: 109, // m
} as const;

export interface Mon {
  k: number;
  x: number;
  y: number;
  hp: number;
  alive: boolean;
  /** 0 N, 1 E, 2 S, 3 W */
  facing: number;
  phase: number;
  /** Brute: windup beats left. Archer: aim beats left. */
  wind: number;
  aim: boolean;
  cd: number;
}

export interface Proj {
  x: number;
  y: number;
  dx: number;
  dy: number;
  fire: boolean;
}

export interface Snapshot {
  /** Beats simulated so far: the next step runs sim beat `beat`. */
  beat: number;
  hx: number;
  hy: number;
  hp: number;
  maxHp: number;
  inv: number;
  dashCd: number;
  dashMax: number;
  won: boolean;
  dead: boolean;
  ev: number;
  damage: number;
  kills: number;
  chest: boolean;
  mons: Mon[];
  /** Slots are swap-removed by the sim: never key a projectile by its index. */
  projs: Proj[];
  /** Every runtime tile, y * w + x. */
  tiles: Uint8Array;
}

type Wire = Omit<Snapshot, 'tiles'> & { tiles: [number, number][] };

/** Returns a copy of base with the [index, value] pairs applied. */
export function applyTiles(base: Uint8Array, diff: readonly (readonly [number, number])[]): Uint8Array {
  const out = base.slice();
  for (const [i, v] of diff) {
    if (!(i >= 0 && i < out.length)) throw new Error(`tile index ${i} outside ${out.length} tiles`);
    out[i] = v;
  }
  return out;
}

/** Parses a tbStep/tbSnap result on top of the previous full tiles. */
export function parseSnapshot(json: string, prevTiles: Uint8Array): Snapshot {
  if (json.startsWith('error:')) throw new Error(`sim ${json}`);
  const w = JSON.parse(json) as Wire;
  return { ...w, tiles: applyTiles(prevTiles, w.tiles) };
}

/** One live game in the sim. Throws if the room does not parse or validate. */
export class SimGame {
  readonly initial: Snapshot;
  private readonly id: number;
  private tiles: Uint8Array;
  private prevTiles: Uint8Array | null = null;

  /** hp: carried in from an earlier floor; 0 starts at the relic's max. */
  constructor(
    private readonly api: SimApi,
    room: Pick<Room, 'grid' | 'props' | 'objective'>,
    relic: number,
    hp = 0,
  ) {
    const id = api.tbNew(room.grid, room.props, room.objective, relic, hp);
    if (typeof id !== 'number') throw new Error(`sim ${id}`);
    this.id = id;
    const rows = room.grid.replace(/^\n/, '').split('\n');
    this.initial = parseSnapshot(api.tbSnap(id), new Uint8Array(rows.length * rows[0]!.length));
    this.tiles = this.initial.tiles;
  }

  step(action: number): Snapshot {
    const s = parseSnapshot(this.api.tbStep(this.id, action), this.tiles);
    this.prevTiles = this.tiles;
    this.tiles = s.tiles;
    return s;
  }

  /** Restores the state before the last step (one level). */
  undo(): boolean {
    if (this.prevTiles === null || !this.api.tbUndo(this.id)) return false;
    this.tiles = this.prevTiles;
    this.prevTiles = null;
    return true;
  }

  free(): void {
    this.api.tbFree(this.id);
  }
}

/** Loads wasm_exec.js and sim.wasm from the site root (relative to the page) in a browser. */
export async function loadSim(base = import.meta.env.BASE_URL): Promise<SimApi> {
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${base}wasm_exec.js`;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('could not load wasm_exec.js'));
    document.head.append(s);
  });
  const Go = (globalThis as unknown as { Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> } }).Go;
  const go = new Go();
  const res = await fetch(`${base}sim.wasm`);
  if (!res.ok) throw new Error(`sim.wasm: HTTP ${res.status}`);
  // Streaming needs the application/wasm content type, which not every host sends.
  const { instance } = res.headers.get('content-type')?.startsWith('application/wasm')
    ? await WebAssembly.instantiateStreaming(res, go.importObject)
    : await WebAssembly.instantiate(await res.arrayBuffer(), go.importObject);
  void go.run(instance);
  const api = globalThis as unknown as SimApi;
  if (typeof api.tbNew !== 'function') throw new Error('sim did not start');
  return api;
}
