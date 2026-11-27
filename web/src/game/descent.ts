// The Daily Descent, played locally: ten floors a UTC day drawn by the same
// generator the descent realm runs (through the WASM sim), one attempt carrying
// HP and a chest relic from floor to floor, and this browser's bests per day.
//
// DescentRun.next mirrors the realm's Reveal (gno/r/tbdev/torchbeat/descent,
// descent.gno): a clear adds its beats and damage and carries HP minus the
// damage; the day's chest, if this run opened it, sets the relic and clamps HP
// to the new max; arriving at floors 4 and 8 heals 1 up to the max; a death
// ends the attempt; clearing floor 10 ends it "cleared". The tests replay the
// realm's own test vectors so the two cannot drift silently. Pure logic (no
// DOM): the shell drives it.

import type { Room } from './rooms';
import type { DescentFloor, RunResult, SimApi } from './simbridge';
import { RELICS } from './progress';

/** The first UTC day of the descent (2026-11-26), the first day the generator's proof covers. */
export const DESCENT_FIRST_DAY = 20783;

/** Arriving at these floors heals 1 HP, up to the relic's max (descent.gno healFloorA, healFloorB). */
const HEAL_FLOORS: readonly number[] = [4, 8];

const MS_PER_DAY = 86_400_000;

/** What the generator fixes: floors a day and the longest floor log the realm replays. */
export interface DescentRules {
  floors: number;
  maxBeats: number;
}

/** The rules as the WASM build of gen states them, so the client never hard-codes them. */
export function descentRules(sim: SimApi): DescentRules {
  return { floors: sim.tbDescentFloors(), maxBeats: sim.tbDescentMaxBeats() };
}

/** The hero's max HP with a relic, as sim.NewGameFrom sets it (the test checks it against the sim). */
export function maxHp(relic: number): number {
  return relic === 1 ? 2 : relic === 2 ? 4 : 3;
}

/** The UTC day of a time: whole days since 1970-01-01 (gen.DayOf). */
export function todayUTC(now = Date.now()): number {
  return Math.floor(now / MS_PER_DAY);
}

/** The playable room for a floor: its id names the day and floor, its name the floor n/10 and any relic carried. */
export function floorRoom(day: number, n: number, f: DescentFloor, rules: DescentRules, relic: number): Room {
  const name = `Descent floor ${n}/${rules.floors}${relic ? `, ${RELICS[relic]!.name}` : ''}`;
  return {
    slug: `descent-${n}`,
    id: `descent:${day}:${n}`,
    name,
    objective: f.objective,
    grid: f.grid.replace(/^\n/, ''),
    props: f.props,
    chest: f.hasChest ? f.chestRelic : 0,
    // The witness is the generator's proof, not a par to show: the HUD counts beats only.
    proof: '',
    par: 0,
    x: 0,
    y: 0,
  };
}

export type DescentOutcome = 'next' | 'done' | 'dead';

/** One cleared floor of an attempt, with what a ghost or a dare replays it from. */
export interface FloorClear {
  floor: number;
  /** The relic and HP the run started from. */
  relic: number;
  hp: number;
  beats: number;
  damage: number;
  log: string;
}

/** An attempt's result as the day's board ranks it. */
export interface DescentSummary {
  day: number;
  attempt: number;
  /** Floors cleared. */
  floors: number;
  beats: number;
  damage: number;
  /** When it was set (ms), the tie-break: earlier first, as the realm breaks ties by commit height. */
  at: number;
}

/** The realm's board order (board.gno Row.better): more floors, then fewer beats, less damage, earlier. */
export function betterSummary(a: DescentSummary, b: DescentSummary): boolean {
  if (a.floors !== b.floors) return a.floors > b.floors;
  if (a.beats !== b.beats) return a.beats < b.beats;
  if (a.damage !== b.damage) return a.damage < b.damage;
  return a.at < b.at;
}

const LOG_RE = /^[0-8]+$/;

/** 8 random bytes as 16 hex chars: a run's id, unique across tabs (attempt numbers are not guaranteed to be). */
export function newRunId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** One attempt at a day's descent: floor 1, full HP (3), no relic. */
export class DescentRun {
  /** The floor to play next (stays on the last floor once the descent is cleared). */
  floor = 1;
  /** HP carried into `floor` (0 after a death, as the realm reports it). */
  hp = maxHp(0);
  relic = 0;
  /** The cleared floors' logs, in order. */
  logs: string[] = [];
  clears: FloorClear[] = [];
  /** Totals over cleared floors. */
  beats = 0;
  damage = 0;
  ended: '' | 'dead' | 'cleared' = '';
  /**
   * Why a 'dead' attempt ended: a death in the sim, out of time (maxBeats
   * without a clear), forfeit (the player left a floor mid-run), or
   * unconfirmed (the live game and the replay disagreed on a floor). The realm
   * knows only 'dead'; the others are the client's.
   */
  reason: '' | 'dead' | 'time' | 'forfeit' | 'unconfirmed' = '';

  constructor(
    /** The UTC day it started; it plays that day's floors even past midnight. */
    readonly day: number,
    readonly attempt: number,
    readonly rules: DescentRules,
    /** Unique per run: what the chain submitter knows it by. */
    readonly id: string = newRunId(),
  ) {}

  /** Floors cleared. */
  get cleared(): number {
    return this.ended === 'cleared' ? this.rules.floors : this.floor - 1;
  }

  /**
   * Applies the sim's result of replaying `log` on the current floor (from
   * this.hp and this.relic) and moves the attempt on. A run that neither clears
   * nor dies is refused with "run:<reason>", as the realm refuses it, and
   * changes nothing, except one that ran unfinished for all maxBeats beats:
   * the realm refuses that too, but here it ends the attempt out of time.
   */
  next(log: string, res: RunResult, floor: Pick<DescentFloor, 'hasChest' | 'chestRelic'>): DescentOutcome {
    if (this.ended) throw new Error(`descent: the attempt has ended (${this.ended})`);
    if (!LOG_RE.test(log) || log.length > this.rules.maxBeats) throw new Error(`descent: bad log (${log.length} beats)`);
    if (res.cleared) return this.clear(log, res, floor);
    if (res.reason === 'dead') {
      this.end('dead');
      this.hp = 0;
      return 'dead';
    }
    if (res.reason === 'unfinished' && log.length === this.rules.maxBeats) {
      this.end('time');
      return 'dead';
    }
    throw new Error(`run:${res.reason}`);
  }

  /** The player left a floor mid-run: the attempt ends as a death does. */
  forfeit(): void {
    if (this.ended) throw new Error(`descent: the attempt has ended (${this.ended})`);
    this.end('forfeit');
    this.hp = 0;
  }

  /** The live game and the replay disagreed on the live floor: it is not counted and the attempt ends. */
  unconfirmed(): void {
    if (this.ended) throw new Error(`descent: the attempt has ended (${this.ended})`);
    this.end('unconfirmed');
  }

  private end(reason: 'dead' | 'time' | 'forfeit' | 'unconfirmed'): void {
    this.ended = 'dead';
    this.reason = reason;
  }

  summary(at: number): DescentSummary {
    return { day: this.day, attempt: this.attempt, floors: this.cleared, beats: this.beats, damage: this.damage, at };
  }

  private clear(log: string, res: RunResult, floor: Pick<DescentFloor, 'hasChest' | 'chestRelic'>): DescentOutcome {
    const n = this.floor;
    this.clears.push({ floor: n, relic: this.relic, hp: this.hp, beats: res.beats, damage: res.damage, log });
    this.logs.push(log);
    this.beats += res.beats;
    this.damage += res.damage;
    this.hp -= res.damage;
    if (floor.hasChest && res.chest) {
      this.relic = floor.chestRelic;
      this.hp = Math.min(this.hp, maxHp(this.relic));
    }
    if (n === this.rules.floors) {
      this.ended = 'cleared';
      return 'done';
    }
    this.floor++;
    if (HEAL_FLOORS.includes(this.floor) && this.hp < maxHp(this.relic)) this.hp++;
    return 'next';
  }
}

// ----- this browser's bests -----

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const KEY = 'torchbeat/descent/v1';
/** Days kept: today and the six before it (plus tomorrow, for a clock a little behind UTC). */
const KEEP_DAYS = 7;

/** The best clear of one floor of a day: what the ghost replays. */
export interface FloorBest {
  beats: number;
  damage: number;
  log: string;
  relic: number;
  hp: number;
  at: number;
}

/** A run's floors as kept for sending later: its id and the clears. */
export interface StoredRun {
  day: number;
  attempt: number;
  id: string;
  /** The run has ended (death, out of time, forfeit, all floors): recorded by the tab that played it. */
  ended: boolean;
  clears: FloorClear[];
}

interface DayData {
  /** Attempts started. */
  a: number;
  b?: DescentSummary;
  /** The best attempt's id and floors (b's run), so it can be sent after sign-in; e once it has ended. */
  r?: { id: string; clears: FloorClear[]; e?: boolean };
  /** Floor bests by floor number. */
  f: Record<string, FloorBest>;
}

interface Saved {
  days: Record<string, DayData>;
  /** All time: floors of each day's best attempt added up, and the days with one. */
  t?: { f: number; d: number };
}

const isCount = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

function readSummary(day: number, v: unknown): DescentSummary | undefined {
  const s = v as Partial<DescentSummary> | null;
  if (!s || typeof s !== 'object') return undefined;
  if (!(isCount(s.attempt) && isCount(s.floors, 99) && isCount(s.beats) && isCount(s.damage) && isCount(s.at))) return undefined;
  return { day, attempt: s.attempt, floors: s.floors, beats: s.beats, damage: s.damage, at: s.at };
}

function readFloor(v: unknown): FloorBest | undefined {
  const f = v as Partial<FloorBest> | null;
  if (!f || typeof f !== 'object') return undefined;
  if (!(typeof f.log === 'string' && LOG_RE.test(f.log) && isCount(f.beats) && isCount(f.damage) && isCount(f.relic, 2) && isCount(f.hp, 4) && f.hp >= 1 && isCount(f.at)))
    return undefined;
  return { beats: f.beats, damage: f.damage, log: f.log, relic: f.relic, hp: f.hp, at: f.at };
}

/** The best attempt's stored floors, if they add up to its summary. */
function readRun(v: unknown, b: DescentSummary): DayData['r'] {
  const r = v as { id?: unknown; clears?: unknown; e?: unknown } | null;
  if (!r || typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id) || !Array.isArray(r.clears)) return undefined;
  const clears: FloorClear[] = [];
  for (const [i, c] of (r.clears as Partial<FloorClear>[]).entries()) {
    if (!c || c.floor !== i + 1 || typeof c.log !== 'string' || !LOG_RE.test(c.log) || !isCount(c.beats) || !isCount(c.damage) || !isCount(c.relic, 2) || !isCount(c.hp, 4)) {
      return undefined;
    }
    clears.push({ floor: c.floor, relic: c.relic, hp: c.hp, beats: c.beats, damage: c.damage, log: c.log });
  }
  const beats = clears.reduce((t, c) => t + c.beats, 0);
  const damage = clears.reduce((t, c) => t + c.damage, 0);
  if (clears.length !== b.floors || beats !== b.beats || damage !== b.damage) return undefined;
  return { id: r.id, clears, ...(r.e === true ? { e: true } : {}) };
}

/** Parses the stored JSON, dropping anything malformed (storage is user-editable). */
function load(store: Store | null): Saved {
  let raw: unknown;
  try {
    raw = JSON.parse(store?.getItem(KEY) ?? '{}');
  } catch {
    return { days: {} };
  }
  const days: Record<string, DayData> = {};
  const rt = (raw as { t?: { f?: unknown; d?: unknown } } | null)?.t;
  const t = rt && isCount(rt.f) && isCount(rt.d) ? { f: rt.f, d: rt.d } : undefined;
  const src = (raw as { days?: unknown } | null)?.days;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return { days, ...(t ? { t } : {}) };
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    const day = Number(k);
    if (!isCount(day) || !v || typeof v !== 'object') continue;
    const d = v as { a?: unknown; b?: unknown; f?: unknown; r?: unknown };
    const f: Record<string, FloorBest> = {};
    if (d.f && typeof d.f === 'object') {
      for (const [n, fv] of Object.entries(d.f as Record<string, unknown>)) {
        const fb = readFloor(fv);
        if (fb && isCount(Number(n), 99)) f[n] = fb;
      }
    }
    const b = readSummary(day, d.b);
    days[k] = { a: isCount(d.a) ? d.a : 0, b, f };
    const r = b ? readRun(d.r, b) : undefined;
    if (r) days[k].r = r;
  }
  return { days, ...(t ? { t } : {}) };
}

/** localStorage, or null when the browser refuses it. */
function defaultStore(): Store | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * This browser's descent record: attempts started, the best attempt and each
 * floor's best clear, per day, for the last 7 days. Every storage call is
 * guarded: without storage it works for the page and keeps nothing.
 */
export class DescentStore {
  private data: Saved;

  constructor(
    private readonly store: Store | null = defaultStore(),
    private readonly now: () => number = Date.now,
  ) {
    this.data = load(store);
  }

  /**
   * Starts an attempt on day: its number within the day, from 1. Counted from
   * storage, so a tab loaded before another tab's run does not reuse its
   * number (two tabs starting at the same instant still can: runs are told
   * apart by DescentRun.id).
   */
  nextAttempt(day: number): number {
    const mine = this.data.days[day]?.a ?? 0;
    const d = this.fresh(day);
    d.a = Math.max(d.a, mine) + 1;
    this.save(day);
    return d.a;
  }

  best(day: number): DescentSummary | null {
    return this.data.days[day]?.b ?? null;
  }

  /** The best attempt of a day with its floors, or null (none, or kept from before floors were stored). */
  bestRun(day: number): StoredRun | null {
    const d = this.data.days[day];
    if (!d?.b || !d.r) return null;
    return { day, attempt: d.b.attempt, id: d.r.id, ended: !!d.r.e, clears: d.r.clears.map((c) => ({ ...c })) };
  }

  /** All-time floors (each day's best attempt added up) and days played, on this browser. */
  totals(): { floors: number; days: number } {
    const t = load(this.store).t ?? this.data.t;
    return { floors: t?.f ?? 0, days: t?.d ?? 0 };
  }

  floorBest(day: number, n: number): FloorBest | null {
    return this.data.days[day]?.f[n] ?? null;
  }

  /** Records the attempt's latest clear: that floor's best and the day's best attempt, each only if better. */
  noteClear(run: DescentRun, at = Date.now()): void {
    const c = run.clears[run.clears.length - 1];
    if (!c) return;
    const d = this.fresh(run.day);
    const old = d.f[c.floor];
    const better = !old || c.beats < old.beats || (c.beats === old.beats && c.damage < old.damage);
    if (better) d.f[c.floor] = { beats: c.beats, damage: c.damage, log: c.log, relic: c.relic, hp: c.hp, at };
    const s = run.summary(at);
    if (!d.b || betterSummary(s, d.b)) {
      // The day's best only grows: its new floors (and a first day) add to the totals.
      const t = load(this.store).t ?? this.data.t ?? { f: 0, d: 0 };
      this.data.t = { f: t.f + Math.max(0, s.floors - (d.b?.floors ?? 0)), d: t.d + (d.b ? 0 : 1) };
      d.b = s;
      d.r = { id: run.id, clears: run.clears.map((c) => ({ ...c })), ...(run.ended ? { e: true } : {}) };
    }
    this.save(run.day);
  }

  /**
   * The run has ended (a death, out of time, a forfeit, a floor the replay
   * refused): if it is the day's best, mark it final, so another tab that
   * hands it over after a reload does not take a run still being played as
   * ended. (Clearing all floors is recorded by noteClear.)
   */
  noteEnd(run: DescentRun): void {
    const r = this.fresh(run.day).r;
    if (!r || r.id !== run.id || r.e) return;
    r.e = true;
    this.save(run.day);
  }

  private day(day: number): DayData {
    this.data.days[day] ??= { a: 0, f: {} };
    return this.data.days[day]!;
  }

  /**
   * The day as storage has it now, for a change to it: another tab may have
   * written it since this page loaded. Without storage (or nothing stored for
   * the day), this page's copy stands.
   */
  private fresh(day: number): DayData {
    const stored = load(this.store).days[day];
    if (stored) this.data.days[day] = stored;
    return this.day(day);
  }

  /**
   * Writes the record, first dropping days outside the window around today:
   * older than the last 7, or later than tomorrow (left by a clock that was
   * wrong). The day being written always stays, so an attempt that started
   * before a clock change keeps its record.
   */
  /**
   * Writes the day `writing` (refreshed by fresh() before it changed) over
   * what storage holds now: the other days stay as other tabs left them, and
   * this page reads them too.
   */
  private save(writing: number): void {
    const today = todayUTC(this.now());
    const stored = load(this.store);
    // Days only this page has (storage refused an earlier write) are kept.
    this.data = { days: { ...this.data.days, ...stored.days, [writing]: this.day(writing) }, ...(this.data.t ?? stored.t ? { t: this.data.t ?? stored.t } : {}) };
    for (const k of Object.keys(this.data.days).map(Number)) {
      if (k !== writing && (k <= today - KEEP_DAYS || k > today + 1)) delete this.data.days[k];
    }
    try {
      this.store?.setItem(KEY, JSON.stringify(this.data));
    } catch {
      // Quota or blocked storage: kept for this page only.
    }
  }
}

/** This browser's best attempt of a day, or null. */
export function localBest(day: number, store: Store | null = defaultStore()): DescentSummary | null {
  return new DescentStore(store).best(day);
}

/** A run to race on a floor: its log and the relic and HP it started from. */
export interface FloorGhost {
  log: string;
  relic: number;
  hp: number;
  beats: number;
  /** Where it came from: this browser's best, or the chain's best of the day (FloorBest). */
  source: 'local' | 'chain';
  /** The chain best's player. */
  owner?: string;
}

/** The chain's best clear of a floor, as chain/descent.ts reads it. */
export interface ChainFloorRun {
  owner: string;
  beats: number;
  damage: number;
  log: string;
  relic: number;
  hp: number;
}

/**
 * The ghost to race on floor n of day: the chain's best of it when there is
 * one (prefetched; this is synchronous), unless this browser's best is
 * strictly better (fewer beats, then less damage: a run not submitted yet);
 * else this browser's best, or null.
 */
export function floorGhost(store: DescentStore, day: number, n: number, chain: ChainFloorRun | null = null): FloorGhost | null {
  const b = store.floorBest(day, n);
  const localWins = b && (!chain || b.beats < chain.beats || (b.beats === chain.beats && b.damage < chain.damage));
  if (b && localWins) return { log: b.log, relic: b.relic, hp: b.hp, beats: b.beats, source: 'local' };
  if (chain) return { log: chain.log, relic: chain.relic, hp: chain.hp, beats: chain.beats, source: 'chain', owner: chain.owner };
  return null;
}
