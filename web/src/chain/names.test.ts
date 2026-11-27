import { describe, expect, it } from 'vitest';
import type { AdenaApi } from './adena';
import { chainConfig } from './config';
import { ClaimPending, NAMEREG, REGISTER_GAS, claimErrorText, claimName, registerPrice, registeredName, validNym, type ClaimDeps } from './names';
import { GasPriceError, NetError, TxError } from './rpc';
import { feeNode, meetsPrice } from '../test/feenode';

const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const HASH = '5CE48267E457E4EE520AC0E357B278C8D66339667EA014D0943907C9A759F9F5';

describe('validNym', () => {
  it('accepts the Open Nym format: nym-, 5 to 13 lowercase letters, 3 digits', () => {
    for (const ok of ['nym-arief123', 'nym-abcde000', 'nym-abcdefghijklm999', 'nym-giggles123']) expect(validNym(ok), ok).toBeNull();
  });

  it('rejects the brief’s cases, each in plain words', () => {
    expect(validNym('arief')).toMatch(/start with nym-/);
    expect(validNym('nym-ab123')).toMatch(/5 to 13 letters/);
    expect(validNym('nym-gnoabc123')).toMatch(/cannot start with/);
    expect(validNym('nym-Abcde123')).toMatch(/lowercase/);
  });

  it('mirrors the rest of the realm’s format rule', () => {
    expect(validNym('')).toMatch(/like nym-/);
    expect(validNym('nym-abcdefghijklmn123')).toMatch(/5 to 13 letters/); // 14 letters
    expect(validNym('nym-abcde12')).toMatch(/3 digits/);
    expect(validNym('nym-abcde1234')).toMatch(/3 digits/);
    expect(validNym('nym-abcde')).toMatch(/3 digits/);
    expect(validNym('nym-ab1cd123')).toMatch(/letters first/);
    expect(validNym('nym-abc_de123')).toMatch(/only lowercase letters and digits/);
    expect(validNym('nym-abcde123 ')).toMatch(/only lowercase letters and digits/);
    expect(validNym('nym-abcde１２３')).not.toBeNull(); // full-width digits are not \d
    expect(validNym('NYM-abcde123')).toMatch(/start with nym-/);
  });

  it('refuses the reserved prefixes, as the realm lists them', () => {
    for (const p of ['gl', 'gno', 'atom', 'atone', 'photon', 'cosmos']) {
      const name = `nym-${(p + 'abcde').slice(0, Math.max(5, p.length))}123`;
      expect(validNym(name), name).toMatch(/cannot start with gl, g1, gno, atom, atone, photon or cosmos/);
    }
  });

  it('refuses reserved role names, plurals and confusable spellings (canonical form)', () => {
    expect(validNym('nym-admin123')).toMatch(/reserved/);
    expect(validNym('nym-admins123')).toMatch(/reserved/); // the implicit plural
    expect(validNym('nym-iocai123')).toMatch(/reserved/); // canonical "local" (l reads as i)
    expect(validNym('nym-support123')).toMatch(/reserved/);
    expect(validNym('nym-supporter123')).toBeNull();
  });

  it('has no em dash in what it says', () => {
    for (const n of ['', 'x', 'nym-ab123', 'nym-gnoabc123', 'nym-admin123', 'nym-Abcde123', 'nym-ab1cd123']) expect(validNym(n) ?? '').not.toMatch(/—/);
  });
});

describe('registerPrice', () => {
  it('reads the realm’s price in ugnot', async () => {
    const asked: string[] = [];
    const rpc = { qeval: async (pkg: string, expr: string) => (asked.push(`${pkg}.${expr}`), '(5000000 int64)') };
    expect(await registerPrice(rpc)).toBe(5_000_000n);
    expect(asked).toEqual([`${NAMEREG}.registerPrice`]);
  });

  it('is null when the price cannot be read', async () => {
    expect(await registerPrice({ qeval: async () => '("x" string)' })).toBeNull();
    expect(await registerPrice({ qeval: async () => Promise.reject(new NetError('down')) })).toBeNull();
  });
});

/** A window.adena whose DoContract answers from a queue, recording the calls. */
function adena(...replies: unknown[]) {
  const calls: unknown[] = [];
  const api = {
    DoContract: async (p: unknown) => {
      calls.push(p);
      return replies.shift();
    },
  } as unknown as AdenaApi;
  return { api, calls };
}

const ok = { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: HASH } };

function deps(api: AdenaApi, o: Partial<ClaimDeps> = {}): ClaimDeps {
  let h = 1;
  return {
    adena: api,
    rpc: feeNode().rpc,
    caller: ME,
    price: async () => 0n,
    waitTx: async () => ({ height: 7 }),
    nameOf: async () => null,
    height: async () => h++,
    pollMs: 1,
    ...o,
  };
}

const rejected = { code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'The transaction has been rejected by the user.', data: {} };

describe('claimName', () => {
  it('sends exactly one MsgCall to namereg Register, with nothing attached at price 0', async () => {
    const { api, calls } = adena(ok);
    await claimName(deps(api), 'nym-arief123');
    expect(calls).toEqual([
      {
        messages: [{ type: '/vm.m_call', value: { caller: ME, send: '', max_deposit: '', pkg_path: 'gno.land/r/sys/namereg/v0', func: 'Register', args: ['nym-arief123'] } }],
        memo: 'torchbeat',
        gasWanted: 1_300_000, // the simulation's 1M gas x1.3
        gasFee: 1300,
      },
    ]);
  });

  it('asks a fee that meets the live price: simulated when it can be, else the Register budget', async () => {
    const price = async () => ({ gas: 1000n, amount: 5n });
    const sim = adena(ok);
    const { rpc, simulated } = feeNode({ gasUsed: 28_658_245, price });
    await claimName(deps(sim.api, { rpc }), 'nym-arief123');
    expect(simulated).toHaveLength(1);
    expect(sim.calls[0]).toMatchObject({ gasWanted: 37_255_719, gasFee: 186_279 });
    expect(meetsPrice(sim.calls[0] as object, 1000n, 5n)).toBe(true);

    // A first tx: no public key on chain to simulate with.
    const fresh = adena(ok);
    await claimName(deps(fresh.api, { rpc: feeNode({ pubKey: false, price }).rpc }), 'nym-arief123');
    expect(fresh.calls[0]).toMatchObject({ gasWanted: REGISTER_GAS, gasFee: (REGISTER_GAS * 5) / 1000 });
    // Measured on gnodev: 28.7M for a first Register, 29.9M after; the budget is at least twice that.
    expect(REGISTER_GAS).toBeGreaterThanOrEqual(2 * 29_907_856);
  });

  it('asks Adena nothing when the gas price cannot be read', async () => {
    const { api, calls } = adena(ok);
    const rpc = feeNode({ price: () => Promise.reject(new GasPriceError('unreadable')) }).rpc;
    await expect(claimName(deps(api, { rpc }), 'nym-arief123')).rejects.toBeInstanceOf(GasPriceError);
    expect(calls).toEqual([]);
  });

  it('attaches exactly the price the realm asks', async () => {
    const { api, calls } = adena(ok);
    await claimName(deps(api, { price: async () => 2_500_000n }), 'nym-arief123');
    expect((calls[0] as { messages: { value: { send: string } }[] }).messages[0]!.value.send).toBe('2500000ugnot');
  });

  it('sends nothing when the price cannot be read (the default is free)', async () => {
    const { api, calls } = adena(ok);
    await claimName(deps(api, { price: async () => null }), 'nym-arief123');
    expect((calls[0] as { messages: { value: { send: string } }[] }).messages[0]!.value.send).toBe('');
  });

  it('checks the name before Adena is asked anything', async () => {
    const { api, calls } = adena();
    await expect(claimName(deps(api), 'arief')).rejects.toThrow(/start with nym-/);
    expect(calls).toEqual([]);
  });

  it('throws the realm’s refusal from the block', async () => {
    const { api } = adena(ok);
    const refusal = new TxError('r/sys/users: name/Alias already taken', true);
    await expect(claimName(deps(api, { waitTx: async () => ({ height: 7, error: refusal }) }), 'nym-arief123')).rejects.toBe(refusal);
  });

  it('says it is pending when the block was not seen in time', async () => {
    const { api } = adena(ok);
    const err = await claimName(deps(api, { waitTx: () => Promise.reject(new NetError('not included in time')) }), 'nym-arief123').catch((e) => e);
    expect(err).toBeInstanceOf(ClaimPending);
  });
});

describe('claimName when Adena reports a failure', () => {
  it('reports the name as claimed when the chain shows it registered to the caller', async () => {
    const { api, calls } = adena(rejected);
    let reads = 0;
    const waited: string[] = [];
    await claimName(deps(api, { nameOf: async (a) => (a === ME && ++reads >= 2 ? 'nym-arief123' : null), waitTx: async (h) => (waited.push(h), { height: 7 }) }), 'nym-arief123');
    expect(calls).toHaveLength(1);
    expect(waited).toEqual([]); // no hash to wait for: the registry already answered
  });

  it('is not fooled by another name on the account', async () => {
    const { api } = adena({ ...rejected, type: 'NETWORK_TIMEOUT', code: 4001 });
    await expect(claimName(deps(api, { nameOf: async () => 'nym-other999' }), 'nym-arief123')).rejects.toBeInstanceOf(NetError);
  });

  it('still reports a cancel when nothing landed', async () => {
    const { api, calls } = adena(rejected);
    await expect(claimName(deps(api), 'nym-arief123')).rejects.toMatchObject({ name: 'WalletError', kind: 'cancelled' });
    expect(calls).toHaveLength(1);
  });
});

describe('registeredName', () => {
  it('reads the address\'s r/sys/users name, null when it has none, and throws when the node cannot be asked', async () => {
    const asked: string[] = [];
    expect(await registeredName({ qevalString: async (p, e) => (asked.push(`${p}.${e}`), 'nym-arief123') }, ME)).toBe('nym-arief123');
    expect(asked).toEqual([`gno.land/r/sys/users.ResolveAddress(address("${ME}")).Name()`]);
    expect(await registeredName({ qevalString: async () => Promise.reject(new TxError('nil pointer dereference', true)) }, ME)).toBeNull();
    await expect(registeredName({ qevalString: async () => Promise.reject(new NetError('down')) }, ME)).rejects.toBeInstanceOf(NetError);
  });
});

describe('claimErrorText', () => {
  const cfg = chainConfig({ network: 'onyx' });

  it('says the registry now charges and links its page on an invalid payment', async () => {
    const failed = {
      code: 4001,
      status: 'failure',
      type: 'TRANSACTION_FAILED',
      message: '',
      data: { hash: HASH, error: 'UnauthorizedError: x', log: 'VM panic: r/gnoland/users: invalid payment amount: must send exactly 1000000 ugnot\n' },
    };
    const { api } = adena(failed);
    const err = await claimName(deps(api), 'nym-arief123').catch((e) => e);
    expect(claimErrorText(err, cfg)).toEqual({
      text: 'The name registry now charges a fee. See its page on gno.land.',
      href: 'https://onyx.testnets.gno.land/r/sys/namereg/v0',
    });
  });

  it('puts the realm’s other refusals in plain words', () => {
    const t = (code: string) => claimErrorText(new TxError(code, true), cfg)?.text;
    expect(t('r/sys/users: name/Alias already taken')).toMatch(/taken/);
    expect(t('r/sys/users: name collides with a confusable variant of an existing name')).toMatch(/taken/);
    expect(t('r/sys/users: username for this address already registered - try creating an Alias')).toMatch(/already has a name/);
    expect(t('r/gnoland/users: paused')).toMatch(/paused/);
    expect(t('namereg: stem matches a reserved role name')).toMatch(/refused/);
    expect(claimErrorText(new TxError('vm.InvalidPkgPathError', false), cfg)?.text).toMatch(/no name registry/);
    expect(claimErrorText(new ClaimPending(), cfg)?.text).toMatch(/not confirmed yet/);
    expect(claimErrorText(new NetError('down'), cfg)?.text).toMatch(/Could not reach gno.land/);
    expect(claimErrorText(new Error('something else'), cfg)).toBeNull();
  });
});
