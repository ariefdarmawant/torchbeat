// Forge smoke against a throwaway gnodev: publishes the six launch rooms, builds
// the client for the `local` preset with a fresh author key as the dev key, and
// drives system Chrome through the whole Forge flow:
//
//   1. F opens the Forge on the starter room; a test-play clear under 12 beats
//      is refused with the reason
//   2. a room is built by scripted UI: name and lore typed, the grid resized,
//      tiles and monsters painted with the mouse and keys, a gargoyle's facing
//      and phase set, undo and redo; it survives a reload (localStorage)
//   3. test-play in the real game loop: the clear becomes the proof and par
//   4. a free cell is chosen on the World map; CheckRoom (qeval) passes
//   5. export: room.gno and gnomod.toml downloaded as files, the addpkg command
//      run as shown (gnokey, temp keybase), the status panel reaches live,
//      Publish goes through the dev key, World() lists the room and the map
//      shows it; the gnokey Publish command as shown reaches the hub (dup)
//   6. an onyx build carries no dev-key publish path
//
// Screenshots go to scripts/out/forge-*.png.
//
//   node scripts/smoke-forge.mjs

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
const DEVTEST_MNEMONIC =
  'source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast';
const ROOMS = 'gno.land/r/tbdev/torchbeat/rooms';
const HUB = 'gno.land/r/tbdev/torchbeat/v1';
const PW = 'smoke-throwaway';
const NAME = 'Smoke Hall';
const LORE = 'A long hall. Something stone watches the floor.';
const SEALED_10 = 'Ten walkers in, the gargoyle has learned your step.';
const PROOF = '2222222222222';
// What the scripted painting must produce.
const GRID = ['################', '#....^^.C......#', '#..............#', '#@............E#', '#..............#', '#.............g#', '################'];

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
function drive(page, log) {
  return page.evaluate(async (log) => {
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
    for (let k = 1; k < log.length; k++) {
      while (!(tb.run.log.length >= k && tb.clock.sinceBeat() > 60)) await new Promise((r) => setTimeout(r, 4));
      tap(log[k]);
    }
  }, log);
}

/** The page position of a map cell's center on the Forge canvas. */
async function cellPoint(page, x, y) {
  return page.$eval(
    '.forge-canvas canvas',
    (c, x, y) => {
      const r = c.getBoundingClientRect();
      const d = JSON.parse(localStorage.getItem('torchbeat/forge/draft/v1'));
      return { x: r.left + ((x + 0.5) * r.width) / d.map.w, y: r.top + ((y + 0.5) * r.height) / d.map.h };
    },
    x,
    y,
  );
}

async function paintAt(page, x, y, button = 'left') {
  const p = await cellPoint(page, x, y);
  await page.mouse.click(p.x, p.y, { button });
  await sleep(30);
}

async function dragCells(page, from, to) {
  const a = await cellPoint(page, ...from);
  const b = await cellPoint(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await sleep(30);
}

const draftOf = (page) =>
  page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('torchbeat/forge/draft/v1') ?? 'null');
    if (!d) return null;
    const rows = [];
    for (let y = 0; y < d.map.h; y++) rows.push(d.map.cells.slice(y * d.map.w, (y + 1) * d.map.w));
    const props = [...d.map.cells].map((c, i) => ('sabg'.includes(c) ? d.map.meta[i] : '')).join('');
    return { rows, props, name: d.name, lore: d.lore, sealed: d.sealed, chest: d.chest, proof: d.proof, objective: d.objective };
  });

const glyphAt = async (page, x, y) => (await draftOf(page)).rows[y][x];

async function main() {
  for (const bin of ['gnodev', 'gnokey']) {
    if (spawnSync('sh', ['-c', `command -v ${bin}`], { env: ENV }).status !== 0) throw new Error(`${bin} not found (GNOROOT=${ENV.GNOROOT})`);
  }
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME} (set CHROME_PATH)`);
  if (!existsSync(ROOT + 'public/sim.wasm')) throw new Error('public/sim.wasm missing: run `npm run build` once first');
  mkdirSync(OUT, { recursive: true });

  const tmp = mkdtempSync(join(tmpdir(), 'tb-forge-'));
  const procs = [];
  const stop = () => {
    for (const p of procs) if (p.exitCode === null) p.kill('SIGTERM');
  };
  process.on('exit', stop);
  let browser = null;
  try {
    // --- keys: devtest publishes the launch rooms; a fresh author builds the new one ---
    const mnemonic = Bip39.encode(Random.getBytes(32)).toString();
    const author = await (await Wallet.fromPrivateKey((await generateKeyPair(mnemonic, 0)).privateKey)).getAddress();
    const keys = join(tmp, 'keys');
    run('gnokey', ['add', '-home', keys, '-insecure-password-stdin', '-recover', 'devtest'], { input: `${DEVTEST_MNEMONIC}\n${PW}\n${PW}\n` });
    run('gnokey', ['add', '-home', keys, '-insecure-password-stdin', '-recover', 'author'], { input: `${mnemonic}\n${PW}\n${PW}\n` });

    // --- node ---
    const rpcPort = await freePort();
    const rpc = `127.0.0.1:${rpcPort}`;
    let nodeLog = '';
    const node = spawn(
      'gnodev',
      ['local', '-C', join(REPO, 'gno'), '-home', keys, '-no-web', '-no-watch', '-empty-blocks', '-empty-blocks-interval', '1', '-node-rpc-listener', rpc, '-add-account', `${author}=10000000000ugnot`],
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
    const owner = run('gnokey', ['query', 'vm/qeval', '-remote', rpc, '-data', `${HUB}.owner.Owner().String()`]);
    check(owner.includes('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5'), `gnodev up on ${rpc}, six rooms published; hub owner readable by qeval; author ${author}`);

    // --- builds ---
    const vite = ROOT + 'node_modules/.bin/vite';
    const localDir = join(tmp, 'dist-local');
    run(vite, ['build', '--outDir', localDir, '--emptyOutDir', '--logLevel', 'warn'], {
      cwd: ROOT,
      env: { ...ENV, VITE_TB_NETWORK: 'local', VITE_TB_RPC: `http://${rpc}`, TB_DEV_MNEMONIC: mnemonic },
    });
    const onyxDir = join(tmp, 'dist-onyx');
    run(vite, ['build', '--outDir', onyxDir, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, env: { ...ENV, VITE_TB_NETWORK: 'onyx', TB_DEV_MNEMONIC: mnemonic } });
    const js = (dir) => readdirSync(join(dir, 'assets')).filter((f) => f.endsWith('.js'));
    const onyxFiles = js(onyxDir);
    const onyxText = onyxFiles.map((f) => readFileSync(join(onyxDir, 'assets', f), 'utf8')).join('\n');
    check(
      onyxFiles.some((f) => f.startsWith('editor')) && !onyxFiles.some((f) => f.startsWith('devsigner')) && !onyxText.includes('the dev key is for the local network only') && !onyxText.includes(mnemonic),
      `onyx build: the Forge is its own chunk, no dev-key publish path (${onyxFiles.join(', ')})`,
    );

    // --- browser ---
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
    page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
    page.on('response', (r) => r.status() >= 400 && errors.push(`HTTP ${r.status()}: ${r.url()}`));
    const downloads = join(tmp, 'downloads');
    mkdirSync(downloads);
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

    await page.goto(`${base}?debug`, { waitUntil: 'load' });
    await page.waitForSelector('body[data-state="title"]', { timeout: 10_000 });
    await page.waitForFunction(() => document.body.dataset.world_source === 'chain', { timeout: 8000 });

    // 1. F opens the Forge on the starter room; a too-short proof is refused.
    const t0 = Date.now();
    await page.keyboard.press('KeyF');
    await page.waitForSelector('#forge:not([hidden])', { timeout: 5000 });
    await sleep(300);
    const starter = await draftOf(page);
    check(starter === null || starter.rows.length === 8, 'F opens the Forge on the starter room');
    await page.screenshot({ path: OUT + 'forge-start.png' });
    await page.click('#forge [data-act="test"]');
    await page.waitForSelector('#testplay:not([hidden])', { timeout: 3000 });
    await drive(page, '22622226');
    await page.waitForSelector('body[data-state="clear"]', { timeout: 6000 });
    await page.waitForSelector('#clear .forge-note:not([hidden])', { timeout: 2000 });
    const shortNote = await page.$eval('#clear .forge-note', (e) => e.textContent);
    check(shortNote === 'That clear took 8 beats. A proof needs at least 12, so make the route longer and play it again.', `an 8-beat clear is refused: "${shortNote}"`);
    await sleep(1100);
    await page.screenshot({ path: OUT + 'forge-short.png' });
    await page.keyboard.press('Enter');
    await page.waitForSelector('#forge:not([hidden])', { timeout: 3000 });
    const afterShort = await draftOf(page);
    check(afterShort === null || afterShort.proof === null, 'no proof was recorded for the short clear');

    // 2. Build the room.
    await page.click('#forge-name');
    await page.keyboard.type(NAME);
    await page.click('#forge-lore');
    await page.keyboard.type(LORE);
    await page.click('#forge-sealed-0');
    await page.keyboard.type(SEALED_10);
    for (let i = 0; i < 4; i++) await page.click('#forge [data-act="size"][data-axis="w"][data-delta="1"]');
    await page.click('#forge [data-act="size"][data-axis="h"][data-delta="-1"]');
    await sleep(200);
    await paintAt(page, 7, 3, 'right'); // the starter slime becomes floor
    await paintAt(page, 10, 3, 'right'); // and the old exit
    await page.keyboard.press('0'); // Exit
    await paintAt(page, 14, 3);
    await page.keyboard.press('4'); // Spikes
    await dragCells(page, [5, 1], [6, 1]);
    await page.click('#forge [data-tool="C"]');
    await paintAt(page, 8, 1);
    const relic = await page.$eval('#forge-relic', (e) => [e.disabled, e.value]);
    check(relic[0] === false && relic[1] === '1', `the chest relic picker opens with a chest on the map (Featherboots preselected)`);
    await page.click('#forge [data-tool="g"]');
    await page.click('#forge [data-act="facing"][data-value="3"]'); // new gargoyles face west
    await paintAt(page, 14, 5);
    await page.keyboard.press('KeyV');
    await paintAt(page, 14, 5); // select it
    const monTitle = await page.$eval('#forge .monster h3', (e) => e.textContent);
    await page.click('#forge [data-act="phase"][data-value="2"]');
    // Undo and redo one stroke.
    await page.keyboard.press('1');
    await paintAt(page, 3, 4);
    const painted = await glyphAt(page, 3, 4);
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyZ');
    const undone = await glyphAt(page, 3, 4);
    await page.keyboard.down('Shift');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Shift');
    const redone = await glyphAt(page, 3, 4);
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Control');
    check(painted === '#' && undone === '.' && redone === '#' && (await glyphAt(page, 3, 4)) === '.', 'undo and redo step a stroke back and forth (Ctrl Z, Ctrl Shift Z)');
    const built = await draftOf(page);
    check(JSON.stringify(built.rows) === JSON.stringify(GRID), `the painted room matches:\n     ${built.rows.join('\n     ')}`);
    check(built.props === 'e' && monTitle === 'Gargoyle at 14, 5', `the gargoyle faces west with phase 2 (props "${built.props}", panel "${monTitle}")`);
    check(built.name === NAME && built.lore === LORE && built.chest === 1 && JSON.stringify(built.sealed) === JSON.stringify([SEALED_10, '', '']), 'name, lore, the lore that opens at 10 clears and the chest relic stored');
    await sleep(200);
    await page.screenshot({ path: OUT + 'forge-editor.png' });

    // The draft survives a reload.
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('body[data-state="title"]', { timeout: 10_000 });
    await page.waitForFunction(() => document.body.dataset.world_source === 'chain', { timeout: 8000 });
    await page.keyboard.press('KeyF');
    await page.waitForSelector('#forge:not([hidden])', { timeout: 5000 });
    const reloaded = await draftOf(page);
    const nameField = await page.$eval('#forge-name', (e) => e.value);
    check(JSON.stringify(reloaded.rows) === JSON.stringify(GRID) && reloaded.props === 'e' && nameField === NAME, 'the room survives a reload (localStorage)');

    // 3. Test-play: the clear becomes the proof.
    await page.keyboard.press('KeyT');
    await page.waitForSelector('#testplay:not([hidden])', { timeout: 3000 });
    await drive(page, PROOF);
    await page.waitForSelector('body[data-state="clear"]', { timeout: 8000 });
    await page.waitForSelector('#clear .forge-note:not([hidden])', { timeout: 2000 });
    const proofNote = await page.$eval('#clear .forge-note', (e) => e.textContent);
    check(proofNote === `Proof recorded: ${PROOF.length} beats. Par is ${PROOF.length}.`, `test-play clear: "${proofNote}"`);
    await sleep(1100);
    await page.screenshot({ path: OUT + 'forge-proof.png' });
    await page.keyboard.press('Enter');
    await page.waitForSelector('#forge:not([hidden])', { timeout: 3000 });
    check((await draftOf(page)).proof?.log === PROOF, 'the proof is stored with the draft');

    // 4. The address and a free cell; CheckRoom passes.
    await page.click('#forge-author');
    await page.keyboard.type(author);
    await page.click('#forge [data-act="pick"]');
    await page.waitForSelector('#world[data-mode="pick"]:not([hidden])', { timeout: 5000 });
    await sleep(500);
    const pickHead = await page.$eval('.world-panel h3', (e) => e.textContent);
    await page.screenshot({ path: OUT + 'forge-pick.png' });
    await page.keyboard.press('Enter');
    await page.waitForSelector('#forge:not([hidden])', { timeout: 3000 });
    await page.waitForFunction(() => [...document.querySelectorAll('#forge .checks li')].some((l) => l.textContent.includes('The hub accepts')), { timeout: 10_000 });
    const cellLine = await page.$$eval('#forge .checks li', (l) => l.map((x) => `${x.className}: ${x.textContent}`).join(' | '));
    const cell = /Cell (-?\d+), (-?\d+)/.exec(pickHead);
    check(!!cell && cellLine.includes(`ok: Cell ${cell[1]}, ${cell[2]}: The hub accepts this room at (${cell[1]}, ${cell[2]}).`), `picked ${pickHead} on the World map; CheckRoom passes (${cellLine})`);
    const [cx, cy] = [Number(cell[1]), Number(cell[2])];
    await sleep(200);
    await page.screenshot({ path: OUT + 'forge-ready.png' });

    // 5. Export, deploy with gnokey, wait for live, publish.
    await page.click('#forge [data-act="export"]');
    await page.waitForSelector('#forge .forge-export:not([hidden]) .code', { timeout: 3000 });
    const roomGno = await page.$eval('#forge .forge-export .code', (e) => e.textContent);
    check(roomGno.includes(`roomID    = "gno.land/r/${author}/smoke_hall"`) && roomGno.includes(`proof     = "${PROOF}"`) && roomGno.includes('func Publish(cur realm, cellX, cellY int)'), 'export shows room.gno for the room');
    await page.click('#forge-key', { count: 3 });
    await page.keyboard.type('author');
    await page.click('#forge [data-act="download"]');
    await waitFor(() => existsSync(join(downloads, 'room.gno')) && existsSync(join(downloads, 'gnomod.toml')), 10_000, 'downloads');
    const dlRoom = readFileSync(join(downloads, 'room.gno'), 'utf8');
    const dlMod = readFileSync(join(downloads, 'gnomod.toml'), 'utf8');
    check(dlRoom === roomGno && dlMod === `module = "gno.land/r/${author}/smoke_hall"\ngno = "0.9"\n`, 'Download files saved room.gno and gnomod.toml, as shown');
    // The commands are shown one flag per line; run exactly that text, compare it joined.
    const addpkgShown = await page.$eval('#forge .cmd[data-cmd="addpkg"] code', (e) => e.textContent);
    const publishShown = await page.$eval('#forge .cmd[data-cmd="publish"] code', (e) => e.textContent);
    const oneLine = (t) => t.replace(/ \\\n\s+/g, ' ');
    const addpkg = oneLine(addpkgShown);
    const publishCmd = oneLine(publishShown);
    check(
      addpkg === `gnokey maketx addpkg -pkgpath gno.land/r/${author}/smoke_hall -pkgdir . -gas-fee 60000ugnot -gas-wanted 60000000 -chainid dev -remote http://${rpc} author`,
      `addpkg command: ${addpkg}`,
    );
    check(publishCmd.includes(`-func Publish -args ${cx} -args ${cy} `), `publish command: ${publishCmd}`);
    await sleep(200);
    await page.screenshot({ path: OUT + 'forge-export.png' });
    const status0 = await page.$eval('#forge .pkg-status', (e) => [e.dataset.status, e.textContent]);
    check(status0[0] === 'absent', `before upload the status panel reads "${status0[1]}"`);
    const gate0 = await page.$eval('#forge .publish-gate', (e) => e.textContent);
    const cmdHidden0 = await page.$eval('#forge .cmd[data-cmd="publish"]', (e) => e.hidden);
    const pubDisabled0 = await page.$eval('#forge [data-act="publish-dev"]', (e) => e.disabled);
    check(cmdHidden0 && pubDisabled0 && gate0 === 'Publish opens here once the package is live and checked.', `before upload, Publish is closed and its gnokey command hidden ("${gate0}")`);
    const local = (cmd) => cmd.replace(/^gnokey maketx (\w+) /, `gnokey maketx $1 -home ${keys} -insecure-password-stdin `);
    const dep = spawnSync('sh', ['-c', local(addpkgShown)], { cwd: downloads, env: ENV, encoding: 'utf8', input: `${PW}\n` });
    const depOut = `${dep.stdout}${dep.stderr}`;
    const gasAdd = /GAS USED:\s+(\d+)/.exec(depOut)?.[1];
    check(dep.status === 0 && /^OK!/m.test(depOut), `addpkg as shown deployed the package (gas used ${gasAdd}, wanted 60000000)`);
    const tLive = Date.now();
    await page.waitForSelector('#forge .pkg-status[data-status="live"]', { timeout: 20_000 });
    check(true, `the status panel saw the package live after ${((Date.now() - tLive) / 1000).toFixed(1)} s`);
    await page.waitForSelector('#forge [data-act="publish-dev"]:not([disabled])', { timeout: 5000 });
    const cmdShown = await page.$eval('#forge .cmd[data-cmd="publish"]', (e) => !e.hidden);
    check(cmdShown, 'once the live room.gno matches the export, Publish opens and the gnokey command shows');
    await sleep(300);
    await page.screenshot({ path: OUT + 'forge-live.png' });
    await page.click('#forge [data-act="publish-dev"]');
    await page.waitForFunction(() => document.body.dataset.published, { timeout: 30_000 });
    await page.waitForSelector('#world:not([hidden])', { timeout: 5000 });
    const roomID = `gno.land/r/${author}/smoke_hall`;
    const shown = await page.evaluate(() => [document.body.dataset.published, document.querySelector('.world-panel h3')?.textContent]);
    const pubGas = await page.evaluate(() => document.body.dataset.forgePublishGas);
    check(shown[0] === roomID && shown[1] === NAME, `published with the dev key (gas used ${pubGas}); the World map opens on "${shown[1]}"`);
    const link = await page.$eval('.world-panel .state a', (a) => a.href).catch(() => '');
    check(link === `http://127.0.0.1:8888/r/${author}/smoke_hall`, `the World panel links the room's gnoweb page (${link})`);
    await sleep(900);
    await page.screenshot({ path: OUT + 'forge-published.png' });
    const world = run('gnokey', ['query', 'vm/qeval', '-remote', rpc, '-data', `${HUB}.World()`]);
    check(world.includes(`\\"id\\":\\"${roomID}\\",\\"name\\":\\"${NAME}\\",\\"x\\":${cx},\\"y\\":${cy}`), `World() lists ${NAME} at (${cx}, ${cy})`);
    const data = run('gnokey', ['query', 'vm/qeval', '-remote', rpc, '-data', `${HUB}.RoomData("${roomID}")`]);
    check(data.includes(`\\"par\\":${PROOF.length}`) && data.includes(`\\"author\\":\\"${author}\\"`) && data.includes('\\"chest\\":1'), `RoomData: par ${PROOF.length}, author, chest relic 1`);
    const render = run('gnokey', ['query', 'vm/qrender', '-remote', rpc, '-data', `${roomID}:`]);
    check(
      render.includes(`# ${NAME}`) && render.includes(`*${LORE}*`) && render.includes('**0** clears') && render.includes('opens at 10 clears') && !render.includes(SEALED_10),
      "the room realm's Render shows the lore and live counts, and keeps the 10-clear line sealed",
    );
    const pub2 = spawnSync('sh', ['-c', local(publishShown)], { cwd: downloads, env: ENV, encoding: 'utf8', input: `${PW}\n` });
    const pub2Out = `${pub2.stdout}${pub2.stderr}`;
    check(pub2.status !== 0 && /\bdup\b/.test(pub2Out), `the gnokey Publish command as shown parses its cell args (${cx}, ${cy}) and reaches the hub, which answers dup`);

    check(errors.length === 0, `no console errors${errors.length ? `:\n  ${errors.join('\n  ')}` : ''}`);
    console.log(`     scripted flow took ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  } finally {
    await browser?.close();
    stop();
    await sleep(300);
    rmSync(tmp, { recursive: true, force: true });
  }
  if (failures.length) {
    console.error(`\nsmoke-forge: ${failures.length} failure(s)`);
    process.exit(1);
  }
  console.log('\nsmoke-forge: pass');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
