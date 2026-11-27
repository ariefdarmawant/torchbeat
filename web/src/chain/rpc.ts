// Chain reads and tx plumbing over the node's JSON-RPC with plain fetch (no
// client library): abci_query for vm/qeval, vm/qrender, accounts, sessions and
// balances; broadcast_tx_sync, then polling `tx` by hash until it is included.
// broadcast_tx_commit is avoided: it is meant for dev nodes and holds an HTTP
// request open for a whole block.

/** A transport failure (unreachable node, timeout, 5xx, tx not yet found): safe to retry. */
export class NetError extends Error {
  override name = 'NetError';
}

/**
 * The node refused a signature because the account's sequence had moved on
 * (another tab or a tx this page did not see). Nothing was broadcast; retry
 * after a block.
 */
export class SequenceError extends NetError {
  override name = 'SequenceError';
}

/**
 * The chain's gas price could not be read, so no fee could be set: nothing
 * was signed or sent. Retry once the node answers.
 */
export class GasPriceError extends NetError {
  override name = 'GasPriceError';
}

/**
 * The chain refused or failed a tx or query. `code` is the realm's panic value
 * when the VM panicked (vm = true: "expired", "run:dead", ...), else the error
 * type, e.g. "std.InsufficientFundsError".
 */
export class TxError extends Error {
  override name = 'TxError';
  constructor(
    readonly code: string,
    readonly vm: boolean,
    readonly log = '',
  ) {
    super(code);
  }
}

/** The session key can no longer sign: expired, revoked or unknown, or out of spend. */
export class SessionError extends Error {
  override name = 'SessionError';
}

export interface TxOutcome {
  height: number;
  gasUsed?: number;
  /** Set when the tx was included but failed. */
  error?: TxError | SessionError;
}

export interface AccountInfo {
  accountNumber: string;
  sequence: string;
  hasPubKey: boolean;
}

export interface SessionInfo extends AccountInfo {
  address: string;
  master: string;
  expiresAt: number;
  spendLimit: string;
  spendUsed: string;
  spendPeriod: number;
  allowPaths: string[];
  /** The session key's compressed public key (base64), when the chain shows it. */
  pubKey?: string;
}

interface AbciError {
  '@type'?: string;
  value?: unknown;
}

const SESSION_ERRORS = new Set(['/std.SessionExpiredError', '/std.SessionNotFoundError', '/std.SessionNotAllowedError']);

/** The first "file:line - message" entry of a tm2 error log, else its first line. */
function logMessage(log: string): string {
  return /\d+\s+\S+:\d+ - ([^\n]+)/.exec(log)?.[1]?.trim() ?? log.split('\n')[0]!.trim();
}

/** Classifies an ABCI error (CheckTx, DeliverTx or query) and its log. */
export function chainError(err: AbciError | null | undefined, log: string): TxError | SessionError {
  const type = err?.['@type'] ?? '';
  if (SESSION_ERRORS.has(type) || (type === '/std.UnauthorizedError' && /session/i.test(log))) {
    return new SessionError(logMessage(log) || type.slice(1));
  }
  // tm2's SessionNotAllowedError, wrapped (e.g. in a StringError) rather than typed. A storage deposit is charged to
  // the session's allowance: gnodev reports one that does not fit this way, from lockStorageDeposit.
  if (/session not allowed error/.test(log)) {
    return new SessionError(
      /storage ?deposit/i.test(log) ? 'spend limit exceeded: the session cannot pay the storage deposit' : `session not allowed: ${logMessage(log)}`,
    );
  }
  const panic = /VM panic: ([^\n]+)/.exec(log)?.[1]?.trim();
  if (panic) return new TxError(panic, true, log);
  if (type === '/abci.StringError' && typeof err?.value === 'string') return new TxError(err.value, false, log);
  return new TxError(type.replace(/^\//, '') || 'error', false, log);
}

// ----- encoding -----

export function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

/** A tx hash as the `tx` endpoint wants it (base64), from hex or base64. */
export function toBase64Hash(hash: string): string {
  if (/^[0-9a-fA-F]{64}$/.test(hash)) return bytesToBase64(Uint8Array.from(hash.match(/../g)!, (h) => parseInt(h, 16)));
  return hash;
}

/** Unquotes the Go-quoted string of a qeval result such as `("{\"ok\":true}" string)`. */
export function parseQevalString(out: string): string {
  const m = /^\("((?:[^"\\]|\\.)*)" string\)\s*$/s.exec(out);
  if (!m) throw new Error(`not a string result: ${out.slice(0, 80)}`);
  const src = m[1]!;
  const bytes: number[] = [];
  const enc = new TextEncoder();
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, '"': 34, "'": 39 };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c !== '\\') {
      const cp = src.codePointAt(i)!;
      bytes.push(...enc.encode(String.fromCodePoint(cp)));
      if (cp > 0xffff) i++;
      continue;
    }
    const e = src[++i]!;
    if (e in simple) bytes.push(simple[e]!);
    else if (e === 'x') bytes.push(parseInt(src.slice(i + 1, (i += 2) + 1), 16));
    else if (e === 'u' || e === 'U') {
      const n = e === 'u' ? 4 : 8;
      bytes.push(...enc.encode(String.fromCodePoint(parseInt(src.slice(i + 1, i + 1 + n), 16))));
      i += n;
    } else if (e >= '0' && e <= '7') bytes.push(parseInt(src.slice(i, (i += 2) + 1), 8));
    else throw new Error(`bad escape \\${e}`);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** A session account as the chain renders it (one entry of the sessions list, or the single lookup). */
function sessionInfo(j: any): SessionInfo {
  const s = j.BaseSessionAccount ?? j;
  const b = s.BaseAccount ?? {};
  const pub = typeof b.public_key?.value === 'string' ? b.public_key.value : '';
  return {
    address: String(b.address),
    master: String(s.master_address),
    accountNumber: String(b.account_number),
    sequence: String(b.sequence),
    hasPubKey: !!b.public_key,
    ...(pub ? { pubKey: pub } : {}),
    expiresAt: Number(s.expires_at ?? 0),
    spendLimit: String(s.spend_limit ?? ''),
    spendUsed: String(s.spend_used ?? ''),
    spendPeriod: Number(s.spend_period ?? 0),
    allowPaths: (j.allow_paths ?? []).map(String),
  };
}

// ----- client -----

export interface RpcOptions {
  fetch?: typeof fetch;
  /** Per-request timeout. */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Rpc {
  private id = 0;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    readonly url: string,
    opts: RpcOptions = {},
  ) {
    this.fetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.sleep = opts.sleep ?? wait;
  }

  /** One JSON-RPC call. Transport problems and JSON-RPC errors throw NetError. */
  async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new NetError(`${method}: ${(e as Error).message}`);
    }
    if (!res.ok) throw new NetError(`${method}: HTTP ${res.status}`);
    let body: { result?: T; error?: { message?: string; data?: unknown } };
    try {
      body = await res.json();
    } catch (e) {
      throw new NetError(`${method}: bad JSON (${(e as Error).message})`);
    }
    if (body.error) throw new NetError(`${method}: ${body.error.message ?? 'error'} ${String(body.error.data ?? '')}`.trim());
    if (body.result === undefined) throw new NetError(`${method}: empty result`);
    return body.result;
  }

  /** The raw abci_query response; an ABCI error throws (classified by chainError). */
  async abci(path: string, data = ''): Promise<{ data: string | null; value: string | null }> {
    const r = await this.call<{
      response: { ResponseBase: { Error: AbciError | null; Data: string | null; Log: string }; Value?: string | null };
    }>('abci_query', { path, data: data ? bytesToBase64(new TextEncoder().encode(data)) : '' });
    const base = r.response.ResponseBase;
    if (base.Error) throw chainError(base.Error, base.Log);
    return { data: base.Data, value: r.response.Value ?? null };
  }

  /** abci_query with raw bytes as data (e.g. .app/simulate). */
  async abciBytes(path: string, data: Uint8Array): Promise<{ data: string | null; value: string | null; error?: TxError | SessionError }> {
    const r = await this.call<{
      response: { ResponseBase: { Error: AbciError | null; Data: string | null; Log: string }; Value?: string | null };
    }>('abci_query', { path, data: bytesToBase64(data) });
    const base = r.response.ResponseBase;
    return { data: base.Data, value: r.response.Value ?? null, error: base.Error ? chainError(base.Error, base.Log) : undefined };
  }

  private async text(path: string, data = ''): Promise<string> {
    const { data: d } = await this.abci(path, data);
    return d === null ? '' : new TextDecoder().decode(base64ToBytes(d));
  }

  /** Evaluates `expr` in package `pkg` (vm/qeval) and returns the raw result, e.g. `(true bool)`. */
  qeval(pkg: string, expr: string): Promise<string> {
    return this.text('vm/qeval', `${pkg}.${expr}`);
  }

  /** A qeval whose result is a single string, unquoted. */
  async qevalString(pkg: string, expr: string): Promise<string> {
    return parseQevalString(await this.qeval(pkg, expr));
  }

  /** The Markdown a realm renders for `path` (vm/qrender). */
  qrender(pkg: string, path = ''): Promise<string> {
    return this.text('vm/qrender', `${pkg}:${path}`);
  }

  /**
   * What the chain holds at a package path (vm/qpkgmeta_json): live, inert
   * (stored, waiting for an approver such as Onyx's gpao oracle) or absent.
   */
  async pkgMeta(path: string): Promise<{ path: string; status: 'live' | 'inert' | 'absent'; reason?: string }> {
    const j = JSON.parse(await this.text('vm/qpkgmeta_json', path)) as { path?: string; status?: string; reason?: string };
    if (j.status !== 'live' && j.status !== 'inert' && j.status !== 'absent') throw new Error(`qpkgmeta_json: unknown status ${String(j.status)}`);
    return { path: String(j.path ?? path), status: j.status, ...(j.reason ? { reason: j.reason } : {}) };
  }

  /** One file of a live package (vm/qfile), e.g. "gno.land/r/a/b/room.gno". */
  qfile(path: string): Promise<string> {
    return this.text('vm/qfile', path);
  }

  async status(): Promise<{ chainId: string; height: number }> {
    const r = await this.call<{ node_info: { network: string }; sync_info: { latest_block_height: string } }>('status', {});
    return { chainId: r.node_info.network, height: Number(r.sync_info.latest_block_height) };
  }

  async height(): Promise<number> {
    return (await this.status()).height;
  }

  /** An account's number and sequence, or null if the chain has never seen it. */
  async account(address: string): Promise<AccountInfo | null> {
    const raw = await this.text(`auth/accounts/${address}`);
    const j = raw ? JSON.parse(raw) : null;
    if (!j?.BaseAccount) return null;
    const b = j.BaseAccount;
    return { accountNumber: String(b.account_number), sequence: String(b.sequence), hasPubKey: !!b.public_key };
  }

  /** A session account of `master`, or null when there is none at that address. */
  async session(master: string, address: string): Promise<SessionInfo | null> {
    let raw: string;
    try {
      raw = await this.text(`auth/accounts/${master}/session/${address}`);
    } catch (e) {
      if (e instanceof SessionError) return null; // std.SessionNotFoundError
      throw e;
    }
    return raw ? sessionInfo(JSON.parse(raw)) : null;
  }

  /** Every session account of `master` (auth/accounts/<master>/sessions), expired ones included; [] when it has none. */
  async sessions(master: string): Promise<SessionInfo[]> {
    const raw = await this.text(`auth/accounts/${master}/sessions`);
    const list = raw ? (JSON.parse(raw) as unknown[] | null) : null;
    return (list ?? []).map(sessionInfo);
  }

  /** The address's ugnot balance. */
  async balance(address: string): Promise<bigint> {
    const raw = await this.text(`bank/balances/${address}`);
    const coins: string = raw ? JSON.parse(raw) : '';
    const m = /(?:^|,)(\d+)ugnot(?:,|$)/.exec(coins);
    return m ? BigInt(m[1]!) : 0n;
  }

  /**
   * The chain's current block gas price: `amount` ugnot per `gas` units. Every
   * fee is set from it, so an answer it cannot read throws GasPriceError rather
   * than fall back to a guess.
   */
  async gasPrice(): Promise<{ gas: bigint; amount: bigint }> {
    let raw: string;
    try {
      raw = await this.text('auth/gasprice');
    } catch (e) {
      throw new GasPriceError(`could not read the chain's gas price, so nothing was sent (${(e as Error).message})`);
    }
    let j: { gas?: unknown; price?: unknown } | null = null;
    try {
      j = raw ? JSON.parse(raw) : null;
    } catch {
      // reported below
    }
    const m = /^(\d+)ugnot$/.exec(String(j?.price ?? ''));
    const gas = /^\d+$/.test(String(j?.gas ?? '')) ? BigInt(String(j!.gas)) : 0n;
    if (!m || gas <= 0n) throw new GasPriceError(`the chain's gas price is unreadable (${JSON.stringify(raw.slice(0, 80))}), so nothing was sent`);
    return { gas, amount: BigInt(m[1]!) };
  }

  /**
   * broadcast_tx_sync: returns the tx hash (base64) once CheckTx accepts it.
   * A CheckTx rejection throws TxError or SessionError.
   */
  async broadcastSync(txBase64: string): Promise<string> {
    const r = await this.call<{ error: AbciError | null; log: string; hash: string }>('broadcast_tx_sync', { tx: txBase64 });
    if (r.error) throw chainError(r.error, r.log);
    return r.hash;
  }

  /** The included tx's outcome, or null while it is not (yet) in a block. */
  async getTx(hash: string): Promise<TxOutcome | null> {
    try {
      const r = await this.call<{
        height: string;
        tx_result: { ResponseBase: { Error: AbciError | null; Log: string }; GasUsed?: string };
      }>('tx', { hash: toBase64Hash(hash) });
      const base = r.tx_result.ResponseBase;
      const out: TxOutcome = { height: Number(r.height) };
      if (r.tx_result.GasUsed !== undefined) out.gasUsed = Number(r.tx_result.GasUsed);
      if (base.Error) out.error = chainError(base.Error, base.Log);
      return out;
    } catch (e) {
      if (e instanceof NetError && /could not find tx/i.test(e.message)) return null;
      throw e;
    }
  }

  /**
   * Polls for a tx until it is included. Transient poll failures are
   * ridden out; past the deadline it throws NetError (the tx may still land).
   */
  async waitTx(hash: string, opts: { timeoutMs?: number; pollMs?: number } = {}): Promise<TxOutcome> {
    const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
    const pollMs = opts.pollMs ?? 1000;
    let last = '';
    for (;;) {
      try {
        const out = await this.getTx(hash);
        if (out) return out;
      } catch (e) {
        if (!(e instanceof NetError)) throw e;
        last = `: ${e.message}`;
      }
      if (Date.now() >= deadline) throw new NetError(`tx ${hash} not included in time${last}`);
      await this.sleep(pollMs);
    }
  }
}
