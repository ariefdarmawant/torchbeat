import { describe, expect, it } from 'vitest';
import { AdenaHubSigner, WalletError, adenaConnect, adenaContract, ensureNetwork, type AdenaApi } from './adena';
import { chainConfig } from './config';
import { NetError } from './rpc';

const cfg = chainConfig({ network: 'onyx', hub: 'gno.land/r/tbdev/torchbeat/v1' });
const MASTER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const ok = (data: Record<string, unknown> = {}, type = 'SUCCESS') => ({ code: 0, status: 'success' as const, type, message: '', data });
const no = (code: number, type: string, data: Record<string, unknown> = {}) => ({ code, status: 'failure' as const, type, message: type, data });

/** A window.adena stand-in answering each method from a queue of replies, recording calls. */
function fake(replies: Partial<Record<keyof AdenaApi, unknown[]>>) {
  const calls: [string, unknown][] = [];
  const api = new Proxy({} as AdenaApi, {
    get: (_t, name: string) => async (arg: unknown) => {
      calls.push([name, arg]);
      const r = replies[name as keyof AdenaApi]?.shift();
      if (!r) throw new Error(`unexpected ${name}`);
      return r;
    },
  });
  return { api, calls };
}

describe('adena', () => {
  it('reports a missing extension', async () => {
    await expect(adenaConnect(null)).rejects.toMatchObject({ kind: 'missing' });
  });

  it('connects (an existing connection is fine) and returns the address', async () => {
    const { api } = fake({ AddEstablish: [no(4001, 'ALREADY_CONNECTED')], GetAccount: [ok({ address: MASTER })] });
    expect(await adenaConnect(api)).toBe(MASTER);
  });

  it('adds Onyx when Adena does not know it, then switches', async () => {
    const { api, calls } = fake({
      GetNetwork: [ok({ chainId: 'test5' })],
      SwitchNetwork: [no(4001, 'UNADDED_NETWORK'), ok()],
      AddNetwork: [ok()],
    });
    await ensureNetwork(api, cfg);
    expect(calls).toEqual([
      ['GetNetwork', undefined],
      ['SwitchNetwork', 'onyx-1'],
      ['AddNetwork', { chainId: 'onyx-1', chainName: 'Onyx testnet', rpcUrl: 'https://rpc.onyx.testnets.gno.land:443' }],
      ['SwitchNetwork', 'onyx-1'],
    ]);
  });

  it('sends a hub call as the player and returns the hash in base64', async () => {
    const { api, calls } = fake({ DoContract: [ok({ hash: '5CE48267E457E4EE520AC0E357B278C8D66339667EA014D0943907C9A759F9F5' })] });
    const signer = new AdenaHubSigner(api, cfg, MASTER);
    expect(signer.master).toBe(MASTER);
    const { hash } = await signer.send({ func: 'Reveal', args: ['r', '22', '0', 's'] });
    expect(hash).toBe('XOSCZ+RX5O5SCsDjV7J4yNZjOWZ+oBTQlDkHyadZ+fU=');
    expect(calls[0]![1]).toEqual({
      messages: [{ type: '/vm.m_call', value: { caller: MASTER, send: '', max_deposit: '', pkg_path: cfg.hubPath, func: 'Reveal', args: ['r', '22', '0', 's'] } }],
      memo: 'torchbeat',
    });
  });

  it.each([
    [4000, 'TRANSACTION_REJECTED', 'cancelled'],
    [2000, 'WALLET_LOCKED', 'locked'],
    [1001, 'UNRESOLVED_TRANSACTION_EXISTS', 'busy'],
    [1000, 'NOT_CONNECTED', 'not-connected'],
  ])('maps code %i (%s) to WalletError %s', async (code, type, kind) => {
    const { api } = fake({ DoContract: [no(code, type)] });
    const err = await adenaContract(api, []).catch((e) => e);
    expect(err).toBeInstanceOf(WalletError);
    expect(err).toMatchObject({ kind, code });
  });

  it('reads a realm panic out of a failed broadcast, and a lost response as the hash', async () => {
    const { api } = fake({
      DoContract: [
        no(4001, 'TRANSACTION_FAILED', { hash: 'ab'.repeat(32), error: 'UnauthorizedError: x', log: 'VM panic: locked\n' }),
        no(4001, 'TRANSACTION_FAILED', { hash: 'ab'.repeat(32), error: null }),
        no(4001, 'NETWORK_TIMEOUT'),
      ],
    });
    await expect(adenaContract(api, [])).rejects.toEqual(expect.objectContaining({ code: 'locked', vm: true }));
    expect(await adenaContract(api, [])).toMatch(/=$/);
    await expect(adenaContract(api, [])).rejects.toBeInstanceOf(NetError);
  });
});

describe('AdenaHubSigner with no hub', () => {
  it('refuses before Adena is asked anything', async () => {
    const { api, calls } = fake({});
    const signer = new AdenaHubSigner(api, chainConfig({ network: 'onyx' }), MASTER);
    await expect(signer.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toThrow(/VITE_TB_HUB/);
    expect(calls).toEqual([]);
  });
});
