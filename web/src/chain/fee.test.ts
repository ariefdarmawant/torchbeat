import { describe, expect, it } from 'vitest';
import { MsgCall, MsgCreateSession, MsgRevokeSession } from '@gnolang/gno-js-client';
import { ResponseDeliverTx, Tx } from '@gnolang/tm2-js-client';
import type { AdenaMessage } from './adena';
import { SIMULATE_GAS, adenaFee, adenaMessageAny, simulate, storageDeposit, type FeeRpc } from './fee';
import { GasPriceError, NetError, TxError, base64ToBytes, bytesToBase64, type AccountInfo } from './rpc';

const MASTER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const KEY = { type_url: '/tm.PubKeySecp256k1', value: bytesToBase64(new Uint8Array([10, 33, ...new Uint8Array(33).fill(2)])) };
const call = (func: string, args: string[] = [], send = ''): AdenaMessage => ({
  type: '/vm.m_call',
  value: { caller: MASTER, send, max_deposit: '', pkg_path: 'gno.land/r/tbdev/torchbeat/v1', func, args },
});
const create: AdenaMessage = {
  type: '/auth.m_create_session',
  value: { creator: MASTER, session_key: KEY, expires_at: '1800000000', allow_paths: ['vm/exec:gno.land/r/a/b'], spend_limit: '50000000ugnot', spend_period: '0' },
};
const revoke: AdenaMessage = { type: '/auth.m_revoke_session', value: { creator: MASTER, session_key: KEY } };

/** A node stub: the master's account (with or without a public key on chain), the gas price, and a simulation at `gasUsed`. */
function node(o: { pubKey?: boolean; account?: AccountInfo | null; gasUsed?: number; price?: () => Promise<{ gas: bigint; amount: bigint }>; simError?: TxError } = {}) {
  const simulated: Tx[] = [];
  const rpc: FeeRpc = {
    account: async () => (o.account !== undefined ? o.account : { accountNumber: '7', sequence: '3', hasPubKey: o.pubKey ?? true }),
    gasPrice: o.price ?? (async () => ({ gas: 1000n, amount: 1n })),
    abciBytes: async (path, data) => {
      expect(path).toBe('.app/simulate');
      simulated.push(Tx.decode(data));
      if (o.simError) return { data: null, value: null, error: o.simError };
      const res = ResponseDeliverTx.fromPartial({ gas_used: BigInt(o.gasUsed ?? 1_000_000), gas_wanted: 0n });
      return { data: null, value: bytesToBase64(ResponseDeliverTx.encode(res).finish()) };
    },
  };
  return { rpc, simulated };
}

// Verbatim from a gnodev simulation of a session-signed Commit, then of a Reveal: the realm's storage deposit events
// (field 1 bytes delta, field 2 the deposit as a coin string, field 3 the realm) and an ordinary realm event.
const hex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));
const COMMIT_DEPOSIT = { type_url: '/tm.StorageDepositEvent', value: hex('08ee76120b37363037303075676e6f741a1d676e6f2e6c616e642f722f74626465762f746f726368626561742f7631') };
const REVEAL_DEPOSIT = { type_url: '/tm.StorageDepositEvent', value: hex('08c025120b32343030303075676e6f741a1d676e6f2e6c616e642f722f74626465762f746f726368626561742f7631') };
const REALM_EVENT = { type_url: '/tm.Event', value: hex('0a05436c656172') };

describe('storageDeposit', () => {
  it('sums the ugnot the simulation locks as storage deposits, and ignores other events', () => {
    expect(storageDeposit([COMMIT_DEPOSIT])).toBe(760_700n);
    expect(storageDeposit([REALM_EVENT, COMMIT_DEPOSIT, REVEAL_DEPOSIT])).toBe(1_000_700n);
    expect(storageDeposit([])).toBe(0n);
  });

  it('is returned by simulate', async () => {
    const res = ResponseDeliverTx.fromPartial({ gas_used: 5n, response_base: { events: [REALM_EVENT, COMMIT_DEPOSIT] } });
    const rpc = { abciBytes: async () => ({ data: null, value: bytesToBase64(ResponseDeliverTx.encode(res).finish()) }) };
    expect(await simulate(rpc, Tx.fromPartial({}))).toEqual({ gasUsed: 5, deposit: 760_700n });
  });
});

describe('adenaMessageAny', () => {
  it('encodes each message Adena is sent as the proto Any the chain takes', () => {
    const c = adenaMessageAny(call('Reveal', ['r', '22'], '5ugnot'));
    expect(c.type_url).toBe('/vm.m_call');
    expect(MsgCall.decode(c.value)).toMatchObject({ caller: MASTER, send: '5ugnot', pkg_path: 'gno.land/r/tbdev/torchbeat/v1', func: 'Reveal', args: ['r', '22'] });

    const s = MsgCreateSession.decode(adenaMessageAny(create).value);
    expect(s).toMatchObject({ creator: MASTER, expires_at: 1_800_000_000n, allow_paths: ['vm/exec:gno.land/r/a/b'], spend_limit: '50000000ugnot', spend_period: 0n });
    expect(s.session_key).toEqual({ type_url: KEY.type_url, value: base64ToBytes(KEY.value) });

    const r = MsgRevokeSession.decode(adenaMessageAny(revoke).value);
    expect(r).toMatchObject({ creator: MASTER, session_key: { type_url: KEY.type_url, value: base64ToBytes(KEY.value) } });
  });

  it('refuses a message type it cannot encode', () => {
    expect(() => adenaMessageAny({ type: '/bank.MsgSend', value: {} })).toThrow(/bank\.MsgSend/);
  });
});

describe('adenaFee', () => {
  it('simulates the exact messages as the signer (stored public key, unverified signature) and asks gas used x1.3 at the live price', async () => {
    const { rpc, simulated } = node({ gasUsed: 1_000_000 });
    const fee = await adenaFee(rpc, [revoke, create], { budget: 9_000_000, memo: 'torchbeat session' });
    expect(fee).toEqual({ gasWanted: 1_300_000, gasFee: 1300 });
    expect(simulated).toHaveLength(1);
    const tx = simulated[0]!;
    expect(tx.messages).toEqual([adenaMessageAny(revoke), adenaMessageAny(create)]);
    expect(tx.memo).toBe('torchbeat session');
    expect(tx.fee?.gas_wanted).toBe(BigInt(SIMULATE_GAS));
    // One signature, sized like a real one, with no key: the chain uses the account's stored key and does not verify it.
    expect(tx.signatures).toHaveLength(1);
    expect(tx.signatures[0]!.pub_key).toBeUndefined();
    expect(tx.signatures[0]!.signature).toHaveLength(64);
  });

  it('rounds the gas and the fee up, so the fee never falls under the chain price', async () => {
    // 1_000_001 x 1.3 = 1_300_001.3 -> 1_300_002 gas; at 3ugnot/1000gas that is 3900.006 -> 3901 ugnot.
    const { rpc } = node({ gasUsed: 1_000_001, price: async () => ({ gas: 1000n, amount: 3n }) });
    const fee = await adenaFee(rpc, [call('Commit', ['r', 'h'])], { budget: 20_000_000 });
    expect(fee).toEqual({ gasWanted: 1_300_002, gasFee: 3901 });
    expect(fee.gasFee * 1000).toBeGreaterThanOrEqual(fee.gasWanted * 3);
  });

  it('uses the budget when the account has no public key on chain yet (its first tx cannot be simulated)', async () => {
    const { rpc, simulated } = node({ pubKey: false });
    expect(await adenaFee(rpc, [create], { budget: 3_000_000 })).toEqual({ gasWanted: 3_000_000, gasFee: 3000 });
    expect(simulated).toHaveLength(0);
    // An account the chain has never seen likewise.
    const unseen = node({ account: null });
    expect(await adenaFee(unseen.rpc, [create], { budget: 3_000_001 })).toEqual({ gasWanted: 3_000_001, gasFee: 3001 });
  });

  it('asks at least 1 ugnot on a free chain (Adena swaps a 0 fee for its own default)', async () => {
    const { rpc } = node({ price: async () => ({ gas: 1000n, amount: 0n }) });
    expect((await adenaFee(rpc, [revoke], { budget: 2_000_000 })).gasFee).toBe(1);
  });

  it('fails when the price cannot be read, rather than send a guess', async () => {
    const { rpc } = node({ price: async () => Promise.reject(new GasPriceError('auth/gasprice: unreadable')) });
    await expect(adenaFee(rpc, [create], { budget: 3_000_000 })).rejects.toBeInstanceOf(GasPriceError);
  });

  it('throws the chain refusal a simulation shows (nothing worth signing)', async () => {
    const refusal = new TxError('already taken', true);
    const { rpc } = node({ simError: refusal });
    await expect(adenaFee(rpc, [call('Register', ['nym-arief123'])], { budget: 60_000_000 })).rejects.toBe(refusal);
  });

  it('a network failure while simulating is a NetError (nothing was sent)', async () => {
    const { rpc } = node();
    rpc.abciBytes = async () => Promise.reject(new NetError('abci_query: timeout'));
    await expect(adenaFee(rpc, [revoke], { budget: 2_000_000 })).rejects.toBeInstanceOf(NetError);
  });

  it('refuses no messages, or messages from more than one signer', async () => {
    const { rpc } = node();
    await expect(adenaFee(rpc, [], { budget: 1 })).rejects.toThrow(/no messages/);
    const other = { ...revoke, value: { ...revoke.value, creator: 'g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq' } };
    await expect(adenaFee(rpc, [create, other], { budget: 1 })).rejects.toThrow(/one signer/);
  });
});
