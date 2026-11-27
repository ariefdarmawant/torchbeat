// Adena wallet (window.adena, checked against the v1.22.5 source): connect,
// network switching, and DoContract as a per-call signer, the fallback when
// no session key can sign. Every DoContract request names its gas and fee
// (fee.ts): Adena's defaults are under Onyx's gas price. Adena broadcasts with
// broadcast_tx_sync; the queue then polls the hash for inclusion.

import { requireHub, type ChainConfig } from './config';
import { adenaFee, type AdenaFee, type FeeRpc } from './fee';
import type { HubCall, HubSigner } from './queue';
import { NetError, SessionError, TxError, chainError, toBase64Hash, type Rpc } from './rpc';

interface AdenaResponse<T = Record<string, unknown>> {
  code: number;
  status: 'success' | 'failure';
  type: string;
  message: string;
  data: T;
}

export interface AdenaMessage {
  type: string;
  value: Record<string, unknown>;
}

export interface AdenaApi {
  AddEstablish(name: string): Promise<AdenaResponse>;
  GetAccount(): Promise<AdenaResponse<{ address?: string; chainId?: string }>>;
  GetNetwork(): Promise<AdenaResponse<{ chainId?: string }>>;
  SwitchNetwork(chainId: string): Promise<AdenaResponse>;
  AddNetwork(p: { chainId: string; chainName: string; rpcUrl: string }): Promise<AdenaResponse>;
  /** gasWanted in gas units and gasFee in ugnot (@adena-wallet/sdk TransactionParams). */
  DoContract(p: { messages: AdenaMessage[]; memo?: string; gasWanted?: number; gasFee?: number }): Promise<
    AdenaResponse<{ hash?: string; error?: string | null; log?: string }>
  >;
}

export type WalletErrorKind = 'missing' | 'cancelled' | 'locked' | 'not-connected' | 'busy' | 'failed';

/** Adena said no: the user cancelled, the wallet is locked or not connected, or a request is already open. */
export class WalletError extends Error {
  override name = 'WalletError';
  constructor(
    readonly kind: WalletErrorKind,
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

// Response types from @adena-wallet/sdk (codes: 1000 not connected, 1001
// another request open, 2000 locked, 3001/3002 account, 4000 rejected).
const KINDS: Record<string, WalletErrorKind> = {
  TRANSACTION_REJECTED: 'cancelled',
  SIGN_REJECTED: 'cancelled',
  CONNECTION_REJECTED: 'cancelled',
  SWITCH_NETWORK_REJECTED: 'cancelled',
  ADD_NETWORK_REJECTED: 'cancelled',
  WALLET_LOCKED: 'locked',
  NOT_CONNECTED: 'not-connected',
  NO_ACCOUNT: 'not-connected',
  ACCOUNT_MISMATCH: 'not-connected',
  UNRESOLVED_TRANSACTION_EXISTS: 'busy',
};

function fail(r: AdenaResponse<unknown>): WalletError {
  return new WalletError(KINDS[r.type] ?? 'failed', r.code, r.message || r.type);
}

export function getAdena(scope: unknown = globalThis): AdenaApi | null {
  return ((scope as { adena?: AdenaApi }).adena ?? null) as AdenaApi | null;
}

function need(adena: AdenaApi | null): AdenaApi {
  if (!adena) throw new WalletError('missing', 0, 'Adena is not installed');
  return adena;
}

/** Asks Adena to connect this site and returns the account address. */
export async function adenaConnect(adena: AdenaApi | null, appName = 'Torchbeat'): Promise<string> {
  const a = need(adena);
  const est = await a.AddEstablish(appName);
  if (est.status !== 'success' && est.type !== 'ALREADY_CONNECTED') throw fail(est);
  const acc = await a.GetAccount();
  if (acc.status !== 'success' || !acc.data.address) throw fail(acc);
  return acc.data.address;
}

/** Puts Adena on cfg's chain, adding the network first if Adena does not know it. */
export async function ensureNetwork(adena: AdenaApi | null, cfg: ChainConfig): Promise<void> {
  const a = need(adena);
  const net = await a.GetNetwork();
  if (net.status === 'success' && net.data.chainId === cfg.chainId) return;
  let sw = await a.SwitchNetwork(cfg.chainId);
  if (sw.status !== 'success' && sw.type === 'UNADDED_NETWORK') {
    const add = await a.AddNetwork({ chainId: cfg.chainId, chainName: cfg.chainName, rpcUrl: cfg.rpcUrl });
    if (add.status !== 'success' && add.type !== 'NETWORK_ALREADY_EXISTS') throw fail(add);
    sw = await a.SwitchNetwork(cfg.chainId);
  }
  if (sw.status !== 'success' && sw.type !== 'REDUNDANT_CHANGE_REQUEST') throw fail(sw);
}

/** The ugnot balance of an address (for the sign-in panel's faucet prompt). */
export function balance(rpc: Rpc, address: string): Promise<bigint> {
  return rpc.balance(address);
}

/**
 * Sends messages through Adena's approval popup with `fee` (adenaFee) and
 * returns the tx hash once the node has accepted it. A CheckTx rejection throws
 * TxError.
 */
export async function adenaContract(adena: AdenaApi | null, messages: AdenaMessage[], fee: AdenaFee, memo = ''): Promise<string> {
  const r = await need(adena).DoContract({ messages, memo, gasWanted: fee.gasWanted, gasFee: fee.gasFee });
  const hash = r.data?.hash;
  if (r.status === 'success') {
    if (!hash) throw new WalletError('failed', r.code, 'Adena returned no tx hash');
    return toBase64Hash(hash);
  }
  if (r.type === 'TRANSACTION_FAILED') {
    // A hash with no error: broadcast, but Adena lost the response. Let the caller poll it.
    if (hash && !r.data.error && !r.data.log) return toBase64Hash(hash);
    if (r.data.log || r.data.error) throw txFailure(r.data.log ?? '', r.data.error ?? '');
  }
  if (r.type === 'NETWORK_TIMEOUT') throw new NetError(r.message || 'Adena network timeout');
  throw fail(r);
}

/**
 * How to tell from the chain whether a request Adena reported as failed went
 * through anyway. Adena v1.22.5 can answer TRANSACTION_REJECTED for a tx it
 * broadcast (onyx-1, 2026-11-27: block 1448983 held the revoke + create it
 * reported as rejected), so its error alone never decides the outcome.
 */
export interface LandedCheck {
  /** Whether the chain shows the request's effect (a session listed or gone, a name registered). */
  landed(): Promise<boolean>;
  /** The chain height, to wait about two blocks past the failure. */
  height(): Promise<number>;
  pollMs?: number;
  /** The longest the check waits (default LANDED_WAIT_MS). */
  timeoutMs?: number;
}

/** A tx broadcast before Adena answered is in one of the next two blocks; Onyx makes a block every few seconds. */
export const LANDED_WAIT_MS = 12_000;
const LANDED_BLOCKS = 2;

/**
 * Polls `c.landed` (about once a second) until it says yes, or the chain is
 * two blocks past the first height read, or LANDED_WAIT_MS passes. A read that
 * fails counts as "not seen yet".
 */
export async function awaitLanded(c: LandedCheck): Promise<boolean> {
  const pollMs = c.pollMs ?? 1000;
  const deadline = Date.now() + (c.timeoutMs ?? LANDED_WAIT_MS);
  let target: number | null = null;
  for (;;) {
    const h = await c.height().catch(() => null);
    if (h !== null) target ??= h + LANDED_BLOCKS;
    if (await c.landed().catch(() => false)) return true;
    if ((h !== null && h >= target!) || Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * adenaContract, with the chain as the judge of a failure: when Adena reports
 * one (any WalletError, a network error or timeout, or a DoContract that
 * throws), the chain is checked for the request's effect first. If it is
 * there, the request succeeded: resolves null (the hash is unknown). Otherwise
 * the failure is thrown as Adena reported it. Not checked: no Adena (nothing
 * was asked) and the chain's own refusal (TxError, SessionError from CheckTx).
 */
export async function adenaContractChecked(
  adena: AdenaApi | null,
  messages: AdenaMessage[],
  fee: AdenaFee,
  memo: string,
  check: LandedCheck,
): Promise<string | null> {
  try {
    return await adenaContract(adena, messages, fee, memo);
  } catch (e) {
    if (e instanceof TxError || e instanceof SessionError || (e instanceof WalletError && e.kind === 'missing')) throw e;
    if (!(await awaitLanded(check))) throw e;
    console.info(`torchbeat: Adena reported ${e instanceof Error ? e.name : 'a failure'}, but the chain shows the request landed`);
    return null;
  }
}

function txFailure(log: string, error: string): TxError | SessionError {
  // TM2Error.toString() is "<Name>: <message>"; the name maps back to the error type.
  const type = /^(\w+Error)\b/.exec(error)?.[1];
  return chainError(type ? { '@type': `/std.${type}` } : null, log || error);
}

/** A MsgCall as Adena's DoContract takes it, made by `caller`, with `send` attached (e.g. "1000ugnot", or "" for none). */
export function mCall(caller: string, pkg: string, func: string, args: string[], send = ''): AdenaMessage {
  return { type: '/vm.m_call', value: { caller, send, max_deposit: '', pkg_path: pkg, func, args } };
}

/**
 * Gas for a wallet-mode call that cannot be simulated (the account's first tx:
 * no public key on chain yet), at least twice the most each was measured to
 * use on gnodev, 2026-11-27: descent Start 9.65M, descent Commit 9.48M, hub
 * Commit 8.41M and Tavern Post 7.69M (the GAS line of npm run e2e:chain), hub
 * Cancel 6.33M and descent Cancel 5.79M (a one-off run). Reveal replays the
 * run: up to about 98M for a hub room and 74M for a descent floor, the largest
 * boards, as measured for the session signer's limits (session.ts).
 */
export const WALLET_CALL_GAS: Record<HubCall['func'], number> = {
  Commit: 20_000_000,
  Cancel: 15_000_000,
  Start: 20_000_000,
  Reveal: 200_000_000,
  Post: 20_000_000,
};

/** Signs each hub, descent and Tavern call through an Adena popup ("approve each save"). */
export class AdenaHubSigner implements HubSigner {
  readonly mode = 'wallet' as const;
  constructor(
    private readonly adena: AdenaApi | null,
    private readonly rpc: FeeRpc,
    private readonly cfg: ChainConfig,
    readonly master: string,
  ) {}

  async send(call: HubCall): Promise<{ hash: string }> {
    const messages = [mCall(this.master, call.pkg ?? requireHub(this.cfg), call.func, call.args)];
    const fee = await adenaFee(this.rpc, messages, { budget: WALLET_CALL_GAS[call.func], memo: 'torchbeat' });
    return { hash: await adenaContract(this.adena, messages, fee, 'torchbeat') };
  }
}
