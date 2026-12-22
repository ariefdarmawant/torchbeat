// Network presets. The build variable VITE_TB_NETWORK picks one (local, onyx or mainnet; default onyx);
// VITE_TB_RPC overrides the RPC URL (handy for a gnodev on another port);
// VITE_TB_HUB is the hub the client reads and signs for (tools/deploy.sh prints
// it), and the launch rooms are looked for beside it. The descent realm sits
// beside the hub (`.../torchbeat/descent`); the Tavern lives in another
// namespace, so VITE_TB_TAVERN names it.
//
// Only the local preset has a default hub (the source tree's gno.land/r/tbdev,
// which gnodev loads). On Onyx nobody here controls tbdev, so a build without
// VITE_TB_HUB has no hub: it reads nothing from the chain, signs nothing and
// plays the embedded launch rooms offline.

export type NetworkName = 'local' | 'onyx' | 'mainnet';

export interface ChainConfig {
  network: NetworkName;
  chainId: string;
  chainName: string;
  rpcUrl: string;
  /** The hub realm: every Commit, Reveal and read goes here. null: none was configured (see requireHub). */
  hubPath: string | null;
  /** Launch rooms live under this prefix (room IDs are realm paths). */
  roomPrefix: string;
  /** gnoweb for this chain: room pages live at <gnowebUrl>/r/.../v1:room/<id>. */
  gnowebUrl: string;
  /** The Daily Descent realm: the hub's path with /v1 replaced by /descent. null when there is no hub. */
  descentPath: string | null;
  /** The Tavern (chat) realm. null: none was configured. */
  tavernPath: string | null;
  /** Where to get GNOT for a new account; null on mainnet, which has no faucet. */
  faucetUrl: string | null;
}

const HUB = 'gno.land/r/tbdev/torchbeat/v1';
const ROOMS = 'gno.land/r/tbdev/torchbeat/rooms/';
const HUB_PATH = /^gno\.land\/r\/([a-z][a-z0-9_]*)\/torchbeat\/v1$/;
const TAVERN = 'gno.land/r/tbother/tavern/v2';
const REALM_PATH = /^gno\.land\/r\/[a-z][a-z0-9_]*(\/[a-z][a-z0-9_]*)+$/;

/** The descent realm beside a hub. */
const descentOf = (hub: string | null) => (hub ? hub.replace(/\/v1$/, '/descent') : null);

export const NETWORKS: Record<NetworkName, ChainConfig> = {
  local: {
    network: 'local',
    chainId: 'dev',
    chainName: 'gnodev',
    rpcUrl: 'http://127.0.0.1:26657',
    hubPath: HUB,
    roomPrefix: ROOMS,
    gnowebUrl: 'http://127.0.0.1:8888',
    descentPath: descentOf(HUB),
    tavernPath: TAVERN,
    faucetUrl: 'https://faucet.gno.land',
  },
  onyx: {
    network: 'onyx',
    chainId: 'onyx-1',
    chainName: 'Onyx testnet',
    rpcUrl: 'https://rpc.onyx.testnets.gno.land:443',
    hubPath: null,
    roomPrefix: ROOMS,
    gnowebUrl: 'https://onyx.testnets.gno.land',
    descentPath: null,
    tavernPath: null,
    faucetUrl: 'https://faucet.gno.land',
  },
  mainnet: {
    network: 'mainnet',
    chainId: 'gnoland-1',
    chainName: 'gno.land',
    rpcUrl: 'https://rpc.gno.land:443',
    hubPath: null,
    roomPrefix: ROOMS,
    gnowebUrl: 'https://gno.land',
    descentPath: null,
    tavernPath: null,
    faucetUrl: null,
  },
};

/**
 * What a build chose: the network preset (VITE_TB_NETWORK, default onyx), an
 * optional RPC override (VITE_TB_RPC), an optional hub path (VITE_TB_HUB) and
 * an optional Tavern path (VITE_TB_TAVERN).
 */
export interface BuildChoice {
  network?: string;
  rpc?: string;
  hub?: string;
  tavern?: string;
}

// Plain property access on import.meta.env, key by key: Vite replaces each with
// its value. Anything else (passing import.meta.env, or `import.meta.env?.X`)
// makes Vite inline the whole env object, every VITE_ variable included.
const BUILD: BuildChoice = {
  network: import.meta.env.VITE_TB_NETWORK,
  rpc: import.meta.env.VITE_TB_RPC,
  hub: import.meta.env.VITE_TB_HUB,
  tavern: import.meta.env.VITE_TB_TAVERN,
};

/** The configured hub's path; throws when the build has none, so nothing is read or signed for a guessed one. */
export function requireHub(cfg: ChainConfig): string {
  if (cfg.hubPath) return cfg.hubPath;
  throw new Error(`no hub is set for ${cfg.chainName}: build with VITE_TB_HUB=gno.land/r/<namespace>/torchbeat/v1`);
}

export function chainConfig(b: BuildChoice = BUILD): ChainConfig {
  const name = b.network ?? 'onyx';
  if (name !== 'local' && name !== 'onyx' && name !== 'mainnet') throw new Error(`the network preset must be local, onyx or mainnet, not ${name}`);
  let cfg = NETWORKS[name];
  if (b.rpc) cfg = { ...cfg, rpcUrl: b.rpc };
  if (b.hub) {
    const m = HUB_PATH.exec(b.hub);
    if (!m) throw new Error(`the hub must be gno.land/r/<namespace>/torchbeat/v1, not ${b.hub}`);
    cfg = { ...cfg, hubPath: b.hub, roomPrefix: `gno.land/r/${m[1]}/torchbeat/rooms/`, descentPath: descentOf(b.hub) };
  }
  if (b.tavern) {
    if (!REALM_PATH.test(b.tavern)) throw new Error(`the tavern must be a realm path gno.land/r/<namespace>/<name>, not ${b.tavern}`);
    cfg = { ...cfg, tavernPath: b.tavern };
  }
  return cfg;
}
