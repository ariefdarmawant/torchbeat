import { describe, expect, it } from 'vitest';
import { Account } from './account';
import { chainConfig } from './config';
import { REGISTER_GAS } from './names';
import { Rpc } from './rpc';
import { KeyHubSigner, newSessionKey, sessionPaths } from './session';
import { SessionError } from './rpc';
import type { HubSigner } from './queue';
import { FakeDescent, floorsRevealed, memStorage as fakeStorage, run } from '../test/fakedescent';

const RULES = { floors: 10, maxBeats: 160 };

const cfg = chainConfig({ network: 'local' });
const MASTER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

/** An RPC that fails every call: these tests must not reach the chain. */
const offline = new Rpc('http://127.0.0.1:1', { fetch: (async () => Promise.reject(new Error('no network in this test'))) as typeof fetch });

async function account(allowPaths: string[] | null) {
  const key = await newSessionKey();
  const signer = new KeyHubSigner({ rpc: offline, cfg, master: MASTER, privateKey: key.privateKey, session: allowPaths !== null, allowPaths: allowPaths ?? [] });
  return Account.withSigner({ cfg, rpc: offline, storage: memStorage(), events: new EventTarget(), adena: () => null, rules: RULES }, signer);
}

describe('Account and the descent', () => {
  it('asks to sign once more for a play key made before the descent and the tavern', async () => {
    const old = await account([`vm/exec:${cfg.hubPath}`]);
    expect(old.needsRenew).toBe(true);
    expect(old.chatSigner()).toBeNull();
    // The descent waits for the new key without touching the chain.
    expect(await old.submitDescent(run(1))).toMatchObject({ status: 'needs-session' });
  });

  it('sends the descent and chat with a play key that covers them, or the dev key', async () => {
    const wide = await account(sessionPaths(cfg));
    expect(wide.needsRenew).toBe(false);
    expect(wide.chatSigner()?.mode).toBe('session');
    const dev = await account(null);
    expect(dev.needsRenew).toBe(false);
    expect(dev.chatSigner()?.mode).toBe('direct');
  });
});

describe('Account renewal and hand-over (fix round 1)', () => {
  function withFake(fake: FakeDescent, signer: HubSigner, made: HubSigner[]) {
    return Account.withSigner(
      {
        cfg,
        rpc: offline,
        storage: fakeStorage(),
        events: new EventTarget(),
        adena: () => null,
        rules: RULES,
        descentChain: fake,
        makeSession: async () => {
          const s = fake.signer();
          made.push(s);
          return s;
        },
      },
      signer,
    );
  }

  it('an expired play key that still covers every path can be renewed in the same page; the descent then resumes without repeating floors (I1)', async () => {
    const fake = new FakeDescent();
    const made: HubSigner[] = [];
    // Start and floors 1-3 go through; the key expires at floor 4's Commit.
    fake.failSend = (_c, i) => (i === 8 ? new SessionError('session expired at 123') : null);
    const acct = withFake(fake, fake.signer(), made);
    expect(acct.needsRenew).toBe(false);
    expect(await acct.submitDescent(run(5))).toMatchObject({ status: 'needs-session', onChain: 3 });
    expect(acct.needsRenew).toBe(true); // the panel offers "Sign once more"
    expect(acct.chatSigner()).toBeNull();
    fake.failSend = () => null;
    await acct.createSession();
    expect(made).toHaveLength(1);
    expect(acct.needsRenew).toBe(false);
    expect(await acct.resumeDescent()).toMatchObject({ status: 'caught-up', onChain: 5 });
    expect(fake.story().filter((x) => x === 'Start')).toHaveLength(1);
    expect(floorsRevealed(fake.story())).toEqual(['Reveal:1', 'Reveal:2', 'Reveal:3', 'Reveal:4', 'Reveal:5']);
  });

  it('hands over the best local run once after sign-in, when it beats the chain best (M7)', async () => {
    const fake = new FakeDescent();
    const acct = withFake(fake, fake.signer(), []);
    expect(await acct.handOverLocal(run(3))).toMatchObject({ status: 'caught-up', onChain: 3 });
    expect(acct.handOverLocal(run(3))).toBeNull(); // once per sign-in
    expect(fake.story().filter((x) => x === 'Start')).toHaveLength(1);
    // Nothing better than the chain: nothing sent.
    const other = withFake(fake, fake.signer(), []);
    expect(await other.handOverLocal(run(2, 9))).toMatchObject({ status: 'not-better' });
    expect(acct.handOverLocal(null)).toBeNull();
  });
});

describe('Account.claimName', () => {
  it('registers through Adena as the account itself, attaching the price the registry reads, and waits for the block', async () => {
    const asked: string[] = [];
    const node = new Rpc('http://node', {
      fetch: (async (_u: string, init: { body: string }) => {
        const { method, params } = JSON.parse(init.body) as { method: string; params: { path?: string; data?: string } };
        asked.push(method === 'abci_query' ? `${params.path} ${atob(params.data!)}` : method);
        const answer: Record<string, string> = {
          'vm/qeval': '(1000 int64)',
          [`auth/accounts/${MASTER}`]: JSON.stringify({ BaseAccount: { address: MASTER, account_number: '3', sequence: '1', public_key: null } }),
          'auth/gasprice': '{"gas":"1000","price":"1ugnot"}',
        };
        const result =
          method === 'abci_query'
            ? { response: { ResponseBase: { Error: null, Data: btoa(answer[params.path!]!), Log: '' } } }
            : { height: '9', tx_result: { ResponseBase: { Error: null, Log: '' } } };
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
      }) as unknown as typeof fetch,
    });
    const sent: unknown[] = [];
    const adena = {
      DoContract: async (p: unknown) => (sent.push(p), { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } }),
    };
    const key = await newSessionKey();
    const signer = new KeyHubSigner({ rpc: offline, cfg, master: MASTER, privateKey: key.privateKey, session: true, allowPaths: sessionPaths(cfg) });
    const acct = Account.withSigner({ cfg, rpc: node, storage: memStorage(), events: new EventTarget(), adena: () => adena as never, rules: RULES }, signer);
    await acct.claimName('nym-arief123');
    expect(sent).toHaveLength(1);
    expect((sent[0] as { messages: unknown[] }).messages).toEqual([
      { type: '/vm.m_call', value: { caller: MASTER, send: '1000ugnot', max_deposit: '', pkg_path: 'gno.land/r/sys/namereg/v0', func: 'Register', args: ['nym-arief123'] } },
    ]);
    // No public key on chain yet: the Register budget, priced at the chain's live price.
    expect(sent[0]).toMatchObject({ gasWanted: REGISTER_GAS, gasFee: REGISTER_GAS / 1000 });
    expect(asked).toEqual([
      'vm/qeval gno.land/r/sys/namereg/v0.registerPrice',
      `auth/accounts/${MASTER} `,
      'auth/gasprice ',
      'tx',
    ]);
  });
});
