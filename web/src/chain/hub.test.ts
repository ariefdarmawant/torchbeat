import { describe, expect, it, vi } from 'vitest';
import { HubReader, OFFLINE_WORLD, WorldFeed, loadWorld, roomFromData, roomPageUrl, shortAddr, type HubQuery, type LoadedWorld } from './hub';
import { NetError, TxError } from './rpc';
import { NETWORKS, chainConfig } from './config';
import { ROOMS } from '../game/rooms';

const cfg = NETWORKS.local;
const CELLAR = ROOMS[0]!;

function fakeQuery(answers: Record<string, string | Error>): HubQuery & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async qevalString(pkg, expr) {
      calls.push(`${pkg}.${expr}`);
      const a = answers[expr];
      if (a === undefined) throw new Error(`unexpected ${expr}`);
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

const WORLD_JSON = JSON.stringify([
  { id: CELLAR.id, name: 'Cellar Door', x: 1, y: 0, clears: 3, hidden: false },
  { id: 'gno.land/r/tbdev/torchbeat/rooms/leap', name: 'The Leap', x: 1, y: 1, clears: 0, hidden: false },
]);

describe('offline fallback', () => {
  it('uses the chain world when it answers in time', async () => {
    const hub = new HubReader(fakeQuery({ 'World()': WORLD_JSON }), cfg);
    const w = await loadWorld(hub, { timeoutMs: 4000 });
    expect(w.source).toBe('chain');
    expect(w.rooms.map((r) => r.name)).toEqual(['Cellar Door', 'The Leap']);
  });

  it('falls back to the six embedded launch rooms when the chain is unreachable', async () => {
    const hub = new HubReader(fakeQuery({ 'World()': new Error('fetch failed') }), cfg);
    const w = await loadWorld(hub, { timeoutMs: 4000 });
    expect(w.source).toBe('offline');
    expect(w.rooms).toBe(OFFLINE_WORLD);
    expect(w.rooms.map((r) => r.id)).toEqual(ROOMS.map((r) => r.id));
    expect(w.rooms.map((r) => [r.x, r.y])).toEqual([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [0, -1]]);
  });

  it('falls back when the chain takes longer than the timeout (4 s by default)', async () => {
    vi.useFakeTimers();
    try {
      const slow: HubQuery = { qevalString: () => new Promise(() => {}) };
      const p = loadWorld(new HubReader(slow, cfg));
      await vi.advanceTimersByTimeAsync(3999);
      let settled = false;
      void p.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect((await p).source).toBe('offline');
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back on a malformed or empty world', async () => {
    for (const bad of ['not json', '{}', '[]', '[{"id":3}]']) {
      const w = await loadWorld(new HubReader(fakeQuery({ 'World()': bad }), cfg), { timeoutMs: 100 });
      expect(w.source, bad).toBe('offline');
    }
  });
});

describe('WorldFeed: offline is never sticky', () => {
  it('upgrades to the chain world when a slow first answer lands after the 4 s fallback', async () => {
    vi.useFakeTimers();
    try {
      let answer!: (s: string) => void;
      const q: HubQuery = { qevalString: () => new Promise((r) => (answer = r)) };
      const seen: LoadedWorld[] = [];
      const feed = new WorldFeed(new HubReader(q, cfg), (w) => seen.push(w));
      const first = feed.start();
      await vi.advanceTimersByTimeAsync(4000);
      expect((await first).source).toBe('offline');
      answer(WORLD_JSON);
      await vi.advanceTimersByTimeAsync(0);
      expect(seen.map((w) => w.source)).toEqual(['chain']);
      expect(seen[0]!.rooms).toHaveLength(2);
      feed.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed world after 5, 10, 20, 40 s, then every 60 s, and stops once it answers', async () => {
    vi.useFakeTimers();
    try {
      const calls: number[] = [];
      let up = false;
      const q: HubQuery = {
        qevalString: async () => {
          calls.push(Date.now());
          if (!up) throw new NetError('down');
          return WORLD_JSON;
        },
      };
      const seen: LoadedWorld[] = [];
      const t0 = Date.now();
      const feed = new WorldFeed(new HubReader(q, cfg), (w) => seen.push(w));
      expect((await feed.start()).source).toBe('offline');
      await vi.advanceTimersByTimeAsync(5000 + 10000 + 20000 + 40000 + 60000 + 60000);
      expect(calls.map((c) => Math.round((c - t0) / 1000))).toEqual([0, 5, 15, 35, 75, 135, 195]);
      up = true;
      await vi.advanceTimersByTimeAsync(60000);
      expect(seen.map((w) => w.source)).toEqual(['chain']);
      await vi.advanceTimersByTimeAsync(600000);
      expect(calls).toHaveLength(8);
      feed.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries at once when the browser comes back online', async () => {
    vi.useFakeTimers();
    try {
      let up = false;
      const q: HubQuery = { qevalString: async () => (up ? WORLD_JSON : Promise.reject(new NetError('down'))) };
      const seen: LoadedWorld[] = [];
      const feed = new WorldFeed(new HubReader(q, cfg), (w) => seen.push(w));
      await feed.start();
      up = true;
      feed.retryNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(seen.map((w) => w.source)).toEqual(['chain']);
      feed.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('HubReader', () => {
  it('caches reads per session and drops them on invalidate', async () => {
    const q = fakeQuery({ [`Board("${CELLAR.id}")`]: '[]', 'World()': WORLD_JSON });
    const hub = new HubReader(q, cfg);
    await hub.board(CELLAR.id);
    await hub.board(CELLAR.id);
    expect(q.calls).toHaveLength(1);
    hub.invalidate(CELLAR.id);
    await hub.board(CELLAR.id);
    expect(q.calls).toHaveLength(2);
  });

  it('does not cache a failed read', async () => {
    let n = 0;
    const q: HubQuery = { qevalString: async () => (n++ === 0 ? Promise.reject(new Error('down')) : '[]') };
    const hub = new HubReader(q, cfg);
    await expect(hub.board(CELLAR.id)).rejects.toThrow('down');
    await expect(hub.board(CELLAR.id)).resolves.toEqual([]);
  });

  it('parses PlayerData and quotes arguments as Go strings', async () => {
    const addr = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    const q = fakeQuery({ [`PlayerData("${addr}")`]: '{"renown":1,"relics":2,"stars":4,"cleared":1,"rooms":[{"id":"x","best":5,"damage":0,"stars":7}]}' });
    const p = await new HubReader(q, cfg).playerData(addr);
    expect(p).toEqual({ renown: 1, relics: 2, stars: 4, cleared: 1, rooms: [{ id: 'x', best: 5, damage: 0, stars: 7 }] });
  });

  it('Verify with no owner, as a dare check', async () => {
    const q = fakeQuery({ [`Verify("${CELLAR.id}", "22", 1, "")`]: '{"ok":false,"reason":"run:dead","beat":2}' });
    expect(await new HubReader(q, cfg).verify(CELLAR.id, '22', 1, '')).toEqual({ ok: false, reason: 'run:dead', beat: 2 });
  });

  it('resolves @names through r/sys/users and falls back to a short address', async () => {
    const named = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    const plain = 'g1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const q: HubQuery = {
      async qevalString(pkg, expr) {
        expect(pkg).toBe('gno.land/r/sys/users');
        if (expr.includes(named)) return 'erin_b';
        throw new Error('VM panic: nil pointer');
      },
    };
    const hub = new HubReader(q, cfg);
    expect(await hub.displayName(named)).toBe('@erin_b');
    expect(await hub.displayName(plain)).toBe(shortAddr(plain));
    expect(shortAddr(plain)).toBe('g1aaaa…aaaa');
  });

  it('does not keep the short-address fallback after a network failure: the name is asked again', async () => {
    const addr = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    let down = true;
    const q: HubQuery = { qevalString: async () => (down ? Promise.reject(new NetError('fetch failed')) : 'erin_b') };
    const hub = new HubReader(q, cfg);
    expect(await hub.displayName(addr)).toBe(shortAddr(addr));
    down = false;
    expect(await hub.displayName(addr)).toBe('@erin_b');
    // A chain answer (no such user) is final for the session.
    const q2: HubQuery = { qevalString: async () => Promise.reject(new TxError('nil pointer', true)) };
    const hub2 = new HubReader(q2, cfg);
    expect(await hub2.displayName(addr)).toBe(shortAddr(addr));
  });

  it('tells "no name" (final) from "could not ask" (rejects), so a lookup failure is not taken as nameless', async () => {
    const addr = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    let answer: () => Promise<string> = () => Promise.reject(new NetError('fetch failed'));
    const hub = new HubReader({ qevalString: () => answer() }, cfg);
    await expect(hub.userName(addr)).rejects.toBeInstanceOf(NetError);
    answer = () => Promise.reject(new TxError('nil pointer', true));
    expect(await hub.userName(addr)).toBeNull();
    answer = async () => 'erin_b';
    expect(await hub.userName(addr)).toBeNull(); // final for the session
    hub.forgetName(addr);
    expect(await hub.userName(addr)).toBe('erin_b');
    expect(await hub.displayName(addr)).toBe('@erin_b');
  });

  it('asks again after forgetName: a name claimed this session shows', async () => {
    const addr = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    let name: string | null = null;
    const q: HubQuery = { qevalString: async () => (name === null ? Promise.reject(new TxError('nil pointer', true)) : name) };
    const hub = new HubReader(q, cfg);
    expect(await hub.displayName(addr)).toBe(shortAddr(addr));
    name = 'nym-arief123';
    expect(await hub.displayName(addr)).toBe(shortAddr(addr)); // still the final answer
    hub.forgetName(addr);
    expect(await hub.displayName(addr)).toBe('@nym-arief123');
  });
});

describe('room data', () => {
  it('turns RoomData into a playable room (grid trimmed like the embedded copy)', () => {
    const r = roomFromData(CELLAR.id, 'Cellar Door', {
      grid: '\n' + CELLAR.grid,
      props: CELLAR.props,
      objective: 'EXIT',
      par: 22,
      author: 'g1x',
      x: 1,
      y: 0,
      clears: 0,
      uniques: 0,
      chest: 0,
    });
    expect(r).toMatchObject({ id: CELLAR.id, slug: 'cellar', name: 'Cellar Door', grid: CELLAR.grid, par: 22, objective: 'EXIT', chest: 0 });
  });

  it('links a room page on gnoweb for each network', () => {
    expect(roomPageUrl(chainConfig({ network: 'onyx', hub: 'gno.land/r/tbdev/torchbeat/v1' }), CELLAR.id)).toBe(`https://onyx.testnets.gno.land/r/tbdev/torchbeat/v1:room/${CELLAR.id}`);
    expect(roomPageUrl(NETWORKS.local, CELLAR.id)).toBe(`http://127.0.0.1:8888/r/tbdev/torchbeat/v1:room/${CELLAR.id}`);
  });
});

describe('a build with no hub', () => {
  const none = chainConfig({ network: 'onyx' });
  it('reads nothing from the chain and plays the launch rooms offline', async () => {
    const q = fakeQuery({ 'World()': WORLD_JSON });
    const hub = new HubReader(q, none);
    await expect(hub.world()).rejects.toThrow(/VITE_TB_HUB/);
    await expect(hub.verify(CELLAR.id, CELLAR.proof, 0, '')).rejects.toThrow(/VITE_TB_HUB/);
    const w = await loadWorld(hub, { timeoutMs: 100 });
    expect(w.source).toBe('offline');
    expect(q.calls).toEqual([]);
  });
  it('links a room to its own realm page, not to a guessed hub', () => {
    expect(roomPageUrl(none, CELLAR.id)).toBe(`https://onyx.testnets.gno.land${CELLAR.id.replace(/^gno\.land/, '')}`);
  });
});
