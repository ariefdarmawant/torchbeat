// World progress, pure: the hub's unlock rule, guest clears kept in this
// browser, the order to claim them in after sign-in, stars and skins.

export interface WorldRoom {
  id: string;
  name: string;
  x: number;
  y: number;
  clears: number;
  hidden: boolean;
}

/** One run kept locally: what the queue needs to submit it, plus what it earned. */
export interface GuestRun {
  roomID: string;
  log: string;
  relic: number;
  beats: number;
  damage: number;
  /** Star bits as the hub computes them: 1 clear, 2 flawless, 4 par. */
  stars: number;
  /** The relic this run picked up from the room's chest (0: none). */
  gained: number;
  /** ms since epoch. */
  at: number;
  /** Accounts this run was handed to the submit queue for. */
  claimed?: string[];
  /** Per account: a Verify rejection that will not change (the run fails its replay, the room is gone). */
  rejected?: Record<string, string>;
}

/** The player's on-chain record (PlayerData). */
export interface ChainRecord {
  rooms: Map<string, { best: number; damage: number; stars: number }>;
  /** Bitmask, bit = relic. */
  relics: number;
}

export const EMPTY_RECORD: ChainRecord = { rooms: new Map(), relics: 0 };

export const cellKey = (x: number, y: number): string => `${x},${y}`;

const NEIGHBORS: [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

export function popcount(b: number): number {
  let n = 0;
  for (; b; b &= b - 1) n++;
  return n;
}

/** Cells that count as reached: the hub and every cleared room on the map (hidden ones too). */
function reachedCells(world: readonly WorldRoom[], cleared: ReadonlySet<string>): Set<string> {
  const cells = new Set([cellKey(0, 0)]);
  for (const r of world) if (cleared.has(r.id)) cells.add(cellKey(r.x, r.y));
  return cells;
}

const touches = (cells: ReadonlySet<string>, x: number, y: number) => NEIGHBORS.some(([dx, dy]) => cells.has(cellKey(x + dx, y + dy)));

/** The hub's rule: a room opens once a room orthogonally next to it (or the hub) is cleared. */
export function isUnlocked(room: { x: number; y: number }, world: readonly WorldRoom[], cleared: ReadonlySet<string>): boolean {
  return touches(reachedCells(world, cleared), room.x, room.y);
}

/** IDs of rooms the player can play now (a hidden room is never playable). */
export function unlockedRooms(world: readonly WorldRoom[], cleared: ReadonlySet<string>): Set<string> {
  const cells = reachedCells(world, cleared);
  return new Set(world.filter((r) => !r.hidden && touches(cells, r.x, r.y)).map((r) => r.id));
}

/**
 * Rooms that count as cleared for unlocking: every room cleared on chain, plus
 * guest clears whose room the hub would have accepted, that is a room next to
 * the hub or to another counted room. A guest clear of a locked room (played
 * through a dare) opens nothing until a path reaches it.
 */
export function countedRooms(world: readonly WorldRoom[], chainCleared: ReadonlySet<string>, guestRooms: Iterable<string>): Set<string> {
  const byId = new Map(world.map((r) => [r.id, r]));
  const counted = new Set(chainCleared);
  const cells = reachedCells(world, counted);
  let pending = [...new Set(guestRooms)].filter((id) => !counted.has(id) && byId.has(id));
  for (let grew = true; grew; ) {
    grew = false;
    pending = pending.filter((id) => {
      const r = byId.get(id)!;
      if (r.hidden || !touches(cells, r.x, r.y)) return true;
      counted.add(id);
      cells.add(cellKey(r.x, r.y));
      grew = true;
      return false;
    });
  }
  return counted;
}

/** Verify reasons a later clear or chest can fix; anything else (the replay fails, the room is gone or hidden) is final. */
export function retryLater(reason: string): boolean {
  return reason === 'locked' || reason === 'relic';
}

// ----- claiming -----

export type SkipReason = 'unreachable' | 'relic' | 'unknown' | 'hidden' | 'done';

export interface ClaimPlan {
  /** Runs to queue, in an order where each is adjacent and its relic owned when it lands. */
  order: GuestRun[];
  skipped: { run: GuestRun; reason: SkipReason }[];
}

/** Whether a run would add anything to a record: a better best, a star bit, or a relic. */
function adds(run: GuestRun, rec: { best: number; damage: number; stars: number } | undefined, relics: number): boolean {
  if (!rec) return true;
  if (run.beats < rec.best || (run.beats === rec.best && run.damage < rec.damage)) return true;
  if (run.stars & ~rec.stars) return true;
  return run.gained !== 0 && (relics & (1 << run.gained)) === 0;
}

/**
 * Orders guest runs for submission: breadth-first from the hub over the
 * cleared set, so the hub sees each room as adjacent to something already
 * cleared (on chain, or by an earlier claim). A run with a relic waits until
 * that relic is owned (on chain, or from an earlier chest claim). Runs the
 * record already matches, rooms gone or hidden, and runs that can never be
 * reached are left out with the reason.
 */
export function claimOrder(runs: readonly GuestRun[], world: readonly WorldRoom[], chain: ChainRecord): ClaimPlan {
  const byId = new Map(world.map((r) => [r.id, r]));
  const skipped: ClaimPlan['skipped'] = [];
  let pending: GuestRun[] = [];
  for (const run of runs) {
    const room = byId.get(run.roomID);
    if (!room) skipped.push({ run, reason: 'unknown' });
    else if (room.hidden) skipped.push({ run, reason: 'hidden' });
    else pending.push(run);
  }

  const record = new Map(chain.rooms);
  let relics = chain.relics;
  const cells = reachedCells(world, new Set(record.keys()));
  // Breadth-first layers: distance from the hub orders a layer, then age.
  const dist = (r: WorldRoom) => Math.abs(r.x) + Math.abs(r.y);
  const order: GuestRun[] = [];
  for (;;) {
    const layer = pending
      .filter((run) => {
        const room = byId.get(run.roomID)!;
        return (record.has(run.roomID) || touches(cells, room.x, room.y)) && (run.relic === 0 || relics & (1 << run.relic));
      })
      .sort((a, b) => dist(byId.get(a.roomID)!) - dist(byId.get(b.roomID)!) || a.at - b.at);
    if (layer.length === 0) break;
    const taken = new Set(layer);
    pending = pending.filter((r) => !taken.has(r));
    for (const run of layer) {
      const rec = record.get(run.roomID);
      if (!adds(run, rec, relics)) {
        skipped.push({ run, reason: 'done' });
        continue;
      }
      order.push(run);
      const room = byId.get(run.roomID)!;
      cells.add(cellKey(room.x, room.y));
      if (run.gained) relics |= 1 << run.gained;
      const better = !rec || run.beats < rec.best || (run.beats === rec.best && run.damage < rec.damage);
      record.set(run.roomID, {
        best: better ? run.beats : rec.best,
        damage: better ? run.damage : rec.damage,
        stars: (rec?.stars ?? 0) | run.stars,
      });
    }
  }
  for (const run of pending) {
    const room = byId.get(run.roomID)!;
    const reachable = record.has(run.roomID) || touches(cells, room.x, room.y);
    skipped.push({ run, reason: reachable ? 'relic' : 'unreachable' });
  }
  return { order, skipped };
}

// ----- stars, relics, skins -----

/** Stars like the hub counts them: per room, the union of every run's star bits. */
export function starTotal(runs: readonly GuestRun[], chain: ChainRecord = EMPTY_RECORD): number {
  const bits = new Map<string, number>();
  for (const [id, r] of chain.rooms) bits.set(id, r.stars);
  for (const r of runs) bits.set(r.roomID, (bits.get(r.roomID) ?? 0) | r.stars);
  let n = 0;
  for (const b of bits.values()) n += popcount(b);
  return n;
}

export const RELICS: Record<number, { name: string; sprite: string; note: string }> = {
  1: { name: 'Featherboots', sprite: 'relic_featherboots', note: 'Dash every 3 beats, 2 hearts' },
  2: { name: 'Ironheart', sprite: 'relic_ironheart', note: '4 hearts, dash every 8 beats' },
};

export function ownedRelics(mask: number): number[] {
  return [1, 2].filter((r) => mask & (1 << r));
}

export type SkinId = 'ember' | 'ash' | 'moss' | 'gold';

export const SKINS: readonly { id: SkinId; name: string; stars: number }[] = [
  { id: 'ember', name: 'Ember', stars: 0 },
  { id: 'ash', name: 'Ash', stars: 6 },
  { id: 'moss', name: 'Moss', stars: 12 },
  { id: 'gold', name: 'Gold', stars: 18 },
];

export function skinUnlocked(skin: SkinId, stars: number): boolean {
  return stars >= (SKINS.find((s) => s.id === skin)?.stars ?? Infinity);
}

// ----- the guest store -----

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const GUEST_KEY = 'torchbeat/guest/v1';
const COVER = 1 | 2 | 4 | 8; // star bits, plus 8 for "picked up a relic"
const coverBits = (r: GuestRun) => r.stars | (r.gained ? 8 : 0);
const beats = (a: GuestRun, b: GuestRun) => a.beats - b.beats || a.damage - b.damage || a.at - b.at;

/**
 * Clears made in this browser, by anyone playing as a guest (and kept after
 * sign-in as the local record). Per room it keeps the best run plus the
 * fewest runs that earn the star bits and the relic the best one lacks, so
 * claiming them reproduces every star on chain.
 */
export class GuestStore {
  private mem: GuestRun[] = [];

  constructor(private readonly storage: Store | null) {
    this.mem = this.read();
  }

  private read(): GuestRun[] {
    try {
      const raw = this.storage?.getItem(GUEST_KEY);
      const v: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(v)) return v.filter((r): r is GuestRun => !!r && typeof r.roomID === 'string' && typeof r.log === 'string');
    } catch {
      // corrupt or unavailable: keep what this page has
    }
    return this.mem;
  }

  private write(all: GuestRun[]): void {
    this.mem = all;
    try {
      this.storage?.setItem(GUEST_KEY, JSON.stringify(all));
    } catch {
      // private mode or quota: kept for this page only
    }
  }

  runs(): GuestRun[] {
    return this.read().map((r) => ({ ...r }));
  }

  relics(): number {
    return this.read().reduce((m, r) => (r.gained ? m | (1 << r.gained) : m), 0);
  }

  /** Records a clear. Returns false when it adds nothing to this room's local record. */
  record(run: GuestRun): boolean {
    const all = this.read();
    const mine = all.filter((r) => r.roomID === run.roomID);
    if (mine.some((r) => r.log === run.log && r.relic === run.relic)) return false;
    const kept = cover([...mine, run]);
    if (!kept.includes(run)) return false;
    this.write([...all.filter((r) => r.roomID !== run.roomID), ...kept]);
    return true;
  }

  markClaimed(roomID: string, log: string, relic: number, owner: string): void {
    const all = this.read();
    for (const r of all) {
      if (r.roomID === roomID && r.log === log && r.relic === relic && !r.claimed?.includes(owner)) r.claimed = [...(r.claimed ?? []), owner];
    }
    this.write(all);
  }

  /** A claim the queue refused: count it as unclaimed again so it can be claimed later. */
  unmarkClaimed(roomID: string, log: string, relic: number, owner: string): void {
    const all = this.read();
    for (const r of all) {
      if (r.roomID === roomID && r.log === log && r.relic === relic && r.claimed) r.claimed = r.claimed.filter((o) => o !== owner);
    }
    this.write(all);
  }

  /** Records a final Verify rejection for this account: the run is not offered for claiming again. */
  markRejected(roomID: string, log: string, relic: number, owner: string, reason: string): void {
    const all = this.read();
    for (const r of all) {
      if (r.roomID === roomID && r.log === log && r.relic === relic) {
        r.rejected = { ...r.rejected, [owner]: reason };
        if (r.claimed) r.claimed = r.claimed.filter((o) => o !== owner);
      }
    }
    this.write(all);
  }

  rejected(owner: string): { run: GuestRun; reason: string }[] {
    return this.runs()
      .filter((r) => r.rejected?.[owner])
      .map((r) => ({ run: r, reason: r.rejected![owner]! }));
  }

  unclaimed(owner: string): GuestRun[] {
    return this.runs().filter((r) => !r.claimed?.includes(owner) && !r.rejected?.[owner]);
  }

  /** Room IDs cleared in this browser. */
  clearedIds(): Set<string> {
    return new Set(this.read().map((r) => r.roomID));
  }
}

/** Best run first, then the fewest extra runs (greedy, oldest first) that cover the bits the best lacks. */
function cover(runs: GuestRun[]): GuestRun[] {
  const sorted = [...runs].sort(beats);
  const best = sorted[0]!;
  const kept = [best];
  let have = coverBits(best);
  for (;;) {
    let pick: GuestRun | null = null;
    let gain = 0;
    for (const r of sorted) {
      const g = popcount(coverBits(r) & ~have & COVER);
      if (g > gain || (g === gain && g > 0 && pick && r.at < pick.at)) {
        pick = r;
        gain = g;
      }
    }
    if (!pick) break;
    kept.push(pick);
    have |= coverBits(pick);
  }
  return kept;
}
