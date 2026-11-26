// The Tavern as the game's chat: a feed of its posts and posting to it. Data
// only (the panel draws it, with textContent). Free to load: no signing code
// here, the signer is handed in.
//
// Reading: Since(seq) returns the posts after seq (the newest 50 at most),
// oldest first, and the newest seq. The feed keeps `since`, the highest seq it
// has handed out: a post at or below it is never handed out again, and a
// failed read changes nothing, so a read after an outage resumes exactly where
// the last good one stopped. A first returned seq above since+1 means posts
// fell out of the ring unseen: the batch says so (gap). A newest seq below
// `since` is a reset (a fresh chain) only when the chain says the board is
// empty (seq 0) or two reads in a row see it below `since`: one such read may
// come from a node that lags behind the last (a load-balanced RPC) and is
// ignored. On a reset the feed starts over from 0 and says so (gap).
//
// Following: the RPC websocket's `subscribe` to NewBlock, with a read on each
// block (debounced). It polls every 4 s (slower while the node is
// unreachable) until a subscription is confirmed. tm2 nodes answer subscribe
// with "method not found": the feed then polls and does not ask again; after
// three sockets that never subscribed it stops trying too. A socket that
// drops after it worked falls back to polling and is tried again with backoff.

import type { ChainConfig } from './config';
import type { HubSigner } from './queue';
import { NetError, SessionError, TxError, type Rpc, type TxOutcome } from './rpc';

export interface TavernPost {
  seq: number;
  author: string;
  /** r/sys/users name without "@", or "". */
  name: string;
  msg: string;
  height: number;
}

export interface TavernBatch {
  /** New posts, oldest first. */
  posts: TavernPost[];
  /** Some posts between the last batch and this one fell out of the board unseen. */
  gap: boolean;
  /** The board was reset (a fresh chain): posts handed out before are gone. */
  reset?: true;
}

export type PostReason = 'message' | 'slow-down' | 'explore-first' | 'session' | 'network' | 'no-signer' | 'refused' | 'unknown';
export type PostResult = { ok: true } | { ok: false; reason: PostReason; text: string };

/** What the chat says when a post does not go through. */
export const TAVERN_TEXT: Record<PostReason, string> = {
  message: "Messages are 1 to 140 characters: letters, digits, spaces and . , ! ? ' -",
  'slow-down': 'One message every 5 blocks. Try again in a few seconds.',
  'explore-first': 'Clear a room on the world map to join the conversation. Descent floors do not count.',
  session: 'Sign once more to enable the descent and chat.',
  network: 'Could not reach gno.land. Try again in a moment.',
  'no-signer': 'Sign in to post.',
  refused: 'The Tavern did not take that message.',
  unknown: 'Sent, but not confirmed yet. Check the feed before posting again.',
};

export const TAVERN_MAX_LEN = 140;
/** The realm's charset (tavern.gno validMessage). */
const MESSAGE_RE = /^[A-Za-z0-9 .,!?'-]{1,140}$/;

/** Whether the Tavern accepts msg as it is: 1 to 140 of letters, digits, spaces and . , ! ? ' - */
export function validPost(msg: string): boolean {
  return MESSAGE_RE.test(msg);
}

export const POLL_MS = 4000;
const POLL_MAX_MS = 30_000;
/** A read this long after a block event, so blocks close together cost one read. */
const DEBOUNCE_MS = 300;
/** While following by socket, a read anyway this often, in case an event was missed. */
const SAFETY_MS = 30_000;
const SOCKET_RETRY_MS = [5000, 10_000, 20_000, 40_000, 60_000];
const SUB_ID = 'tb-newblock';
/** Sockets in a row that never confirmed a subscription before the feed stops trying. */
const MAX_DEAD_SOCKETS = 3;

/** The part of the WebSocket API the feed uses. */
interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}
type SocketCtor = new (url: string) => SocketLike;

export interface TavernFeedDeps {
  /** Since(seq) on the Tavern: its JSON. */
  read(seq: number): Promise<string>;
  /** The Tavern realm. */
  pkg: string;
  /** The signer to post with, when there is one. */
  signer(): HubSigner | null;
  /** Waits for a post's tx; without it, a post counts once the node takes it. */
  waitTx?(hash: string): Promise<TxOutcome>;
  onPosts?(batch: TavernBatch): void;
  /** The feed went on or offline, landed its first read, or changed how it follows. */
  onChange?(): void;
  /** Defaults to globalThis.WebSocket; null polls only. */
  WebSocket?: SocketCtor | null;
  socketUrl?: string | null;
}

const isNat = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function readPost(v: unknown): TavernPost | null {
  const p = v as Record<string, unknown> | null;
  if (!p || typeof p !== 'object') return null;
  if (!isNat(p.seq) || p.seq < 1 || !isNat(p.height)) return null;
  if (typeof p.author !== 'string' || typeof p.name !== 'string' || typeof p.msg !== 'string') return null;
  return { seq: p.seq, author: p.author, name: p.name, msg: p.msg, height: p.height };
}

export class TavernFeed {
  /** The highest seq handed out (0: none yet). Only grows. */
  since = 0;
  /** The last read reached the node. */
  online = true;
  /** A read has landed (until then, no posts does not mean an empty Tavern). */
  loaded = false;
  /** How new blocks are noticed. */
  mode: 'stopped' | 'poll' | 'socket' = 'stopped';

  private queue: Promise<unknown> = Promise.resolve();
  private readonly Socket: SocketCtor | null;
  private socket: SocketLike | null = null;
  /** The node does not do subscribe: never ask it again. */
  private noSubscribe = false;
  private socketTries = 0;
  /** Sockets in a row that closed without confirming a subscription. */
  private deadSockets = 0;
  private failures = 0;
  /** The last read saw the newest seq below `since`: one more such read in a row is a reset. */
  private lowRead = false;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private socketTimer: ReturnType<typeof setTimeout> | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly d: TavernFeedDeps) {
    const ws = d.WebSocket !== undefined ? d.WebSocket : ((globalThis as { WebSocket?: SocketCtor }).WebSocket ?? null);
    this.Socket = ws && d.socketUrl ? ws : null;
  }

  /**
   * Reads what is new, hands it to onPosts, and returns it. Reads run one
   * after another, so two never hand out the same post. A failed read
   * rejects and leaves `since` as it was.
   */
  poll(): Promise<TavernPost[]> {
    const p = this.queue.then(() => this.pollNow());
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async pollNow(reset = false): Promise<TavernPost[]> {
    let raw: string;
    try {
      raw = await this.d.read(this.since);
    } catch (e) {
      this.setOnline(false);
      throw e;
    }
    const j = JSON.parse(raw) as { seq?: unknown; posts?: unknown };
    if (!isNat(j.seq) || !Array.isArray(j.posts)) throw new Error('tavern: unexpected Since() answer');
    if (j.seq < this.since && !reset) {
      if (j.seq > 0 && !this.lowRead) {
        // Maybe a node behind the last one read: nothing new, and no reset until a second read agrees.
        this.lowRead = true;
        this.setOnline(true);
        return [];
      }
      // The board was reset under us (a fresh chain): start over, flagged as a gap.
      this.lowRead = false;
      this.since = 0;
      return this.pollNow(true);
    }
    this.lowRead = false;
    const from = this.since;
    const posts = j.posts
      .map(readPost)
      .filter((p): p is TavernPost => !!p && p.seq > from)
      .sort((a, b) => a.seq - b.seq)
      .filter((p, i, all) => i === 0 || p.seq !== all[i - 1]!.seq);
    const gap = reset || (from > 0 && posts.length > 0 && posts[0]!.seq > from + 1);
    if (posts.length) this.since = posts.at(-1)!.seq;
    this.setOnline(true);
    if (posts.length || reset) this.d.onPosts?.(reset ? { posts, gap, reset } : { posts, gap });
    if (!this.loaded) {
      this.loaded = true;
      this.d.onChange?.();
    }
    return posts;
  }

  /** Posts msg as the signer's player, then reads the board again. Never throws. */
  async post(msg: string): Promise<PostResult> {
    if (!validPost(msg)) return this.refused('message');
    const signer = this.d.signer();
    if (!signer) return this.refused('no-signer');
    let hash: string;
    try {
      ({ hash } = await signer.send({ pkg: this.d.pkg, func: 'Post', args: [msg] }));
    } catch (e) {
      return this.refused(postReason(e));
    }
    try {
      const out = await this.d.waitTx?.(hash);
      if (out?.error) return this.refused(postReason(out.error));
    } catch {
      // Sent, but its block was not seen: it may well have landed. The next read shows it either way.
      await this.poll().catch(() => undefined);
      return this.refused('unknown');
    }
    await this.poll().catch(() => undefined);
    return { ok: true };
  }

  private refused(reason: PostReason): PostResult {
    return { ok: false, reason, text: TAVERN_TEXT[reason] };
  }

  /** Follows new blocks: a read now, then by socket when the node allows it, else by polling. */
  start(): void {
    if (this.mode !== 'stopped') return;
    this.mode = 'poll';
    void this.poll().catch(() => undefined);
    // Poll until a socket confirms its subscription.
    this.schedulePoll();
    if (this.Socket) this.openSocket();
  }

  stop(): void {
    this.mode = 'stopped';
    clearTimeout(this.pollTimer);
    clearTimeout(this.socketTimer);
    clearTimeout(this.debounce);
    const s = this.socket;
    this.socket = null;
    s?.close();
  }

  private setOnline(on: boolean): void {
    this.failures = on ? 0 : this.failures + 1;
    if (this.online === on) return;
    this.online = on;
    this.d.onChange?.();
  }

  private setMode(m: 'poll' | 'socket'): void {
    if (this.mode === 'stopped' || this.mode === m) return;
    this.mode = m;
    this.d.onChange?.();
  }

  /** The next read in poll mode: every 4 s, doubling up to 30 s while reads fail. */
  private schedulePoll(): void {
    clearTimeout(this.pollTimer);
    if (this.mode === 'stopped') return;
    const delay = this.mode === 'socket' ? SAFETY_MS : Math.min(POLL_MS * 2 ** this.failures, POLL_MAX_MS);
    this.pollTimer = setTimeout(() => {
      void this.poll()
        .catch(() => undefined)
        .finally(() => this.schedulePoll());
    }, delay);
  }

  private openSocket(): void {
    let s: SocketLike;
    try {
      s = new this.Socket!(this.d.socketUrl!);
    } catch {
      if (++this.deadSockets >= MAX_DEAD_SOCKETS) this.noSubscribe = true;
      return this.socketLost();
    }
    this.socket = s;
    let subscribed = false;
    s.onopen = () => s.send(JSON.stringify({ jsonrpc: '2.0', id: SUB_ID, method: 'subscribe', params: { query: "tm.event='NewBlock'" } }));
    s.onmessage = (e) => {
      let m: { id?: unknown; error?: unknown; result?: unknown };
      try {
        m = JSON.parse(String(e.data)) as typeof m;
      } catch {
        return;
      }
      if (m.id === SUB_ID) {
        if (m.error) {
          // Not a node that does subscribe (tm2): poll, and do not ask again.
          this.noSubscribe = true;
          this.socket = null;
          s.close();
          this.setMode('poll');
          this.schedulePoll();
          return;
        }
        subscribed = true;
        this.socketTries = 0;
        this.deadSockets = 0;
        this.setMode('socket');
        this.schedulePoll(); // now only the safety read
        return;
      }
      if (!subscribed) return;
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => void this.poll().catch(() => undefined), DEBOUNCE_MS);
    };
    s.onerror = () => undefined; // onclose follows
    s.onclose = () => {
      if (this.socket !== s) return; // closed on purpose
      this.socket = null;
      if (!subscribed && ++this.deadSockets >= MAX_DEAD_SOCKETS) this.noSubscribe = true; // no usable /websocket here
      this.socketLost();
    };
  }

  /** The socket could not open or dropped: poll, and try it again with backoff. */
  private socketLost(): void {
    if (this.mode === 'stopped') return;
    this.setMode('poll');
    this.schedulePoll();
    if (this.noSubscribe) return;
    const delay = SOCKET_RETRY_MS[Math.min(this.socketTries++, SOCKET_RETRY_MS.length - 1)]!;
    clearTimeout(this.socketTimer);
    this.socketTimer = setTimeout(() => {
      if (this.mode !== 'stopped') this.openSocket();
    }, delay);
  }
}

function postReason(e: unknown): PostReason {
  if (e instanceof SessionError) return 'session';
  if (e instanceof NetError) return 'network';
  if (e instanceof TxError && e.vm) {
    if (e.code === 'slow down') return 'slow-down';
    if (e.code === 'explore first') return 'explore-first';
    if (e.code === 'message') return 'message';
  }
  return 'refused';
}

/** The node's websocket for an RPC URL: same host, ws(s), path /websocket. */
export function socketUrl(rpcUrl: string): string {
  const u = new URL(rpcUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = `${u.pathname.replace(/\/?$/, '/')}websocket`;
  return u.toString();
}

/** The chat feed for this build's Tavern, or null when it has none. */
export function tavernFeed(
  rpc: Rpc,
  cfg: ChainConfig,
  o: { signer: () => HubSigner | null; onPosts?: (b: TavernBatch) => void; onChange?: () => void },
): TavernFeed | null {
  const pkg = cfg.tavernPath;
  if (!pkg) return null;
  return new TavernFeed({
    read: (seq) => rpc.qevalString(pkg, `Since(${seq})`),
    pkg,
    signer: o.signer,
    waitTx: (hash) => rpc.waitTx(hash, { timeoutMs: 30_000, pollMs: 1000 }),
    onPosts: o.onPosts,
    onChange: o.onChange,
    socketUrl: socketUrl(cfg.rpcUrl),
  });
}
