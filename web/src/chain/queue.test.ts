import { describe, expect, it } from 'vitest';
import { NetError, SessionError, TxError } from './rpc';
import { QUEUE_EVENTS, SubmitQueue, type HubCall, type HubSigner, type QueueChain, type QueueItem, type SignMode, type TxOutcome } from './queue';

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
  verifyResult: { ok: true } | { ok: false; reason: string } = { ok: true };
  verifyFailures: Error[] = [];
  /** Outcome codes, in order, for reveals ('' = success). */
  revealCodes: string[] = [];
  txs = new Map<string, { call: HubCall; height: number; code: string }>();
  sent: HubCall[] = [];
  rebroadcasts: string[] = [];
  waitFailures: Error[] = [];
  dryRunCode = '';
  pendingCommit: string | null = null;

  async verify() {
    const e = this.verifyFailures.shift();
    if (e) throw e;
    return this.verifyResult;
  }
  async height() {
    return ++this.h;
  }
  /** Called by the fake signers: records the tx and decides its outcome. */
  land(call: HubCall, mode: SignMode): string {
    this.sent.push(call);
    const hash = `tx${this.sent.length}-${mode}`;
    let code = '';
    if (call.func === 'Commit') this.pendingCommit = call.args[1]!;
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
  async dryRunReveal() {
    return this.dryRunCode;
  }
}

class FakeSigner implements HubSigner {
  failures: Step[] = [];
  calls: HubCall[] = [];
  constructor(
    readonly mode: SignMode,
    private readonly chain: FakeChain,
    private readonly local = true,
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
  const session = new FakeSigner('session', chain);
  const wallet = new FakeSigner('wallet', chain, false);
  let salts = 0;
  const make = (signer: HubSigner | null = session) =>
    new SubmitQueue({
      chain,
      signer,
      fallback: opts.fallback === false ? undefined : () => wallet,
      storage,
      storageKey: KEY,
      events,
      sleep: async (ms) => void sleeps.push(ms),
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

    t.chain.dryRunCode = 'none'; // the commit is gone: the reveal landed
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
});
