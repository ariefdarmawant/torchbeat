/** The dev key's mnemonic: non-empty only in a local-preset build with TB_DEV_MNEMONIC set (vite.config.ts). */
declare const __TB_DEV_MNEMONIC__: string;

interface ImportMetaEnv {
  readonly VITE_TB_NETWORK?: string;
  readonly VITE_TB_RPC?: string;
  readonly VITE_TB_HUB?: string;
  readonly VITE_TB_TAVERN?: string;
}
