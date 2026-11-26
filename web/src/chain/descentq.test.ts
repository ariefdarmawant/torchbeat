import { describe, expect, it } from 'vitest';
import { BUSY, DESCENT_EVENT, DescentSubmitter, NOT_SENT, exclusive, type Exclusive, type SubmitState } from './descentq';
import type { HubSigner } from './queue';
import { NetError, SessionError, TxError } from './rpc';
import { DescentRun, DescentStore, type DescentRules } from '../game/descent';
import { DAY, DESCENT, FakeDescent, ME, WINDOW, clear, floorsRevealed, memStorage, run } from '../test/fakedescent';

function submitter(
  fake: FakeDescent,
  o: { storage?: ReturnType<typeof memStorage>; signer?: HubSigner | null; lock?: ReturnType<typeof exclusive>; events?: EventTarget; rules?: DescentRules } = {},
) {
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
    rules: o.rules ?? { floors: 10, maxBeats: 160 },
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

  it('takes the day\'s floors and the beat cap from the rules it is given, not its own copy (M2)', async () => {
    const fake = new FakeDescent();
    const { s } = submitter(fake, { rules: { floors: 3, maxBeats: 13 } });
    // All three floors of a three-floor day: done, not merely caught up.
    expect(await s.submitAttempt(run(3))).toMatchObject({ status: 'done', onChain: 3 });
    // A fourth floor, or a log past the cap, is not a cleared floor under these rules.
    await expect(submitter(new FakeDescent(), { rules: { floors: 3, maxBeats: 13 } }).s.submitAttempt(run(4))).rejects.toThrow(/too many floors/);
    await expect(submitter(new FakeDescent(), { rules: { floors: 10, maxBeats: 12 } }).s.submitAttempt(run(3))).rejects.toThrow(/floor 3 is not a cleared floor/);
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

  it('waits for the chain\'s day when the device clock is ahead past midnight, then sends (M3)', async () => {
    const fake = new FakeDescent();
    fake.day = DAY - 1; // the chain's last block is still yesterday
    let reads = 0;
    const today = fake.today.bind(fake);
    fake.today = async () => {
      if (++reads === 3) fake.day = DAY; // the chain's day starts
      return today();
    };
    const events = new EventTarget();
    const seen: SubmitState[] = [];
    events.addEventListener(DESCENT_EVENT, (e) => seen.push((e as CustomEvent<SubmitState>).detail));
    const { s } = submitter(fake, { events });
    expect(await s.submitAttempt(run(2))).toMatchObject({ status: 'caught-up', onChain: 2 });
    expect(seen.map((x) => x.status)).toContain('waiting-day');
    expect(seen.find((x) => x.status === 'waiting-day')?.reason).toBeUndefined(); // still waiting, not given up
  });

  it('stops waiting after a bound, keeps the run, and tries again on resume (M3)', async () => {
    const fake = new FakeDescent();
    fake.day = DAY - 1;
    const { s } = submitter(fake);
    expect(await s.submitAttempt(run(2))).toMatchObject({ status: 'waiting-day', reason: 'the chain day has not started' });
    expect(fake.calls).toEqual([]);
    fake.day = DAY;
    expect(await s.resume()).toMatchObject({ status: 'caught-up', onChain: 2 });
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

  describe('fix round 1', () => {
    it('two tabs with the same attempt number keep their runs apart: one Start per real run, never alternating (I2)', async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const A = submitter(fake, { storage }).s;
      const B = submitter(fake, { storage }).s;
      // Both tabs were opened before either run, so both call their run attempt 4; tab B is 2 beats slower a floor.
      const slow = (f: number) => ({ ...clear(f), beats: 12 + f, log: '3'.repeat(12 + f) });
      const a = (n: number) => run(n, 4, DAY, 'tab-a');
      const b = (n: number) => run(n, 4, DAY, 'tab-b', slow);
      await A.submitAttempt(a(1));
      expect(await B.submitAttempt(b(1))).toMatchObject({ status: 'not-better' }); // as many floors, slower
      await B.submitAttempt(b(2)); // B is ahead by a floor: its run replaces A's
      expect(await A.submitAttempt(a(2))).toMatchObject({ status: 'not-better' }); // A's run was replaced: it stays local
      expect(await A.submitAttempt(a(3))).toMatchObject({ status: 'not-better' });
      expect(await B.submitAttempt(b(3))).toMatchObject({ status: 'caught-up', onChain: 3 });
      expect(fake.story().filter((x) => x === 'Start')).toHaveLength(2);
      expect(fake.calls.filter((c) => c.func === 'Cancel')).toEqual([]);
      // The chain attempt holds B's run alone: its three floors, each revealed once.
      expect(fake.rec).toMatchObject({ n: 2, floor: 4, beats: 13 + 14 + 15 });
      expect(fake.landed.filter((l) => l.call.func === 'Reveal' && l.call.args[0]!.startsWith('3')).map((l) => l.call.args[0]!.length)).toEqual([13, 14, 15]);
    });

    it("a new day's run first lets the old day's pending reveal land, then starts (M1)", async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      // Start, Commit 1, Reveal 1, Commit 2 land; Reveal 2 finds the key paused.
      fake.failSend = (_c, i) => (i === 5 ? new SessionError('pause') : null);
      await submitter(fake, { storage }).s.submitAttempt(run(2));
      expect(fake.rec?.pending).not.toBeNull();
      fake.failSend = () => null;
      fake.day = DAY + 1;
      const out = await submitter(fake, { storage }).s.submitAttempt(run(1, 1, DAY + 1));
      expect(out).toMatchObject({ status: 'caught-up', day: DAY + 1, onChain: 1 });
      const tail = fake.landed.slice(-4).map((l) => (l.error ? `!${l.error}` : l.call.func === 'Reveal' ? `Reveal${l.call.args[0]!.length}` : l.call.func));
      expect(tail).toEqual(['Reveal12', 'Start', 'Commit', 'Reveal11']);
    });

    it('stops for good when the chain replay kills a floor that cleared locally (M2)', async () => {
      const fake = new FakeDescent();
      fake.deadLogs.add(clear(2).log);
      const { s } = submitter(fake);
      const out = await s.submitAttempt(run(3));
      expect(out.status).toBe('stopped');
      expect(out.reason).toBe('the chain replay ended this attempt on floor 2');
      expect(await s.resume()).toMatchObject({ status: 'stopped' });
      expect(await s.submitAttempt(run(3))).toMatchObject({ status: 'stopped' });
      expect(fake.calls.map((c) => c.func)).toEqual(['Start', 'Commit', 'Reveal', 'Commit', 'Reveal']);
    });

    it('a Start that lands after midnight ends the run as old-day, never starting again (M3)', async () => {
      const fake = new FakeDescent();
      fake.onBlock = () => {
        if (!fake.rec && fake.calls.at(-1)?.func === 'Start') fake.day = DAY + 1;
      };
      const { s } = submitter(fake);
      expect(await s.submitAttempt(run(2))).toMatchObject({ status: 'old-day' });
      expect(fake.calls.map((c) => c.func)).toEqual(['Start']);
    });

    it('re-runs once for a better attempt handed over while a run ends not-better (M4)', async () => {
      const fake = new FakeDescent();
      fake.best = { day: DAY, floors: 2, beats: 23, damage: 0, height: 5 };
      const { s } = submitter(fake);
      let later: Promise<SubmitState> | null = null;
      const best = fake.dayBest.bind(fake);
      fake.dayBest = async (o, d) => {
        const r = await best(o, d);
        later ??= s.submitAttempt(run(3, 2));
        return r;
      };
      await s.submitAttempt(run(2)); // ties the chain best: not sent
      expect(await later!).toMatchObject({ status: 'caught-up', attempt: 2, onChain: 3 });
    });

    it('a tab that found the lock busy checks once more after the holder lets go (M4)', async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const locks = fakeLocks();
      const A = submitter(fake, { storage, lock: exclusive('torchbeat-descent:z', storage, { locks }) }).s;
      const B = submitter(fake, { storage, lock: exclusive('torchbeat-descent:z', storage, { locks }) }).s;
      let fromB: Promise<SubmitState> | null = null;
      const read = fake.attempt.bind(fake);
      fake.attempt = async (o) => {
        const r = await read(o);
        // Tab B hands over a better run just as tab A reads the chain for the last time.
        if (!fromB && r?.floors === 2) fromB = B.submitAttempt(run(3, 7, DAY, 'tab-b'));
        return r;
      };
      await A.submitAttempt(run(2, 1, DAY, 'tab-a'));
      expect(await fromB!).toMatchObject({ status: 'busy' });
      await B.idle();
      expect(B.state()).toMatchObject({ status: 'caught-up', attempt: 7, onChain: 3 });
      expect(fake.story().filter((x) => x === 'Start')).toHaveLength(2);
    });
  });

  describe('fix round 2', () => {
    it('a run replaced while live is sent once it ends better: leapfrog (I2, the reviewer scenario)', async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const A = submitter(fake, { storage }).s;
      const B = submitter(fake, { storage }).s;
      const a = (n: number) => run(n, 1, DAY, 'tab-a');
      const b = (n: number, ended = false) => run(n, 2, DAY, 'tab-b', clear, ended);
      await A.submitAttempt(a(1));
      await A.submitAttempt(a(2));
      expect(await B.submitAttempt(b(3))).toMatchObject({ status: 'caught-up', onChain: 3 }); // B pulls ahead
      await B.submitAttempt(b(3, true)); // and dies on floor 4
      for (let n = 3; n <= 9; n++) {
        // A is still live: not taken up again yet, and the card says why.
        expect(await A.submitAttempt(a(n))).toMatchObject({ status: 'not-better', reason: NOT_SENT.waiting });
      }
      expect(await A.submitAttempt(a(10))).toMatchObject({ status: 'done', onChain: 10 }); // ended, better: sent
      expect(await fake.dayBest(ME, DAY)).toMatchObject({ floors: 10 });
      expect(await A.resume()).toMatchObject({ status: 'done' });
      expect(await submitter(fake, { storage }).s.submitAttempt(a(10))).toMatchObject({ status: 'done' }); // a fresh tab
      expect(fake.story().filter((x) => x === 'Start')).toHaveLength(3); // A while live, B, A once ended: 2 for A
      // A finished run that is then replaced (by C, one beat faster a floor) is never taken up again.
      const C = submitter(fake, { storage }).s;
      expect(await C.submitAttempt({ ...run(10, 3, DAY, 'tab-c'), clears: run(10).clears.map((c) => ({ ...c, beats: c.beats - 1, log: c.log.slice(1) })) })).toMatchObject({ status: 'done' });
      expect(await A.submitAttempt(a(10))).toMatchObject({ status: 'not-better', reason: NOT_SENT.replaced });
      expect(fake.story().filter((x) => x === 'Start')).toHaveLength(4);
    });

    it('a job replaced by another tab just before a Start is not started: no orphan Start (NB2, the reviewer scenario)', async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const lock = simpleLock();
      const A = submitter(fake, { storage, lock }).s;
      const B = submitter(fake, { storage, lock }).s;
      const today = fake.today.bind(fake);
      let n = 0;
      let fromB: Promise<SubmitState> | null = null;
      fake.today = async () => {
        if (++n === 2) fromB = B.submitAttempt(run(2, 2, DAY, 'tab-b')); // right before A's Start
        return today();
      };
      await A.submitAttempt(run(1, 1, DAY, 'tab-a'));
      expect(await fromB!).toMatchObject({ status: 'busy' });
      await A.idle();
      await B.idle();
      expect(fake.story()).toEqual(['Start', 'Commit', 'Reveal:1', 'Commit', 'Reveal:2']);
      expect(B.state()).toMatchObject({ id: 'tab-b', onChain: 2 });
    });

    it("the after-busy check never runs a finished job, and runs through the tab's own run (NB3)", async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const lock = simpleLock();
      const A = submitter(fake, { storage, lock }).s;
      const B = submitter(fake, { storage, lock }).s;
      fake.failSend = (c) => (c.func === 'Reveal' ? new TxError('mismatch', true) : null);
      let fromB: Promise<SubmitState> | null = null;
      fake.onBlock = () => {
        fromB ??= B.submitAttempt(run(1)); // the same run, from a reloaded tab
      };
      expect(await A.submitAttempt(run(1))).toMatchObject({ status: 'stopped' });
      expect(await fromB!).toMatchObject({ status: 'busy' });
      const calls = fake.calls.length;
      await B.idle();
      expect(fake.calls.length).toBe(calls);
      expect(B.state()).toMatchObject({ status: 'stopped' });
    });

    it("a lease is not re-entered by its own submitter's second run (NB3)", async () => {
      const storage = memStorage();
      const ex = exclusive('torchbeat-descent:w', storage, { locks: null, sleep: async () => undefined });
      let release!: () => void;
      const held = ex(() => new Promise<string>((r) => (release = () => r('first'))));
      await Promise.resolve();
      expect(await ex(async () => 'second')).toBe(BUSY);
      release();
      expect(await held).toBe('first');
      expect(await ex(async () => 'third')).toBe('third');
    });

    it('tells listeners when a paused run is sending again, so a stale "sign once more" goes away (NB4)', async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      fake.failSend = (_c, i) => (i === 4 ? new SessionError('expired') : null);
      await submitter(fake, { storage }).s.submitAttempt(run(2));
      fake.failSend = () => null;
      const events = new EventTarget();
      const seen: string[] = [];
      events.addEventListener(DESCENT_EVENT, (e) => seen.push((e as CustomEvent<SubmitState>).detail.status));
      const s = submitter(fake, { storage, events }).s;
      expect(s.state().status).toBe('needs-session');
      const done = s.resume();
      await Promise.resolve();
      await Promise.resolve();
      expect(seen[0]).toBe('submitting');
      expect(await done).toMatchObject({ status: 'caught-up', onChain: 2 });
    });

    it('says why a run is not sent: the chain best, a better run of the day, or a run waiting to end', async () => {
      const fake = new FakeDescent();
      fake.best = { day: DAY, floors: 3, beats: 36, damage: 0, height: 5 };
      const { s } = submitter(fake);
      expect(await s.submitAttempt(run(3))).toMatchObject({ status: 'not-better', reason: NOT_SENT.chainBest });
      fake.best = null;
      await s.submitAttempt(run(3, 2));
      expect(await s.submitAttempt(run(2, 3))).toMatchObject({ status: 'not-better', reason: NOT_SENT.betterRun });
    });
  });

  describe('fix round 3', () => {
    /** A's run as tab 1's DescentStore records it, floor by floor, in storage every tab shares. */
    function storedRun(mem: ReturnType<typeof memStorage>, id: string, floors: number, end = false) {
      const store = new DescentStore(mem, () => DAY * 86_400_000);
      const r = new DescentRun(DAY, 1, { floors: 10, maxBeats: 160 }, id);
      for (let f = 1; f <= floors; f++) {
        const c = clear(f);
        r.next(c.log, { cleared: true, beats: c.beats, damage: 0, kills: 0, chest: false, route: 0, failBeat: 0, reason: '' }, { hasChest: false, chestRelic: 0 });
        store.noteClear(r, f);
      }
      if (end) store.noteEnd(r);
      return store;
    }

    it("a reload in another tab hands over a run still live in tab 1 as live, so its final run is sent (N1, the reviewer's r2 case)", async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const A = submitter(fake, { storage }).s;
      const B = submitter(fake, { storage }).s;
      const a = (n: number, e = false) => run(n, 1, DAY, 'tab-a', clear, e);
      const b = (n: number, e = false) => run(n, 2, DAY, 'tab-b', clear, e);
      const c = (n: number, e = false) => run(n, 3, DAY, 'tab-c', clear, e);
      await A.submitAttempt(a(1));
      await A.submitAttempt(a(2));
      await B.submitAttempt(b(3));
      await B.submitAttempt(b(3, true));
      await A.submitAttempt(a(3));
      await A.submitAttempt(a(4));
      // Tab 2 reloads: its hand-over comes from the shared DescentStore, which has not seen A end.
      const best = storedRun(memStorage(), 'tab-a', 4).bestRun(DAY)!;
      expect(best.ended).toBe(false);
      expect(await submitter(fake, { storage }).s.submitAttempt(best)).toMatchObject({ status: 'not-better', reason: NOT_SENT.waiting });
      await A.submitAttempt(a(5));
      await B.submitAttempt(c(6)); // C overtakes, then dies
      await B.submitAttempt(c(6, true));
      for (let n = 6; n <= 9; n++) expect(await A.submitAttempt(a(n))).toMatchObject({ reason: NOT_SENT.waiting });
      expect(await A.submitAttempt(a(10, true))).toMatchObject({ status: 'done', onChain: 10 });
      expect(await fake.dayBest(ME, DAY)).toMatchObject({ floors: 10 });
    });

    it("a job replaced while its tx is being signed is not broadcast (N2, the reviewer's r2 case)", async () => {
      const fake = new FakeDescent();
      const storage = memStorage();
      const lock = simpleLock();
      const A = submitter(fake, { storage, lock }).s;
      const B = submitter(fake, { storage, lock }).s;
      const today = fake.today.bind(fake);
      const height = fake.height.bind(fake);
      let n = 0;
      let armed = false;
      let fromB: Promise<SubmitState> | null = null;
      fake.today = async () => {
        if (++n === 2) armed = true; // the check right before A's Start
        return today();
      };
      fake.height = async () => {
        if (armed) {
          armed = false; // inside send(), after its replaced-job check
          fromB = B.submitAttempt(run(2, 2, DAY, 'tab-b'));
          await Promise.resolve();
        }
        return height();
      };
      await A.submitAttempt(run(1, 1, DAY, 'tab-a'));
      expect(await fromB!).toMatchObject({ status: 'busy' });
      await A.idle();
      await B.idle();
      expect(fake.story()).toEqual(['Start', 'Commit', 'Reveal:1', 'Commit', 'Reveal:2']);
      expect(B.state()).toMatchObject({ id: 'tab-b', onChain: 2 });
    });

    it("a hand-over of the same run with no new floors never re-runs a stopped job (N3, the reviewer's r3 case)", async () => {
      const fake = new FakeDescent();
      const { s } = submitter(fake);
      fake.failSend = (c) => (c.func === 'Reveal' ? new TxError('mismatch', true) : null);
      expect(await s.submitAttempt(run(2, 1, DAY, 'tab-a', clear, false))).toMatchObject({ status: 'stopped' });
      expect(await s.submitAttempt(run(2, 1, DAY, 'tab-a', clear, true))).toMatchObject({ status: 'stopped' }); // the death
      expect(await s.submitAttempt(run(2, 1, DAY, 'tab-a', clear, true))).toMatchObject({ status: 'stopped' }); // the sign-in hand-over
      expect(fake.calls.filter((c) => c.func === 'Reveal')).toHaveLength(1);
    });

    it("a run that ends not-better does not overwrite a longer hand-over another tab made meanwhile (after-busy race)", async () => {
      const fake = new FakeDescent();
      fake.best = { day: DAY, floors: 2, beats: 23, damage: 0, height: 5 };
      const storage = memStorage();
      const lock = simpleLock();
      const A = submitter(fake, { storage, lock }).s;
      const B = submitter(fake, { storage, lock }).s;
      let fromB: Promise<SubmitState> | null = null;
      const best = fake.dayBest.bind(fake);
      fake.dayBest = async (o, d) => {
        fromB ??= B.submitAttempt(run(3, 1, DAY, 'tab-a')); // the same run, a floor further, from a reloaded tab
        return best(o, d);
      };
      expect(await A.submitAttempt(run(2, 1, DAY, 'tab-a'))).toMatchObject({ status: 'submitting', floors: 3 });
      expect(await fromB!).toMatchObject({ status: 'busy' });
      await B.idle();
      expect(B.state()).toMatchObject({ status: 'caught-up', onChain: 3 });
    });
  });

  it('refuses an attempt that is not a run of cleared floors 1..n', async () => {
    const { s } = submitter(new FakeDescent());
    await expect(s.submitAttempt({ day: DAY, attempt: 1, id: 'x', ended: false, clears: [clear(2)] })).rejects.toThrow();
    await expect(s.submitAttempt({ day: DAY, attempt: 1, id: 'x', ended: false, clears: [{ ...clear(1), log: '29' }] })).rejects.toThrow();
    await expect(s.submitAttempt({ day: DAY, attempt: 1, id: 'bad id!', ended: false, clears: [clear(1)] })).rejects.toThrow(/id/);
    await expect(s.submitAttempt({ day: DAY, attempt: 1, id: 'x', clears: [clear(1)] } as never)).rejects.toThrow(/ended/);
  });
});

/** navigator.locks with ifAvailable and waiting requests, enough for exclusive(). */
function fakeLocks() {
  const held = new Set<string>();
  const waiters = new Map<string, (() => void)[]>();
  return {
    async request<T>(name: string, opts: { ifAvailable?: boolean }, cb: (lock: object | null) => Promise<T>): Promise<T> {
      if (held.has(name)) {
        if (opts.ifAvailable) return cb(null);
        await new Promise<void>((r) => (waiters.get(name) ?? waiters.set(name, []).get(name)!).push(r));
      }
      held.add(name);
      try {
        return await cb({ name });
      } finally {
        held.delete(name);
        waiters.get(name)?.shift()?.();
      }
    },
  };
}

/** One holder at a time in this process; a waiting caller waits for the holder (the reviewer's lock). */
function simpleLock(): Exclusive {
  let held: Promise<unknown> | null = null;
  return (async (fn: () => Promise<unknown>, o: { wait?: boolean } = {}) => {
    if (held) {
      if (!o.wait) return BUSY;
      while (held) await held.catch(() => 0);
    }
    const p = fn();
    held = p;
    try {
      return await p;
    } finally {
      held = null;
    }
  }) as Exclusive;
}
