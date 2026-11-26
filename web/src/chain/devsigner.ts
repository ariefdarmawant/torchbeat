// LOCAL DEVELOPMENT ONLY. Signs hub calls with a raw key derived from the
// TB_DEV_MNEMONIC build variable, so the gnodev smoke can save runs without
// Adena. ui/shell.ts imports this (dynamically) only inside a branch on
// __TB_DEV_MNEMONIC__, which vite.config.ts sets to the mnemonic only for the
// `local` preset. In any other build the constant is "", the branch is dead
// code, and this chunk is not emitted (scripts/smoke-world.mjs checks it).

import { MsgCall } from '@gnolang/gno-js-client';
import { Wallet, generateKeyPair } from '@gnolang/tm2-js-client';
import type { ChainConfig } from './config';
import { KeyHubSigner, sendSigned } from './session';
import type { Rpc } from './rpc';

export async function devSigner(rpc: Rpc, cfg: ChainConfig, mnemonic: string): Promise<KeyHubSigner> {
  if (cfg.network !== 'local') throw new Error('the dev key is for the local network only');
  const { privateKey } = await generateKeyPair(mnemonic, 0);
  const master = await (await Wallet.fromPrivateKey(privateKey)).getAddress();
  return new KeyHubSigner({ rpc, cfg, master, privateKey, session: false });
}

/**
 * Calls any realm function as the dev key and returns the tx hash (the Forge's
 * local Publish path). Same local-only guard as devSigner.
 */
export async function devCall(rpc: Rpc, cfg: ChainConfig, mnemonic: string, pkgPath: string, func: string, args: string[]): Promise<string> {
  if (cfg.network !== 'local') throw new Error('the dev key is for the local network only');
  const { privateKey } = await generateKeyPair(mnemonic, 0);
  const caller = await (await Wallet.fromPrivateKey(privateKey)).getAddress();
  const msg = { caller, send: '', max_deposit: '', pkg_path: pkgPath, func, args };
  return sendSigned(rpc, cfg, privateKey, [{ type_url: '/vm.m_call', value: MsgCall.encode(msg).finish() }], { gas_wanted: 300_000_000n, gas_fee: '3000000ugnot' });
}
