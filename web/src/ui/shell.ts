// The layer around the play loop: the world map, races and dares, guest
// clears and claiming them, sign-in, the save tray and its VERIFIED stamps.
//
// Reads (World, RoomData, Board, PlayerData, Verify) go through the small
// HubReader. The signing code (Adena, sessions, the queue) is a separate chunk
// loaded with a dynamic import once the first frame is up. If the chain does
// not answer within 4 s the launch rooms are played from the embedded copy.
//
// The Forge (the room editor) is its own chunk too, loaded on the first F or
// "Build a room". The shell gives it test-play in the real game loop, the
// World map's pick mode for a free cell, and the refreshed map once a room is
// published.
//
// The Daily Descent plays here with no chain at all: floors come from the
// generator in the WASM sim, the attempt (game/descent.ts) carries HP and a
// chest relic from floor to floor, and this browser keeps the day's bests,
// which also give each floor its ghost. A death ends the attempt; R starts a
// new one. Today's board (ui/descentboard.ts) sits under the Tavern and is read
// from the descent realm while it is in view.

import type { App } from '../main';
import { chainConfig } from '../chain/config';
import { NetError, Rpc } from '../chain/rpc';
import { DESCENT_EVENT, QUEUE_EVENTS } from '../chain/hold';
import { tavernFeed, type PostResult, type TavernFeed } from '../chain/tavern';
import { claimErrorText, registerPrice, validNym } from '../chain/names';
import { DescentReader, type ChainBoardRow } from '../chain/descent';
import type { SubmitState } from '../chain/descentq';
import type { Account, AccountDeps } from '../chain/account';
import { HubReader, OFFLINE_WORLD, WorldFeed, roomFromData, roomPageUrl, shortAddr, type LoadedWorld, type PlayerInfo } from '../chain/hub';
import { ROOMS, type Room } from '../game/rooms';
import { GhostPath } from '../game/ghost';
import { descentFloor, replay, type DescentFloor, type SimApi } from '../game/simbridge';
import { floorState, type DescentMapModel } from './descentmap';
import { HintBook } from './hints';
import { DescentStore, descentRules, floorRoom, todayUTC, type DescentRules } from '../game/descent';
import { DescentSession, type DescentCard } from '../game/descentsession';
import {
  GuestStore,
  RELICS,
  countedRooms,
  ownedRelics,
  skinUnlocked,
  starTotal,
  unlockedRooms,
  type GuestRun,
  type SkinId,
  type SkipReason,
  type WorldRoom,
} from '../game/progress';
import type { Atlas } from '../render/atlas';
import type { Forge } from '../forge/editor';
import { WorldScreen, type PickCell, type RoomDetails, type WorldModel } from './world';
import { descentTrayRow, Notices, Tray, reasonText } from './toasts';
import { NYM_INPUT_ID, canClaimName, renderSignin, signOutNotice, signinStep, type SigninAction, type SigninView } from './signin';
import { ChatPanel, chatGate } from './chat';
import { dareUrl, descentDareUrl, parseDare, parseDescentDare, type Dare, type DescentDare, type DescentDareLimits } from './dare';
import { SaveDesk, type SaveOutcome } from './saves';
import { descentNote } from './descentnote';
import { BoardPanel, BoardRefresh, TOP, type BoardScore, type BoardSource } from './descentboard';
import type { DescentView } from './panels';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PREFS = 'torchbeat/prefs/v1';
const DARE_TIMEOUT_MS = 4000;
const AUTHOR_TIMEOUT_MS = 10_000;
/** The Tavern feed stops after the page has been hidden this long, and resumes when it is shown. */
const TAVERN_IDLE_MS = 60_000;
/** The room ID of a Forge test-play (forge/editor.ts TEST_ROOM_ID): never saved, claimed or shared. */
const FORGE_TEST_ID = 'forge:draft';
/** Descent floors are not hub rooms: never saved as guest runs, claimed or given a hub relic. */
const isDescentRoom = (id: string) => id.startsWith('descent:') || id.startsWith('descent-dare:');

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

/** localStorage, or an in-memory stand-in when the browser refuses it (private mode, blocked storage). */
function storage(): Store {
  try {
    const s = window.localStorage;
    const k = 'torchbeat/probe';
    s.setItem(k, '1');
    s.removeItem(k);
    return s;
  } catch {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  }
}

class TimeoutError extends Error {
  override name = 'TimeoutError';
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new TimeoutError(`no answer in ${ms} ms`)), ms)))]).finally(() =>
    clearTimeout(t),
  );
}

const SKIP_TEXT: Record<SkipReason, string> = {
  done: 'your gno.land record already has it',
  unreachable: 'not next to a room you cleared on gno.land',
  relic: 'played with a relic this account does not own yet',
  unknown: 'the room is not on this chain',
  hidden: 'the room is hidden',
};

function walletMessage(e: unknown): string {
  const kind = (e as { kind?: string }).kind;
  if (kind === 'cancelled') return 'You cancelled it in Adena.';
  if (kind === 'locked') return 'Adena is locked. Unlock it and try again.';
  if (kind === 'not-connected') return 'Adena is not connected to this site. Connect again.';
  if (kind === 'busy') return 'Adena already has a request open. Finish or close it first.';
  if (kind === 'missing') return 'Adena is not installed.';
  return e instanceof Error ? e.message : String(e);
}

export class Shell {
  private readonly cfg = chainConfig();
  private readonly rpc = new Rpc(this.cfg.rpcUrl, { timeoutMs: 10_000 });
  private readonly hub = new HubReader(this.rpc, this.cfg);
  private readonly store = storage();
  private readonly guest = new GuestStore(this.store);
  private readonly notices = new Notices();
  private readonly world: WorldScreen;
  private readonly tray: Tray;

  private loaded: LoadedWorld = { source: 'offline', rooms: OFFLINE_WORLD };
  private feed: WorldFeed | null = null;
  private readonly desk = new SaveDesk(this.guest, () => this.loaded.rooms);
  private playerTimer = 0;
  private worldReady: Promise<void> = Promise.resolve();
  private readonly grids = new Map<string, string>(ROOMS.map((r) => [r.id, r.grid]));
  /** The signed-in account's last loaded PlayerData (SaveDesk holds the record used for planning). */
  private player: PlayerInfo | null = null;
  private account: Account | null = null;
  private accountMod: Promise<typeof import('../chain/account')> | null = null;
  private accountName: string | null = null;
  /** The account's r/sys/users lookup answered (a name, or none); false while unknown or when it could not be asked. */
  private nameKnown = false;
  /** A name claimed on this page: the claim form never shows again. */
  private claimedName: string | null = null;
  /** The account's record could not be read (hub unreachable or failing): the chat lets the realm decide. */
  private recordFailed = false;
  /** The account's deepest descent floor on chain (lets it post in the Tavern); null until read. */
  private descentDeepest: number | null = null;
  private deepestFailed = false;
  /** Descent attempts this page sent floors of: only their VERIFIED shows in the tray, not a reload's. */
  private descentSent = new Set<string>();
  private needsSignin = false;
  private trayTimer = 0;
  private lastClear: GuestRun | null = null;
  private prefs: { relic: number; skin: SkinId } = { relic: 0, skin: 'ember' };
  private readonly rules: DescentRules;
  private readonly descents = new DescentStore(this.store);
  private readonly hints = new HintBook(this.store);
  private descent: DescentSession | null = null;
  /** Floors drawn this page, by day:floor (the generator is deterministic). */
  private readonly floors = new Map<string, DescentFloor>();
  /** The last descent floor cleared, as a dare. */
  private lastFloorDare: DescentDare | null = null;
  /** Floor bests of the day from the descent realm, for ghosts (null: the build has no descent). */
  private descentReader: DescentReader | null = null;
  /** Where the attempt in play stands with the descent submitter. */
  private descentSubmit: SubmitState | null = null;
  private forge: Forge | null = null;
  private forgeMod: Promise<typeof import('../forge/editor')> | null = null;
  /** A Forge test-play is running: the map key and the clear card lead back to the Forge. */
  private testing = false;
  /** The room and relic in play before the test-play, restored after it. */
  private beforeTest: { room: Room; relic: number } | null = null;
  private si: { open: boolean; busy: string | null; error: string | null; walletChain: string | null; balance: bigint | null } = {
    open: false,
    busy: null,
    error: null,
    walletChain: null,
    balance: null,
  };
  /** The "Claim your @name" form: what was typed, the last error (and a link), the registry's price once read. */
  private nym: { value: string; error: string | null; href: string | null; price: bigint | null | undefined } = { value: '', error: null, href: null, price: undefined };
  /** The Tavern panel and its feed (one per page; null feed: the build has no Tavern). */
  private chat: ChatPanel | null = null;
  private tavern: TavernFeed | null = null;
  private tavernIdle = 0;
  /** Today's descent board under the Tavern, and when it is read (null refresh: the build has no descent). */
  private board: BoardPanel | null = null;
  private boardRefresh: BoardRefresh | null = null;
  /** The last board read: its day, rows, for whom, and that account's chain best when it is not in the rows. */
  private boardRead: { day: number; rows: ChainBoardRow[]; me: string | null; mine: BoardScore | null } | null = null;
  private boardSource: BoardSource = 'loading';
  /** `@name`s of board rows, once r/sys/users answered with one. */
  private readonly boardNames = new Map<string, string>();
  /** The submitter's latest state (any run of this page), for why this device's best is not on the board. */
  private boardSubmit: SubmitState | null = null;

  constructor(
    private readonly app: App,
    private readonly sim: SimApi,
    private readonly atlas: Atlas,
  ) {
    try {
      this.prefs = { ...this.prefs, ...(JSON.parse(this.store.getItem(PREFS) ?? '{}') as Partial<typeof this.prefs>) };
    } catch {
      // defaults
    }
    this.rules = descentRules(sim);
    if (this.cfg.descentPath) this.descentReader = new DescentReader(this.rpc, this.cfg, this.rules.maxBeats);
    this.world = new WorldScreen(
      atlas,
      {
        details: (id) => this.details(id),
        play: (id) => void this.playRoom(id),
        race: (id) => void this.raceBest(id),
        close: () => this.closeWorld(),
        relics: () => ({ owned: this.owned(), current: this.relicFor() }),
        setRelic: (r) => this.setPref({ relic: r }),
        skins: () => ({ stars: this.stars(), current: this.skinFor() }),
        setSkin: (s) => {
          this.setPref({ skin: s });
          this.app.setSkin(this.skinFor());
        },
        blip: (f) => this.app.blip(f, 0.04),
        forge: () => void this.openForge(),
        descent: () => this.startDescent(),
      },
      (n) => app.spriteEl(n),
    );
    this.tray = new Tray($('#tray'), {
      retry: (id) => this.account?.retry(id),
      roomName: (id) => this.nameOf(id),
      roomUrl: (id) => roomPageUrl(this.cfg, id),
      stamped: () => this.app.sfx('verified_stamp'),
    });
    app.hooks = {
      map: () => this.openWorld(),
      next: () => {
        if (this.testing) return void this.openForge();
        if (this.activeDescent()) return this.descentNext();
        if (isDescentRoom(this.app.room.id)) return this.startDescent(); // after a descent dare
        void this.nextRoom();
      },
      forge: () => void this.openForge(),
      descent: () => this.startDescent(),
      restart: () => {
        if (!this.activeDescent()) return false;
        this.startDescent();
        return true;
      },
      over: () => this.descentOver(),
      roomInfo: (room) => ({ author: this.authorOf(room.id), best: this.bestOf(room.id) }),
      descentView: () => this.descentView(),
      entered: (room) => {
        // The Forge's draft is the player's own room: nothing to explain.
        if (room.id !== 'forge:draft') for (const h of this.hints.fresh(room.grid)) this.notices.show(h.text, 'info', 10000);
      },
    };
    app.setSkin(this.skinFor());
  }

  /** Runs after the first frame: wires the UI, loads the world, resumes a saved account, opens a dare. */
  async start(): Promise<void> {
    this.startChat();
    this.startBoard();
    this.bind();
    this.updateChips();
    const dare = parseDare(location.hash);
    const floorDare = parseDescentDare(location.hash, this.dareLimits());
    this.worldReady = this.loadWorld();
    if (dare) void this.openDare(dare);
    else if (floorDare) this.openDescentDare(floorDare);
    else if (location.hash.startsWith('#/dare/descent')) this.badDescentDare();
    else if (this.app.descentFirst) this.previewDescent();
    await this.worldReady;
    // The signing chunk: fetched once the world is up, so it never competes with the first paint.
    this.chain();
    await this.resumeAccount();
  }

  // ----- wiring -----

  private bind(): void {
    $('#map-btn').addEventListener('click', () => this.openWorld());
    this.syncPanels();
    $('#account-chip').addEventListener('click', () => void this.openSignin());
    $('#save-chip').addEventListener('click', () => void this.openSignin());
    $('#clear').addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest('button')?.dataset.act;
      if (act === 'dare') void this.copyDare();
      else if (act === 'save') void this.openSignin();
    });
    $('#signin').addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t === $('#signin')) return this.closeSignin();
      const act = t.closest<HTMLButtonElement>('button[data-act]')?.dataset.act as SigninAction | undefined;
      if (act) void this.signinAction(act);
    });
    $('#signin').addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.id !== NYM_INPUT_ID) return;
      this.nym = { ...this.nym, value: t.value, error: null, href: null };
      const btn = $('#signin').querySelector<HTMLButtonElement>('button[data-act="name"]');
      if (btn) btn.disabled = !t.value.trim() || !!this.si.busy;
      $('#signin').querySelector('.nym .error')?.remove();
      t.removeAttribute('aria-invalid');
      t.removeAttribute('aria-describedby');
    });
    $('#signin').addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).id === NYM_INPUT_ID && e.key === 'Enter' && !e.isComposing) void this.signinAction('name');
    });
    addEventListener('keydown', (e) => {
      if (this.si.open && e.code === 'Escape') this.closeSignin();
    });
    // Back online: try the chain world now, and the account's record if it has not loaded.
    addEventListener('online', () => {
      this.feed?.retryNow();
      if (this.account && !this.desk.ready) void this.refreshPlayer().then(() => this.account?.drain());
      void this.account?.resumeDescent();
    });
    addEventListener('hashchange', () => {
      const d = parseDare(location.hash);
      if (d) return void this.openDare(d);
      const f = parseDescentDare(location.hash, this.dareLimits());
      if (f) this.openDescentDare(f);
      else if (location.hash.startsWith('#/dare/descent')) this.badDescentDare();
    });
    for (const type of Object.values(QUEUE_EVENTS)) addEventListener(type, (e) => this.onQueueEvent(type, (e as CustomEvent).detail ?? {}));
    addEventListener(DESCENT_EVENT, (e) => this.onDescentState((e as CustomEvent<SubmitState>).detail));
    addEventListener('torchbeat:clear', (e) => this.onClear((e as CustomEvent).detail));
  }

  // ----- the panels -----

  /** Room authors' display names by room ID, once read from the chain. */
  private readonly authors = new Map<string, string>();
  /** Author reads in flight, or failed (the time), so a flaky chain is asked at most every 30 s per room. */
  private readonly authorReads = new Map<string, number>();

  /** The author of a hub room if known; starts reading it when online (the panels update when it arrives). */
  private authorOf(id: string): string | null {
    const known = this.authors.get(id);
    if (known !== undefined) return known;
    if (this.loaded.source !== 'chain' || isDescentRoom(id) || id === FORGE_TEST_ID) return null;
    const last = this.authorReads.get(id);
    if (last !== undefined && (last === Infinity || Date.now() - last < 30_000)) return null;
    this.authorReads.set(id, Infinity);
    void (async () => {
      try {
        // Bounded: a read that never settles must not leave the room marked in flight for good.
        const name = await withTimeout(
          this.hub.roomData(id).then((data) => this.hub.displayName(data.author)),
          AUTHOR_TIMEOUT_MS,
        );
        this.authors.set(id, name);
        this.authorReads.delete(id);
        if (this.app.room.id === id) this.app.syncPanels();
      } catch {
        // shown without a byline until a later try
        this.authorReads.set(id, Date.now());
      }
    })();
    return null;
  }

  /** Your best clear of a hub room: the account's record and this browser's clears, fewest beats, stars combined. */
  private bestOf(id: string): { beats: number; stars: number } | null {
    if (isDescentRoom(id) || id === FORGE_TEST_ID) return null;
    let best: { beats: number; stars: number } | null = null;
    const rec = this.desk.chainRecord().rooms.get(id);
    if (rec) best = { beats: rec.best, stars: rec.stars };
    for (const r of this.guest.runs()) {
      if (r.roomID !== id) continue;
      best = best ? { beats: Math.min(best.beats, r.beats), stars: best.stars | r.stars } : { beats: r.beats, stars: r.stars };
    }
    return best;
  }

  /** The Tavern and board panels from what the shell knows now, and the room and descent panels. */
  private syncPanels(): void {
    this.syncChat();
    this.syncBoard();
    this.app.syncPanels();
  }

  /**
   * The descent section for the room now loaded: the live floor only while an
   * attempt's floor is the room (never during a dare or another room, which
   * are not part of an attempt), else today's best on this device.
   */
  private descentView(): DescentView {
    const d = this.activeDescent();
    const day = d?.run.day ?? todayUTC();
    const best = this.descents.best(day);
    return { day, floors: this.rules.floors, live: d && !d.run.ended ? { floor: d.run.floor, attempt: d.run.attempt } : null, bestToday: best ? best.floors : null, total: this.descents.totals() };
  }

  // ----- the Tavern -----

  /** The Tavern panel, and its feed when the build has a Tavern: one feed per page, idle while the page is hidden. */
  private startChat(): void {
    this.chat = new ChatPanel(this.app.panels.chatBody, {
      post: (msg) => this.postChat(msg),
      signin: () => void this.openSignin(),
      renew: () => void this.openSignin(),
      height: () => this.rpc.height(),
    });
    this.tavern = tavernFeed(this.rpc, this.cfg, {
      signer: () => this.account?.chatSigner() ?? null,
      onPosts: (b) => this.chat?.add(b),
      onChange: () => this.syncChat(),
    });
    this.syncChat();
    if (!this.tavern) return;
    this.tavern.start();
    document.addEventListener('visibilitychange', () => {
      clearTimeout(this.tavernIdle);
      if (document.hidden) this.tavernIdle = window.setTimeout(() => this.tavern?.stop(), TAVERN_IDLE_MS);
      else this.tavern?.start(); // a no-op while it runs
    });
  }

  // ----- today's descent board -----

  /** The board panel, and its reads when the build has a descent: while the social column is in view and the page is shown. */
  private startBoard(): void {
    this.board = new BoardPanel(this.app.panels.boardBody);
    if (this.descentReader) {
      this.boardRefresh = new BoardRefresh(() => this.readBoard());
      const sync = () => this.boardRefresh?.setVisible(this.app.panels.socialShown && !document.hidden);
      this.app.panels.onSocial = sync;
      document.addEventListener('visibilitychange', sync);
    }
    this.syncBoard();
  }

  /** Today (block time), its board, and the account's own best when it is past the board's rows. */
  private async readBoard(): Promise<void> {
    const r = this.descentReader!;
    const me = this.account?.master ?? null;
    try {
      const day = await r.today();
      const rows = await r.board(day);
      let mine: BoardScore | null = null;
      if (me && !rows.some((x) => x.owner === me)) {
        const b = await r.dayBest(me, day);
        if (b) mine = { floors: b.floors, beats: b.beats, damage: b.damage };
      }
      this.boardRead = { day, rows, me, mine };
      this.boardSource = 'online';
      void this.nameBoard(rows, me);
    } catch (e) {
      console.warn('torchbeat: descent board', e);
      this.boardSource = 'offline';
    }
    this.syncBoard();
  }

  /** Reads the `@name` of each shown row (r/sys/users answers are cached by the hub reader); redraws when one arrives. */
  private async nameBoard(rows: readonly ChainBoardRow[], me: string | null): Promise<void> {
    const want = [...new Set([...rows.slice(0, TOP).map((x) => x.owner), ...(me ? [me] : [])])].filter((a) => !this.boardNames.has(a));
    const names = await Promise.all(want.map((a) => this.hub.displayName(a)));
    let changed = false;
    want.forEach((a, i) => {
      // displayName falls back to the short address (no name, or no answer): only a name is kept, so a failed read is asked again.
      if (names[i]!.startsWith('@')) {
        this.boardNames.set(a, names[i]!);
        changed = true;
      }
    });
    if (changed) this.syncBoard();
  }

  /**
   * Why this device's best of `day` is not on chain (the submitter's line for
   * that run, else the signed-out line), and whether it is being sent now.
   */
  private boardNote(day: number): { note: string | null; sending: boolean } {
    const a = this.account;
    const signedIn = !!a?.canSign && !this.needsSignin;
    const renew = signedIn && !!a?.needsRenew;
    const run = this.descents.bestRun(day);
    const st = this.boardSubmit;
    const s = st && run && st.day === day && st.id === run.id ? st : null;
    const sending = signedIn && !renew && (s?.status === 'submitting' || s?.status === 'busy');
    if (signedIn && !renew && !s) return { note: null, sending };
    return { note: descentNote(s, { signedIn, renew }).text, sending };
  }

  private syncBoard(): void {
    if (!this.board) return;
    const me = this.account?.master ?? null;
    const read = this.boardRead;
    // Another account since the last read was asked for: read its row and best, once per change.
    this.boardRefresh?.account(me);
    const day = read?.day ?? todayUTC();
    const local = this.descents.best(day);
    this.board.update({
      source: this.cfg.descentPath ? this.boardSource : 'no-descent',
      day,
      deviceDay: todayUTC(),
      rows: read?.rows ?? null,
      me,
      mine: read && read.me === me ? read.mine : null,
      local: local && { floors: local.floors, beats: local.beats, damage: local.damage },
      ...this.boardNote(day),
      name: (a) => (a === me && this.accountName ? this.accountName : (this.boardNames.get(a) ?? shortAddr(a))),
    });
  }

  private async postChat(msg: string): Promise<PostResult> {
    const r = await this.tavern!.post(msg);
    // A refused play key marks the account for renewal: the panel shows the renew action.
    this.syncChat();
    return r;
  }

  /** Who may post now, from the account, its record and the feed. */
  private syncChat(): void {
    if (!this.chat) return;
    const a = this.account;
    const signedIn = !!a?.canSign && !this.needsSignin;
    this.chat.update({
      gate: chatGate({
        tavern: !!this.tavern,
        online: this.tavern?.online ?? false,
        signedIn,
        canSign: !!a?.chatSigner(),
        cleared: this.player ? this.player.cleared : null,
        floors: this.descentReader ? this.descentDeepest : 0,
        recordFailed: this.recordFailed || this.deepestFailed,
      }),
      loaded: this.tavern?.loaded ?? false,
      me: signedIn ? a!.master : null,
    });
  }

  private chain(): Promise<typeof import('../chain/account')> {
    this.accountMod ??= import('../chain/account');
    return this.accountMod;
  }

  private deps(): AccountDeps {
    return { cfg: this.cfg, rpc: this.rpc, storage: this.store, events: window, rules: this.rules };
  }

  // ----- data -----

  /** The world from the chain within 4 s, else the launch rooms; the feed upgrades to the chain world whenever it answers. */
  private async loadWorld(): Promise<void> {
    // A build with no hub (VITE_TB_HUB unset on Onyx) never touches the chain.
    if (!this.cfg.hubPath) return this.applyWorld({ source: 'offline', rooms: OFFLINE_WORLD, error: 'no hub is set for this build' });
    this.feed = new WorldFeed(this.hub, (w) => this.worldOnline(w));
    this.applyWorld(await this.feed.start());
  }

  private applyWorld(w: LoadedWorld): void {
    this.loaded = w;
    document.body.dataset.world_source = w.source;
    const banner = $('#banner');
    banner.hidden = w.source !== 'offline';
    banner.textContent = this.cfg.hubPath
      ? 'Offline. The launch rooms and the daily descent play here.'
      : 'This build has no hub set, so it plays the launch rooms and the daily descent offline and cannot save clears.';
    if (w.source === 'offline') console.warn('torchbeat: world offline:', w.error);
    else void this.prefetchGrids();
    this.refreshWorldView();
  }

  /** Offline to online: the chain world, then the account's record, then the save queue. */
  private worldOnline(w: LoadedWorld): void {
    this.applyWorld(w);
    this.notices.show('Connected to gno.land.', 'ok', 2500);
    void this.refreshPlayer().then(() => this.account?.drain());
  }

  /** Room plans for the map: RoomData for every room not embedded, four at a time. */
  private async prefetchGrids(): Promise<void> {
    const todo = this.loaded.rooms.filter((r) => !this.grids.has(r.id) && !r.hidden).slice(0, 200);
    const next = async (): Promise<void> => {
      const r = todo.shift();
      if (!r) return;
      try {
        this.grids.set(r.id, (await this.hub.roomData(r.id)).grid);
      } catch {
        // drawn without a plan
      }
      return next();
    };
    await Promise.all([next(), next(), next(), next()]);
    this.refreshWorldView();
  }

  /**
   * Loads the account's PlayerData. Saves and claims are planned only after
   * it arrives (SaveDesk); until then they wait. A failure retries in 10 s.
   */
  private async refreshPlayer(): Promise<void> {
    const a = this.account;
    clearTimeout(this.playerTimer);
    if (!a) return;
    if (this.loaded.source === 'offline') {
      // The world feed calls back when the chain answers; until then the record is unknown, and the chat says so.
      this.recordFailed = true;
      return this.syncChat();
    }
    void this.refreshDeepest(a);
    try {
      const info = await this.hub.playerData(a.master);
      if (this.account !== a) return;
      this.player = info;
      this.recordFailed = false;
      for (const { run, outcome } of this.desk.setRecord(a.master, info)) this.reportSave(run, outcome);
    } catch (e) {
      console.warn('torchbeat: PlayerData', e);
      if (this.account === a) {
        this.recordFailed = true;
        this.playerTimer = window.setTimeout(() => void this.refreshPlayer(), 10_000);
      }
    }
    if (this.account === a) await this.refreshName(a);
    this.app.setSkin(this.skinFor());
    this.updateChips();
    this.refreshWorldView();
  }

  /** Reads the account's deepest descent floor for the Tavern gate; a failed read leaves it to the realm. */
  private async refreshDeepest(a: Account): Promise<void> {
    if (!this.descentReader) return;
    try {
      const n = await this.descentReader.deepest(a.master);
      if (this.account !== a) return;
      this.descentDeepest = Math.max(n, this.descentDeepest ?? 0);
      this.deepestFailed = false;
    } catch (e) {
      console.warn('torchbeat: descent Player', e);
      if (this.account !== a) return;
      this.deepestFailed = true;
    }
    this.syncChat();
  }

  /** The header name; "no name" only when r/sys/users said so (a lookup that failed is asked again next refresh). */
  private async refreshName(a: Account): Promise<void> {
    try {
      const n = await this.hub.userName(a.master);
      if (this.account !== a) return;
      this.accountName = n ? `@${n}` : shortAddr(a.master);
      this.nameKnown = true;
    } catch {
      if (this.account !== a) return;
      this.accountName ??= shortAddr(a.master);
      this.nameKnown = false;
    }
  }

  /** Switches the account the shell saves for (or none). */
  private useAccount(a: Account | null): void {
    this.account = a;
    this.player = null;
    this.accountName = null;
    this.nameKnown = false;
    this.claimedName = null;
    this.recordFailed = false;
    this.descentDeepest = null;
    this.deepestFailed = false;
    this.nym = { value: '', error: null, href: null, price: this.nym.price };
    this.desk.setAccount(a);
  }

  /** Rooms that count as cleared: chain clears, plus guest clears the hub would accept (reachable ones). */
  private counted(): Set<string> {
    const chain = new Set(this.desk.chainRecord().rooms.keys());
    return countedRooms(this.loaded.rooms, chain, this.guest.runs().map((r) => r.roomID));
  }

  private clearedBits(): Map<string, number> {
    const counted = this.counted();
    const m = new Map<string, number>();
    for (const [id, r] of this.desk.chainRecord().rooms) m.set(id, r.stars);
    for (const r of this.guest.runs()) if (counted.has(r.roomID)) m.set(r.roomID, (m.get(r.roomID) ?? 0) | r.stars);
    return m;
  }

  private stars(): number {
    const counted = this.counted();
    return starTotal(this.guest.runs().filter((r) => counted.has(r.roomID)), this.desk.chainRecord());
  }

  private owned(): number[] {
    return ownedRelics(this.desk.chainRecord().relics | this.guest.relics());
  }

  private relicFor(): number {
    return this.owned().includes(this.prefs.relic) ? this.prefs.relic : 0;
  }

  private skinFor(): SkinId {
    return skinUnlocked(this.prefs.skin, this.stars()) ? this.prefs.skin : 'ember';
  }

  private setPref(p: Partial<typeof this.prefs>): void {
    this.prefs = { ...this.prefs, ...p };
    try {
      this.store.setItem(PREFS, JSON.stringify(this.prefs));
    } catch {
      // kept for this page
    }
  }

  private nameOf(id: string): string {
    return this.loaded.rooms.find((r) => r.id === id)?.name ?? ROOMS.find((r) => r.id === id)?.name ?? id.slice(id.lastIndexOf('/') + 1);
  }

  private model(): WorldModel {
    const cleared = this.clearedBits();
    return {
      rooms: this.loaded.rooms,
      offline: this.loaded.source === 'offline',
      cleared,
      unlocked: unlockedRooms(this.loaded.rooms, this.counted()),
      grids: this.grids,
      stars: this.stars(),
      descent: this.descentMap(),
    };
  }

  /** Today's floors for the map's first view, marked by this device's best attempt and the live one. */
  private descentMap(): DescentMapModel {
    const v = this.descentView();
    const bestCleared = v.bestToday ?? 0;
    const floors = Array.from({ length: this.rules.floors }, (_, i) => {
      const n = i + 1;
      const f = this.floorOf(v.day, n);
      return { n, grid: f.grid, pattern: f.patternName, objective: f.objective, chest: f.hasChest, best: this.descents.floorBest(v.day, n)?.beats ?? null, state: floorState(n, bestCleared, v.live?.floor ?? null) };
    });
    return { day: v.day, floors, live: v.live, bestToday: bestCleared };
  }

  private refreshWorldView(): void {
    this.world.update(this.model());
    this.updateChips();
  }

  /** A playable room: the embedded copy of a launch room, else RoomData from the chain. */
  private async roomFor(id: string): Promise<Room> {
    const local = ROOMS.find((r) => r.id === id);
    if (local) return local;
    const data = await this.hub.roomData(id);
    this.grids.set(id, data.grid);
    return roomFromData(id, this.nameOf(id), data);
  }

  private async details(id: string): Promise<RoomDetails | null> {
    try {
      const [data, board] = await Promise.all([this.hub.roomData(id), this.hub.board(id)]);
      if (!this.grids.has(id)) {
        this.grids.set(id, data.grid);
        this.refreshWorldView();
      }
      const top = board.slice(0, 3);
      const [author, ...names] = await Promise.all([this.hub.displayName(data.author), ...top.map((b) => this.hub.displayName(b.owner))]);
      return { author: author!, par: data.par, clears: data.clears, board: top.map((b, i) => ({ who: names[i]!, beats: b.beats, damage: b.damage, relic: b.relic })) };
    } catch (e) {
      console.warn('torchbeat: room details', e);
      return null;
    }
  }

  // ----- the map, rooms, races -----

  openWorld(): void {
    if (this.testing) return void this.openForge();
    if (this.world.isOpen) return this.closeWorld();
    this.closeSignin();
    this.leaveForMenu();
    this.app.setMenu(true);
    // From a launch room the map opens on the rooms; anywhere else on today's descent.
    this.world.open(this.model(), this.app.room.id, { view: isDescentRoom(this.app.room.id) ? 'descent' : 'rooms' });
    // Counts and boards may be stale: refresh in the background.
    if (this.loaded.source === 'chain') {
      this.hub.invalidate();
      void this.hub.world().then(
        (rooms) => {
          this.loaded = { source: 'chain', rooms };
          this.refreshWorldView();
        },
        () => undefined,
      );
    } else {
      // The chain may be back: try now instead of waiting for the next retry.
      this.feed?.retryNow();
    }
  }

  private closeWorld(): void {
    this.world.close();
    // A relic picked on the map applies to the room you go back to (a descent floor keeps the relic its attempt carries).
    if (!isDescentRoom(this.app.room.id) && this.app.relic !== this.relicFor()) this.app.play(this.app.room, this.relicFor(), this.app.currentRace);
    this.menuClosed();
  }

  private async playRoom(id: string): Promise<void> {
    try {
      const room = await this.roomFor(id);
      this.world.close();
      this.app.play(room, this.relicFor(), null);
      this.app.setMenu(false);
    } catch (e) {
      this.notices.show(`Could not load that room: ${(e as Error).message}`, 'bad');
    }
  }

  private async raceBest(id: string): Promise<void> {
    try {
      const [room, board] = await Promise.all([this.roomFor(id), this.hub.board(id)]);
      const top = board[0];
      if (!top) return this.notices.show('No runs to race in this room yet.');
      const path = GhostPath.fromLog(this.sim, room, top.relic, top.log);
      const who = await this.hub.displayName(top.owner);
      this.world.close();
      this.app.play(room, this.relicFor(), { path, header: `Race the best: ${top.beats} beats by ${who}${top.relic ? ` with ${RELICS[top.relic]!.name}` : ''}` });
      this.app.setMenu(false);
    } catch (e) {
      this.notices.show(`Could not start the race: ${(e as Error).message}`, 'bad');
    }
  }

  /** Next room: the nearest open room not yet cleared, else the next open room on the map. */
  private async nextRoom(): Promise<void> {
    this.app.blip(880, 0.07);
    const m = this.model();
    const here = this.app.room;
    const open = m.rooms.filter((r) => m.unlocked.has(r.id) && r.id !== here.id);
    const dist = (r: WorldRoom) => Math.abs(r.x - here.x) + Math.abs(r.y - here.y) + (Math.abs(r.x) + Math.abs(r.y)) / 100;
    const fresh = open.filter((r) => !m.cleared.has(r.id)).sort((a, b) => dist(a) - dist(b));
    const i = m.rooms.findIndex((r) => r.id === here.id);
    const after = [...m.rooms.slice(i + 1), ...m.rooms.slice(0, i + 1)].filter((r) => m.unlocked.has(r.id) && r.id !== here.id);
    const pick = fresh[0] ?? after[0];
    if (!pick) {
      this.app.play(here, this.relicFor(), null);
      return;
    }
    await this.playRoom(pick.id);
  }

  // ----- the Forge -----

  private async loadForge(): Promise<Forge> {
    if (this.forge) return this.forge;
    this.forgeMod ??= import('../forge/editor');
    const { Forge } = await this.forgeMod;
    this.forge ??= new Forge({
      sim: this.sim,
      atlas: this.atlas,
      cfg: this.cfg,
      rpc: this.rpc,
      storage: this.store,
      spriteEl: (n) => this.app.spriteEl(n),
      account: () => this.account?.master ?? null,
      world: () => ({ rooms: this.loaded.rooms, online: this.loaded.source === 'chain' }),
      refreshWorld: () => this.reloadWorld(),
      pickCell: (cells, current) => this.pickCell(cells, current),
      testPlay: (room) => this.startTest(room),
      close: () => this.menuClosed(),
      published: (roomID, cell) => void this.showPublished(roomID, cell),
      notice: (t, tone) => this.notices.show(t, tone),
      blip: (f) => this.app.blip(f, 0.04),
      devPublish: __TB_DEV_MNEMONIC__
        ? async (pkgPath, x, y) => {
            const { devCall } = await import('../chain/devsigner');
            return devCall(this.rpc, this.cfg, __TB_DEV_MNEMONIC__, pkgPath, 'Publish', [String(x), String(y)]);
          }
        : undefined,
    });
    return this.forge;
  }

  /** F, "Build a room", or back from a test-play. */
  private async openForge(): Promise<void> {
    if (this.forge?.isOpen) return;
    this.endTest();
    if (this.world.isOpen) this.world.close();
    this.closeSignin();
    this.leaveForMenu();
    this.app.setMenu(true);
    let forge: Forge;
    try {
      forge = await this.loadForge();
    } catch (e) {
      this.notices.show(`Could not open the Forge: ${(e as Error).message}`, 'bad');
      this.menuClosed();
      return;
    }
    forge.open();
  }

  private startTest(room: Room): void {
    if (!this.testing && this.app.room.id !== FORGE_TEST_ID && !isDescentRoom(this.app.room.id)) this.beforeTest = { room: this.app.room, relic: this.app.relic };
    this.descent = null;
    this.testing = true;
    document.body.dataset.forgeTest = '1';
    $('#testplay').hidden = false;
    const next = document.querySelector<HTMLButtonElement>('#clear [data-act="next"]')!;
    next.replaceChildren(Object.assign(document.createElement('kbd'), { textContent: 'Enter' }), ' Back to the Forge');
    $('#clear .forge-note').hidden = true;
    this.app.play(room, 0, null);
    this.app.setMenu(false);
  }

  private endTest(): void {
    if (!this.testing) return;
    this.testing = false;
    delete document.body.dataset.forgeTest;
    $('#testplay').hidden = true;
    $('#clear .forge-note').hidden = true;
    const next = document.querySelector<HTMLButtonElement>('#clear [data-act="next"]')!;
    next.replaceChildren(Object.assign(document.createElement('kbd'), { textContent: 'Enter' }), ' Next room');
    // Back on the room played before the test: the test room is not on the map.
    const back = this.beforeTest ?? { room: ROOMS[0]!, relic: 0 };
    this.beforeTest = null;
    if (this.app.room.id === FORGE_TEST_ID) this.app.play(back.room, back.relic, null);
  }

  /** The World map in pick mode; resolves with the cell chosen, or null. */
  private pickCell(cells: PickCell[], current: { x: number; y: number } | null): Promise<PickCell | null> {
    return new Promise((resolve) => {
      this.world.pick(
        this.model(),
        cells,
        current,
        (c) => {
          this.world.close();
          resolve(c);
        },
        () => {
          this.world.close();
          resolve(null);
        },
      );
    });
  }

  /** Fresh World() from the chain (the Forge needs current free cells). */
  private async reloadWorld(): Promise<void> {
    if (this.loaded.source !== 'chain') return;
    this.hub.invalidate();
    try {
      this.loaded = { source: 'chain', rooms: await this.hub.world() };
    } catch {
      // keep the last world
    }
  }

  /** A room was published: reload the world and show the new cell pulsing. */
  private async showPublished(roomID: string, cell: { x: number; y: number }): Promise<void> {
    await this.reloadWorld();
    void this.prefetchGrids();
    this.forge?.close();
    this.app.setMenu(true);
    const href = `${this.cfg.gnowebUrl}${roomID.replace(/^gno\.land/, '')}`;
    this.world.open(this.model(), this.loaded.rooms.some((r) => r.id === roomID) ? roomID : undefined, { pulse: { ...cell, id: roomID, href } });
    document.body.dataset.published = roomID;
  }

  // ----- dares -----

  /** `#/dare/<room>/<relic>/<log>`: checked with Verify (free), then raced. A dare that fails is shown and the room plays normally. */
  private async openDare(d: Dare): Promise<void> {
    this.app.descentFirst = false;
    await this.worldReady;
    this.endTest();
    this.forge?.close();
    let room: Room;
    try {
      room = await withTimeout(this.roomFor(d.roomID), DARE_TIMEOUT_MS);
    } catch {
      this.notices.show(`This dare's room is not on ${this.cfg.chainName} or could not be loaded.`, 'bad', 7000);
      return;
    }
    let ok: { beats: number } | null = null;
    let why = '';
    let local = false;
    try {
      const v = await withTimeout(this.hub.verify(d.roomID, d.log, d.relic, ''), DARE_TIMEOUT_MS);
      if (v.ok) ok = { beats: v.beats };
      else why = v.reason;
    } catch (e) {
      // Only when gno.land cannot be reached does the same engine check it here; a chain error is shown as is.
      if (!(e instanceof NetError || e instanceof TimeoutError)) {
        this.notices.show(`Could not check this dare on gno.land: ${(e as Error).message}. Playing the room normally.`, 'bad', 8000);
        this.app.play(room, this.relicFor(), null);
        document.body.dataset.dare = 'unchecked';
        return;
      }
      local = true;
      const r = JSON.parse(this.sim.tbRun(room.grid, room.props, room.objective, d.relic, d.log)) as { cleared: boolean; beats: number; reason: string };
      if (r.cleared) ok = { beats: r.beats };
      else why = `run:${r.reason}`;
    }
    if (!ok) {
      this.notices.show(`This dare does not hold up. ${reasonText(why)} Playing the room normally.`, 'bad', 8000);
      this.app.play(room, this.relicFor(), null);
      document.body.dataset.dare = 'rejected';
      return;
    }
    const path = GhostPath.fromLog(this.sim, room, d.relic, d.log);
    this.world.close();
    const relic = d.relic ? ` with ${RELICS[d.relic]!.name}` : '';
    this.app.play(room, this.relicFor(), { path, header: `Beat this run: ${ok.beats} beats${relic}` });
    if (this.app.started) this.app.setMenu(false);
    document.body.dataset.dare = local ? 'local' : 'verified';
    if (local) this.notices.show('Offline: this dare was checked with the local sim, not gno.land.', 'info', 6000);
  }

  private async copyDare(): Promise<void> {
    const run = this.lastClear;
    const floor = isDescentRoom(this.app.room.id) ? this.lastFloorDare : null;
    if (!run && !floor) return;
    let url: string;
    try {
      url = floor ? descentDareUrl(location.href, floor, this.dareLimits()) : dareUrl(location.href, { roomID: run!.roomID, relic: run!.relic, log: run!.log });
    } catch (e) {
      // A descent dare names a day the device clock does not count as started.
      console.warn('torchbeat: dare link', e);
      this.notices.show("Could not make this dare link. Check your device's date and time.", 'bad', 6000);
      return;
    }
    const btn = document.querySelector<HTMLButtonElement>('#clear [data-act="dare"]')!;
    document.body.dataset.copied = url;
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = 'Copied';
    } catch {
      // No clipboard (permissions, http): show the link to copy by hand.
      const note = $('#clear .save-note');
      note.replaceChildren(Object.assign(document.createElement('input'), { value: url, readOnly: true, className: 'dare-url', onfocus: (e: Event) => (e.target as HTMLInputElement).select() }));
    }
    setTimeout(() => (btn.textContent = 'Copy dare link'), 2000);
  }

  // ----- the daily descent -----

  /** What a descent dare is checked against: the generator's rules and today. */
  private dareLimits(): DescentDareLimits {
    return { ...this.rules, today: todayUTC() };
  }

  private floorOf(day: number, n: number): DescentFloor {
    const k = `${day}:${n}`;
    let f = this.floors.get(k);
    if (!f) {
      f = descentFloor(this.sim, day, n);
      this.floors.set(k, f);
    }
    return f;
  }

  /** The attempt in play, or null once the player has left it for another room. */
  private activeDescent(): DescentSession | null {
    const d = this.descent;
    if (d && this.app.room.id !== d.roomId) this.descent = null;
    return this.descent;
  }

  /** Today's floor 1 behind the title card, the floor its first key starts. */
  private previewDescent(): void {
    const day = todayUTC();
    this.app.play(floorRoom(day, 1, this.floorOf(day, 1), this.rules, 0), 0, null);
  }

  /** D, the title card's or the map's button, or R during an attempt: a new attempt on today's floors. */
  private startDescent(): void {
    this.endTest();
    this.forge?.close();
    this.closeSignin();
    if (this.world.isOpen) this.world.close();
    // An attempt keeps the day it started; a new one after midnight plays the new day.
    const day = todayUTC();
    void this.descentReader?.prefetchFloorBest(day, 1);
    this.descent = new DescentSession(
      this.sim,
      this.descents,
      this.rules,
      day,
      (d, n) => this.floorOf(d, n),
      (d, n) => this.descentReader?.cachedFloorBest(d, n) ?? null,
    );
    this.descentSubmit = null;
    this.playFloor();
  }

  /** Plays the attempt's live floor from the HP and relic it carries, racing this browser's best of it if any. */
  private playFloor(): void {
    const s = this.descent!;
    const p = s.play();
    const header = p.ghost?.source === 'chain' ? `Best today on floor ${p.n}: ${p.ghost.beats} beats` : `Your best on floor ${p.n}: ${p.ghost?.beats} beats`;
    const race = p.ghost ? { path: GhostPath.fromLog(this.sim, p.floor, p.ghost.relic, p.ghost.log, p.ghost.hp), header } : null;
    this.plainCard();
    this.app.play(p.room, p.relic, race, { hp: p.hp, maxBeats: this.rules.maxBeats });
    if (this.app.started) this.app.setMenu(false);
    document.body.dataset.descent = `${s.run.day}:${p.n}:${s.run.attempt}`;
    this.syncPanels();
  }

  /** Enter on a descent card: the next floor, or a new attempt once this one is over. */
  private descentNext(): void {
    const step = this.descent!.advance();
    // Enter in the short delay after a winning beat: the clear lands now and its card shows.
    if (step === null) return this.app.settle();
    if (step === 'next') this.playFloor();
    else this.startDescent();
  }

  /** A floor cleared in the live game: the session checks it is the live floor, replays and applies it. */
  private descentCleared(log: string): void {
    const s = this.activeDescent();
    if (!s) return this.dareFloorCleared(log);
    const card = s.cleared(this.app.room.id, log);
    if (!card) return; // not the live floor: nothing counts, nothing shows
    this.lastFloorDare = s.lastDare;
    // The next floor's chain best, for its ghost, while the card is up.
    if (s.phase === 'card') void this.descentReader?.prefetchFloorBest(s.run.day, s.run.floor);
    this.sendDescent(s);
    this.descentCard(card);
    this.syncPanels();
  }

  /** Hands the attempt to the descent submitter (it sends it only if it beats the chain best of the day). */
  private sendDescent(s: DescentSession): void {
    const a = this.account;
    if (!a?.canSign || this.needsSignin) return;
    const { day, attempt, id, clears } = s.run;
    const p = a.submitDescent({ day, attempt, id, ended: s.run.ended !== '', clears });
    if (!p) return;
    const prev = this.descentSubmit;
    this.descentSubmit = { status: 'submitting', day, attempt, id, onChain: prev?.id === id ? prev.onChain : 0, floors: clears.length };
    p.then(
      (st) => this.onDescentState({ ...st, day, attempt, id, ...(st.id === id ? {} : { onChain: 0, floors: clears.length }) }),
      (e: unknown) => console.warn('torchbeat: descent not sent', e),
    );
  }

  /** After sign-in or a new play key: today's best run played signed out, if it beats the chain best. */
  private handOverDescent(): void {
    // Ended only if the tab that played it recorded its end: it may still be live in another tab.
    const best = this.descents.bestRun(todayUTC());
    if (best) void this.account?.handOverLocal(best);
  }

  /** The submitter moved: if it is about the attempt in play, its card line follows. */
  private onDescentState(st: SubmitState): void {
    // A floor landed on chain: the board reads again (it shows the new row or rank).
    const prev = this.boardSubmit;
    const landed = st.onChain > 0 && (prev?.id !== st.id || prev.onChain !== st.onChain);
    this.boardSubmit = st;
    if (st.status === 'submitting' && st.id) this.descentSent.add(st.id);
    this.renderTray();
    if (landed) {
      this.boardRefresh?.landed();
      // A landed floor is a verified descent clear: the Tavern opens without another read.
      this.descentDeepest = Math.max(this.descentDeepest ?? 0, st.onChain);
      this.syncChat();
    }
    this.syncBoard();
    const run = this.descent?.run;
    if (!run || st.day !== run.day || st.id !== run.id) return;
    this.descentSubmit = st;
    if ($('#clear').dataset.mode === 'descent') this.renderDescentNote();
  }

  /** The descent card's gno.land line: a button to sign once more when the play key cannot send it. */
  private renderDescentNote(): void {
    const a = this.account;
    const signedIn = !!a?.canSign && !this.needsSignin;
    const n = descentNote(this.descentSubmit, { signedIn, renew: signedIn && !!a?.needsRenew });
    const note = $('#clear .save-note');
    if (note.querySelector('.dare-url')) return;
    if (!n.action) return void (note.textContent = n.text);
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'link gold', textContent: n.text });
    b.dataset.act = n.action;
    note.replaceChildren(b);
  }

  /** A death or out of time on the live descent floor ends the attempt: true when it did (the app then skips its rewind). */
  private descentOver(): boolean {
    const s = this.activeDescent();
    const card = s?.died(this.app.room.id, this.app.runLog);
    if (!card) return false;
    // The floors cleared before it are final now: the submitter may take this run up again later (another tab).
    if (s!.run.cleared > 0) this.sendDescent(s!);
    this.descentCard(card);
    this.syncPanels();
    return true;
  }

  /**
   * A menu (the map, the Forge) is about to take over. A clear waiting out its
   * short delay lands first; then a live floor with a beat in, or a dying hero,
   * is forfeit. Before the first beat, nothing changes.
   */
  private leaveForMenu(): void {
    const s = this.activeDescent();
    if (!s) return;
    this.app.settle();
    s.leave(this.app.room.id, this.app.runStarted);
    // A forfeit ends the run like a death: its floors so far are final.
    if (s.run.ended && s.run.cleared > 0) this.sendDescent(s);
    if (s.card) this.descentCard(s.card);
    this.syncPanels();
  }

  /** The menu closed: back to the descent card it left (never a replay of that floor), else the room as it was. */
  private menuClosed(): void {
    const s = this.activeDescent();
    const card = s?.back();
    if (!card) return this.app.setMenu(false);
    this.descentCard(card);
    this.app.showCard(s!.phase === 'over');
  }

  /** The clear card as a descent card: the floor or the end instead of CLEAR, no stars, the next step on Enter. */
  private descentCard(c: DescentCard): void {
    const el = $('#clear');
    el.dataset.mode = 'descent';
    if (c.tone) el.dataset.tone = c.tone;
    else delete el.dataset.tone;
    el.querySelector('.stamp')!.textContent = c.stamp;
    el.querySelector<HTMLElement>('.stats')!.replaceChildren(...c.lines.flatMap((l, i) => (i ? [document.createElement('br'), l] : [l])));
    if (c.tone) el.querySelector<HTMLElement>('.race-result')!.hidden = true;
    el.querySelector<HTMLElement>('.forge-note')!.hidden = true;
    const kb = (k: string) => Object.assign(document.createElement('kbd'), { textContent: k });
    el.querySelector('[data-act="next"]')!.replaceChildren(kb('Enter'), ` ${c.next}`);
    el.querySelector('[data-act="retry"]')!.replaceChildren(kb('R'), ' Restart descent');
    const dare = el.querySelector<HTMLButtonElement>('[data-act="dare"]')!;
    dare.hidden = !c.dare;
    dare.textContent = 'Copy dare link';
    el.querySelector('.save-note')!.replaceChildren();
    this.renderDescentNote();
    el.hidden = false;
    document.body.dataset.descentCard = c.stamp;
  }

  /** Back to the plain clear card (a room clear, a Forge test or a descent dare). */
  private plainCard(): void {
    const el = $('#clear');
    delete document.body.dataset.descentCard;
    if (el.dataset.mode !== 'descent') return;
    delete el.dataset.mode;
    delete el.dataset.tone;
    el.querySelector('.stamp')!.textContent = 'CLEAR';
    const kb = (k: string) => Object.assign(document.createElement('kbd'), { textContent: k });
    el.querySelector('[data-act="next"]')!.replaceChildren(kb('Enter'), this.testing ? ' Back to the Forge' : ' Next room');
    el.querySelector('[data-act="retry"]')!.replaceChildren(kb('R'), ' Retry');
    el.querySelector<HTMLButtonElement>('[data-act="dare"]')!.hidden = false;
    el.querySelector('.save-note')!.textContent = '';
  }

  /** A descent dare's floor cleared: the race card, with the dare passed on and the descent next. */
  private dareFloorCleared(log: string): void {
    const m = /^descent-dare:(\d+):(\d+):(\d):(\d)$/.exec(this.app.room.id);
    this.plainCard();
    const el = $('#clear');
    const kb = (k: string) => Object.assign(document.createElement('kbd'), { textContent: k });
    el.querySelector('[data-act="next"]')!.replaceChildren(kb('Enter'), ' Daily descent');
    if (m) this.lastFloorDare = { day: Number(m[1]), floor: Number(m[2]), relic: Number(m[3]), hp: Number(m[4]), log };
    el.querySelector('.save-note')!.textContent = 'Played locally. Not saved to gno.land.';
  }

  /** `#/dare/descent/<day>/<floor>/<relic>/<hp>/<log>`: replayed by the local sim (no chain needed), then raced from the same relic and HP. */
  private openDescentDare(d: DescentDare): void {
    this.app.descentFirst = false;
    this.endTest();
    this.forge?.close();
    this.descent = null;
    let floor: DescentFloor;
    try {
      floor = this.floorOf(d.day, d.floor);
    } catch (e) {
      this.notices.show(`Could not draw this dare's floor: ${(e as Error).message}`, 'bad', 7000);
      return;
    }
    const res = replay(this.sim, floor, d.relic, d.log, d.hp);
    const room = { ...floorRoom(d.day, d.floor, floor, this.rules, d.relic), id: `descent-dare:${d.day}:${d.floor}:${d.relic}:${d.hp}` };
    room.name = `Dare: ${room.name}`;
    const opts = { hp: d.hp, maxBeats: this.rules.maxBeats };
    this.world.close();
    this.plainCard();
    if (!res.cleared) {
      this.notices.show(`This dare does not hold up. ${reasonText(`run:${res.reason}`)} Playing the floor without its ghost.`, 'bad', 8000);
      this.app.play(room, d.relic, null, opts);
      document.body.dataset.dare = 'rejected';
    } else {
      const relic = d.relic ? ` with ${RELICS[d.relic]!.name}` : '';
      const path = GhostPath.fromLog(this.sim, floor, d.relic, d.log, d.hp);
      this.app.play(room, d.relic, { path, header: `Beat this run: ${res.beats} beats on floor ${d.floor}${relic}, from ${d.hp} HP` }, opts);
      document.body.dataset.dare = 'local';
    }
    if (this.app.started) this.app.setMenu(false);
  }

  private badDescentDare(): void {
    this.notices.show('This descent dare link is broken or names a day that has not started.', 'bad', 7000);
  }

  // ----- clears and saves -----

  private onClear(d: { roomId: string; relic: number; log: string; beats: number; damage: number; chest: boolean }): void {
    const room = this.app.room;
    if (this.testing || d.roomId === FORGE_TEST_ID) {
      // A Forge test-play: the clear may become the room's proof. Nothing is saved as a run.
      const r = this.forge?.recordClear(d.roomId, room.grid, room.props, room.objective, d.log) ?? { ok: false, text: 'The Forge is not open.' };
      const note = $('#clear .forge-note');
      note.hidden = false;
      note.textContent = r.text;
      note.dataset.tone = r.ok ? 'ok' : 'bad';
      document.body.dataset.forgeProof = r.ok ? d.log : '';
      return;
    }
    if (isDescentRoom(d.roomId)) return this.descentCleared(d.log);
    this.plainCard();
    const run: GuestRun = {
      roomID: d.roomId,
      log: d.log,
      relic: d.relic,
      beats: d.beats,
      damage: d.damage,
      stars: 1 | (d.damage === 0 ? 2 : 0) | (d.beats <= room.par ? 4 : 0),
      gained: d.chest && room.chest ? room.chest : 0,
      at: Date.now(),
    };
    this.lastClear = run;
    this.guest.record(run);
    document.querySelector<HTMLButtonElement>('#clear [data-act="dare"]')!.textContent = 'Copy dare link';
    if (this.account?.canSign) this.reportSave(run, this.desk.save(run));
    this.renderSaveNote();
    this.app.setSkin(this.skinFor());
    this.refreshWorldView();
  }

  private saveNote: string | null = null;

  /** The clear card's save line: a Save button for guests, else what happened to this run. */
  private renderSaveNote(): void {
    const run = this.lastClear;
    const note = $('#clear .save-note');
    if (!run || note.querySelector('.dare-url') || isDescentRoom(this.app.room.id)) return;
    const acct = this.account;
    if (acct?.canSign) {
      const same = (r: { roomID: string; log: string; relic: number }) => r.roomID === run.roomID && r.log === run.log && r.relic === run.relic;
      const item = acct.items().filter(same).pop();
      const claimed = this.guest.runs().some((r) => same(r) && r.claimed?.includes(acct.master));
      if (item?.state === 'verified') note.textContent = 'Verified on gno.land.';
      else if (item?.state === 'failed') note.textContent = `Not saved: ${reasonText(item.reason)}`;
      else if (claimed || item) note.textContent = 'In the save tray.';
      else if (!this.desk.ready) note.textContent = 'Loading your record...';
      else note.textContent = this.saveNote ?? 'Claim it from your account.';
      return;
    }
    if (note.querySelector('[data-act="save"]')) return;
    const save = Object.assign(document.createElement('button'), { type: 'button', className: 'link gold', textContent: 'Save to gno.land' });
    save.dataset.act = 'save';
    note.replaceChildren(save);
  }

  /** What happened to a run handed to the save desk, for the clear card. */
  private reportSave(run: GuestRun, o: SaveOutcome): void {
    if (o.kind === 'queued') this.renderTray();
    if (this.lastClear !== run) return;
    if (o.kind === 'skipped') {
      const why = o.reason;
      this.saveNote =
        why === 'done'
          ? 'Your gno.land record already has this run or better.'
          : `Not saved: ${SKIP_TEXT[why]}.${why === 'unreachable' || why === 'relic' ? ' Claim your earlier clears first.' : ''}`;
    } else if (o.kind === 'error') this.saveNote = `Not saved: ${o.message}`;
    else this.saveNote = null;
    this.renderSaveNote();
  }

  private claimAll(): void {
    if (!this.account?.canSign) return;
    const n = this.desk.claimAll();
    if (n === null) return this.notices.show('Loading your record first. Try again in a moment.', 'info');
    this.notices.show(`Claiming ${n} ${n === 1 ? 'clear' : 'clears'}. Watch the tray.`, 'ok');
    this.renderTray();
    this.updateChips();
  }

  private onQueueEvent(type: string, d: { id?: string; roomID?: string; owner?: string; reason?: string; mode?: string }): void {
    const acct = this.account;
    if (type === QUEUE_EVENTS.verified && d.roomID) {
      this.hub.invalidate(d.roomID, acct?.master);
      document.body.dataset.verified = d.roomID;
      void this.refreshPlayer();
      void this.hub.world().then(
        (rooms) => {
          this.loaded = { source: 'chain', rooms };
          this.refreshWorldView();
        },
        () => undefined,
      );
    } else if (type === QUEUE_EVENTS.failed && d.id && acct) {
      // Locked or relic: back on the claim list for later. Anything else: kept on the run, listed as skipped.
      this.desk.onFailed(d.id);
    } else if (type === QUEUE_EVENTS.needsSignin) {
      this.needsSignin = true;
      this.notices.show('Sign in again to keep saving. Your runs wait in the tray.', 'bad', 6000);
    } else if (type === QUEUE_EVENTS.modeChanged) {
      this.notices.show('The play key can no longer pay. Each save asks Adena now.', 'info', 6000);
    }
    this.renderTray();
    this.updateChips();
  }

  private renderTray(): void {
    const acct = this.account;
    const items = acct?.items() ?? [];
    const label = acct?.mode === 'session' ? 'Play key' : acct?.mode === 'wallet' ? 'Each save asks Adena.' : acct?.mode === 'direct' ? 'Dev key' : null;
    const bs = acct && this.cfg.descentPath ? this.boardSubmit : null;
    const st = bs && (bs.status === 'caught-up' || bs.status === 'done') && !this.descentSent.has(bs.id ?? '') ? null : bs;
    const page = `${this.cfg.gnowebUrl}${(this.cfg.descentPath ?? '').replace(/^gno\.land/, '')}:player/${acct?.master ?? ''}`;
    this.tray.render(items, label, descentTrayRow(st, page));
    // The queue announces only some steps: poll while anything is in flight.
    const active = items.some((i) => ['queued', 'committing', 'committed', 'revealing'].includes(i.state));
    clearTimeout(this.trayTimer);
    if (active) this.trayTimer = window.setTimeout(() => this.renderTray(), 600);
  }

  // ----- account -----

  private async resumeAccount(): Promise<void> {
    if (__TB_DEV_MNEMONIC__) return; // a dev build signs in with the dev key on request
    if (!this.cfg.hubPath) return; // no hub to sign for
    // Only fetch the signing chunk early when this browser has played as an account on this chain.
    if (!this.store.getItem(`torchbeat/account/v1/${this.cfg.chainId}`)) return;
    try {
      const mod = await this.chain();
      this.useAccount(await mod.Account.restore(this.deps()));
    } catch (e) {
      console.warn('torchbeat: could not resume the account', e);
      return;
    }
    if (!this.account) return;
    this.renderTray();
    await this.refreshPlayer();
    void this.account.drain();
    void this.account.resumeDescent();
    this.handOverDescent();
  }

  private updateChips(): void {
    const chip = $('#account-chip');
    const save = $('#save-chip');
    const a = this.account;
    chip.replaceChildren();
    if (a?.canSign && !this.needsSignin) {
      chip.append(Object.assign(document.createElement('span'), { className: 'dot' }), this.accountName ?? shortAddr(a.master));
      chip.title = a.master;
    } else if (a) {
      chip.append(`${this.accountName ?? shortAddr(a.master)}: sign in to save`);
    } else {
      chip.append('Guest. ', Object.assign(document.createElement('u'), { textContent: 'Sign in' }));
    }
    const plan = a?.canSign ? this.desk.plan() : null;
    const n = plan?.order.length ?? 0;
    if (a?.canSign) {
      save.hidden = n === 0;
      save.textContent = `Claim your ${n} ${n === 1 ? 'clear' : 'clears'}`;
    } else {
      save.hidden = this.guest.runs().length === 0;
      save.textContent = 'Save to gno.land';
    }
    if (this.si.open) this.renderSigninPanel();
    this.renderSaveNote();
    this.syncPanels();
  }

  private async openSignin(): Promise<void> {
    if (!this.cfg.hubPath) {
      this.notices.show('This build has no hub set (VITE_TB_HUB), so clears cannot be saved. Guest play works.', 'bad', 7000);
      return;
    }
    if (this.world.isOpen) this.closeWorld();
    this.si = { ...this.si, open: true, error: null };
    $('#signin').hidden = false;
    document.body.dataset.modal = '1';
    this.renderSigninPanel();
    await this.refreshFacts();
  }

  private closeSignin(): void {
    if (!this.si.open) return;
    this.si.open = false;
    $('#signin').hidden = true;
    delete document.body.dataset.modal;
  }

  /** What the panel needs to know: Adena present, its network, the balance. */
  private async refreshFacts(): Promise<void> {
    const a = this.account;
    if (a && !a.canSign) {
      this.si.walletChain = await a.network();
      this.si.balance = null;
      this.renderSigninPanel();
      if (this.si.walletChain === this.cfg.chainId) {
        try {
          this.si.balance = await a.balance();
        } catch (e) {
          this.si.error = `Could not read the balance: ${(e as Error).message}`;
        }
      }
    }
    this.renderSigninPanel();
  }

  private renderSigninPanel(): void {
    if (!this.si.open) return;
    const a = this.account;
    const signed = !!a?.canSign && !this.needsSignin;
    const step = signed
      ? 'done'
      : signinStep(
          { hasAdena: 'adena' in window, address: a?.master ?? null, chainId: this.si.walletChain, balance: this.si.balance, session: false },
          this.cfg.chainId,
        );
    const plan = signed ? this.desk.plan() : null;
    const skipped = [
      ...(plan?.skipped ?? []).filter((s) => s.reason !== 'done').map((s) => `${this.nameOf(s.run.roomID)}: ${SKIP_TEXT[s.reason]}.`),
      ...(signed ? this.desk.rejected() : []).map((r) => `${this.nameOf(r.run.roomID)}: ${reasonText(r.reason)}`),
    ];
    const view: SigninView = {
      step,
      dev: !!__TB_DEV_MNEMONIC__,
      address: a?.master ?? null,
      name: this.accountName && this.accountName.startsWith('@') ? this.accountName : null,
      walletChain: this.si.walletChain,
      chainId: this.cfg.chainId,
      chainName: this.cfg.chainName,
      faucetUrl: this.cfg.faucetUrl,
      mode: a?.mode ?? null,
      busy: this.si.busy,
      error: this.si.error,
      claim: {
        count: plan?.order.length ?? 0,
        skipped,
        offline: this.loaded.source === 'offline',
        loading: signed && plan === null && this.loaded.source !== 'offline',
      },
      renew: signed && !!a?.needsRenew,
      nym: null,
    };
    // The name is "@..." once r/sys/users has one, the short address when it has none, null before it is read.
    if (canClaimName({ signedIn: signed, name: this.claimedName ?? view.name, nameKnown: this.nameKnown, mode: a?.mode ?? null })) {
      if (this.nym.price === undefined) {
        this.nym.price = null;
        void registerPrice(this.rpc).then((p) => {
          this.nym.price = p;
          this.renderSigninPanel();
        });
      }
      view.nym = { value: this.nym.value, error: this.nym.error, href: this.nym.href, price: this.nym.price };
    }
    renderSignin($('#signin'), view);
  }

  /** "Claim your @name": one Adena approval, then the new name everywhere (header, chat, boards, bylines). */
  private async claimNym(): Promise<void> {
    const a = this.account;
    if (!a || this.si.busy) return;
    const name = this.nym.value.trim();
    const bad = validNym(name);
    if (bad) {
      this.nym = { ...this.nym, error: bad, href: null };
      return this.renderSigninPanel();
    }
    this.si = { ...this.si, busy: 'Approve the name in Adena, then wait for its block...', error: null };
    this.nym = { ...this.nym, error: null, href: null };
    this.renderSigninPanel();
    try {
      await a.claimName(name);
      // Bylines were cached as names; read them again as rooms come up.
      this.authors.clear();
      this.authorReads.clear();
      this.nym = { value: '', error: null, href: null, price: this.nym.price };
      this.hub.forgetName(a.master);
      if (this.account === a) {
        // The block has it, so this is the name; later reads confirm it from r/sys/users.
        this.claimedName = `@${name}`;
        this.accountName = `@${name}`;
        this.nameKnown = true;
        this.chat?.rename(a.master, name);
      }
      this.notices.show(`Your name is @${name} now.`, 'ok', 4200);
    } catch (e) {
      const t = claimErrorText(e, this.cfg) ?? { text: walletMessage(e) };
      this.nym = { ...this.nym, error: t.text, href: t.href ?? null };
    }
    // "No name" was cached as final; a claim that landed late shows on the next read.
    this.hub.forgetName(a.master);
    this.si.busy = null;
    this.updateChips();
    this.app.syncPanels();
  }

  private async signinAction(act: SigninAction): Promise<void> {
    if (act === 'close') return this.closeSignin();
    if (act === 'name') return this.claimNym();
    if (act === 'copy') {
      try {
        await navigator.clipboard.writeText(this.account?.master ?? '');
        this.notices.show('Address copied.', 'ok', 2000);
      } catch {
        this.notices.show('Could not copy. Select the address and copy it by hand.', 'bad', 4000);
      }
      return;
    }
    const busy: Partial<Record<SigninAction, string>> = {
      connect: 'Waiting for Adena...',
      network: 'Waiting for Adena to switch...',
      session: 'Approve the play key in Adena...',
      recheck: 'Checking the balance...',
      dev: 'Signing in with the dev key...',
      signout: this.account?.mode === 'session' ? 'Approve the play key revoke in Adena...' : 'Signing out...',
    };
    this.si = { ...this.si, busy: busy[act] ?? null, error: null };
    this.renderSigninPanel();
    try {
      const mod = await this.chain();
      switch (act) {
        case 'connect':
          this.useAccount(await mod.Account.connect(this.deps()));
          break;
        case 'network':
          await this.account!.switchNetwork();
          break;
        case 'session':
          await this.account!.createSession();
          break;
        case 'wallet':
          this.account!.useWallet();
          break;
        case 'dev':
          if (__TB_DEV_MNEMONIC__) {
            const { devSigner } = await import('../chain/devsigner');
            this.useAccount(mod.Account.withSigner(this.deps(), await devSigner(this.rpc, this.cfg, __TB_DEV_MNEMONIC__)));
          }
          break;
        case 'claim':
          this.claimAll();
          break;
        case 'signout': {
          const out = this.account ? await this.account.signOut() : 'none';
          this.useAccount(null);
          this.si.walletChain = null;
          this.si.balance = null;
          this.tray.render([], null);
          const n = signOutNotice(out);
          this.notices.show(n.text, n.tone, n.tone === 'bad' ? 9000 : 4200);
          break;
        }
      }
      this.needsSignin = false;
    } catch (e) {
      this.si.error = walletMessage(e);
    }
    this.si.busy = null;
    if (this.account?.canSign) {
      await this.refreshPlayer();
      this.renderTray();
      void this.account.drain();
      void this.account.resumeDescent();
      this.handOverDescent();
      if ($('#clear').dataset.mode === 'descent') this.renderDescentNote();
    } else {
      await this.refreshFacts();
    }
    this.updateChips();
  }
}
