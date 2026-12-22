// End-to-end against a throwaway gnodev (run with `npm run e2e:chain`; skipped
// otherwise). Mirrors tools/e2e.sh: publishes the six launch rooms as devtest,
// then submits Cellar Door through the real SubmitQueue:
//   1. session mode: a funded throwaway master creates a native session by
//      signing /auth.m_create_session with its own key (no Adena), and the
//      queue's Verify, Commit and Reveal are session-signed;
//   2. a session that hits its spend limit makes the queue fall back to the
//      master key and announce the switch;
//   3. direct mode (the fallback analogue): a second master signs its own calls;
//   4. one session covering the hub, the descent and the Tavern sends a Daily
//      Descent attempt floor by floor through the real DescentSubmitter (3
//      floors, then the rest of the 10) and posts to the Tavern, while a
//      hub-only session is refused by the descent;
//   5. the Adena paths (sign-in, renewal with a revoke, approve-each-save
//      wallet mode, a namereg Register, sign-out) through a stand-in that signs
//      each DoContract request with the gas and fee it carries, as Adena
//      v1.22.5 does for session messages (its defaults when there are none:
//      2,000,000,000 gas for 100000ugnot, under the 1ugnot/1000gas price gnodev
//      and Onyx enforce), so a request without a fee that meets the live price
//      is refused here as Onyx refused it;
//   6. Adena answering a failure for a tx it broadcast (TRANSACTION_REJECTED, as on onyx-1 2026-11-27, and a
//      network timeout): renewals and a name claim end as successes from the chain's own state, a real rejection
//      stays cancelled, and a key whose create landed after the client stopped looking is revoked at the next renewal
//      while another device's key is left alone.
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
import { AdenaHubSigner, type AdenaApi } from './adena';
import { requireHub, type ChainConfig } from './config';
import { adenaMessageAny } from './fee';
import { claimName, registerPrice, registeredName } from './names';
import { QUEUE_EVENTS, SubmitQueue, hubChain, queueKey, type HubSigner, type QueueItem } from './queue';
import { Rpc, TxError, base64ToBytes } from './rpc';
import {
  KeyHubSigner,
  SESSION_CREATE_GAS,
  SessionStore,
  createSessionAny,
  createSessionWithAdena,
  dryRunCall,
  newSessionKey,
  sendSigned,
  sessionTerms,
  signOut,
  type SessionKey,
} from './session';
import { commitHash, randomSalt } from './commit';
import { DescentReader } from './descent';
import { DescentSubmitter, descentChain, type SubmitState } from './descentq';
import { sessionCovers, sessionPaths } from './session';
import { tavernFeed } from './tavern';
import type { HubCall, Signed } from './queue';
import { DescentRun, descentRules } from '../game/descent';
import { descentFloor, replay } from '../game/simbridge';
import { loadNodeSim } from '../test/nodesim';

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
  descentPath: 'gno.land/r/tbdev/torchbeat/descent',
  tavernPath: 'gno.land/r/tbother/tavern/v2',
  faucetUrl: null,
};
const rpc = new Rpc(cfg.rpcUrl);
const room = (slug: string) => ROOMS.find((r) => r.slug === slug)!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

/** Adena v1.22.5's fee when a DoContract request names none (createDocument's DEFAULT_GAS_WANTED and DEFAULT_GAS_FEE). */
const ADENA_DEFAULT = { gasWanted: 2_000_000_000, gasFee: 100_000 };

type DoContractRequest = Parameters<AdenaApi['DoContract']>[0] & { gasWanted?: number; gasFee?: number };

/**
 * A stand-in for window.adena that approves every request and signs it with `key`, with the request's gas and fee
 * (Adena's defaults when it has none), and answers a CheckTx refusal as Adena does (TRANSACTION_FAILED).
 */
function adenaLike(key: SessionKey) {
  const sent: { request: DoContractRequest; hash?: string }[] = [];
  const adena = {
    DoContract: async (request: DoContractRequest) => {
      const entry: (typeof sent)[number] = { request };
      sent.push(entry);
      const fee = { gas_wanted: BigInt(request.gasWanted || ADENA_DEFAULT.gasWanted), gas_fee: `${request.gasFee || ADENA_DEFAULT.gasFee}ugnot` };
      try {
        entry.hash = await sendSigned(rpc, cfg, key.privateKey, request.messages.map(adenaMessageAny), fee);
      } catch (e) {
        if (!(e instanceof TxError)) throw e;
        return { code: 4001, status: 'failure', type: 'TRANSACTION_FAILED', message: e.log, data: { error: `${e.code.replace(/^std\./, '')}: refused`, log: e.log } };
      }
      const hex = Array.from(base64ToBytes(entry.hash), (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
      return { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: hex } };
    },
  } as unknown as AdenaApi;
  return { adena, sent };
}

/**
 * What a scripted Adena does with one request: `ok` signs and broadcasts it and answers success; `landThenReject`
 * and `landThenTimeout` broadcast it and then answer TRANSACTION_REJECTED or NETWORK_TIMEOUT (Adena v1.22.5 answered
 * TRANSACTION_REJECTED for a tx it broadcast on onyx-1, 2026-11-27); `reject` broadcasts nothing and answers
 * TRANSACTION_REJECTED (the player said no); `holdThenReject` answers TRANSACTION_REJECTED and keeps the request,
 * for the test to land later (a tx that lands after the client stopped looking).
 */
type AdenaStep = 'ok' | 'landThenReject' | 'landThenTimeout' | 'reject' | 'holdThenReject';

function scriptedAdena(key: SessionKey) {
  const sent: { request: DoContractRequest; step: AdenaStep; hash?: string }[] = [];
  const script: AdenaStep[] = [];
  const REJECTED = { code: 4000, status: 'failure', type: 'TRANSACTION_REJECTED', message: 'The transaction has been rejected by the user.', data: {} };
  const land = (request: DoContractRequest) =>
    sendSigned(rpc, cfg, key.privateKey, request.messages.map(adenaMessageAny), { gas_wanted: BigInt(request.gasWanted!), gas_fee: `${request.gasFee}ugnot` });
  const adena = {
    DoContract: async (request: DoContractRequest) => {
      const step = script.shift() ?? 'ok';
      const entry: (typeof sent)[number] = { request, step };
      sent.push(entry);
      if (step === 'reject' || step === 'holdThenReject') return REJECTED;
      entry.hash = await land(request);
      if (step === 'landThenReject') return REJECTED;
      if (step === 'landThenTimeout') return { code: 4001, status: 'failure', type: 'NETWORK_TIMEOUT', message: 'timeout', data: {} };
      const hex = Array.from(base64ToBytes(entry.hash), (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
      return { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: hex } };
    },
  } as unknown as AdenaApi;
  return { adena, sent, script, landRequest: land };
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
  let carol: SessionKey; // Adena paths, from her first tx (no public key on chain)
  let dave: SessionKey; // Adena reporting failures for txs it broadcast
  const gas: Record<string, unknown> = {};

  beforeAll(async () => {
    if (!(await portFree(PORT))) throw new Error(`port ${PORT} in use (set TB_E2E_PORT)`);
    devtestKey = (await generateKeyPair(DEVTEST_MNEMONIC, 0)).privateKey;
    alice = await newSessionKey();
    bob = await newSessionKey();
    carol = await newSessionKey();
    dave = await newSessionKey();
    home = mkdtempSync(join(tmpdir(), 'tb-e2e-'));
    const env = { ...process.env, GNOROOT: process.env.GNOROOT ?? `${process.env.HOME}/.gno/src`, PATH: `${process.env.PATH}:${process.env.HOME}/.gno/bin` };
    node = spawn(
      'gnodev',
      [
        'local', '-C', join(ROOT, 'gno'), '-home', home, '-no-web', '-no-watch',
        '-empty-blocks', '-empty-blocks-interval', '1',
        '-node-rpc-listener', `127.0.0.1:${PORT}`,
        '-paths', 'gno.land/r/sys/namereg/v0',
        '-add-account', `${alice.address}=10000000000ugnot`,
        '-add-account', `${bob.address}=10000000000ugnot`,
        '-add-account', `${carol.address}=10000000000ugnot`,
        '-add-account', `${dave.address}=10000000000ugnot`,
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
    // One play key for the hub, the descent and the Tavern.
    expect(before).toMatchObject({ allowPaths: sessionPaths(cfg), spendLimit: '50000000ugnot', sequence: '0' });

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

  it('a session covering hub, descent and tavern sends a descent attempt floor by floor and posts to the tavern', async () => {
    // A play key from before the descent: the descent refuses it (the client offers to sign once more).
    const old = await newSessionKey();
    const hubOnly = { ...sessionTerms(cfg), allowPaths: [`vm/exec:${cfg.hubPath}`] };
    expect((await land(alice.privateKey, [createSessionAny(alice.address, old.publicKey, hubOnly)], 10_000_000n)).error).toBeUndefined();
    const oldSigner = new KeyHubSigner({ rpc, cfg, master: alice.address, privateKey: old.privateKey, session: true, allowPaths: hubOnly.allowPaths });
    expect(sessionCovers(cfg, oldSigner.allowPaths)).toBe(false);
    await expect(oldSigner.send({ pkg: cfg.descentPath!, func: 'Start', args: [] })).rejects.toMatchObject({ name: 'SessionError' });

    // One signature for all three realms, revoking the play key it replaces in the same tx (as the client asks Adena).
    const sess = await newSessionKey();
    const revokeOld = { type_url: '/auth.m_revoke_session', value: MsgRevokeSession.encode({ creator: alice.address, session_key: secp256k1PubKeyToAny(old.publicKey) }).finish() };
    const renewed = await land(alice.privateKey, [createSessionAny(alice.address, sess.publicKey, sessionTerms(cfg)), revokeOld], 10_000_000n);
    expect(renewed.error).toBeUndefined();
    gas.renewWithRevoke = renewed.gasUsed;
    await nextBlock();
    expect(await rpc.session(alice.address, old.address)).toBeNull();
    const onChain = (await rpc.session(alice.address, sess.address))!;
    expect(onChain.allowPaths).toEqual(sessionPaths(cfg));
    expect(sessionCovers(cfg, onChain.allowPaths)).toBe(true);
    const key = new KeyHubSigner({ rpc, cfg, master: alice.address, privateKey: sess.privateKey, session: true, allowPaths: onChain.allowPaths });
    // Every tx the submitter sends, for gas per call.
    const sent: { func: string; hash: string }[] = [];
    const signer: HubSigner = {
      mode: key.mode,
      master: key.master,
      send: async (call: HubCall, onSigned?: (s: Signed) => void) => {
        const r = await key.send(call, onSigned);
        sent.push({ func: call.func, hash: r.hash });
        return r;
      },
    };

    // The day's ten floors cleared locally with their witness routes, through the same DescentRun the game uses.
    const sim = await loadNodeSim();
    const reader = new DescentReader(rpc, cfg);
    const day = await reader.today();
    const run = new DescentRun(day, 1, descentRules(sim));
    for (let n = 1; n <= 10; n++) {
      const f = descentFloor(sim, day, n);
      expect(run.next(f.witness, replay(sim, f, run.relic, f.witness, run.hp), f), `floor ${n}`).toBe(n === 10 ? 'done' : 'next');
    }

    const submitter = new DescentSubmitter({
      owner: alice.address,
      pkg: cfg.descentPath!,
      chain: descentChain(rpc, reader, { txTimeoutMs: 30_000, pollMs: 250 }),
      signer,
      storage: { ...memStorage(), removeItem: () => undefined },
      storageKey: `torchbeat/descentq/v1/dev/${alice.address}`,
      pollMs: 250,
      lock: (fn) => fn(),
      rules: descentRules(sim),
    });
    const spentBefore = Number.parseInt((await rpc.session(alice.address, sess.address))!.spendUsed) || 0;
    const h0 = await rpc.height();
    const t0 = Date.now();
    const three: SubmitState = await submitter.submitAttempt({ day, attempt: 1, id: run.id, ended: false, clears: run.clears.slice(0, 3) });
    expect(three, three.reason).toMatchObject({ status: 'caught-up', onChain: 3 });
    const attempt3 = (await reader.attempt(alice.address))!;
    expect(attempt3).toMatchObject({ day, floors: 3, beats: run.clears.slice(0, 3).reduce((t, c) => t + c.beats, 0), pending: null });
    expect(await reader.dayBest(alice.address, day)).toMatchObject({ floors: 3 });

    // The same attempt, all ten floors: it carries on from floor 4 on the same chain attempt.
    const all = await submitter.submitAttempt({ day, attempt: 1, id: run.id, ended: true, clears: run.clears });
    expect(all, all.reason).toMatchObject({ status: 'done', onChain: 10 });
    const seconds = (Date.now() - t0) / 1000;
    const blocks = (await rpc.height()) - h0;
    expect(await reader.attempt(alice.address)).toMatchObject({ day, attempt: attempt3.attempt, floors: 10, ended: 'cleared', beats: run.beats, damage: run.damage });
    expect(sent.filter((x) => x.func === 'Start')).toHaveLength(1);
    expect(sent.filter((x) => x.func === 'Reveal')).toHaveLength(10);
    // Handing it over again sends nothing: the chain holds it.
    expect(await submitter.submitAttempt({ day, attempt: 1, id: run.id, ended: true, clears: run.clears })).toMatchObject({ status: 'done' });
    expect(sent).toHaveLength(21);

    // The chain's floor best is the ghost and the dare.
    await reader.prefetchFloorBest(day, 1);
    expect(reader.cachedFloorBest(day, 1)).toMatchObject({ owner: alice.address, log: run.clears[0]!.log, beats: run.clears[0]!.beats, relic: 0, hp: 3 });

    const used: Record<string, number[]> = {};
    for (const x of sent) (used[x.func] ??= []).push((await rpc.getTx(x.hash))!.gasUsed!);
    const spent = Number.parseInt((await rpc.session(alice.address, sess.address))!.spendUsed) - spentBefore;
    gas.descent = { blocks, seconds, spentUgnot: spent, gas: used };

    // The Tavern: a post, read back by the feed; a second one inside the cooldown is a friendly wait.
    const posts: string[] = [];
    const feed = tavernFeed(rpc, cfg, { signer: () => signer, onPosts: (b) => posts.push(...b.posts.map((p) => `${p.author}:${p.msg}`)) })!;
    expect(await feed.post('Ten floors down, who is next?')).toEqual({ ok: true });
    gas.tavernPost = (await rpc.getTx(sent.at(-1)!.hash))!.gasUsed;
    expect(posts).toContain(`${alice.address}:Ten floors down, who is next?`);
    expect(await feed.post('Again!')).toMatchObject({ ok: false, reason: 'slow-down' });
    expect(await feed.poll()).toEqual([]);
    // How this node lets the feed follow blocks.
    feed.start();
    await sleep(3000);
    gas.tavernFollow = feed.mode;
    feed.stop();
  }, 300_000);

  it('tm2 keeps expired play keys toward the 16-session cap; revoke-then-create still renews at the cap', async () => {
    const createAny = (k: SessionKey, expiresAt?: number) =>
      createSessionAny(bob.address, k.publicKey, { ...sessionTerms(cfg), ...(expiresAt ? { expiresAt } : {}) });
    const revokeAny = (k: SessionKey) => ({
      type_url: '/auth.m_revoke_session',
      value: MsgRevokeSession.encode({ creator: bob.address, session_key: secp256k1PubKeyToAny(k.publicKey) }).finish(),
    });
    /** The tx's failure (CheckTx or DeliverTx), or '' when it landed cleanly. */
    const attempt = async (msgs: Parameters<typeof sendSigned>[3]) => {
      try {
        const out = await land(bob.privateKey, msgs, 60_000_000n);
        return out.error ? `${out.error.message} ${(out.error as { log?: string }).log ?? ''}` : '';
      } catch (e) {
        return `${(e as Error).message} ${(e as { log?: string }).log ?? ''}`;
      }
    };
    const keys = await Promise.all(Array.from({ length: 16 }, () => newSessionKey()));
    const soon = Math.floor(Date.now() / 1000) + 4;
    expect(await attempt(keys.map((k, i) => createAny(k, i === 0 ? soon : undefined)))).toBe('');
    while (Date.now() / 1000 < soon + 2) await sleep(500);
    await nextBlock();
    // Expired, and still there: tm2 does not prune it, so it still counts.
    const expired = (await rpc.session(bob.address, keys[0]!.address))!;
    expect(expired.expiresAt).toBeLessThan(Date.now() / 1000);
    const fresh = await newSessionKey();
    expect(await attempt([createAny(fresh)])).toMatch(/too many sessions/);
    // Create first fails at the cap; revoke first (what the client sends) renews.
    expect(await attempt([createAny(fresh), revokeAny(keys[0]!)])).toMatch(/too many sessions/);
    expect(await attempt([revokeAny(keys[0]!), createAny(fresh)])).toBe('');
    expect(await rpc.session(bob.address, keys[0]!.address)).toBeNull();
    expect(await rpc.session(bob.address, fresh.address)).not.toBeNull();
  }, 120_000);

  it('the chain, not Adena\'s answer, decides: a renewal or claim Adena reports as failed but broadcast is a success', async () => {
    const { adena, sent, script, landRequest } = scriptedAdena(dave);
    const store = new SessionStore(memStorage(), cfg.chainId);
    const wait = { pollMs: 250, timeoutMs: 30_000 };
    const listed = async () => (await rpc.sessions(dave.address)).map((x) => x.address).sort();
    const creates = () => sent.filter((x) => x.request.messages.some((m) => m.type === '/auth.m_create_session')).length;

    // Sign-in.
    await createSessionWithAdena(adena, rpc, cfg, dave.address, store, wait);
    const k1 = store.get(dave.address)!.address;
    expect(await listed()).toEqual([k1]);

    // Renewal: Adena broadcasts the revoke + create, then answers TRANSACTION_REJECTED (the onyx-1 incident).
    script.push('landThenReject');
    await createSessionWithAdena(adena, rpc, cfg, dave.address, store, wait);
    expect(sent).toHaveLength(2); // no create-only second request
    expect(sent[1]!.request.messages.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_create_session']);
    const k2 = store.get(dave.address)!;
    expect(k2).toMatchObject({ status: 'active' });
    expect(await listed()).toEqual([k2.address]); // one live key: the new one, the old one revoked
    await nextBlock();

    // The same with a network error after the broadcast.
    script.push('landThenTimeout');
    await createSessionWithAdena(adena, rpc, cfg, dave.address, store, wait);
    expect(sent).toHaveLength(3);
    const k3 = store.get(dave.address)!.address;
    expect(await listed()).toEqual([k3]);
    await nextBlock();

    // A renewal the player really rejected (nothing broadcast) is still cancelled, and the old key still signs.
    script.push('reject');
    await expect(createSessionWithAdena(adena, rpc, cfg, dave.address, store, wait)).rejects.toMatchObject({ kind: 'cancelled' });
    expect(sent).toHaveLength(4);
    expect(store.get(dave.address)).toMatchObject({ address: k3, status: 'active' });
    expect(await listed()).toEqual([k3]);

    // An orphan: Adena says rejected, the client stops looking, and the create lands afterwards (here: its create
    // alone, while the play key stays). Another device's key on the same account must be left alone.
    script.push('holdThenReject');
    await expect(createSessionWithAdena(adena, rpc, cfg, dave.address, store, wait)).rejects.toMatchObject({ kind: 'cancelled' });
    const held = sent.at(-1)!.request;
    const createOnly = { ...held, messages: held.messages.filter((m) => m.type === '/auth.m_create_session') };
    const late = await landRequest(createOnly);
    expect((await rpc.waitTx(late, wait)).error).toBeUndefined();
    await nextBlock();
    const otherDevice = await newSessionKey();
    expect((await land(dave.privateKey, [createSessionAny(dave.address, otherDevice.publicKey, sessionTerms(cfg))], 10_000_000n)).error).toBeUndefined();
    const orphan = (await listed()).filter((a) => a !== k3 && a !== otherDevice.address);
    expect(orphan).toHaveLength(1);
    expect(store.get(dave.address)!.unconfirmed!.map((u) => u.address)).toContain(orphan[0]);

    // The next renewal revokes the old key and the orphan with the create; the other device's key stays.
    const before = creates();
    await createSessionWithAdena(adena, rpc, cfg, dave.address, store, wait);
    expect(creates()).toBe(before + 1);
    expect(sent.at(-1)!.request.messages.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_revoke_session', '/auth.m_create_session']);
    const k5 = store.get(dave.address)!.address;
    expect(await listed()).toEqual([k5, otherDevice.address].sort());
    // Kept aside: only the key from the rejected renewal, which never landed (dropped after UNCONFIRMED_KEEP_S).
    expect(store.get(dave.address)!.unconfirmed?.map((u) => u.address) ?? []).not.toContain(orphan[0]);
    await nextBlock();

    // A name claim the player really rejected stays cancelled (dave has no name yet, so the registry cannot
    // make it look claimed).
    const deps = { adena, rpc, caller: dave.address, price: () => registerPrice(rpc), waitTx: (h: string) => rpc.waitTx(h, wait), nameOf: (a: string) => registeredName(rpc, a), height: () => rpc.height(), pollMs: 250 };
    script.push('reject');
    await expect(claimName(deps, 'nym-daveother001')).rejects.toMatchObject({ kind: 'cancelled' });
    expect(await registeredName(rpc, dave.address)).toBeNull();
    // And one Adena reports as rejected but broadcast is reported as claimed.
    script.push('landThenReject');
    await claimName(deps, 'nym-daveland001');
    expect(await registeredName(rpc, dave.address)).toBe('nym-daveland001');
  }, 180_000);

  it('Adena paths: every request carries gas and a fee that meets the live price, and lands', async () => {
    const { adena, sent } = adenaLike(carol);
    const store = new SessionStore(memStorage(), cfg.chainId);
    const wait = { pollMs: 250, timeoutMs: 30_000 };
    const used: Record<string, number> = {};
    /** Request i landed cleanly, within the gas it asked. */
    const landed = async (label: string, i: number) => {
      const s = sent[i]!;
      expect(s.hash, `${label} was refused`).toBeDefined();
      const out = await rpc.waitTx(s.hash!, wait);
      expect(out.error, label).toBeUndefined();
      expect(s.request.gasWanted, label).toBeGreaterThanOrEqual(out.gasUsed!);
      used[label] = out.gasUsed!;
      await nextBlock();
    };
    expect(await rpc.account(carol.address)).toMatchObject({ hasPubKey: false });

    // Sign-in, as her first tx: no public key on chain to simulate with, so the create budget.
    await createSessionWithAdena(adena, rpc, cfg, carol.address, store, wait);
    expect(sent[0]!.request).toMatchObject({ gasWanted: SESSION_CREATE_GAS });
    expect(sent).toHaveLength(1);
    await landed('createSession', 0);
    const first = store.get(carol.address)!.address;
    expect(await rpc.session(carol.address, first)).not.toBeNull();

    // Renewal: the revoke and the create in one request, simulated now that her key is on chain.
    await createSessionWithAdena(adena, rpc, cfg, carol.address, store, wait);
    expect(sent[1]!.request.messages.map((m) => m.type)).toEqual(['/auth.m_revoke_session', '/auth.m_create_session']);
    expect(sent).toHaveLength(2);
    await landed('renewWithRevoke', 1);
    expect(await rpc.session(carol.address, first)).toBeNull();
    expect(await rpc.session(carol.address, store.get(carol.address)!.address)).not.toBeNull();

    // Approve each save: Commit and Reveal through Adena clear Cellar Door.
    const { q } = queueFor(new AdenaHubSigner(adena, rpc, cfg, carol.address));
    const cellar = room('cellar');
    q.add({ roomID: cellar.id, log: cellar.proof, relic: 0, owner: carol.address });
    await q.run();
    expect(q.items()[0]!.state, q.items()[0]!.reason).toBe('verified');
    expect(sent.slice(2).map((s) => s.request.messages[0]!.value.func)).toEqual(['Commit', 'Reveal']);
    await landed('walletCommit', 2);
    await landed('walletReveal', 3);
    expect(sent).toHaveLength(4);

    // Claim a name in namereg.
    const n = sent.length;
    await claimName({ adena, rpc, caller: carol.address, price: () => registerPrice(rpc), waitTx: (h) => rpc.waitTx(h, wait), nameOf: (a) => registeredName(rpc, a), height: () => rpc.height(), pollMs: 250 }, 'nym-carolfee001');
    expect(sent).toHaveLength(n + 1);
    await landed('register', n);

    // Sign-out revokes the play key.
    const m = sent.length;
    expect(await signOut(adena, rpc, store, carol.address, null, wait)).toBe('revoked');
    expect(sent).toHaveLength(m + 1);
    await landed('signOutRevoke', m);

    const price = await rpc.gasPrice();
    expect(price.amount).toBeGreaterThan(0n); // gnodev prices gas, so a request without a fee is refused here
    for (const s of sent) {
      expect(BigInt(s.request.gasFee!) * price.gas, JSON.stringify(s.request.messages.map((x) => x.type))).toBeGreaterThanOrEqual(BigInt(s.request.gasWanted!) * price.amount);
    }
    gas.adena = { used, asked: sent.map((s) => s.request.gasWanted) };
  }, 180_000);
});
