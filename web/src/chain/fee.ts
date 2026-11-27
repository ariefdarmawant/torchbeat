// The gas and fee every Adena DoContract request carries. Left out, Adena
// v1.22.5 falls back to its own defaults (2,000,000,000 gas for 100000ugnot,
// in createDocument) and, for session messages, sends them unchanged: under
// Onyx's 1ugnot/1000gas block price, so Onyx refused every sign-in
// ("insufficient fees ... as block gas price", tm2 auth ante.go).
//
// gas_wanted comes from simulating the exact messages: .app/simulate does not
// verify signatures for MsgCall and the session messages (gno.land's
// RequireSigForSimulate covers only code-bearing ones), so an unsigned tx
// simulates with the account's stored public key. An account with no public key
// on chain yet (its first tx) cannot be simulated that way; the caller's
// measured budget stands in. The fee is gas_wanted at the chain's live price,
// rounded up; a price that cannot be read fails the request (Rpc.gasPrice).

import { MsgCall, MsgCreateSession, MsgRevokeSession } from '@gnolang/gno-js-client';
import { ResponseDeliverTx, Tx, type Any } from '@gnolang/tm2-js-client';
import type { AdenaMessage } from './adena';
import { NetError, base64ToBytes, chainError, type Rpc, type SessionError, type TxError } from './rpc';

/** DoContract's gas fields, as Adena takes them: gasWanted in gas units, gasFee in ugnot. */
export interface AdenaFee {
  gasWanted: number;
  gasFee: number;
}

/** The node reads a fee takes. */
export type FeeRpc = Pick<Rpc, 'account' | 'gasPrice' | 'abciBytes'>;

/**
 * The gas limit simulations run under: room for any call the client makes,
 * under every block limit it meets (Onyx 3,000,000,000, gnodev 10,000,000,000;
 * Adena simulates at 2,000,000,000). A simulation runs metered (ante.go
 * SetGasMeter), so the limit has to cover the call.
 */
export const SIMULATE_GAS = 1_000_000_000;

/** A real signature's size, so the simulated tx is as long as the signed one (gas is charged per byte). */
const SIGNATURE_BYTES = 64;

const sessionKey = (k: { type_url: string; value: string }) => ({ type_url: k.type_url, value: base64ToBytes(k.value) });

/** A message as Adena is sent it (amino JSON) back to the proto Any the chain takes. */
export function adenaMessageAny(m: AdenaMessage): Any {
  const v = m.value as Record<string, any>;
  switch (m.type) {
    case '/vm.m_call':
      return {
        type_url: m.type,
        value: MsgCall.encode({ caller: v.caller, send: v.send ?? '', max_deposit: v.max_deposit ?? '', pkg_path: v.pkg_path, func: v.func, args: v.args ?? [] }).finish(),
      };
    case '/auth.m_create_session':
      return {
        type_url: m.type,
        value: MsgCreateSession.encode({
          creator: v.creator,
          session_key: sessionKey(v.session_key),
          expires_at: BigInt(v.expires_at),
          allow_paths: v.allow_paths ?? [],
          spend_limit: v.spend_limit ?? '',
          spend_period: BigInt(v.spend_period ?? 0),
        }).finish(),
      };
    case '/auth.m_revoke_session':
      return { type_url: m.type, value: MsgRevokeSession.encode({ creator: v.creator, session_key: sessionKey(v.session_key) }).finish() };
    default:
      throw new Error(`no encoder for ${m.type}`);
  }
}

/** The address that signs a message: a call's caller, a session message's creator. */
function signerOf(m: AdenaMessage): string {
  const v = m.value as { caller?: string; creator?: string };
  return String(v.caller ?? v.creator ?? '');
}

/** Runs tx through .app/simulate (signatures are not checked there for these messages). */
/**
 * The ugnot a simulation locks as storage deposits: field 2 (the deposit as a
 * coin string, e.g. "760700ugnot") of each /tm.StorageDepositEvent, as gnodev
 * encodes it. A session pays these out of its allowance, like the fee.
 */
export function storageDeposit(events: Any[]): bigint {
  let sum = 0n;
  for (const e of events) {
    if (e.type_url !== '/tm.StorageDepositEvent') continue;
    sum += BigInt(/^(\d+)ugnot$/.exec(protoString(e.value, 2) ?? '')?.[1] ?? '0');
  }
  return sum;
}

/** The first length-delimited `field` of a protobuf/amino message as text; undefined if absent or malformed. */
function protoString(b: Uint8Array, field: number): string | undefined {
  let i = 0;
  const varint = (): number => {
    let n = 0;
    for (let shift = 0; ; shift += 7) {
      const x = b[i++];
      if (x === undefined || shift > 63) throw new RangeError('truncated varint');
      n += (x & 0x7f) * 2 ** shift;
      if (!(x & 0x80)) return n;
    }
  };
  try {
    while (i < b.length) {
      const key = varint();
      const wire = key % 8;
      if (wire === 0) varint();
      else if (wire === 1) i += 8;
      else if (wire === 5) i += 4;
      else if (wire === 2) {
        const len = varint();
        if (i + len > b.length) return undefined;
        if (Math.floor(key / 8) === field) return new TextDecoder().decode(b.subarray(i, i + len));
        i += len;
      } else return undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function simulate(
  rpc: Pick<Rpc, 'abciBytes'>,
  tx: Tx,
): Promise<{ gasUsed: number; deposit?: bigint; error?: TxError | SessionError }> {
  const r = await rpc.abciBytes('.app/simulate', Tx.encode(tx).finish());
  if (r.error) return { gasUsed: 0, error: r.error };
  if (!r.value) throw new NetError('simulate: empty response');
  const res = ResponseDeliverTx.decode(base64ToBytes(r.value));
  const base = res.response_base;
  const gasUsed = Number(res.gas_used);
  if (base?.error?.type_url) return { gasUsed, error: chainError({ '@type': base.error.type_url }, base.log ?? '') };
  return { gasUsed, deposit: storageDeposit(base?.events ?? []) };
}

/**
 * `gas` at the chain price, rounded up: the chain accepts a fee when
 * fee x price.gas >= gas x price.amount. At least 1 ugnot, since Adena
 * replaces a 0 fee with its own default.
 */
export function feeFor(gas: bigint, price: { gas: bigint; amount: bigint }): bigint {
  const fee = (gas * price.amount + price.gas - 1n) / price.gas;
  return fee > 0n ? fee : 1n;
}

/**
 * The gas and fee for sending `messages` through Adena. Simulated when the
 * signer's public key is on chain (gas used x1.3); else `budget`, the caller's
 * measured gas for these messages with headroom. A simulation the chain refuses
 * throws that refusal (TxError or SessionError): signing it would only fail.
 * A price read that fails throws GasPriceError. Nothing is sent here.
 */
export async function adenaFee(rpc: FeeRpc, messages: AdenaMessage[], o: { budget: number; memo?: string }): Promise<AdenaFee> {
  if (!messages.length) throw new Error('adenaFee: no messages');
  const signer = signerOf(messages[0]!);
  if (!signer || messages.some((m) => signerOf(m) !== signer)) throw new Error('adenaFee: Adena signs for one signer; these messages name several');

  let gas = BigInt(Math.ceil(o.budget));
  const acct = await rpc.account(signer);
  if (acct?.hasPubKey) {
    const tx: Tx = {
      messages: messages.map(adenaMessageAny),
      fee: { gas_wanted: BigInt(SIMULATE_GAS), gas_fee: '1ugnot' },
      signatures: [{ pub_key: undefined, signature: new Uint8Array(SIGNATURE_BYTES), session_addr: '' }],
      memo: o.memo ?? '',
    };
    const sim = await simulate(rpc, tx);
    if (sim.error) throw sim.error;
    // gas used x1.3 (Adena's own margin is 1.2), in integers and rounded up.
    if (sim.gasUsed > 0) gas = (BigInt(sim.gasUsed) * 13n + 9n) / 10n;
  }
  const fee = feeFor(gas, await rpc.gasPrice());
  return { gasWanted: Number(gas), gasFee: Number(fee) };
}
