import { describe, expect, it } from 'vitest';
import { SaveDesk, type SaveAccount } from './saves';
import { GuestStore, type GuestRun, type WorldRoom } from '../game/progress';
import type { PlayerInfo } from '../chain/hub';

const OWNER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const id = (s: string) => `gno.land/r/t/rooms/${s}`;
const WORLD: WorldRoom[] = [
  { id: id('cellar'), name: 'Cellar', x: 1, y: 0, clears: 0, hidden: false },
  { id: id('leap'), name: 'Leap', x: 1, y: 1, clears: 0, hidden: false },
];

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

type Item = ReturnType<SaveAccount['items']>[number];

function fakeAccount(): SaveAccount & { added: { roomID: string; log: string; relic: number }[]; list: Item[] } {
  const added: { roomID: string; log: string; relic: number }[] = [];
  const list: Item[] = [];
  return {
    master: OWNER,
    added,
    list,
    add(c) {
      added.push(c);
      list.push({ id: `i${list.length}`, ...c, state: 'queued' });
    },
    items: () => list,
  };
}

const run = (o: Partial<GuestRun> = {}): GuestRun => ({ roomID: id('cellar'), log: '22', relic: 0, beats: 22, damage: 0, stars: 7, gained: 0, at: 1, ...o });
const player = (rooms: PlayerInfo['rooms'] = [], relics = 0): PlayerInfo => ({ renown: 0, relics, stars: 0, cleared: rooms.length, rooms });

function desk() {
  const guest = new GuestStore(memStorage());
  const d = new SaveDesk(guest, () => WORLD);
  const acct = fakeAccount();
  d.setAccount(acct);
  return { guest, d, acct };
}

describe('SaveDesk: saves wait for the account record', () => {
  it('does not plan a save or a claim before PlayerData has loaded', () => {
    const { guest, d, acct } = desk();
    const r = run();
    guest.record(r);
    expect(d.ready).toBe(false);
    expect(d.save(r)).toEqual({ kind: 'waiting' });
    expect(d.plan()).toBeNull();
    expect(d.claimAll()).toBeNull();
    expect(acct.added).toEqual([]);
  });

  it('a record that arrives late and already holds the run queues nothing', () => {
    const { guest, d, acct } = desk();
    const r = run();
    guest.record(r);
    d.save(r);
    const out = d.setRecord(OWNER, player([{ id: id('cellar'), best: 22, damage: 0, stars: 7 }]));
    expect(out).toEqual([{ run: r, outcome: { kind: 'skipped', reason: 'done' } }]);
    expect(acct.added).toEqual([]);
    expect(d.plan()!.order).toEqual([]);
  });

  it('a late empty record queues the waiting run exactly once, however often it refreshes', () => {
    const { guest, d, acct } = desk();
    const r = run();
    guest.record(r);
    d.save(r);
    d.save(r); // the same run saved twice while waiting
    d.setRecord(OWNER, player());
    d.setRecord(OWNER, player()); // a refresh before the reveal lands
    expect(acct.added).toEqual([{ roomID: id('cellar'), log: '22', relic: 0 }]);
    expect(d.claimAll()).toBe(0);
    expect(acct.added).toHaveLength(1);
  });

  it('ignores a record for another account and forgets the record on account change', () => {
    const { d } = desk();
    d.setRecord('g1someoneelse', player());
    expect(d.ready).toBe(false);
    d.setRecord(OWNER, player());
    expect(d.ready).toBe(true);
    d.setAccount(null);
    expect(d.ready).toBe(false);
  });

  it('plans against the record plus what is already queued', () => {
    const { guest, d, acct } = desk();
    d.setRecord(OWNER, player());
    const cellar = run();
    guest.record(cellar);
    expect(d.save(cellar)).toEqual({ kind: 'queued' });
    // Leap is next to cellar, which is only queued so far: it can follow it in the queue.
    const leap = run({ roomID: id('leap'), log: '33' });
    guest.record(leap);
    expect(d.save(leap)).toEqual({ kind: 'queued' });
    expect(acct.added.map((a) => a.log)).toEqual(['22', '33']);
  });
});

describe('SaveDesk: Verify rejections', () => {
  it('a permanent rejection stays off the claim list and is listed as skipped with its reason', () => {
    const { guest, d, acct } = desk();
    d.setRecord(OWNER, player());
    const r = run();
    guest.record(r);
    d.claimAll();
    acct.list[0]!.state = 'failed';
    acct.list[0]!.reason = 'run:dead';
    d.onFailed('i0');
    expect(d.plan()!.order).toEqual([]);
    expect(d.claimAll()).toBe(0);
    expect(d.rejected()).toEqual([{ run: expect.objectContaining({ log: '22' }), reason: 'run:dead' }]);
  });

  it('a rejection that can pass later (locked) goes back on the claim list', () => {
    const { guest, d, acct } = desk();
    d.setRecord(OWNER, player());
    guest.record(run());
    d.claimAll();
    acct.list[0]!.state = 'failed';
    acct.list[0]!.reason = 'locked';
    d.onFailed('i0');
    expect(d.rejected()).toEqual([]);
    expect(d.plan()!.order.map((r) => r.log)).toEqual(['22']);
  });
});
