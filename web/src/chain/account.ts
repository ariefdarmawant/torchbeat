// The signed-in side, loaded as its own chunk (dynamic import) because the
// signing libraries are ~116 kB gzip: one player's account, its signer
// (session key, Adena per save, or the local dev key) and its SubmitQueue.

import { AdenaHubSigner, adenaConnect, ensureNetwork, getAdena, type AdenaApi } from './adena';
import type { ChainConfig } from './config';
import { QUEUE_EVENTS, SubmitQueue, hubChain, queueKey, type Clear, type HubSigner, type QueueItem, type SignMode } from './queue';
import { Rpc } from './rpc';
import { SessionStore, createSessionWithAdena, sessionSigner, signOut as endSession, type SignOutResult } from './session';

export { QUEUE_EVENTS };
export type { QueueItem, SignMode };

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Which account this browser last played as, per chain, and how it signs. */
interface Remembered {
  master: string;
  mode: SignMode;
}

const rememberKey = (cfg: ChainConfig) => `torchbeat/account/v1/${cfg.chainId}`;

export interface AccountDeps {
  cfg: ChainConfig;
  rpc: Rpc;
  storage: Store;
  /** Queue events are dispatched here. */
  events: EventTarget;
  adena?: () => AdenaApi | null;
}

export class Account {
  private queue: SubmitQueue | null = null;
  private signer: HubSigner | null = null;
  private readonly sessions: SessionStore;
  private readonly adena: () => AdenaApi | null;

  private constructor(
    private readonly d: AccountDeps,
    readonly master: string,
  ) {
    this.sessions = new SessionStore(d.storage, d.cfg.chainId);
    this.adena = d.adena ?? (() => getAdena());
  }

  get mode(): SignMode | null {
    return this.queue?.mode ?? this.signer?.mode ?? null;
  }

  /** The account this browser last used on this chain, with its queue resumed (null if none). */
  static async restore(d: AccountDeps): Promise<Account | null> {
    let rem: Remembered | null = null;
    try {
      rem = JSON.parse(d.storage.getItem(rememberKey(d.cfg)) ?? 'null') as Remembered | null;
    } catch {
      rem = null;
    }
    if (!rem?.master) return null;
    const acct = new Account(d, rem.master);
    let signer: HubSigner | null = null;
    if (rem.mode === 'session') signer = await sessionSigner(d.rpc, d.cfg, rem.master, acct.sessions).catch(() => null);
    else if (rem.mode === 'wallet' && acct.adena()) signer = new AdenaHubSigner(acct.adena(), d.cfg, rem.master);
    acct.attach(signer);
    return acct;
  }

  /** Connects Adena and returns an account for its address (not yet able to sign). */
  static async connect(d: AccountDeps): Promise<Account> {
    const adena = (d.adena ?? (() => getAdena()))();
    const master = await adenaConnect(adena);
    const acct = new Account(d, master);
    // A session made earlier in this browser may still be live.
    acct.attach(await sessionSigner(d.rpc, d.cfg, master, acct.sessions).catch(() => null));
    return acct;
  }

  /** Signs with a key held in the page (the local dev key). */
  static withSigner(d: AccountDeps, signer: HubSigner): Account {
    const acct = new Account(d, signer.master);
    acct.attach(signer);
    return acct;
  }

  private attach(signer: HubSigner | null): void {
    this.signer = signer;
    if (!this.queue) {
      this.queue = new SubmitQueue({
        owner: this.master,
        chain: hubChain(this.d.rpc, this.d.cfg),
        signer,
        // When the play key runs out or expires, each save asks Adena instead.
        fallback: () => (this.adena() ? new AdenaHubSigner(this.adena(), this.d.cfg, this.master) : null),
        storage: this.d.storage,
        storageKey: queueKey(this.d.cfg, this.master),
        events: this.d.events,
      });
    } else {
      this.queue.setSigner(signer);
    }
    if (signer) this.remember(signer.mode);
  }

  private remember(mode: SignMode): void {
    try {
      this.d.storage.setItem(rememberKey(this.d.cfg), JSON.stringify({ master: this.master, mode } satisfies Remembered));
    } catch {
      // not remembered across reloads
    }
  }

  get canSign(): boolean {
    return !!this.queue?.mode;
  }

  /** Adena's network right now (null if it cannot tell). */
  async network(): Promise<string | null> {
    const a = this.adena();
    if (!a) return null;
    const r = await a.GetNetwork().catch(() => null);
    return r?.status === 'success' ? (r.data.chainId ?? null) : null;
  }

  switchNetwork(): Promise<void> {
    return ensureNetwork(this.adena(), this.d.cfg);
  }

  balance(): Promise<bigint> {
    return this.d.rpc.balance(this.master);
  }

  /** One Adena approval: a 7-day play key that can only call the hub and spend at most 50 GNOT. */
  async createSession(): Promise<void> {
    const signer = await createSessionWithAdena(this.adena(), this.d.rpc, this.d.cfg, this.master, this.sessions);
    this.attach(signer);
    void this.drain();
  }

  /** No play key: each Commit and Reveal opens an Adena approval. */
  useWallet(): void {
    this.attach(new AdenaHubSigner(this.adena(), this.d.cfg, this.master));
    void this.drain();
  }

  add(c: Omit<Clear, 'owner'>): QueueItem {
    const item = this.queue!.add({ ...c, owner: this.master });
    void this.drain();
    return item;
  }

  retry(id: string): void {
    this.queue?.retry(id);
    void this.drain();
  }

  items(): QueueItem[] {
    return this.queue?.items() ?? [];
  }

  drain(): Promise<void> {
    return this.queue?.mode ? this.queue.run().catch((e: unknown) => console.warn('torchbeat: queue stopped', e)) : Promise.resolve();
  }

  /**
   * Forgets this browser's memory of the account, then revokes the play key on
   * chain (one Adena approval) and forgets it. Queued saves stay for the next
   * sign-in.
   */
  async signOut(): Promise<SignOutResult> {
    this.signer = null;
    try {
      this.d.storage.removeItem(rememberKey(this.d.cfg));
    } catch {
      // nothing remembered
    }
    return endSession(this.adena(), this.d.rpc, this.sessions, this.master, this.queue);
  }
}

export function makeRpc(cfg: ChainConfig): Rpc {
  return new Rpc(cfg.rpcUrl);
}
