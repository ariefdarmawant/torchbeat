import { describe, expect, it } from 'vitest';
import {
  GuestStore,
  countedRooms,
  retryLater,
  SKINS,
  claimOrder,
  isUnlocked,
  ownedRelics,
  popcount,
  skinUnlocked,
  starTotal,
  unlockedRooms,
  type ChainRecord,
  type GuestRun,
  type WorldRoom,
} from './progress';

// The launch ring as tools/e2e.sh publishes it.
const room = (id: string, x: number, y: number, hidden = false): WorldRoom => ({ id: `gno.land/r/t/rooms/${id}`, name: id, x, y, clears: 0, hidden });
const WORLD: WorldRoom[] = [
  room('cellar', 1, 0),
  room('leap', 1, 1),
  room('waltz', 0, 1),
  room('gallery', -1, 1),
  room('gate', -1, 0),
  room('bridge', 0, -1),
  room('far', 3, 0), // two cells east of cellar: only via (2,0)
  room('east', 2, 0),
];
const id = (s: string) => `gno.land/r/t/rooms/${s}`;
const byName = (s: string) => WORLD.find((r) => r.id === id(s))!;

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

let at = 1000;
function run(name: string, o: Partial<GuestRun> = {}): GuestRun {
  return { roomID: id(name), log: '1', relic: 0, beats: 10, damage: 0, stars: 1, gained: 0, at: at++, ...o };
}

const NONE: ChainRecord = { rooms: new Map(), relics: 0 };

describe('unlock rule (same as the hub)', () => {
  it('opens rooms orthogonally next to the hub at (0,0) with nothing cleared', () => {
    const open = unlockedRooms(WORLD, new Set());
    expect([...open].sort()).toEqual([id('bridge'), id('cellar'), id('gate'), id('waltz')].sort());
    // Diagonal to the hub is not adjacent.
    expect(isUnlocked(byName('leap'), WORLD, new Set())).toBe(false);
    expect(isUnlocked(byName('gallery'), WORLD, new Set())).toBe(false);
  });

  it('opens a room next to any cleared room', () => {
    const open = unlockedRooms(WORLD, new Set([id('cellar')]));
    expect(open.has(id('leap'))).toBe(true); // (1,1) touches cellar (1,0)
    expect(open.has(id('east'))).toBe(true); // (2,0) touches cellar
    expect(open.has(id('far'))).toBe(false); // (3,0) touches only east
    expect(open.has(id('gallery'))).toBe(false);
  });

  it('counts a hidden cleared room for adjacency but never lists a hidden room as playable', () => {
    const world = WORLD.map((r) => (r.id === id('east') ? { ...r, hidden: true } : r));
    const open = unlockedRooms(world, new Set([id('cellar'), id('east')]));
    expect(open.has(id('far'))).toBe(true);
    expect(open.has(id('east'))).toBe(false);
  });

  it('ignores cleared IDs that are not on the map', () => {
    expect(unlockedRooms(WORLD, new Set(['gno.land/r/t/rooms/gone'])).size).toBe(4);
  });
});

describe('local clears count like the hub would count them', () => {
  it('a guest clear of a locked room (say, through a dare) opens nothing until a neighbour is cleared', () => {
    // far (3,0) was cleared through a dare while locked: it must not open east (2,0)'s other side or itself count.
    expect([...countedRooms(WORLD, new Set(), [id('far')])]).toEqual([]);
    expect(unlockedRooms(WORLD, countedRooms(WORLD, new Set(), [id('far')])).has(id('east'))).toBe(false);
    // Once cellar and east are cleared, far is reachable and counts.
    expect([...countedRooms(WORLD, new Set(), [id('far'), id('east'), id('cellar')])].sort()).toEqual([id('cellar'), id('east'), id('far')].sort());
  });

  it('chain clears always count, and open the way for guest clears', () => {
    const counted = countedRooms(WORLD, new Set([id('cellar')]), [id('east')]);
    expect([...counted].sort()).toEqual([id('cellar'), id('east')].sort());
  });
});

describe('guest-claim ordering', () => {
  it('orders by BFS from the hub over the cleared set, so every claim is adjacent when it lands', () => {
    // Stored in the worst order: far first, hub-adjacent last.
    const runs = [run('far'), run('east'), run('leap'), run('cellar')];
    const plan = claimOrder(runs, WORLD, NONE);
    expect(plan.order.map((r) => r.roomID)).toEqual([id('cellar'), id('east'), id('leap'), id('far')]);
    expect(plan.skipped).toEqual([]);
  });

  it('excludes clears that are not connected to the hub through the cleared set', () => {
    const plan = claimOrder([run('far'), run('gallery'), run('waltz')], WORLD, NONE);
    expect(plan.order.map((r) => r.roomID)).toEqual([id('waltz'), id('gallery')]);
    expect(plan.skipped.map((s) => [s.run.roomID, s.reason])).toEqual([[id('far'), 'unreachable']]);
  });

  it('uses rooms already cleared on chain as reached', () => {
    const chain: ChainRecord = { rooms: new Map([[id('cellar'), { best: 5, damage: 0, stars: 7 }]]), relics: 0 };
    const plan = claimOrder([run('east'), run('far')], WORLD, chain);
    expect(plan.order.map((r) => r.roomID)).toEqual([id('east'), id('far')]);
  });

  it('skips runs the chain record already matches, keeps ones that add something', () => {
    const chain: ChainRecord = { rooms: new Map([[id('cellar'), { best: 10, damage: 0, stars: 1 }]]), relics: 0 };
    const same = run('cellar', { beats: 12, stars: 1 });
    const faster = run('cellar', { beats: 8, stars: 1, log: '2' });
    const flawless = run('cellar', { beats: 14, stars: 3, log: '3' });
    const plan = claimOrder([same, faster, flawless], WORLD, chain);
    expect(plan.order).toEqual([faster, flawless]);
    expect(plan.skipped).toEqual([{ run: same, reason: 'done' }]);
  });

  it('waits for the chest clear that grants a relic before a run that uses it', () => {
    const boots = run('gallery', { relic: 1, log: '9', beats: 8 }); // played with Featherboots, faster
    const chest = run('gallery', { gained: 1, log: '8' }); // picked the chest up
    const plan = claimOrder([boots, run('waltz'), chest], WORLD, NONE);
    expect(plan.order.map((r) => r.log)).toEqual(['1', '8', '9']);
  });

  it('excludes runs with a relic nobody will own, and rooms gone or hidden', () => {
    const world = WORLD.map((r) => (r.id === id('gate') ? { ...r, hidden: true } : r));
    const plan = claimOrder([run('cellar', { relic: 2 }), run('gate'), run('gone')], world, NONE);
    expect(plan.order).toEqual([]);
    expect(plan.skipped.map((s) => s.reason).sort()).toEqual(['hidden', 'relic', 'unknown']);
  });

  it('a relic already owned on chain needs no chest clear', () => {
    const plan = claimOrder([run('cellar', { relic: 2 })], WORLD, { rooms: new Map(), relics: 1 << 2 });
    expect(plan.order).toHaveLength(1);
  });
});

describe('which Verify rejections may pass later', () => {
  it('re-lists only locked and relic, which a later clear or chest can fix', () => {
    expect(retryLater('locked')).toBe(true);
    expect(retryLater('relic')).toBe(true);
    for (const r of ['run:dead', 'run:unfinished', 'unknown', 'hidden', 'log', 'owner']) expect(retryLater(r), r).toBe(false);
  });
});

describe('skins', () => {
  it('unlocks ember at 0, ash at 6, moss at 12 and gold at 18 stars', () => {
    expect(SKINS.map((s) => [s.id, s.stars])).toEqual([
      ['ember', 0],
      ['ash', 6],
      ['moss', 12],
      ['gold', 18],
    ]);
    expect(skinUnlocked('ember', 0)).toBe(true);
    expect(skinUnlocked('ash', 5)).toBe(false);
    expect(skinUnlocked('ash', 6)).toBe(true);
    expect(skinUnlocked('moss', 11)).toBe(false);
    expect(skinUnlocked('moss', 12)).toBe(true);
    expect(skinUnlocked('gold', 17)).toBe(false);
    expect(skinUnlocked('gold', 18)).toBe(true);
  });

  it('counts stars like the hub: the union of star bits per room', () => {
    expect(popcount(7)).toBe(3);
    const runs = [run('cellar', { stars: 1 }), run('cellar', { stars: 2 | 1 }), run('leap', { stars: 4 | 1 })];
    // cellar: 1|3 = 3 -> 2 stars; leap: 5 -> 2 stars.
    expect(starTotal(runs, NONE)).toBe(4);
    // The chain's bits merge in per room.
    const chain: ChainRecord = { rooms: new Map([[id('cellar'), { best: 1, damage: 0, stars: 4 | 1 }]]), relics: 0 };
    expect(starTotal(runs, chain)).toBe(5);
  });

  it('lists owned relics from the bitmask (bit = relic)', () => {
    expect(ownedRelics(0)).toEqual([]);
    expect(ownedRelics(1 << 1)).toEqual([1]);
    expect(ownedRelics((1 << 1) | (1 << 2))).toEqual([1, 2]);
  });
});

describe('GuestStore', () => {
  it('keeps the best run per room plus runs that add a star or a relic the best lacks', () => {
    const s = new GuestStore(memStorage());
    s.record(run('cellar', { beats: 20, stars: 3, log: 'a' })); // flawless, over par
    s.record(run('cellar', { beats: 15, stars: 5, damage: 1, log: 'b' })); // under par, hurt: new best
    s.record(run('cellar', { beats: 25, stars: 1, log: 'c' })); // adds nothing
    expect(s.runs().map((r) => r.log)).toEqual(['b', 'a']);
    s.record(run('cellar', { beats: 14, stars: 7, log: 'd' })); // covers everything
    expect(s.runs().map((r) => r.log)).toEqual(['d']);
  });

  it('keeps a chest run that is not the best', () => {
    const s = new GuestStore(memStorage());
    s.record(run('gallery', { beats: 30, gained: 1, log: 'chest' }));
    s.record(run('gallery', { beats: 12, log: 'fast' }));
    expect(s.runs().map((r) => r.log)).toEqual(['fast', 'chest']);
    expect(s.relics()).toBe(1 << 1);
  });

  it('marks runs claimed per account and survives a reload', () => {
    const st = memStorage();
    const s = new GuestStore(st);
    s.record(run('cellar', { log: 'x' }));
    s.record(run('waltz', { log: 'y' }));
    const owner = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    s.markClaimed(id('cellar'), 'x', 0, owner);
    const again = new GuestStore(st);
    expect(again.unclaimed(owner).map((r) => r.log)).toEqual(['y']);
    expect(again.unclaimed('g1other').map((r) => r.log)).toEqual(['x', 'y']);
  });

  it('unmarks a claim the queue refused, so it counts as unclaimed again', () => {
    const s = new GuestStore(memStorage());
    s.record(run('leap', { log: 'z' }));
    const owner = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    s.markClaimed(id('leap'), 'z', 0, owner);
    expect(s.unclaimed(owner)).toEqual([]);
    s.unmarkClaimed(id('leap'), 'z', 0, owner);
    expect(s.unclaimed(owner).map((r) => r.log)).toEqual(['z']);
  });

  it('keeps a permanent Verify rejection on the run: no longer unclaimed, listed with its reason', () => {
    const s = new GuestStore(memStorage());
    s.record(run('cellar', { log: 'bad' }));
    const owner = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    s.markRejected(id('cellar'), 'bad', 0, owner, 'run:dead');
    expect(s.unclaimed(owner)).toEqual([]);
    expect(s.rejected(owner).map((r) => [r.run.log, r.reason])).toEqual([['bad', 'run:dead']]);
    // Another account may still claim it.
    expect(s.unclaimed('g1other').map((r) => r.log)).toEqual(['bad']);
  });

  it('works without storage (private mode) and ignores corrupt data', () => {
    const broken = { getItem: () => '{not json', setItem: () => { throw new Error('quota'); }, removeItem: () => undefined };
    const s = new GuestStore(broken);
    expect(s.runs()).toEqual([]);
    s.record(run('cellar'));
    expect(s.runs()).toHaveLength(1);
  });
});
