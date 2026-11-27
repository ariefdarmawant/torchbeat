// Shared helper of the browser smoke scripts: presses keys on the beat.
//
// A step only happens when the key goes down inside the beat window (8th notes
// at 94 BPM, 319 ms apart, plus or minus 110 ms), so the scripts cannot hold a
// key or sleep a fixed time. The helper runs inside the page, next to the
// game: it reads `window.tb.beatInfo()` (the grid time of the next step, in
// performance.now() time), waits until PRE_MS before it, and dispatches the
// key events at once. Nothing depends on the round trip between Node and Chrome.
//
// Success is read from the game itself (the run's log), never from a sleep:
// a press that does not become a step throws, nothing is retried.
//
//   installBeat(page)                      once per page, before the first goto
//   pressOnBeat(page, code, beatsAhead=1)  one key (or a chord: an array) on the next beat, or the one after
//   driveLog(page, log, { stopAfter })     a whole log, one action per beat, from the first judged beat
//   offBeat(page, code, presses=1)         presses between two beats: one is ignored, two (mashing) stumble the next beat
//   autoWait(page, on)                     presses Z on every beat until switched off

const PAGE_JS = `
(() => {
  const PRE_MS = 40;
  const tick = (ms) => new Promise((r) => setTimeout(r, ms));
  const KEY = { 1: 'ArrowUp', 2: 'ArrowRight', 3: 'ArrowDown', 4: 'ArrowLeft' };
  const send = (code, type) => window.dispatchEvent(new KeyboardEvent(type, { code }));

  /** The keys one logged action takes: a dash is Shift held with the direction. */
  const chord = (c) => {
    const a = Number(c);
    if (a === 0) return ['KeyZ'];
    const k = KEY[((a - 1) & 3) + 1];
    return a >= 5 ? ['ShiftLeft', k] : [k];
  };

  /** Down in order, then up in reverse, in one task: one window. */
  const tap = (codes) => {
    for (const c of codes) send(c, 'keydown');
    for (const c of [...codes].reverse()) send(c, 'keyup');
  };

  const judging = () => {
    const tb = window.tb;
    if (!tb || tb.mode !== 'play' || document.body.dataset.paused || tb.clock.paused || !tb.clock.running) return false;
    const i = tb.beatInfo();
    return i.countIn === 0 && !i.locking;
  };

  /** Resolves when presses are judged again (after a start, a count-in or a resume) and the grid has settled. */
  const ready = async (ms) => {
    const end = performance.now() + ms;
    while (!judging()) {
      if (performance.now() > end) throw new Error('beat: judging never started (' + JSON.stringify(window.tb?.beatInfo?.()) + ', mode ' + window.tb?.mode + ')');
      await tick(8);
    }
    // Judging can start on the perf grid when the music is slow to lock (the 2 s fallback); the lock then moves
    // the grid under a press timed from the old one. Let the music lock first when there is music to lock to.
    const au = window.tb.audio;
    while (au?.hasMusic && !window.tb.locked && performance.now() < end) await tick(8);
  };

  /** Waits for the grid time of the beat 'ahead' beats after the next one, minus PRE_MS. */
  const until = async (ahead) => {
    for (;;) {
      const i = window.tb.beatInfo();
      const at = i.nextAt + ahead * i.period - PRE_MS;
      const wait = at - performance.now();
      if (wait <= 0) return i;
      await tick(Math.min(wait, 8));
    }
  };

  const grew = async (n, ms) => {
    const end = performance.now() + ms;
    const run = () => window.tb.run;
    while (run().log.length <= n) {
      if (run().state === 'won' || run().state === 'dead') return;
      if (performance.now() > end) {
        const tb = window.tb;
        throw new Error('beat: the press did not make a step (log stayed at ' + n + ', run ' + run().state + ') ' + JSON.stringify({ info: tb.beatInfo(), now: performance.now(), locked: tb.locked, mode: tb.mode, trace: (tb.trace ?? []).slice(-14) }));
      }
      await tick(8);
    }
  };

  window.__tbBeat = {
    PRE_MS,
    ready,
    press: async (codes, ahead, settle) => {
      await ready(15000);
      const i = await until(ahead);
      const stamp = performance.now();
      tap(codes);
      const target = i.next + ahead;
      if (settle) {
        // Back only once the beat this press belongs to has stepped, so the next call cannot press into the same window.
        const end = performance.now() + (ahead + 3) * i.period;
        while (window.tb.beatInfo().next <= target) {
          if (performance.now() > end) throw new Error('beat: beat ' + target + ' never stepped after the press');
          await tick(8);
        }
      }
      return { beat: target, early: i.nextAt + ahead * i.period - stamp };
    },
    /** One action of a log: ready, press on the next beat, then wait for the run to take it. */
    action: async (c) => {
      const before = window.tb.run.log.length;
      await ready(15000);
      await until(0);
      tap(chord(c));
      await grew(before, 4 * window.tb.beatInfo().period);
    },
    offBeat: async (code, presses = 1) => {
      await ready(15000);
      // Presses 40 ms apart, centred half a period from the next step: all outside both 110 ms windows.
      const lead = (presses - 1) * 20;
      for (;;) {
        const i = window.tb.beatInfo();
        const d = i.nextAt - performance.now();
        if (Math.abs(d - (i.period / 2 + lead)) <= 8) {
          tap([code]);
          for (let k = 1; k < presses; k++) {
            await tick(40);
            tap([k % 2 ? 'ArrowUp' : code]);
          }
          return { toNext: d, period: i.period };
        }
        await tick(3);
      }
    },
    auto: null,
    autoWait: (on) => {
      if (!on) {
        if (window.__tbBeat.auto) window.__tbBeat.auto.stop = true;
        window.__tbBeat.auto = null;
        return;
      }
      if (window.__tbBeat.auto) return;
      const a = { stop: false };
      window.__tbBeat.auto = a;
      (async () => {
        while (!a.stop) {
          if (!judging()) {
            await tick(8);
            continue;
          }
          const i = await until(0);
          if (a.stop) break;
          tap(['KeyZ']);
          // The next call to until(0) must wait for the step this press belongs to.
          const n = i.next;
          while (!a.stop && window.tb.beatInfo().next <= n) await tick(8);
        }
      })();
    },
  };
  window.__tbBeat.chord = chord;
  window.__tbBeat.tap = tap;
  window.__tbBeat.until = until;
  window.__tbBeat.grew = grew;
  window.__tbBeat.tick = tick;
  window.__tbBeat.judging = judging;
})();
`;

/** Defines window.__tbBeat in every document the page opens from now on. */
export function installBeat(page) {
  return page.evaluateOnNewDocument(PAGE_JS);
}

/**
 * Presses `code` (a key code, or an array pressed together, modifier first) on the
 * next beat, or `beatsAhead - 1` beats after it. Returns once that beat has stepped
 * (`settle: false`: as soon as the keys are down). Throws when it never steps.
 */
export function pressOnBeat(page, code, beatsAhead = 1, { settle = true } = {}) {
  const codes = Array.isArray(code) ? code : [code];
  return page.evaluate((codes, ahead, settle) => window.__tbBeat.press(codes, ahead - 1, settle), codes, beatsAhead, settle);
}

/** Plays a log from the first judged beat, one action per beat; resolves when its last action was taken. */
export function driveLog(page, log, { stopAfter = log.length } = {}) {
  return page.evaluate(
    async (log, stop) => {
      const b = window.__tbBeat;
      for (let k = 0; k < Math.min(log.length, stop); k++) {
        if (window.tb.run.state === 'won' || window.tb.run.state === 'dead') return;
        await b.action(log[k]);
      }
    },
    log,
    stopAfter,
  );
}

/** One press (or `presses` of them, 40 ms apart) half a beat from the nearest beats, outside the window. Returns how far the first was from the next step, in ms. */
export function offBeat(page, code, presses = 1) {
  return page.evaluate((c, n) => window.__tbBeat.offBeat(c, n), code, presses);
}

/** Presses Z on every beat until switched off. */
export function autoWait(page, on) {
  return page.evaluate((on) => window.__tbBeat.autoWait(on), on);
}
