import { describe, expect, it } from 'vitest';
import { Account } from './account';
import { chainConfig } from './config';
import { Rpc } from './rpc';
import { KeyHubSigner, newSessionKey, sessionPaths } from './session';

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
    const run = { day: 20784, attempt: 1, clears: [{ floor: 1, relic: 0, hp: 3, beats: 11, damage: 0, log: '2'.repeat(11) }] };
    expect(await old.submitDescent(run)).toMatchObject({ status: 'needs-session' });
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
