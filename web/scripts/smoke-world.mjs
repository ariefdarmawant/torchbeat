// World smoke against a throwaway gnodev: publishes the six launch rooms, builds
// the client for the `local` preset with a fresh dev key (TB_DEV_MNEMONIC, a
// key generated here and premined only on this node), and drives system Chrome:
//
//   1. the World screen lists the 6 rooms from the chain (Leap and Gallery locked)
//   2. Cellar Door is played as a guest, saved with the dev key through
//      "Claim your 1 clear", and the tray reaches VERIFIED with a room page link
//   3. the World shows Cellar Door cleared and The Leap unlocked
//   4. "Race the best" draws the ghost and the live split; then, at 1440 x 900,
//      the player (a clearer now) posts to the Tavern with Enter from the chat
//      panel: the post shows, the cooldown counts down, a second post follows,
//      letters typed there never reach the game's shortcuts, and a run in play
//      holds its beats while the chat box has the keyboard
//   5. a copied dare link round-trips: Verify passes, the race header shows;
//      a tampered dare is rejected and the room plays normally
//   6. with the RPC blocked, the launch rooms play offline with the banner
//   7. an onyx build, with marker mnemonics planted in web/.env.local (and the
//      environment), carries no dev signer, no marker and no inlined env object
//
// Screenshots go to scripts/out/world-*.png. Needs gnodev and gnokey
// (GNOROOT and PATH default to ~/.gno like tools/e2e.sh) and Chrome.
//
//   node scripts/smoke-world.mjs

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { Bip39, Random } from '@cosmjs/crypto';
import { Wallet, generateKeyPair } from '@gnolang/tm2-js-client';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HOME = process.env.HOME;
const ENV = { ...process.env, GNOROOT: process.env.GNOROOT ?? `${HOME}/.gno/src`, PATH: `${process.env.PATH}:${HOME}/.gno/bin` };
// gnodev's public default deployer (docs/resources/gnodev.md): never fund it anywhere real.
const DEVTEST_MNEMONIC =
  'source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast';
const ROOMS = 'gno.land/r/tbdev/torchbeat/rooms';
const HUB = 'gno.land/r/tbdev/torchbeat/v1';
const CELLAR = `${ROOMS}/cellar`;
const LEAP = `${ROOMS}/leap`;
const PROOF = '2222223344444433222222';
const PW = 'smoke-throwaway';

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const failures = [];
function check(ok, msg) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
  return ok;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      // not yet
    }
    await sleep(150);
  }
  throw new Error(`timed out: ${what}`);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { env: ENV, encoding: 'utf8', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

/** Plays a log from inside the page, synced to the beat clock (as in smoke.mjs). */
function drive(page, log, { stopAfter = log.length } = {}) {
  return page.evaluate(
    async (log, stopAfter) => {
      const tb = window.tb;
      const KEY = { 1: 'ArrowUp', 2: 'ArrowRight', 3: 'ArrowDown', 4: 'ArrowLeft' };
      const send = (code, type) => window.dispatchEvent(new KeyboardEvent(type, { code }));
      const tap = (c) => {
        const a = Number(c);
        if (a === 0) {
          send('KeyZ', 'keydown');
          send('KeyZ', 'keyup');
          return;
        }
        const k = KEY[((a - 1) & 3) + 1];
        send(k, 'keydown');
        send(k, 'keyup');
        if (a >= 5) {
          send('ShiftLeft', 'keydown');
          send('ShiftLeft', 'keyup');
        }
      };
      tap(log[0]);
      for (let k = 1; k < Math.min(log.length, stopAfter); k++) {
        while (!(tb.run.log.length >= k && tb.clock.sinceBeat() > 60)) await new Promise((r) => setTimeout(r, 4));
        tap(log[k]);
      }
    },
    log,
    stopAfter,
  );
}

async function main() {
  for (const bin of ['gnodev', 'gnokey']) {
    if (spawnSync('sh', ['-c', `command -v ${bin}`], { env: ENV }).status !== 0) throw new Error(`${bin} not found (GNOROOT=${ENV.GNOROOT})`);
  }
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME} (set CHROME_PATH)`);
  if (!existsSync(ROOT + 'public/sim.wasm')) throw new Error('public/sim.wasm missing: run `npm run build` once first');
  mkdirSync(OUT, { recursive: true });

  const tmp = mkdtempSync(join(tmpdir(), 'tb-world-'));
  const procs = [];
  const stop = () => {
    for (const p of procs) if (p.exitCode === null) p.kill('SIGTERM');
  };
  process.on('exit', stop);
  let browser = null;
  try {
    // --- keys: devtest publishes the rooms; a fresh player plays them ---------
    const mnemonic = Bip39.encode(Random.getBytes(32)).toString();
    const player = await (await Wallet.fromPrivateKey((await generateKeyPair(mnemonic, 0)).privateKey)).getAddress();
    const keys = join(tmp, 'keys');
    run('gnokey', ['add', '-home', keys, '-insecure-password-stdin', '-recover', 'devtest'], { input: `${DEVTEST_MNEMONIC}\n${PW}\n${PW}\n` });

    // --- node -------------------------------------------------------------------
    const rpcPort = await freePort();
    const rpc = `127.0.0.1:${rpcPort}`;
    let nodeLog = '';
    const node = spawn(
      'gnodev',
      ['local', '-C', join(REPO, 'gno'), '-home', keys, '-no-web', '-no-watch', '-empty-blocks', '-empty-blocks-interval', '1', '-node-rpc-listener', rpc, '-add-account', `${player}=10000000000ugnot`],
      { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    procs.push(node);
    node.stdout.on('data', (d) => (nodeLog += d));
    node.stderr.on('data', (d) => (nodeLog += d));
    await waitFor(() => nodeLog.includes('node is ready'), 60_000, `gnodev ready\n${nodeLog}`);
    for (const r of ['cellar', 'leap', 'waltz', 'gallery', 'gate', 'bridge']) {
      const out = run(
        'gnokey',
        ['maketx', 'call', '-home', keys, '-insecure-password-stdin', '-remote', rpc, '-chainid', 'dev', '-pkgpath', `${ROOMS}/${r}`, '-func', 'Publish', '-gas-fee', '3000000ugnot', '-gas-wanted', '300000000', '-broadcast', 'devtest'],
        { input: `${PW}\n` },
      );
      if (!/^OK!/m.test(out)) throw new Error(`publish ${r}: ${out}`);
    }
    check(true, `gnodev up on ${rpc} with the six rooms published; player ${player}`);

    // --- builds ------------------------------------------------------------------
    const vite = ROOT + 'node_modules/.bin/vite';
    const localDir = join(tmp, 'dist-local');
    run(vite, ['build', '--outDir', localDir, '--emptyOutDir', '--logLevel', 'warn'], {
      cwd: ROOT,
      env: { ...ENV, VITE_TB_NETWORK: 'local', VITE_TB_RPC: `http://${rpc}`, TB_DEV_MNEMONIC: mnemonic },
    });
    // The onyx build gets marker mnemonics on purpose, in a planted .env.local (as a
    // developer's file would hold them) and in the environment: none of it may ship.
    const marker = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
    const onyxDir = join(tmp, 'dist-onyx');
    const envLocal = ROOT + '.env.local';
    const backup = existsSync(envLocal) ? `${envLocal}.smoke-backup` : null;
    if (backup) renameSync(envLocal, backup);
    try {
      writeFileSync(envLocal, `TB_DEV_MNEMONIC=${marker}\nVITE_DEV_MNEMONIC=${marker}\n`);
      run(vite, ['build', '--outDir', onyxDir, '--emptyOutDir', '--logLevel', 'warn'], {
        cwd: ROOT,
        env: { ...ENV, VITE_TB_NETWORK: 'onyx', TB_DEV_MNEMONIC: marker },
      });
    } finally {
      rmSync(envLocal, { force: true });
      if (backup) renameSync(backup, envLocal);
    }
    bundleCheck(onyxDir, localDir, marker, mnemonic);

    // --- browser -----------------------------------------------------------------
    const port = await freePort();
    const server = spawn(vite, ['preview', '--outDir', localDir, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
    procs.push(server);
    const base = `http://127.0.0.1:${port}/`;
    await waitFor(async () => (await fetch(base)).ok, 15_000, 'preview server');

    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', '--mute-audio'],
      defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    });
    await browser.defaultBrowserContext().overridePermissions(base.slice(0, -1), ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    const page = await browser.newPage();
    const errors = [];
    let expectNetErrors = false;
    page.on('console', (m) => m.type() === 'error' && !(expectNetErrors && /Failed to load resource|ERR_FAILED|fetch/i.test(m.text())) && errors.push(`console: ${m.text()}`));
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (r) => !(expectNetErrors && r.url().includes(rpc)) && errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
    page.on('response', (r) => r.status() >= 400 && errors.push(`HTTP ${r.status()}: ${r.url()}`));

    await page.goto(`${base}?debug&room=cellar`, { waitUntil: 'load' });
    await page.waitForSelector('body[data-state="title"]', { timeout: 10_000 });
    await page.waitForFunction(() => document.body.dataset.world_source, { timeout: 8000 });

    // 1. World from the chain.
    await page.keyboard.press('KeyM');
    await page.waitForSelector('#world:not([hidden])', { timeout: 3000 });
    const w1 = await page.evaluate(() => {
      const s = window.tbShell;
      const m = s.model();
      return { source: s.loaded.source, n: m.rooms.length, names: m.rooms.map((r) => r.name), unlocked: [...m.unlocked], sub: document.querySelector('.world-sub').textContent };
    });
    check(w1.source === 'chain' && w1.n === 6, `World screen lists ${w1.n} rooms from the ${w1.source} (${w1.names.join(', ')})`);
    check(!w1.unlocked.includes(LEAP) && w1.unlocked.includes(CELLAR), 'The Leap starts locked, Cellar Door open');
    await page.waitForFunction(() => !document.querySelector('.world-panel .meta')?.textContent.includes('Loading'), { timeout: 5000 });
    await sleep(400);
    await page.screenshot({ path: OUT + 'world-map.png' });
    // Arrow onto the locked Leap (north-east of the hub: up from Cellar Door) for a look at the lock.
    await page.keyboard.press('ArrowDown');
    await sleep(300);
    await page.screenshot({ path: OUT + 'world-locked.png' });
    const leapState = await page.$eval('.world-panel .state', (e) => e.textContent);
    check(/Locked/.test(leapState), `a locked room says so (${leapState})`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#world', { hidden: true, timeout: 2000 });

    // 2. Play Cellar Door as a guest, then save it with the dev key.
    await drive(page, PROOF);
    await page.waitForSelector('body[data-state="clear"]', { timeout: 5000 });
    const log = await page.$eval('#clear', (e) => e.dataset.log);
    check(log === PROOF, `Cellar Door cleared as a guest (log ${log})`);
    await page.waitForSelector('#clear [data-act="save"]', { timeout: 2000 });
    await sleep(1100);
    await page.screenshot({ path: OUT + 'world-clear-guest.png' });
    await page.click('#clear [data-act="save"]');
    await page.waitForSelector('#signin:not([hidden]) [data-act="dev"]', { timeout: 3000 });
    await sleep(400);
    await page.screenshot({ path: OUT + 'world-signin.png' });
    await page.click('#signin [data-act="dev"]');
    await page.waitForSelector('#signin [data-act="claim"]', { timeout: 15_000 });
    const claimText = await page.$eval('#signin [data-act="claim"]', (e) => e.textContent);
    check(claimText === 'Claim your 1 clear', `signed in with the dev key; panel offers "${claimText}"`);
    await page.screenshot({ path: OUT + 'world-signin-done.png' });
    await page.click('#signin [data-act="claim"]');
    await page.waitForFunction(() => !document.querySelector('#signin .busy'), { timeout: 5000 });
    await page.keyboard.press('Escape');
    const t0 = Date.now();
    await page.waitForSelector('#tray .tone-ok', { timeout: 90_000 });
    const tray = await page.evaluate(() => {
      const row = document.querySelector('#tray .tone-ok');
      return { label: row.querySelector('.label').textContent, detail: row.querySelector('.detail').textContent, href: row.querySelector('a')?.href };
    });
    check(tray.label === 'VERIFIED' && /^Block \d+/.test(tray.detail), `tray reached VERIFIED in ${((Date.now() - t0) / 1000).toFixed(1)} s (${tray.detail})`);
    check(tray.href === `http://127.0.0.1:8888/r/tbdev/torchbeat/v1:room/${CELLAR}`, `"on gno.land" links the room page (${tray.href})`);
    await sleep(150);
    await page.screenshot({ path: OUT + 'world-verified.png' });
    const onChain = run('gnokey', ['query', 'vm/qeval', '-remote', rpc, '-data', `${HUB}.HasCleared(address("${player}"), "${CELLAR}")`]);
    check(onChain.includes('(true bool)'), 'the hub records the clear for the player (HasCleared true)');

    // 3. The World now shows Cellar Door cleared and The Leap open.
    await page.waitForFunction(() => window.tbShell.player?.cleared === 1, { timeout: 10_000 });
    await page.keyboard.press('KeyM');
    await page.waitForSelector('#world:not([hidden])', { timeout: 3000 });
    const w2 = await page.evaluate((ids) => {
      const m = window.tbShell.model();
      return { cleared: m.cleared.get(ids[0]), leap: m.unlocked.has(ids[1]), state: document.querySelector('.world-panel .state').textContent, sel: document.querySelector('.world-panel h3').textContent };
    }, [CELLAR, LEAP]);
    check((w2.cleared & 5) === 5 && w2.leap, `World: Cellar Door cleared, on par (star bits ${w2.cleared}), The Leap unlocked`);
    await page.waitForFunction(() => document.querySelector('.world-panel ol li .who'), { timeout: 5000 });
    const board = await page.$$eval('.world-panel ol li', (li) => li.map((l) => l.textContent));
    check(board.length === 1 && board[0].includes('22 beats'), `Cellar Door's board shows the run (${board.join(' | ')})`);
    await sleep(300);
    await page.screenshot({ path: OUT + 'world-after.png' });

    // 4. Race the best: the ghost and the live split.
    await page.keyboard.press('KeyG');
    await page.waitForSelector('#race:not([hidden])', { timeout: 5000 });
    const head = await page.$eval('#race .head', (e) => e.textContent);
    check(/^Race the best: 22 beats by /.test(head), `race header: "${head}"`);
    // Wait two beats at the start, then follow the route: the ghost leads by 2.
    await drive(page, '00' + PROOF, { stopAfter: 10 });
    await sleep(120);
    const split = await page.$eval('#race .split', (e) => e.textContent);
    check(split === 'Ghost ahead by 2 beats', `live split: "${split}"`);
    await page.screenshot({ path: OUT + 'world-race.png' });

    // 4b. The Tavern: posts signed by the page's key (no popup), shown within a few seconds.
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    const blocked = () => page.evaluate(() => {
      const i = document.querySelector('.chat-input');
      return { blocked: i.readOnly && i.getAttribute('aria-disabled') === 'true', disabled: i.disabled, focused: document.activeElement === i };
    });
    await page.waitForFunction(() => !document.querySelector('.chat-form').hidden && document.querySelector('.chat-input').getAttribute('aria-disabled') === 'false', { timeout: 15_000 });
    // Every key that reaches the window's handlers (the game's R and M among them) is recorded here.
    await page.evaluate(() => {
      window.__leaked = [];
      addEventListener('keydown', (e) => window.__leaked.push(e.code));
    });
    const say = async (msg) => {
      await page.click('.chat-input');
      await page.keyboard.type(msg);
      const t = Date.now();
      await page.keyboard.press('Enter');
      // While it sends: R and M stay in the input (R would restart the run, M open the map).
      const sending = await blocked();
      await page.keyboard.press('KeyR');
      await page.keyboard.press('KeyM');
      await page.waitForFunction((m) => [...document.querySelectorAll('.chat-list .post.mine .msg')].some((e) => e.textContent === m), { timeout: 30_000 }, msg);
      return { took: ((Date.now() - t) / 1000).toFixed(1), sending };
    };
    // A run in play (R, then a wait to start it): while the chat box has the keyboard it holds the beats.
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => window.tb.mode === 'play' && window.tb.run.log.length === 0, { timeout: 3000 }).catch(() => {});
    await page.keyboard.press('KeyZ');
    await page.waitForFunction(() => window.tb.run.log.length >= 1, { timeout: 3000 }).catch(() => {});
    await page.click('.chat-input');
    await sleep(50);
    const typing0 = await page.evaluate(() => window.tb.run.log.length);
    await sleep(1200);
    const held = await page.evaluate(() => [window.tb.run.log.length, document.body.dataset.paused ?? '', window.tb.mode]);
    check(held[0] === typing0 && held[1] === 'typing' && held[2] === 'play', `a run mid-room holds its beats while the chat box has the keyboard (log ${typing0} -> ${held[0]}, paused ${held[1]}, mode ${held[2]})`);
    await page.evaluate(() => (window.__leaked.length = 0)); // the R and Z above were the game's, on purpose
    const first = 'Lit the torches fast. Mind the slime!';
    const { took, sending } = await say(first);
    check(sending.blocked && !sending.disabled && sending.focused, `while sending the input is blocked but keeps the focus (${JSON.stringify(sending)})`);
    // The post can show from a feed read while its own send is still settling ("Sending..."): wait for the line to change.
    await page.waitForFunction(() => document.querySelector('.chat-state').textContent !== 'Sending...', { timeout: 5000, polling: 50 });
    const cool = await page.evaluate(() => document.querySelector('.chat-state').textContent);
    const during = await blocked();
    check(/^One message every 5 blocks\. Next in [1-5]\.$/.test(cool) && during.blocked && !during.disabled && during.focused, `post shown ${took} s after Enter; cooldown: "${cool}", input blocked, focus kept`);
    await page.keyboard.press('KeyR');
    await page.keyboard.press('KeyM');
    const away = await page.evaluate(() => [window.__leaked.slice(), document.body.dataset.state, !!document.querySelector('#world:not([hidden])')]);
    check(away[0].length === 0 && away[1] !== 'menu' && !away[2], `no typed key reached the game, R and M while sending and in the cooldown included (leaked: ${away[0].join(',') || 'none'}; state ${away[1]})`);
    await page.screenshot({ path: OUT + 'tavern-cooldown.png' });
    await page.waitForFunction(() => document.querySelector('.chat-input').getAttribute('aria-disabled') === 'false', { timeout: 30_000 });
    check(true, 'the cooldown ends and the input opens again');
    const second = "Second torch lit. Who's next?";
    await say(second);
    const shown = await page.$$eval('.chat-list .post', (li) => li.map((l) => [l.querySelector('.who').textContent, l.querySelector('.msg').textContent]));
    check(shown.length === 2 && shown[0][1] === first && shown[1][1] === second, `the Tavern panel shows both posts, oldest first (${shown.map((x) => x.join(': ')).join(' | ')})`);
    const since = run('gnokey', ['query', 'vm/qeval', '-remote', rpc, '-data', 'gno.land/r/tbother/tavern/v2.Since(0)']);
    check(since.includes(first) && since.includes(player), 'the tavern realm holds the posts, by the player');
    await page.waitForFunction(() => document.querySelector('.chat-state').textContent !== 'Sending...', { timeout: 5000, polling: 50 });
    await sleep(300);
    await page.screenshot({ path: OUT + 'tavern-chat.png' });
    await page.keyboard.press('Escape'); // leaves the chat input
    await page.waitForFunction((n) => window.tb.run.log.length > n, { timeout: 3000, polling: 'raf' }, typing0).catch(() => {});
    const after = await page.evaluate(() => [window.tb.run.log.length, document.body.dataset.paused ?? '', window.tb.mode]);
    check(after[0] === typing0 + 1 && after[1] === '', `leaving the chat box goes on from the same beat (log ${typing0} -> ${after[0]}, mode ${after[2]})`);
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });

    // 5. Dare link round trip.
    await page.keyboard.press('KeyR');
    await drive(page, PROOF);
    await page.waitForSelector('body[data-state="clear"]', { timeout: 5000 });
    const verdict = await page.$eval('#clear .race-result', (e) => e.textContent);
    check(/Dead heat|beat the ghost|ghost wins/.test(verdict), `race verdict on the clear card: "${verdict}"`);
    await page.click('#clear [data-act="dare"]');
    await page.waitForFunction(() => document.body.dataset.copied, { timeout: 3000 });
    const dare = await page.evaluate(() => document.body.dataset.copied);
    check(dare.endsWith(`#/dare/${CELLAR}/0/${PROOF}`), `dare link copied (${dare.slice(dare.indexOf('#'))})`);
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    check(clip === dare, 'the clipboard holds the same link');
    await page.goto(dare.replace('/#', '/?debug#'), { waitUntil: 'load' });
    await page.waitForFunction(() => document.body.dataset.dare, { timeout: 10_000 });
    const d1 = await page.evaluate(() => [document.body.dataset.dare, document.querySelector('#race .head').textContent]);
    check(d1[0] === 'verified' && d1[1] === 'Beat this run: 22 beats', `dare checked with Verify, header "${d1[1]}" (${d1[0]})`);
    // Two waits first, so the ghost leads by two tiles and both heroes show.
    await drive(page, '00' + PROOF, { stopAfter: 10 });
    await sleep(100);
    const dsplit = await page.$eval('#race .split', (e) => e.textContent);
    check(dsplit === 'Ghost ahead by 2 beats', `dare race split: "${dsplit}"`);
    await page.screenshot({ path: OUT + 'world-dare.png' });
    const bad = dare.replace('/#', '/?debug#').replace(/\/0\/2222/, '/0/4444');
    // Same page, new hash: the hashchange path opens it.
    await page.evaluate(() => delete document.body.dataset.dare);
    await page.goto(bad, { waitUntil: 'load' });
    await page.waitForFunction(() => document.body.dataset.dare, { timeout: 10_000 });
    const d2 = await page.evaluate(() => [document.body.dataset.dare, document.querySelector('#race').hidden, [...document.querySelectorAll('.notice')].pop()?.textContent ?? '']);
    await sleep(200);
    await page.screenshot({ path: OUT + 'world-dare-rejected.png' });
    check(d2[0] === 'rejected' && d2[1] && /does not hold up/.test(d2[2]), `a tampered dare is rejected and the room plays normally ("${d2[2]}")`);

    // 6. Offline: the RPC is unreachable, the launch rooms still play.
    expectNetErrors = true;
    let blockRpc = true;
    await page.setRequestInterception(true);
    page.on('request', (r) => (blockRpc && r.url().includes(rpc) ? r.abort() : r.continue()));
    await page.goto(`${base}?debug&room=cellar`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.body.dataset.world_source, { timeout: 8000 });
    const off = await page.evaluate(() => [document.body.dataset.world_source, document.querySelector('#banner').hidden, document.querySelector('#banner').textContent]);
    check(off[0] === 'offline' && !off[1] && off[2] === 'Offline. The launch rooms and the daily descent play here.', `chain unreachable: "${off[2]}"`);
    await drive(page, PROOF);
    await page.waitForSelector('body[data-state="clear"]', { timeout: 5000 });
    check(true, 'Cellar Door still plays and clears offline');
    await page.keyboard.press('KeyM');
    await page.waitForSelector('#world:not([hidden])', { timeout: 3000 });
    await sleep(300);
    await page.screenshot({ path: OUT + 'world-offline.png' });
    // The chain comes back: the page upgrades by itself on its next retry (5 s), no reload.
    await page.keyboard.press('Escape');
    blockRpc = false;
    const back = Date.now();
    const upgraded = await page
      .waitForFunction(() => document.body.dataset.world_source === 'chain' && document.querySelector('#banner').hidden, { timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    const rooms = await page.evaluate(() => window.tbShell.loaded.rooms.length);
    check(upgraded && rooms === 6, `back online: upgraded to the chain world in ${((Date.now() - back) / 1000).toFixed(1)} s without a reload (${rooms} rooms)`);
    expectNetErrors = false;

    check(errors.length === 0, `no console errors${errors.length ? `:\n  ${errors.join('\n  ')}` : ''}`);
  } finally {
    await browser?.close();
    stop();
    await sleep(300);
    rmSync(tmp, { recursive: true, force: true });
  }
  if (failures.length) {
    console.error(`\nsmoke-world: ${failures.length} failure(s)`);
    process.exit(1);
  }
  console.log('\nsmoke-world: pass');
}

/** The onyx bundle must not carry the dev signer or any part of the dev mnemonic; the local one must (positive control). */
function bundleCheck(onyxDir, localDir, marker, mnemonic) {
  const read = (dir) => {
    const files = readdirSync(join(dir, 'assets')).filter((f) => f.endsWith('.js'));
    return { files, text: files.map((f) => readFileSync(join(dir, 'assets', f), 'utf8')).join('\n') };
  };
  const onyx = read(onyxDir);
  const local = read(localDir);
  const SIGNER = 'the dev key is for the local network only';
  check(!onyx.files.some((f) => f.startsWith('devsigner')), `onyx build has no devsigner chunk (${onyx.files.join(', ')})`);
  check(!onyx.text.includes(SIGNER), 'onyx build has no dev-signer code');
  check(!onyx.text.includes(marker) && !onyx.text.includes('zoo zoo'), 'onyx build has no trace of the marker mnemonic planted in web/.env.local and the env');
  // An inlined env object shows its names as object keys ({VITE_X:"..."} or {"VITE_X":"..."}).
  // A name inside a message, such as the no-hub notice naming VITE_TB_HUB, is not one.
  const envNames = onyx.text.match(/["']?\b(?:VITE|TB)_[A-Z_]+["']?\s*:/g) ?? [];
  check(envNames.length === 0, `onyx build inlines no env object (env keys found: ${envNames.join(', ') || 'none'})`);
  check(onyx.text.includes('onyx-1'), 'onyx build targets onyx-1');
  check(local.files.some((f) => f.startsWith('devsigner')) && local.text.includes(SIGNER) && local.text.includes(mnemonic), 'local build does carry the dev signer (control)');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
