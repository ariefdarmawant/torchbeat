// The layer around the play loop: the world map, races and dares, guest
// clears and claiming them, sign-in, the save tray and its VERIFIED stamps.
//
// Reads (World, RoomData, Board, PlayerData, Verify) go through the small
// HubReader. The signing code (Adena, sessions, the queue) is a separate chunk
// loaded with a dynamic import once the first frame is up. If the chain does
// not answer within 4 s the launch rooms are played from the embedded copy.

import type { App } from '../main';
import { chainConfig } from '../chain/config';
import { Rpc } from '../chain/rpc';
import { QUEUE_EVENTS } from '../chain/hold';
import type { Account, AccountDeps } from '../chain/account';
import { HubReader, OFFLINE_WORLD, loadWorld, roomFromData, roomPageUrl, shortAddr, type LoadedWorld, type PlayerInfo } from '../chain/hub';
import { ROOMS, type Room } from '../game/rooms';
import { GhostPath } from '../game/ghost';
import type { SimApi } from '../game/simbridge';
import {
  EMPTY_RECORD,
  GuestStore,
  RELICS,
  claimOrder,
  ownedRelics,
  skinUnlocked,
  starTotal,
  unlockedRooms,
  type ChainRecord,
  type GuestRun,
  type SkinId,
  type SkipReason,
  type WorldRoom,
} from '../game/progress';
import type { Atlas } from '../render/atlas';
import { WorldScreen, type RoomDetails, type WorldModel } from './world';
import { Notices, Tray, reasonText } from './toasts';
import { renderSignin, signinStep, type SigninAction, type SigninView } from './signin';
import { dareUrl, parseDare, type Dare } from './dare';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PREFS = 'torchbeat/prefs/v1';
const DARE_TIMEOUT_MS = 4000;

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

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error('timeout')), ms)))]).finally(() => clearTimeout(t));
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
  private worldReady: Promise<void> = Promise.resolve();
  private readonly grids = new Map<string, string>(ROOMS.map((r) => [r.id, r.grid]));
  private player: PlayerInfo | null = null;
  private account: Account | null = null;
  private accountMod: Promise<typeof import('../chain/account')> | null = null;
  private accountName: string | null = null;
  private needsSignin = false;
  private trayTimer = 0;
  private lastClear: GuestRun | null = null;
  private prefs: { relic: number; skin: SkinId } = { relic: 0, skin: 'ember' };
  private si: { open: boolean; busy: string | null; error: string | null; walletChain: string | null; balance: bigint | null } = {
    open: false,
    busy: null,
    error: null,
    walletChain: null,
    balance: null,
  };

  constructor(
    private readonly app: App,
    private readonly sim: SimApi,
    atlas: Atlas,
  ) {
    try {
      this.prefs = { ...this.prefs, ...(JSON.parse(this.store.getItem(PREFS) ?? '{}') as Partial<typeof this.prefs>) };
    } catch {
      // defaults
    }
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
      },
      (n) => app.spriteEl(n),
    );
    this.tray = new Tray($('#tray'), {
      retry: (id) => this.account?.retry(id),
      roomName: (id) => this.nameOf(id),
      roomUrl: (id) => roomPageUrl(this.cfg, id),
      stamped: () => this.app.sfx('verified_stamp'),
    });
    app.hooks = { map: () => this.openWorld(), next: () => void this.nextRoom() };
    app.setSkin(this.skinFor());
  }

  /** Runs after the first frame: wires the UI, loads the world, resumes a saved account, opens a dare. */
  async start(): Promise<void> {
    this.bind();
    this.updateChips();
    const dare = parseDare(location.hash);
    this.worldReady = this.loadWorld();
    if (dare) void this.openDare(dare);
    await this.worldReady;
    // The signing chunk: fetched once the world is up, so it never competes with the first paint.
    this.chain();
    await this.resumeAccount();
  }

  // ----- wiring -----

  private bind(): void {
    $('#map-btn').addEventListener('click', () => this.openWorld());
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
    addEventListener('keydown', (e) => {
      if (this.si.open && e.code === 'Escape') this.closeSignin();
    });
    addEventListener('hashchange', () => {
      const d = parseDare(location.hash);
      if (d) void this.openDare(d);
    });
    for (const type of Object.values(QUEUE_EVENTS)) addEventListener(type, (e) => this.onQueueEvent(type, (e as CustomEvent).detail ?? {}));
    addEventListener('torchbeat:clear', (e) => this.onClear((e as CustomEvent).detail));
  }

  private chain(): Promise<typeof import('../chain/account')> {
    this.accountMod ??= import('../chain/account');
    return this.accountMod;
  }

  private deps(): AccountDeps {
    return { cfg: this.cfg, rpc: this.rpc, storage: this.store, events: window };
  }

  // ----- data -----

  private async loadWorld(): Promise<void> {
    this.loaded = await loadWorld(this.hub, { timeoutMs: 4000 });
    document.body.dataset.world_source = this.loaded.source;
    const banner = $('#banner');
    banner.hidden = this.loaded.source !== 'offline';
    banner.textContent = 'Offline. Playing the launch rooms.';
    if (this.loaded.source === 'offline') console.warn('torchbeat: world offline:', this.loaded.error);
    else void this.prefetchGrids();
    this.refreshWorldView();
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

  private async refreshPlayer(): Promise<void> {
    const a = this.account;
    if (!a || this.loaded.source === 'offline') return;
    try {
      this.player = await this.hub.playerData(a.master);
      this.accountName = await this.hub.displayName(a.master);
    } catch (e) {
      console.warn('torchbeat: PlayerData', e);
    }
    this.app.setSkin(this.skinFor());
    this.updateChips();
    this.refreshWorldView();
  }

  private record(): ChainRecord {
    if (!this.player || !this.account) return EMPTY_RECORD;
    return { rooms: new Map(this.player.rooms.map((r) => [r.id, { best: r.best, damage: r.damage, stars: r.stars }])), relics: this.player.relics };
  }

  /** The chain record plus whatever this account has queued: what the hub will hold once the queue drains. */
  private recordWithQueued(): ChainRecord {
    const base = this.record();
    const rec: ChainRecord = { rooms: new Map(base.rooms), relics: base.relics };
    const owner = this.account?.master;
    if (!owner) return rec;
    const merge = (id: string, best: number, damage: number, stars: number, gained: number) => {
      const cur = rec.rooms.get(id);
      const better = !cur || best < cur.best || (best === cur.best && damage < cur.damage);
      rec.rooms.set(id, { best: better ? best : cur.best, damage: better ? damage : cur.damage, stars: (cur?.stars ?? 0) | stars });
      if (gained) rec.relics |= 1 << gained;
    };
    for (const r of this.guest.runs()) if (r.claimed?.includes(owner)) merge(r.roomID, r.beats, r.damage, r.stars, r.gained);
    for (const i of this.account!.items()) if (i.state !== 'failed') merge(i.roomID, i.beats ?? i.log.length, i.damage ?? 0, 1, 0);
    return rec;
  }

  private clearedBits(): Map<string, number> {
    const m = new Map<string, number>();
    for (const [id, r] of this.record().rooms) m.set(id, r.stars);
    for (const r of this.guest.runs()) m.set(r.roomID, (m.get(r.roomID) ?? 0) | r.stars);
    return m;
  }

  private stars(): number {
    return starTotal(this.guest.runs(), this.record());
  }

  private owned(): number[] {
    return ownedRelics((this.player && this.account ? this.player.relics : 0) | this.guest.relics());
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
      unlocked: unlockedRooms(this.loaded.rooms, new Set(cleared.keys())),
      grids: this.grids,
      stars: this.stars(),
    };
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
    if (this.world.isOpen) return this.closeWorld();
    this.closeSignin();
    this.app.setMenu(true);
    this.world.open(this.model(), this.app.room.id);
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
      // Try the chain again: it may be back.
      void this.loadWorld();
    }
  }

  private closeWorld(): void {
    this.world.close();
    // A relic picked on the map applies to the room you go back to.
    if (this.app.relic !== this.relicFor()) this.app.play(this.app.room, this.relicFor(), this.app.currentRace);
    this.app.setMenu(false);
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

  // ----- dares -----

  /** `#/dare/<room>/<relic>/<log>`: checked with Verify (free), then raced. A dare that fails is shown and the room plays normally. */
  private async openDare(d: Dare): Promise<void> {
    await this.worldReady;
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
    } catch {
      // gno.land unreachable: the same engine checks it here.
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
    if (!run) return;
    const url = dareUrl(location.href, { roomID: run.roomID, relic: run.relic, log: run.log });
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

  // ----- clears and saves -----

  private onClear(d: { roomId: string; relic: number; log: string; beats: number; damage: number; chest: boolean }): void {
    const room = this.app.room;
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
    this.saveNote = this.account?.canSign ? this.saveRun(run) : null;
    this.renderSaveNote();
    this.app.setSkin(this.skinFor());
    this.refreshWorldView();
  }

  private saveNote: string | null = null;

  /** The clear card's save line: a Save button for guests, else what happened to this run. */
  private renderSaveNote(): void {
    const run = this.lastClear;
    const note = $('#clear .save-note');
    if (!run || note.querySelector('.dare-url')) return;
    const acct = this.account;
    if (acct?.canSign) {
      const same = (r: { roomID: string; log: string; relic: number }) => r.roomID === run.roomID && r.log === run.log && r.relic === run.relic;
      const item = acct.items().filter(same).pop();
      const claimed = this.guest.runs().some((r) => same(r) && r.claimed?.includes(acct.master));
      if (item?.state === 'verified') note.textContent = 'Verified on gno.land.';
      else if (item?.state === 'failed') note.textContent = `Not saved: ${reasonText(item.reason)}`;
      else note.textContent = claimed || item ? 'In the save tray.' : (this.saveNote ?? 'Claim it from your account.');
      return;
    }
    if (note.querySelector('[data-act="save"]')) return;
    const save = Object.assign(document.createElement('button'), { type: 'button', className: 'link gold', textContent: 'Save to gno.land' });
    save.dataset.act = 'save';
    note.replaceChildren(save);
  }

  /** Queues one run for the signed-in account if it is claimable now; returns the line for the clear card. */
  private saveRun(run: GuestRun): string {
    const acct = this.account!;
    const plan = claimOrder([run], this.loaded.rooms, this.recordWithQueued());
    if (plan.order.length === 0) {
      const why = plan.skipped[0]!.reason;
      if (why === 'done') return 'Your gno.land record already has this run or better.';
      return `Not saved: ${SKIP_TEXT[why]}.${why === 'unreachable' || why === 'relic' ? ' Claim your earlier clears first.' : ''}`;
    }
    try {
      acct.add({ roomID: run.roomID, log: run.log, relic: run.relic });
      this.guest.markClaimed(run.roomID, run.log, run.relic, acct.master);
      this.renderTray();
      return 'Saving to gno.land.';
    } catch (e) {
      return `Not saved: ${(e as Error).message}`;
    }
  }

  private claimPlan() {
    const acct = this.account;
    if (!acct) return null;
    return claimOrder(this.guest.unclaimed(acct.master), this.loaded.rooms, this.recordWithQueued());
  }

  private claimAll(): void {
    const acct = this.account;
    const plan = this.claimPlan();
    if (!acct?.canSign || !plan) return;
    for (const r of plan.order) {
      acct.add({ roomID: r.roomID, log: r.log, relic: r.relic });
      this.guest.markClaimed(r.roomID, r.log, r.relic, acct.master);
    }
    for (const s of plan.skipped) if (s.reason === 'done') this.guest.markClaimed(s.run.roomID, s.run.log, s.run.relic, acct.master);
    this.notices.show(`Claiming ${plan.order.length} ${plan.order.length === 1 ? 'clear' : 'clears'}. Watch the tray.`, 'ok');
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
      // A refused claim goes back to the guest list so it can be claimed again later.
      const item = acct.items().find((i) => i.id === d.id);
      if (item?.state === 'failed') this.guest.unmarkClaimed(item.roomID, item.log, item.relic, acct.master);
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
    this.tray.render(items, label);
    // The queue announces only some steps: poll while anything is in flight.
    const active = items.some((i) => ['queued', 'committing', 'committed', 'revealing'].includes(i.state));
    clearTimeout(this.trayTimer);
    if (active) this.trayTimer = window.setTimeout(() => this.renderTray(), 600);
  }

  // ----- account -----

  private async resumeAccount(): Promise<void> {
    if (__TB_DEV_MNEMONIC__) return; // a dev build signs in with the dev key on request
    // Only fetch the signing chunk early when this browser has played as an account on this chain.
    if (!this.store.getItem(`torchbeat/account/v1/${this.cfg.chainId}`)) return;
    try {
      const mod = await this.chain();
      this.account = await mod.Account.restore(this.deps());
    } catch (e) {
      console.warn('torchbeat: could not resume the account', e);
      return;
    }
    if (!this.account) return;
    this.renderTray();
    await this.refreshPlayer();
    void this.account.drain();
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
    const plan = a?.canSign ? this.claimPlan() : null;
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
  }

  private async openSignin(): Promise<void> {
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
    const plan = signed ? this.claimPlan() : null;
    const view: SigninView = {
      step,
      dev: !!__TB_DEV_MNEMONIC__,
      address: a?.master ?? null,
      name: this.accountName && this.accountName.startsWith('@') ? this.accountName : null,
      walletChain: this.si.walletChain,
      chainId: this.cfg.chainId,
      chainName: this.cfg.chainName,
      mode: a?.mode ?? null,
      busy: this.si.busy,
      error: this.si.error,
      claim: {
        count: plan?.order.length ?? 0,
        skipped: (plan?.skipped ?? []).filter((s) => s.reason !== 'done').map((s) => `${this.nameOf(s.run.roomID)}: ${SKIP_TEXT[s.reason]}.`),
        offline: this.loaded.source === 'offline',
      },
    };
    renderSignin($('#signin'), view);
  }

  private async signinAction(act: SigninAction): Promise<void> {
    if (act === 'close') return this.closeSignin();
    if (act === 'copy') {
      await navigator.clipboard?.writeText(this.account?.master ?? '').catch(() => undefined);
      this.notices.show('Address copied.', 'ok', 2000);
      return;
    }
    const busy: Partial<Record<SigninAction, string>> = {
      connect: 'Waiting for Adena...',
      network: 'Waiting for Adena to switch...',
      session: 'Approve the play key in Adena...',
      recheck: 'Checking the balance...',
      dev: 'Signing in with the dev key...',
    };
    this.si = { ...this.si, busy: busy[act] ?? null, error: null };
    this.renderSigninPanel();
    try {
      const mod = await this.chain();
      switch (act) {
        case 'connect':
          this.account = await mod.Account.connect(this.deps());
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
            this.account = mod.Account.withSigner(this.deps(), await devSigner(this.rpc, this.cfg, __TB_DEV_MNEMONIC__));
          }
          break;
        case 'claim':
          this.claimAll();
          break;
        case 'signout':
          this.account?.signOut();
          this.account = null;
          this.player = null;
          this.accountName = null;
          this.si.walletChain = null;
          this.si.balance = null;
          this.tray.render([], null);
          this.notices.show('Signed out. The play key is forgotten in this browser.', 'info');
          break;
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
    } else {
      await this.refreshFacts();
    }
    this.updateChips();
  }
}
