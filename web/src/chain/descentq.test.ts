import { describe, expect, it } from 'vitest';
import { commitHash } from './commit';
import type { ChainAttempt, ChainDayBest } from './descent';
import { BUSY, DESCENT_EVENT, DescentSubmitter, exclusive, type DescentChain, type LocalAttempt, type SubmitState } from './descentq';
import type { HubCall, HubSigner, Signed } from './queue';
import { NetError, SessionError, TxError, type TxOutcome } from './rpc';
import type { FloorClear } from '../game/descent';

const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const DESCENT = 'gno.land/r/tbdev/torchbeat/descent';
const DAY = 20784;
const WINDOW = 600;

function memStorage() {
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
class FakeDescent implements DescentChain {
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

  signer(): HubSigner {
    return {
      mode: 'session',
      master: ME,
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
const clear = (f: number): FloorClear => ({ floor: f, relic: 0, hp: 3, beats: 10 + f, damage: 0, log: '2'.repeat(10 + f) });
const run = (floors: number, attempt = 1, day = DAY): LocalAttempt => ({ day, attempt, clears: Array.from({ length: floors }, (_, i) => clear(i + 1)) });
const floorsRevealed = (story: string[]) => story.filter((s) => s.startsWith('Reveal'));

function submitter(fake: FakeDescent, o: { storage?: ReturnType<typeof memStorage>; signer?: HubSigner | null; lock?: ReturnType<typeof exclusive>; events?: EventTarget } = {}) {
  const storage = o.storage ?? memStorage();
  let salt = 0;
  const s = new DescentSubmitter({
    owner: ME,
    pkg: DESCENT,
    chain: fake,
    signer: o.signer === undefined ? fake.signer() : o.signer,
    storage,
    storageKey: `torchbeat/descentq/v1/dev/${ME}`,
    events: o.events,
    sleep: async () => undefined,
    newSalt: () => (++salt).toString(16).padStart(32, '0'),
    lock: o.lock ?? ((fn) => fn()),
  });
  return { s, storage };
}

describe('DescentSubmitter', () => {
  it('sends an attempt better than the chain best: Start, then Commit and Reveal per floor', async () => {
    const fake = new FakeDescent();
    const events = new EventTarget();
    const seen: SubmitState[] = [];
    events.addEventListener(DESCENT_EVENT, (e) => seen.push((e as CustomEvent<SubmitState>).detail));
    const { s } = submitter(fake, { events });
    const out = await s.submitAttempt(run(3));
    expect(out).toMatchObject({ status: 'caught-up', onChain: 3, floors: 3 });
    expect(fake.story()).toEqual(['Start', 'Commit', 'Reveal:1', 'Commit', 'Reveal:2', 'Commit', 'Reveal:3']);
    expect(fake.rec).toMatchObject({ floor: 4, beats: 11 + 12 + 13, pending: null });
    expect(seen.at(-1)).toMatchObject({ status: 'caught-up', onChain: 3 });
  });

  it('sends all ten floors of an attempt played before signing in, in one run', async () => {
    const fake = new FakeDescent();
    const { s } = submitter(fake);
    expect(await s.submitAttempt(run(10))).toMatchObject({ status: 'done', onChain: 10 });
    expect(floorsRevealed(fake.story())).toHaveLength(10);
  });

  it('sends nothing for an attempt that does not beat the chain best (a tie does not)', async () => {
    const fake = new FakeDescent();
    fake.best = { day: DAY, floors: 3, beats: 36, damage: 0, height: 5 };
    const { s } = submitter(fake);
    expect(await s.submitAttempt(run(3))).toMatchObject({ status: 'not-better' });
    expect(await s.submitAttempt(run(2, 2))).toMatchObject({ status: 'not-better' });
    expect(fake.calls).toEqual([]);
    // One beat faster is better.
    const faster = { ...run(3, 3), clears: [clear(1), clear(2), { ...clear(3), beats: 12, log: '2'.repeat(12) }] };
    expect(await s.submitAttempt(faster)).toMatchObject({ status: 'caught-up', onChain: 3 });
  });

  it('carries on the same chain attempt as the local attempt clears more floors', async () => {
    const fake = new FakeDescent();
    const { s } = submitter(fake);
    await s.submitAttempt(run(2));
    expect(await s.submitAttempt(run(4))).toMatchObject({ status: 'caught-up', onChain: 4 });
    expect(fake.story().filter((x) => x === 'Start')).toHaveLength(1);
    expect(floorsRevealed(fake.story())).toEqual(['Reveal:1', 'Reveal:2', 'Reveal:3', 'Reveal:4']);
    // All ten floors: done.
    expect(await s.submitAttempt(run(10))).toMatchObject({ status: 'done', onChain: 10 });
    expect(fake.rec?.ended).toBe('cleared');
  });

  it('sends a floor handed over while the run is finishing, instead of dropping it', async () => {
    const fake = new FakeDescent();
    const { s } = submitter(fake);
    let later: Promise<SubmitState> | null = null;
    // Floor 2 clears locally while the run reads the chain after floor 1's Reveal: it is about to report caught-up.
    const read = fake.attempt.bind(fake);
    fake.attempt = async (owner) => {
      const a = await read(owner);
      if (!later && a?.floors === 1) later = s.submitAttempt(run(2));
      return a;
    };
    const first = await s.submitAttempt(run(1));
    expect(first).toMatchObject({ onChain: 2 });
    expect(await later!).toMatchObject({ status: 'caught-up', onChain: 2 });
    expect(floorsRevealed(fake.story())).toEqual(['Reveal:1', 'Reveal:2']);
    // The same at a run that starts already caught up (nothing new to read back from the chain).
    let third: Promise<SubmitState> | null = null;
    fake.attempt = async (owner) => {
      const a = await read(owner);
      if (!third && a?.floors === 2) third = s.submitAttempt(run(3));
      return a;
    };
    await s.resume();
    expect(await third!).toMatchObject({ status: 'caught-up', onChain: 3 });
  });

  describe('session expiry mid-submission (review focus 2)', () => {
    it('pauses at floor 4 and, after renewal, sends floors 4 and 5 without repeating 1-3 or starting over', async () => {
      const fake = new FakeDescent();
      // Start + 3 floors = 7 calls; the 8th (floor 4's Commit) finds the play key expired.
      fake.failSend = (_c, i) => (i === 8 ? new SessionError('session expired at 123') : null);
      const storage = memStorage();
      const first = submitter(fake, { storage });
      expect(await first.s.submitAttempt(run(5))).toMatchObject({ status: 'needs-session', onChain: 3 });
      expect(floorsRevealed(fake.story())).toEqual(['Reveal:1', 'Reveal:2', 'Reveal:3']);

      // The player signs once more (a reload, even): a new submitter over the same storage.
      fake.failSend = () => null;
      const after = submitter(fake, { storage });
      expect(await after.s.resume()).toMatchObject({ status: 'caught-up', onChain: 5 });
      expect(fake.story()).toEqual(['Start', 'Commit', 'Reveal:1', 'Commit', 'Reveal:2', 'Commit', 'Reveal:3', 'Commit', 'Reveal:4', 'Commit', 'Reveal:5']);
    });

    it('reveals a commit that landed before the key expired with its saved salt, never committing it again', async () => {
      const fake = new FakeDescent();
      // Floor 4's Commit lands (call 8); its Reveal (call 9) finds the key expired.
      fake.failSend = (_c, i) => (i === 9 ? new SessionError('session expired') : null);
      const storage = memStorage();
      expect(await submitter(fake, { storage }).s.submitAttempt(run(4))).toMatchObject({ status: 'needs-session', onChain: 3 });
      expect(fake.rec?.pending).not.toBeNull();
      fake.failSend = () => null;
      const commitsBefore = fake.story().filter((x) => x === 'Commit').length;
      expect(await submitter(fake, { storage }).s.resume()).toMatchObject({ status: 'caught-up', onChain: 4 });
      expect(fake.story().filter((x) => x === 'Commit').length).toBe(commitsBefore);
      expect(fake.story().at(-1)).toBe('Reveal:4');
    });

    it('resumes after network failures at floor 4 without repeating floors 1-3', async () => {
      const fake = new FakeDescent();
      let down = false;
      fake.failSend = (c) => (down && c.func === 'Commit' ? new NetError('fetch failed') : null);
      fake.onBlock = () => {
        if (fake.rec && fake.rec.floor === 4 && !fake.rec.pending) down = true;
      };
      const storage = memStorage();
      expect(await submitter(fake, { storage }).s.submitAttempt(run(5))).toMatchObject({ status: 'paused', onChain: 3 });
      expect(fake.calls.filter((c) => c.func === 'Commit')).toHaveLength(3 + 5); // five tries at floor 4, then it pauses
      down = false;
      fake.onBlock = () => undefined;
      expect(await submitter(fake, { storage }).s.resume()).toMatchObject({ status: 'caught-up', onChain: 5 });
      expect(floorsRevealed(fake.story())).toEqual(['Reveal:1', 'Reveal:2', 'Reveal:3', 'Reveal:4', 'Reveal:5']);
      expect(fake.story().filter((x) => x === 'Start')).toHaveLength(1);
    });
  });

  describe('two tabs (review focus 3)', () => {
    it('a second submitter finds the lock held and returns at once, sending nothing', async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const locks = fakeLocks();
      const tabA = submitter(fake, { storage, lock: exclusive('torchbeat-descent:x', storage, { locks }) });
      const tabB = submitter(fake, { storage, lock: exclusive('torchbeat-descent:x', storage, { locks }) });
      const a = tabA.s.submitAttempt(run(3));
      const b = await tabB.s.submitAttempt(run(3));
      expect(b.status).toBe('busy');
      expect(await a).toMatchObject({ status: 'caught-up', onChain: 3 });
      expect(fake.calls).toHaveLength(7); // tab A's Start and three floors only
      // Later, tab B finds the chain already holds it: nothing to send.
      expect(await tabB.s.submitAttempt(run(3))).toMatchObject({ status: 'caught-up', onChain: 3 });
      expect(fake.calls).toHaveLength(7);
    });

    it('without Web Locks, a lease in storage keeps the second tab out until it expires', async () => {
      const storage = memStorage();
      let now = 1_000;
      const opts = { locks: null, now: () => now, sleep: async () => undefined, ttlMs: 60_000 };
      const a = exclusive('torchbeat-descent:y', storage, opts);
      const b = exclusive('torchbeat-descent:y', storage, opts);
      let release!: () => void;
      const held = a(() => new Promise<string>((r) => (release = () => r('a done'))));
      await Promise.resolve();
      expect(await b(async () => 'b ran')).toBe(BUSY);
      now += 61_000; // tab A died without releasing
      expect(await b(async () => 'b ran')).toBe('b ran');
      release();
      expect(await held).toBe('a done');
    });
  });

  it('cancels a live pending commit it cannot reveal, and commits over an expired one', async () => {
    const fake = new FakeDescent();
    const storage = memStorage();
    await submitter(fake, { storage }).s.submitAttempt(run(1));
    // A commit this browser has no salt for (another device, lost storage) sits on floor 2.
    fake.rec!.pending = { hash: 'cd'.repeat(32), height: fake.h };
    await submitter(fake, { storage }).s.submitAttempt(run(2));
    expect(fake.story().slice(-3)).toEqual(['Cancel', 'Commit', 'Reveal:2']);
    fake.rec!.pending = { hash: 'cd'.repeat(32), height: fake.h - WINDOW - 5 };
    await submitter(fake, { storage }).s.submitAttempt(run(3));
    expect(fake.story().slice(-2)).toEqual(['Commit', 'Reveal:3']);
  });

  it('adopts a Start sent before a reload instead of starting again', async () => {
    const fake = new FakeDescent();
    const storage = memStorage();
    // The tab sends Start and is closed before seeing it land.
    fake.failWait = (c) => (c.func === 'Start' ? new NetError('page closed') : null);
    fake.failSend = (c) => (c.func === 'Commit' ? new SessionError('stop here') : null);
    await submitter(fake, { storage }).s.submitAttempt(run(2));
    expect(fake.calls.map((c) => c.func)).toEqual(['Start']);
    fake.failWait = () => null;
    fake.failSend = () => null;
    expect(await submitter(fake, { storage }).s.resume()).toMatchObject({ status: 'caught-up', onChain: 2 });
    expect(fake.story()).toEqual(['Start', 'Commit', 'Reveal:1', 'Commit', 'Reveal:2']);
  });

  it('stops on a refusal that would repeat (mismatch), without retrying', async () => {
    const fake = new FakeDescent();
    const { s } = submitter(fake);
    // Floor 2's Reveal is refused as it would be for a hash the realm computes differently.
    fake.failSend = (c) => (c.func === 'Reveal' && c.args[0]!.length === 12 ? new TxError('mismatch', true) : null);
    const out = await s.submitAttempt(run(2));
    expect(out.status).toBe('stopped');
    expect(out.reason).toBe('mismatch');
    expect(fake.calls.filter((c) => c.func === 'Reveal')).toHaveLength(2);
    // It does not start again on its own.
    expect(await s.resume()).toMatchObject({ status: 'stopped' });
    expect(fake.calls.filter((c) => c.func === 'Reveal')).toHaveLength(2);
  });

  it("keeps a run of a day the chain has left on this device and sends nothing", async () => {
    const fake = new FakeDescent();
    fake.day = DAY + 1;
    const { s } = submitter(fake);
    expect(await s.submitAttempt(run(3))).toMatchObject({ status: 'old-day' });
    expect(fake.calls).toEqual([]);
  });

  it('at midnight reveals the commit made before it, then stops: later floors stay local', async () => {
    const fake = new FakeDescent();
    // The day turns once floor 2 is committed.
    fake.onBlock = () => {
      if (fake.rec?.floor === 2 && fake.rec.pending) fake.day = DAY + 1;
    };
    const { s } = submitter(fake);
    expect(await s.submitAttempt(run(4))).toMatchObject({ status: 'old-day', onChain: 2 });
    expect(floorsRevealed(fake.story())).toEqual(['Reveal:1', 'Reveal:2']);
    expect(fake.landed.filter((l) => l.error)).toEqual([]); // no fee spent on a refused call
  });

  it('a better local attempt replaces one still being sent; a worse one is left alone', async () => {
    const fake = new FakeDescent();
    const storage = memStorage();
    fake.failSend = (_c, i) => (i === 4 ? new SessionError('pause') : null); // after floor 1
    const { s } = submitter(fake, { storage });
    await s.submitAttempt(run(3, 1));
    fake.failSend = () => null;
    expect(await s.submitAttempt(run(2, 2))).toMatchObject({ status: 'not-better', attempt: 2 });
    expect(await s.state()).toMatchObject({ attempt: 1 });
    expect(await s.submitAttempt(run(4, 3))).toMatchObject({ status: 'caught-up', attempt: 3, onChain: 4 });
    expect(fake.story().filter((x) => x === 'Start')).toHaveLength(2);
    expect(fake.rec).toMatchObject({ n: 2, floor: 5 });
  });

  it('starts once more when another device replaced the chain attempt, and stops if it keeps happening', async () => {
    const fake = new FakeDescent();
    const storage = memStorage();
    await submitter(fake, { storage }).s.submitAttempt(run(2));
    fake.apply({ func: 'Start', args: [] }, fake.h); // another device
    expect(await submitter(fake, { storage }).s.submitAttempt(run(3))).toMatchObject({ status: 'caught-up', onChain: 3 });
    expect(fake.story().filter((x) => x === 'Start')).toHaveLength(2);
    // A device that restarts on every block: bounded.
    fake.onBlock = () => {
      if (fake.rec && fake.rec.floor > 1) fake.apply({ func: 'Start', args: [] }, fake.h);
    };
    const out = await submitter(fake, { storage }).s.submitAttempt(run(4));
    expect(out.status).toBe('stopped');
    expect(fake.calls.length).toBeLessThan(40);
  });

  it('waits for a signer instead of failing', async () => {
    const fake = new FakeDescent();
    const storage = memStorage();
    expect(await submitter(fake, { storage, signer: null }).s.submitAttempt(run(1))).toMatchObject({ status: 'needs-session' });
    const s = submitter(fake, { storage }).s;
    expect(await s.resume()).toMatchObject({ status: 'caught-up', onChain: 1 });
  });

  it('refuses an attempt that is not a run of cleared floors 1..n', async () => {
    const { s } = submitter(new FakeDescent());
    await expect(s.submitAttempt({ day: DAY, attempt: 1, clears: [clear(2)] })).rejects.toThrow();
    await expect(s.submitAttempt({ day: DAY, attempt: 1, clears: [{ ...clear(1), log: '29' }] })).rejects.toThrow();
  });
});

/** navigator.locks with ifAvailable, enough for exclusive(). */
function fakeLocks() {
  const held = new Set<string>();
  return {
    async request<T>(name: string, opts: { ifAvailable?: boolean }, cb: (lock: object | null) => Promise<T>): Promise<T> {
      if (held.has(name)) {
        expect(opts.ifAvailable).toBe(true);
        return cb(null);
      }
      held.add(name);
      try {
        return await cb({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}
