import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubCall, HubSigner } from './queue';
import { NetError, SessionError, TxError } from './rpc';
import { TAVERN_TEXT, TavernFeed, socketUrl, validPost, type TavernBatch, type TavernPost } from './tavern';

const TAVERN = 'gno.land/r/tbother/tavern/v2';
const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';

const post = (seq: number): TavernPost => ({ seq, author: ME, name: seq % 2 ? 'nym-arief123' : '', msg: `hello ${seq}`, height: 100 + seq });

/** The realm's Since over a list of posts, keeping the newest 50, as tavern.gno does. */
class FakeTavern {
  posts: TavernPost[] = [];
  down = false;
  reads: number[] = [];
  /** Answer with every retained post, ignoring the argument (a stale or replayed answer). */
  sloppy = false;
  add(...seqs: number[]) {
    this.posts.push(...seqs.map(post));
  }
  read = async (seq: number): Promise<string> => {
    this.reads.push(seq);
    if (this.down) throw new NetError('abci_query: fetch failed');
    const newest = this.posts.at(-1)?.seq ?? 0;
    const kept = this.posts.filter((p) => p.seq > newest - 50);
    const out = this.sloppy ? kept : kept.filter((p) => p.seq > seq);
    return JSON.stringify({ seq: newest, posts: out });
  };
}

function feedOf(t: FakeTavern, o: Partial<ConstructorParameters<typeof TavernFeed>[0]> = {}) {
  const batches: TavernBatch[] = [];
  const feed = new TavernFeed({ read: t.read, pkg: TAVERN, signer: () => null, onPosts: (b) => batches.push(b), WebSocket: null, ...o });
  return { feed, batches };
}

describe('TavernFeed.poll', () => {
  it('returns each post once, oldest first, and follows from the newest seq it saw', async () => {
    const t = new FakeTavern();
    t.add(1, 2, 3);
    const { feed, batches } = feedOf(t);
    expect((await feed.poll()).map((p) => p.seq)).toEqual([1, 2, 3]);
    expect(feed.since).toBe(3);
    expect(await feed.poll()).toEqual([]);
    t.add(4);
    expect((await feed.poll()).map((p) => p.seq)).toEqual([4]);
    expect(t.reads).toEqual([0, 3, 3]);
    expect(batches.map((b) => b.posts.map((p) => p.seq))).toEqual([[1, 2, 3], [4]]);
  });

  it('says once when the first read has landed, so an empty Tavern can show as empty', async () => {
    const t = new FakeTavern();
    let changes = 0;
    const { feed, batches } = feedOf(t, { onChange: () => changes++ });
    expect(feed.loaded).toBe(false);
    t.down = true;
    await feed.poll().catch(() => undefined);
    expect(feed.loaded).toBe(false);
    t.down = false;
    changes = 0;
    await feed.poll();
    expect(feed.loaded).toBe(true);
    expect(changes).toBe(2); // back online, and loaded
    await feed.poll();
    expect(changes).toBe(2);
    expect(batches).toEqual([]);
  });

  it('drops posts it has already handed out, even when the node answers with old ones', async () => {
    const t = new FakeTavern();
    t.sloppy = true;
    t.add(1, 2);
    const { feed } = feedOf(t);
    await feed.poll();
    t.add(3);
    expect((await feed.poll()).map((p) => p.seq)).toEqual([3]);
  });

  it('survives an RPC outage: no post is skipped or repeated, and it resumes from the last seq', async () => {
    const t = new FakeTavern();
    t.add(1, 2);
    const { feed, batches } = feedOf(t);
    await feed.poll();
    t.down = true;
    t.add(3, 4); // posted while this client cannot read
    await expect(feed.poll()).rejects.toBeInstanceOf(NetError);
    await expect(feed.poll()).rejects.toBeInstanceOf(NetError);
    expect(feed.since).toBe(2);
    expect(feed.online).toBe(false);
    t.down = false;
    t.add(5);
    expect((await feed.poll()).map((p) => p.seq)).toEqual([3, 4, 5]);
    expect(feed.online).toBe(true);
    expect(batches.flatMap((b) => b.posts.map((p) => p.seq))).toEqual([1, 2, 3, 4, 5]);
  });

  it('runs overlapping polls one after another, so two never hand out the same post', async () => {
    const t = new FakeTavern();
    t.add(1, 2, 3);
    const { feed } = feedOf(t);
    const [a, b] = await Promise.all([feed.poll(), feed.poll()]);
    expect([...a, ...b].map((p) => p.seq)).toEqual([1, 2, 3]);
  });

  it('flags posts that fell out of the ring before this client read them', async () => {
    const t = new FakeTavern();
    t.add(1, 2);
    const { feed, batches } = feedOf(t);
    await feed.poll();
    t.add(...Array.from({ length: 70 }, (_, i) => i + 3)); // 3..72: the ring keeps 23..72
    const got = await feed.poll();
    expect(got[0]!.seq).toBe(23);
    expect(batches.at(-1)!.gap).toBe(true);
    expect(batches[0]!.gap).toBe(false); // a first read of the newest 50 is not a gap
  });

  it('starts over with a gap when two reads in a row agree the board is below since (a reset)', async () => {
    const t = new FakeTavern();
    t.add(1, 2, 3);
    const { feed, batches } = feedOf(t);
    await feed.poll();
    t.posts = [post(1)]; // a fresh chain: one post so far
    expect(await feed.poll()).toEqual([]); // one low read could be a node that lags: wait for another
    expect(feed.since).toBe(3);
    expect((await feed.poll()).map((p) => p.seq)).toEqual([1]);
    expect(feed.since).toBe(1);
    expect(batches.at(-1)).toMatchObject({ gap: true, reset: true });
    t.add(2);
    expect((await feed.poll()).map((p) => p.seq)).toEqual([2]);
  });

  it('starts over at once when the chain says the board is empty (seq 0)', async () => {
    const t = new FakeTavern();
    t.add(1, 2, 3);
    const { feed, batches } = feedOf(t);
    await feed.poll();
    t.posts = [];
    expect(await feed.poll()).toEqual([]);
    expect(feed.since).toBe(0);
    expect(batches.at(-1)).toEqual({ posts: [], gap: true, reset: true });
  });

  it('ignores one read from a node that lags behind (load-balanced RPC): no redraw, no gap (M1)', async () => {
    const t = new FakeTavern();
    t.add(1, 2, 3, 4, 5);
    // A lagging node has posts 1..3 only; the balancer sends each read to one node or the other.
    const lag = async (seq: number) => JSON.stringify({ seq: 3, posts: [post(1), post(2), post(3)].filter((p) => p.seq > seq) });
    let node = t.read;
    const { feed, batches } = feedOf(t, { read: (seq) => node(seq) });
    await feed.poll();
    node = lag;
    expect(await feed.poll()).toEqual([]);
    node = t.read;
    t.add(6);
    expect((await feed.poll()).map((p) => p.seq)).toEqual([6]);
    expect(batches.map((b) => b.reset ?? false)).toEqual([false, false]);
    expect(batches.map((b) => b.gap)).toEqual([false, false]);
    // And again later: a single low read after the healthy one is still not a reset.
    node = lag;
    expect(await feed.poll()).toEqual([]);
    expect(feed.since).toBe(6);
  });

  it('drops malformed posts and never hands out a seq at or below since', async () => {
    const t = new FakeTavern();
    const bad = [{ seq: 1, author: ME, name: '', msg: 3, height: 1 }, { seq: 'x' }, null];
    const read = async () => JSON.stringify({ seq: 2, posts: [...bad, post(2)] });
    const { feed } = feedOf(t, { read });
    expect((await feed.poll()).map((p) => p.seq)).toEqual([2]);
  });
});

describe('TavernFeed.post', () => {
  function signerOf(fn: (c: HubCall) => Promise<{ hash: string }>) {
    const calls: HubCall[] = [];
    const s: HubSigner = { mode: 'session', master: ME, send: (c) => (calls.push(c), fn(c)) };
    return { s, calls };
  }

  it('checks the message before anything is signed', async () => {
    const t = new FakeTavern();
    const { s, calls } = signerOf(async () => ({ hash: 'h' }));
    const { feed } = feedOf(t, { signer: () => s });
    for (const bad of ['', 'x'.repeat(141), 'hi <b>', 'café', 'line\nbreak']) {
      expect(await feed.post(bad), bad).toEqual({ ok: false, reason: 'message', text: TAVERN_TEXT.message });
    }
    expect(calls).toEqual([]);
    expect(validPost("Floor 7, anyone? It's mean - really!")).toBe(true);
    expect(validPost('x'.repeat(140))).toBe(true);
  });

  it('posts to the tavern and reads the board again', async () => {
    const t = new FakeTavern();
    const { s, calls } = signerOf(async () => {
      t.add(1);
      return { hash: 'h' };
    });
    const { feed, batches } = feedOf(t, { signer: () => s, waitTx: async () => ({ height: 9 }) });
    expect(await feed.post('Made it to floor 9')).toEqual({ ok: true });
    expect(calls).toEqual([{ pkg: TAVERN, func: 'Post', args: ['Made it to floor 9'] }]);
    expect(batches.at(-1)!.posts.map((p) => p.seq)).toEqual([1]);
  });

  it('turns the realm and key refusals into words', async () => {
    const t = new FakeTavern();
    const cases: [Error, string][] = [
      [new TxError('slow down', true), 'slow-down'],
      [new TxError('explore first', true), 'explore-first'],
      [new SessionError('not allowed'), 'session'],
      [new NetError('fetch failed'), 'network'],
    ];
    for (const [err, reason] of cases) {
      const { s } = signerOf(async () => {
        throw err;
      });
      const r = await feedOf(t, { signer: () => s }).feed.post('hello');
      expect(r).toMatchObject({ ok: false, reason });
      expect((r as { text: string }).text).toBe(TAVERN_TEXT[reason as keyof typeof TAVERN_TEXT]);
    }
    expect(await feedOf(t).feed.post('hello')).toMatchObject({ ok: false, reason: 'no-signer' });
    // A post refused once it reached a block reads the same.
    const { s } = signerOf(async () => ({ hash: 'h' }));
    const late = feedOf(t, { signer: () => s, waitTx: async () => ({ height: 9, error: new TxError('slow down', true) }) });
    expect(await late.feed.post('hello')).toMatchObject({ ok: false, reason: 'slow-down' });
  });

  it('says "check the feed" when a sent post was not seen landing, instead of inviting a duplicate', async () => {
    const t = new FakeTavern();
    const { s } = signerOf(async () => {
      t.add(1); // it did land
      return { hash: 'h' };
    });
    const { feed, batches } = feedOf(t, {
      signer: () => s,
      waitTx: async () => {
        throw new NetError('tx h not included in time');
      },
    });
    expect(await feed.post('hello')).toEqual({ ok: false, reason: 'unknown', text: TAVERN_TEXT.unknown });
    expect(TAVERN_TEXT.unknown).toBe('Sent, but not confirmed yet. Check the feed before posting again.');
    expect(batches.at(-1)!.posts.map((p) => p.seq)).toEqual([1]); // the next read shows it
  });

  it('has no em dash in what it says', () => {
    for (const text of Object.values(TAVERN_TEXT)) expect(text).not.toMatch(/\u2014/);
  });
});

describe('TavernFeed following new blocks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A WebSocket stand-in the test drives: open, server messages, close. */
  class FakeSocket {
    static all: FakeSocket[] = [];
    sent: unknown[] = [];
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {
      FakeSocket.all.push(this);
    }
    send(s: string) {
      this.sent.push(JSON.parse(s));
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    reply(o: unknown) {
      this.onmessage?.({ data: JSON.stringify(o) });
    }
  }
  beforeEach(() => (FakeSocket.all = []));

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it('subscribes to NewBlock and reads the board on each block', async () => {
    const t = new FakeTavern();
    const { feed } = feedOf(t, { WebSocket: FakeSocket as never, socketUrl: 'ws://node/websocket' });
    feed.start();
    await flush();
    const ws = FakeSocket.all[0]!;
    expect(ws.url).toBe('ws://node/websocket');
    ws.open();
    expect(ws.sent).toEqual([{ jsonrpc: '2.0', id: 'tb-newblock', method: 'subscribe', params: { query: "tm.event='NewBlock'" } }]);
    ws.reply({ jsonrpc: '2.0', id: 'tb-newblock', result: {} });
    expect(feed.mode).toBe('socket');
    const before = t.reads.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.reads.length).toBe(before); // no polling while blocks arrive by socket
    t.add(1);
    ws.reply({ jsonrpc: '2.0', id: 'tb-newblock#event', result: { data: { type: 'tendermint/event/NewBlock' } } });
    ws.reply({ jsonrpc: '2.0', id: 'tb-newblock#event', result: { data: { type: 'tendermint/event/NewBlock' } } });
    await vi.advanceTimersByTimeAsync(500);
    expect(t.reads.length).toBe(before + 1); // two blocks close together: one read
    expect(feed.since).toBe(1);
    feed.stop();
  });

  it('keeps polling while the socket is open but has not confirmed the subscription', async () => {
    const t = new FakeTavern();
    const { feed } = feedOf(t, { WebSocket: FakeSocket as never, socketUrl: 'ws://node/websocket' });
    feed.start();
    await flush();
    FakeSocket.all[0]!.open(); // and never answers
    const before = t.reads.length;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(t.reads.length).toBe(before + 3);
    expect(feed.mode).toBe('poll');
    feed.stop();
  });

  it('stops trying the socket after three that never subscribed: the node has none', async () => {
    const t = new FakeTavern();
    const { feed } = feedOf(t, { WebSocket: FakeSocket as never, socketUrl: 'ws://node/websocket' });
    feed.start();
    await flush();
    for (let i = 0; i < 3; i++) {
      FakeSocket.all[i]!.close(); // refused before it opened
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(FakeSocket.all).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(FakeSocket.all).toHaveLength(3);
    expect(feed.mode).toBe('poll');
    feed.stop();
  });

  it('polls every 4 s on a node without subscribe, and does not keep asking it', async () => {
    const t = new FakeTavern();
    const { feed } = feedOf(t, { WebSocket: FakeSocket as never, socketUrl: 'ws://node/websocket' });
    feed.start();
    await flush();
    FakeSocket.all[0]!.open();
    FakeSocket.all[0]!.reply({ jsonrpc: '2.0', id: 'tb-newblock', error: { code: -32601, message: 'Method not found' } });
    expect(feed.mode).toBe('poll');
    const before = t.reads.length;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(t.reads.length).toBe(before + 3);
    expect(FakeSocket.all).toHaveLength(1);
    feed.stop();
  });

  it('falls back to polling when the socket drops, and tries the socket again later', async () => {
    const t = new FakeTavern();
    const { feed } = feedOf(t, { WebSocket: FakeSocket as never, socketUrl: 'ws://node/websocket' });
    feed.start();
    await flush();
    FakeSocket.all[0]!.open();
    FakeSocket.all[0]!.reply({ jsonrpc: '2.0', id: 'tb-newblock', result: {} });
    FakeSocket.all[0]!.close();
    expect(feed.mode).toBe('poll');
    const before = t.reads.length;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(t.reads.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(FakeSocket.all).toHaveLength(2);
    feed.stop();
  });

  it('polls when the browser has no WebSocket, slowing down while the node is unreachable', async () => {
    const t = new FakeTavern();
    const { feed } = feedOf(t);
    feed.start();
    await flush();
    expect(feed.mode).toBe('poll');
    t.down = true;
    const before = t.reads.length;
    await vi.advanceTimersByTimeAsync(4_000 + 8_000 + 16_000);
    expect(t.reads.length).toBe(before + 3);
    t.down = false;
    t.add(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(feed.since).toBe(1);
    feed.stop();
    const after = t.reads.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.reads.length).toBe(after);
  });
});

describe('socketUrl', () => {
  it('is the RPC URL with ws(s) and /websocket', () => {
    expect(socketUrl('http://127.0.0.1:26657')).toBe('ws://127.0.0.1:26657/websocket');
    expect(socketUrl('https://rpc.onyx.testnets.gno.land:443')).toBe('wss://rpc.onyx.testnets.gno.land/websocket');
    expect(socketUrl('https://rpc.example/sub/')).toBe('wss://rpc.example/sub/websocket');
  });
});
