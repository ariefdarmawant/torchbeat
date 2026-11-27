import { describe, expect, it } from 'vitest';
import { GasPriceError, NetError, Rpc, SessionError, TxError, chainError, parseQevalString, toBase64Hash } from './rpc';

const b64 = (s: string) => btoa(s);

/** A fetch stub answering JSON-RPC calls from a table keyed by method (and abci path). */
function stubFetch(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const f = async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ method: body.method, params: body.params });
    const result = answer(body.method, body.params);
    if (result instanceof Error) throw result;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(result as object) }), { status: 200 });
  };
  return { f: f as typeof fetch, calls };
}

const abci = (data: string | null, error: unknown = null, log = '') => ({
  result: { response: { ResponseBase: { Error: error, Data: data === null ? null : b64(data), Events: null, Log: log } } },
});

describe('parseQevalString', () => {
  it('unquotes the Go-quoted string a qeval returns', () => {
    expect(parseQevalString('("{\\"ok\\":true,\\"beats\\":22}" string)')).toBe('{"ok":true,"beats":22}');
    expect(parseQevalString('("a\\x41\\tb" string)')).toBe('aA\tb');
  });
  it('rejects anything else', () => {
    expect(() => parseQevalString('(false bool)')).toThrow();
  });
});

describe('chainError', () => {
  it('reads a realm panic code', () => {
    const e = chainError({ '@type': '/abci.StringError', value: 'mismatch' }, 'msg:0,success:false,log:...VM panic: mismatch\n...');
    expect(e).toBeInstanceOf(TxError);
    expect(e).toMatchObject({ code: 'mismatch', vm: true });
    expect(chainError(null, 'Data: ...\n    0  errors.go:103 - VM panic: run:dead\nStacktrace:')).toMatchObject({ code: 'run:dead', vm: true });
  });
  it('flags session failures', () => {
    expect(chainError({ '@type': '/std.SessionExpiredError' }, 'session expired: expires_at=1')).toBeInstanceOf(SessionError);
    expect(chainError({ '@type': '/std.SessionNotAllowedError' }, 'session spend limit exceeded')).toBeInstanceOf(SessionError);
    expect(chainError({ '@type': '/std.UnauthorizedError' }, '- unknown session\n')).toBeInstanceOf(SessionError);
  });
  it('flags a storage deposit the session may not pay (gnodev, a session over its spend limit) as a session failure', () => {
    // Verbatim from gnodev: a session-signed Commit simulated under a 1000ugnot spend limit.
    const log =
      'msg:0,success:false,log:&fmt.wrapError{msg:"storage deposit processing encountered one or more errors: lockStorageDeposit failed for realm gno.land/r/tbdev/torchbeat/v1: unable to lock deposit gno.land/r/tbdev/torchbeat/v1, session not allowed error", err:(*errors.joinError)(0x140105cd578)},events:[]';
    const e = chainError({ '@type': '/abci.StringError' }, log);
    expect(e).toBeInstanceOf(SessionError);
    expect(e.message).toMatch(/spend limit/);
    expect(e.message).toMatch(/storage deposit/);
    // A deposit refused for another reason stays a tx error.
    const funds = log.replace('session not allowed error', 'insufficient coins error');
    expect(chainError({ '@type': '/abci.StringError' }, funds)).toBeInstanceOf(TxError);
  });
  it("flags tm2's SessionNotAllowedError text anywhere in a log, whatever wraps it", () => {
    const e = chainError({ '@type': '/abci.StringError' }, 'msg:0,success:false,log:--= Error =--\nData: ...\nMsg Traces:\n    0  auth.go:1 - session not allowed error\n');
    expect(e).toBeInstanceOf(SessionError);
    expect(e.message).not.toMatch(/storage deposit/); // said only when the log names the deposit
  });
  it('keeps other chain errors as non-VM tx errors', () => {
    expect(chainError({ '@type': '/std.InsufficientFundsError' }, 'insufficient funds')).toMatchObject({
      code: 'std.InsufficientFundsError',
      vm: false,
    });
  });
});

describe('toBase64Hash', () => {
  it('accepts the hex and base64 spellings of a tx hash', () => {
    const hex = '5CE48267E457E4EE520AC0E357B278C8D66339667EA014D0943907C9A759F9F5';
    expect(toBase64Hash(hex)).toBe('XOSCZ+RX5O5SCsDjV7J4yNZjOWZ+oBTQlDkHyadZ+fU=');
    expect(toBase64Hash('XOSCZ+RX5O5SCsDjV7J4yNZjOWZ+oBTQlDkHyadZ+fU=')).toBe('XOSCZ+RX5O5SCsDjV7J4yNZjOWZ+oBTQlDkHyadZ+fU=');
  });
});

describe('Rpc', () => {
  it('runs a qeval with the expression as base64 data', async () => {
    const s = stubFetch(() => abci('("[]" string)'));
    const rpc = new Rpc('http://node', { fetch: s.f });
    expect(await rpc.qeval('gno.land/r/x', 'World()')).toBe('("[]" string)');
    expect(s.calls[0]).toEqual({ method: 'abci_query', params: { path: 'vm/qeval', data: b64('gno.land/r/x.World()') } });
  });

  it('reads a package status with vm/qpkgmeta_json', async () => {
    const s = stubFetch(() => abci('{"path":"gno.land/r/a/b","status":"inert","creator":"g1x","height":9,"reason":"waiting for a package approver to enable it","pending":true}'));
    const rpc = new Rpc('http://node', { fetch: s.f });
    expect(await rpc.pkgMeta('gno.land/r/a/b')).toEqual({ path: 'gno.land/r/a/b', status: 'inert', reason: 'waiting for a package approver to enable it' });
    expect(s.calls[0]).toEqual({ method: 'abci_query', params: { path: 'vm/qpkgmeta_json', data: b64('gno.land/r/a/b') } });
    const odd = new Rpc('http://node', { fetch: stubFetch(() => abci('{"status":"maybe"}')).f });
    await expect(odd.pkgMeta('gno.land/r/a/b')).rejects.toThrow(/status/);
  });

  it('reads one file of a live package with vm/qfile', async () => {
    const s = stubFetch(() => abci('package x\n'));
    const rpc = new Rpc('http://node', { fetch: s.f });
    expect(await rpc.qfile('gno.land/r/a/b/room.gno')).toBe('package x\n');
    expect(s.calls[0]).toEqual({ method: 'abci_query', params: { path: 'vm/qfile', data: b64('gno.land/r/a/b/room.gno') } });
  });

  it('reads the chain gas price from auth/gasprice', async () => {
    const s = stubFetch(() => abci('{\n  "gas": "1000",\n  "price": "1ugnot"\n}'));
    expect(await new Rpc('http://node', { fetch: s.f }).gasPrice()).toEqual({ gas: 1000n, amount: 1n });
    expect(s.calls[0]).toEqual({ method: 'abci_query', params: { path: 'auth/gasprice', data: '' } });
  });

  it.each([
    ['an empty answer', () => abci(null)],
    ['another denom', () => abci('{"gas":"1000","price":"1uatom"}')],
    ['no gas', () => abci('{"gas":"0","price":"1ugnot"}')],
    ['not JSON', () => abci('price?')],
    ['a query error', () => abci(null, { '@type': '/std.UnknownRequestError' }, 'unknown')],
    ['an unreachable node', () => new TypeError('fetch failed')],
  ])('fails with GasPriceError, never a guessed price, on %s', async (_what, answer) => {
    const err = await new Rpc('http://node', { fetch: stubFetch(answer).f }).gasPrice().catch((e) => e);
    expect(err).toBeInstanceOf(GasPriceError);
    expect(err).toBeInstanceOf(NetError); // nothing was signed or sent: safe to retry
    expect(err.message).toMatch(/gas price/);
  });

  it('turns an ABCI error into a TxError and a transport failure into a NetError', async () => {
    const bad = new Rpc('http://node', { fetch: stubFetch(() => abci(null, { '@type': '/abci.StringError', value: 'x' }, 'name Nope not declared')).f });
    await expect(bad.qeval('gno.land/r/x', 'Nope()')).rejects.toBeInstanceOf(TxError);
    const down = new Rpc('http://node', { fetch: stubFetch(() => new TypeError('fetch failed')).f });
    await expect(down.height()).rejects.toBeInstanceOf(NetError);
  });

  it('waits for a tx by hash and reports its outcome', async () => {
    let polls = 0;
    const s = stubFetch((method) => {
      if (method !== 'tx') throw new Error(method);
      if (++polls < 3) return { error: { code: -32603, message: 'Internal error', data: 'Could not find tx result for hash #00' } };
      return {
        result: {
          height: '78',
          tx_result: {
            ResponseBase: { Error: { '@type': '/abci.StringError', value: 'expired' }, Log: 'VM panic: expired' },
            GasUsed: '16000000',
          },
        },
      };
    });
    const rpc = new Rpc('http://node', { fetch: s.f, sleep: async () => {} });
    const out = await rpc.waitTx('XOSC', { timeoutMs: 10_000, pollMs: 1 });
    expect(out.height).toBe(78);
    expect(out.gasUsed).toBe(16_000_000);
    expect(out.error).toMatchObject({ code: 'expired', vm: true });
  });

  it('lists every session of an account (auth/accounts/<master>/sessions, as Onyx answers it), and none as an empty list', async () => {
    // The shape onyx-1 returned on 2026-11-27 for a read-only query of this path (one entry, trimmed to its fields).
    const listed = [
      {
        '@type': '/gno.SessionAccount',
        BaseSessionAccount: {
          BaseAccount: {
            address: 'g1waqus8emy37h37c4dk8z7jtuvzyucv6azcftwa',
            coins: '',
            public_key: { '@type': '/tm.PubKeySecp256k1', value: 'Aiims8k6fplTz2fmgHgfbip8vPDHeeRrTDxcE/GE1Uy9' },
            account_number: '2611',
            sequence: '0',
          },
          master_address: 'g1pyll2ax0eap74ud3hkysl6s6gzu6cpsfllexw2',
          expires_at: '1796380704',
          spend_limit: '50000000ugnot',
          spend_used: '2310ugnot',
          spend_reset: '1795775905',
        },
        allow_paths: ['vm/exec:gno.land/r/demo/ping'],
      },
    ];
    let answer: string | null = JSON.stringify(listed);
    const { f, calls } = stubFetch(() => abci(answer));
    const rpc = new Rpc('http://node', { fetch: f });
    expect(await rpc.sessions('g1pyll2ax0eap74ud3hkysl6s6gzu6cpsfllexw2')).toEqual([
      {
        address: 'g1waqus8emy37h37c4dk8z7jtuvzyucv6azcftwa',
        master: 'g1pyll2ax0eap74ud3hkysl6s6gzu6cpsfllexw2',
        accountNumber: '2611',
        sequence: '0',
        hasPubKey: true,
        pubKey: 'Aiims8k6fplTz2fmgHgfbip8vPDHeeRrTDxcE/GE1Uy9',
        expiresAt: 1796380704,
        spendLimit: '50000000ugnot',
        spendUsed: '2310ugnot',
        spendPeriod: 0,
        allowPaths: ['vm/exec:gno.land/r/demo/ping'],
      },
    ]);
    expect(calls[0]!.params.path).toBe('auth/accounts/g1pyll2ax0eap74ud3hkysl6s6gzu6cpsfllexw2/sessions');
    answer = 'null';
    expect(await rpc.sessions('g1pyll2ax0eap74ud3hkysl6s6gzu6cpsfllexw2')).toEqual([]);
    answer = null;
    expect(await rpc.sessions('g1pyll2ax0eap74ud3hkysl6s6gzu6cpsfllexw2')).toEqual([]);
  });
});
