import { describe, expect, it } from 'vitest';
import { MsgCall, PUB_KEY_SECP256K1_TYPE_URL } from '@gnolang/gno-js-client';
import { PubKeySecp256k1, ResponseDeliverTx, Tx, Wallet, type Provider } from '@gnolang/tm2-js-client';
import { WalletError, type AdenaApi } from './adena';
import { chainConfig, requireHub } from './config';
import { GasPriceError, NetError, Rpc, SessionError, TxError, base64ToBytes, bytesToBase64 } from './rpc';
import { meetsPrice } from '../test/feenode';
import {
  AdminSessionError,
  KeyHubSigner,
  SESSION_CREATE_GAS,
  SESSION_REVOKE_GAS,
  SESSION_SPEND_LIMIT,
  SESSION_TTL_S,
  SessionStore,
  createSessionAny,
  createSessionWithAdena,
  newSessionKey,
  sessionCovers,
  sessionSigner,
  sessionTerms,
  signDocMessages,
  signOut,
  UNCONFIRMED_KEEP_S,
  dryRunCall,
} from './session';
import { SIMULATE_GAS } from './fee';

const cfg = chainConfig({ network: 'onyx', hub: 'gno.land/r/tbdev/torchbeat/v1' });
const MASTER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
/** The hub admin the fake node reports unless a test says otherwise. */
const ADMIN = 'g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq';
const nowS = () => Math.floor(Date.now() / 1000);

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    size: () => m.size,
  };
}

interface Session {
  address: string;
  account_number?: string;
  sequence?: string;
  expires_at?: number;
  spend_limit?: string;
  spend_used?: string;
  spend_period?: number;
  allow_paths?: string[];
}

/** A StorageDepositEvent as gnodev encodes it: 1 bytes delta, 2 the deposit as a coin string, 3 the realm. */
function depositEvent(ugnot: number) {
  const str = (field: number, v: string) => [(field << 3) | 2, v.length, ...new TextEncoder().encode(v)];
  return { type_url: '/tm.StorageDepositEvent', value: new Uint8Array([0x08, 0x10, ...str(2, `${ugnot}ugnot`), ...str(3, 'gno.land/r/x')]) };
}

/**
 * A node stub: answers session lookups from `sessions` and account lookups (the master's public key on chain unless
 * `pubKey` is false), simulates at `gasUsed`, prices gas at `price` (or fails the read), records simulations and broadcasts.
 */
function fakeNode(
  opts: {
    sessions?: Session[];
    gasUsed?: bigint;
    txHeight?: number;
    admin?: string;
    pubKey?: boolean;
    price?: { gas: string; price: string } | 'unreadable' | (() => { gas: string; price: string });
    broadcastError?: (n: number) => { error: unknown; log: string } | null;
    /** A simulation's refusal, by the simulated tx (e.g. out of gas under a low gas_wanted). */
    simError?: (tx: Tx) => { error: unknown; log: string } | null;
    /** ugnot each simulation locks as a storage deposit (a StorageDepositEvent). */
    deposit?: number;
    /** The first this many single-session lookups answer "not found" (a node a block behind). */
    lagLookups?: number;
  } = {},
) {
  let height = 100;
  let lag = opts.lagLookups ?? 0;
  const broadcasts: string[] = [];
  const simulated: Tx[] = [];
  const calls: string[] = [];
  const ok = (id: number, result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }));
  const abci = (id: number, data: string | null, error: unknown = null, log = '', value: string | null = null) =>
    ok(id, { response: { ResponseBase: { Error: error, Data: data === null ? null : btoa(data), Log: log }, Value: value } });
  const fetch = (async (_u: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    calls.push(b.method === 'abci_query' ? b.params.path : b.method);
    if (b.method === 'abci_query') {
      const path: string = b.params.path;
      const render = (master: string, s: Session) => ({
        BaseSessionAccount: {
          BaseAccount: { address: s.address, account_number: s.account_number ?? '47', sequence: s.sequence ?? '5', public_key: null },
          master_address: master,
          expires_at: String(s.expires_at ?? nowS() + 86400),
          spend_limit: s.spend_limit ?? SESSION_SPEND_LIMIT,
          spend_used: s.spend_used ?? '',
          spend_period: String(s.spend_period ?? 0),
        },
        allow_paths: s.allow_paths ?? [`vm/exec:${cfg.hubPath}`],
      });
      const m = /^auth\/accounts\/(\w+)\/session\/(\w+)$/.exec(path);
      if (m) {
        const s = lag-- > 0 ? undefined : opts.sessions?.find((x) => x.address === m[2]);
        if (!s) return abci(b.id, null, { '@type': '/std.SessionNotFoundError' }, 'session not found');
        return abci(b.id, JSON.stringify(render(m[1]!, s)));
      }
      const list = /^auth\/accounts\/(\w+)\/sessions$/.exec(path);
      if (list) return abci(b.id, opts.sessions?.length ? JSON.stringify(opts.sessions.map((x) => render(list[1]!, x))) : 'null');
      const acct = /^auth\/accounts\/(\w+)$/.exec(path);
      if (acct) {
        const pub = opts.pubKey === false ? null : { '@type': '/tm.PubKeySecp256k1', value: 'A'.repeat(44) };
        return abci(b.id, JSON.stringify({ BaseAccount: { address: acct[1], account_number: '3', sequence: '9', public_key: pub, coins: '' } }));
      }
      if (path === '.app/simulate') {
        const tx = Tx.decode(base64ToBytes(b.params.data));
        simulated.push(tx);
        const refused = opts.simError?.(tx);
        if (refused) return abci(b.id, null, refused.error, refused.log);
        const events = opts.deposit ? [depositEvent(opts.deposit)] : [];
        const res = ResponseDeliverTx.fromPartial({ gas_used: opts.gasUsed ?? 1_000_000n, gas_wanted: 0n, response_base: { events } });
        return abci(b.id, null, null, '', bytesToBase64(ResponseDeliverTx.encode(res).finish()));
      }
      if (path === 'auth/gasprice') {
        if (opts.price === 'unreadable') return abci(b.id, null);
        return abci(b.id, JSON.stringify((typeof opts.price === 'function' ? opts.price() : opts.price) ?? { gas: '1000', price: '1ugnot' }));
      }
      if (path === 'vm/qeval' && atob(b.params.data) === `${cfg.hubPath}.Admin()`) return abci(b.id, `("${opts.admin ?? ADMIN}" string)`);
      throw new Error(`unexpected query ${path}`);
    }
    if (b.method === 'broadcast_tx_sync') {
      const refused = opts.broadcastError?.(broadcasts.length + 1) ?? null;
      broadcasts.push(b.params.tx);
      if (refused) return ok(b.id, { ...refused, hash: 'h' });
      return ok(b.id, { error: null, log: '', hash: 'h' });
    }
    if (b.method === 'status') return ok(b.id, { node_info: { network: cfg.chainId }, sync_info: { latest_block_height: String(height++) } });
    if (b.method === 'tx') return ok(b.id, { height: String(opts.txHeight ?? 9), tx_result: { ResponseBase: { Error: null, Log: '' } } });
    throw new Error(`unexpected ${b.method}`);
  }) as typeof globalThis.fetch;
  return { rpc: new Rpc(cfg.rpcUrl, { fetch, sleep: async () => {} }), broadcasts, calls, simulated };
}

const sessionOf = (a: string, expiresAt = nowS() + 3600) => ({
  address: a, master: MASTER, accountNumber: '1', sequence: '0', hasPubKey: true, expiresAt,
  spendLimit: SESSION_SPEND_LIMIT, spendUsed: '', spendPeriod: 0, allowPaths: [] as string[],
});

/** Makes rpc's session reads (one address, and the account's list) answer from the addresses `held()` names. */
function holding(rpc: Rpc, held: () => Iterable<string>, expiresAt?: number): Rpc {
  rpc.session = async (_m, a) => ([...held()].includes(a) ? sessionOf(a, expiresAt) : null);
  rpc.sessions = async () => [...held()].map((a) => sessionOf(a, expiresAt));
  return rpc;
}

/** The newest key this browser asked Adena to create for MASTER: the record's own while it is pending, else its last unconfirmed one. */
function askedKey(store: SessionStore): string | undefined {
  const r = store.get(MASTER);
  return r?.unconfirmed?.at(-1)?.address ?? (r?.askedAt !== undefined ? r.address : undefined);
}

/** A fake Adena whose successful requests land: the key the request creates joins `live`. */
function landing<T extends { adena: AdenaApi }>(f: T, store: SessionStore, live: Set<string>): T {
  const doContract = f.adena.DoContract.bind(f.adena);
  f.adena.DoContract = async (p) => {
    const asked = askedKey(store);
    const r = await doContract(p);
    if (r.status === 'success' && asked) live.add(asked);
    return r;
  };
  return f;
}

const hexKey = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('signDocMessages', () => {
  it('drops the zero fields the chain omits, only for create_session', () => {
    const key = new Uint8Array(33).fill(2);
    const zero = signDocMessages([createSessionAny(MASTER, key, { expiresAt: 5, allowPaths: [], spendLimit: '', spendPeriod: 0 })]);
    expect(Object.keys(zero[0] as object).sort()).toEqual(['@type', 'creator', 'expires_at', 'session_key']);
    expect((zero[0] as Record<string, unknown>).expires_at).toBe('5');
    expect((zero[0] as Record<string, unknown>).session_key).toEqual({ '@type': PUB_KEY_SECP256K1_TYPE_URL, value: bytesToBase64(key) });

    const full = signDocMessages([createSessionAny(MASTER, key, { expiresAt: 5, allowPaths: ['vm/exec:a/b'], spendLimit: '9ugnot', spendPeriod: 60 })]);
    expect(full[0]).toMatchObject({ allow_paths: ['vm/exec:a/b'], spend_limit: '9ugnot', spend_period: '60' });

    const call = MsgCall.encode({ caller: MASTER, send: '', max_deposit: '', pkg_path: requireHub(cfg), func: 'Cancel', args: [] }).finish();
    expect(signDocMessages([{ type_url: '/vm.m_call', value: call }])[0]).toEqual({
      '@type': '/vm.m_call',
      caller: MASTER,
      send: '',
      max_deposit: '',
      pkg_path: cfg.hubPath,
      func: 'Cancel',
    });
  });
});

describe('SessionStore', () => {
  it('keeps one record per network and player', () => {
    const st = memStorage();
    const a = new SessionStore(st, 'onyx-1');
    const rec = { master: MASTER, address: 'g1s', privateKey: 'ab', expiresAt: 1, status: 'active' as const };
    a.put(rec);
    expect(a.get(MASTER)).toEqual(rec);
    expect(new SessionStore(st, 'dev').get(MASTER)).toBeNull();
    expect(a.get('g1other')).toBeNull();
    a.remove(MASTER);
    expect(a.get(MASTER)).toBeNull();
  });
});

describe('sessionSigner', () => {
  async function stored(status: 'active' | 'pending', expiresAt = nowS() + 3600) {
    const key = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    store.put({ master: MASTER, address: key.address, privateKey: Buffer.from(key.privateKey).toString('hex'), expiresAt, status });
    return { key, store };
  }

  /** What is kept of a dead play key: enough to revoke it later (tm2 never prunes expired sessions), never its private key. */
  const deadRecord = (key: { address: string; publicKey: Uint8Array }) =>
    expect.objectContaining({ master: MASTER, address: key.address, status: 'dead', privateKey: '', publicKey: Buffer.from(key.publicKey).toString('hex') });

  it('keeps a key that has expired locally as dead (to revoke it at the next sign-in), without asking the chain', async () => {
    const { key, store } = await stored('active', nowS() - 10);
    const n = fakeNode();
    expect(await sessionSigner(n.rpc, cfg, MASTER, store)).toBeNull();
    expect(store.get(MASTER)).toEqual(deadRecord(key));
    expect(n.calls).toEqual([]);
    // A dead key is not tried again.
    expect(await sessionSigner(n.rpc, cfg, MASTER, store)).toBeNull();
    expect(n.calls).toEqual([]);
  });

  it('drops an active key the chain no longer has, keeps a pending one', async () => {
    const a = await stored('active');
    expect(await sessionSigner(fakeNode().rpc, cfg, MASTER, a.store)).toBeNull();
    expect(a.store.get(MASTER)).toBeNull();
    const p = await stored('pending');
    expect(await sessionSigner(fakeNode().rpc, cfg, MASTER, p.store)).toBeNull();
    expect(p.store.get(MASTER)).not.toBeNull();
  });

  it('keeps a session expired on chain or with its spend used up as dead', async () => {
    const e = await stored('active');
    expect(await sessionSigner(fakeNode({ sessions: [{ address: e.key.address, expires_at: nowS() - 1 }] }).rpc, cfg, MASTER, e.store)).toBeNull();
    expect(e.store.get(MASTER)).toEqual(deadRecord(e.key));
    const s = await stored('active');
    const spent = fakeNode({ sessions: [{ address: s.key.address, spend_used: '49000000ugnot' }] });
    expect(await sessionSigner(spent.rpc, cfg, MASTER, s.store)).toBeNull();
    expect(s.store.get(MASTER)).toEqual(deadRecord(s.key));
  });

  it('keeps a session with an empty spend limit as dead: the chain lets it spend nothing (auth/spend.go)', async () => {
    const s = await stored('active');
    expect(await sessionSigner(fakeNode({ sessions: [{ address: s.key.address, spend_limit: '' }] }).rpc, cfg, MASTER, s.store)).toBeNull();
    expect(s.store.get(MASTER)).toEqual(deadRecord(s.key));
  });

  it('activates a pending key the chain has and returns its signer', async () => {
    const { key, store } = await stored('pending');
    const signer = await sessionSigner(fakeNode({ sessions: [{ address: key.address }] }).rpc, cfg, MASTER, store);
    expect(signer?.mode).toBe('session');
    expect(signer?.master).toBe(MASTER);
    expect(store.get(MASTER)?.status).toBe('active');
  });
});

describe('KeyHubSigner in session mode', () => {
  it('signs with the session account number and sequence and names the session', async () => {
    const sess = await newSessionKey();
    const n = fakeNode({ sessions: [{ address: sess.address, account_number: '47', sequence: '5' }], gasUsed: 1_000_000n });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    let signed: { hash: string; raw: string } | undefined;
    const { hash } = await signer.send({ func: 'Commit', args: ['gno.land/r/tbdev/torchbeat/rooms/cellar', 'ab'.repeat(32)] }, (s) => (signed = s));

    expect(n.broadcasts).toHaveLength(1);
    expect(signed).toEqual({ hash, raw: n.broadcasts[0] });
    const tx = Tx.decode(base64ToBytes(n.broadcasts[0]!));
    const msg = MsgCall.decode(tx.messages[0]!.value);
    expect(msg).toMatchObject({ caller: MASTER, pkg_path: cfg.hubPath, func: 'Commit' });
    expect(tx.fee).toEqual({ gas_wanted: 1_300_000n, gas_fee: '1300ugnot' }); // simulated gas x 1.3 at 1ugnot/1000
    const sig = tx.signatures[0]!;
    expect(sig.session_addr).toBe(sess.address);
    expect(PubKeySecp256k1.decode(sig.pub_key!.value).key).toEqual(sess.publicKey);

    // The signature is over the sign doc with the SESSION account's number and sequence.
    const w = await Wallet.fromPrivateKey(sess.privateKey);
    w.connect({ getStatus: async () => ({ node_info: { network: cfg.chainId } }) } as unknown as Provider);
    const resign = (sequence: string) =>
      w.signTransaction({ ...tx, signatures: [] }, signDocMessages, { accountNumber: '47', sequence }).then((t) => t.signatures[0]!.signature);
    expect(await resign('5')).toEqual(sig.signature);
    expect(await resign('4')).not.toEqual(sig.signature);
  });

  /** The signature a session key gives tx at a sequence (secp256k1 signing is deterministic). */
  async function sigAt(key: Uint8Array, txB64: string, sequence: string) {
    const tx = Tx.decode(base64ToBytes(txB64));
    const w = await Wallet.fromPrivateKey(key);
    w.connect({ getStatus: async () => ({ node_info: { network: cfg.chainId } }) } as unknown as Provider);
    const resigned = await w.signTransaction({ ...tx, signatures: [] }, signDocMessages, { accountNumber: '47', sequence });
    return { mine: tx.signatures[0]!.signature, at: resigned.signatures[0]!.signature };
  }

  it('waits out a node a block behind that does not show a new play key yet', async () => {
    const sess = await newSessionKey();
    const n = fakeNode({ sessions: [{ address: sess.address }], lagLookups: 2 });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true, sleep: async () => {} });
    await signer.send({ pkg: cfg.descentPath!, func: 'Start', args: [] });
    expect(n.broadcasts).toHaveLength(1);
  });

  it('still calls a key the chain never shows unknown, after a few looks', async () => {
    const sess = await newSessionKey();
    const n = fakeNode({ sessions: [] });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true, sleep: async () => {} });
    await expect(signer.send({ pkg: cfg.descentPath!, func: 'Start', args: [] })).rejects.toThrow('unknown session');
    expect(n.calls.filter((c) => /\/session\//.test(c)).length).toBeGreaterThan(1);
    expect(n.broadcasts).toHaveLength(0);
  });

  it('calls the realm a call names (the descent, the tavern), else the hub', async () => {
    const sess = await newSessionKey();
    const n = fakeNode({ sessions: [{ address: sess.address }] });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await signer.send({ pkg: cfg.descentPath!, func: 'Start', args: [] });
    const msg = MsgCall.decode(Tx.decode(base64ToBytes(n.broadcasts[0]!)).messages[0]!.value);
    expect(msg).toMatchObject({ caller: MASTER, pkg_path: 'gno.land/r/tbdev/torchbeat/descent', func: 'Start', args: [] });
  });

  it('gives two calls in a row consecutive sequences while the chain still reports the first', async () => {
    const sess = await newSessionKey();
    const n = fakeNode({ sessions: [{ address: sess.address, account_number: '47', sequence: '5' }] });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    // A tavern post while a descent commit is on its way: both sign with the one session account.
    await Promise.all([
      signer.send({ pkg: cfg.descentPath!, func: 'Commit', args: ['ab'.repeat(32)] }),
      signer.send({ pkg: 'gno.land/r/tbother/tavern/v2', func: 'Post', args: ['hi'] }),
    ]);
    expect(n.broadcasts).toHaveLength(2);
    const first = await sigAt(sess.privateKey, n.broadcasts[0]!, '5');
    const second = await sigAt(sess.privateKey, n.broadcasts[1]!, '6');
    expect(first.mine).toEqual(first.at);
    expect(second.mine).toEqual(second.at);
  });

  it('reports a broadcast refused for its sequence as a network error, then signs from the chain again', async () => {
    const sess = await newSessionKey();
    const wrongSeq = { error: { '@type': '/std.UnauthorizedError' }, log: 'signature verification failed; verify correct account, sequence, and chain-id' };
    const n = fakeNode({ sessions: [{ address: sess.address, sequence: '5' }], broadcastError: (i) => (i === 2 ? wrongSeq : null) });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await signer.send({ func: 'Commit', args: ['r', 'ab'.repeat(32)] }); // seq 5
    const refused = await signer.send({ func: 'Commit', args: ['r', 'cd'.repeat(32)] }).catch((e: unknown) => e); // seq 6, refused
    expect(refused).toBeInstanceOf(NetError);
    expect(refused).not.toBeInstanceOf(TxError);
    await signer.send({ func: 'Commit', args: ['r', 'ef'.repeat(32)] }); // the chain's 5 again
    const third = await sigAt(sess.privateKey, n.broadcasts[2]!, '5');
    expect(third.mine).toEqual(third.at);
  });

  it('simulates under the full simulation gas, so a call that outgrows the fixed fee table is still priced and signed', async () => {
    const sess = await newSessionKey();
    // Commit measured 9.48M on a fresh gnodev and grows with the realm's data: here it needs 12M.
    const n = fakeNode({
      sessions: [{ address: sess.address }],
      gasUsed: 12_000_000n,
      simError: (tx) => (tx.fee!.gas_wanted < 12_000_000n ? { error: { '@type': '/std.OutOfGasError' }, log: 'out of gas' } : null),
    });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await signer.send({ func: 'Commit', args: ['r', 'h'] });
    expect(n.simulated[0]!.fee!.gas_wanted).toBe(BigInt(SIMULATE_GAS));
    expect(n.broadcasts).toHaveLength(1);
    expect(Tx.decode(base64ToBytes(n.broadcasts[0]!)).fee!.gas_wanted).toBe(15_600_000n); // 12M x1.3
    // The dry run the queue uses is simulated the same way.
    expect(await dryRunCall(n.rpc, cfg, MASTER, { func: 'Reveal', args: ['r', '22', '0', 's'] })).toBe('');
    expect(n.simulated.at(-1)!.fee!.gas_wanted).toBe(BigInt(SIMULATE_GAS));
  });

  it('re-prices once at the live gas price when the node refuses the fee, and sends that one call again', async () => {
    const sess = await newSessionKey();
    let price = '1ugnot';
    const fee = { error: { '@type': '/std.InsufficientFeeError' }, log: 'insufficient fees; got: 1300ugnot required: 2600ugnot as block gas price' };
    const n = fakeNode({
      sessions: [{ address: sess.address, sequence: '5' }],
      price: () => ({ gas: '1000', price }),
      broadcastError: (i) => (i === 1 ? ((price = '2ugnot'), fee) : null),
    });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    const signed: string[] = [];
    const { hash } = await signer.send({ func: 'Commit', args: ['r', 'h'] }, (x) => void signed.push(x.hash));
    expect(n.broadcasts).toHaveLength(2);
    const [first, second] = n.broadcasts.map((b) => Tx.decode(base64ToBytes(b)));
    expect(first!.fee!.gas_fee).toBe('1300ugnot');
    expect(second!.fee!.gas_fee).toBe('2600ugnot');
    const sig = await sigAt(sess.privateKey, n.broadcasts[1]!, '5'); // same sequence: the first never entered the mempool
    expect(sig.mine).toEqual(sig.at);
    expect(signed).toHaveLength(2);
    expect(hash).toBe(signed[1]);

    // Refused again: the refusal is thrown, never a third try.
    const m = fakeNode({ sessions: [{ address: sess.address }], broadcastError: () => fee });
    const again = new KeyHubSigner({ rpc: m.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await expect(again.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toMatchObject({ code: 'std.InsufficientFeeError' });
    expect(m.broadcasts).toHaveLength(2);
  });

  it('reports a fee over the allowance left as a session error before broadcasting, so the queue falls back', async () => {
    const sess = await newSessionKey();
    // Simulated 1M gas prices at 1300ugnot; 1000ugnot of limit leaves too little.
    const n = fakeNode({ sessions: [{ address: sess.address, spend_limit: '1000ugnot' }] });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    const signed: string[] = [];
    const e = await signer.send({ func: 'Commit', args: ['r', 'h'] }, (x) => void signed.push(x.hash)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SessionError);
    expect(String((e as Error).message)).toMatch(/spend limit exceeded/);
    expect(n.broadcasts).toEqual([]);
    expect(signed).toEqual([]);

    // Spend already used counts: 2000 - 800 leaves 1200, still short of 1300.
    const used = fakeNode({ sessions: [{ address: sess.address, spend_limit: '2000ugnot', spend_used: '800ugnot' }] });
    const s2 = new KeyHubSigner({ rpc: used.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await expect(s2.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toBeInstanceOf(SessionError);
    expect(used.broadcasts).toEqual([]);

    // Exactly the fee left: sent.
    const exact = fakeNode({ sessions: [{ address: sess.address, spend_limit: '2000ugnot', spend_used: '700ugnot' }] });
    const s3 = new KeyHubSigner({ rpc: exact.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await s3.send({ func: 'Commit', args: ['r', 'h'] });
    expect(exact.broadcasts).toHaveLength(1);

    // A limit that renews each period is left to the chain: the read does not say when the period started.
    const periodic = fakeNode({ sessions: [{ address: sess.address, spend_limit: '1000ugnot', spend_used: '1000ugnot', spend_period: 3600 }] });
    const s4 = new KeyHubSigner({ rpc: periodic.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await s4.send({ func: 'Commit', args: ['r', 'h'] });
    expect(periodic.broadcasts).toHaveLength(1);
  });

  it('counts the storage deposit the simulation locks with the fee, so a tx that would fail after inclusion is not sent', async () => {
    const sess = await newSessionKey();
    // Fee 1300ugnot fits 2000ugnot; fee + a 760700ugnot deposit does not.
    const n = fakeNode({ sessions: [{ address: sess.address, spend_limit: '2000ugnot' }], deposit: 760_700 });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await expect(signer.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toThrow(/spend limit exceeded.*deposit/);
    expect(n.broadcasts).toEqual([]);

    // Exactly fee + deposit left: sent.
    const exact = fakeNode({ sessions: [{ address: sess.address, spend_limit: '762000ugnot' }], deposit: 760_700 });
    const s2 = new KeyHubSigner({ rpc: exact.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await s2.send({ func: 'Commit', args: ['r', 'h'] });
    expect(exact.broadcasts).toHaveLength(1);
  });

  it('re-checks the allowance at the new price when the node refuses the fee', async () => {
    const sess = await newSessionKey();
    let price = '1ugnot';
    const fee = { error: { '@type': '/std.InsufficientFeeError' }, log: 'insufficient fees; got: 1300ugnot required: 2600ugnot as block gas price' };
    const n = fakeNode({
      sessions: [{ address: sess.address, spend_limit: '2000ugnot' }],
      price: () => ({ gas: '1000', price }),
      broadcastError: (i) => (i === 1 ? ((price = '2ugnot'), fee) : null),
    });
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await expect(signer.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toThrow(/spend limit exceeded/);
    expect(n.broadcasts).toHaveLength(1); // the 2600ugnot re-price is never sent
  });

  it('does not check an allowance in direct mode', async () => {
    const key = await newSessionKey();
    const n = fakeNode();
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: key.privateKey, session: false });
    await signer.send({ func: 'Commit', args: ['r', 'h'] });
    expect(n.broadcasts).toHaveLength(1);
  });

  it('reports a missing session as a session error before signing', async () => {
    const sess = await newSessionKey();
    const n = fakeNode();
    const signer = new KeyHubSigner({ rpc: n.rpc, cfg, master: MASTER, privateKey: sess.privateKey, session: true });
    await expect(signer.send({ func: 'Commit', args: ['x', 'y'] })).rejects.toMatchObject({ name: 'SessionError' });
    expect(n.broadcasts).toEqual([]);
  });
});

describe('allowed paths', () => {
  const local = chainConfig({ network: 'local' });
  const all = ['vm/exec:gno.land/r/tbdev/torchbeat/v1', 'vm/exec:gno.land/r/tbdev/torchbeat/descent', 'vm/exec:gno.land/r/tbother/tavern/v2'];

  it('allows the hub, the descent and the tavern, leaving out what the build has not set', () => {
    expect(sessionTerms(local).allowPaths).toEqual(all);
    expect(sessionTerms(cfg).allowPaths).toEqual(all.slice(0, 2)); // Onyx with a hub and no VITE_TB_TAVERN
  });

  it('covers a build only when every path it needs is allowed', () => {
    expect(sessionCovers(local, all)).toBe(true);
    expect(sessionCovers(local, [...all].reverse())).toBe(true);
    expect(sessionCovers(local, all.slice(0, 2))).toBe(false); // no tavern
    expect(sessionCovers(local, [all[0]!])).toBe(false); // a play key from before the descent
    expect(sessionCovers(cfg, all.slice(0, 2))).toBe(true); // this build has no tavern to need
    expect(sessionCovers(local, [])).toBe(false);
  });

  it('hands out the allowed paths the chain holds for the stored session', async () => {
    const key = await newSessionKey();
    const store = new SessionStore(memStorage(), local.chainId);
    store.put({ master: MASTER, address: key.address, privateKey: Buffer.from(key.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' });
    const old = await sessionSigner(fakeNode({ sessions: [{ address: key.address, allow_paths: [all[0]!] }] }).rpc, local, MASTER, store);
    expect(old?.allowPaths).toEqual([all[0]]);
    expect(sessionCovers(local, old!.allowPaths)).toBe(false);
    const wide = await sessionSigner(fakeNode({ sessions: [{ address: key.address, allow_paths: all }] }).rpc, local, MASTER, store);
    expect(sessionCovers(local, wide!.allowPaths)).toBe(true);
  });
});

describe('createSessionWithAdena', () => {
  function fakeAdena(reply: Record<string, unknown>) {
    const requests: Parameters<AdenaApi['DoContract']>[0][] = [];
    const adena = {
      DoContract: async (p: Parameters<AdenaApi['DoContract']>[0]) => {
        requests.push(p);
        return reply;
      },
    } as unknown as AdenaApi;
    return { adena, requests };
  }

  it('asks Adena for one create_session scoped to the hub and stores the key', async () => {
    const store = new SessionStore(memStorage(), cfg.chainId);
    const { adena, requests } = fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } });
    const statusAtRequest: (string | undefined)[] = [];
    const doContract = adena.DoContract.bind(adena);
    adena.DoContract = (p) => (statusAtRequest.push(store.get(MASTER)?.status), doContract(p));
    // The node has whatever session was just created.
    const { rpc } = fakeNode();
    holding(rpc, () => [store.get(MASTER)?.address ?? ''].filter((a) => a && store.get(MASTER)?.status !== undefined && statusAtRequest.length > 0), nowS() + SESSION_TTL_S);
    const before = nowS();
    const signer = await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
    const created = store.get(MASTER)!.address;
    expect(statusAtRequest).toEqual(['pending']); // stored before Adena was asked

    expect(requests).toHaveLength(1);
    const [msg] = requests[0]!.messages;
    expect(msg!.type).toBe('/auth.m_create_session');
    const v = msg!.value as Record<string, unknown>;
    expect(v.creator).toBe(MASTER);
    expect(v.allow_paths).toEqual([`vm/exec:${cfg.hubPath}`, `vm/exec:${cfg.descentPath}`]);
    expect(v.spend_limit).toBe('50000000ugnot');
    expect(v.spend_period).toBe('0');
    expect(Number(v.expires_at) - before).toBeGreaterThanOrEqual(SESSION_TTL_S);
    expect(Number(v.expires_at) - before).toBeLessThan(SESSION_TTL_S + 5);
    const key = v.session_key as { type_url: string; value: string };
    expect(key.type_url).toBe('/tm.PubKeySecp256k1');
    const pub = PubKeySecp256k1.decode(base64ToBytes(key.value)).key;
    expect(pub).toHaveLength(33);
    expect(await signer.address()).toBe(created);
    expect(store.get(MASTER)).toMatchObject({ status: 'active', address: created });
  });

  it('revokes the play key it replaces in the same approval, when the chain still has it (M6)', async () => {
    const old = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    const oldRec = { master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' as const };
    store.put(oldRec);
    const live = new Set([old.address]);
    const { adena, requests } = landing(fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } }), store, live);
    const { rpc } = fakeNode();
    holding(rpc, () => live);
    await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
    const msgs = requests[0]!.messages;
    // Revoke first: an account at tm2's 16-session cap can still renew.
    expect(msgs.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_create_session']);
    const revoked = (msgs[0]!.value as { session_key: { value: string } }).session_key.value;
    expect(PubKeySecp256k1.decode(base64ToBytes(revoked)).key).toEqual(old.publicKey);

    // A key the chain no longer has (expired, revoked) is not named: revoking it would fail the whole tx.
    const dead = await newSessionKey();
    const store2 = new SessionStore(memStorage(), cfg.chainId);
    store2.put({ ...oldRec, address: dead.address, privateKey: Buffer.from(dead.privateKey).toString('hex') });
    const live2 = new Set<string>();
    landing({ adena }, store2, live2);
    holding(rpc, () => live2);
    await createSessionWithAdena(adena, rpc, cfg, MASTER, store2, { pollMs: 1, timeoutMs: 1000 });
    expect(requests[1]!.messages.map((m) => m.type)).toEqual(['/auth.m_create_session']);
  });

  it('revokes a dead play key kept from an earlier visit, by its public key (S1)', async () => {
    const old = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    store.put({ master: MASTER, address: old.address, privateKey: '', publicKey: Buffer.from(old.publicKey).toString('hex'), expiresAt: nowS() - 86400, status: 'dead' });
    const live = new Set([old.address]);
    const { adena, requests } = landing(fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } }), store, live);
    const { rpc } = fakeNode();
    holding(rpc, () => live);
    await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
    const msgs = requests[0]!.messages;
    expect(msgs.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_create_session']);
    expect(PubKeySecp256k1.decode(base64ToBytes((msgs[0]!.value as { session_key: { value: string } }).session_key.value)).key).toEqual(old.publicKey);
    expect(store.get(MASTER)).toMatchObject({ status: 'active' });
  });

  it('keeps the key it replaces, and the new one beside it, until the chain shows the new one, so a renewal lost in the network still revokes it next time', async () => {
    const old = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    const oldRec = { master: MASTER, address: old.address, privateKey: '', publicKey: Buffer.from(old.publicKey).toString('hex'), expiresAt: 1, status: 'dead' as const };
    store.put(oldRec);
    const { adena, requests } = fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } });
    const { rpc } = fakeNode({ sessions: [{ address: old.address, expires_at: 1 }] });
    rpc.waitTx = async () => {
      throw new NetError('tx not included in time');
    };
    await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1 })).rejects.toBeInstanceOf(NetError);
    // The old key stays the stored one; the new key waits beside it, with its private key, until the chain shows it.
    expect(store.get(MASTER)).toMatchObject({ ...oldRec, unconfirmed: [expect.objectContaining({ status: 'pending', askedAt: expect.any(Number) })] });
    expect(store.get(MASTER)!.unconfirmed![0]!.privateKey).toMatch(/^[0-9a-f]{64}$/);
    // The renewal never landed; the next one still revokes the old key (the pending key is not on chain: not named).
    await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1 })).rejects.toBeInstanceOf(NetError);
    expect(requests[1]!.messages.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_create_session']);
    expect(PubKeySecp256k1.decode(base64ToBytes((requests[1]!.messages[0]!.value as { session_key: { value: string } }).session_key.value)).key).toEqual(old.publicKey);
  });

  it('keeps the old play key when the new one is declined', async () => {
    const old = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    const oldRec = { master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' as const };
    store.put(oldRec);
    const { adena } = fakeAdena({ code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected' });
    const { rpc } = fakeNode({ sessions: [{ address: old.address }] });
    await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1 })).rejects.toMatchObject({ name: 'WalletError' });
    expect(store.get(MASTER)).toMatchObject(oldRec);
    expect(store.get(MASTER)!.unconfirmed).toHaveLength(1);
  });

  describe('when Adena refuses a renewal that bundles revokes (F1)', () => {
    const OK = { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } };
    /** Adena answering each DoContract in turn with the next reply. */
    function scriptedAdena(...replies: Record<string, unknown>[]) {
      const requests: Parameters<AdenaApi['DoContract']>[0][] = [];
      const adena = {
        DoContract: async (p: Parameters<AdenaApi['DoContract']>[0]) => (requests.push(p), replies[Math.min(requests.length, replies.length) - 1]!),
      } as unknown as AdenaApi;
      return { adena, requests };
    }
    async function renewing() {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      const oldRec = { master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' as const };
      store.put(oldRec);
      const { rpc } = fakeNode();
      // A key is on chain once a successful DoContract created it (landing).
      const live = new Set([old.address]);
      holding(rpc, () => live);
      return { old, oldRec, store, rpc, live };
    }
    const types = (r: Parameters<AdenaApi['DoContract']>[0]) => r.messages.map((m) => m.type);

    it.each([
      ['an unknown message type', { code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported message', data: {} }],
      ['a CheckTx refusal', { code: 4001, status: 'failure', type: 'TRANSACTION_FAILED', message: 'failed', data: { hash: 'cd'.repeat(32), error: 'UnauthorizedError: unauthorized', log: 'unknown msg' } }],
    ])('retries once with the create alone after %s, and keeps the old key for a later revoke', async (_what, refusal) => {
      const { old, store, rpc, live } = await renewing();
      const { adena, requests } = landing(scriptedAdena(refusal, OK, OK), store, live);
      const signer = await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(requests.map(types)).toEqual([
        ['/auth.m_revoke_session', '/auth.m_create_session'],
        ['/auth.m_create_session'],
      ]);
      const rec = store.get(MASTER)!;
      expect(rec).toMatchObject({ status: 'active', address: await signer.address() });
      // The old key is still on chain: kept as a dead record (no private key) to revoke later.
      expect(rec.unrevoked).toEqual([expect.objectContaining({ address: old.address, privateKey: '', status: 'dead' })]);

      // The next renewal names it again.
      await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(types(requests[2]!)).toEqual(['/auth.m_revoke_session', '/auth.m_revoke_session', '/auth.m_create_session']);
      const named = requests[2]!.messages.slice(0, 2).map((m) => PubKeySecp256k1.decode(base64ToBytes((m.value as { session_key: { value: string } }).session_key.value)).key);
      expect(named).toContainEqual(old.publicKey);
      expect(store.get(MASTER)!.unrevoked).toBeUndefined(); // revoked with it
    });

    it('asks the chain before reporting a create-only retry whose tx result reads as failed', async () => {
      const refusal = { code: 4001, status: 'failure', type: 'TRANSACTION_FAILED', message: 'failed', data: { hash: 'cd'.repeat(32), error: 'UnauthorizedError: unauthorized', log: 'unknown msg' } };
      // The key is listed: the create landed, whatever the result read says.
      const landed = await renewing();
      const a = landing(scriptedAdena(refusal, OK), landed.store, landed.live);
      landed.rpc.waitTx = async () => ({ height: 9, error: new TxError('std.InternalError', false) });
      const signer = await createSessionWithAdena(a.adena, landed.rpc, cfg, MASTER, landed.store, { pollMs: 1, timeoutMs: 1000 });
      expect(a.requests).toHaveLength(2);
      expect(landed.store.get(MASTER)).toMatchObject({ status: 'active', address: await signer.address() });

      // Not listed: the failure stands.
      const lost = await renewing();
      const b = scriptedAdena(refusal, OK);
      lost.rpc.waitTx = async () => ({ height: 9, error: new TxError('std.InternalError', false) });
      await expect(createSessionWithAdena(b.adena, lost.rpc, cfg, MASTER, lost.store, { pollMs: 1, timeoutMs: 1000 })).rejects.toMatchObject({ code: 'std.InternalError' });
    });

    it('does not retry when the player rejected the popup, and keeps the old key', async () => {
      const { oldRec, store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena({ code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected', data: {} }, OK);
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1 })).rejects.toMatchObject({ kind: 'cancelled' });
      expect(requests).toHaveLength(1);
      expect(store.get(MASTER)).toMatchObject(oldRec);
    });

    it.each([
      ['locked', { code: 2000, status: 'failure', type: 'WALLET_LOCKED', message: 'locked', data: {} }],
      ['busy', { code: 1001, status: 'failure', type: 'UNRESOLVED_TRANSACTION_EXISTS', message: 'busy', data: {} }],
    ])('does not retry when the wallet is %s (the create alone would fail the same way)', async (_kind, refusal) => {
      const { oldRec, store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena(refusal, OK);
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1 })).rejects.toBeInstanceOf(WalletError);
      expect(requests).toHaveLength(1);
      expect(store.get(MASTER)).toMatchObject(oldRec);
    });

    it('does not retry on a network error', async () => {
      const { store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena({ code: 0, status: 'failure', type: 'NETWORK_TIMEOUT', message: 'timeout', data: {} }, OK);
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1 })).rejects.toBeInstanceOf(NetError);
      expect(requests).toHaveLength(1);
    });

    it('keeps the old key when the player rejects the create-only retry', async () => {
      const { oldRec, store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena(
        { code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported', data: {} },
        { code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected', data: {} },
      );
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1 })).rejects.toMatchObject({ kind: 'cancelled' });
      expect(requests).toHaveLength(2);
      expect(store.get(MASTER)).toMatchObject(oldRec);
      expect(store.get(MASTER)!.unconfirmed).toHaveLength(1); // one new key, asked twice
    });

    it('sign-out revokes the kept old keys with the current one', async () => {
      const { old, store, rpc, live } = await renewing();
      const { adena, requests } = landing(scriptedAdena({ code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported', data: {} }, OK, OK), store, live);
      await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(await signOut(adena, rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 })).toBe('revoked');
      expect(types(requests[2]!)).toEqual(['/auth.m_revoke_session', '/auth.m_revoke_session']);
      expect(requests[2]!.messages.map((m) => PubKeySecp256k1.decode(base64ToBytes((m.value as { session_key: { value: string } }).session_key.value)).key)).toContainEqual(old.publicKey);
    });
  });

  describe('when Adena reports a failure for a renewal the chain took (onyx-1, 2026-11-27)', () => {
    const REJECTED = { code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'The transaction has been rejected by the user.', data: {} };
    const OK = { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } };
    const opts = { pollMs: 1, timeoutMs: 1000 };
    const revoked = (r: Parameters<AdenaApi['DoContract']>[0]) =>
      r.messages.filter((m) => m.type === '/auth.m_revoke_session').map((m) => hexKey(PubKeySecp256k1.decode(base64ToBytes((m.value as { session_key: { value: string } }).session_key.value)).key));

    async function renewal() {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      const oldRec = { master: MASTER, address: old.address, privateKey: hexKey(old.privateKey), expiresAt: nowS() + 3600, status: 'active' as const };
      store.put(oldRec);
      const live = new Set([old.address]);
      const rpc = holding(fakeNode().rpc, () => live);
      const requests: Parameters<AdenaApi['DoContract']>[0][] = [];
      /** Adena answering each request in turn: `land` broadcasts it first (the bundle revokes the old key and creates the new one). */
      const adena = (...script: { land: boolean; reply: Record<string, unknown> }[]) =>
        ({
          DoContract: async (p: Parameters<AdenaApi['DoContract']>[0]) => {
            const step = script[requests.length] ?? { land: true, reply: OK };
            requests.push(p);
            if (step.land) {
              if (revoked(p).includes(hexKey(old.publicKey))) live.delete(old.address);
              live.add(askedKey(store)!);
            }
            return step.reply;
          },
        }) as unknown as AdenaApi;
      return { old, oldRec, store, live, rpc, requests, adena };
    }

    it.each([
      ['TRANSACTION_REJECTED', REJECTED],
      ['NETWORK_TIMEOUT', { code: 4001, status: 'failure', type: 'NETWORK_TIMEOUT', message: 'timeout', data: {} }],
      ['a bundle refusal (no fallback when the bundle landed)', { code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported', data: {} }],
    ])('ends in success with no second create when Adena answered %s for a bundle it broadcast', async (_what, reply) => {
      const t = await renewal();
      const signer = await createSessionWithAdena(t.adena({ land: true, reply }), t.rpc, cfg, MASTER, t.store, opts);
      expect(t.requests).toHaveLength(1);
      const rec = t.store.get(MASTER)!;
      expect(rec).toMatchObject({ status: 'active', address: await signer.address() });
      expect(rec.askedAt).toBeUndefined();
      expect(rec.unconfirmed).toBeUndefined();
      expect(rec.unrevoked).toBeUndefined();
      expect([...t.live]).toEqual([rec.address]);
    });

    it('reports a cancel when nothing landed, keeping the old key in use and the new one aside', async () => {
      const t = await renewal();
      await expect(createSessionWithAdena(t.adena({ land: false, reply: REJECTED }), t.rpc, cfg, MASTER, t.store, opts)).rejects.toMatchObject({ kind: 'cancelled' });
      expect(t.requests).toHaveLength(1);
      const rec = t.store.get(MASTER)!;
      expect(rec).toMatchObject(t.oldRec);
      expect(rec.unconfirmed).toEqual([expect.objectContaining({ status: 'pending', privateKey: expect.stringMatching(/^[0-9a-f]{64}$/) })]);
      expect((await sessionSigner(t.rpc, cfg, MASTER, t.store))!.master).toBe(MASTER); // the old key still signs
      expect(await (await sessionSigner(t.rpc, cfg, MASTER, t.store))!.address()).toBe(t.old.address);
    });

    it('adopts a key whose bundle landed after the check gave up: the old key is gone, the new one becomes the play key', async () => {
      const t = await renewal();
      await expect(createSessionWithAdena(t.adena({ land: false, reply: REJECTED }), t.rpc, cfg, MASTER, t.store, opts)).rejects.toMatchObject({ kind: 'cancelled' });
      const late = t.store.get(MASTER)!.unconfirmed![0]!;
      t.live.delete(t.old.address);
      t.live.add(late.address); // the tx lands a block later
      const signer = await sessionSigner(t.rpc, cfg, MASTER, t.store);
      expect(await signer!.address()).toBe(late.address);
      const rec = t.store.get(MASTER)!;
      expect(rec).toMatchObject({ address: late.address, status: 'active', privateKey: late.privateKey });
      expect(rec.unconfirmed).toBeUndefined();
    });

    it('revokes an orphan this browser made at the next renewal, and never a session it did not make', async () => {
      const t = await renewal();
      await expect(createSessionWithAdena(t.adena({ land: false, reply: REJECTED }), t.rpc, cfg, MASTER, t.store, opts)).rejects.toMatchObject({ kind: 'cancelled' });
      const orphan = t.store.get(MASTER)!.unconfirmed![0]!;
      const orphanPub = hexKey(await (await Wallet.fromPrivateKey(Buffer.from(orphan.privateKey, 'hex'))).getSigner().getPublicKey());
      const foreign = await newSessionKey(); // another device's play key on the same account
      t.live.add(orphan.address); // its create landed late, while the old key stayed
      t.live.add(foreign.address);
      // Sign-in keeps the stored key while it works: the orphan is not adopted.
      expect(await (await sessionSigner(t.rpc, cfg, MASTER, t.store))!.address()).toBe(t.old.address);
      // The next renewal revokes the old key and the orphan with the create, and leaves the other device's key alone.
      await createSessionWithAdena(t.adena(), t.rpc, cfg, MASTER, t.store, opts);
      const bundle = t.requests[1]!;
      expect(bundle.messages.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_revoke_session', '/auth.m_create_session']);
      expect(revoked(bundle).sort()).toEqual([hexKey(t.old.publicKey), orphanPub].sort());
      expect(revoked(bundle)).not.toContain(hexKey(foreign.publicKey));
      expect(t.store.get(MASTER)).toMatchObject({ status: 'active' });
      expect(t.store.get(MASTER)!.unconfirmed).toBeUndefined();
    });

    it('stops keeping a key the chain never showed once UNCONFIRMED_KEEP_S has passed', async () => {
      const t = await renewal();
      const stale = await newSessionKey();
      t.store.put({ ...t.oldRec, unconfirmed: [{ master: MASTER, address: stale.address, privateKey: hexKey(stale.privateKey), expiresAt: nowS() + 3600, status: 'pending', askedAt: nowS() - UNCONFIRMED_KEEP_S - 1 }] });
      await createSessionWithAdena(t.adena(), t.rpc, cfg, MASTER, t.store, opts);
      expect(t.store.get(MASTER)!.unconfirmed).toBeUndefined();
    });
  });

  describe('gas and fee (Adena is never left to guess them)', () => {
    const OK = { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } };
    /** The node shows each key once a request created it. */
    function holds(node: ReturnType<typeof fakeNode>, store: SessionStore, live = new Set<string>()) {
      // The node shows the stored keys and any key a request was made for (the fee tests do not need it to land first).
      holding(node.rpc, () => [...live, ...[store.get(MASTER)?.address, askedKey(store)].filter((a): a is string => !!a)]);
      return node;
    }

    it('a first create (no public key on chain to simulate with) carries the create budget at the live price', async () => {
      const store = new SessionStore(memStorage(), cfg.chainId);
      const { adena, requests } = fakeAdena(OK);
      const node = holds(fakeNode({ pubKey: false, price: { gas: '1000', price: '3ugnot' } }), store);
      await createSessionWithAdena(adena, node.rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(node.simulated).toHaveLength(0);
      expect(requests[0]).toMatchObject({ gasWanted: SESSION_CREATE_GAS, gasFee: (SESSION_CREATE_GAS * 3) / 1000 });
      expect(meetsPrice(requests[0]!, 1000n, 3n)).toBe(true);
      // Measured on gnodev: a create used 1.37M gas, a revoke alone 0.94M; each budget is over twice that.
      expect(SESSION_CREATE_GAS).toBeGreaterThanOrEqual(2 * 1_367_340);
      expect(SESSION_REVOKE_GAS).toBeGreaterThanOrEqual(2 * 935_798);
    });

    it('a renewal simulates the exact revoke + create and asks its gas x1.3, priced live and rounded up', async () => {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      store.put({ master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' });
      const { adena, requests } = fakeAdena(OK);
      const node = holds(fakeNode({ gasUsed: 1_674_250n }), store, new Set([old.address]));
      await createSessionWithAdena(adena, node.rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(node.simulated).toHaveLength(1);
      expect(node.simulated[0]!.messages.map((m) => m.type_url)).toEqual(['/auth.m_revoke_session', '/auth.m_create_session']);
      // 1_674_250 x 1.3 = 2_176_525 gas; 2176.525 ugnot rounds up to 2177.
      expect(requests[0]).toMatchObject({ gasWanted: 2_176_525, gasFee: 2177 });
      expect(meetsPrice(requests[0]!)).toBe(true);
    });

    it('a renewal with revokes, unsimulated, carries a budget for every message', async () => {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      store.put({ master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' });
      const { adena, requests } = fakeAdena(OK);
      const node = holds(fakeNode({ pubKey: false }), store, new Set([old.address]));
      await createSessionWithAdena(adena, node.rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(requests[0]).toMatchObject({ gasWanted: SESSION_REVOKE_GAS + SESSION_CREATE_GAS, gasFee: (SESSION_REVOKE_GAS + SESSION_CREATE_GAS) / 1000 });
    });

    it('sign-out sends its revoke with gas and a fee at the live price', async () => {
      const store = new SessionStore(memStorage(), cfg.chainId);
      const key = await newSessionKey();
      store.put({ master: MASTER, address: key.address, privateKey: Buffer.from(key.privateKey).toString('hex'), expiresAt: nowS() + 99, status: 'active' });
      const { adena, requests } = fakeAdena(OK);
      expect(await signOut(adena, fakeNode({ gasUsed: 935_798n, sessions: [{ address: key.address }] }).rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 })).toBe('revoked');
      expect(requests[0]).toMatchObject({ gasWanted: 1_216_538, gasFee: 1217 });
      const fresh = fakeAdena(OK);
      store.put({ master: MASTER, address: key.address, privateKey: Buffer.from(key.privateKey).toString('hex'), expiresAt: nowS() + 99, status: 'active' });
      await signOut(fresh.adena, fakeNode({ pubKey: false, sessions: [{ address: key.address }] }).rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 });
      expect(fresh.requests[0]).toMatchObject({ gasWanted: SESSION_REVOKE_GAS, gasFee: SESSION_REVOKE_GAS / 1000 });
    });

    it('fails clearly when the gas price cannot be read: Adena is not asked and the old key is kept', async () => {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      const oldRec = { master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' as const };
      store.put(oldRec);
      const { adena, requests } = fakeAdena(OK);
      const node = holds(fakeNode({ price: 'unreadable' }), store, new Set([old.address]));
      const err = await createSessionWithAdena(adena, node.rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 }).catch((e) => e);
      expect(err).toBeInstanceOf(GasPriceError);
      expect(err.message).toMatch(/gas price/);
      expect(requests).toHaveLength(0);
      expect(store.get(MASTER)).toEqual(oldRec);

      // Sign-out likewise sends nothing it cannot price; the key stops signing but is kept (dead) for the next sign-in to revoke.
      expect(await signOut(adena, node.rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 })).toBe('forgotten');
      expect(requests).toHaveLength(0);
      expect(store.get(MASTER)).toMatchObject({ address: old.address, privateKey: '', status: 'dead', publicKey: hexKey(old.publicKey) });
    });

    it('keeps the old key when the price read fails on the create-only retry (the retry never reached Adena)', async () => {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      const oldRec = { master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' as const };
      store.put(oldRec);
      const requests: unknown[] = [];
      const node = fakeNode();
      holding(node.rpc, () => [old.address]); // nothing lands
      const adena = {
        DoContract: async (p: unknown) => {
          requests.push(p);
          // The bundle is refused; the price then cannot be read for the retry.
          node.rpc.gasPrice = () => Promise.reject(new GasPriceError("could not read the chain's gas price"));
          return { code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported', data: {} };
        },
      } as unknown as AdenaApi;
      await expect(createSessionWithAdena(adena, node.rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 })).rejects.toBeInstanceOf(GasPriceError);
      expect(requests).toHaveLength(1);
      // The bundle did reach Adena, so its key is kept until the chain shows what became of it.
      expect(store.get(MASTER)).toMatchObject(oldRec);
      expect(store.get(MASTER)!.unconfirmed).toHaveLength(1);
    });
  });

  it('refuses to make a play key for the hub admin, before any key is made or Adena is asked', async () => {
    const { adena, requests } = fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } });
    const mem = memStorage();
    const store = new SessionStore(mem, cfg.chainId);
    const err = await createSessionWithAdena(adena, fakeNode({ admin: MASTER }).rpc, cfg, MASTER, store).catch((e) => e);
    expect(err).toBeInstanceOf(AdminSessionError);
    expect(err.message).toMatch(/hub admin/);
    expect(err.message).toMatch(/Approve each save/);
    expect(requests).toHaveLength(0);
    expect(mem.size()).toBe(0);
  });

  it('refuses when it cannot read the hub admin (fails closed)', async () => {
    const { adena, requests } = fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } });
    const { rpc } = fakeNode();
    rpc.qevalString = async () => {
      throw new NetError('abci_query: timeout');
    };
    const store = new SessionStore(memStorage(), cfg.chainId);
    await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store)).rejects.toBeInstanceOf(NetError);
    expect(requests).toHaveLength(0);
    expect(store.get(MASTER)).toBeNull();
  });

  it.each([
    [4000, 'TRANSACTION_REJECTED', 'cancelled'],
    [2000, 'WALLET_LOCKED', 'locked'],
    [1001, 'UNRESOLVED_TRANSACTION_EXISTS', 'busy'],
    [1000, 'NOT_CONNECTED', 'not-connected'],
  ])('maps Adena code %i (%s) to a %s WalletError, and keeps the key pending in case the chain shows it later', async (code, type, kind) => {
    const { adena } = fakeAdena({ code, status: 'failure', type, message: type, data: {} });
    const store = new SessionStore(memStorage(), cfg.chainId);
    const err = await createSessionWithAdena(adena, fakeNode().rpc, cfg, MASTER, store, { pollMs: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(WalletError);
    expect(err).toMatchObject({ kind, code });
    expect(store.get(MASTER)).toMatchObject({ status: 'pending', askedAt: expect.any(Number) });
  });
});

describe('signOut', () => {
  const OK = { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } };
  function adenaReplying(reply: Record<string, unknown>) {
    const requests: Parameters<AdenaApi['DoContract']>[0][] = [];
    const adena = { DoContract: async (p: Parameters<AdenaApi['DoContract']>[0]) => (requests.push(p), reply) } as unknown as AdenaApi;
    return { adena, requests };
  }
  async function stored() {
    const store = new SessionStore(memStorage(), cfg.chainId);
    const key = await newSessionKey();
    const hex = Array.from(key.privateKey, (x) => x.toString(16).padStart(2, '0')).join('');
    store.put({ master: MASTER, address: key.address, privateKey: hex, expiresAt: nowS() + 99, status: 'active' });
    return { store, key };
  }
  const opts = { pollMs: 1, timeoutMs: 1000 };

  it('stops the queue, revokes the play key on chain through one Adena approval, and forgets it', async () => {
    const { store, key } = await stored();
    const { adena, requests } = adenaReplying(OK);
    const signers: unknown[] = [];
    const out = await signOut(adena, fakeNode({ sessions: [{ address: key.address }] }).rpc, store, MASTER, { setSigner: (s) => void signers.push(s) }, opts);
    expect(out).toBe('revoked');
    expect(signers).toEqual([null]);
    expect(store.get(MASTER)).toBeNull();
    expect(requests).toHaveLength(1);
    const [msg] = requests[0]!.messages;
    expect(msg!.type).toBe('/auth.m_revoke_session');
    const v = msg!.value as { creator: string; session_key: { type_url: string; value: string } };
    expect(v.creator).toBe(MASTER);
    expect(v.session_key.type_url).toBe('/tm.PubKeySecp256k1');
    expect(PubKeySecp256k1.decode(base64ToBytes(v.session_key.value)).key).toEqual(key.publicKey);
  });

  it('stops signing with the key when the revoke is declined, and keeps it (dead) for the next sign-in to revoke', async () => {
    const { store, key } = await stored();
    const { adena } = adenaReplying({ code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected', data: {} });
    expect(await signOut(adena, fakeNode({ sessions: [{ address: key.address }] }).rpc, store, MASTER, null, opts)).toBe('forgotten');
    expect(store.get(MASTER)).toMatchObject({ address: key.address, privateKey: '', status: 'dead', publicKey: hexKey(key.publicKey) });
  });

  it('without Adena, keeps the key (dead) for the next sign-in to revoke', async () => {
    const { store, key } = await stored();
    expect(await signOut(null, fakeNode({ sessions: [{ address: key.address }] }).rpc, store, MASTER, null, opts)).toBe('forgotten');
    expect(store.get(MASTER)).toMatchObject({ address: key.address, privateKey: '', status: 'dead' });
  });

  it('reports the key revoked when Adena says the revoke failed but the chain no longer holds it', async () => {
    const { store, key } = await stored();
    const live = new Set([key.address]);
    const { adena, requests } = adenaReplying({ code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected', data: {} });
    const doContract = adena.DoContract.bind(adena);
    adena.DoContract = async (p) => (live.clear(), doContract(p)); // broadcast, then "rejected"
    expect(await signOut(adena, holding(fakeNode().rpc, () => live), store, MASTER, null, opts)).toBe('revoked');
    expect(requests).toHaveLength(1);
    expect(store.get(MASTER)).toBeNull();
  });

  it('keeps the keys (dead) when the chain cannot be read, sending nothing', async () => {
    const { store, key } = await stored();
    const { adena, requests } = adenaReplying(OK);
    const { rpc } = fakeNode();
    rpc.sessions = () => Promise.reject(new NetError('down'));
    expect(await signOut(adena, rpc, store, MASTER, null, opts)).toBe('forgotten');
    expect(requests).toHaveLength(0);
    expect(store.get(MASTER)).toMatchObject({ address: key.address, privateKey: '', status: 'dead' });
  });

  it('revokes a dead play key the chain still holds at sign-out, by its public key (it counts toward the cap)', async () => {
    const old = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    store.put({ master: MASTER, address: old.address, privateKey: '', publicKey: Buffer.from(old.publicKey).toString('hex'), expiresAt: 1, status: 'dead' });
    const { adena, requests } = adenaReplying(OK);
    expect(await signOut(adena, fakeNode({ sessions: [{ address: old.address, expires_at: 1 }] }).rpc, store, MASTER, null, opts)).toBe('revoked');
    const [msg] = requests[0]!.messages;
    expect(msg!.type).toBe('/auth.m_revoke_session');
    expect(PubKeySecp256k1.decode(base64ToBytes((msg!.value as { session_key: { value: string } }).session_key.value)).key).toEqual(old.publicKey);
    expect(store.get(MASTER)).toBeNull();
  });

  it('forgets a dead play key the chain no longer has without asking Adena', async () => {
    const old = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    store.put({ master: MASTER, address: old.address, privateKey: '', publicKey: Buffer.from(old.publicKey).toString('hex'), expiresAt: 1, status: 'dead' });
    const { adena, requests } = adenaReplying(OK);
    expect(await signOut(adena, fakeNode().rpc, store, MASTER, null, opts)).toBe('none');
    expect(requests).toHaveLength(0);
    expect(store.get(MASTER)).toBeNull();
  });

  it('asks nothing when no play key is stored', async () => {
    const store = new SessionStore(memStorage(), cfg.chainId);
    const { adena, requests } = adenaReplying(OK);
    expect(await signOut(adena, fakeNode().rpc, store, MASTER, null, opts)).toBe('none');
    expect(requests).toHaveLength(0);
  });
});

describe('a build with no hub', () => {
  const none = chainConfig({ network: 'onyx' });
  it('refuses to make session terms, so no session is ever allowed on a guessed hub', () => {
    expect(() => sessionTerms(none)).toThrow(/VITE_TB_HUB/);
  });
  it('refuses to sign a hub call with a session key', async () => {
    const key = await newSessionKey();
    const signer = new KeyHubSigner({ rpc: new Rpc('http://127.0.0.1:1'), cfg: none, master: MASTER, privateKey: key.privateKey, session: true });
    await expect(signer.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toThrow(/VITE_TB_HUB/);
  });
});
