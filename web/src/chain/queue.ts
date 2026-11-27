// SubmitQueue: takes one player's cleared runs to the chain and keeps going
// across reloads.
//
// Per clear: Verify (free, through qeval; a run that fails it is never sent)
// -> Commit -> wait until the chain is past the commit's block -> Reveal ->
// verified, with the reveal's height and tx hash. Every step is persisted in
// localStorage before the next one starts.
//
// The hub keeps ONE pending commit per player, so the queue is per player
// (queueKey(cfg, owner)), only signs with a signer for that player, and never
// moves on while an item's commit may still be live (parked after committing).
//
// Failure handling:
// - "expired" or "none" on reveal: commit again once with a fresh salt, except
//   that a "none" after an earlier reveal of the same commit is checked against
//   the player's record first: if the run is there, it landed.
// - network trouble: retry after 1, 2, 4, 8 s; the fifth failure parks the
//   item (failed, retryable; retry(id) resumes it). Waits for a new block give
//   up after 5 minutes the same way.
// - session errors (expired, unknown, out of spend): switch to the wallet
//   fallback and announce it; with no fallback, ask the UI for sign-in.
// - one reveal per commit: a reveal is recorded (with its signed bytes when we
//   signed locally) before it is broadcast. After a reload an unresolved reveal
//   is looked up by hash, rebroadcast byte-for-byte, waited for, or, for a
//   wallet reveal whose hash never came back, settled by a dry run plus the
//   player's record. Commits are recorded the same way and adopted if found.
//
// UI events (DOM CustomEvents on `events`): see QUEUE_EVENTS.

import { WalletError } from './adena';
import { HOLDS_COMMIT, QUEUE_EVENTS, holdsCommit } from './hold';
import { commitHash, randomSalt } from './commit';
import { requireHub, type ChainConfig } from './config';
import { NetError, SessionError, TxError, type Rpc, type TxOutcome } from './rpc';
import { dryRunCall } from './session';

export type { TxOutcome };

export { QUEUE_EVENTS };

/** session: the scoped session key; wallet: an Adena popup per call; direct: a raw key (tests, tools). */
export type SignMode = 'session' | 'wallet' | 'direct';

/**
 * One realm call a signer makes for the player: the hub's Commit and Reveal,
 * or, with `pkg`, the descent's Start, Commit, Reveal and Cancel and the
 * Tavern's Post.
 */
export interface HubCall {
  /** The realm to call; the hub when absent. */
  pkg?: string;
  func: 'Commit' | 'Reveal' | 'Start' | 'Cancel' | 'Post';
  args: string[];
}

export interface Signed {
  hash: string;
  /** The signed tx (base64), for an exact rebroadcast. */
  raw: string;
}

export interface HubSigner {
  readonly mode: SignMode;
  /** The player whose calls this signer makes (the caller the realm sees). */
  readonly master: string;
  /** A play key's allowed paths (vm/exec:<realm>); absent for the wallet and the dev key. */
  readonly allowPaths?: readonly string[];
  /**
   * Signs and broadcasts a realm call, resolving with the tx hash once the node
   * accepts it. A signer that holds the key calls onSigned before broadcasting.
   * Throws TxError, SessionError, NetError or WalletError.
   */
  send(call: HubCall, onSigned?: (s: Signed) => void): Promise<{ hash: string }>;
}

export type VerifyResult = { ok: true; beats?: number; damage?: number } | { ok: false; reason: string };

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
  /** The player's record on a room (PlayerData), or null if never cleared. */
  progress(owner: string, roomID: string): Promise<{ best: number; damage: number } | null>;
}

export type ItemState = 'queued' | 'committing' | 'committed' | 'revealing' | 'verified' | 'failed' | 'parked';

interface SentTx {
  /** Chain height when it was handed to the signer. */
  sentAt: number;
  txHash?: string;
  /** The signed tx (base64) when we signed it ourselves. */
  raw?: string;
}

export interface QueueItem extends Clear {
  id: string;
  salt: string;
  state: ItemState;
  createdAt: number;
  /** From Verify: what this run scores, to recognise it in the player's record. */
  beats?: number;
  damage?: number;
  /** The committed hash: the commit's identity. Changes on a re-commit. */
  commitHash?: string;
  /** The Commit tx in flight for commitHash, and who signed it. */
  commitSent?: SentTx & { commitHash: string; via?: SignMode };
  commit?: { txHash: string; height: number };
  /** When the wait for the block after the commit began (ms). */
  waitingSince?: number;
  /** The reveal sent for commitHash, until the chain settles it. */
  reveal?: SentTx & { commitHash: string; via: SignMode };
  /** Every commit hash a reveal was sent for, once per reveal. */
  revealed?: string[];
  verified?: { txHash?: string; height?: number };
  recommitted: boolean;
  /** Consecutive failed attempts at the current step. */
  attempts: number;
  reason?: string;
  retryable?: boolean;
  /** The state a parked item resumes from. */
  parkedFrom?: ItemState;
}

interface Meta {
  /** Highest height of a tx this queue saw included. */
  lastIncluded: number;
  /** Height at which this queue last handed a Commit to a signer. */
  lastCommitSentAt: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export interface QueueDeps {
  /** The player this queue submits for. */
  owner: string;
  chain: QueueChain;
  /** The primary signer (session, or wallet when there is no session); null until sign-in. */
  signer: HubSigner | null;
  /** Supplies the per-call wallet signer when the session can no longer sign. */
  fallback?: () => HubSigner | null | Promise<HubSigner | null>;
  storage: Store;
  /** queueKey(cfg, owner) in the app. */
  storageKey: string;
  events: EventTarget;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  newSalt?: () => string;
  /** Block poll interval while waiting for a later block. */
  pollMs?: number;
  /** How long to wait for a new block before parking (default 5 minutes). */
  maxWaitMs?: number;
  /** Runs the drain exclusively across tabs; defaults to the Web Locks API when present. */
  lock?: (fn: () => Promise<void>) => Promise<void>;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000];
const MAX_ATTEMPTS = 5;
const KEEP_VERIFIED = 50;
const ACTIVE: ItemState[] = ['queued', 'committing', 'committed', 'revealing'];
const OWNER_RE = /^g1[02-9ac-hj-np-z]{38}$/;
// Any realm on the chain's domain: community rooms live in their authors' namespaces.
const ROOM_RE = /^gno\.land\/r\/[a-z0-9_]+(\/[a-z0-9_]+)+$/;
const LOG_RE = /^[0-8]{1,1024}$/;

class NoSigner extends Error {}
class Stalled extends Error {}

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
  private readonly now: () => number;
  private readonly newSalt: () => string;
  private readonly pollMs: number;
  private readonly maxWaitMs: number;
  private readonly lock: (fn: () => Promise<void>) => Promise<void>;
  private running: Promise<void> | null = null;
  /** Items and meta kept here too, in case storage is unavailable (private mode, quota). */
  private mem: QueueItem[] = [];
  private memMeta: Meta = { lastIncluded: 0, lastCommitSentAt: 0 };
  /** Set once this page has waited out a block before its first tx. */
  private warmedUp = false;

  constructor(private readonly deps: QueueDeps) {
    if (!OWNER_RE.test(deps.owner)) throw new Error(`bad owner ${deps.owner}`);
    this.signer = deps.signer;
    this.sleep = deps.sleep ?? sleepMs;
    this.now = deps.now ?? Date.now;
    this.newSalt = deps.newSalt ?? randomSalt;
    this.pollMs = deps.pollMs ?? 1000;
    this.maxWaitMs = deps.maxWaitMs ?? 5 * 60_000;
    this.lock = deps.lock ?? webLock(`torchbeat-queue:${deps.storageKey}`);
    this.mem = this.load();
    this.memMeta = this.meta();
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
    if (c.owner !== this.deps.owner) throw new Error(`owner ${c.owner} is not this queue's player`);
    if (!ROOM_RE.test(c.roomID)) throw new Error(`bad room ${c.roomID}`);
    if (!LOG_RE.test(c.log)) throw new Error('bad log');
    if (!Number.isInteger(c.relic) || c.relic < 0 || c.relic > 2) throw new Error(`bad relic ${c.relic}`);
    const dup = this.load().find((i) => i.roomID === c.roomID && i.log === c.log && i.relic === c.relic && i.state !== 'failed');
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

  /**
   * Puts a parked item back in line, with its one re-commit available again.
   * One parked after committing starts over with a fresh commit (its old one
   * may have expired or been replaced), unless a reveal of it is still
   * unsettled: that is settled first. One parked while committing adopts its
   * sent Commit if found, unless this queue has sent a Commit since.
   */
  retry(id: string): void {
    const item = this.load().find((i) => i.id === id);
    if (!item || item.state !== 'parked') return;
    const from = item.parkedFrom ?? 'queued';
    const unsettledReveal = !!item.reveal && item.reveal.commitHash === item.commitHash;
    const replaced = !!item.commitSent && this.meta().lastCommitSentAt > item.commitSent.sentAt;
    if ((HOLDS_COMMIT.includes(from) && !unsettledReveal) || (from === 'committing' && replaced)) {
      this.freshCommit(item);
    } else {
      item.state = from;
    }
    item.recommitted = false;
    item.attempts = 0;
    delete item.parkedFrom;
    delete item.reason;
    delete item.retryable;
    delete item.waitingSince;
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
      const all = this.load();
      // A parked item may still own the player's single pending commit: committing anything else would replace it.
      if (all.some(holdsCommit)) return;
      const item = all.find((i) => ACTIVE.includes(i.state));
      if (!item) return;
      if (this.signer && this.signer.master !== this.deps.owner) {
        this.emit(QUEUE_EVENTS.needsSignin, { reason: 'account mismatch' });
        return;
      }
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
    item.beats = r.beats;
    item.damage = r.damage;
    item.state = 'committing';
    this.save(item);
  }

  private async commit(item: QueueItem): Promise<void> {
    const signer = this.needSigner();
    const chain = this.deps.chain;
    if (!item.commitHash) {
      item.commitHash = await commitHash(item.owner, item.roomID, item.relic, item.log, item.salt);
      this.save(item);
    }
    // A Commit sent before a timeout or reload: adopt it if it landed.
    const prev = item.commitSent;
    if (prev?.commitHash === item.commitHash && prev.txHash) {
      const found = await chain.findTx(prev.txHash);
      if (found) return this.committed(item, prev.txHash, found);
    }
    // A wallet Commit whose hash never came back (Adena reported a failure, or the page died during the popup): if a
    // reveal of this run would pass now, this commit is the pending one, so it is adopted rather than sent again.
    if (prev?.commitHash === item.commitHash && !prev.txHash && prev.via === 'wallet') {
      const dry = () =>
        chain.dryRunReveal(item).catch((e: unknown) => {
          // tm2 refused the simulation itself (a never-used account has no public key on chain): this Commit never landed.
          if (e instanceof TxError && !e.vm) return 'none';
          throw e;
        });
      let code = await dry();
      // The realm answers "early" before it compares hashes, so it proves nothing about this commit: ask after a block.
      if (code === 'early') {
        await this.blockAfter(await chain.height());
        code = await dry();
      }
      if (code === '') return this.committed(item, '', { height: await chain.height() });
    }
    // Otherwise send (again): the same hash only restarts the window.
    await this.settle();
    const sent: NonNullable<QueueItem['commitSent']> = { commitHash: item.commitHash, sentAt: await chain.height(), via: signer.mode };
    item.commitSent = sent;
    this.save(item);
    this.setMeta({ lastCommitSentAt: sent.sentAt });
    const { hash } = await signer.send({ func: 'Commit', args: [item.roomID, item.commitHash] }, (s) => {
      sent.txHash = s.hash;
      sent.raw = s.raw;
      this.save(item);
    });
    sent.txHash = hash;
    this.save(item);
    return this.committed(item, hash, await chain.waitTx(hash));
  }

  private committed(item: QueueItem, txHash: string, out: TxOutcome): void {
    this.included(out.height);
    delete item.commitSent;
    if (out.error) {
      this.save(item);
      throw out.error;
    }
    item.commit = { txHash, height: out.height };
    item.state = 'committed';
    item.waitingSince = this.now();
    delete item.reveal;
    this.save(item);
    this.emit(QUEUE_EVENTS.committed, { id: item.id, roomID: item.roomID, height: out.height, txHash });
  }

  /** Reveal must land in a strictly later block than the commit. */
  private async afterCommitBlock(item: QueueItem): Promise<void> {
    if ((await this.deps.chain.height()) <= item.commit!.height) {
      item.waitingSince ??= this.now();
      if (this.now() - item.waitingSince >= this.maxWaitMs) throw new Stalled('no new block for 5 minutes');
      return this.sleep(this.pollMs);
    }
    item.state = 'revealing';
    delete item.waitingSince;
    this.save(item);
  }

  private async reveal(item: QueueItem): Promise<void> {
    let out: (TxOutcome & { inferred?: boolean }) | null = null;
    const rec = item.reveal;
    if (rec && rec.commitHash === item.commitHash) out = await this.settleReveal(item, rec);
    if (!out) {
      const signer = this.needSigner();
      await this.settle();
      const r: NonNullable<QueueItem['reveal']> = { commitHash: item.commitHash!, via: signer.mode, sentAt: await this.deps.chain.height() };
      item.reveal = r;
      (item.revealed ??= []).push(r.commitHash);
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
    this.included(out.height);
    if (!out.error) return this.verified(item, out.inferred ? undefined : item.reveal?.txHash, out.height);

    // The reveal failed on chain, so it did not spend the commit (only a clear does).
    delete item.reveal;
    const err = out.error;
    const code = err instanceof TxError && err.vm ? err.code : '';
    if (code === 'none') {
      // The commit is gone. If a reveal of it went out before this one, that may be what spent it.
      const sent = (item.revealed ?? []).filter((h) => h === item.commitHash).length;
      if ((out.inferred || sent >= 2) && (await this.inRecord(item))) return this.verified(item, undefined, 0);
    }
    if ((code === 'expired' || code === 'none') && !item.recommitted) {
      item.recommitted = true;
      this.freshCommit(item);
      this.save(item);
      return;
    }
    if (code === 'early') {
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
   * `inferred` marks an outcome read from chain state rather than from the tx.
   */
  private async settleReveal(item: QueueItem, rec: NonNullable<QueueItem['reveal']>): Promise<(TxOutcome & { inferred?: boolean }) | null> {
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
    // A wallet reveal whose hash never came back.
    await this.blockAfter(rec.sentAt + 1);
    // If we committed since, the commit the dry run sees is not this one: go by the record alone.
    const code = this.meta().lastCommitSentAt > rec.sentAt ? 'none' : await chain.dryRunReveal(item);
    if (code === '') return null;
    return { height: 0, error: new TxError(code, true), inferred: true };
  }

  /** Whether the player's record on the room holds this run (or better): proof a reveal of it landed. */
  private async inRecord(item: QueueItem): Promise<boolean> {
    const p = await this.deps.chain.progress(item.owner, item.roomID);
    if (!p) return false;
    const beats = item.beats ?? item.log.length;
    return p.best < beats || (p.best === beats && p.damage <= (item.damage ?? 255));
  }

  private verified(item: QueueItem, txHash: string | undefined, height: number): void {
    item.state = 'verified';
    item.verified = { txHash, height: height || undefined };
    delete item.reveal;
    this.save(item);
    this.emit(QUEUE_EVENTS.verified, { id: item.id, roomID: item.roomID, owner: item.owner, ...item.verified });
  }

  private async onError(item: QueueItem, e: unknown): Promise<'next' | 'stop'> {
    if (e instanceof NoSigner) {
      this.emit(QUEUE_EVENTS.needsSignin, { reason: 'no signer' });
      return 'stop';
    }
    if (e instanceof Stalled) {
      this.park(item, e.message);
      return 'next';
    }
    if (e instanceof SessionError) {
      // Refused before broadcast or failed on chain: no commit is pending and no reveal spent anything.
      delete item.reveal;
      delete item.commitSent;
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
      // Adena's answer is not the chain's: it can report a failure for a tx it broadcast (onyx-1, 2026-11-27). The
      // wallet Commit or Reveal stays recorded, so the next attempt asks the chain before sending again: a dry run of
      // the reveal for a Commit (commit), settleReveal for a Reveal.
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

  /** Starts the commit over with a fresh salt. */
  private freshCommit(item: QueueItem): void {
    item.salt = this.newSalt();
    item.state = 'committing';
    delete item.commitHash;
    delete item.commitSent;
    delete item.commit;
    delete item.reveal;
  }

  /**
   * Waits until the chain is past our last included tx, so account reads
   * include it. The first time on a page it also waits out the current block:
   * a tx from before a reload may have just landed.
   */
  private async settle(): Promise<void> {
    let target = this.meta().lastIncluded;
    if (!this.warmedUp) {
      target = Math.max(target, await this.deps.chain.height());
      this.warmedUp = true;
    }
    if (target) await this.blockAfter(target);
  }

  private async blockAfter(height: number): Promise<void> {
    const since = this.now();
    while ((await this.deps.chain.height()) <= height) {
      if (this.now() - since >= this.maxWaitMs) throw new Stalled('no new block for 5 minutes');
      await this.sleep(this.pollMs);
    }
  }

  private included(height: number): void {
    if (height > this.meta().lastIncluded) this.setMeta({ lastIncluded: height });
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

  // ----- storage -----

  private load(): QueueItem[] {
    try {
      const raw = this.deps.storage.getItem(this.deps.storageKey);
      if (raw) return JSON.parse(raw) as QueueItem[];
    } catch {
      // unreadable storage: fall back to memory
    }
    return this.mem.map((i) => structuredClone(i));
  }

  /** Read-modify-write of one item, so another tab's additions are kept. Prunes old verified items. */
  private save(item: QueueItem): void {
    let all = this.load();
    const i = all.findIndex((x) => x.id === item.id);
    if (i >= 0) all[i] = structuredClone(item);
    else all.push(structuredClone(item));
    const verified = all.filter((x) => x.state === 'verified');
    if (verified.length > KEEP_VERIFIED) {
      const drop = new Set(verified.slice(0, verified.length - KEEP_VERIFIED).map((x) => x.id));
      all = all.filter((x) => !drop.has(x.id));
    }
    this.mem = all;
    this.write(this.deps.storageKey, all);
  }

  private meta(): Meta {
    try {
      const raw = this.deps.storage.getItem(`${this.deps.storageKey}/meta`);
      if (raw) return { ...this.memMeta, ...(JSON.parse(raw) as Partial<Meta>) };
    } catch {
      // fall back to memory
    }
    return { ...this.memMeta };
  }

  private setMeta(patch: Partial<Meta>): void {
    this.memMeta = { ...this.meta(), ...patch };
    this.write(`${this.deps.storageKey}/meta`, this.memMeta);
  }

  private write(key: string, value: unknown): void {
    try {
      this.deps.storage.setItem(key, JSON.stringify(value));
    } catch (e) {
      console.warn('torchbeat: queue not persisted', e);
    }
  }
}

// ----- the real chain -----

/** localStorage key for one player's queue on a network. */
export function queueKey(cfg: ChainConfig, owner: string): string {
  return `torchbeat/queue/v2/${cfg.chainId}/${owner}`;
}

/** QueueChain over the node: Verify and PlayerData through qeval, tx lookups by hash, dry runs by simulation. */
export function hubChain(rpc: Rpc, cfg: ChainConfig, opts: { txTimeoutMs?: number; pollMs?: number } = {}): QueueChain {
  const q = (s: string) => JSON.stringify(s);
  return {
    async verify(c) {
      const out = await rpc.qevalString(requireHub(cfg), `Verify(${q(c.roomID)}, ${q(c.log)}, ${c.relic}, ${q(c.owner)})`);
      const r = JSON.parse(out) as { ok: boolean; reason?: string; beats?: number; damage?: number };
      return r.ok ? { ok: true, beats: r.beats, damage: r.damage } : { ok: false, reason: r.reason ?? 'unknown' };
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
    async progress(owner, roomID) {
      const data = JSON.parse(await rpc.qevalString(requireHub(cfg), `PlayerData(${q(owner)})`)) as {
        rooms?: { id: string; best: number; damage: number }[];
      };
      const r = data.rooms?.find((x) => x.id === roomID);
      return r ? { best: r.best, damage: r.damage } : null;
    },
  };
}
