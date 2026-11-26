// DescentSubmitter: takes the player's best local Daily Descent attempt to the
// chain floor by floor, in the background, and picks up where it stopped
// across failures, renewals and reloads.
//
// What is sent: only cleared floors, and only for an attempt whose summary
// beats the player's chain best of that day by the board's order (more floors,
// then fewer beats, less damage). A death or an out-of-time floor is never
// sent. A run of day D is sent only while the chain's day (Today(), block
// time) is D; a commit made on D may still be revealed after midnight, then
// it stops and the rest stays on this device.
//
// How: Start, then per floor Commit(hash) and, in a later block, Reveal(log,
// salt). The chain is the source of truth: every step reads Attempt(addr) and
// decides from it and what this browser saved (the chain attempt number, a
// salt per floor written before its Commit is signed, the last tx sent):
// - the chain attempt is this job's and its cleared floors, beats, damage and
//   the HP and relic carried match the local prefix: go on from the next floor
//   (reveal a pending commit whose salt is known; cancel one that is not, or
//   commit over it once expired); a floor the chain counted is never sent
//   again;
// - anything else (no attempt, another attempt, a diverged prefix): Start
//   fresh, at most MAX_STARTS times in one run.
//
// Errors: network trouble retries after 1, 2, 4, 8 s and pauses on the fifth;
// a session error (expired, revoked, out of spend, a path it lacks) pauses as
// 'needs-session' for the renew flow; "old day" stops as 'old-day'; a run of a
// day the chain has not reached yet (the device clock ahead past midnight)
// waits for it, then pauses as 'waiting-day' (see AHEAD_POLLS); a refusal
// that would repeat ("mismatch", "run:*") stops for good. Every refusal the
// realm can make shows up in the signer's simulation first, so it costs no
// fee. A run pauses after MAX_IDLE_STEPS steps without a floor landing.
//
// One submitter per player and tab; across tabs an exclusive lock per player
// (Web Locks, else a lease in localStorage): a second tab returns 'busy' at
// once and never spins.

import { commitHash, randomSalt } from './commit';
import type { ChainConfig } from './config';
import type { ChainAttempt, ChainDayBest, DescentReader } from './descent';
import type { HubCall, HubSigner } from './queue';
import { NetError, SequenceError, SessionError, TxError, type Rpc, type TxOutcome } from './rpc';
import type { DescentRules, FloorClear } from '../game/descent';

import { DESCENT_EVENT, NOT_SENT } from './hold';

export { DESCENT_EVENT, NOT_SENT };

/**
 * Blocks a commit stays revealable. Mirrors the realm's revealWindow
 * (gno/r/tbdev/torchbeat/descent/descent.gno), which the WASM build does not carry:
 * change both together.
 */
export const REVEAL_WINDOW = 600;
const BACKOFF_MS = [1000, 2000, 4000, 8000];
const MAX_ATTEMPTS = 5;
/** Steps (chain reads, each sending at most one tx) without a floor landing before a run pauses; a floor takes 2 to 4. */
const MAX_IDLE_STEPS = 12;
/** Starts in one run: the first, and two more if another device keeps replacing the chain attempt. */
const MAX_STARTS = 3;
/** While the chain's day is still before the run's, it is read again this often... */
const AHEAD_POLL_MS = 15_000;
/** ...this many times (10 minutes) before the run pauses as 'waiting-day' until the next resume. */
const AHEAD_POLLS = 40;
/** The reason of a 'waiting-day' run that stopped waiting. */
export const AHEAD_GAVE_UP = 'the chain day has not started';
/** A tx not seen this many blocks after it was sent is taken as dropped. */
const DROPPED_AFTER = 20;
const LOG_RE = /^[0-8]+$/;

/**
 * A local attempt as it stands: its day, this browser's attempt number (for
 * display; two tabs can share one), its unique id, and the floors cleared so
 * far.
 */
export interface LocalAttempt {
  day: number;
  attempt: number;
  id: string;
  /** The run is over (died, out of time, forfeit, all floors cleared): its floors can no longer change. */
  ended: boolean;
  clears: readonly FloorClear[];
}



/**
 * submitting: being sent. caught-up: every floor cleared so far is on chain.
 * done: all ten are. not-better: the chain already holds as good a result (or
 * a better local attempt is being sent), nothing sent. busy: another tab is
 * sending. old-day: the chain's day moved on, kept on this device.
 * waiting-day: the run's day has not started on chain yet (the device clock is
 * ahead); sent once it has.
 * needs-session: the play key cannot sign (sign once more, then resume).
 * paused: network trouble or funds (resume later). stopped: the chain refused
 * it for good. idle: nothing to send.
 */
export type SubmitStatus =
  | 'submitting'
  | 'caught-up'
  | 'done'
  | 'not-better'
  | 'busy'
  | 'old-day'
  | 'waiting-day'
  | 'needs-session'
  | 'paused'
  | 'stopped'
  | 'idle';

export interface SubmitState {
  status: SubmitStatus;
  day: number | null;
  /** This browser's attempt number. */
  attempt: number | null;
  /** The local attempt's id. */
  id: string | null;
  /** Floors the chain has counted for it. */
  onChain: number;
  /** Floors cleared locally. */
  floors: number;
  reason?: string;
}

/** What the submitter needs from the chain; descentChain() is the real one. */
export interface DescentChain {
  today(): Promise<number>;
  attempt(owner: string): Promise<ChainAttempt | null>;
  dayBest(owner: string, day: number): Promise<ChainDayBest | null>;
  height(): Promise<number>;
  /** Polls until the tx is in a block; NetError past the deadline. */
  waitTx(hash: string): Promise<TxOutcome>;
}

export const BUSY = Symbol('busy');
/**
 * Runs fn alone across tabs: returns BUSY at once when another tab holds it,
 * or with `wait`, waits once for the holder to let go.
 */
export type Exclusive = <T>(fn: () => Promise<T>, o?: { wait?: boolean }) => Promise<T | typeof BUSY>;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface DescentSubmitterDeps {
  owner: string;
  /** The descent realm. */
  pkg: string;
  chain: DescentChain;
  /** The play key (or the dev key); null until sign-in. */
  signer: HubSigner | null;
  storage: Store;
  /** descentKey(cfg, owner) in the app. */
  storageKey: string;
  events?: EventTarget;
  sleep?: (ms: number) => Promise<void>;
  newSalt?: () => string;
  pollMs?: number;
  /** How long to wait for a new block before pausing (default 5 minutes). */
  maxWaitMs?: number;
  /** Defaults to exclusive(`torchbeat-descent:<storageKey>`, storage). */
  lock?: Exclusive;
  /** Floors a day and the beat cap, as the WASM build of the generator states them (descentRules). */
  rules: DescentRules;
}

/** The job: the one local attempt being sent, and what this browser knows of its chain attempt. */
interface Job {
  v: 2;
  day: number;
  /** The local attempt's id (the job's identity with the day) and its number. */
  id: string;
  local: number;
  clears: FloorClear[];
  /** The run has ended (handed over with ended): its floors are final. */
  ended?: boolean;
  /**
   * This day's runs that started on chain and were replaced by a better one:
   * `waiting` while they were still live (taken up again once they end, if
   * better then), `closed` once ended (never again). So a run starts at most
   * twice and two tabs never ping-pong.
   */
  waiting?: string[];
  closed?: string[];
  /** The chain attempt this job owns. */
  n?: number;
  /** A Start was sent: the chain's attempt number for this day before it. */
  start?: { before: number };
  /** Salts by `${n}:${floor}`, each saved before its Commit is signed. */
  salts: Record<string, string>;
  /** The last tx sent and the height it was sent at, until it is seen in a block. */
  tx?: { hash: string; at: number };
  /** Floors the chain counted, as last read. */
  onChain: number;
  status: SubmitStatus;
  reason?: string;
}

/** Statuses a resume() does not retry: only a new local result moves them. */
const FINAL: SubmitStatus[] = ['stopped', 'old-day', 'not-better', 'done'];
/**
 * A run that ends like this while an attempt was handed over runs once more,
 * for that attempt ('submitting': the job changed under it, see finish).
 */
const RERUN: SubmitStatus[] = ['caught-up', 'done', 'not-better', 'paused', 'submitting'];
/** Passes one run() may make: the first and two more for hand-overs that arrived during it. */
const MAX_PASSES = 3;
/** Realm refusals that mean "read the chain again after a block": a read was behind, or a tx raced ours. */
const REREAD = new Set(['pending', 'none', 'early', 'expired', 'no attempt', 'done']);

/** The job was replaced (another tab) while a tx for it was being signed: nothing was broadcast. */
class JobReplaced extends Error {}

class Finish {
  constructor(
    readonly status: SubmitStatus,
    readonly reason?: string,
  ) {}
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Totals of the first k clears. */
function totals(clears: readonly FloorClear[], k = clears.length): { beats: number; damage: number } {
  let beats = 0;
  let damage = 0;
  for (const c of clears.slice(0, k)) {
    beats += c.beats;
    damage += c.damage;
  }
  return { beats, damage };
}

/** Whether a result beats another by the board's order, a tie not counting (the earlier one keeps it). */
function beats(a: { floors: number; beats: number; damage: number }, b: { floors: number; beats: number; damage: number }): boolean {
  if (a.floors !== b.floors) return a.floors > b.floors;
  if (a.beats !== b.beats) return a.beats < b.beats;
  return a.damage < b.damage;
}

const summary = (clears: readonly FloorClear[]) => ({ floors: clears.length, ...totals(clears) });

/** Whether `a` is the start of `b`: the same floors with the same logs and beats. */
function isPrefix(a: readonly FloorClear[], b: readonly FloorClear[]): boolean {
  return a.length <= b.length && a.every((c, i) => c.log === b[i]!.log && c.beats === b[i]!.beats);
}

/**
 * How many floors of `clears` the chain attempt holds, or -1 when it is not
 * this run's prefix: same cleared floors, beats and damage, and the next
 * floor starts from the HP and relic the local run had there.
 */
function matchedPrefix(clears: readonly FloorClear[], a: ChainAttempt): number {
  const k = a.floors;
  if (a.ended === 'dead' || k > clears.length) return -1;
  const t = totals(clears, k);
  if (t.beats !== a.beats || t.damage !== a.damage) return -1;
  if (k < clears.length) {
    const c = clears[k]!;
    if (a.ended || c.hp !== a.hp || c.relic !== a.relic) return -1;
  }
  return k;
}

function checkAttempt(run: LocalAttempt, rules: DescentRules): void {
  if (!Number.isInteger(run.day) || run.day < 0 || !Number.isInteger(run.attempt) || run.attempt < 1) throw new Error('descent: bad attempt');
  if (typeof run.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(run.id)) throw new Error('descent: bad attempt id');
  if (typeof run.ended !== 'boolean') throw new Error('descent: say whether the attempt has ended');
  if (run.clears.length > rules.floors) throw new Error('descent: too many floors');
  run.clears.forEach((c, i) => {
    if (c.floor !== i + 1 || !LOG_RE.test(c.log) || c.log.length > rules.maxBeats || !Number.isInteger(c.relic) || c.relic < 0 || c.relic > 2) {
      throw new Error(`descent: floor ${i + 1} is not a cleared floor of this attempt`);
    }
  });
}

export class DescentSubmitter {
  private signer: HubSigner | null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly newSalt: () => string;
  private readonly pollMs: number;
  private readonly maxWaitMs: number;
  private readonly lock: Exclusive;
  private running: Promise<SubmitState> | null = null;
  /** After a 'busy': one resume once the other tab lets go. */
  private followUp: Promise<unknown> | null = null;
  /** That resume is under way: a 'busy' from it schedules nothing more. */
  private inFollowUp = false;
  /** An attempt was handed over since the current pass began. */
  private again = false;
  /** Reveals this submitter saw land: the progress the step guard watches. */
  private revealed = 0;
  /** The job as last written, in case storage is unavailable. */
  private mem: Job | null = null;
  /** The job (day:local) this run checked the chain's day and best for. */
  private gated = '';

  constructor(private readonly d: DescentSubmitterDeps) {
    this.signer = d.signer;
    this.sleep = d.sleep ?? sleepMs;
    this.newSalt = d.newSalt ?? randomSalt;
    this.pollMs = d.pollMs ?? 1000;
    this.maxWaitMs = d.maxWaitMs ?? 5 * 60_000;
    this.lock = d.lock ?? exclusive(`torchbeat-descent:${d.storageKey}`, d.storage);
    this.mem = this.load();
  }

  setSigner(signer: HubSigner | null): void {
    this.signer = signer;
  }

  /** The job's state, or idle. */
  state(): SubmitState {
    return this.stateOf(this.load());
  }

  /**
   * Hands over the local attempt as it stands (call it after every floor
   * cleared). It becomes the job if it is the job's attempt with more floors,
   * or better than the job; then the job is sent. Resolves when this tab's run
   * stops, with the job's state ('busy' if another tab is sending), or at once
   * with 'not-better' for an attempt the job already beats.
   */
  submitAttempt(run: LocalAttempt): Promise<SubmitState> {
    try {
      checkAttempt(run, this.d.rules);
    } catch (e) {
      return Promise.reject(e);
    }
    return this.handOver(run, false);
  }

  private handOver(run: LocalAttempt, oldDaySettled: boolean): Promise<SubmitState> {
    const job = this.load();
    if (job && job.day < run.day && !FINAL.includes(job.status) && !oldDaySettled) {
      // An earlier day's job may hold a commit that can still be revealed: let it land first.
      return this.run().then(() => this.handOver(run, true));
    }
    const sameDay = !!job && job.day === run.day;
    if (sameDay && job.id === run.id && isPrefix(job.clears, run.clears)) {
      const longer = run.clears.length > job.clears.length;
      if (longer || (run.ended && !job.ended)) {
        if (longer) {
          job.clears = run.clears.map((c) => ({ ...c }));
          job.status = 'submitting';
          delete job.reason;
        }
        if (run.ended) job.ended = true;
        this.save(job);
      }
      // Nothing new to send: a job that has finished for good (stopped, done, ...) is not run again.
      if (!longer && FINAL.includes(job.status)) return Promise.resolve(this.stateOf(job));
      return this.run();
    }
    const notSent = (reason: string): Promise<SubmitState> =>
      Promise.resolve({ status: 'not-better', day: run.day, attempt: run.attempt, id: run.id, onChain: 0, floors: run.clears.length, reason });
    if (!run.clears.length) return notSent(NOT_SENT.chainBest);
    if (sameDay && job.closed?.includes(run.id)) return notSent(NOT_SENT.replaced);
    if (sameDay && job.waiting?.includes(run.id) && !run.ended) return notSent(NOT_SENT.waiting);
    if (sameDay && !beats(summary(run.clears), summary(job.clears))) return notSent(NOT_SENT.betterRun);
    // A better attempt, or a later day: it replaces the job. The chain keeps what the old one counted.
    const waiting = sameDay ? (job.waiting ?? []).filter((id) => id !== run.id) : [];
    const closed = sameDay ? [...(job.closed ?? [])] : [];
    if (sameDay && (job.n !== undefined || job.start)) (job.ended ? closed : waiting).push(job.id);
    this.save({
      v: 2,
      day: run.day,
      id: run.id,
      local: run.attempt,
      clears: run.clears.map((c) => ({ ...c })),
      ...(run.ended ? { ended: true } : {}),
      ...(waiting.length ? { waiting } : {}),
      ...(closed.length ? { closed } : {}),
      salts: {},
      onChain: 0,
      status: 'submitting',
    });
    return this.run();
  }

  /** Sends the job again after a renewal, a reload or coming back online, unless it has finished for good. */
  resume(): Promise<SubmitState> {
    const job = this.load();
    if (!job || FINAL.includes(job.status)) return Promise.resolve(this.stateOf(job));
    return this.run();
  }

  /**
   * One run at a time in this tab; across tabs, the lock. A floor handed over
   * while a run is under way is picked up by it, or, if the run had already
   * read the chain, by one more pass when it ends caught up.
   */
  private run(): Promise<SubmitState> {
    this.again = true;
    this.running ??= this.passes().finally(() => (this.running = null));
    return this.running;
  }

  private async passes(): Promise<SubmitState> {
    for (let pass = 1; ; pass++) {
      this.again = false;
      const r = await this.lock(() => this.drain());
      if (r === BUSY) {
        this.afterBusy();
        return { ...this.stateOf(this.load()), status: 'busy' };
      }
      if (!this.again || pass >= MAX_PASSES || !RERUN.includes(r.status)) return r;
    }
  }

  /**
   * Another tab holds the lock and may have read the chain before this tab
   * handed its attempt over: once it lets go, run once more (waiting on the
   * lock, never polling it).
   */
  private afterBusy(): void {
    if (this.followUp || this.inFollowUp) return;
    // Wait for the holder to let go (holding the lock for no work), then resume: through this tab's
    // own run, so it never overlaps it, and never for a job that has finished for good.
    this.followUp = this.lock(async () => undefined, { wait: true })
      .then(() => {
        this.inFollowUp = true;
        return this.resume();
      })
      .catch((e: unknown) => console.warn('torchbeat: descent submission stopped', e))
      .finally(() => {
        this.inFollowUp = false;
        this.followUp = null;
      });
  }

  /** Resolves once this tab has nothing running or waiting (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.running || this.followUp) await Promise.allSettled([this.running, this.followUp]);
  }

  // ----- the run -----

  private async drain(): Promise<SubmitState> {
    this.gated = '';
    let failures = 0;
    let starts = 0;
    let steps = 0;
    let landed = 0;
    for (;;) {
      const job = this.load();
      if (!job) return this.stateOf(null);
      // Only a hand-over that changed the job (new floors, a better run) moves it out of a final status.
      if (FINAL.includes(job.status)) return this.stateOf(job);
      if (!this.signer) return this.finish(job, 'needs-session', 'no play key');
      if (this.revealed > landed) {
        landed = this.revealed;
        steps = 0;
      }
      if (++steps > MAX_IDLE_STEPS) return this.finish(job, 'paused', 'no progress');
      if (job.status !== 'submitting') {
        this.update(job, (j) => ((j.status = 'submitting'), delete j.reason));
        this.emit(job); // e.g. a paused run sending again after a renewal: the card drops "sign once more"
      }
      try {
        await this.settle(job);
        const out = await this.step(job, () => ++starts <= MAX_STARTS);
        if (out) return this.finish(job, out.status, out.reason);
        failures = 0;
      } catch (e) {
        if (e instanceof Finish) return this.finish(job, e.status, e.reason);
        if (e instanceof JobReplaced) continue; // read the job again: the next step works on its replacement
        if (e instanceof SessionError) return this.finish(job, 'needs-session', e.message);
        if (e instanceof NetError) {
          if (++failures >= MAX_ATTEMPTS) return this.finish(job, 'paused', `network: ${e.message}`);
          await this.sleep(BACKOFF_MS[failures - 1]!);
          continue;
        }
        if (e instanceof TxError && e.vm) {
          if (e.code === 'old day') return this.finish(job, 'old-day', e.code);
          if (!REREAD.has(e.code)) return this.finish(job, 'stopped', e.code);
          await this.blockAfter(await this.d.chain.height());
          continue;
        }
        // Funds, gas, a wallet refusal: the next try would hit the same wall until the player acts.
        if (e instanceof TxError) return this.finish(job, 'paused', e.code);
        return this.finish(job, 'stopped', e instanceof Error ? e.message : String(e));
      }
    }
  }

  /** A tx sent before (this run, or before a reload): wait for it to land, so the chain read after includes it. */
  private async settle(job: Job): Promise<void> {
    const tx = job.tx;
    if (!tx) return;
    try {
      await this.d.chain.waitTx(tx.hash); // its outcome is read from the chain below
    } catch (e) {
      if (!(e instanceof NetError)) throw e;
      if ((await this.d.chain.height()) <= tx.at + DROPPED_AFTER) throw e;
      // Long gone from the mempool: never landed.
    }
    this.update(job, (j) => delete j.tx);
  }

  /** One step: reads the attempt and sends at most one tx. A Finish result ends the run. */
  private async step(job: Job, mayStart: () => boolean): Promise<Finish | null> {
    const { chain } = this.d;
    const a = await chain.attempt(this.d.owner);
    if (job.start && a && a.day === job.day && a.attempt > job.start.before) {
      // The Start this job sent landed.
      this.update(job, (j) => ((j.n = a.attempt), delete j.start, (j.onChain = 0)));
    }
    const ours = job.n !== undefined && !!a && a.day === job.day && a.attempt === job.n;
    // The chain's replay killed the hero on a floor that cleared here: never sent again.
    if (ours && a!.ended === 'dead') return new Finish('stopped', `the chain replay ended this attempt on floor ${a!.floor}`);
    const k = ours ? matchedPrefix(job.clears, a!) : -1;
    if (k >= 0) {
      if (k !== job.onChain) {
        this.update(job, (j) => (j.onChain = k));
        this.emit(job);
      }
      if (k === job.clears.length) return new Finish(k >= this.d.rules.floors ? 'done' : 'caught-up');
      await this.floorStep(job, a!, k);
      return null;
    }

    // The chain's attempt is of a later day (a Start that landed after midnight): this run is over.
    if (a && a.day > job.day) return new Finish('old-day');
    // No chain attempt of this run: start one, if the run still deserves it.
    await this.gate(job, false);
    if (!mayStart()) return new Finish('stopped', 'the chain attempt keeps being replaced');
    // A Start always plays the chain's today: check the day again right before each one.
    await this.onRunDay(job);
    const before = a && a.day === job.day ? a.attempt : 0;
    // Another tab may have handed over a better run since this step began: no Start for a job that is gone.
    if (!this.update(job, (j) => ((j.start = { before }), delete j.n, (j.onChain = 0)))) return null;
    await this.send(job, { func: 'Start', args: [] });
    return null;
  }

  /** Floor k+1 of the job's own chain attempt `a`: reveal its commit, or clear the way and commit. */
  private async floorStep(job: Job, a: ChainAttempt, k: number): Promise<void> {
    const f = k + 1;
    const c = job.clears[k]!;
    const n = job.n!;
    const key = `${n}:${f}`;
    let salt = job.salts[key];
    if (!salt) {
      const s = this.newSalt();
      if (!this.update(job, (j) => (j.salts[key] = s))) return;
      salt = s;
    }
    const hash = await commitHash(this.d.owner, `descent:${job.day}:${f}:${n}`, c.relic, c.log, salt);
    const p = a.pending;
    if (p) {
      const h = await this.d.chain.height();
      const live = h <= p.height + REVEAL_WINDOW;
      if (live && p.hash === hash) {
        await this.blockAfter(p.height); // a reveal must land in a later block than its commit
        await this.gate(job, true);
        await this.send(job, { func: 'Reveal', args: [c.log, salt] });
        return;
      }
      if (live) {
        // A commit this browser cannot reveal: drop it so this floor can be committed.
        await this.gate(job, false);
        await this.send(job, { func: 'Cancel', args: [] });
        return;
      }
      // Expired: a new Commit replaces it.
    }
    await this.gate(job, false);
    await this.send(job, { func: 'Commit', args: [hash] });
  }

  /**
   * Once per run and job, before its first tx: the chain's day is the run's
   * (a reveal of a commit already made is allowed past midnight), and the run
   * beats the player's chain best of that day.
   */
  private async gate(job: Job, reveal: boolean): Promise<void> {
    const id = `${job.day}:${job.id}`;
    if (this.gated === id) return;
    if (!reveal) await this.onRunDay(job);
    const best = await this.d.chain.dayBest(this.d.owner, job.day);
    if (best && !beats(summary(job.clears), best)) throw new Finish('not-better', NOT_SENT.chainBest);
    if (!reveal) this.gated = id;
  }

  /**
   * Returns once the chain's day is the run's. A later chain day ends the run
   * (old-day). An earlier one means the device clock is ahead past midnight:
   * the run waits for the chain's day (bounded, AHEAD_POLLS), then pauses as
   * 'waiting-day' for the next resume.
   */
  private async onRunDay(job: Job): Promise<void> {
    for (let i = 0; ; i++) {
      const today = await this.d.chain.today();
      if (today > job.day) throw new Finish('old-day');
      if (today === job.day) {
        if (i > 0 && this.update(job, (j) => ((j.status = 'submitting'), delete j.reason))) this.emit(job);
        return;
      }
      if (i >= AHEAD_POLLS) throw new Finish('waiting-day', AHEAD_GAVE_UP);
      if (i === 0 && this.update(job, (j) => ((j.status = 'waiting-day'), delete j.reason))) this.emit(job);
      await this.sleep(AHEAD_POLL_MS);
    }
  }

  /** Signs and sends a descent call, recording it before broadcast, and waits for it to land. */
  private async send(job: Job, call: Omit<HubCall, 'pkg'>): Promise<void> {
    // The job may have been replaced (another tab) since this step read it: send nothing, the next step reads it again.
    if (!this.update(job, () => undefined)) return;
    const signer = this.signer!;
    const at = await this.d.chain.height();
    let hash: string;
    try {
      ({ hash } = await signer.send({ pkg: this.d.pkg, ...call }, (s) => {
        // Called before broadcast: if another tab replaced the job meanwhile, throwing here stops it going out.
        if (!this.update(job, (j) => (j.tx = { hash: s.hash, at }))) throw new JobReplaced();
      }));
    } catch (e) {
      if (e instanceof JobReplaced) throw e;
      // Refused before it reached the mempool: nothing to wait for. A plain network error may have reached it.
      if (!(e instanceof NetError) || e instanceof SequenceError) this.update(job, (j) => delete j.tx);
      throw e;
    }
    this.update(job, (j) => (j.tx = { hash, at }));
    const out = await this.d.chain.waitTx(hash);
    this.update(job, (j) => delete j.tx);
    if (out.error) throw out.error;
    if (call.func === 'Reveal') this.revealed++;
  }

  private async blockAfter(height: number): Promise<void> {
    const since = Date.now();
    while ((await this.d.chain.height()) <= height) {
      if (Date.now() - since >= this.maxWaitMs) throw new Finish('paused', 'no new block for 5 minutes');
      await this.sleep(this.pollMs);
    }
  }

  // ----- state -----

  private stateOf(job: Job | null): SubmitState {
    if (!job) return { status: 'idle', day: null, attempt: null, id: null, onChain: 0, floors: 0 };
    return {
      status: job.status,
      day: job.day,
      attempt: job.local,
      id: job.id,
      onChain: job.onChain,
      floors: job.clears.length,
      ...(job.reason ? { reason: job.reason } : {}),
    };
  }

  private finish(job: Job, status: SubmitStatus, reason?: string): SubmitState {
    const floors = job.clears.length;
    this.update(job, (j) => {
      // Compare and set: a hand-over with more floors (another tab) since this run decided leaves the job
      // 'submitting' for the run that hand-over started, instead of a verdict on fewer floors.
      if (j.clears.length !== floors) return;
      j.status = status;
      if (reason) j.reason = reason;
      else delete j.reason;
    });
    const cur = this.load();
    const same = cur && cur.day === job.day && cur.id === job.id;
    const out = same ? this.stateOf(cur) : { ...this.stateOf(job), status, ...(reason ? { reason } : {}) };
    this.emit(cur ?? job);
    return out;
  }

  private emit(job: Job): void {
    this.d.events?.dispatchEvent(new CustomEvent(DESCENT_EVENT, { detail: this.stateOf(this.load() ?? job) }));
  }

  private load(): Job | null {
    try {
      const raw = this.d.storage.getItem(this.d.storageKey);
      if (raw) {
        const j = JSON.parse(raw) as Job;
        return j.v === 2 ? j : null; // a job from before ids: dropped (the next clear hands its run over again)
      }
    } catch {
      // unreadable storage: memory below
    }
    return this.mem ? structuredClone(this.mem) : null;
  }

  private save(job: Job): void {
    this.mem = structuredClone(job);
    try {
      this.d.storage.setItem(this.d.storageKey, JSON.stringify(job));
    } catch (e) {
      console.warn('torchbeat: descent submission not persisted', e);
    }
  }

  /**
   * Read-modify-write of the stored job, only while it is still `job`'s
   * attempt (another tab may have handed over a better one). Keeps the longer
   * list of clears when one extends the other. Updates `job` in place too.
   * False when the job changed.
   */
  private update(job: Job, fn: (j: Job) => unknown): boolean {
    const cur = this.load();
    if (!cur || cur.day !== job.day || cur.id !== job.id) return false;
    if (job.clears.length > cur.clears.length && isPrefix(cur.clears, job.clears)) cur.clears = job.clears;
    fn(cur);
    this.save(cur);
    Object.assign(job, structuredClone(cur));
    for (const k of Object.keys(job) as (keyof Job)[]) if (!(k in cur)) delete job[k];
    return true;
  }
}

// ----- cross-tab exclusion -----

/** The part of navigator.locks exclusive() uses. */
export interface LockManagerLike {
  request<T>(name: string, opts: { ifAvailable?: boolean }, cb: (lock: unknown) => Promise<T>): Promise<T>;
}

/**
 * Runs fn alone across this browser's tabs: Web Locks with ifAvailable (a
 * holder that closes releases at once), else a lease in storage that the
 * holder renews and that expires after ttlMs if its tab dies. With neither,
 * fn just runs.
 */
export function exclusive(
  name: string,
  storage: Store | null,
  o: { locks?: LockManagerLike | null; now?: () => number; sleep?: (ms: number) => Promise<void>; ttlMs?: number } = {},
): Exclusive {
  const locks = o.locks !== undefined ? o.locks : ((globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks ?? null);
  if (locks) {
    return <T>(fn: () => Promise<T>, w: { wait?: boolean } = {}) =>
      locks.request<T | typeof BUSY>(name, w.wait ? {} : { ifAvailable: true }, (lock) => (lock ? fn() : Promise.resolve(BUSY)));
  }
  if (!storage) return (fn) => fn();
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? sleepMs;
  const ttl = o.ttlMs ?? 60_000;
  const key = `${name}/lease`;
  const id = randomSalt();
  /** This instance is inside fn: its own lease does not let a second call in. */
  let held: Promise<unknown> | null = null;
  const heldNow = () => held;
  const read = (): { id: string; until: number } | null => {
    try {
      return JSON.parse(storage.getItem(key) ?? 'null') as { id: string; until: number } | null;
    } catch {
      return null;
    }
  };
  const write = () => {
    try {
      storage.setItem(key, JSON.stringify({ id, until: now() + ttl }));
    } catch {
      // no storage: the lease is this tab's word only
    }
  };
  return async (fn, w = {}) => {
    if (held) {
      if (!w.wait) return BUSY;
      await held.catch(() => undefined);
      // Another call of this instance may have claimed it meanwhile (read again: TS narrows `held` across the await).
      if (heldNow()) return BUSY;
    }
    // Claimed at once, so a second call from this instance cannot slip in while the lease is confirmed.
    let done!: () => void;
    const mine = new Promise<void>((r) => (done = r));
    held = mine;
    const leave = () => {
      if (held === mine) held = null;
      done();
    };
    try {
      let cur = read();
      if (w.wait && cur && cur.id !== id && cur.until > now()) {
        // Wait once for the holder's lease to run out (it is released sooner when the holder ends).
        await sleep(cur.until - now() + 10);
        cur = read();
      }
      if (cur && cur.id !== id && cur.until > now()) return BUSY;
      write();
      await sleep(25); // two tabs writing at once: the later write wins, the other sees it here
      if (read()?.id !== id) return BUSY;
      const renew = setInterval(write, ttl / 3);
      try {
        return await fn();
      } finally {
        clearInterval(renew);
        if (read()?.id === id) storage.removeItem(key);
      }
    } finally {
      leave();
    }
  };
}

// ----- the real chain -----

/** localStorage key for one player's descent submission on a network. */
export function descentKey(cfg: ChainConfig, owner: string): string {
  return `torchbeat/descentq/v1/${cfg.chainId}/${owner}`;
}

/** DescentChain over the node: reads through the DescentReader, heights and tx waits over RPC. */
export function descentChain(rpc: Rpc, reader: DescentReader, opts: { txTimeoutMs?: number; pollMs?: number } = {}): DescentChain {
  return {
    today: () => reader.today(),
    attempt: (owner) => reader.attempt(owner),
    dayBest: (owner, day) => reader.dayBest(owner, day),
    height: () => rpc.height(),
    waitTx: (hash) => rpc.waitTx(hash, { timeoutMs: opts.txTimeoutMs ?? 60_000, pollMs: opts.pollMs ?? 1000 }),
  };
}
