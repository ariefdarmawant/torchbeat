import { describe, expect, it } from 'vitest';
import { AdenaHubSigner, WALLET_CALL_GAS, WalletError, adenaConnect, adenaContract, ensureNetwork, type AdenaApi } from './adena';
import { chainConfig } from './config';
import { GasPriceError, NetError } from './rpc';
import { feeNode, meetsPrice } from '../test/feenode';

const cfg = chainConfig({ network: 'onyx', hub: 'gno.land/r/tbdev/torchbeat/v1' });
const MASTER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const ok = (data: Record<string, unknown> = {}, type = 'SUCCESS') => ({ code: 0, status: 'success' as const, type, message: '', data });
const FEE = { gasWanted: 1_000_000, gasFee: 1000 };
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

  it('sends a hub call as the player, with the simulated gas and its fee at the live price, and returns the hash in base64', async () => {
    const { api, calls } = fake({ DoContract: [ok({ hash: '5CE48267E457E4EE520AC0E357B278C8D66339667EA014D0943907C9A759F9F5' })] });
    const { rpc, simulated } = feeNode({ gasUsed: 40_000_000 });
    const signer = new AdenaHubSigner(api, rpc, cfg, MASTER);
    expect(signer.master).toBe(MASTER);
    const { hash } = await signer.send({ func: 'Reveal', args: ['r', '22', '0', 's'] });
    expect(hash).toBe('XOSCZ+RX5O5SCsDjV7J4yNZjOWZ+oBTQlDkHyadZ+fU=');
    const msg = { type: '/vm.m_call', value: { caller: MASTER, send: '', max_deposit: '', pkg_path: cfg.hubPath, func: 'Reveal', args: ['r', '22', '0', 's'] } };
    expect(calls[0]![1]).toEqual({ messages: [msg], memo: 'torchbeat', gasWanted: 52_000_000, gasFee: 52_000 });
    expect(meetsPrice(calls[0]![1] as object)).toBe(true);
    expect(simulated).toHaveLength(1);
  });

  it('gives a wallet call its budget when the account has no public key on chain yet, priced live', async () => {
    const { api, calls } = fake({ DoContract: [ok({ hash: 'ab'.repeat(32) }), ok({ hash: 'ab'.repeat(32) })] });
    const price = async () => ({ gas: 1000n, amount: 2n });
    const signer = new AdenaHubSigner(api, feeNode({ pubKey: false, price }).rpc, cfg, MASTER);
    await signer.send({ func: 'Reveal', args: ['r', '22', '0', 's'] });
    await signer.send({ pkg: cfg.descentPath!, func: 'Start', args: [] });
    expect(calls.map(([, p]) => p)).toEqual([
      expect.objectContaining({ gasWanted: WALLET_CALL_GAS.Reveal, gasFee: (WALLET_CALL_GAS.Reveal * 2) / 1000 }),
      expect.objectContaining({ gasWanted: WALLET_CALL_GAS.Start, gasFee: (WALLET_CALL_GAS.Start * 2) / 1000 }),
    ]);
    expect(calls.every(([, p]) => meetsPrice(p as object, 1000n, 2n))).toBe(true);
  });

  it('asks Adena nothing when the gas price cannot be read', async () => {
    const { api, calls } = fake({});
    const signer = new AdenaHubSigner(api, feeNode({ price: () => Promise.reject(new GasPriceError('unreadable')) }).rpc, cfg, MASTER);
    await expect(signer.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toBeInstanceOf(GasPriceError);
    expect(calls).toEqual([]);
  });

  it('passes the fee to DoContract as Adena takes it (gasWanted in gas, gasFee in ugnot)', async () => {
    const { api, calls } = fake({ DoContract: [ok({ hash: 'ab'.repeat(32) })] });
    await adenaContract(api, [], { gasWanted: 3_000_000, gasFee: 3000 }, 'm');
    expect(calls[0]![1]).toEqual({ messages: [], memo: 'm', gasWanted: 3_000_000, gasFee: 3000 });
  });

  it.each([
    [4000, 'TRANSACTION_REJECTED', 'cancelled'],
    [2000, 'WALLET_LOCKED', 'locked'],
    [1001, 'UNRESOLVED_TRANSACTION_EXISTS', 'busy'],
    [1000, 'NOT_CONNECTED', 'not-connected'],
  ])('maps code %i (%s) to WalletError %s', async (code, type, kind) => {
    const { api } = fake({ DoContract: [no(code, type)] });
    const err = await adenaContract(api, [], FEE).catch((e) => e);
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
    await expect(adenaContract(api, [], FEE)).rejects.toEqual(expect.objectContaining({ code: 'locked', vm: true }));
    expect(await adenaContract(api, [], FEE)).toMatch(/=$/);
    await expect(adenaContract(api, [], FEE)).rejects.toBeInstanceOf(NetError);
  });
});

describe('WALLET_CALL_GAS', () => {
  // Measured on gnodev 2026-11-27 (see adena.ts): each budget is at least twice the most a call used.
  it.each([
    ['Commit', 9_475_351],
    ['Cancel', 6_326_592],
    ['Start', 9_653_246],
    ['Post', 7_688_724],
    ['Reveal', 98_000_000],
  ] as const)('%s allows at least twice its measured gas', (func, measured) => {
    expect(WALLET_CALL_GAS[func]).toBeGreaterThanOrEqual(2 * measured);
  });
});

describe('AdenaHubSigner with no hub', () => {
  it('refuses before Adena is asked anything', async () => {
    const { api, calls } = fake({});
    const signer = new AdenaHubSigner(api, feeNode().rpc, chainConfig({ network: 'onyx' }), MASTER);
    await expect(signer.send({ func: 'Commit', args: ['r', 'h'] })).rejects.toThrow(/VITE_TB_HUB/);
    expect(calls).toEqual([]);
  });
});
