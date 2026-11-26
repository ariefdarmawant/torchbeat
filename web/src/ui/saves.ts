// Decides what goes into the save queue for the signed-in account, with no
// DOM: one run after a clear, or every guest clear on "Claim". Nothing is
// planned until that account's PlayerData has loaded, so a record that
// arrives late can never cause a duplicate or a wasted save. Runs saved while
// it loads wait here and are planned once it arrives.

import type { PlayerInfo } from '../chain/hub';
import type { ItemState } from '../chain/queue';
import { EMPTY_RECORD, claimOrder, retryLater, type ChainRecord, type ClaimPlan, type GuestRun, type GuestStore, type SkipReason, type WorldRoom } from '../game/progress';

export interface SaveAccount {
  readonly master: string;
  add(c: { roomID: string; log: string; relic: number }): unknown;
  items(): { id: string; roomID: string; log: string; relic: number; state: ItemState; reason?: string; beats?: number; damage?: number }[];
}

export type SaveOutcome = { kind: 'queued' } | { kind: 'waiting' } | { kind: 'skipped'; reason: SkipReason } | { kind: 'error'; message: string };

const same = (a: { roomID: string; log: string; relic: number }, b: { roomID: string; log: string; relic: number }) =>
  a.roomID === b.roomID && a.log === b.log && a.relic === b.relic;

export class SaveDesk {
  private acct: SaveAccount | null = null;
  private rec: { owner: string; record: ChainRecord } | null = null;
  private waiting: GuestRun[] = [];

  constructor(
    private readonly guest: GuestStore,
    private readonly world: () => readonly WorldRoom[],
  ) {}

  /** A new (or no) account: its record must load before anything is planned. */
  setAccount(a: SaveAccount | null): void {
    if (a?.master !== this.acct?.master) {
      this.rec = null;
      this.waiting = [];
    }
    this.acct = a;
  }

  /** The account's PlayerData has loaded: plan what was waiting. Returns each waiting run's outcome. */
  setRecord(owner: string, info: PlayerInfo): { run: GuestRun; outcome: SaveOutcome }[] {
    if (!this.acct || owner !== this.acct.master) return [];
    this.rec = {
      owner,
      record: { rooms: new Map(info.rooms.map((r) => [r.id, { best: r.best, damage: r.damage, stars: r.stars }])), relics: info.relics },
    };
    const waiting = this.waiting;
    this.waiting = [];
    return waiting.map((run) => ({ run, outcome: this.queue(run) }));
  }

  get ready(): boolean {
    return !!this.acct && this.rec?.owner === this.acct.master;
  }

  /** The loaded chain record (empty until it loads): for stars, relics and the map. */
  chainRecord(): ChainRecord {
    return this.ready ? this.rec!.record : EMPTY_RECORD;
  }

  /** Saves one cleared run for the account, or holds it until the record loads. */
  save(run: GuestRun): SaveOutcome {
    if (!this.acct) return { kind: 'error', message: 'not signed in' };
    if (!this.ready) {
      if (!this.waiting.some((w) => same(w, run))) this.waiting.push(run);
      return { kind: 'waiting' };
    }
    return this.queue(run);
  }

  /** What "Claim your N clears" would queue now, or null while the record loads. */
  plan(): ClaimPlan | null {
    if (!this.ready) return null;
    const owner = this.acct!.master;
    const live = this.liveItems();
    const runs = this.guest.unclaimed(owner).filter((r) => !live.some((i) => same(i, r)));
    return claimOrder(runs, this.world(), this.withQueued());
  }

  /** Queues every claimable guest clear; returns how many, or null while the record loads. */
  claimAll(): number | null {
    const plan = this.plan();
    if (!plan) return null;
    const owner = this.acct!.master;
    for (const r of plan.order) {
      this.acct!.add({ roomID: r.roomID, log: r.log, relic: r.relic });
      this.guest.markClaimed(r.roomID, r.log, r.relic, owner);
    }
    for (const s of plan.skipped) if (s.reason === 'done') this.guest.markClaimed(s.run.roomID, s.run.log, s.run.relic, owner);
    return plan.order.length;
  }

  /**
   * The queue refused an item. A reason a later clear or chest can fix
   * (locked, relic) puts the run back on the claim list; any other reason is
   * kept on the run and shown under Skipped, never offered again.
   */
  onFailed(itemId: string): void {
    const a = this.acct;
    const item = a?.items().find((i) => i.id === itemId);
    if (!a || item?.state !== 'failed') return;
    const reason = item.reason ?? 'unknown';
    if (retryLater(reason)) this.guest.unmarkClaimed(item.roomID, item.log, item.relic, a.master);
    else this.guest.markRejected(item.roomID, item.log, item.relic, a.master, reason);
  }

  rejected(): { run: GuestRun; reason: string }[] {
    return this.acct ? this.guest.rejected(this.acct.master) : [];
  }

  // ----- internals -----

  private liveItems() {
    return (this.acct?.items() ?? []).filter((i) => i.state !== 'failed');
  }

  private queue(run: GuestRun): SaveOutcome {
    const a = this.acct!;
    if (this.liveItems().some((i) => same(i, run))) return { kind: 'queued' };
    const plan = claimOrder([run], this.world(), this.withQueued());
    if (plan.order.length === 0) {
      const reason = plan.skipped[0]!.reason;
      if (reason === 'done') this.guest.markClaimed(run.roomID, run.log, run.relic, a.master);
      return { kind: 'skipped', reason };
    }
    try {
      a.add({ roomID: run.roomID, log: run.log, relic: run.relic });
    } catch (e) {
      return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
    }
    this.guest.markClaimed(run.roomID, run.log, run.relic, a.master);
    return { kind: 'queued' };
  }

  /** The chain record plus this account's claimed runs and live queue items: the record once the queue drains. */
  private withQueued(): ChainRecord {
    const base = this.rec!.record;
    const rec: ChainRecord = { rooms: new Map(base.rooms), relics: base.relics };
    const owner = this.acct!.master;
    const merge = (id: string, best: number, damage: number, stars: number, gained: number) => {
      const cur = rec.rooms.get(id);
      const better = !cur || best < cur.best || (best === cur.best && damage < cur.damage);
      rec.rooms.set(id, { best: better ? best : cur.best, damage: better ? damage : cur.damage, stars: (cur?.stars ?? 0) | stars });
      if (gained) rec.relics |= 1 << gained;
    };
    for (const r of this.guest.runs()) if (r.claimed?.includes(owner)) merge(r.roomID, r.beats, r.damage, r.stars, r.gained);
    for (const i of this.liveItems()) merge(i.roomID, i.beats ?? i.log.length, i.damage ?? 0, 1, 0);
    return rec;
  }
}
