// One Daily Descent attempt as the shell plays it: which floor is live, the
// card between floors or at the end, and what a menu (the map, the Forge) does
// to it. Pure logic over the WASM sim, so the sequences are tested in Node; the
// shell only draws the cards and loads the rooms.
//
// Phases: 'floor' (a floor is live), 'card' (a floor was cleared, its card
// waits for Enter), 'over' (the attempt ended: fallen, out of time, forfeit,
// or a run the replay did not confirm). Only the live floor's room can clear
// or die, and only once: a floor replayed under a menu counts for nothing.

import { DescentRun, floorGhost, floorRoom, maxHp, type ChainFloorRun, type DescentRules, type DescentStore, type FloorGhost } from './descent';
import { RELICS } from './progress';
import type { Room } from './rooms';
import { descentFloor, replay, type DescentFloor, type SimApi } from './simbridge';

export type DescentPhase = 'floor' | 'card' | 'over';

/** A descent card: the stamp, its lines, the Enter action, and whether the run can be shared as a dare. */
export interface DescentCard {
  stamp: string;
  tone: '' | 'bad';
  lines: string[];
  next: string;
  dare: boolean;
}

/** The live floor: the room to load and the HP, relic and ghost it starts with. */
export interface FloorPlay {
  n: number;
  floor: DescentFloor;
  room: Room;
  hp: number;
  relic: number;
  ghost: FloorGhost | null;
}

/** A cleared floor as a dare: the day, floor, the relic and HP it started from, and its log. */
export interface FloorDare {
  day: number;
  floor: number;
  relic: number;
  hp: number;
  log: string;
}

const NEW_ATTEMPT = 'New attempt';

export class DescentSession {
  readonly run: DescentRun;
  phase: DescentPhase = 'floor';
  /** The card for the 'card' and 'over' phases. */
  card: DescentCard | null = null;
  /**
   * The last floor cleared, as a dare: the best known run of that floor (the
   * chain's best of the day, unless this browser's, this clear included, is
   * better), so a shared dare is always the run to beat.
   */
  lastDare: FloorDare | null = null;
  /** The floor of the live room (or of the one just played). */
  floor: DescentFloor;
  /** The live floor's room id. */
  roomId: string;

  /** Starts attempt N+1 of day (the store numbers it) on floor 1. */
  constructor(
    private readonly sim: SimApi,
    private readonly store: DescentStore,
    readonly rules: DescentRules,
    day: number,
    /** Draws a floor; the shell passes its per-page cache. */
    private readonly draw: (day: number, n: number) => DescentFloor = (d, n) => descentFloor(sim, d, n),
    /** The chain's best of a floor, as the shell last prefetched it (null: none known). */
    private readonly chainBest: (day: number, n: number) => ChainFloorRun | null = () => null,
  ) {
    this.run = new DescentRun(day, store.nextAttempt(day), rules);
    this.floor = draw(day, 1);
    this.roomId = this.room().id;
  }

  /** The live floor to load. Only in the 'floor' phase. */
  play(): FloorPlay {
    if (this.phase !== 'floor') throw new Error(`descent: no floor to play (${this.phase})`);
    const { run } = this;
    const ghost = floorGhost(this.store, run.day, run.floor, this.chainBest(run.day, run.floor));
    return { n: run.floor, floor: this.floor, room: this.room(), hp: run.hp, relic: run.relic, ghost };
  }

  /**
   * Enter on a card: 'next' after a floor card (the next floor goes live),
   * 'new' once the attempt is over (start a new one). null while a floor is
   * live: Enter in the short delay before a clear's card is not a card to
   * leave, and must never replay the floor just won.
   */
  advance(): 'next' | 'new' | null {
    if (this.phase === 'floor') return null;
    if (this.phase === 'over' || this.run.ended) return 'new';
    this.phase = 'floor';
    this.card = null;
    this.floor = this.draw(this.run.day, this.run.floor);
    this.roomId = this.room().id;
    return 'next';
  }

  /**
   * The live game cleared roomId with log. Replayed by the sim from the
   * attempt's HP and relic (the check the realm makes) and applied. Null when
   * roomId is not the live floor (a replay under a menu, another room).
   */
  cleared(roomId: string, log: string): DescentCard | null {
    if (!this.live(roomId)) return null;
    const { run } = this;
    const n = run.floor;
    const hpIn = run.hp;
    const relicIn = run.relic;
    const res = replay(this.sim, this.floor, relicIn, log, hpIn);
    if (!res.cleared) return this.unconfirmed(`the replay ended "${res.reason}"`);
    const outcome = run.next(log, res, this.floor);
    this.store.noteClear(run);
    const best = floorGhost(this.store, run.day, n, this.chainBest(run.day, n));
    this.lastDare = best ? { day: run.day, floor: n, relic: best.relic, hp: best.hp, log: best.log } : { day: run.day, floor: n, relic: relicIn, hp: hpIn, log };
    if (outcome === 'done') {
      const best = this.store.best(run.day);
      return this.show('over', {
        stamp: 'DESCENDED',
        tone: '',
        lines: [
          `All ${this.rules.floors} floors in ${run.beats} beats, ${run.damage} damage taken.`,
          !best || best.attempt === run.attempt ? 'Your best descent today.' : `Your best today: ${best.beats} beats, ${best.damage} damage.`,
        ],
        next: NEW_ATTEMPT,
        dare: true,
      });
    }
    const gained = run.relic !== relicIn ? ` You took ${RELICS[run.relic]!.name}.` : '';
    // HP after the floor and any chest, before the arrival heal.
    const left = run.relic !== relicIn ? Math.min(hpIn - res.damage, maxHp(run.relic)) : hpIn - res.damage;
    const healed = run.hp > left ? ' (+1 on arrival)' : '';
    return this.show('card', {
      stamp: `FLOOR ${n}`,
      tone: '',
      lines: [`${res.beats} beats, ${res.damage} damage.${gained}`, `Floor ${run.floor} next with ${hearts(run.hp)}${healed}. ${run.beats} beats so far.`],
      next: `Floor ${run.floor}`,
      dare: true,
    });
  }

  /** The live game died (or ran out of time) on roomId with log. Null when roomId is not the live floor. */
  died(roomId: string, log: string): DescentCard | null {
    if (!this.live(roomId)) return null;
    const { run } = this;
    const n = run.floor;
    const res = replay(this.sim, this.floor, run.relic, log, run.hp);
    if (res.cleared) return this.unconfirmed('the replay cleared it');
    try {
      run.next(log, res, this.floor);
    } catch (e) {
      return this.unconfirmed((e as Error).message);
    }
    this.store.noteEnd(run);
    const time = run.reason === 'time';
    return this.show('over', {
      stamp: time ? 'OUT OF TIME' : 'FALLEN',
      tone: 'bad',
      lines: [time ? `Floor ${n} took all ${this.rules.maxBeats} beats.` : `Fell on floor ${n}.`, this.tally()],
      next: NEW_ATTEMPT,
      dare: false,
    });
  }

  /**
   * A menu is opening over roomId. A live floor with a beat in (started; a
   * dying hero has one) is forfeit: the attempt ends as a death does. Before
   * the first beat, and at a card, nothing changes.
   */
  leave(roomId: string, started: boolean): void {
    if (!this.live(roomId) || !started) return;
    const n = this.run.floor;
    this.run.forfeit();
    this.store.noteEnd(this.run);
    this.show('over', {
      stamp: 'FORFEIT',
      tone: 'bad',
      lines: [`You left floor ${n} mid-run, so the attempt ends.`, this.tally()],
      next: NEW_ATTEMPT,
      dare: false,
    });
  }

  /** What to show when a menu closes: the waiting card, or null to go back to the live floor as it was. */
  back(): DescentCard | null {
    return this.phase === 'floor' ? null : this.card;
  }

  private room(): Room {
    return floorRoom(this.run.day, this.run.floor, this.floor, this.rules, this.run.relic);
  }

  /** roomId is the live floor: the 'floor' phase, the attempt's current floor, and the room loaded for it. */
  private live(roomId: string): boolean {
    return this.phase === 'floor' && !this.run.ended && roomId === this.roomId && roomId === this.room().id;
  }

  /** The live game and the replay disagree: the floor is never counted and the attempt ends. */
  private unconfirmed(why: string): DescentCard {
    console.error(`torchbeat: descent floor ${this.run.floor} not counted: ${why}`);
    if (!this.run.ended) this.run.unconfirmed();
    this.lastDare = null; // nothing was cleared here to dare
    this.store.noteEnd(this.run); // the attempt is over: its floors so far are final
    return this.show('over', {
      stamp: 'NOT COUNTED',
      tone: 'bad',
      lines: [`Floor ${this.run.floor} did not replay as it was played, so the attempt ends here.`, this.tally()],
      next: NEW_ATTEMPT,
      dare: false,
    });
  }

  private tally(): string {
    const c = this.run.cleared;
    return c ? `${c} ${c === 1 ? 'floor' : 'floors'} cleared in ${this.run.beats} beats.` : 'No floors cleared this time.';
  }

  private show(phase: 'card' | 'over', card: DescentCard): DescentCard {
    this.phase = phase;
    this.card = card;
    return card;
  }
}

function hearts(h: number): string {
  return `${h} ${h === 1 ? 'heart' : 'hearts'}`;
}
