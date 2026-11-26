// The signed-in side, loaded as its own chunk (dynamic import) because the
// signing libraries are ~116 kB gzip: one player's account, its signer
// (session key, Adena per save, or the local dev key), its SubmitQueue for hub
// clears, and its DescentSubmitter for the Daily Descent.
//
// The descent and Tavern posts are signed only by a key held in the page (the
// play key, or the dev key): a descent is ~21 calls, so it never asks Adena
// per call. A play key made before the descent and the Tavern existed lacks
// their paths; needsRenew says so and the player signs once more.

import { AdenaHubSigner, adenaConnect, ensureNetwork, getAdena, type AdenaApi } from './adena';
import type { ChainConfig } from './config';
import { QUEUE_EVENTS, SubmitQueue, hubChain, queueKey, type Clear, type HubSigner, type QueueItem, type SignMode } from './queue';
import { Rpc } from './rpc';
import { DescentReader } from './descent';
import { DescentSubmitter, descentChain, descentKey, type LocalAttempt, type SubmitState } from './descentq';
import { KeyHubSigner, SessionStore, createSessionWithAdena, sessionCovers, sessionSigner, signOut as endSession, type SignOutResult } from './session';

export { QUEUE_EVENTS };
export type { QueueItem, SignMode, SubmitState };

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
  private descent: DescentSubmitter | null = null;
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
    const pkg = this.d.cfg.descentPath;
    if (pkg && !this.descent) {
      this.descent = new DescentSubmitter({
        owner: this.master,
        pkg,
        chain: descentChain(this.d.rpc, new DescentReader(this.d.rpc, this.d.cfg)),
        signer: this.silent(),
        storage: this.d.storage,
        storageKey: descentKey(this.d.cfg, this.master),
        events: this.d.events,
      });
    } else {
      this.descent?.setSigner(this.silent());
    }
    if (signer) this.remember(signer.mode);
  }

  /** The signer for calls that must not open a popup: a key in the page whose play key (if any) covers this build's realms. */
  private silent(): HubSigner | null {
    const s = this.signer;
    if (!(s instanceof KeyHubSigner)) return null;
    if (s.mode === 'session' && !sessionCovers(this.d.cfg, s.allowPaths)) return null;
    return s;
  }

  /**
   * Signed in, but the descent and chat cannot be signed without popups: a
   * play key from before them, or Adena per save. "Sign once more" makes a
   * play key that covers them.
   */
  get needsRenew(): boolean {
    return !!this.signer && !this.silent();
  }

  /** Who signs Tavern posts: the play key or the dev key, else null. */
  chatSigner(): HubSigner | null {
    return this.silent();
  }

  /**
   * Hands the local descent attempt to the submitter after each floor cleared
   * (it sends it only if it beats the chain best). Null when the build has no
   * descent.
   */
  submitDescent(run: LocalAttempt): Promise<SubmitState> | null {
    return this.descent?.submitAttempt(run) ?? null;
  }

  /** Resumes an unfinished descent submission (after sign-in, a reload, coming back online). */
  resumeDescent(): Promise<SubmitState> | null {
    if (!this.descent) return null;
    return this.descent.resume().catch((e: unknown) => {
      console.warn('torchbeat: descent submission stopped', e);
      return this.descent!.state();
    });
  }

  descentState(): SubmitState | null {
    return this.descent?.state() ?? null;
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
    void this.resumeDescent();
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
    this.descent?.setSigner(null);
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
