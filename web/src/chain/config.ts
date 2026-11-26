// Network presets. The build variable VITE_TB_NETWORK picks one (default onyx);
// VITE_TB_RPC overrides the RPC URL (handy for a gnodev on another port);
// VITE_TB_HUB points the client at a hub deployed under another namespace
// (tools/deploy.sh prints it), and the launch rooms are looked for beside it.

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
const HUB_PATH = /^gno\.land\/r\/([a-z][a-z0-9_]*)\/torchbeat\/v1$/;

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

/**
 * What a build chose: the network preset (VITE_TB_NETWORK, default onyx), an
 * optional RPC override (VITE_TB_RPC) and an optional hub path (VITE_TB_HUB).
 */
export interface BuildChoice {
  network?: string;
  rpc?: string;
  hub?: string;
}

// Plain property access on import.meta.env, key by key: Vite replaces each with
// its value. Anything else (passing import.meta.env, or `import.meta.env?.X`)
// makes Vite inline the whole env object, every VITE_ variable included.
const BUILD: BuildChoice = { network: import.meta.env.VITE_TB_NETWORK, rpc: import.meta.env.VITE_TB_RPC, hub: import.meta.env.VITE_TB_HUB };

export function chainConfig(b: BuildChoice = BUILD): ChainConfig {
  const name = b.network ?? 'onyx';
  if (name !== 'local' && name !== 'onyx') throw new Error(`the network preset must be local or onyx, not ${name}`);
  let cfg = NETWORKS[name];
  if (b.rpc) cfg = { ...cfg, rpcUrl: b.rpc };
  if (b.hub) {
    const m = HUB_PATH.exec(b.hub);
    if (!m) throw new Error(`the hub must be gno.land/r/<namespace>/torchbeat/v1, not ${b.hub}`);
    cfg = { ...cfg, hubPath: b.hub, roomPrefix: `gno.land/r/${m[1]}/torchbeat/rooms/` };
  }
  return cfg;
}
