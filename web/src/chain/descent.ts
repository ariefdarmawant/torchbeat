// Reads from the Daily Descent realm through vm/qeval (free, no wallet): the
// chain's day, the day's board, a player's attempt and day bests, and each
// floor's best clear (the ghost to race and the dare to share). Small and signing-free, like
// hub.ts: it loads with the game.

import type { ChainConfig } from './config';
import type { HubQuery } from './hub';

/** A player's current (or last) attempt as Attempt(addr) returns it. */
export interface ChainAttempt {
  day: number;
  attempt: number;
  /** The floor to play next. */
  floor: number;
  /** Floors cleared. */
  floors: number;
  /** HP carried into `floor` (0 after a death). */
  hp: number;
  relic: number;
  beats: number;
  damage: number;
  ended: '' | 'dead' | 'cleared';
  pending: { hash: string; height: number } | null;
}

/** A player's best attempt of one day (Player(addr).days). */
export interface ChainDayBest {
  day: number;
  floors: number;
  beats: number;
  damage: number;
  /** Commit height of the clear that set it: the board's last tie-break. */
  height: number;
}

/** One row of a day's board (Board(day)): a player's best attempt of the day. */
export interface ChainBoardRow {
  owner: string;
  floors: number;
  beats: number;
  damage: number;
  height: number;
}

/** Board(day) answers at most this many rows (board.gno boardSize). */
export const BOARD_ROWS = 50;

/** The best clear of one floor of a day (FloorBest), with what a ghost or a dare replays it from. */
export interface ChainFloorBest {
  owner: string;
  beats: number;
  damage: number;
  height: number;
  log: string;
  relic: number;
  hp: number;
}

const q = (s: string) => JSON.stringify(s);
const isNat = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const maxHp = (relic: number) => (relic === 1 ? 2 : relic === 2 ? 4 : 3);

function bad(what: string): never {
  throw new Error(`descent: unexpected ${what}`);
}

function readAttempt(v: unknown): ChainAttempt | null {
  if (v === null) return null;
  const a = v as Record<string, unknown>;
  const ok = ['day', 'attempt', 'floor', 'floors', 'hp', 'relic', 'beats', 'damage'].every((k) => isNat(a[k]));
  if (!ok || !['', 'dead', 'cleared'].includes(a.ended as string)) bad('Attempt()');
  const p = a.pending as { hash?: unknown; height?: unknown } | null;
  if (p !== null && !(typeof p?.hash === 'string' && /^[0-9a-f]{64}$/.test(p.hash) && isNat(p.height))) bad('Attempt().pending');
  return {
    day: a.day as number,
    attempt: a.attempt as number,
    floor: a.floor as number,
    floors: a.floors as number,
    hp: a.hp as number,
    relic: a.relic as number,
    beats: a.beats as number,
    damage: a.damage as number,
    ended: a.ended as ChainAttempt['ended'],
    pending: p ? { hash: p.hash as string, height: p.height as number } : null,
  };
}

/** A floor best a ghost and a dare can replay, else null (never trust a shape blindly: it feeds the sim and a URL). */
function readFloorBest(v: unknown, maxBeats: number): ChainFloorBest | null {
  if (v === null || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (typeof f.owner !== 'string' || typeof f.log !== 'string' || !/^[0-8]+$/.test(f.log) || f.log.length > maxBeats) return null;
  if (!(isNat(f.beats) && isNat(f.damage) && isNat(f.height) && isNat(f.relic) && isNat(f.hp))) return null;
  if (f.relic > 2 || f.hp < 1 || f.hp > maxHp(f.relic)) return null;
  return { owner: f.owner, beats: f.beats, damage: f.damage, height: f.height, log: f.log, relic: f.relic, hp: f.hp };
}

export class DescentReader {
  /** Floor bests by `day:floor`, from the last read that answered. */
  private floors = new Map<string, ChainFloorBest | null>();

  constructor(
    private readonly rpc: HubQuery,
    readonly cfg: ChainConfig,
    /** The longest floor log the realm replays (gen.DescentMaxBeats; the sim states it). */
    private readonly maxBeats = 240,
  ) {}

  private read(expr: string): Promise<unknown> {
    const pkg = this.cfg.descentPath;
    if (!pkg) return Promise.reject(new Error(`no descent realm on ${this.cfg.chainName}: build with VITE_TB_HUB`));
    return this.rpc.qevalString(pkg, expr).then((s) => JSON.parse(s) as unknown);
  }

  /** The chain's UTC day (block time): the day a submission is judged by. */
  async today(): Promise<number> {
    const v = (await this.read('Today()')) as { day?: unknown };
    return isNat(v?.day) ? v.day : bad('Today()');
  }

  /** Board(day): best first, at most BOARD_ROWS rows; throws on a shape it does not know. Never cached. */
  async board(day: number): Promise<ChainBoardRow[]> {
    const v = await this.read(`Board(${day})`);
    if (!Array.isArray(v) || v.length > BOARD_ROWS) bad('Board()');
    return (v as Record<string, unknown>[]).map((r) => {
      if (typeof r?.owner !== 'string' || !['floors', 'beats', 'damage', 'height'].every((k) => isNat(r[k]))) bad('Board() row');
      return { owner: r.owner, floors: r.floors as number, beats: r.beats as number, damage: r.damage as number, height: r.height as number };
    });
  }

  /** The player's current (or last) attempt, or null if they never started one. Never cached. */
  async attempt(addr: string): Promise<ChainAttempt | null> {
    return readAttempt(await this.read(`Attempt(${q(addr)})`));
  }

  /** The player's deepest floor on any day (Player().deepest), 0 if none. Never cached. */
  async deepest(addr: string): Promise<number> {
    const v = (await this.read(`Player(${q(addr)})`)) as { deepest?: unknown };
    if (!isNat(v?.deepest)) bad('Player().deepest');
    return v.deepest as number;
  }

  /** The player's best attempt of `day` on chain, or null. Never cached. */
  async dayBest(addr: string, day: number): Promise<ChainDayBest | null> {
    const v = (await this.read(`Player(${q(addr)})`)) as { days?: unknown };
    if (!Array.isArray(v?.days)) bad('Player()');
    const d = (v.days as Record<string, unknown>[]).find((x) => x?.day === day);
    if (!d) return null;
    if (!['floors', 'beats', 'damage', 'height'].every((k) => isNat(d[k]))) bad('Player().days');
    return { day, floors: d.floors as number, beats: d.beats as number, damage: d.damage as number, height: d.height as number };
  }

  /**
   * Reads floor n's best of `day` into the cache (call it on the card before
   * the floor). Never throws: a failed read keeps what was cached.
   */
  async prefetchFloorBest(day: number, n: number): Promise<void> {
    if (!this.cfg.descentPath) return;
    try {
      this.floors.set(`${day}:${n}`, readFloorBest(await this.read(`FloorBest(${day}, ${n})`), this.maxBeats));
    } catch {
      // offline or a bad answer: the ghost falls back to this browser's best
    }
  }

  /** The last floor best read for (day, n), or null when none was read or there is none. */
  cachedFloorBest(day: number, n: number): ChainFloorBest | null {
    return this.floors.get(`${day}:${n}`) ?? null;
  }
}
