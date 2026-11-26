// Reads from the hub through vm/qeval (free, no wallet): the world map, room
// data, boards, player records, Verify, and r/sys/users names. Results are
// cached for the page session; a failed read is not cached. Small on purpose:
// it loads with the game, while the signing code is a separate chunk.

import { requireHub, type ChainConfig } from './config';
import type { Room } from '../game/rooms';
import { ROOMS } from '../game/rooms';
import type { WorldRoom } from '../game/progress';
import { NetError } from './rpc';

export interface HubQuery {
  qevalString(pkg: string, expr: string): Promise<string>;
}

export interface RoomInfo {
  grid: string;
  props: string;
  objective: string;
  par: number;
  author: string;
  x: number;
  y: number;
  clears: number;
  uniques: number;
  chest: number;
}

export interface BoardEntry {
  owner: string;
  beats: number;
  damage: number;
  route: string;
  log: string;
  height: number;
  relic: number;
}

export interface PlayerInfo {
  renown: number;
  relics: number;
  stars: number;
  cleared: number;
  rooms: { id: string; best: number; damage: number; stars: number }[];
}

export type VerifyOutcome =
  | { ok: true; beats: number; damage: number; stars: number; route: string }
  | { ok: false; reason: string; beat: number };

const USERS = 'gno.land/r/sys/users';
const q = (s: string) => JSON.stringify(s);

export function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

/** The room's page on gnoweb, where the chain draws its best run; with no hub configured, the room realm's own page. */
export function roomPageUrl(cfg: ChainConfig, roomID: string): string {
  if (!cfg.hubPath) return `${cfg.gnowebUrl}${roomID.replace(/^gno\.land/, '')}`;
  return `${cfg.gnowebUrl}${cfg.hubPath.replace(/^gno\.land/, '')}:room/${roomID}`;
}

/** A playable room from RoomData (the realm's grid literal starts with a newline). */
export function roomFromData(id: string, name: string, d: RoomInfo): Room {
  return {
    id,
    slug: id.slice(id.lastIndexOf('/') + 1),
    name,
    objective: d.objective === 'SLAY' ? 'SLAY' : 'EXIT',
    grid: d.grid.replace(/^\n/, ''),
    props: d.props,
    chest: d.chest,
    proof: '',
    par: d.par,
    x: d.x,
    y: d.y,
  };
}

/** The six launch rooms, for when the chain cannot be reached. */
export const OFFLINE_WORLD: readonly WorldRoom[] = ROOMS.map((r) => ({ id: r.id, name: r.name, x: r.x, y: r.y, clears: 0, hidden: false }));

function isWorld(v: unknown): v is WorldRoom[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((r) => r && typeof r.id === 'string' && typeof r.name === 'string' && Number.isInteger(r.x) && Number.isInteger(r.y))
  );
}

export class HubReader {
  private cache = new Map<string, Promise<unknown>>();

  constructor(
    private readonly rpc: HubQuery,
    readonly cfg: ChainConfig,
  ) {}

  /**
   * One cached qeval, parsed, on the hub unless `pkg` names another realm. A
   * rejection drops the entry so the next call retries. A hub read rejects
   * when the build has no hub.
   */
  private read<T>(key: string, expr: string, parse: (s: string) => T, pkg: () => string = () => requireHub(this.cfg)): Promise<T> {
    let p = this.cache.get(key) as Promise<T> | undefined;
    if (!p) {
      p = Promise.resolve()
        .then(() => this.rpc.qevalString(pkg(), expr))
        .then(parse);
      this.cache.set(key, p);
      p.catch(() => this.cache.get(key) === p && this.cache.delete(key));
    }
    return p;
  }

  world(): Promise<WorldRoom[]> {
    return this.read('world', 'World()', (s) => {
      const v: unknown = JSON.parse(s);
      if (!isWorld(v)) throw new Error('World() returned no rooms');
      return v.map((r) => ({ id: r.id, name: r.name, x: r.x, y: r.y, clears: Number(r.clears) || 0, hidden: !!r.hidden }));
    });
  }

  roomData(id: string): Promise<RoomInfo> {
    return this.read(`room:${id}`, `RoomData(${q(id)})`, (s) => {
      const v = JSON.parse(s) as RoomInfo;
      if (typeof v.grid !== 'string') throw new Error(`no room ${id}`);
      return v;
    });
  }

  board(id: string): Promise<BoardEntry[]> {
    return this.read(`board:${id}`, `Board(${q(id)})`, (s) => JSON.parse(s) as BoardEntry[]);
  }

  playerData(addr: string): Promise<PlayerInfo> {
    return this.read(`player:${addr}`, `PlayerData(${q(addr)})`, (s) => JSON.parse(s) as PlayerInfo);
  }

  /** Verify is never cached: the answer depends on the chain's state at that moment. */
  async verify(roomID: string, log: string, relic: number, owner: string): Promise<VerifyOutcome> {
    const s = await this.rpc.qevalString(requireHub(this.cfg), `Verify(${q(roomID)}, ${q(log)}, ${relic}, ${q(owner)})`);
    const v = JSON.parse(s) as Record<string, unknown>;
    if (v.ok === true) return { ok: true, beats: Number(v.beats), damage: Number(v.damage), stars: Number(v.stars), route: String(v.route ?? '') };
    return { ok: false, reason: String(v.reason ?? 'unknown'), beat: Number(v.beat ?? 0) };
  }

  /**
   * addr's r/sys/users name (no "@"), or null when it has none. An
   * unregistered address panics on nil in the realm: that answer is final for
   * the session. A network failure rejects (NetError), so "could not ask" is
   * never taken for "no name"; the next call asks again.
   */
  userName(addr: string): Promise<string | null> {
    const key = `name:${addr}`;
    return this.read(key, `ResolveAddress(address(${q(addr)})).Name()`, (s) => s || null, () => USERS).catch((e: unknown) => {
      if (e instanceof NetError) throw e;
      const none = Promise.resolve(null);
      this.cache.set(key, none);
      return none;
    });
  }

  /** "@name" from r/sys/users, else the short address (also while the chain cannot be asked). */
  displayName(addr: string): Promise<string> {
    return this.userName(addr).then(
      (n) => (n ? `@${n}` : shortAddr(addr)),
      () => shortAddr(addr),
    );
  }

  /** Forgets addr's name, so the next displayName asks r/sys/users again (after a claim). */
  forgetName(addr: string): void {
    this.cache.delete(`name:${addr}`);
  }

  /** Drops cached reads that a new clear changes: the world's counts, the room, its board, the player. */
  invalidate(roomID?: string, player?: string): void {
    this.cache.delete('world');
    if (roomID) {
      this.cache.delete(`room:${roomID}`);
      this.cache.delete(`board:${roomID}`);
    }
    if (player) this.cache.delete(`player:${player}`);
  }
}

/** Retry delays after a failed world read; then every RETRY_EVERY_MS. */
export const WORLD_RETRY_MS = [5000, 10_000, 20_000, 40_000];
export const WORLD_RETRY_EVERY_MS = 60_000;

/**
 * The world, never stuck offline: start() answers within the timeout (the
 * chain world, or the embedded launch rooms), and if that was the fallback,
 * the feed keeps going. A slow first read that lands later, or a retry after
 * 5, 10, 20, 40 s and then every 60 s (or at once on retryNow, e.g. the
 * browser's `online` event), upgrades to the chain world through onChain.
 */
export class WorldFeed {
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight = false;
  private done = false;
  private stopped = false;

  constructor(
    private readonly hub: HubReader,
    private readonly onChain: (w: LoadedWorld) => void,
    private readonly timeoutMs = 4000,
  ) {}

  async start(): Promise<LoadedWorld> {
    const p = this.hub.world();
    this.inflight = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${this.timeoutMs} ms`)), this.timeoutMs)));
    try {
      const rooms = await Promise.race([p, timeout]);
      this.inflight = false;
      this.done = true;
      return { source: 'chain', rooms };
    } catch (e) {
      // Fell back: the first read may still land, else retry with backoff.
      this.settle(p);
      return { source: 'offline', rooms: OFFLINE_WORLD, error: e instanceof Error ? e.message : String(e) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Try now (the browser came back online), unless a read is already on its way. */
  retryNow(): void {
    if (this.done || this.stopped || this.inflight) return;
    clearTimeout(this.timer);
    this.tryOnce();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private tryOnce(): void {
    this.inflight = true;
    this.settle(this.hub.world());
  }

  private settle(p: Promise<WorldRoom[]>): void {
    p.then(
      (rooms) => {
        this.inflight = false;
        if (this.done || this.stopped) return;
        this.done = true;
        clearTimeout(this.timer);
        this.onChain({ source: 'chain', rooms });
      },
      () => {
        this.inflight = false;
        if (this.done || this.stopped) return;
        const delay = WORLD_RETRY_MS[this.attempt++] ?? WORLD_RETRY_EVERY_MS;
        this.timer = setTimeout(() => this.tryOnce(), delay);
      },
    );
  }
}

export interface LoadedWorld {
  source: 'chain' | 'offline';
  rooms: readonly WorldRoom[];
  error?: string;
}

/** The world from the chain, or the six embedded launch rooms if it fails or takes longer than timeoutMs. */
export async function loadWorld(hub: HubReader, opts: { timeoutMs?: number } = {}): Promise<LoadedWorld> {
  const timeoutMs = opts.timeoutMs ?? 4000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    return { source: 'chain', rooms: await Promise.race([hub.world(), timeout]) };
  } catch (e) {
    return { source: 'offline', rooms: OFFLINE_WORLD, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}
