import { describe, expect, it } from 'vitest';
import { MsgCall, PUB_KEY_SECP256K1_TYPE_URL } from '@gnolang/gno-js-client';
import { PubKeySecp256k1, ResponseDeliverTx, Tx, Wallet, type Provider } from '@gnolang/tm2-js-client';
import { WalletError, type AdenaApi } from './adena';
import { chainConfig, requireHub } from './config';
import { GasPriceError, NetError, Rpc, TxError, base64ToBytes, bytesToBase64 } from './rpc';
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
} from './session';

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
    price?: { gas: string; price: string } | 'unreadable';
    broadcastError?: (n: number) => { error: unknown; log: string } | null;
  } = {},
) {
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
      const m = /^auth\/accounts\/(\w+)\/session\/(\w+)$/.exec(path);
      if (m) {
        const s = opts.sessions?.find((x) => x.address === m[2]);
        if (!s) return abci(b.id, null, { '@type': '/std.SessionNotFoundError' }, 'session not found');
        return abci(
          b.id,
          JSON.stringify({
            BaseSessionAccount: {
              BaseAccount: { address: s.address, account_number: s.account_number ?? '47', sequence: s.sequence ?? '5', public_key: null },
              master_address: m[1],
              expires_at: String(s.expires_at ?? nowS() + 86400),
              spend_limit: s.spend_limit ?? SESSION_SPEND_LIMIT,
              spend_used: s.spend_used ?? '',
              spend_period: String(s.spend_period ?? 0),
            },
            allow_paths: s.allow_paths ?? [`vm/exec:${cfg.hubPath}`],
          }),
        );
      }
      const acct = /^auth\/accounts\/(\w+)$/.exec(path);
      if (acct) {
        const pub = opts.pubKey === false ? null : { '@type': '/tm.PubKeySecp256k1', value: 'A'.repeat(44) };
        return abci(b.id, JSON.stringify({ BaseAccount: { address: acct[1], account_number: '3', sequence: '9', public_key: pub, coins: '' } }));
      }
      if (path === '.app/simulate') {
        simulated.push(Tx.decode(base64ToBytes(b.params.data)));
        const res = ResponseDeliverTx.fromPartial({ gas_used: opts.gasUsed ?? 1_000_000n, gas_wanted: 0n });
        return abci(b.id, null, null, '', bytesToBase64(ResponseDeliverTx.encode(res).finish()));
      }
      if (path === 'auth/gasprice') {
        if (opts.price === 'unreadable') return abci(b.id, null);
        return abci(b.id, JSON.stringify(opts.price ?? { gas: '1000', price: '1ugnot' }));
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
    if (b.method === 'tx') return ok(b.id, { height: String(opts.txHeight ?? 9), tx_result: { ResponseBase: { Error: null, Log: '' } } });
    throw new Error(`unexpected ${b.method}`);
  }) as typeof globalThis.fetch;
  return { rpc: new Rpc(cfg.rpcUrl, { fetch, sleep: async () => {} }), broadcasts, calls, simulated };
}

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
      signer.send({ pkg: 'gno.land/r/tbother/tavern', func: 'Post', args: ['hi'] }),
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
  const all = ['vm/exec:gno.land/r/tbdev/torchbeat/v1', 'vm/exec:gno.land/r/tbdev/torchbeat/descent', 'vm/exec:gno.land/r/tbother/tavern'];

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
    rpc.session = async (_m, a) =>
      a === store.get(MASTER)?.address
        ? { address: a, master: MASTER, accountNumber: '1', sequence: '0', hasPubKey: true, expiresAt: nowS() + SESSION_TTL_S,
            spendLimit: SESSION_SPEND_LIMIT, spendUsed: '', spendPeriod: 0, allowPaths: [] }
        : null;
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
    const { adena, requests } = fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } });
    const { rpc } = fakeNode();
    const live = new Set([old.address]);
    rpc.session = async (_m, a) =>
      live.has(a) || a === store.get(MASTER)?.address
        ? { address: a, master: MASTER, accountNumber: '1', sequence: '0', hasPubKey: true, expiresAt: nowS() + 60, spendLimit: SESSION_SPEND_LIMIT, spendUsed: '', spendPeriod: 0, allowPaths: [] }
        : null;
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
    rpc.session = async (_m, a) =>
      a !== dead.address && a === store2.get(MASTER)?.address
        ? { address: a, master: MASTER, accountNumber: '1', sequence: '0', hasPubKey: true, expiresAt: nowS() + 60, spendLimit: SESSION_SPEND_LIMIT, spendUsed: '', spendPeriod: 0, allowPaths: [] }
        : null;
    await createSessionWithAdena(adena, rpc, cfg, MASTER, store2, { pollMs: 1, timeoutMs: 1000 });
    expect(requests[1]!.messages.map((m) => m.type)).toEqual(['/auth.m_create_session']);
  });

  it('revokes a dead play key kept from an earlier visit, by its public key (S1)', async () => {
    const old = await newSessionKey();
    const store = new SessionStore(memStorage(), cfg.chainId);
    store.put({ master: MASTER, address: old.address, privateKey: '', publicKey: Buffer.from(old.publicKey).toString('hex'), expiresAt: nowS() - 86400, status: 'dead' });
    const { adena, requests } = fakeAdena({ code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } });
    const { rpc } = fakeNode();
    rpc.session = async (_m, a) =>
      a === old.address || a === store.get(MASTER)?.address
        ? { address: a, master: MASTER, accountNumber: '1', sequence: '0', hasPubKey: true, expiresAt: nowS() - 86400, spendLimit: SESSION_SPEND_LIMIT, spendUsed: '', spendPeriod: 0, allowPaths: [] }
        : null;
    await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
    const msgs = requests[0]!.messages;
    expect(msgs.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_create_session']);
    expect(PubKeySecp256k1.decode(base64ToBytes((msgs[0]!.value as { session_key: { value: string } }).session_key.value)).key).toEqual(old.publicKey);
    expect(store.get(MASTER)).toMatchObject({ status: 'active' });
  });

  it('keeps the key it replaces until the new one is seen on chain, so a renewal lost in the network still revokes it next time', async () => {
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
    expect(store.get(MASTER)).toMatchObject({ status: 'pending', replaces: [oldRec] });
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
    await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store)).rejects.toMatchObject({ name: 'WalletError' });
    expect(store.get(MASTER)).toEqual(oldRec);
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
      const live = new Set([old.address]);
      rpc.session = async (_m, a) =>
        live.has(a) || (a === store.get(MASTER)?.address && store.get(MASTER)?.status !== 'dead' && created.has(a))
          ? { address: a, master: MASTER, accountNumber: '1', sequence: '0', hasPubKey: true, expiresAt: nowS() + 60, spendLimit: SESSION_SPEND_LIMIT, spendUsed: '', spendPeriod: 0, allowPaths: [] }
          : null;
      // A key is on chain once a successful DoContract created it.
      const created = new Set<string>();
      return { old, oldRec, store, rpc, live, created };
    }
    const types = (r: Parameters<AdenaApi['DoContract']>[0]) => r.messages.map((m) => m.type);

    it.each([
      ['an unknown message type', { code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported message', data: {} }],
      ['a CheckTx refusal', { code: 4001, status: 'failure', type: 'TRANSACTION_FAILED', message: 'failed', data: { hash: 'cd'.repeat(32), error: 'UnauthorizedError: unauthorized', log: 'unknown msg' } }],
    ])('retries once with the create alone after %s, and keeps the old key for a later revoke', async (_what, refusal) => {
      const { old, store, rpc, live, created } = await renewing();
      const { adena, requests } = scriptedAdena(refusal, OK, OK);
      const doContract = adena.DoContract.bind(adena);
      adena.DoContract = async (p) => {
        const r = await doContract(p);
        if (r.status === 'success') created.add(store.get(MASTER)!.address);
        return r;
      };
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
      live.add(rec.address);
      await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(types(requests[2]!)).toEqual(['/auth.m_revoke_session', '/auth.m_revoke_session', '/auth.m_create_session']);
      const named = requests[2]!.messages.slice(0, 2).map((m) => PubKeySecp256k1.decode(base64ToBytes((m.value as { session_key: { value: string } }).session_key.value)).key);
      expect(named).toContainEqual(old.publicKey);
      expect(store.get(MASTER)!.unrevoked).toBeUndefined(); // revoked with it
    });

    it('does not retry when the player rejected the popup, and keeps the old key', async () => {
      const { oldRec, store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena({ code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected', data: {} }, OK);
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store)).rejects.toMatchObject({ kind: 'cancelled' });
      expect(requests).toHaveLength(1);
      expect(store.get(MASTER)).toEqual(oldRec);
    });

    it.each([
      ['locked', { code: 2000, status: 'failure', type: 'WALLET_LOCKED', message: 'locked', data: {} }],
      ['busy', { code: 1001, status: 'failure', type: 'UNRESOLVED_TRANSACTION_EXISTS', message: 'busy', data: {} }],
    ])('does not retry when the wallet is %s (the create alone would fail the same way)', async (_kind, refusal) => {
      const { oldRec, store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena(refusal, OK);
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store)).rejects.toBeInstanceOf(WalletError);
      expect(requests).toHaveLength(1);
      expect(store.get(MASTER)).toEqual(oldRec);
    });

    it('does not retry on a network error', async () => {
      const { store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena({ code: 0, status: 'failure', type: 'NETWORK_TIMEOUT', message: 'timeout', data: {} }, OK);
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store)).rejects.toBeInstanceOf(NetError);
      expect(requests).toHaveLength(1);
    });

    it('keeps the old key when the player rejects the create-only retry', async () => {
      const { oldRec, store, rpc } = await renewing();
      const { adena, requests } = scriptedAdena(
        { code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported', data: {} },
        { code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected', data: {} },
      );
      await expect(createSessionWithAdena(adena, rpc, cfg, MASTER, store)).rejects.toMatchObject({ kind: 'cancelled' });
      expect(requests).toHaveLength(2);
      expect(store.get(MASTER)).toEqual(oldRec);
    });

    it('sign-out revokes the kept old keys with the current one', async () => {
      const { old, store, rpc, created } = await renewing();
      const { adena, requests } = scriptedAdena({ code: 9000, status: 'failure', type: 'UNSUPPORTED_TYPE', message: 'unsupported', data: {} }, OK, OK);
      const doContract = adena.DoContract.bind(adena);
      adena.DoContract = async (p) => {
        const r = await doContract(p);
        if (r.status === 'success') created.add(store.get(MASTER)!.address);
        return r;
      };
      await createSessionWithAdena(adena, rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(await signOut(adena, rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 })).toBe('revoked');
      expect(types(requests[2]!)).toEqual(['/auth.m_revoke_session', '/auth.m_revoke_session']);
      expect(requests[2]!.messages.map((m) => PubKeySecp256k1.decode(base64ToBytes((m.value as { session_key: { value: string } }).session_key.value)).key)).toContainEqual(old.publicKey);
    });
  });

  describe('gas and fee (Adena is never left to guess them)', () => {
    const OK = { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } };
    /** The node shows each key once a request created it. */
    function landing(node: ReturnType<typeof fakeNode>, store: SessionStore, live = new Set<string>()) {
      node.rpc.session = async (_m, a) =>
        live.has(a) || a === store.get(MASTER)?.address
          ? { address: a, master: MASTER, accountNumber: '1', sequence: '0', hasPubKey: true, expiresAt: nowS() + 60, spendLimit: SESSION_SPEND_LIMIT, spendUsed: '', spendPeriod: 0, allowPaths: [] }
          : null;
      return node;
    }

    it('a first create (no public key on chain to simulate with) carries the create budget at the live price', async () => {
      const store = new SessionStore(memStorage(), cfg.chainId);
      const { adena, requests } = fakeAdena(OK);
      const node = landing(fakeNode({ pubKey: false, price: { gas: '1000', price: '3ugnot' } }), store);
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
      const node = landing(fakeNode({ gasUsed: 1_674_250n }), store, new Set([old.address]));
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
      const node = landing(fakeNode({ pubKey: false }), store, new Set([old.address]));
      await createSessionWithAdena(adena, node.rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 });
      expect(requests[0]).toMatchObject({ gasWanted: SESSION_REVOKE_GAS + SESSION_CREATE_GAS, gasFee: (SESSION_REVOKE_GAS + SESSION_CREATE_GAS) / 1000 });
    });

    it('sign-out sends its revoke with gas and a fee at the live price', async () => {
      const store = new SessionStore(memStorage(), cfg.chainId);
      const key = await newSessionKey();
      store.put({ master: MASTER, address: key.address, privateKey: Buffer.from(key.privateKey).toString('hex'), expiresAt: nowS() + 99, status: 'active' });
      const { adena, requests } = fakeAdena(OK);
      expect(await signOut(adena, fakeNode({ gasUsed: 935_798n }).rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 })).toBe('revoked');
      expect(requests[0]).toMatchObject({ gasWanted: 1_216_538, gasFee: 1217 });
      const fresh = fakeAdena(OK);
      store.put({ master: MASTER, address: key.address, privateKey: Buffer.from(key.privateKey).toString('hex'), expiresAt: nowS() + 99, status: 'active' });
      await signOut(fresh.adena, fakeNode({ pubKey: false }).rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 });
      expect(fresh.requests[0]).toMatchObject({ gasWanted: SESSION_REVOKE_GAS, gasFee: SESSION_REVOKE_GAS / 1000 });
    });

    it('fails clearly when the gas price cannot be read: Adena is not asked and the old key is kept', async () => {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      const oldRec = { master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' as const };
      store.put(oldRec);
      const { adena, requests } = fakeAdena(OK);
      const node = landing(fakeNode({ price: 'unreadable' }), store, new Set([old.address]));
      const err = await createSessionWithAdena(adena, node.rpc, cfg, MASTER, store, { pollMs: 1, timeoutMs: 1000 }).catch((e) => e);
      expect(err).toBeInstanceOf(GasPriceError);
      expect(err.message).toMatch(/gas price/);
      expect(requests).toHaveLength(0);
      expect(store.get(MASTER)).toEqual(oldRec);

      // Sign-out likewise sends nothing it cannot price, and forgets the key.
      expect(await signOut(adena, node.rpc, store, MASTER, null, { pollMs: 1, timeoutMs: 1000 })).toBe('forgotten');
      expect(requests).toHaveLength(0);
    });

    it('keeps the old key when the price read fails on the create-only retry (nothing reached Adena)', async () => {
      const old = await newSessionKey();
      const store = new SessionStore(memStorage(), cfg.chainId);
      const oldRec = { master: MASTER, address: old.address, privateKey: Buffer.from(old.privateKey).toString('hex'), expiresAt: nowS() + 3600, status: 'active' as const };
      store.put(oldRec);
      const requests: unknown[] = [];
      const node = landing(fakeNode(), store, new Set([old.address]));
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
      expect(store.get(MASTER)).toEqual(oldRec);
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
  ])('maps Adena code %i (%s) to a %s WalletError and forgets the key', async (code, type, kind) => {
    const { adena } = fakeAdena({ code, status: 'failure', type, message: type, data: {} });
    const store = new SessionStore(memStorage(), cfg.chainId);
    const err = await createSessionWithAdena(adena, fakeNode().rpc, cfg, MASTER, store).catch((e) => e);
    expect(err).toBeInstanceOf(WalletError);
    expect(err).toMatchObject({ kind, code });
    expect(store.get(MASTER)).toBeNull();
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
    const out = await signOut(adena, fakeNode().rpc, store, MASTER, { setSigner: (s) => void signers.push(s) }, opts);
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

  it('forgets the key even when the revoke is declined, and says it may stay valid', async () => {
    const { store } = await stored();
    const { adena } = adenaReplying({ code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'rejected', data: {} });
    expect(await signOut(adena, fakeNode().rpc, store, MASTER, null, opts)).toBe('forgotten');
    expect(store.get(MASTER)).toBeNull();
  });

  it('forgets the key without Adena', async () => {
    const { store } = await stored();
    expect(await signOut(null, fakeNode().rpc, store, MASTER, null, opts)).toBe('forgotten');
    expect(store.get(MASTER)).toBeNull();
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
