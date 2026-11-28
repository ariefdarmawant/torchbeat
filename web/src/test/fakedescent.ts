// Test-only: the descent realm's Start, Commit, Reveal and Cancel for one
// player, as a DescentChain plus a signer, for the submitter and Account tests.
import { expect } from 'vitest';
import { commitHash } from '../chain/commit';
import type { ChainAttempt, ChainDayBest } from '../chain/descent';
import type { DescentChain, LocalAttempt } from '../chain/descentq';
import type { HubCall, HubSigner, Signed } from '../chain/queue';
import { NetError, TxError, type TxOutcome } from '../chain/rpc';
import type { FloorClear } from '../game/descent';

export const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
export const DESCENT = 'gno.land/r/tbdev/torchbeat/descent';
export const DAY = 20784;
export const WINDOW = 600;
/** The allowed paths a play key needs on the local preset. */
export const ALL_PATHS = ['vm/exec:gno.land/r/tbdev/torchbeat/v1', `vm/exec:${DESCENT}`, 'vm/exec:gno.land/r/tbother/tavern/v2'];

export function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

interface Rec {
  day: number;
  n: number;
  floor: number;
  hp: number;
  relic: number;
  beats: number;
  damage: number;
  ended: '' | 'dead' | 'cleared';
  pending: { hash: string; height: number } | null;
}

/**
 * The descent realm's Start, Commit, Reveal and Cancel for one player, after
 * descent.gno (a clear here takes log.length beats and no damage). Every tx
 * lands in its own block when waited for; each height() read is a new block.
 */
export class FakeDescent implements DescentChain {
  h = 100;
  day = DAY;
  rec: Rec | null = null;
  best: ChainDayBest | null = null;
  /** Every call the signer was asked to make, refused or not. */
  calls: HubCall[] = [];
  /** Calls that reached a block, with their outcome. */
  landed: { call: HubCall; error?: string }[] = [];
  private pending = new Map<string, HubCall>();
  private seq = 0;
  /** Throws instead of signing the i-th call (1-based) when it returns an error. */
  failSend: (call: HubCall, i: number) => Error | null = () => null;
  failWait: (call: HubCall) => Error | null = () => null;
  /** Called before each new block. */
  onBlock: (h: number) => void = () => undefined;
  /** Logs the chain's replay kills the hero on (a floor that cleared locally but not on chain). */
  deadLogs = new Set<string>();

  async today() {
    return this.day;
  }
  async attempt(owner: string): Promise<ChainAttempt | null> {
    expect(owner).toBe(ME);
    const r = this.rec;
    if (!r) return null;
    const floors = r.ended === 'cleared' ? 10 : r.floor - 1;
    return { day: r.day, attempt: r.n, floor: r.floor, floors, hp: r.hp, relic: r.relic, beats: r.beats, damage: r.damage, ended: r.ended, pending: r.pending };
  }
  async dayBest(owner: string, day: number) {
    expect(owner).toBe(ME);
    return this.best && this.best.day === day ? this.best : null;
  }
  async height() {
    this.block();
    return this.h;
  }
  private block() {
    this.h++;
    this.onBlock(this.h);
  }

  /** The realm's panic for a call at height h, or '' (descent.gno). */
  async check(call: HubCall, h: number): Promise<string> {
    const r = this.rec;
    switch (call.func) {
      case 'Start':
      case 'Cancel':
        return '';
      case 'Commit':
        if (!r) return 'no attempt';
        if (r.ended) return 'done';
        if (r.day !== this.day) return 'old day';
        if (r.pending && h <= r.pending.height + WINDOW) return 'pending';
        return '';
      case 'Reveal': {
        if (!r) return 'no attempt';
        if (r.ended) return 'done';
        const [log, salt] = call.args as [string, string];
        if (!r.pending) return 'none';
        if (h <= r.pending.height) return 'early';
        if (h > r.pending.height + WINDOW) return 'expired';
        const got = await commitHash(ME, `descent:${r.day}:${r.floor}:${r.n}`, r.relic, log, salt);
        return got === r.pending.hash ? '' : 'mismatch';
      }
      default:
        return `unknown ${call.func}`;
    }
  }

  apply(call: HubCall, h: number) {
    const r = this.rec;
    if (call.func === 'Start') {
      const n = r && r.day === this.day && r.n > 0 ? r.n + 1 : 1;
      this.rec = { day: this.day, n, floor: 1, hp: 3, relic: 0, beats: 0, damage: 0, ended: '', pending: null };
    } else if (call.func === 'Cancel') {
      if (r) r.pending = null;
    } else if (call.func === 'Commit') {
      r!.pending = { hash: call.args[0]!, height: h };
    } else if (call.func === 'Reveal') {
      r!.pending = null;
      if (this.deadLogs.has(call.args[0]!)) {
        r!.ended = 'dead';
        r!.hp = 0;
        return;
      }
      r!.beats += call.args[0]!.length;
      if (r!.floor === 10) r!.ended = 'cleared';
      else r!.floor++;
      const floors = r!.ended === 'cleared' ? 10 : r!.floor - 1;
      const b = this.best;
      if (!b || b.day !== r!.day || floors > b.floors || (floors === b.floors && r!.beats < b.beats)) {
        this.best = { day: r!.day, floors, beats: r!.beats, damage: r!.damage, height: h };
      }
    }
  }

  /** A play key covering `allowPaths` (all three realms when not given). */
  signer(allowPaths: readonly string[] = ALL_PATHS): HubSigner {
    return {
      mode: 'session',
      master: ME,
      allowPaths,
      send: async (call: HubCall, onSigned?: (s: Signed) => void) => {
        this.calls.push(call);
        expect(call.pkg).toBe(DESCENT);
        const err = this.failSend(call, this.calls.length);
        if (err) throw err;
        const code = await this.check(call, this.h + 1); // simulation: a panic costs nothing
        if (code) throw new TxError(code, true);
        const hash = `tx${++this.seq}`;
        onSigned?.({ hash, raw: 'raw' });
        this.pending.set(hash, call);
        return { hash };
      },
    };
  }

  async waitTx(hash: string): Promise<TxOutcome> {
    const call = this.pending.get(hash);
    if (!call) throw new NetError(`tx ${hash} not included in time`);
    const err = this.failWait(call);
    if (err) throw err;
    this.pending.delete(hash);
    this.block();
    const code = await this.check(call, this.h);
    this.landed.push({ call, ...(code ? { error: code } : {}) });
    if (code) return { height: this.h, error: new TxError(code, true) };
    this.apply(call, this.h);
    return { height: this.h };
  }

  /** What landed, as "Start", "Commit", "Reveal:<floor>"... (floors told apart by log length). */
  story(): string[] {
    return this.landed.filter((l) => !l.error).map((l) => (l.call.func === 'Reveal' ? `Reveal:${l.call.args[0]!.length - 10}` : l.call.func));
  }
}

/** Floor f's clear: 10 + f beats, no damage, from 3 HP and no relic. */
export const clear = (f: number): FloorClear => ({ floor: f, relic: 0, hp: 3, beats: 10 + f, damage: 0, log: '2'.repeat(10 + f) });
/** A local attempt: `floors` clears of `clear`, with an id per attempt number unless given; ended once all ten are cleared. */
export const run = (
  floors: number,
  attempt = 1,
  day = DAY,
  id = `run-${day}-${attempt}`,
  of: (f: number) => FloorClear = clear,
  ended = floors >= 10,
): LocalAttempt => ({
  day,
  attempt,
  id,
  ended,
  clears: Array.from({ length: floors }, (_, i) => of(i + 1)),
});
export const floorsRevealed = (story: string[]) => story.filter((s) => s.startsWith('Reveal'));
