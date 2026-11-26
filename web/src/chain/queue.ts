// SubmitQueue: takes cleared runs to the chain and keeps going across reloads.
//
// Per clear: Verify (free, through qeval; a run that fails it is never sent)
// -> Commit -> wait until the chain is past the commit's block -> Reveal ->
// verified, with the reveal's height and tx hash. Every step is persisted in
// localStorage before the next one starts.
//
// Failure handling:
// - "expired" or "none" on reveal: commit again once with a fresh salt.
// - network trouble: retry after 1, 2, 4, 8 s; the fifth failure parks the
//   item (failed, retryable; retry(id) resumes it).
// - session errors (expired, unknown, out of spend): switch to the wallet
//   fallback and announce it; with no fallback, ask the UI for sign-in.
// - one reveal per commit: a reveal is recorded (with its signed bytes when we
//   signed locally) before it is broadcast. After a reload an unresolved reveal
//   is looked up by hash, rebroadcast byte-for-byte, or, for a wallet reveal
//   whose hash never came back, settled by a dry run. A second reveal for the
//   same commit is sent only once the chain shows the first did not land.
//
// UI events (DOM CustomEvents on `events`): see QUEUE_EVENTS.

import { WalletError } from './adena';
import { commitHash, randomSalt } from './commit';
import type { ChainConfig } from './config';
import { NetError, SessionError, TxError, type Rpc, type TxOutcome } from './rpc';
import { dryRunCall } from './session';

export type { TxOutcome };

export const QUEUE_EVENTS = {
  queued: 'torchbeat:queued',
  committed: 'torchbeat:committed',
  verified: 'torchbeat:verified',
  failed: 'torchbeat:failed',
  needsSignin: 'torchbeat:needs-signin',
  modeChanged: 'torchbeat:mode-changed',
} as const;

/** session: the scoped session key; wallet: an Adena popup per call; direct: a raw key (tests, tools). */
export type SignMode = 'session' | 'wallet' | 'direct';

export interface HubCall {
  func: 'Commit' | 'Reveal';
  args: string[];
}

export interface Signed {
  hash: string;
  /** The signed tx (base64), for an exact rebroadcast. */
  raw: string;
}

export interface HubSigner {
  readonly mode: SignMode;
  /**
   * Signs and broadcasts a hub call, resolving with the tx hash once the node
   * accepts it. A signer that holds the key calls onSigned before broadcasting.
   * Throws TxError, SessionError, NetError or WalletError.
   */
  send(call: HubCall, onSigned?: (s: Signed) => void): Promise<{ hash: string }>;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export interface Clear {
  roomID: string;
  log: string;
  relic: number;
  owner: string;
}

/** What the queue needs from the chain. hubChain() is the real one. */
export interface QueueChain {
  verify(c: Clear): Promise<VerifyResult>;
  height(): Promise<number>;
  /** One lookup: the tx's outcome, or null if it is not in a block. */
  findTx(hash: string): Promise<TxOutcome | null>;
  /** Polls until the tx is in a block; NetError past the deadline. */
  waitTx(hash: string): Promise<TxOutcome>;
  /** Sends signed bytes again; true if the node took them (or already holds them). */
  rebroadcast(raw: string): Promise<boolean>;
  /** Simulates the item's Reveal: '' if it would succeed, else the panic code. */
  dryRunReveal(item: QueueItem): Promise<string>;
}

export type ItemState = 'queued' | 'committing' | 'committed' | 'revealing' | 'verified' | 'failed' | 'parked';

export interface QueueItem extends Clear {
  id: string;
  salt: string;
  state: ItemState;
  createdAt: number;
  /** The committed hash: the commit's identity. Changes on a re-commit. */
  commitHash?: string;
  commit?: { txHash: string; height: number };
  /** The reveal sent for commitHash, until the chain settles it. */
  reveal?: { commitHash: string; via: SignMode; sentAt: number; txHash?: string; raw?: string };
  verified?: { txHash?: string; height?: number };
  recommitted: boolean;
  /** Consecutive failed attempts at the current step. */
  attempts: number;
  reason?: string;
  retryable?: boolean;
  /** The state a parked item resumes from. */
  parkedFrom?: ItemState;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export interface QueueDeps {
  chain: QueueChain;
  /** The primary signer (session, or wallet when there is no session); null until sign-in. */
  signer: HubSigner | null;
  /** Supplies the per-call wallet signer when the session can no longer sign. */
  fallback?: () => HubSigner | null | Promise<HubSigner | null>;
  storage: Store;
  storageKey: string;
  events: EventTarget;
  sleep?: (ms: number) => Promise<void>;
  newSalt?: () => string;
  /** Block poll interval while waiting for a later block. */
  pollMs?: number;
  /** Runs the drain exclusively across tabs; defaults to the Web Locks API when present. */
  lock?: (fn: () => Promise<void>) => Promise<void>;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000];
const MAX_ATTEMPTS = 5;
const ACTIVE: ItemState[] = ['queued', 'committing', 'committed', 'revealing'];
const OWNER_RE = /^g1[02-9ac-hj-np-z]{38}$/;
const ROOM_RE = /^[a-z0-9.]+(\/[a-z0-9_.-]+)+$/;
const LOG_RE = /^[0-8]{1,1024}$/;

class NoSigner extends Error {}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function webLock(name: string) {
  return (fn: () => Promise<void>): Promise<void> => {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    return locks ? locks.request(name, () => fn()).then(() => undefined) : fn();
  };
}

export class SubmitQueue {
  private signer: HubSigner | null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly newSalt: () => string;
  private readonly pollMs: number;
  private readonly lock: (fn: () => Promise<void>) => Promise<void>;
  private running: Promise<void> | null = null;
  /** Items kept here too, in case storage is unavailable (private mode, quota). */
  private mem: QueueItem[] = [];
  /** Height of our last included tx: the next one is signed only after it, so account reads are fresh. */
  private lastIncluded = 0;

  constructor(private readonly deps: QueueDeps) {
    this.signer = deps.signer;
    this.sleep = deps.sleep ?? sleepMs;
    this.newSalt = deps.newSalt ?? randomSalt;
    this.pollMs = deps.pollMs ?? 1000;
    this.lock = deps.lock ?? webLock(`torchbeat-queue:${deps.storageKey}`);
    this.mem = this.load();
  }

  get mode(): SignMode | null {
    return this.signer?.mode ?? null;
  }

  setSigner(signer: HubSigner | null): void {
    this.signer = signer;
  }

  /** A snapshot of every item, oldest first. */
  items(): QueueItem[] {
    return this.load().map((i) => structuredClone(i));
  }

  /** Queues a clear (a duplicate of a queued or done run returns the existing item). */
  add(c: Clear): QueueItem {
    if (!OWNER_RE.test(c.owner)) throw new Error(`bad owner ${c.owner}`);
    if (!ROOM_RE.test(c.roomID)) throw new Error(`bad room ${c.roomID}`);
    if (!LOG_RE.test(c.log)) throw new Error('bad log');
    if (!Number.isInteger(c.relic) || c.relic < 0 || c.relic > 2) throw new Error(`bad relic ${c.relic}`);
    const dup = this.load().find(
      (i) => i.owner === c.owner && i.roomID === c.roomID && i.log === c.log && i.relic === c.relic && i.state !== 'failed',
    );
    if (dup) return structuredClone(dup);
    const item: QueueItem = {
      roomID: c.roomID,
      log: c.log,
      relic: c.relic,
      owner: c.owner,
      id: `${Date.now().toString(36)}-${randomSalt().slice(0, 8)}`,
      salt: this.newSalt(),
      state: 'queued',
      createdAt: Date.now(),
      recommitted: false,
      attempts: 0,
    };
    this.save(item);
    this.emit(QUEUE_EVENTS.queued, { id: item.id, roomID: item.roomID });
    return structuredClone(item);
  }

  /** Puts a parked item back in line. */
  retry(id: string): void {
    const item = this.load().find((i) => i.id === id);
    if (!item || item.state !== 'parked') return;
    item.state = item.parkedFrom ?? 'queued';
    item.attempts = 0;
    delete item.parkedFrom;
    delete item.reason;
    delete item.retryable;
    this.save(item);
  }

  /** Works through the queue, oldest first, until it is empty or blocked. Concurrent calls share one run. */
  run(): Promise<void> {
    this.running ??= this.lock(() => this.drain()).finally(() => (this.running = null));
    return this.running;
  }

  // ----- the state machine -----

  private async drain(): Promise<void> {
    for (;;) {
      const item = this.load().find((i) => ACTIVE.includes(i.state));
      if (!item) return;
      if ((await this.advance(item)) === 'stop') return;
    }
  }

  private async advance(item: QueueItem): Promise<'next' | 'stop'> {
    try {
      switch (item.state) {
        case 'queued':
          await this.verify(item);
          break;
        case 'committing':
          await this.commit(item);
          break;
        case 'committed':
          await this.afterCommitBlock(item);
          break;
        case 'revealing':
          await this.reveal(item);
          break;
      }
      if (item.attempts) {
        item.attempts = 0;
        this.save(item);
      }
      return 'next';
    } catch (e) {
      return this.onError(item, e);
    }
  }

  private async verify(item: QueueItem): Promise<void> {
    const r = await this.deps.chain.verify(item);
    if (!r.ok) return this.fail(item, r.reason, false);
    item.state = 'committing';
    this.save(item);
  }

  private async commit(item: QueueItem): Promise<void> {
    const signer = this.needSigner();
    if (!item.commitHash) {
      item.commitHash = await commitHash(item.owner, item.roomID, item.relic, item.log, item.salt);
      this.save(item);
    }
    await this.settle();
    // Re-sending after a reload is harmless: the same hash just restarts the window.
    const { hash } = await signer.send({ func: 'Commit', args: [item.roomID, item.commitHash] });
    const out = await this.deps.chain.waitTx(hash);
    this.lastIncluded = Math.max(this.lastIncluded, out.height);
    if (out.error) throw out.error;
    item.commit = { txHash: hash, height: out.height };
    item.state = 'committed';
    delete item.reveal;
    this.save(item);
    this.emit(QUEUE_EVENTS.committed, { id: item.id, roomID: item.roomID, height: out.height, txHash: hash });
  }

  /** Reveal must land in a strictly later block than the commit. */
  private async afterCommitBlock(item: QueueItem): Promise<void> {
    if ((await this.deps.chain.height()) <= item.commit!.height) return this.sleep(this.pollMs);
    item.state = 'revealing';
    this.save(item);
  }

  private async reveal(item: QueueItem): Promise<void> {
    let out: TxOutcome | null = null;
    const rec = item.reveal;
    if (rec && rec.commitHash === item.commitHash) out = await this.settleReveal(item, rec);
    if (!out) {
      const signer = this.needSigner();
      await this.settle();
      const r: NonNullable<QueueItem['reveal']> = { commitHash: item.commitHash!, via: signer.mode, sentAt: await this.deps.chain.height() };
      item.reveal = r;
      this.save(item);
      const args = [item.roomID, item.log, String(item.relic), item.salt];
      try {
        const { hash } = await signer.send({ func: 'Reveal', args }, (s) => {
          r.txHash = s.hash;
          r.raw = s.raw;
          this.save(item);
        });
        r.txHash = hash;
        this.save(item);
        out = await this.deps.chain.waitTx(hash);
      } catch (e) {
        // Refused before it reached a block (a simulation or CheckTx panic): settle it like an included failure.
        if (!(e instanceof TxError && e.vm)) throw e;
        out = { height: 0, error: e };
      }
    }
    this.lastIncluded = Math.max(this.lastIncluded, out.height || 0);
    if (!out.error) {
      item.state = 'verified';
      item.verified = { txHash: item.reveal?.txHash, height: out.height || undefined };
      this.save(item);
      this.emit(QUEUE_EVENTS.verified, { id: item.id, roomID: item.roomID, owner: item.owner, ...item.verified });
      return;
    }
    // The reveal failed on chain, so the commit is still unspent (only a clear consumes it).
    delete item.reveal;
    const err = out.error;
    if (err instanceof TxError && err.vm && (err.code === 'expired' || err.code === 'none') && !item.recommitted) {
      item.recommitted = true;
      item.salt = this.newSalt();
      delete item.commitHash;
      delete item.commit;
      item.state = 'committing';
      this.save(item);
      return;
    }
    if (err instanceof TxError && err.vm && err.code === 'early') {
      item.commit!.height = Math.max(item.commit!.height, out.height);
      item.state = 'committed';
      this.save(item);
      throw new NetError('reveal landed too early'); // counts as an attempt
    }
    throw err;
  }

  /**
   * Settles a reveal sent before (this session or before a reload). Returns its
   * outcome, or null when the chain shows it did not land and cannot land.
   */
  private async settleReveal(item: QueueItem, rec: NonNullable<QueueItem['reveal']>): Promise<TxOutcome | null> {
    const chain = this.deps.chain;
    if (rec.txHash) {
      const found = await chain.findTx(rec.txHash);
      if (found) return found;
      if (rec.raw) {
        if (await chain.rebroadcast(rec.raw)) return chain.waitTx(rec.txHash);
        // Refused: its sequence is used. Look once more after a block, in case it just landed.
        await this.blockAfter(await chain.height());
        return chain.findTx(rec.txHash);
      }
      // A wallet tx we hold only the hash of: give it the full wait (it may sit in the mempool).
      try {
        return await chain.waitTx(rec.txHash);
      } catch (e) {
        if (!(e instanceof NetError)) throw e; // timed out: dropped, so ask the chain below
      }
    }
    if (rec.via !== 'wallet') return null; // never signed, so never sent
    // A wallet reveal whose hash never came back: let the chain say whether the commit is spent.
    await this.blockAfter(rec.sentAt + 1);
    const code = await chain.dryRunReveal(item);
    if (code === '') return null;
    if (code === 'none') return { height: 0 }; // only a clear removes a commit: it landed
    return { height: 0, error: new TxError(code, true) };
  }

  private async onError(item: QueueItem, e: unknown): Promise<'next' | 'stop'> {
    if (e instanceof NoSigner) {
      this.emit(QUEUE_EVENTS.needsSignin, { reason: 'no signer' });
      return 'stop';
    }
    if (e instanceof SessionError) {
      delete item.reveal; // refused or failed on chain: nothing was spent
      this.save(item);
      const fb = this.signer?.mode === 'wallet' ? null : await this.deps.fallback?.();
      this.signer = fb ?? null;
      if (!fb) {
        this.emit(QUEUE_EVENTS.needsSignin, { reason: e.message });
        return 'stop';
      }
      this.emit(QUEUE_EVENTS.modeChanged, { mode: fb.mode, reason: e.message });
      return 'next';
    }
    if (e instanceof WalletError && e.kind !== 'busy') {
      if (item.reveal?.via === 'wallet' && !item.reveal.txHash) delete item.reveal; // refused before broadcast
      if (e.kind === 'cancelled' || e.kind === 'failed') {
        this.park(item, e.kind === 'cancelled' ? 'cancelled' : e.message);
        return e.kind === 'cancelled' ? 'stop' : 'next';
      }
      this.save(item);
      this.emit(QUEUE_EVENTS.needsSignin, { reason: e.kind });
      return 'stop';
    }
    if (e instanceof NetError || e instanceof WalletError) {
      item.attempts++;
      if (item.attempts >= MAX_ATTEMPTS) {
        this.park(item, `network: ${e.message}`);
        return 'next';
      }
      this.save(item);
      await this.sleep(BACKOFF_MS[item.attempts - 1]!);
      return 'next';
    }
    if (e instanceof TxError) {
      if (e.vm) {
        this.fail(item, e.code, false);
        return 'next';
      }
      // Fees, funds, gas: the next item would hit the same wall.
      this.park(item, e.code);
      return 'stop';
    }
    this.park(item, e instanceof Error ? e.message : String(e));
    return 'next';
  }

  // ----- helpers -----

  private needSigner(): HubSigner {
    if (!this.signer) throw new NoSigner();
    return this.signer;
  }

  /** Waits until the chain is past our last included tx. */
  private async settle(): Promise<void> {
    if (this.lastIncluded) await this.blockAfter(this.lastIncluded);
  }

  private async blockAfter(height: number): Promise<void> {
    while ((await this.deps.chain.height()) <= height) await this.sleep(this.pollMs);
  }

  private fail(item: QueueItem, reason: string, retryable: boolean): void {
    item.state = 'failed';
    item.reason = reason;
    item.retryable = retryable;
    this.save(item);
    this.emit(QUEUE_EVENTS.failed, { id: item.id, roomID: item.roomID, reason, retryable });
  }

  private park(item: QueueItem, reason: string): void {
    item.parkedFrom = item.state;
    item.state = 'parked';
    item.reason = reason;
    item.retryable = true;
    this.save(item);
    this.emit(QUEUE_EVENTS.failed, { id: item.id, roomID: item.roomID, reason, retryable: true });
  }

  private emit(type: string, detail: Record<string, unknown>): void {
    this.deps.events.dispatchEvent(new CustomEvent(type, { detail }));
  }

  private load(): QueueItem[] {
    try {
      const raw = this.deps.storage.getItem(this.deps.storageKey);
      if (raw) return JSON.parse(raw) as QueueItem[];
    } catch {
      // unreadable storage: fall back to memory
    }
    return this.mem.map((i) => structuredClone(i));
  }

  /** Read-modify-write of one item, so another tab's additions are kept. */
  private save(item: QueueItem): void {
    const all = this.load();
    const i = all.findIndex((x) => x.id === item.id);
    if (i >= 0) all[i] = structuredClone(item);
    else all.push(structuredClone(item));
    this.mem = all;
    try {
      this.deps.storage.setItem(this.deps.storageKey, JSON.stringify(all));
    } catch (e) {
      console.warn('torchbeat: queue not persisted', e);
    }
  }
}

// ----- the real chain -----

/** localStorage key for a network's queue. */
export function queueKey(cfg: ChainConfig): string {
  return `torchbeat/queue/v1/${cfg.chainId}`;
}

/** QueueChain over the node: Verify through qeval, tx lookups by hash, dry runs by simulation. */
export function hubChain(rpc: Rpc, cfg: ChainConfig, opts: { txTimeoutMs?: number; pollMs?: number } = {}): QueueChain {
  const q = (s: string) => JSON.stringify(s);
  return {
    async verify(c) {
      const out = await rpc.qevalString(cfg.hubPath, `Verify(${q(c.roomID)}, ${q(c.log)}, ${c.relic}, ${q(c.owner)})`);
      const r = JSON.parse(out) as { ok: boolean; reason?: string };
      return r.ok ? { ok: true } : { ok: false, reason: r.reason ?? 'unknown' };
    },
    height: () => rpc.height(),
    findTx: (hash) => rpc.getTx(hash),
    waitTx: (hash) => rpc.waitTx(hash, { timeoutMs: opts.txTimeoutMs ?? 60_000, pollMs: opts.pollMs ?? 1000 }),
    async rebroadcast(raw) {
      try {
        await rpc.broadcastSync(raw);
        return true;
      } catch (e) {
        if (e instanceof NetError && /already exists|in cache/i.test(e.message)) return true;
        if (e instanceof TxError || e instanceof SessionError) return false;
        throw e;
      }
    },
    dryRunReveal: (item) =>
      dryRunCall(rpc, cfg, item.owner, { func: 'Reveal', args: [item.roomID, item.log, String(item.relic), item.salt] }),
  };
}
