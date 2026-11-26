// LOCAL DEVELOPMENT ONLY. Signs hub calls with a raw key derived from
// VITE_DEV_MNEMONIC so the gnodev smoke can save runs without Adena. main.ts
// imports this only when the build's __TB_DEV_MNEMONIC__ is non-empty, which
// vite.config.ts allows only for the `local` network preset; an onyx build
// drops the import and this file never ships (checked by scripts/smoke-world.mjs).

import { Wallet, generateKeyPair } from '@gnolang/tm2-js-client';
import type { ChainConfig } from './config';
import { KeyHubSigner } from './session';
import type { Rpc } from './rpc';

export async function devSigner(rpc: Rpc, cfg: ChainConfig, mnemonic: string): Promise<KeyHubSigner> {
  if (cfg.network !== 'local') throw new Error('the dev key is for the local network only');
  const { privateKey } = await generateKeyPair(mnemonic, 0);
  const master = await (await Wallet.fromPrivateKey(privateKey)).getAddress();
  return new KeyHubSigner({ rpc, cfg, master, privateKey, session: false });
}
