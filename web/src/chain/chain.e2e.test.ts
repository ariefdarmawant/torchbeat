// End-to-end against a throwaway gnodev (run with `npm run e2e:chain`; skipped
// otherwise). Mirrors tools/e2e.sh: publishes the six launch rooms as devtest,
// then submits Cellar Door through the real SubmitQueue:
//   1. session mode: a funded throwaway master creates a native session by
//      signing /auth.m_create_session with its own key (no Adena), and the
//      queue's Verify, Commit and Reveal are session-signed;
//   2. a session that hits its spend limit makes the queue fall back to the
//      master key and announce the switch;
//   3. direct mode (the fallback analogue): a second master signs its own calls.
// Every key is generated here and lives only in this process.

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MsgCall, MsgRevokeSession, secp256k1PubKeyToAny } from '@gnolang/gno-js-client';
import { generateKeyPair } from '@gnolang/tm2-js-client';
import { ROOMS } from '../game/rooms';
import { requireHub, type ChainConfig } from './config';
import { QUEUE_EVENTS, SubmitQueue, hubChain, queueKey, type HubSigner, type QueueItem } from './queue';
import { Rpc } from './rpc';
import { KeyHubSigner, createSessionAny, dryRunCall, newSessionKey, sendSigned, sessionTerms, type SessionKey } from './session';
import { commitHash, randomSalt } from './commit';

const RUN = process.env.TB_E2E === '1';
const PORT = Number(process.env.TB_E2E_PORT ?? 36757);
const ROOT = resolve(__dirname, '../../..');
// PUBLIC TEST MNEMONIC, not a secret: gnodev's well-known default deployer
// ("devtest", g1jg8m...sqf5), premined only on throwaway dev chains and printed
// in gnodev's docs (docs/resources/gnodev.md). Never fund it anywhere real.
// tools/e2e.sh uses the same one.
const DEVTEST_MNEMONIC =
  'source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast';
const PUBLISH_ORDER = ['cellar', 'leap', 'waltz', 'gallery', 'gate', 'bridge'];

const cfg: ChainConfig = {
  network: 'local',
  chainId: 'dev',
  chainName: 'gnodev',
  rpcUrl: `http://127.0.0.1:${PORT}`,
  hubPath: 'gno.land/r/tbdev/torchbeat/v1',
  roomPrefix: 'gno.land/r/tbdev/torchbeat/rooms/',
  gnowebUrl: 'http://127.0.0.1:8888',
};
const rpc = new Rpc(cfg.rpcUrl);
const room = (slug: string) => ROOMS.find((r) => r.slug === slug)!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const s = createConnection({ port, host: '127.0.0.1' });
    s.on('connect', () => (s.destroy(), res(false)));
    s.on('error', () => res(true));
  });
}

async function nextBlock(): Promise<void> {
  const h = await rpc.height();
  while ((await rpc.height()) <= h) await sleep(200);
}

/** Signs and lands messages with a raw key; returns the tx outcome. */
async function land(privateKey: Uint8Array, msgs: Parameters<typeof sendSigned>[3], gas = 300_000_000n) {
  const hash = await sendSigned(rpc, cfg, privateKey, msgs, { gas_wanted: gas, gas_fee: `${gas / 1000n}ugnot` });
  const out = await rpc.waitTx(hash, { timeoutMs: 30_000, pollMs: 250 });
  await nextBlock(); // the next signature reads a sequence that includes this tx
  return { hash, ...out };
}

function queueFor(signer: HubSigner, fallback?: HubSigner) {
  const events = new EventTarget();
  const seen: { type: string; detail: Record<string, unknown> }[] = [];
  for (const t of Object.values(QUEUE_EVENTS)) events.addEventListener(t, (e) => seen.push({ type: t, detail: (e as CustomEvent).detail }));
  const q = new SubmitQueue({
    owner: signer.master,
    chain: hubChain(rpc, cfg, { txTimeoutMs: 30_000, pollMs: 250 }),
    signer,
    fallback: fallback ? () => fallback : undefined,
    storage: memStorage(),
    storageKey: queueKey(cfg, signer.master),
    events,
    pollMs: 250,
    lock: (fn) => fn(),
  });
  return { q, seen };
}

const qbool = async (expr: string) => (await rpc.qeval(requireHub(cfg), expr)).trim();

describe.skipIf(!RUN)('chain layer on gnodev', () => {
  let node: ChildProcess | null = null;
  let home = '';
  let nodeLog = '';
  let devtestKey: Uint8Array;
  let alice: SessionKey; // session mode master
  let bob: SessionKey; // direct mode master
  const gas: Record<string, number | undefined> = {};

  beforeAll(async () => {
    if (!(await portFree(PORT))) throw new Error(`port ${PORT} in use (set TB_E2E_PORT)`);
    devtestKey = (await generateKeyPair(DEVTEST_MNEMONIC, 0)).privateKey;
    alice = await newSessionKey();
    bob = await newSessionKey();
    home = mkdtempSync(join(tmpdir(), 'tb-e2e-'));
    const env = { ...process.env, GNOROOT: process.env.GNOROOT ?? `${process.env.HOME}/.gno/src`, PATH: `${process.env.PATH}:${process.env.HOME}/.gno/bin` };
    node = spawn(
      'gnodev',
      [
        'local', '-C', join(ROOT, 'gno'), '-home', home, '-no-web', '-no-watch',
        '-empty-blocks', '-empty-blocks-interval', '1',
        '-node-rpc-listener', `127.0.0.1:${PORT}`,
        '-add-account', `${alice.address}=10000000000ugnot`,
        '-add-account', `${bob.address}=10000000000ugnot`,
      ],
      { env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    node.stdout!.on('data', (d) => (nodeLog += d));
    node.stderr!.on('data', (d) => (nodeLog += d));
    for (let i = 0; i < 240 && !nodeLog.includes('node is ready'); i++) {
      if (node.exitCode !== null) throw new Error(`gnodev exited:\n${nodeLog}`);
      await sleep(250);
    }
    if (!nodeLog.includes('node is ready')) throw new Error(`gnodev not ready:\n${nodeLog}`);

    for (const slug of PUBLISH_ORDER) {
      const msg = MsgCall.encode({ caller: 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5', send: '', max_deposit: '', pkg_path: `${cfg.roomPrefix}${slug}`, func: 'Publish', args: [] }).finish();
      const out = await land(devtestKey, [{ type_url: '/vm.m_call', value: msg }]);
      expect(out.error, `publish ${slug}`).toBeUndefined();
    }
    expect((await rpc.qevalString(requireHub(cfg), 'World()')).match(/"id"/g)).toHaveLength(6);
  }, 240_000);

  afterAll(async () => {
    if (node && node.exitCode === null) {
      node.kill('SIGTERM');
      for (let i = 0; i < 20 && node.exitCode === null; i++) await sleep(250);
      if (node.exitCode === null) node.kill('SIGKILL');
    }
    if (home) rmSync(home, { recursive: true, force: true });
    if (RUN) console.log('GAS', JSON.stringify(gas));
  });

  it('session mode: session-signed Commit and Reveal through the queue clear Cellar Door as the master', async () => {
    const sess = await newSessionKey();
    const created = await land(alice.privateKey, [createSessionAny(alice.address, sess.publicKey, sessionTerms(cfg))], 10_000_000n);
    expect(created.error).toBeUndefined();
    gas.createSession = created.gasUsed;
    await nextBlock();
    const before = await rpc.session(alice.address, sess.address);
    expect(before).toMatchObject({ allowPaths: [`vm/exec:${cfg.hubPath}`], spendLimit: '50000000ugnot', sequence: '0' });

    const signer = new KeyHubSigner({ rpc, cfg, master: alice.address, privateKey: sess.privateKey, session: true });
    const { q, seen } = queueFor(signer);
    const cellar = room('cellar');
    q.add({ roomID: cellar.id, log: cellar.proof, relic: 0, owner: alice.address });
    await q.run();

    const [item] = q.items() as [QueueItem];
    expect(item.state, item.reason).toBe('verified');
    expect(seen.map((s) => s.type)).toEqual([QUEUE_EVENTS.queued, QUEUE_EVENTS.committed, QUEUE_EVENTS.verified]);
    expect(item.verified!.height).toBeGreaterThan(item.commit!.height);

    // The realm saw the master as the caller.
    expect(await qbool(`HasCleared(address("${alice.address}"), "${cellar.id}")`)).toBe('(true bool)');
    // The session signed both txs and paid for them out of its allowance.
    const after = (await rpc.session(alice.address, sess.address))!;
    expect(after.sequence).toBe('2');
    expect(after.spendUsed).toMatch(/^\d+ugnot$/);
    expect(Number.parseInt(after.spendUsed)).toBeGreaterThan(0);

    const commitTx = await rpc.getTx(item.commit!.txHash);
    const revealTx = await rpc.getTx(item.verified!.txHash!);
    gas.commit = commitTx?.gasUsed;
    gas.reveal = revealTx?.gasUsed;
    gas.sessionSpendUsed = Number.parseInt(after.spendUsed);
    // The player's record holds the run: what confirms a reveal whose result was lost.
    expect(await hubChain(rpc, cfg).progress(alice.address, cellar.id)).toEqual({ best: cellar.proof.length, damage: 0 });
    expect(await hubChain(rpc, cfg).progress(alice.address, room('leap').id)).toBeNull();
    // A consumed commit dry-runs as "none": how a lost wallet reveal is settled.
    expect(await dryRunCall(rpc, cfg, alice.address, { func: 'Reveal', args: [cellar.id, cellar.proof, '0', item.salt] })).toBe('none');
  }, 120_000);

  it('a session over its spend limit falls back to the next signer and says so', async () => {
    const tiny = await newSessionKey();
    const terms = { ...sessionTerms(cfg), spendLimit: '1000ugnot' };
    expect((await land(alice.privateKey, [createSessionAny(alice.address, tiny.publicKey, terms)], 10_000_000n)).error).toBeUndefined();
    await nextBlock();

    const session = new KeyHubSigner({ rpc, cfg, master: alice.address, privateKey: tiny.privateKey, session: true });
    const direct = new KeyHubSigner({ rpc, cfg, master: alice.address, privateKey: alice.privateKey, session: false });
    const { q, seen } = queueFor(session, direct);
    const leap = room('leap'); // adjacent to Cellar Door, which alice cleared above
    q.add({ roomID: leap.id, log: leap.proof, relic: 0, owner: alice.address });
    await q.run();

    const changed = seen.find((s) => s.type === QUEUE_EVENTS.modeChanged);
    expect(changed?.detail.mode).toBe('direct');
    expect(String(changed?.detail.reason)).toMatch(/spend limit/);
    expect(q.items()[0]!.state).toBe('verified');
    expect(await qbool(`HasCleared(address("${alice.address}"), "${leap.id}")`)).toBe('(true bool)');

    // Revoked sessions are reported as session errors too.
    const revoke = MsgRevokeSession.encode({ creator: alice.address, session_key: secp256k1PubKeyToAny(tiny.publicKey) }).finish();
    expect((await land(alice.privateKey, [{ type_url: '/auth.m_revoke_session', value: revoke }], 10_000_000n)).error).toBeUndefined();
    await expect(session.send({ func: 'Commit', args: [leap.id, '0'.repeat(64)] })).rejects.toMatchObject({ name: 'SessionError' });
  }, 120_000);

  it('direct mode: the same flow signed by the master key clears Cellar Door', async () => {
    const signer = new KeyHubSigner({ rpc, cfg, master: bob.address, privateKey: bob.privateKey, session: false });
    const { q, seen } = queueFor(signer);
    const cellar = room('cellar');
    q.add({ roomID: cellar.id, log: cellar.proof, relic: 0, owner: bob.address });
    await q.run();
    expect(q.items()[0]!.state, q.items()[0]!.reason).toBe('verified');
    expect(seen.map((s) => s.type)).toEqual([QUEUE_EVENTS.queued, QUEUE_EVENTS.committed, QUEUE_EVENTS.verified]);
    expect(await qbool(`HasCleared(address("${bob.address}"), "${cellar.id}")`)).toBe('(true bool)');

    // A dry run needs no key: a pending commit reads '' for the right salt and "mismatch" for a wrong one.
    const salt = randomSalt();
    const h = await commitHash(bob.address, cellar.id, 0, cellar.proof, salt);
    const { hash } = await signer.send({ func: 'Commit', args: [cellar.id, h] });
    await rpc.waitTx(hash, { timeoutMs: 30_000, pollMs: 250 });
    await nextBlock();
    const reveal = (s: string) => dryRunCall(rpc, cfg, bob.address, { func: 'Reveal', args: [cellar.id, cellar.proof, '0', s] });
    expect(await reveal(salt)).toBe('');
    expect(await reveal(randomSalt())).toBe('mismatch');
  }, 120_000);

  it('a run that fails Verify is never submitted', async () => {
    const signer = new KeyHubSigner({ rpc, cfg, master: bob.address, privateKey: bob.privateKey, session: false });
    const seqBefore = (await rpc.account(bob.address))!.sequence;
    const { q } = queueFor(signer);
    q.add({ roomID: room('cellar').id, log: '2222', relic: 0, owner: bob.address });
    await q.run();
    expect(q.items()[0]).toMatchObject({ state: 'failed', retryable: false });
    expect(q.items()[0]!.reason).toMatch(/^run:/);
    expect((await rpc.account(bob.address))!.sequence).toBe(seqBefore);
  }, 60_000);
});
