// Native session accounts (tm2 auth sessions, live on Onyx and gnodev v1.8.0-rc.1)
// and the local signer behind them.
//
// Sign-in creates a session once through Adena: a fresh secp256k1 key made in
// the browser is registered on the player's account with /auth.m_create_session,
// allowed only `vm/exec:` the hub, the descent and the Tavern (those the build
// has), capped at 50 GNOT of spend (gas fees and storage deposits count),
// expiring after 7 days. Every call after that is signed here with no popup: a MsgCall whose caller is the player's address,
// signed over the normal sign doc with the SESSION account's own number and
// sequence, with signature.session_addr naming the session (outside the signed
// bytes). The realm sees the player as the caller.
//
// The allow path covers every hub function, the admin's SetHidden and
// TransferAdmin included, so no session is ever made for the hub admin.
//
// A session cannot be amended: one made before the descent and the Tavern
// existed lacks their paths (sessionCovers), and the player signs once more.
//
// The hub queue, the descent submitter and Tavern posts share one session
// account, so its sequence is tracked here: calls are signed one at a time, and
// a call signed before the chain shows the previous one takes the next
// sequence.

import './polyfills';
import { MsgCall, MsgCreateSession, decodeTxMessages, secp256k1PubKeyToAny } from '@gnolang/gno-js-client';
import { Tx, Wallet, type Any, type Provider, type TxFee } from '@gnolang/tm2-js-client';
import { WalletError, adenaContractChecked, type AdenaApi, type AdenaMessage, type LandedCheck } from './adena';
import { requireHub, type ChainConfig } from './config';
import { SIMULATE_GAS, adenaFee, simulate } from './fee';
import type { HubCall, HubSigner, Signed } from './queue';
import { NetError, SequenceError, SessionError, TxError, bytesToBase64, type AccountInfo, type Rpc, type SessionInfo } from './rpc';

export { simulate };

export const SESSION_SPEND_LIMIT = '50000000ugnot';
export const SESSION_TTL_S = 7 * 24 * 60 * 60;
/** 0: the spend limit is a lifetime cap (the session lives 7 days anyway). */
export const SESSION_SPEND_PERIOD = 0;

/**
 * A call's gas and fee when its simulation reports no gas used (it cannot be
 * priced from it). Calls are simulated under SIMULATE_GAS, never these: a
 * real Start, Commit or Cancel costs 6-10M (Commit 9.48M on a fresh gnodev,
 * growing with the realm's data), a hub Reveal up to ~98M, a descent Reveal up
 * to ~74M (the worst measured, a full board).
 */
const FIXED_FEES: Record<HubCall['func'], { gas: number; ugnot: number }> = {
  Commit: { gas: 10_000_000, ugnot: 10_000 },
  Reveal: { gas: 150_000_000, ugnot: 150_000 },
  Start: { gas: 20_000_000, ugnot: 20_000 },
  Cancel: { gas: 10_000_000, ugnot: 10_000 },
  Post: { gas: 20_000_000, ugnot: 20_000 },
};

/** A sequence this page used is assumed pending this long; after that the chain's own number wins. */
const SEQ_MEMORY_MS = 120_000;
const GAS_MARGIN = 1.3;

// ----- sign doc -----

/**
 * The msgs of the sign doc, as the chain renders them (amino JSON).
 * gno-js-client 3.1.0 keeps "spend_period":"0" and empty "spend_limit" /
 * "allow_paths" in MsgCreateSession, which the chain omits (omitempty), so its
 * signature fails to verify; Adena strips them the same way.
 */
export function signDocMessages(msgs: Any[]): unknown[] {
  return decodeTxMessages(msgs).map((m) => {
    const o = m as Record<string, unknown>;
    if (o['@type'] !== '/auth.m_create_session') return m;
    const fixed = { ...o };
    if (fixed.spend_period === '0' || fixed.spend_period === undefined) delete fixed.spend_period;
    if (!fixed.spend_limit) delete fixed.spend_limit;
    if (Array.isArray(fixed.allow_paths) && fixed.allow_paths.length === 0) delete fixed.allow_paths;
    return fixed;
  });
}

/** Wallet.signTransaction reads only the chain ID from its provider. */
function chainIdOnly(chainId: string): Provider {
  return { getStatus: async () => ({ node_info: { network: chainId } }) } as unknown as Provider;
}

async function walletFor(privateKey: Uint8Array, chainId: string): Promise<Wallet> {
  const w = await Wallet.fromPrivateKey(privateKey);
  w.connect(chainIdOnly(chainId));
  return w;
}

function callMsg(caller: string, cfg: ChainConfig, call: HubCall): Any {
  const msg = { caller, send: '', max_deposit: '', pkg_path: call.pkg ?? requireHub(cfg), func: call.func, args: call.args };
  return { type_url: '/vm.m_call', value: MsgCall.encode(msg).finish() };
}

const txOf = (messages: Any[], fee: TxFee): Tx => ({ messages, fee, memo: '', signatures: [] });

const fixedFee = (func: HubCall['func']): TxFee => ({
  gas_wanted: BigInt(FIXED_FEES[func].gas),
  gas_fee: `${FIXED_FEES[func].ugnot}ugnot`,
});

/** The fee a simulation runs under: room for any call (a simulation is metered, so a low limit fails it). */
const SIM_FEE: TxFee = { gas_wanted: BigInt(SIMULATE_GAS), gas_fee: '1ugnot' };

/** The node refused the fee as under the block gas price (it moves block to block). */
const isInsufficientFee = (e: unknown) => e instanceof TxError && !e.vm && e.code === 'std.InsufficientFeeError';

async function sha256(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(b)));
}

/** Signs tx with `w` using `acct`'s number and sequence; `sessionAddr` marks a session signature. */
async function signWith(w: Wallet, tx: Tx, acct: AccountInfo, sessionAddr?: string): Promise<Tx> {
  const signed = await w.signTransaction(tx, signDocMessages, { accountNumber: acct.accountNumber, sequence: acct.sequence });
  // tm2-js-client 3.3.0 always writes session_addr: "".
  if (sessionAddr) signed.signatures[signed.signatures.length - 1]!.session_addr = sessionAddr;
  return signed;
}

// ----- simulation -----

/**
 * Simulates `call` as `caller` without a key (simulation skips signature
 * checks; the caller's stored public key is used). Returns '' if the call would
 * succeed, else the realm's panic code. Non-VM errors throw.
 */
export async function dryRunCall(rpc: Rpc, cfg: ChainConfig, caller: string, call: HubCall): Promise<string> {
  const tx = txOf([callMsg(caller, cfg, call)], SIM_FEE);
  tx.signatures = [{ pub_key: undefined, signature: new Uint8Array(0), session_addr: '' }];
  const { error } = await simulate(rpc, tx);
  if (!error) return '';
  if (error instanceof TxError && error.vm) return error.code;
  throw error;
}

/** gas_wanted from a simulation with a margin, and the fee at the chain's gas price. */
async function priced(rpc: Rpc, func: HubCall['func'], gasUsed: number): Promise<TxFee> {
  if (!gasUsed) return fixedFee(func);
  const gas = BigInt(Math.ceil(gasUsed * GAS_MARGIN));
  const p = await rpc.gasPrice();
  const fee = (gas * p.amount + p.gas - 1n) / p.gas;
  return { gas_wanted: gas, gas_fee: `${fee > 0n ? fee : 1n}ugnot` };
}

// ----- signers -----

export interface KeySignerOptions {
  rpc: Rpc;
  cfg: ChainConfig;
  /** The player's address: the caller the realm sees. */
  master: string;
  privateKey: Uint8Array;
  /** Sign as a session of `master` (else privateKey is master's own key). */
  session: boolean;
  now?: () => number;
  /** The session's allowed paths as the chain holds them (session mode). */
  allowPaths?: string[];
  /** Tests: the wait between lookups of a session a node does not show yet. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Looks at a session the node does not show this many times, LOOKUP_GAP_MS
 * apart, before calling it unknown: Onyx's public RPC spreads requests over
 * nodes that can be a block apart, so a play key just made can be missing on
 * the next read (seen 2026-11-28: the first renewed key was marked dead).
 */
const LOOKUPS = 4;
const LOOKUP_GAP_MS = 1000;

/** The chain refused a signature: the account's sequence moved under us (another tab, a tx we did not see). */
const WRONG_SEQUENCE = /verify correct account, sequence/;

/** Signs realm calls with a key held in the page: the session key, or (tests, tools) the player's own. */
export class KeyHubSigner implements HubSigner {
  readonly mode: 'session' | 'direct';
  readonly master: string;
  /** Session mode: the realms the chain lets this key call (vm/exec:<path>). Empty in direct mode. */
  readonly allowPaths: string[];
  private readonly wallet: Promise<Wallet>;
  private readonly now: () => number;
  /** Calls are signed and broadcast one at a time. */
  private turn: Promise<unknown> = Promise.resolve();
  /** The last sequence this page broadcast with, and when (ms). */
  private used: { seq: bigint; at: number } | null = null;

  constructor(private readonly o: KeySignerOptions) {
    this.mode = o.session ? 'session' : 'direct';
    this.master = o.master;
    this.allowPaths = o.allowPaths ?? [];
    this.wallet = walletFor(o.privateKey, o.cfg.chainId);
    this.now = o.now ?? (() => Date.now() / 1000);
  }

  async address(): Promise<string> {
    return (await this.wallet).getAddress();
  }

  private async account(): Promise<{ acct: AccountInfo; sessionAddr?: string; session?: SessionInfo }> {
    const { rpc, master } = this.o;
    if (!this.o.session) {
      const acct = await rpc.account(master);
      if (!acct) throw new TxError('std.UnknownAddressError', false, `account ${master} has no funds yet`);
      return { acct };
    }
    const sessionAddr = await this.address();
    let s = await rpc.session(master, sessionAddr);
    for (let i = 1; !s && i < LOOKUPS; i++) {
      await (this.o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(LOOKUP_GAP_MS);
      s = await rpc.session(master, sessionAddr);
    }
    if (!s) throw new SessionError('unknown session');
    if (s.expiresAt && s.expiresAt <= this.now() + 30) throw new SessionError(`session expired at ${s.expiresAt}`);
    return { acct: s, sessionAddr, session: s };
  }

  send(call: HubCall, onSigned?: (s: Signed) => void): Promise<{ hash: string }> {
    const run = this.turn.then(() => this.sendNow(call, onSigned));
    this.turn = run.catch(() => undefined);
    return run;
  }

  /**
   * The sequence to sign with: the chain's, or one past the last this page
   * broadcast if the chain does not show that one yet (reads trail the
   * mempool). A remembered sequence older than SEQ_MEMORY_MS is dropped.
   */
  private sequence(acct: AccountInfo): AccountInfo {
    const used = this.used;
    if (!used || Date.now() - used.at > SEQ_MEMORY_MS || BigInt(acct.sequence) > used.seq) return acct;
    return { ...acct, sequence: String(used.seq + 1n) };
  }

  private async sendNow(call: HubCall, onSigned?: (s: Signed) => void): Promise<{ hash: string }> {
    const { rpc, cfg, master } = this.o;
    if (!call.pkg) requireHub(cfg);
    const w = await this.wallet;
    const read = await this.account();
    const acct = this.sequence(read.acct);
    const { sessionAddr, session } = read;
    const msgs = [callMsg(master, cfg, call)];

    const sim = await simulate(rpc, await signWith(w, txOf(msgs, SIM_FEE), acct, sessionAddr));
    if (sim.error) throw sim.error;
    const broadcast = async (): Promise<string> => {
      // priced() reads the live gas price each time.
      const fee = await priced(rpc, call.func, sim.gasUsed);
      if (session) checkAllowance(session, fee, sim.deposit ?? 0n);
      const signed = await signWith(w, txOf(msgs, fee), acct, sessionAddr);
      const bytes = Tx.encode(signed).finish();
      const raw = bytesToBase64(bytes);
      const hash = bytesToBase64(await sha256(bytes));
      onSigned?.({ hash, raw });
      await rpc.broadcastSync(raw);
      return hash;
    };
    let hash: string;
    try {
      try {
        hash = await broadcast();
      } catch (e) {
        // The price rose between the read and CheckTx. Refused at CheckTx, so nothing used the sequence: re-priced once
        // at the new price, never with a blanket margin (the whole fee is charged).
        if (!isInsufficientFee(e)) throw e;
        hash = await broadcast();
      }
    } catch (e) {
      if (e instanceof TxError && !e.vm && WRONG_SEQUENCE.test(e.log)) {
        // Not this call's fault and gone after a block: retryable, from the chain's number.
        this.used = null;
        throw new SequenceError(`sequence ${acct.sequence} refused: ${e.code}`);
      }
      throw e;
    }
    this.used = { seq: BigInt(acct.sequence), at: Date.now() };
    return { hash };
  }
}

/**
 * Throws SessionError when a lifetime-capped session has less allowance left than
 * the fee plus the storage deposit the simulation locked, before anything is
 * signed: the chain would refuse the tx (or include it, fail it and keep the
 * fee), and a SessionError is what sends the queue to its fallback signer. A
 * limit that renews each period is left to the chain (the read does not say when
 * the period started).
 */
function checkAllowance(s: SessionInfo, fee: TxFee, deposit: bigint): void {
  if (s.spendPeriod !== 0) return;
  const left = ugnot(s.spendLimit) - ugnot(s.spendUsed);
  const cost = ugnot(fee.gas_fee);
  if (cost + deposit > left) {
    throw new SessionError(`spend limit exceeded: fee ${cost}ugnot + deposit ${deposit}ugnot, ${left > 0n ? left : 0n}ugnot left`);
  }
}

/** Signs `messages` with a raw key as `acct` and broadcasts them; returns the tx hash. Tools and tests only. */
export async function sendSigned(rpc: Rpc, cfg: ChainConfig, privateKey: Uint8Array, messages: Any[], fee: TxFee): Promise<string> {
  const w = await walletFor(privateKey, cfg.chainId);
  const acct = await rpc.account(await w.getAddress());
  if (!acct) throw new TxError('std.UnknownAddressError', false);
  const bytes = Tx.encode(await signWith(w, txOf(messages, fee), acct)).finish();
  await rpc.broadcastSync(bytesToBase64(bytes));
  return bytesToBase64(await sha256(bytes));
}

// ----- session keys -----

export interface SessionKey {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  address: string;
}

/** A fresh secp256k1 key from crypto.getRandomValues. */
export async function newSessionKey(): Promise<SessionKey> {
  for (;;) {
    const privateKey = crypto.getRandomValues(new Uint8Array(32));
    let w: Wallet;
    try {
      w = await Wallet.fromPrivateKey(privateKey); // rejects the ~2^-128 invalid scalars
    } catch {
      continue;
    }
    return { privateKey, publicKey: await w.getSigner().getPublicKey(), address: await w.getAddress() };
  }
}

export interface SessionTerms {
  expiresAt: number;
  allowPaths: string[];
  spendLimit: string;
  spendPeriod: number;
}

/** The allowed paths a session for this build needs: the hub, the descent and the Tavern (those set). */
export function sessionPaths(cfg: ChainConfig): string[] {
  return [requireHub(cfg), cfg.descentPath, cfg.tavernPath].filter((p): p is string => !!p).map((p) => `vm/exec:${p}`);
}

/**
 * Whether a session with these allowed paths can make every call this build
 * signs. A session cannot be amended, so one made before the descent and the
 * Tavern (hub only) is false here: the player signs once more for a new one.
 */
export function sessionCovers(cfg: ChainConfig, allowPaths: readonly string[]): boolean {
  return sessionPaths(cfg).every((p) => allowPaths.includes(p));
}

export function sessionTerms(cfg: ChainConfig, nowS = Math.floor(Date.now() / 1000)): SessionTerms {
  return {
    expiresAt: nowS + SESSION_TTL_S,
    allowPaths: sessionPaths(cfg),
    spendLimit: SESSION_SPEND_LIMIT,
    spendPeriod: SESSION_SPEND_PERIOD,
  };
}

/** MsgCreateSession as a proto Any (for signing it with a raw key). */
export function createSessionAny(master: string, publicKey: Uint8Array, t: SessionTerms): Any {
  const msg = {
    creator: master,
    session_key: secp256k1PubKeyToAny(publicKey),
    expires_at: BigInt(t.expiresAt),
    allow_paths: t.allowPaths,
    spend_limit: t.spendLimit,
    spend_period: BigInt(t.spendPeriod),
  };
  return { type_url: '/auth.m_create_session', value: MsgCreateSession.encode(msg).finish() };
}

/** MsgCreateSession as Adena's DoContract takes it (session_key.value: base64 of the proto PubKeySecp256k1). */
export function createSessionMessage(master: string, publicKey: Uint8Array, t: SessionTerms) {
  const key = secp256k1PubKeyToAny(publicKey);
  return {
    type: '/auth.m_create_session',
    value: {
      creator: master,
      session_key: { type_url: key.type_url, value: bytesToBase64(key.value) },
      expires_at: String(t.expiresAt),
      allow_paths: t.allowPaths,
      spend_limit: t.spendLimit,
      spend_period: String(t.spendPeriod),
    },
  };
}

// ----- the stored key -----

/**
 * The session's private key lives in localStorage, keyed by network and
 * player. It is a scoped key: it can only call the hub, only spend up to the
 * session's limit, and dies after 7 days or when sign-out revokes it. Never
 * log it.
 */
export interface StoredSession {
  master: string;
  address: string;
  /** Hex; '' once the key is dead (it can no longer sign, so it is not kept). */
  privateKey: string;
  /** Hex of the compressed public key: kept for a dead key, so the next sign-in can revoke it. */
  publicKey?: string;
  expiresAt: number;
  /**
   * pending: submitted, not yet seen on chain. dead: expired or out of spend.
   * tm2 never prunes such a session and counts it toward the 16 an account
   * may hold, so it is remembered until a new play key's tx revokes it.
   */
  status: 'pending' | 'active' | 'dead';
  /**
   * A pending key's predecessors, named for revocation in its tx: kept until
   * the new key is seen on chain, so a renewal lost in the network still
   * revokes them next time.
   */
  replaces?: StoredSession[];
  /**
   * Older keys the chain still holds that no tx revoked: Adena refused a
   * renewal bundling their revokes, so the key was made alone, or a sign-out's
   * revoke did not land. Kept as dead records and named again at the next
   * renewal or sign-out.
   */
  unrevoked?: StoredSession[];
  /** When Adena was asked to create this key (s since epoch); set until the chain shows the key. */
  askedAt?: number;
  /**
   * Keys this browser asked Adena to create, not yet seen on chain, while
   * another key stayed the play key: the request is in flight, or Adena
   * reported a failure and the chain did not show the key in time (Adena can
   * report a failure for a tx it broadcast). Each keeps its private key. One
   * the chain shows later is adopted if the play key is gone (sessionSigner),
   * else revoked as an orphan by the next renewal or sign-out. Dropped once
   * unseen for UNCONFIRMED_KEEP_S.
   */
  unconfirmed?: StoredSession[];
}

/**
 * How long a key whose create the chain never showed is kept. A tx Adena
 * broadcast lands within a few blocks or is dropped from the mempool; a day
 * leaves ample room and keeps the record small.
 */
export const UNCONFIRMED_KEEP_S = 24 * 60 * 60;

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const bytesOfHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

export class SessionStore {
  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
    private readonly chainId: string,
  ) {}

  private key(master: string) {
    return `torchbeat/session/v1/${this.chainId}/${master}`;
  }

  get(master: string): StoredSession | null {
    try {
      const raw = this.storage.getItem(this.key(master));
      return raw ? (JSON.parse(raw) as StoredSession) : null;
    } catch {
      return null;
    }
  }

  put(s: StoredSession): void {
    this.storage.setItem(this.key(s.master), JSON.stringify(s));
  }

  remove(master: string): void {
    try {
      this.storage.removeItem(this.key(master));
    } catch {
      // nothing to clean up
    }
  }
}

/** The record of a key that can no longer sign: its address and public key, without the private key. */
async function deadRecord(rec: StoredSession): Promise<StoredSession> {
  if (rec.status === 'dead') return rec;
  const w = await Wallet.fromPrivateKey(bytesOfHex(rec.privateKey));
  return {
    master: rec.master,
    address: rec.address,
    privateKey: '',
    publicKey: hexOf(await w.getSigner().getPublicKey()),
    expiresAt: rec.expiresAt,
    status: 'dead',
    ...(rec.askedAt !== undefined ? { askedAt: rec.askedAt } : {}),
    ...(rec.replaces?.length ? { replaces: rec.replaces } : {}),
    ...(rec.unrevoked?.length ? { unrevoked: rec.unrevoked } : {}),
    ...(rec.unconfirmed?.length ? { unconfirmed: rec.unconfirmed } : {}),
  };
}

/** One key's record, without the lists of other keys it carries. */
function flat(r: StoredSession): StoredSession {
  const { replaces: _r, unrevoked: _u, unconfirmed: _c, ...one } = r;
  return one;
}

/** Every key a record knows (the play key and those it keeps to revoke or adopt), once each, flat. */
function knownKeys(rec: StoredSession | null): StoredSession[] {
  if (!rec) return [];
  const out = new Map<string, StoredSession>();
  for (const r of [rec, ...(rec.replaces ?? []), ...(rec.unrevoked ?? []), ...(rec.unconfirmed ?? [])]) {
    if (!out.has(r.address)) out.set(r.address, flat(r));
  }
  return [...out.values()];
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** A key whose create the chain has not shown and may still show (a pending record from before askedAt existed counts). */
const mayStillLand = (r: StoredSession, now: number) =>
  r.askedAt !== undefined ? now - r.askedAt < UNCONFIRMED_KEEP_S : r.status === 'pending';

/** The account's sessions by address: one read of auth/accounts/<master>/sessions. */
async function listedSessions(rpc: Pick<Rpc, 'sessions'>, master: string): Promise<Map<string, SessionInfo>> {
  return new Map((await rpc.sessions(master)).map((x) => [x.address, x]));
}

/**
 * The record kept when no key of `keys` can sign: each the chain holds, as a
 * dead record to revoke later, and each not shown yet that may still land
 * (with its private key, to adopt it, unless `strip`); null when nothing is
 * left. `listed` null: the chain could not be read, so every key is kept dead.
 */
async function holderOf(keys: StoredSession[], listed: Map<string, SessionInfo> | null, now: number, strip: boolean): Promise<StoredSession | null> {
  const held = await Promise.all(keys.filter((r) => !listed || listed.has(r.address)).map(deadRecord));
  const waiting = await Promise.all(
    keys.filter((r) => listed && !listed.has(r.address) && mayStillLand(r, now)).map((r) => (strip ? deadRecord(r) : r)),
  );
  const [first, ...rest] = [...held, ...waiting];
  if (!first) return null;
  const unrevoked = rest.filter((r) => held.includes(r));
  const unconfirmed = rest.filter((r) => waiting.includes(r));
  return { ...first, ...(unrevoked.length ? { unrevoked } : {}), ...(unconfirmed.length ? { unconfirmed } : {}) };
}

/** A stored key's public key, from the record (dead) or its private key. */
async function publicKeyOf(rec: StoredSession): Promise<Uint8Array> {
  if (rec.publicKey) return bytesOfHex(rec.publicKey);
  return (await Wallet.fromPrivateKey(bytesOfHex(rec.privateKey))).getSigner().getPublicKey();
}

/** Waits (up to ~timeoutMs) for the session to show in chain state; reads can trail inclusion by a block. */
async function awaitSession(rpc: Rpc, master: string, address: string, timeoutMs: number, pollMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await rpc.session(master, address)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * Gas for a session message Adena signs when the tx cannot be simulated (the
 * account's first tx: no public key on chain yet); a tx gets the sum over its
 * messages. Measured on gnodev 2026-11-27: a create 1.37M (first tx 1.36M), a
 * revoke alone 0.94M, revoke + create 1.67M, three revokes + create 2.31M, 15
 * revokes + create 6.07M; so at least twice each.
 */
export const SESSION_CREATE_GAS = 3_000_000;
export const SESSION_REVOKE_GAS = 2_000_000;

const sessionTxGas = (messages: AdenaMessage[]) =>
  messages.reduce((g, m) => g + (m.type === '/auth.m_revoke_session' ? SESSION_REVOKE_GAS : SESSION_CREATE_GAS), 0);

/**
 * Prices `messages` and sends them through one Adena approval; `beforeAsk`
 * runs once the fee is set, just before Adena is asked. A failure Adena
 * reports is checked against the chain with `check` (adenaContractChecked):
 * resolves null when the chain shows the effect without a hash.
 */
async function sendSessionTx(
  adena: AdenaApi | null,
  rpc: Rpc,
  messages: AdenaMessage[],
  memo: string,
  check: LandedCheck,
  beforeAsk?: () => void,
): Promise<string | null> {
  const fee = await adenaFee(rpc, messages, { budget: sessionTxGas(messages), memo });
  beforeAsk?.();
  return adenaContractChecked(adena, messages, fee, memo, check);
}

export interface SessionTxOptions {
  pollMs?: number;
  timeoutMs?: number;
  /** The longest the chain is checked after Adena reports a failure (default LANDED_WAIT_MS). */
  landedMs?: number;
}

/** Shown when the hub admin asks for a play key. */
export const ADMIN_SESSION_MESSAGE =
  'This account is the Torchbeat hub admin. A play key kept in this browser could hide rooms or hand on the admin role, ' +
  'so Torchbeat does not make one for it. Approve each save instead, play as a guest, or use another account. ' +
  'Admin actions stay on gnokey.';

/** The hub admin asked for a play key. */
export class AdminSessionError extends Error {
  override name = 'AdminSessionError';
  constructor() {
    super(ADMIN_SESSION_MESSAGE);
  }
}

/** The hub admin's address (the hub's Admin()). */
export function hubAdmin(rpc: Pick<Rpc, 'qevalString'>, cfg: ChainConfig): Promise<string> {
  return rpc.qevalString(requireHub(cfg), 'Admin()');
}

/**
 * Whether a refused renewal is worth retrying without its revokes: Adena or the
 * chain turned down the messages themselves. Not a network error (the tx may
 * still land), not the player's own "no", and not a locked, busy or
 * disconnected wallet, which would refuse the create alone the same way.
 */
function refusedMessages(e: unknown): boolean {
  if (e instanceof NetError) return false;
  if (e instanceof WalletError) return e.kind === 'failed';
  return e instanceof TxError || e instanceof SessionError;
}

/**
 * Creates a session through one Adena approval and stores its key.
 * Refused for the hub admin (AdminSessionError), and when the admin cannot be
 * read, before any key is made.
 *
 * One read of the account's sessions decides what the tx revokes: every key
 * this browser recorded that the chain holds (the play key it replaces, keys a
 * refused revoke or a failed sign-out left, orphans whose create landed after
 * Adena reported a failure). Revoking a key the chain does not hold would fail
 * the whole tx, so only listed ones are named, revokes first (an account at
 * the 16-session cap can still renew). A listed session this browser has no
 * record of is never named: it may be another device's.
 *
 * The chain, not Adena's answer, decides the outcome: a failure Adena reports
 * is checked against the session list (about two blocks) and, if the new key
 * is there, the renewal succeeded. Until the chain shows the new key, the
 * stored play key stays in use and the new key waits beside it (unconfirmed),
 * stored before Adena is asked, so a late landing is adopted or revoked, never
 * lost. If Adena or the chain refuses the bundle for its messages
 * (refusedMessages) and the chain does not show it, the same key is made alone
 * in a second approval and the old keys stay listed (unrevoked) for a later
 * revoke, so renewal works whatever Adena supports.
 */
export async function createSessionWithAdena(
  adena: AdenaApi | null,
  rpc: Rpc,
  cfg: ChainConfig,
  master: string,
  store: SessionStore,
  opts: SessionTxOptions = {},
): Promise<KeyHubSigner> {
  if ((await hubAdmin(rpc, cfg)) === master) throw new AdminSessionError();
  const key = await newSessionKey();
  const terms = sessionTerms(cfg);
  const prev = store.get(master);
  const now = nowSec();
  const listed = await listedSessions(rpc, master);
  const named: StoredSession[] = [];
  /** Keys the chain does not show yet that may still land: kept beside whatever key ends up in use. */
  const carried: StoredSession[] = [];
  for (const r of knownKeys(prev)) {
    if (listed.has(r.address)) named.push(r);
    else if (mayStillLand(r, now)) carried.push(r);
  }
  const revokes = await Promise.all(named.map(async (r) => revokeSessionMessage(master, await publicKeyOf(r))));
  const create = createSessionMessage(master, key.publicKey, terms);
  const fresh: StoredSession = { master, address: key.address, privateKey: hexOf(key.privateKey), expiresAt: terms.expiresAt, status: 'pending', askedAt: now };
  // What is stored while Adena is asked, and kept if the chain does not show the new key.
  const waiting: StoredSession = prev
    ? { ...prev, unconfirmed: [...(prev.unconfirmed ?? []).filter((r) => listed.has(r.address) || mayStillLand(r, now)), fresh] }
    : fresh;
  const check: LandedCheck = {
    landed: async () => (await listedSessions(rpc, master)).has(key.address),
    height: () => rpc.height(),
    pollMs: opts.pollMs,
    timeoutMs: opts.landedMs,
  };
  /** Whether any attempt reached Adena: before that, nothing can land. */
  let asked = false;
  const send = async (messages: AdenaMessage[], recheck = false) => {
    const hash = await sendSessionTx(adena, rpc, messages, 'torchbeat session', check, () => {
      store.put(waiting);
      asked = true;
    });
    if (hash === null) return; // the chain already lists the new key
    const out = await rpc.waitTx(hash, { timeoutMs: opts.timeoutMs ?? 60_000, pollMs: opts.pollMs ?? 1000 });
    // The create alone: if the chain lists the key, it landed, whatever this result reads.
    if (out.error && !(recheck && (await check.landed()))) throw out.error;
  };
  let unrevoked: StoredSession[] = [];
  try {
    try {
      await send([...revokes, create]);
    } catch (e) {
      if (!revokes.length || !refusedMessages(e)) throw e;
      // The chain does not show the bundle either: the same key alone. The old keys still work and stay on chain,
      // kept without their private keys and named again next time.
      await send([create], true);
      unrevoked = await Promise.all(named.map(deadRecord));
    }
  } catch (e) {
    // Never sent (no fee could be set): the new key never left this page. Otherwise `waiting` stays stored.
    if (!asked) {
      if (prev) store.put(prev);
      else store.remove(master);
    }
    throw e;
  }
  if (!(await awaitSession(rpc, master, key.address, opts.timeoutMs ?? 15_000, opts.pollMs ?? 1000))) {
    throw new NetError('session not visible on chain yet');
  }
  // Seen on chain: the keys its tx revoked went with it.
  const { askedAt: _seen, ...active } = fresh;
  store.put({ ...active, status: 'active', ...(unrevoked.length ? { unrevoked } : {}), ...(carried.length ? { unconfirmed: carried } : {}) });
  return new KeyHubSigner({ rpc, cfg, master, privateKey: key.privateKey, session: true, allowPaths: terms.allowPaths });
}

/** Below this much allowance left, a session cannot pay for a clear (about 1.03 GNOT on gnodev). */
export const SESSION_MIN_SPEND = 1_500_000n;

const ugnot = (coins: string) => BigInt(/(?:^|,)(\d+)ugnot(?:,|$)/.exec(coins)?.[1] ?? '0');

/**
 * The stored session's signer if the chain still has it and it can still pay.
 * A key that is expired, revoked or out of allowance cannot sign: it is kept as
 * a dead record (to revoke it later) or dropped, so it is not tried again on
 * every load. When the play key cannot sign, a key whose create landed after
 * Adena reported a failure (unconfirmed) is adopted in its place. Otherwise
 * null: the player signs in again for a new key.
 */
export async function sessionSigner(rpc: Rpc, cfg: ChainConfig, master: string, store: SessionStore): Promise<KeyHubSigner | null> {
  const rec = store.get(master);
  if (!rec) return null;
  const now = Date.now() / 1000;
  const fresh = (r: StoredSession) => r.expiresAt > now + 60;
  const live = rec.status !== 'dead' && fresh(rec);
  const candidates = (rec.unconfirmed ?? []).filter((u) => !!u.privateKey && fresh(u));
  if (!live && !candidates.length) {
    if (rec.status !== 'dead') store.put(await deadRecord(rec)); // expired here: no need to ask the chain
    return null;
  }
  const listed = await listedSessions(rpc, master);
  const usable = (s: SessionInfo | undefined): s is SessionInfo =>
    !!s && !(s.expiresAt > 0 && s.expiresAt <= now + 60) && !(s.spendPeriod === 0 && ugnot(s.spendLimit) - ugnot(s.spendUsed) < SESSION_MIN_SPEND);
  const signerFor = (r: StoredSession, s: SessionInfo) =>
    new KeyHubSigner({ rpc, cfg, master, privateKey: bytesOfHex(r.privateKey), session: true, allowPaths: s.allowPaths });

  const own = live ? listed.get(rec.address) : undefined;
  if (usable(own)) {
    if (rec.status === 'pending') {
      const { replaces: _done, askedAt: _seen, ...active } = rec; // seen on chain: the tx that made it revoked its predecessors
      store.put({ ...active, status: 'active' });
    }
    return signerFor(rec, own);
  }

  // The play key cannot sign: the newest key whose create landed late takes its place.
  const adopt = candidates
    .filter((u) => usable(listed.get(u.address)))
    .sort((a, b) => (b.askedAt ?? 0) - (a.askedAt ?? 0))[0];
  const nowS = Math.floor(now);
  if (adopt) {
    const others = knownKeys(rec).filter((r) => r.address !== adopt.address);
    const unrevoked = await Promise.all(others.filter((r) => listed.has(r.address)).map(deadRecord));
    const unconfirmed = others.filter((r) => !listed.has(r.address) && mayStillLand(r, nowS));
    const { askedAt: _seen, ...active } = adopt;
    store.put({ ...active, status: 'active', ...(unrevoked.length ? { unrevoked } : {}), ...(unconfirmed.length ? { unconfirmed } : {}) });
    return signerFor(adopt, listed.get(adopt.address)!);
  }

  // No key can sign. A pending play key the chain does not show yet may still land: kept as it is.
  if (live && !own && rec.status === 'pending' && mayStillLand(rec, nowS)) return null;
  // Expired or spent on chain, revoked, or never landed: keep what is left to revoke or may still land.
  const keys = knownKeys(rec);
  const gone = live && !own; // this key is not on chain
  const holder = await holderOf(gone ? keys.filter((r) => r.address !== rec.address) : keys, listed, nowS, false);
  if (holder) store.put(holder);
  else store.remove(master);
  return null;
}

/** MsgRevokeSession as Adena's DoContract takes it (session_key as in createSessionMessage). */
export function revokeSessionMessage(master: string, publicKey: Uint8Array) {
  const key = secp256k1PubKeyToAny(publicKey);
  return {
    type: '/auth.m_revoke_session',
    value: { creator: master, session_key: { type_url: key.type_url, value: bytesToBase64(key.value) } },
  };
}

/**
 * What sign-out did with the play key: revoked on chain; only stopped here
 * (the revoke did not land: kept as a dead record, so the next sign-in or
 * renewal in this browser revokes it, else it expires within 7 days); or
 * there was none.
 */
export type SignOutResult = 'revoked' | 'forgotten' | 'none';

/**
 * Sign-out: stops the queue signing with the play key and asks Adena to
 * revoke, in one approval, every key this browser recorded that the chain
 * holds (the play key, older keys a renewal could not revoke, orphans). The
 * private keys are dropped whatever happens. A revoke the chain does not show
 * (declined, wallet trouble, no price, a failed tx) leaves its keys recorded as
 * dead, to be revoked at the next sign-in or renewal.
 */
export async function signOut(
  adena: AdenaApi | null,
  rpc: Rpc,
  store: SessionStore,
  master: string,
  queue?: { setSigner(s: null): void } | null,
  opts: SessionTxOptions = {},
): Promise<SignOutResult> {
  queue?.setSigner(null);
  const rec = store.get(master);
  if (!rec) return 'none';
  const keys = knownKeys(rec);
  const now = nowSec();
  /** Keeps what is left (dead) for a later revoke; forgets the account here when nothing is. */
  const settle = async (listed: Map<string, SessionInfo> | null) => {
    const holder = await holderOf(keys, listed, now, true);
    if (holder) store.put(holder);
    else store.remove(master);
  };
  let listed: Map<string, SessionInfo>;
  try {
    listed = await listedSessions(rpc, master);
  } catch {
    await settle(null); // the chain cannot be read: nothing is sent, every key is kept to revoke later
    return 'forgotten';
  }
  // A dead key still counts toward the 16-session cap until revoked: named by its public key while the chain holds it.
  const named = keys.filter((r) => listed.has(r.address));
  if (!named.length) {
    await settle(listed); // gone from the chain already: nothing to revoke
    return 'none';
  }
  const revokedAll = async () => {
    const left = await listedSessions(rpc, master);
    return named.every((r) => !left.has(r.address));
  };
  let revoked = false;
  if (adena) {
    try {
      const messages = await Promise.all(named.map(async (r) => revokeSessionMessage(master, await publicKeyOf(r))));
      const check: LandedCheck = { landed: revokedAll, height: () => rpc.height(), pollMs: opts.pollMs, timeoutMs: opts.landedMs };
      const hash = await sendSessionTx(adena, rpc, messages, 'torchbeat sign-out', check);
      revoked = hash === null || !(await rpc.waitTx(hash, { timeoutMs: opts.timeoutMs ?? 60_000, pollMs: opts.pollMs ?? 1000 })).error;
    } catch {
      revoked = false; // declined, wallet trouble, no price, or not seen in time: the chain says below
    }
  }
  let after: Map<string, SessionInfo> | null;
  try {
    after = revoked ? new Map() : await listedSessions(rpc, master);
  } catch {
    after = null;
  }
  await settle(after);
  return revoked || (after !== null && named.every((r) => !after!.has(r.address))) ? 'revoked' : 'forgotten';
}
