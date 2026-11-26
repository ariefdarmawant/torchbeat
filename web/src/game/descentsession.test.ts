import { describe, expect, it } from 'vitest';
import { DescentStore, descentRules } from './descent';
import { DescentSession } from './descentsession';
import { descentFloor } from './simbridge';
import { loadNodeSim } from '../test/nodesim';

// The descent realm's vectors for 2026-11-26 (descent_test.gno).
const dayD = 20783;
const wD1 = '344841144444333344';
const d1D1 = '0' + wD1; // 19 beats, 1 damage
const dead1 = '48';
const wD2 = '222322222221222211612';

function memStore(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

async function session(store = new DescentStore(memStore(), () => dayD * 86_400_000)) {
  const sim = await loadNodeSim();
  return { sim, store, s: new DescentSession(sim, store, descentRules(sim), dayD) };
}

describe('DescentSession: one attempt as the shell plays it', () => {
  it('plays floor 1 from 3 HP, no relic, and gives floor 2 after a clear', async () => {
    const { s } = await session();
    const p = s.play();
    expect([p.n, p.hp, p.relic, p.room.id, p.room.name, p.ghost]).toEqual([1, 3, 0, `descent:${dayD}:1`, 'Descent floor 1/10', null]);
    const card = s.cleared(p.room.id, d1D1)!;
    expect(card).toEqual({
      stamp: 'FLOOR 1',
      tone: '',
      lines: ['19 beats, 1 damage.', 'Floor 2 next with 2 hearts. 19 beats so far.'],
      next: 'Floor 2',
      dare: true,
    });
    expect(s.phase).toBe('card');
    expect(s.lastDare).toEqual({ day: dayD, floor: 1, relic: 0, hp: 3, log: d1D1 });
    expect(s.advance()).toBe('next');
    const p2 = s.play();
    expect([p2.n, p2.hp, p2.room.id]).toEqual([2, 2, `descent:${dayD}:2`]);
    expect(s.phase).toBe('floor');
  });

  it("races the chain's best of the live floor when the shell has prefetched it", async () => {
    const sim = await loadNodeSim();
    const owner = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    const asked: string[] = [];
    const chain = (day: number, n: number) => {
      asked.push(`${day}:${n}`);
      return n === 2 ? { owner, beats: 21, damage: 0, log: wD2, relic: 0, hp: 2 } : null;
    };
    const s = new DescentSession(sim, new DescentStore(memStore(), () => dayD * 86_400_000), descentRules(sim), dayD, undefined, chain);
    expect(s.play().ghost).toBeNull();
    s.cleared(s.play().room.id, d1D1);
    s.advance();
    expect(s.play().ghost).toEqual({ log: wD2, relic: 0, hp: 2, beats: 21, source: 'chain', owner });
    expect(new Set(asked)).toEqual(new Set([`${dayD}:1`, `${dayD}:2`])); // asked for the live floor only
  });

  it("the card's dare is the best known run of the floor: the chain's best when it beats this browser's", async () => {
    const sim = await loadNodeSim();
    const owner = 'g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq';
    let chainBest: { owner: string; beats: number; damage: number; log: string; relic: number; hp: number } | null = null;
    const store = new DescentStore(memStore(), () => dayD * 86_400_000);
    const play = () => {
      const s = new DescentSession(sim, store, descentRules(sim), dayD, undefined, (_d, n) => (n === 1 ? chainBest : null));
      s.cleared(s.play().room.id, d1D1); // 19 beats, 1 damage
      return s;
    };
    // No chain best: this run.
    expect(play().lastDare).toEqual({ day: dayD, floor: 1, relic: 0, hp: 3, log: d1D1 });
    // A faster chain best of floor 1: the dare is that run, in the same shape.
    chainBest = { owner, beats: wD1.length, damage: 0, log: wD1, relic: 0, hp: 3 };
    expect(play().lastDare).toEqual({ day: dayD, floor: 1, relic: 0, hp: 3, log: wD1 });
    // This browser's best (an earlier attempt) beats a slower chain best: this browser's.
    chainBest = { owner, beats: 30, damage: 0, log: '0'.repeat(12) + wD1, relic: 0, hp: 3 };
    const s = new DescentSession(sim, store, descentRules(sim), dayD, undefined, (_d, n) => (n === 1 ? chainBest : null));
    s.cleared(s.play().room.id, wD1);
    s.advance();
    const again = play(); // a slower clear now: the best known is the earlier wD1
    expect(again.lastDare).toEqual({ day: dayD, floor: 1, relic: 0, hp: 3, log: wD1 });
  });

  it('records the end of the run (a death, a forfeit) in the store, so another tab knows it is final', async () => {
    const died = await session();
    died.s.cleared(died.s.play().room.id, wD1);
    died.s.advance();
    expect(died.store.bestRun(dayD)?.ended).toBe(false);
    // 160 waits on floor 2: out of time, or dead, or not confirmed; either way the attempt is over.
    expect(died.s.died(died.s.play().room.id, '0'.repeat(160))).not.toBeNull();
    expect(died.store.bestRun(dayD)?.ended).toBe(true);
    const left = await session();
    left.s.cleared(left.s.play().room.id, wD1);
    left.s.advance();
    left.s.leave(left.s.play().room.id, true);
    expect(left.store.bestRun(dayD)?.ended).toBe(true);
  });

  it('Enter before the clear lands (the card delay) does nothing: the clear still counts and its card shows', async () => {
    const { s } = await session();
    const room1 = s.play().room.id;
    // Enter while the floor is still live: not a card to leave, so nothing moves.
    expect(s.advance()).toBeNull();
    expect([s.phase, s.run.floor, s.roomId]).toEqual(['floor', 1, room1]);
    // The clear then lands on the same floor and shows its card.
    expect(s.cleared(room1, wD1)).toMatchObject({ stamp: 'FLOOR 1', next: 'Floor 2' });
    expect(s.run.cleared).toBe(1);
    expect(s.advance()).toBe('next');
    expect(s.play().n).toBe(2);
  });

  it('map at the clear card: the card comes back and floor n never counts as floor n + 1', async () => {
    const { s, store } = await session();
    const room1 = s.play().room.id;
    s.cleared(room1, wD1);
    // M at the card, then the map closes.
    s.leave(room1, true);
    expect(s.phase).toBe('card');
    expect(s.back()).toMatchObject({ stamp: 'FLOOR 1', next: 'Floor 2' });
    // The app restarted floor 1's room under the map: clearing it again counts for nothing, ten times over.
    for (let i = 0; i < 10; i++) expect(s.cleared(room1, wD1)).toBeNull();
    expect(s.died(room1, dead1)).toBeNull();
    expect([s.run.floor, s.run.cleared, s.run.beats, s.run.ended]).toEqual([2, 1, wD1.length, '']);
    expect(store.floorBest(dayD, 2)).toBeNull();
    expect(s.lastDare).toMatchObject({ floor: 1, log: wD1 });
    // Enter from the returned card goes on to floor 2 as before.
    expect(s.advance()).toBe('next');
    expect(s.cleared(`descent:${dayD}:2`, wD2)).toMatchObject({ stamp: 'FLOOR 2' });
  });

  it('map during play: a floor with a beat in is forfeit, and nothing played after counts', async () => {
    const { s } = await session();
    const room1 = s.play().room.id;
    s.cleared(room1, wD1);
    s.advance();
    const room2 = s.play().room.id;
    s.leave(room2, true);
    expect(s.phase).toBe('over');
    expect([s.run.ended, s.run.reason, s.run.cleared]).toEqual(['dead', 'forfeit', 1]);
    const card = s.back()!;
    expect(card).toEqual({
      stamp: 'FORFEIT',
      tone: 'bad',
      lines: ['You left floor 2 mid-run, so the attempt ends.', `1 floor cleared in ${wD1.length} beats.`],
      next: 'New attempt',
      dare: false,
    });
    expect(s.cleared(room2, wD2)).toBeNull();
    expect(s.advance()).toBe('new');
  });

  it('map during the dying hold forfeits too (the hero is dying: the run has beats in)', async () => {
    const { s } = await session();
    const room1 = s.play().room.id;
    // The app reports a started run while dying; the death card never came.
    s.leave(room1, true);
    expect(s.back()).toMatchObject({ stamp: 'FORFEIT' });
    // The death hook firing late (it cannot once the menu is up, but if it did) changes nothing.
    expect(s.died(room1, dead1)).toBeNull();
    expect(s.run.reason).toBe('forfeit');
  });

  it('map before the first beat is harmless: the same floor at the same state', async () => {
    const { s } = await session();
    const room1 = s.play().room.id;
    s.cleared(room1, d1D1);
    s.advance();
    const p = s.play();
    s.leave(p.room.id, false);
    expect(s.phase).toBe('floor');
    expect(s.back()).toBeNull();
    const again = s.play();
    expect([again.n, again.hp, again.relic, again.room.id]).toEqual([2, 2, 0, p.room.id]);
    expect(s.cleared(again.room.id, wD2)).toMatchObject({ stamp: 'FLOOR 2' });
  });

  it('a menu over some other room leaves the attempt alone', async () => {
    const { s } = await session();
    s.play();
    s.leave('gno.land/r/tbdev/torchbeat/rooms/cellar', true);
    expect(s.phase).toBe('floor');
    expect(s.run.ended).toBe('');
  });

  it('a death ends the attempt on the fallen card; out of time on its own card', async () => {
    const { s } = await session();
    const room1 = s.play().room.id;
    expect(s.died(room1, dead1)).toEqual({
      stamp: 'FALLEN',
      tone: 'bad',
      lines: ['Fell on floor 1.', 'No floors cleared this time.'],
      next: 'New attempt',
      dare: false,
    });
    expect(s.phase).toBe('over');
    expect(s.advance()).toBe('new');

    const t = (await session()).s;
    const r = t.play().room.id;
    expect(t.died(r, '0'.repeat(t.rules.maxBeats))).toMatchObject({ stamp: 'OUT OF TIME', lines: [`Floor 1 took all ${t.rules.maxBeats} beats.`, 'No floors cleared this time.'] });
    expect(t.run.reason).toBe('time');
  });

  it('a run the replay does not confirm ends the attempt on an error card, never a floor card', async () => {
    const { s, store } = await session();
    const room1 = s.play().room.id;
    // The game said clear, the replay dies (from 3 HP, dead1 dies): not counted.
    const bad = s.cleared(room1, dead1)!;
    expect(bad).toMatchObject({ stamp: 'NOT COUNTED', tone: 'bad', next: 'New attempt', dare: false });
    expect(s.phase).toBe('over');
    expect(s.run.cleared).toBe(0);
    expect(store.floorBest(dayD, 1)).toBeNull();
    expect(s.advance()).toBe('new');

    // The game said dead, the replay clears: not counted either.
    const t = (await session()).s;
    const r = t.play().room.id;
    expect(t.died(r, wD1)).toMatchObject({ stamp: 'NOT COUNTED' });
    expect(t.run.cleared).toBe(0);
  });

  it('a run the replay does not confirm is ended on the run itself, and leaves no dare of an earlier floor (M6)', async () => {
    const { s } = await session();
    s.cleared(s.play().room.id, wD1);
    expect(s.lastDare).toMatchObject({ floor: 1 });
    expect(s.advance()).toBe('next');
    // Floor 2: the game said clear, the replay does not.
    expect(s.cleared(s.play().room.id, '0')).toMatchObject({ stamp: 'NOT COUNTED' });
    expect(s.run.ended).toBe('dead');
    expect(s.run.reason).toBe('unconfirmed');
    expect(s.run.cleared).toBe(1);
    expect(s.lastDare).toBeNull();
  });

  it('records each clear locally and races it as the floor ghost next attempt', async () => {
    const { sim, store, s } = await session();
    s.cleared(s.play().room.id, wD1);
    expect(store.floorBest(dayD, 1)).toMatchObject({ beats: wD1.length, hp: 3, relic: 0 });
    const next = new DescentSession(sim, store, descentRules(sim), dayD);
    expect(next.run.attempt).toBe(2);
    expect(next.play().ghost).toEqual({ log: wD1, relic: 0, hp: 3, beats: wD1.length, source: 'local' });
    expect(next.play().floor).toEqual(descentFloor(sim, dayD, 1));
  });
});
