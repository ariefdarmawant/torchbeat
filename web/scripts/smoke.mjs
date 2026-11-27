// Smoke test: serves the production build with `vite preview` on a free port,
// opens it in the system Chrome (puppeteer-core), plays Cellar Door with its
// proof log with one key on every beat (a step happens only on the beat), and
// checks that the CLEAR card shows the same log, that R restarts fast, that an
// stray press does nothing and mashing stumbles with the "miss" mark, and that nothing logged a console
// error. Then the
// Daily Descent: D on the title card, floor 1 cleared on its witness, the
// between-floor card, floor 2, R for a new attempt, the sign-in modal and the
// chat box holding the beats mid-floor, and a floor dare link.
// Screenshots go to scripts/out/. Run `npm run build` first.
//
//   node scripts/smoke.mjs            the smoke run
//   node scripts/smoke.mjs --qa       also captures death, rewind and every room (visual QA)

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { autoWait, driveLog, installBeat, offBeat, pressOnBeat } from './beat.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROOF = '2222223344444433222222';
const QA = process.argv.includes('--qa');

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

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

async function waitForServer(url, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error(`server did not start at ${url}`);
}

const failures = [];
let crashDrill = false;
function check(ok, msg) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
}

async function main() {
  if (!existsSync(ROOT + 'dist/index.html')) throw new Error('no dist/: run `npm run build` first');
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME} (set CHROME_PATH)`);
  mkdirSync(OUT, { recursive: true });

  const port = await freePort();
  const url = `http://127.0.0.1:${port}/`;
  const appUrl = `${url}?debug`;
  const server = spawn(ROOT + 'node_modules/.bin/vite', ['preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  try {
    await waitForServer(url);
    const page = await browser.newPage();
    await installBeat(page);
    const errors = [];
    page.on('console', (m) => {
      // Only the --qa crash drill may log the app's fatal error, on purpose.
      if (m.type() === 'error' && !(crashDrill && m.text().includes('smoke: simulated sim crash'))) errors.push(`console: ${m.text()}`);
    });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`);
    });

    const t0 = Date.now();
    await page.goto(appUrl, { waitUntil: 'load' });
    await page.waitForSelector('body[data-state="title"]', { timeout: 10000 });
    check(true, `title card up in ${Date.now() - t0} ms`);
    await sleep(500);
    await page.screenshot({ path: OUT + 'smoke-title.png' });

    // The first key on the title card only starts the game (it is not judged). The proof then goes in
    // on the beats after the count-in, one action per beat: the first on-beat press starts the run.
    await page.keyboard.press('KeyZ');
    const driving = driveLog(page, PROOF);
    // After 8 beats the hero stands beside the slime, which squashes before it acts.
    await page.waitForFunction(() => window.tb.run.log.length >= 8, { timeout: 15000, polling: 'raf' });
    await page.screenshot({ path: OUT + 'smoke-mid.png' });
    await driving;
    await page.waitForSelector('body[data-state="clear"]', { timeout: 3000 }).catch(() => {});
    const state = await page.evaluate(() => document.body.dataset.state);
    check(state === 'clear', `CLEAR state reached (state=${state})`);
    if (state !== 'clear') {
      console.log('debug:', await page.evaluate(() => {
        const a = window.tb;
        const c = a.clock;
        return JSON.stringify({ trace: a.trace, last: c.lastBeat, now: c.now(), next: c.beatTime(c.lastBeat + 1), locked: a.locked, paused: c.paused, log: a.run.log.text, audio: a.audio?.ctx?.state, perf: performance.now() });
      }));
    }
    const log = await page.$eval('#clear', (el) => el.dataset.log ?? '');
    check(log === PROOF, `clear log matches the proof (${log})`);
    await sleep(1300);
    await page.screenshot({ path: OUT + 'smoke-clear.png' });

    // R restarts in under 300 ms.
    const r0 = performance.now();
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => document.body.dataset.state === 'play' && document.querySelector('#clear').hidden, { timeout: 1000 });
    const restartMs = performance.now() - r0;
    check(restartMs < 300, `R restarts in ${restartMs.toFixed(0)} ms`);

    await stumble(page);

    await descent(page, url);

    if (QA) await qa(page, url);

    check(errors.length === 0, `no console errors${errors.length ? `:\n  ${errors.join('\n  ')}` : ''}`);
  } finally {
    await browser.close();
    server.kill();
  }
  if (failures.length) {
    console.error(`\nsmoke: ${failures.length} failure(s)`);
    if (serverLog) console.error(serverLog);
    process.exit(1);
  }
  console.log('\nsmoke: pass');
}

/**
 * One stray press between two beats does nothing: the beat after it logs '0' (an empty beat) with no stumble.
 * A second press between the same two windows (mashing) is a stumble: the verdict is 'miss' and the renderer
 * shows the "miss" mark for that beat.
 */
async function stumble(page) {
  const settle = (len) =>
    page.evaluate(async (n) => {
      const tb = window.tb;
      const end = performance.now() + 2000;
      while (tb.run.log.length < n && performance.now() < end) await new Promise((r) => setTimeout(r, 2));
      return { log: tb.run.log.text, verdict: tb.beatInfo().lastVerdict, markAge: performance.now() - tb.renderer.missAt, state: tb.run.state };
    }, len);
  await pressOnBeat(page, 'ArrowRight');
  await page.waitForFunction(() => window.tb.run.log.length >= 1, { timeout: 2000 });
  const stray = await offBeat(page, 'ArrowRight');
  const one = await settle(2);
  check(
    one.log === '20' && one.verdict === 'none' && one.markAge > 1000 && one.state === 'playing',
    `one stray press (${stray.toNext.toFixed(0)} ms before the next beat) does nothing: log ${one.log}, verdict ${one.verdict}`,
  );
  const mash = await offBeat(page, 'ArrowRight', 2);
  const two = await settle(3);
  await page.screenshot({ path: OUT + 'smoke-miss.png' });
  check(
    two.log === '200' && two.verdict === 'miss' && two.markAge >= 0 && two.markAge < 300 && two.state === 'playing',
    `two presses between beats (${mash.toNext.toFixed(0)} ms before the next) stumble: log ${two.log}, verdict ${two.verdict}, miss mark ${two.markAge.toFixed(0)} ms old`,
  );
}

/** The Daily Descent with no chain needed: D, floor 1 on the generator's witness, the floor card, floor 2, R, a dare. */
async function descent(page, url) {
  await page.goto(`${url}?debug`, { waitUntil: 'load' });
  await page.waitForSelector('body[data-state="title"]', { timeout: 10000 });
  const day = Math.floor(Date.now() / 86400000);
  await page.keyboard.press('KeyD');
  await page.waitForFunction((d) => document.body.dataset.descent?.startsWith(`${d}:1:`), { timeout: 3000 }, day).catch(() => {});
  const started = await page.evaluate(() => [document.body.dataset.descent, document.body.dataset.state, window.tb.room.name]);
  check(/^\d+:1:\d+$/.test(started[0] ?? '') && started[1] === 'play' && started[2] === 'Descent floor 1/10', `D starts the descent on floor 1 (${started.join(' | ')})`);
  const attempt = Number(started[0]?.split(':')[2]);
  const witness = await page.evaluate((d) => JSON.parse(window.tbFloor(d, 1)).witness, Number(started[0]?.split(':')[0]));
  await driveLog(page, witness);
  // Enter inside the short delay between the winning beat and the card: the clear must still count.
  await page.waitForFunction(() => window.tb.mode === 'clear', { timeout: 3000, polling: 'raf' }).catch(() => {});
  const early = await page.evaluate(() => [window.tb.mode, document.querySelector('#clear').hidden]);
  await page.keyboard.press('Enter');
  check(early[0] === 'clear' && early[1] === true, `Enter pressed inside the card delay (mode ${early[0]}, card hidden ${early[1]})`);
  await page.waitForSelector('#clear[data-mode="descent"]:not([hidden])', { timeout: 5000 }).catch(() => {});
  const card = await page.evaluate(() => [document.body.dataset.state, document.querySelector('#clear .stamp').textContent, document.querySelector('#clear .stats').textContent]);
  check(card[0] === 'clear' && card[1] === 'FLOOR 1' && /Floor 2 next with 3 hearts/.test(card[2]), `floor 1 cleared on its witness shows the floor card (${card.join(' | ')})`);
  await sleep(1000);
  await page.screenshot({ path: OUT + 'smoke-descent-card.png' });

  // M at the card and back: the same card, never a replay of floor 1.
  await page.keyboard.press('KeyM');
  await page.waitForSelector('body[data-world="1"]', { timeout: 2000 }).catch(() => {});
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.body.dataset.world && document.body.dataset.state === 'clear', { timeout: 2000 }).catch(() => {});
  const back = await page.evaluate(() => [document.body.dataset.state, document.body.dataset.descentCard, document.body.dataset.descent, document.querySelector('#clear').hidden]);
  check(back[0] === 'clear' && back[1] === 'FLOOR 1' && /:1:/.test(back[2]) && back[3] === false, `the map at the floor card comes back to the card (${back.join(' | ')})`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /:2:/.test(document.body.dataset.descent ?? '') && document.body.dataset.state === 'play', { timeout: 3000 }).catch(() => {});
  const f2 = await page.evaluate(() => [document.body.dataset.descent, window.tb.room.name, window.tb.run.snap.hp]);
  check(/:2:/.test(f2[0]) && f2[1] === 'Descent floor 2/10' && f2[2] === 3, `Enter plays floor 2 with the HP carried (${f2.join(' | ')})`);
  await sleep(300);
  await page.screenshot({ path: OUT + 'smoke-descent-floor2.png' });

  // A beat on floor 2, then M: the attempt is forfeit, and the card is there when the map closes.
  await pressOnBeat(page, 'KeyZ');
  await page.waitForFunction(() => window.tb.run.log.length >= 1, { timeout: 2000 }).catch(() => {});
  await page.keyboard.press('KeyM');
  await page.waitForSelector('body[data-world="1"]', { timeout: 2000 }).catch(() => {});
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.body.dataset.state === 'over', { timeout: 2000 }).catch(() => {});
  const forfeit = await page.evaluate(() => [document.body.dataset.state, document.body.dataset.descentCard, document.querySelector('#clear .stats').textContent]);
  check(forfeit[0] === 'over' && forfeit[1] === 'FORFEIT' && /left floor 2 mid-run/.test(forfeit[2]), `the map mid-floor forfeits the attempt (${forfeit.join(' | ')})`);
  await page.keyboard.press('KeyR');
  await page.waitForFunction((a) => document.body.dataset.descent?.endsWith(`:1:${a + 1}`), { timeout: 3000 }, attempt).catch(() => {});
  const again = await page.evaluate(() => document.body.dataset.descent);
  check(again?.endsWith(`:1:${attempt + 1}`), `R restarts the whole attempt (${again})`);
  // The floor-1 clear is now this browser's best: floor 1 races it as a ghost.
  const ghost = await page.evaluate(() => [!document.querySelector('#race').hidden, document.querySelector('#race .head').textContent]);
  check(ghost[0] && /Your best on floor 1/.test(ghost[1]), `floor 1 races the local best (${ghost[1]})`);

  // The sign-in modal (its body flag: this build has no hub, so the panel itself cannot open) and the
  // Tavern chat box with the keyboard each hold the beats mid-floor; letting go goes on from the same beat.
  await pressOnBeat(page, 'KeyZ');
  await page.waitForFunction(() => window.tb.run.log.length >= 1, { timeout: 2000 }).catch(() => {});
  const held = await page.evaluate(async () => {
    const tb = window.tb;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const grew = async (n) => {
      // After a hold the two-beat count-in comes first: the first step is 2 to 3 beats on (640 to 960 ms).
      for (let i = 0; i < 150 && tb.run.log.length <= n; i++) await wait(20);
      return tb.run.log.length;
    };
    const out = {};
    document.body.dataset.modal = '1';
    await wait(50);
    const m0 = tb.run.log.length;
    await wait(1500);
    out.modal = [m0, tb.run.log.length, document.body.dataset.paused, document.querySelector('#held').hidden];
    delete document.body.dataset.modal;
    out.afterModal = [await grew(m0), document.body.dataset.paused ?? '', tb.mode];
    // The Tavern box when this build has one; else (no Tavern set: its form is hidden) a text field put in the same panel.
    let input = document.querySelector('.chat-input');
    input.focus();
    out.field = document.activeElement === input ? 'chat' : 'stand-in';
    if (out.field === 'stand-in') {
      input = Object.assign(document.createElement('input'), { type: 'text' });
      document.querySelector('#social-panel').append(input);
      input.focus();
    }
    await wait(50);
    const c0 = tb.run.log.length;
    await wait(1500);
    out.chat = [c0, tb.run.log.length, document.body.dataset.paused, document.activeElement === input];
    input.blur();
    out.afterChat = [await grew(c0), document.body.dataset.paused ?? '', tb.mode];
    if (out.field === 'stand-in') input.remove();
    return out;
  });
  check(
    held.modal[0] === held.modal[1] && held.modal[2] === 'modal' && held.modal[3] === false && held.afterModal[0] === held.modal[1] + 1 && held.afterModal[1] === '' && held.afterModal[2] === 'play',
    `the sign-in modal holds the beats mid-floor and closing it goes on from the same beat (${JSON.stringify([held.modal, held.afterModal])})`,
  );
  check(
    held.chat[3] === true && held.chat[0] === held.chat[1] && held.chat[2] === 'typing' && held.afterChat[0] === held.chat[1] + 1 && held.afterChat[1] === '' && held.afterChat[2] === 'play',
    `a panel text field (${held.field}) with the keyboard holds the beats mid-floor and leaving it goes on (${JSON.stringify([held.chat, held.afterChat])})`,
  );
  // A fresh attempt for the death-hold check below.
  await page.keyboard.press('KeyR');
  await page.waitForFunction(() => window.tb.run.log.length === 0 && document.body.dataset.state === 'play', { timeout: 3000 }).catch(() => {});

  // M during the death hold: forfeit, never a fresh floor 1. A death route is found with the sim itself.
  const deathLog = await page.evaluate((d) => {
    const f = JSON.parse(window.tbFloor(d, 1));
    for (let k = 1; k <= 30; k++) {
      for (const a of '12345678') {
        const log = a.repeat(k);
        if (JSON.parse(window.tbRun(f.grid, f.props, f.objective, 0, log, 3)).reason === 'dead') return log;
      }
    }
    return '';
  }, Number(started[0]?.split(':')[0]));
  if (deathLog) {
    await driveLog(page, deathLog);
    await page.waitForFunction(() => document.body.dataset.state === 'dying', { timeout: 3000, polling: 'raf' }).catch(() => {});
    const dying = await page.evaluate(() => document.body.dataset.state);
    await page.keyboard.press('KeyM');
    await page.waitForSelector('body[data-world="1"]', { timeout: 2000 }).catch(() => {});
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.body.dataset.state === 'over', { timeout: 2000 }).catch(() => {});
    const died = await page.evaluate(() => [document.body.dataset.state, document.body.dataset.descentCard]);
    check(dying === 'dying' && died[0] === 'over' && died[1] === 'FORFEIT', `the map during the death hold forfeits (log ${deathLog}, was ${dying}, now ${died.join(' | ')})`);
  } else {
    check(true, 'skipped the death-hold check: no single-key death route on this floor');
  }

  // A live attempt (R: a new one on floor 1), then the dare link in the same page.
  const before = await page.evaluate(() => document.body.dataset.descent);
  await page.keyboard.press('KeyR');
  await page.waitForFunction((b) => document.body.dataset.descent !== b && document.body.dataset.state === 'play', { timeout: 3000 }, before).catch(() => {});
  const live = await page.evaluate(() => document.querySelector('.descent-sec').textContent);
  check(/Floor\s*1/.test(live) && /Attempt/.test(live), `the descent section shows the live attempt (${live})`);
  await page.goto(`${url}?debug#/dare/descent/${day}/1/0/3/${witness}`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.body.dataset.dare, { timeout: 5000 }).catch(() => {});
  const dare = await page.evaluate(() => [document.body.dataset.dare, document.querySelector('#race .head').textContent, document.querySelector('.descent-sec').textContent]);
  check(dare[0] === 'local' && /Beat this run: \d+ beats on floor 1/.test(dare[1]), `a descent dare link opens the floor race (${dare.slice(0, 2).join(' | ')})`);
  // Opened over a live attempt: the descent section shows today's status, never that attempt's floor counter.
  check(!/Floor\s*\d/.test(dare[2]) && !/Attempt/.test(dare[2]), `the descent section is not an attempt during a dare (${dare[2]})`);
}

async function openRoom(page, url, slug) {
  await page.goto(`${url}?debug&room=${slug}`, { waitUntil: 'load' });
  await page.waitForSelector('body[data-state="title"]', { timeout: 10000 });
}

/** Fakes the tab going hidden or visible (the real AudioContext still suspends and resumes). */
function setHidden(page, hidden) {
  return page.evaluate((hidden) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

/** Hide the tab with the music locked, show it again, and check the beat comes back promptly. */
async function pauseResume(page, url) {
  await openRoom(page, url, 'cellar');
  await page.keyboard.press('KeyZ'); // starts the run and the music
  await page.waitForFunction(() => window.tb.locked === true, { timeout: 5000 });
  await autoWait(page, true); // a wait on every beat, as a player keeping time would
  await sleep(600);
  await setHidden(page, true);
  await page.waitForFunction(() => document.body.dataset.paused === '1' && window.tb.audio.ctx.state === 'suspended', { timeout: 3000 });
  const frozen = await page.evaluate(() => window.tb.clock.lastBeat);
  await sleep(1500);
  const stillFrozen = await page.evaluate(() => window.tb.clock.lastBeat);
  check(stillFrozen === frozen, `qa: no beats while hidden (${frozen} -> ${stillFrozen})`);
  await setHidden(page, false);
  const t0 = performance.now();
  await page.keyboard.press('KeyX'); // any key unpauses
  const ok = await page
    .waitForFunction((b) => window.tb.clock.lastBeat > b, { timeout: 3000, polling: 'raf' }, frozen)
    .then(() => true)
    .catch(() => false);
  const ms = performance.now() - t0;
  const b1 = await page.evaluate(() => window.tb.clock.lastBeat);
  await sleep(2000);
  const b2 = await page.evaluate(() => window.tb.clock.lastBeat);
  await autoWait(page, false);
  const after = await page.evaluate(() => [window.tb.audio.ctx.state, window.tb.locked]);
  check(ok && ms < 500, `qa: first beat ${ms.toFixed(0)} ms after showing the tab`);
  check(b1 - frozen <= 2, `qa: no jump over the paused time (beat ${frozen} -> ${b1})`);
  // A beat is 319 ms now (an 8th note at 94 BPM): 2 s holds 6 of them.
  check(b2 - b1 >= 5, `qa: steady beats for 2 s after resume (${b2 - b1} beats, audio ${after[0]}, locked ${after[1]})`);
}

/** Visual QA captures: a fall, a death by damage and its rewind, then every launch room played through its proof. */
async function qa(page, url) {
  await pauseResume(page, url);

  // Fall: The Leap has a pit two tiles east of the start; Right on the beat until the hero drops in.
  await openRoom(page, url, 'leap');
  await page.keyboard.press('KeyZ'); // starts the game, not judged
  for (let i = 0; i < 4 && (await page.evaluate(() => document.body.dataset.state)) !== 'dying'; i++) await pressOnBeat(page, 'ArrowRight');
  await page.waitForSelector('body[data-state="dying"]', { timeout: 5000 });
  await sleep(250);
  await page.screenshot({ path: OUT + 'qa-fall.png' });
  await page.waitForSelector('body[data-state="play"]', { timeout: 4000 });
  check(true, 'qa: falling into a pit rewinds and restarts');

  // Damage: in Cellar Door, stop beside the slime and let it hit three times.
  await openRoom(page, url, 'cellar');
  await page.keyboard.press('KeyZ');
  await driveLog(page, '22222233');
  await page.waitForSelector('body[data-state="dying"]', { timeout: 12000 });
  await sleep(120);
  await page.screenshot({ path: OUT + 'qa-death.png' });
  await page.waitForSelector('body[data-state="rewind"]', { timeout: 3000 });
  await sleep(450);
  await page.screenshot({ path: OUT + 'qa-rewind.png' });
  await page.waitForSelector('body[data-state="play"]', { timeout: 3000 });
  check(true, 'qa: death by damage rewinds and restarts');

  // Each room's proof, plus the moment worth a screenshot (a telegraph on screen).
  const rooms = {
    cellar: ['2222223344444433222222', 's.beat >= 8'],
    leap: ['262222611115', 's.beat >= 7'],
    waltz: ['1444444444112222222011144444444', 's.beat >= 4'],
    gallery: ['11500000100000', 's.mons.some((m) => m.aim)'],
    // The exact proof, opening waits included: Z starts the run with a logged wait.
    gate: ['0054404502225', 's.mons.some((m) => m.k === 3 && m.wind > 0)'],
    bridge: ['22622226333448440483332622226', 's.projs.some((p) => p.fire) && s.beat >= 10'],
  };
  for (const [slug, [proof, when]] of Object.entries(rooms)) {
    await openRoom(page, url, slug);
    await page.keyboard.press('KeyZ'); // starts the game, not judged
    const driving = driveLog(page, proof);
    await page.waitForFunction(`(() => { const s = window.tb.run.snap; return ${when}; })()`, { timeout: 25000, polling: 'raf' });
    await page.screenshot({ path: OUT + `qa-${slug}.png` });
    await driving;
    await page.waitForSelector('body[data-state="clear"]', { timeout: 5000 }).catch(() => {});
    const got = await page.evaluate(() => [document.body.dataset.state, document.querySelector('#clear').dataset.log]);
    check(got[0] === 'clear' && got[1] === proof, `qa: ${slug} cleared, recorded log equals the proof char for char (state=${got[0]}, log=${got[1]})`);
  }
  await sleep(1300);
  await page.screenshot({ path: OUT + 'qa-clear-bridge.png' });

  // A sim exception mid-run shows the error panel with a reload hint (not a frozen page).
  await openRoom(page, url, 'cellar');
  await page.keyboard.press('ArrowRight'); // starts the game, not judged
  crashDrill = true;
  await page.evaluate(() => {
    window.tbStep = () => {
      throw new Error('smoke: simulated sim crash');
    };
  });
  // Right on the first judged beat: its step throws.
  await pressOnBeat(page, 'ArrowRight', 1, { settle: false }).catch(() => {});
  const shown = await page
    .waitForFunction(() => document.body.dataset.state === 'error' && !document.querySelector('#boot-error').hidden, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  const msg = await page.$eval('#boot-error', (el) => el.textContent);
  await page.screenshot({ path: OUT + 'qa-error.png' });
  check(shown && /Reload the page/.test(msg), `qa: a sim exception shows the error panel (${msg})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
