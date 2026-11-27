// Test-only: the three node reads an Adena fee takes (the signer's account,
// .app/simulate and auth/gasprice), answered from options, recording each
// simulated tx.
import { ResponseDeliverTx, Tx } from '@gnolang/tm2-js-client';
import type { FeeRpc } from '../chain/fee';
import { bytesToBase64, type AccountInfo, type SessionError, type TxError } from '../chain/rpc';

export interface FeeNodeOptions {
  /** Whether the signer's public key is on chain (default true: its txs are simulated). */
  pubKey?: boolean;
  /** Gas a simulation reports (default 1_000_000). */
  gasUsed?: number;
  /** The chain price (default 1ugnot per 1000 gas); a rejection stands for a failed read. */
  price?: () => Promise<{ gas: bigint; amount: bigint }>;
  simError?: TxError | SessionError;
}

export function feeNode(o: FeeNodeOptions = {}) {
  const simulated: Tx[] = [];
  const rpc: FeeRpc = {
    account: async (): Promise<AccountInfo> => ({ accountNumber: '7', sequence: '3', hasPubKey: o.pubKey ?? true }),
    gasPrice: o.price ?? (async () => ({ gas: 1000n, amount: 1n })),
    abciBytes: async (_path, data) => {
      simulated.push(Tx.decode(data));
      if (o.simError) return { data: null, value: null, error: o.simError };
      const res = ResponseDeliverTx.fromPartial({ gas_used: BigInt(o.gasUsed ?? 1_000_000), gas_wanted: 0n });
      return { data: null, value: bytesToBase64(ResponseDeliverTx.encode(res).finish()) };
    },
  };
  return { rpc, simulated };
}

/** Whether an Adena request's fee meets `amount` ugnot per `gas` (the chain's own comparison, cross-multiplied). */
export function meetsPrice(p: { gasWanted?: number; gasFee?: number }, gas = 1000n, amount = 1n): boolean {
  if (!p.gasWanted || p.gasFee === undefined) return false;
  return BigInt(p.gasFee) * gas >= BigInt(p.gasWanted) * amount;
}
