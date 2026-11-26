// Network presets. VITE_TB_NETWORK picks one (default onyx); VITE_TB_RPC
// overrides the RPC URL (handy for a gnodev on another port).

export type NetworkName = 'local' | 'onyx';

export interface ChainConfig {
  network: NetworkName;
  chainId: string;
  chainName: string;
  rpcUrl: string;
  /** The hub realm: every Commit, Reveal and read goes here. */
  hubPath: string;
  /** Launch rooms live under this prefix (room IDs are realm paths). */
  roomPrefix: string;
  /** gnoweb for this chain: room pages live at <gnowebUrl>/r/.../v1:room/<id>. */
  gnowebUrl: string;
}

const HUB = 'gno.land/r/tbdev/torchbeat/v1';
const ROOMS = 'gno.land/r/tbdev/torchbeat/rooms/';

export const NETWORKS: Record<NetworkName, ChainConfig> = {
  local: {
    network: 'local',
    chainId: 'dev',
    chainName: 'gnodev',
    rpcUrl: 'http://127.0.0.1:26657',
    hubPath: HUB,
    roomPrefix: ROOMS,
    gnowebUrl: 'http://127.0.0.1:8888',
  },
  onyx: {
    network: 'onyx',
    chainId: 'onyx-1',
    chainName: 'Onyx testnet',
    rpcUrl: 'https://rpc.onyx.testnets.gno.land:443',
    hubPath: HUB,
    roomPrefix: ROOMS,
    gnowebUrl: 'https://onyx.testnets.gno.land',
  },
};

// Read key by key: passing import.meta.env whole would inline every VITE_ variable into the bundle.
const BUILD_ENV = { VITE_TB_NETWORK: import.meta.env?.VITE_TB_NETWORK, VITE_TB_RPC: import.meta.env?.VITE_TB_RPC };

export function chainConfig(env: Record<string, string | undefined> = BUILD_ENV): ChainConfig {
  const name = env.VITE_TB_NETWORK ?? 'onyx';
  if (name !== 'local' && name !== 'onyx') throw new Error(`VITE_TB_NETWORK must be local or onyx, not ${name}`);
  const base = NETWORKS[name];
  return env.VITE_TB_RPC ? { ...base, rpcUrl: env.VITE_TB_RPC } : base;
}
