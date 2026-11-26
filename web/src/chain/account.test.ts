import { describe, expect, it } from 'vitest';
import { Account } from './account';
import { chainConfig } from './config';
import { Rpc } from './rpc';
import { KeyHubSigner, newSessionKey, sessionPaths } from './session';
import { SessionError } from './rpc';
import type { HubSigner } from './queue';
import { FakeDescent, floorsRevealed, memStorage as fakeStorage, run } from '../test/fakedescent';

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
  return Account.withSigner({ cfg, rpc: offline, storage: memStorage(), events: new EventTarget(), adena: () => null }, signer);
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
