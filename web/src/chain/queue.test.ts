import { describe, expect, it } from 'vitest';
import { NetError, SessionError, TxError } from './rpc';
import { QUEUE_EVENTS, SubmitQueue, type HubCall, type HubSigner, type QueueChain, type QueueItem, type VerifyResult, type SignMode, type TxOutcome } from './queue';

const OWNER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const CELLAR = 'gno.land/r/tbdev/torchbeat/rooms/cellar';
const LOG = '2222223344444433222222';
const KEY = 'torchbeat/queue/test';

/** localStorage stand-in shared across queue instances, so a test can "reload". */
function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    dump: (k: string) => JSON.parse(m.get(k) ?? '[]') as QueueItem[],
  };
}

type Step = Error | ((call: HubCall) => void | Promise<never>) | undefined;

/** A promise that never settles: the page died while waiting on it. */
const hang = () => new Promise<never>(() => {});

async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 0));
  if (!cond()) throw new Error('condition not reached');
}

/** A fake chain: a block per height() call, txs land one block after send. */
class FakeChain implements QueueChain {
  h = 100;
  verifyResult: VerifyResult = { ok: true, beats: LOG.length, damage: 0 };
  verifyFailures: Error[] = [];
  /** Outcome codes, in order, for reveals ('' = success). */
  revealCodes: string[] = [];
  txs = new Map<string, { call: HubCall; height: number; code: string }>();
  sent: HubCall[] = [];
  rebroadcasts: string[] = [];
  waitFailures: Error[] = [];
  /** A fixed answer for every reveal dry run; null runs the realm's CheckReveal on the fake's state. */
  dryRunCode: string | null = '';
  /** Thrown by the next dry runs, in order (e.g. a simulation tm2 refuses before the realm runs). */
  dryRunFailures: Error[] = [];
  /** The player's pending commit: its hash and the height of the block that holds it. */
  pendingCommit: { hash: string; height: number } | null = null;

  async verify() {
    const e = this.verifyFailures.shift();
    if (e) throw e;
    return this.verifyResult;
  }
  heightFailures: Error[] = [];
  frozen = false;
  /** PlayerData's record for the room, for confirming a landed reveal. */
  progressResult: { best: number; damage: number } | null = null;

  async height() {
    const e = this.heightFailures.shift();
    if (e) throw e;
    return this.frozen ? this.h : ++this.h;
  }
  async progress() {
    return this.progressResult;
  }
  /** Called by the fake signers: records the tx and decides its outcome. */
  land(call: HubCall, mode: SignMode): string {
    this.sent.push(call);
    const hash = `tx${this.sent.length}-${mode}`;
    let code = '';
    if (call.func === 'Commit') this.pendingCommit = { hash: call.args[1]!, height: this.h + 1 };
    else {
      code = this.revealCodes.shift() ?? '';
      if (code === '') this.pendingCommit = null;
    }
    this.txs.set(hash, { call, height: this.h + 1, code });
    return hash;
  }
  /** Txs a node lost: not findable until rebroadcast. */
  dropped = new Set<string>();

  async findTx(hash: string): Promise<TxOutcome | null> {
    const t = this.txs.get(hash);
    if (!t || this.dropped.has(hash)) return null;
    this.h = Math.max(this.h, t.height);
    return t.code ? { height: t.height, error: new TxError(t.code, true) } : { height: t.height };
  }
  /** Dropped txs that still land while someone waits for them (slow mempool). */
  landLater = new Set<string>();

  async waitTx(hash: string): Promise<TxOutcome> {
    const e = this.waitFailures.shift();
    if (e) throw e;
    if (this.landLater.delete(hash)) this.dropped.delete(hash);
    const out = await this.findTx(hash);
    if (!out) throw new NetError('tx not included in time');
    return out;
  }
  async rebroadcast(raw: string) {
    this.rebroadcasts.push(raw);
    const hash = raw.replace(/^raw:/, '');
    if (!this.dropped.has(hash)) return false; // already included: the node refuses the used sequence
    this.dropped.delete(hash);
    return true;
  }
  /** CheckReveal's order (commit.gno): none, then early (before the hash is compared), then mismatch. */
  async dryRunReveal(item: QueueItem) {
    const e = this.dryRunFailures.shift();
    if (e) throw e;
    if (this.dryRunCode !== null) return this.dryRunCode;
    const c = this.pendingCommit;
    if (!c) return 'none';
    if (this.h <= c.height) return 'early';
    return c.hash === item.commitHash ? '' : 'mismatch';
  }
}

class FakeSigner implements HubSigner {
  failures: Step[] = [];
  calls: HubCall[] = [];
  constructor(
    readonly mode: SignMode,
    private readonly chain: FakeChain,
    private readonly local = true,
    readonly master = OWNER,
  ) {}
  async send(call: HubCall, onSigned?: (s: { hash: string; raw: string }) => void) {
    this.calls.push(call);
    const f = this.failures.shift();
    if (f instanceof Error) throw f;
    const hash = this.chain.land(call, this.mode);
    if (this.local) onSigned?.({ hash, raw: `raw:${hash}` });
    const pending = f?.(call);
    if (pending) await pending;
    return { hash };
  }
}

function setup(opts: { fallback?: boolean } = {}) {
  const chain = new FakeChain();
  const storage = memStorage();
  const events = new EventTarget();
  const log: { type: string; detail: Record<string, unknown> }[] = [];
  for (const t of Object.values(QUEUE_EVENTS)) {
    events.addEventListener(t, (e) => log.push({ type: t, detail: (e as CustomEvent).detail }));
  }
  const sleeps: number[] = [];
  let clock = 0;
  const session = new FakeSigner('session', chain);
  const wallet = new FakeSigner('wallet', chain, false);
  let salts = 0;
  const make = (signer: HubSigner | null = session, owner = OWNER, storageKey = KEY) =>
    new SubmitQueue({
      owner,
      chain,
      signer,
      fallback: opts.fallback === false ? undefined : () => wallet,
      storage,
      storageKey,
      events,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
      newSalt: () => (++salts).toString(16).padStart(32, '0'),
      lock: (fn) => fn(),
    });
  const types = () => log.map((l) => l.type);
  return { chain, storage, events, log, types, sleeps, session, wallet, make };
}

const clear = { roomID: CELLAR, log: LOG, relic: 0, owner: OWNER };

describe('SubmitQueue', () => {
  it('verifies, commits, waits a block, reveals, and records the height', async () => {
    const t = setup();
    const q = t.make();
    q.add(clear);
    await q.run();

    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
    const [commit, reveal] = t.chain.sent;
    expect(commit!.args[0]).toBe(CELLAR);
    expect(commit!.args[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(reveal!.args).toEqual([CELLAR, LOG, '0', '1'.padStart(32, '0')]);

    const commitTx = t.chain.txs.get('tx1-session')!;
    const revealTx = t.chain.txs.get('tx2-session')!;
    expect(revealTx.height).toBeGreaterThan(commitTx.height);

    const [item] = q.items();
    expect(item!.state).toBe('verified');
    expect(item!.verified).toEqual({ txHash: 'tx2-session', height: revealTx.height });
    expect(t.types()).toEqual([QUEUE_EVENTS.queued, QUEUE_EVENTS.committed, QUEUE_EVENTS.verified]);
    expect(t.log[2]!.detail).toMatchObject({ roomID: CELLAR, height: revealTx.height, txHash: 'tx2-session' });
    expect(t.storage.dump(KEY)[0]!.state).toBe('verified');
  });

  it('commits the hash of the exact preimage', async () => {
    const t = setup();
    const q = t.make();
    q.add(clear);
    await q.run();
    const { commitHash } = await import('./commit');
    expect(t.chain.sent[0]!.args[1]).toBe(await commitHash(OWNER, CELLAR, 0, LOG, '1'.padStart(32, '0')));
  });

  it('marks a run that fails Verify as failed and never submits it', async () => {
    const t = setup();
    t.chain.verifyResult = { ok: false, reason: 'run:dead' };
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.chain.sent).toEqual([]);
    expect(q.items()[0]).toMatchObject({ state: 'failed', reason: 'run:dead', retryable: false });
    expect(t.types()).toEqual([QUEUE_EVENTS.queued, QUEUE_EVENTS.failed]);
    expect(t.log[1]!.detail).toMatchObject({ reason: 'run:dead', retryable: false });
  });

  it('re-commits once with a fresh salt when the reveal has expired', async () => {
    const t = setup();
    t.chain.revealCodes = ['expired'];
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Commit', 'Reveal']);
    expect(t.chain.sent[2]!.args[1]).not.toBe(t.chain.sent[0]!.args[1]);
    expect(t.chain.sent[3]!.args[3]).toBe('2'.padStart(32, '0'));
    expect(q.items()[0]!.state).toBe('verified');
  });

  it('re-commits when the reveal is refused before broadcast (simulation says expired)', async () => {
    const t = setup();
    t.session.failures = [undefined, new TxError('expired', true)];
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.session.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Commit', 'Reveal']);
    expect(q.items()[0]!.state).toBe('verified');
  });

  it('gives up after one re-commit', async () => {
    const t = setup();
    t.chain.revealCodes = ['none', 'expired'];
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Commit', 'Reveal']);
    expect(q.items()[0]).toMatchObject({ state: 'failed', reason: 'expired' });
  });

  it('retries a network failure with 1, 2, 4 s backoff, then succeeds', async () => {
    const t = setup();
    t.session.failures = [undefined, new NetError('ECONNRESET'), new NetError('timeout'), new NetError('502')];
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.sleeps).toEqual([1000, 2000, 4000]);
    expect(q.items()[0]!.state).toBe('verified');
    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
  });

  it('parks the item as failed-retryable after five network failures', async () => {
    const t = setup();
    t.chain.verifyFailures = [1, 2, 3, 4, 5].map((i) => new NetError(`down ${i}`));
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.sleeps).toEqual([1000, 2000, 4000, 8000]);
    expect(t.chain.sent).toEqual([]);
    expect(q.items()[0]).toMatchObject({ state: 'parked', retryable: true });
    expect(t.log.at(-1)).toMatchObject({ type: QUEUE_EVENTS.failed, detail: { retryable: true } });

    // A manual retry picks it up again.
    q.retry(q.items()[0]!.id);
    await q.run();
    expect(q.items()[0]!.state).toBe('verified');
  });

  it('never reveals the same commit twice after a reload mid-reveal', async () => {
    const t = setup();
    const q1 = t.make();
    q1.add(clear);
    // The reveal is signed and broadcast, then the page dies before its result is known.
    const origWait = t.chain.waitTx.bind(t.chain);
    t.chain.waitTx = (hash) => (hash === 'tx2-session' ? hang() : origWait(hash));
    void q1.run();
    await until(() => t.storage.dump(KEY)[0]?.reveal?.txHash === 'tx2-session');
    expect(t.storage.dump(KEY)[0]).toMatchObject({ state: 'revealing', reveal: { raw: 'raw:tx2-session' } });

    // Reload: the tx is findable now; the queue adopts it instead of signing a new reveal.
    t.chain.waitTx = origWait;
    const q2 = t.make();
    await q2.run();
    expect(t.session.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
    expect(q2.items()[0]!.verified).toEqual({ txHash: 'tx2-session', height: t.chain.txs.get('tx2-session')!.height });
  });

  it('rebroadcasts the same signed bytes, not a new reveal, when the tx is not found after a reload', async () => {
    const t = setup();
    const q1 = t.make();
    q1.add(clear);
    const origWait = t.chain.waitTx.bind(t.chain);
    t.chain.waitTx = (hash) => (hash === 'tx2-session' ? hang() : origWait(hash));
    void q1.run();
    await until(() => t.storage.dump(KEY)[0]?.reveal?.txHash === 'tx2-session');

    // The node lost it: the reloaded queue sends the same signed bytes again.
    t.chain.waitTx = origWait;
    t.chain.dropped.add('tx2-session');
    const q2 = t.make();
    await q2.run();
    expect(t.chain.rebroadcasts).toEqual(['raw:tx2-session']);
    expect(t.session.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
    expect(q2.items()[0]!.state).toBe('verified');
  });

  it('resolves a wallet reveal lost on reload by a dry run instead of signing again', async () => {
    const t = setup();
    const q1 = t.make(t.wallet);
    q1.add(clear);
    // The wallet popup is approved and the tx lands, but the page dies before the hash comes back.
    t.wallet.failures = [undefined, () => hang()];
    void q1.run();
    await until(() => t.wallet.calls.length === 2);
    expect(t.storage.dump(KEY)[0]).toMatchObject({ state: 'revealing', reveal: { via: 'wallet' } });
    expect(t.storage.dump(KEY)[0]!.reveal!.txHash).toBeUndefined();

    t.chain.dryRunCode = 'none'; // the commit is gone
    t.chain.progressResult = { best: LOG.length, damage: 0 }; // and the chain holds this run: it landed
    t.wallet.failures = [];
    const q2 = t.make(t.wallet);
    await q2.run();
    expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
    expect(q2.items()[0]!.state).toBe('verified');
  });

  it('waits out a wallet reveal whose hash is known before considering a second one', async () => {
    const t = setup();
    const q1 = t.make(t.wallet);
    q1.add(clear);
    const origWait = t.chain.waitTx.bind(t.chain);
    t.chain.waitTx = (hash) => (hash === 'tx2-wallet' ? hang() : origWait(hash));
    void q1.run();
    await until(() => t.storage.dump(KEY)[0]?.reveal?.txHash === 'tx2-wallet');

    // After the reload the tx is still in the mempool: not found yet, lands during the wait.
    t.chain.waitTx = origWait;
    t.chain.dropped.add('tx2-wallet');
    t.chain.landLater.add('tx2-wallet');
    t.chain.dryRunCode = ''; // a dry run now would wrongly say "not landed"
    const q2 = t.make(t.wallet);
    await q2.run();
    expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
    expect(q2.items()[0]!.verified).toEqual({ txHash: 'tx2-wallet', height: t.chain.txs.get('tx2-wallet')!.height });
  });

  it('reveals again after a reload only when a dry run proves the first reveal did not land', async () => {
    const t = setup();
    const q1 = t.make(t.wallet);
    q1.add(clear);
    t.wallet.failures = [undefined, () => hang()];
    void q1.run();
    await until(() => t.wallet.calls.length === 2);

    t.chain.dryRunCode = ''; // the commit is still pending: the reveal never landed
    t.wallet.failures = [];
    const q2 = t.make(t.wallet);
    await q2.run();
    expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Reveal']);
    expect(q2.items()[0]!.state).toBe('verified');
  });

  it('switches to the wallet fallback on a session error and tells the UI', async () => {
    const t = setup();
    t.session.failures = [undefined, new SessionError('session expired: expires_at=1, block_time=2')];
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.session.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
    expect(t.wallet.calls.map((c) => c.func)).toEqual(['Reveal']);
    expect(q.mode).toBe('wallet');
    const changed = t.log.find((l) => l.type === QUEUE_EVENTS.modeChanged);
    expect(changed?.detail).toMatchObject({ mode: 'wallet' });
    expect(String(changed?.detail.reason)).toContain('session expired');
    expect(q.items()[0]!.state).toBe('verified');
  });

  it('asks for sign-in when the session fails and there is no fallback', async () => {
    const t = setup({ fallback: false });
    t.session.failures = [new SessionError('unknown session')];
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.types()).toContain(QUEUE_EVENTS.needsSignin);
    expect(q.items()[0]!.state).toBe('committing');
    expect(t.chain.sent).toEqual([]);
  });

  it('waits for a signer before submitting', async () => {
    const t = setup();
    const q = t.make(null);
    q.add(clear);
    await q.run();
    expect(t.types()).toEqual([QUEUE_EVENTS.queued, QUEUE_EVENTS.needsSignin]);
    q.setSigner(t.session);
    await q.run();
    expect(q.items()[0]!.state).toBe('verified');
  });

  it('submits clears in order and ignores a duplicate', async () => {
    const t = setup();
    const q = t.make();
    q.add(clear);
    q.add(clear);
    q.add({ ...clear, roomID: 'gno.land/r/tbdev/torchbeat/rooms/leap', log: '1111' });
    await q.run();
    expect(q.items()).toHaveLength(2);
    expect(t.chain.sent.map((c) => `${c.func} ${c.args[0]!.split('/').pop()}`)).toEqual([
      'Commit cellar',
      'Reveal cellar',
      'Commit leap',
      'Reveal leap',
    ]);
  });

  it('parks an item on an unexpected error and moves on', async () => {
    const t = setup();
    t.chain.verifyFailures = [new TypeError('boom')];
    const q = t.make();
    q.add(clear);
    q.add({ ...clear, roomID: 'gno.land/r/tbdev/torchbeat/rooms/leap' });
    await q.run();
    expect(q.items()[0]).toMatchObject({ state: 'parked', reason: 'boom', retryable: true });
    expect(q.items()[1]!.state).toBe('verified');
  });

  it('fails a run whose room was hidden between Verify and Commit, and moves on', async () => {
    const t = setup();
    t.session.failures = [new TxError('hidden', true)];
    const q = t.make();
    q.add(clear);
    q.add({ ...clear, roomID: 'gno.land/r/tbdev/torchbeat/rooms/leap' });
    await q.run();
    expect(q.items()[0]).toMatchObject({ state: 'failed', reason: 'hidden', retryable: false });
    expect(q.items()[1]!.state).toBe('verified');
    const { reasonText } = await import('../ui/toasts');
    expect(reasonText(q.items()[0]!.reason)).toBe('This room is hidden.');
  });

  it('parks a cancelled wallet request and stops asking', async () => {
    const t = setup();
    const { WalletError } = await import('./adena');
    const q = t.make(t.wallet);
    t.wallet.failures = [new WalletError('cancelled', 4000, 'rejected')];
    q.add(clear);
    q.add({ ...clear, roomID: 'gno.land/r/tbdev/torchbeat/rooms/leap' });
    await q.run();
    expect(t.wallet.calls).toHaveLength(1);
    expect(q.items()[0]).toMatchObject({ state: 'parked', reason: 'cancelled', retryable: true });
    expect(q.items()[1]!.state).toBe('queued');
  });

  describe('a wallet call Adena reports as failed may have been broadcast (onyx-1, 2026-11-27)', () => {
    const rejectedAfterBroadcast = async () => {
      const { WalletError } = await import('./adena');
      return () => {
        throw new WalletError('cancelled', 4000, 'The transaction has been rejected by the user.');
      };
    };

    it('a Reveal that landed is settled from the chain on retry, never sent again', async () => {
      const t = setup();
      const q = t.make(t.wallet);
      q.add(clear);
      t.wallet.failures = [undefined, await rejectedAfterBroadcast()];
      await q.run();
      expect(q.items()[0]).toMatchObject({ state: 'parked', reason: 'cancelled' });
      expect(t.storage.dump(KEY)[0]!.reveal).toMatchObject({ via: 'wallet' }); // kept: the chain decides

      t.chain.dryRunCode = 'none'; // the commit is spent
      t.chain.progressResult = { best: LOG.length, damage: 0 }; // by this run
      q.retry(q.items()[0]!.id);
      await q.run();
      expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
      expect(q.items()[0]!.state).toBe('verified');
    });

    it('a Reveal that did not land is sent again on retry', async () => {
      const t = setup();
      const { WalletError } = await import('./adena');
      const q = t.make(t.wallet);
      q.add(clear);
      t.wallet.failures = [undefined, new WalletError('cancelled', 4000, 'rejected')];
      await q.run();
      t.chain.dryRunCode = ''; // the commit is still pending: nothing landed
      q.retry(q.items()[0]!.id);
      await q.run();
      expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Reveal']);
      expect(q.items()[0]!.state).toBe('verified');
    });

    it('a Commit that landed is adopted on retry from a dry run of the reveal, never sent again', async () => {
      const t = setup();
      const q = t.make(t.wallet);
      q.add(clear);
      q.add({ ...clear, roomID: 'gno.land/r/tbdev/torchbeat/rooms/leap' });
      t.wallet.failures = [await rejectedAfterBroadcast()];
      await q.run();
      expect(q.items()[0]).toMatchObject({ state: 'parked', reason: 'cancelled' });
      expect(q.items()[1]!.state).toBe('queued'); // its commit may be the pending one: nothing else commits over it

      t.chain.dryRunCode = null; // the realm's check on the fake's state: this item's commit is the pending one
      q.retry(q.items()[0]!.id);
      await q.run();
      expect(t.wallet.calls.map((c) => c.func).slice(0, 2)).toEqual(['Commit', 'Reveal']);
      expect(q.items()[0]!.state).toBe('verified');
    });

    it('a cancelled first Commit on an account with no public key on chain is sent again, not parked for good', async () => {
      const t = setup();
      const { WalletError } = await import('./adena');
      const q = t.make(t.wallet);
      q.add(clear);
      t.wallet.failures = [new WalletError('cancelled', 4000, 'rejected')];
      await q.run();
      expect(q.items()[0]).toMatchObject({ state: 'parked', reason: 'cancelled', commitSent: { via: 'wallet' } });

      // A never-used account: tm2's ante refuses even a simulation ("PubKey not found").
      t.chain.dryRunCode = null;
      t.chain.dryRunFailures = [new TxError('std.InvalidPubKeyError', false)];
      q.retry(q.items()[0]!.id);
      await q.run();
      expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Commit', 'Reveal']);
      expect(q.items()[0]!.state).toBe('verified');
    });

    it('does not adopt a cancelled Commit on "early": the realm says that before it compares hashes', async () => {
      const t = setup();
      const { WalletError } = await import('./adena');
      const q = t.make(t.wallet);
      q.add(clear);
      t.wallet.failures = [new WalletError('cancelled', 4000, 'rejected')];
      await q.run();

      // Another commit of the player's (another device) is in the newest block: a dry run now answers "early".
      t.chain.dryRunCode = null;
      t.chain.pendingCommit = { hash: 'f'.repeat(64), height: t.chain.h + 1 };
      q.retry(q.items()[0]!.id);
      await q.run();
      expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Commit', 'Reveal']);
      expect(q.items()[0]!.state).toBe('verified');
    });

    it('a Commit that did not land is sent again on retry', async () => {
      const t = setup();
      const { WalletError } = await import('./adena');
      const q = t.make(t.wallet);
      q.add(clear);
      t.wallet.failures = [new WalletError('cancelled', 4000, 'rejected')];
      await q.run();
      t.chain.dryRunCode = null; // the realm's check on the fake's state: no pending commit
      q.retry(q.items()[0]!.id);
      await q.run();
      expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Commit', 'Reveal']);
      expect(q.items()[0]!.state).toBe('verified');
    });
  });

  // ----- review fixes -----

  it('does not commit past an item parked with a live commit, and re-commits it fresh on retry', async () => {
    const t = setup();
    const q = t.make();
    q.add(clear);
    q.add({ ...clear, roomID: 'gno.land/r/tbdev/torchbeat/rooms/leap', log: '1111' });
    // A's commit lands, then the node goes away while we wait for the next block.
    t.session.failures = [() => void (t.chain.heightFailures = [1, 2, 3, 4, 5].map((i) => new NetError(`down ${i}`)))];
    await q.run();
    expect(q.items()[0]).toMatchObject({ state: 'parked', parkedFrom: 'committed', retryable: true });
    expect(q.items()[1]!.state).toBe('queued'); // B must not overwrite A's commit
    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit']);

    q.retry(q.items()[0]!.id);
    expect(q.items()[0]).toMatchObject({ state: 'committing' });
    await q.run();
    const names = t.chain.sent.map((c) => `${c.func} ${c.args[0]!.split('/').pop()}`);
    expect(names).toEqual(['Commit cellar', 'Commit cellar', 'Reveal cellar', 'Commit leap', 'Reveal leap']);
    expect(t.chain.sent[1]!.args[1]).not.toBe(t.chain.sent[0]!.args[1]); // fresh salt
    expect(q.items().map((i) => i.state)).toEqual(['verified', 'verified']);
  });

  it('settles a landed reveal on a later "none" instead of committing again', async () => {
    const t = setup();
    const q1 = t.make(t.wallet);
    q1.add(clear);
    t.wallet.failures = [undefined, () => hang()]; // reveal #1 approved, page dies before the hash comes back
    void q1.run();
    await until(() => t.wallet.calls.length === 2);

    // The dry run still sees the commit (reveal #1 is slow), so reveal #2 goes out and finds it consumed.
    t.chain.dryRunCode = '';
    t.chain.revealCodes = ['none'];
    t.chain.progressResult = { best: LOG.length, damage: 0 };
    t.wallet.failures = [];
    const q2 = t.make(t.wallet);
    await q2.run();
    expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Reveal']);
    expect(q2.items()[0]!.state).toBe('verified');
  });

  it('does not take a dry run "none" as landed when the chain has no such clear', async () => {
    const t = setup();
    const q1 = t.make(t.wallet);
    q1.add(clear);
    t.wallet.failures = [undefined, () => hang()];
    void q1.run();
    await until(() => t.wallet.calls.length === 2);
    t.chain.dryRunCode = 'none';
    t.chain.progressResult = null; // the commit was replaced elsewhere, not revealed
    t.wallet.failures = [];
    const q2 = t.make(t.wallet);
    await q2.run();
    expect(t.wallet.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Commit', 'Reveal']);
    expect(q2.items()[0]!.state).toBe('verified');
  });

  it('only processes the signer\'s own account', async () => {
    const t = setup();
    const qa = t.make();
    qa.add(clear);
    expect(() => qa.add({ ...clear, owner: 'g1lujz5k00qnp6upptqm98yqu28are7e8f7l2g59' })).toThrow(/owner/);
    // The wallet switched to another account: nothing is signed for the old one.
    qa.setSigner(new FakeSigner('session', t.chain, true, 'g1lujz5k00qnp6upptqm98yqu28are7e8f7l2g59'));
    await qa.run();
    expect(t.chain.sent).toEqual([]);
    expect(t.log.at(-1)).toMatchObject({ type: QUEUE_EVENTS.needsSignin, detail: { reason: 'account mismatch' } });
    // Each account has its own queue key.
    const { queueKey } = await import('./queue');
    const { NETWORKS } = await import('./config');
    expect(queueKey(NETWORKS.onyx, OWNER)).not.toBe(queueKey(NETWORKS.onyx, 'g1lujz5k00qnp6upptqm98yqu28are7e8f7l2g59'));
  });

  it('adopts a commit sent before a reload instead of sending another', async () => {
    const t = setup();
    const q1 = t.make();
    q1.add(clear);
    const origWait = t.chain.waitTx.bind(t.chain);
    t.chain.waitTx = (hash) => (hash === 'tx1-session' ? hang() : origWait(hash));
    void q1.run();
    await until(() => t.storage.dump(KEY)[0]?.commitSent?.txHash === 'tx1-session');
    t.chain.waitTx = origWait;
    const q2 = t.make();
    await q2.run();
    expect(t.session.calls.map((c) => c.func)).toEqual(['Commit', 'Reveal']);
    expect(q2.items()[0]!.commit!.txHash).toBe('tx1-session');
  });

  it('waits past the last known height before its first tx after a start', async () => {
    const t = setup();
    t.storage.setItem(`${KEY}/meta`, JSON.stringify({ lastIncluded: 150 }));
    const q = t.make();
    q.add(clear);
    await q.run();
    expect(t.chain.txs.get('tx1-session')!.height).toBeGreaterThan(151);
  });

  it('parks (retryable) when the chain stops making blocks for five minutes', async () => {
    const t = setup();
    const q = t.make();
    q.add(clear);
    t.session.failures = [() => void (t.chain.frozen = true)];
    await q.run();
    expect(q.items()[0]).toMatchObject({ state: 'parked', retryable: true, parkedFrom: 'committed' });
    expect(q.items()[0]!.reason).toMatch(/no new block/);
    expect(t.sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(5 * 60_000);
  });

  it('only takes rooms that are realm paths', () => {
    const q = setup().make();
    expect(() => q.add({ ...clear, roomID: 'gno.land/p/tbdev/torchbeat/sim' })).toThrow(/room/);
    expect(() => q.add({ ...clear, roomID: 'evil.land/r/x/y' })).toThrow(/room/);
    expect(q.add({ ...clear, roomID: 'gno.land/r/alice/rooms/crypt' }).state).toBe('queued');
  });

  it('keeps only the newest 50 verified items', async () => {
    const t = setup();
    const q = t.make();
    for (let i = 0; i < 53; i++) q.add({ ...clear, log: '1'.repeat(i + 1) });
    await q.run();
    const items = q.items();
    expect(items).toHaveLength(50);
    expect(items.every((i) => i.state === 'verified')).toBe(true);
    expect(items[0]!.log).toBe('1111');
  });

  // ----- round 2 -----

  /** A parks from `committing` after its Commit went out; B is queued behind it. */
  async function parkedAfterCommitSent() {
    const t = setup();
    const q = t.make();
    q.add(clear);
    q.add({ ...clear, roomID: 'gno.land/r/tbdev/torchbeat/rooms/leap', log: '1111' });
    const origWait = t.chain.waitTx.bind(t.chain);
    t.chain.waitTx = (hash) => (hash === 'tx1-session' ? Promise.reject(new TypeError('boom')) : origWait(hash));
    await q.run();
    t.chain.waitTx = origWait;
    return { t, q };
  }

  it('does not commit past an item parked after its Commit was sent', async () => {
    const { t, q } = await parkedAfterCommitSent();
    expect(q.items()[0]).toMatchObject({ state: 'parked', parkedFrom: 'committing', commitSent: { txHash: 'tx1-session' } });
    expect(q.items()[1]!.state).toBe('queued');
    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit']);
  });

  it('on retry adopts that Commit when nothing was committed since', async () => {
    const { t, q } = await parkedAfterCommitSent();
    q.retry(q.items()[0]!.id);
    await q.run();
    const names = t.chain.sent.map((c) => `${c.func} ${c.args[0]!.split('/').pop()}`);
    expect(names).toEqual(['Commit cellar', 'Reveal cellar', 'Commit leap', 'Reveal leap']);
    expect(q.items()[0]!.commit!.txHash).toBe('tx1-session');
  });

  it('on retry commits afresh when a later Commit may have replaced it', async () => {
    const { t, q } = await parkedAfterCommitSent();
    const sentAt = q.items()[0]!.commitSent!.sentAt;
    t.storage.setItem(`${KEY}/meta`, JSON.stringify({ lastIncluded: 0, lastCommitSentAt: sentAt + 5 }));
    q.retry(q.items()[0]!.id);
    expect(q.items()[0]).toMatchObject({ state: 'committing' });
    expect(q.items()[0]!.commitSent).toBeUndefined();
    await q.run();
    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit', 'Commit', 'Reveal', 'Commit', 'Reveal']);
    expect(t.chain.sent[1]!.args[1]).not.toBe(t.chain.sent[0]!.args[1]);
    expect(q.items().map((i) => i.state)).toEqual(['verified', 'verified']);
  });

  it('gives a retried item its one re-commit again', async () => {
    const t = setup();
    const q = t.make();
    q.add(clear);
    t.chain.revealCodes = ['expired'];
    // commit, reveal (expired), re-commit, then the second reveal breaks before broadcast
    t.session.failures = [undefined, undefined, undefined, new TypeError('boom')];
    await q.run();
    expect(q.items()[0]).toMatchObject({ state: 'parked', recommitted: true });
    q.retry(q.items()[0]!.id);
    expect(q.items()[0]!.recommitted).toBe(false);
    t.chain.revealCodes = ['expired'];
    await q.run();
    expect(t.chain.sent.map((c) => c.func)).toEqual(['Commit', 'Reveal', 'Commit', 'Reveal', 'Commit', 'Reveal']);
    expect(q.items()[0]!.state).toBe('verified');
  });
});
