// Torchbeat client: boots the sim, art and audio, then runs the play loop.
// Flow: the page opens on Cellar Door behind a title card; the first key starts
// the audio and the beat, and after a short count-in the first press on the
// beat starts the run (src/game/beatloop.ts judges every press). R restarts,
// death rewinds the last two seconds then restarts, a clear shows the CLEAR
// stamp, stars and "Next room". M opens the world map (src/ui/shell.ts owns
// the map, races, dares, sign-in and saves) and F the Forge, the room editor
// (src/forge). D on the title card (or its button, or the map's) starts the
// Daily Descent, which the shell runs: a death there ends the attempt on a card
// instead of rewinding. The sign-in modal and a text field with the keyboard
// pause a run in play (src/game/hold.ts).

import '@fontsource/pixelify-sans/latin-400.css';
import './style.css';
import { Clock, perfTime } from './game/clock';
import { nudgeOffset, offsetLabel, type PressKey } from './game/judge';
import { BeatLoop, type BeatInfo, type Stepped } from './game/beatloop';
import { ROOMS } from './game/rooms';
import { Run, type BeatResult, type EndReason, type RunOpts } from './game/run';
import { FrameLoop } from './game/loop';
import { BeatHold, buttonTakesKey, holdReason, isTextEntry, startsFromTitle, type HoldReason } from './game/hold';
import { EV, T, loadSim, type SimApi, type Snapshot } from './game/simbridge';
import { Atlas } from './render/atlas';
import { Renderer, type BeatView } from './render/renderer';
import { ringPhase } from './render/fx';
import { spikeState } from './render/scene';
import { AudioEngine, stepMs, type Sfx } from './audio/audio';
import { Split, raceVerdict, type GhostPath } from './game/ghost';
import type { Room } from './game/rooms';
import type { SkinId } from './game/progress';
import { Shell } from './ui/shell';
import { Panels, type DescentView, type RoomView } from './ui/panels';
import { laneWarnings, type LaneWarning } from './render/lane';

const BASE = import.meta.env.BASE_URL;
const DEATH_HOLD_MS = 380;
const REWIND_MS = 1200;
const REWIND_SPAN_MS = 2000;
const CLEAR_DELAY_MS = 200;
/** Fallback beat when the audio manifest is missing: an 8th note at 94 BPM. */
const DEFAULT_BEAT_MS = stepMs(94);

/** over: a run that ended for good (a descent death) shows the shell's card; R or Enter go on from there. */
type Mode = 'title' | 'play' | 'dying' | 'rewind' | 'clear' | 'over' | 'menu';

/** A race: the ghost run to draw and the line shown above the board. */
export interface RaceSetup {
  path: GhostPath;
  header: string;
}

/** What the shell (map, saves, races) hooks into. */
export interface AppHooks {
  map(): void;
  next(): void;
  forge(): void;
  /** Starts the Daily Descent. */
  descent(): void;
  /** R or Retry: true when the shell took it (a descent restarts the whole attempt). */
  restart(): boolean;
  /** A death (or out of time), once the death hold is over: true when the shell ends the run on its own card instead of the rewind. */
  over(reason: EndReason): boolean;
  /** What the shell knows about a room for the panels: its author and your best. */
  roomInfo(room: Room): Pick<RoomView, 'author' | 'best'>;
  /** The descent section as it stands for the room now loaded (null: leave it as it is). */
  descentView(): DescentView | null;
}

const KEYS: Record<string, PressKey> = {
  KeyZ: 'wait',
  Period: 'wait',
  ArrowUp: 1,
  KeyW: 1,
  ArrowRight: 2,
  KeyD: 2,
  ArrowDown: 3,
  KeyS: 3,
  ArrowLeft: 4,
  KeyA: 4,
  ShiftLeft: 'dash',
  ShiftRight: 'dash',
  Space: 'dash',
};

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

export class App {
  private mode: Mode = 'title';
  private run: Run;
  private race: RaceSetup | null = null;
  private split: Split | null = null;
  hooks: AppHooks = {
    map: () => undefined,
    next: () => undefined,
    forge: () => undefined,
    descent: () => undefined,
    restart: () => false,
    over: () => false,
    roomInfo: () => ({ author: null, best: null }),
    descentView: () => null,
  };
  /** The header, the side panels and the beat lane. */
  readonly panels: Panels;
  /** Threats the current snapshot telegraphs, for the lane. */
  private warnings: LaneWarning[] = [];
  /** The lane as last shown, its clock beat and whether it was a hit ('': redraw it on the next frame). */
  private laneKey = '';
  /** The clock beat last taken by an on-beat press: its lane tick lights. */
  private hitBeat = -1;
  private readonly clock: Clock;
  /** Judges presses against the beat and steps the run (facing, streak, count-in). */
  private readonly beats: BeatLoop;
  private locked = false;
  private audioStallSince = -1;
  private deathAt = 0;
  private rewindAt = 0;
  private rewindFrames: Snapshot[] = [];
  private clearAt = 0;
  private stepAt = -1e9;
  private dashReadyAt = -1e9;
  private paused = false;
  /** Bumped on every pause, so a resume that resolves after a newer pause is ignored. */
  private pauseSeq = 0;
  /** Pauses a run in play while the sign-in modal is open or a text field has the keyboard. */
  private readonly beatHold = new BeatHold();
  private readonly loop: FrameLoop;

  constructor(
    private readonly sim: SimApi,
    private readonly renderer: Renderer,
    private readonly audio: AudioEngine | null,
  ) {
    this.clock = new Clock(audio?.beatMs ?? DEFAULT_BEAT_MS, perfTime);
    this.beats = new BeatLoop(this.clock, () => this.run);
    // ?room=<slug> opens another launch room (handy for testing a room).
    const slug = new URLSearchParams(location.search).get('room');
    this.run = new Run(sim, ROOMS[Math.max(0, ROOMS.findIndex((r) => r.slug === slug))]!, 0);
    renderer.setRoom(this.run.room, this.run.snap);
    this.panels = new Panels(
      {
        runPanel: $('#run-panel'),
        socialPanel: $('#social-panel'),
        runToggle: $<HTMLButtonElement>('#run-toggle'),
        socialToggle: $<HTMLButtonElement>('#social-toggle'),
        roomName: $('#room-name'),
        roomBy: $('#room-by'),
        lane: $('#lane'),
        race: $('#race'),
        raceSlot: $('#race-slot'),
      },
      (n) => this.spriteEl(n),
    );
    this.syncPanels();
    this.layoutDom();
    this.setState('title');
    $('#title').hidden = false;

    // Every handler and frame runs under one guard: an exception shows a message instead of a dead page.
    this.loop = new FrameLoop((now) => this.frame(now), (e) => this.fatal(e));
    const g = this.loop.guard.bind(this.loop);
    addEventListener('keydown', (e) => g(() => this.onKeyDown(e)));
    addEventListener('keyup', (e) => g(() => this.onKeyUp(e)));
    addEventListener('blur', () => this.beats.releaseKeys());
    addEventListener('resize', () =>
      g(() => this.layoutDom()),
    );
    document.addEventListener('visibilitychange', () => g(() => this.onVisibility()));
    $('#clear').addEventListener('click', (e) =>
      g(() => {
        const act = (e.target as HTMLElement).closest('button')?.dataset.act;
        if (act === 'next') this.hooks.next();
        else if (act === 'retry') this.retry();
        else if (act === 'map') this.hooks.map();
      }),
    );
    $('#title [data-act="descent"]').addEventListener('click', () => g(() => this.startDescent()));
    $('#descent-btn').addEventListener('click', () => g(() => this.startDescent()));
    $('#forge-btn').addEventListener('click', () => g(() => this.hooks.forge()));
    const timing = $('#title .timing');
    timing.addEventListener('click', (e) =>
      g(() => {
        const act = (e.target as HTMLElement).closest('button')?.dataset.act;
        if (act === 'earlier' || act === 'later') this.nudgeTiming(act);
      }),
    );
    // The timing buttons do not keep the focus after a click, so the next key still starts the game.
    timing.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('button')) e.preventDefault();
    });
    this.showTiming();
    // Header and panel buttons do not keep the focus after a click, so Space and Enter stay game keys.
    $('#app').addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('button')) e.preventDefault();
    });
    this.loop.start();
  }

  private fatal(e: unknown): void {
    console.error('Torchbeat stopped', e);
    this.audio?.suspend();
    $('#clear').hidden = true;
    $('#paused').hidden = true;
    const err = $('#boot-error');
    err.textContent = `Something went wrong: ${e instanceof Error ? e.message : String(e)}. Reload the page to play again.`;
    err.hidden = false;
    $('#title').hidden = false;
    this.setState('error');
  }

  // ----- input -----

  private onKeyDown(e: KeyboardEvent): void {
    // The map or a panel has the keyboard.
    if (this.mode === 'menu' || document.body.dataset.modal) return;
    // A text field has the keyboard: what is typed there is not a move, a shortcut or a resume.
    if (isTextEntry(e.target instanceof HTMLElement ? e.target : null)) return;
    // A header or panel control reached with Tab takes its own Enter and Space.
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (t?.closest('#app') && t.matches('button, input, textarea, select, a[href]') && buttonTakesKey(e.code)) return;
    // On the title card, Tab moves to its buttons and Enter or Space press a focused one; any other key starts.
    if (this.mode === 'title' && !startsFromTitle(e.code, !!t?.closest('#title button'))) return;
    const key = KEYS[e.code];
    if (key !== undefined || e.code === 'Enter') e.preventDefault();
    if (e.repeat) return;
    if (this.paused) {
      this.unpause();
      return;
    }
    if (this.mode === 'title') {
      // D on the title card opens the descent; in play D moves right.
      if (e.code === 'KeyD') return this.startDescent();
      this.start();
    }

    switch (e.code) {
      case 'KeyR':
        this.retry();
        return;
      case 'KeyN':
        this.audio?.toggleMute();
        return;
      case 'KeyM':
        e.preventDefault();
        this.hooks.map();
        return;
      case 'KeyF':
        e.preventDefault();
        this.hooks.forge();
        return;
      case 'Enter':
        if (this.mode === 'clear' || this.mode === 'over') this.hooks.next();
        return;
    }
    if (key === undefined) return;
    // Judged at the key event's own time, so a handler that runs late still lands on its beat.
    // A late press may replay the beat the run just took, also the beat that killed it.
    const late = this.beats.press(key, e.timeStamp, this.mode === 'play' || this.mode === 'dying', e.code);
    if (this.trace) this.trace.push(['key', e.code, Math.round(e.timeStamp), Math.round(performance.now()), Math.round(this.clock.now()), late?.beat ?? null]);
    if (late) this.applyLate(late);
  }

  private onKeyUp(e: KeyboardEvent): void {
    const key = KEYS[e.code];
    if (key !== undefined) this.beats.release(key, e.code);
  }

  // ----- flow -----

  private start(): void {
    // A title card button that had the focus must not keep taking Enter and Space once the card is gone.
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('#title')) document.activeElement.blur();
    $('#title').hidden = true;
    this.setState('play');
    this.mode = 'play';
    this.clock.start();
    const au = this.audio;
    if (!au?.ctx) {
      // Silent: count in on the perf grid.
      this.beats.countIn();
      return;
    }
    // The music locks the grid first, so it never shifts under a waiting player.
    this.beats.awaitLock();
    void au.unlock().then(() =>
      this.loop.guard(() => {
        this.syncMusic();
        if (!this.locked && !au.hasMusic) this.beats.lockFailed();
      }),
    );
  }

  private startDescent(): void {
    if (this.mode === 'title') this.start();
    this.hooks.descent();
  }

  /** R or Retry: the shell's restart if it takes it, else this room from the start. */
  private retry(): void {
    if (!this.hooks.restart()) this.restart();
  }

  private restart(): void {
    this.run.restart();
    this.beats.reset();
    this.hitBeat = -1;
    this.renderer.reset(this.run.snap);
    this.split?.reset();
    this.showSplit();
    this.mode = 'play';
    $('#clear').hidden = true;
    this.setState('play');
    this.syncPanels();
  }

  get room(): Room {
    return this.run.room;
  }

  get relic(): number {
    return this.run.relic;
  }

  /** The race in progress, if any (kept when the same room is reloaded with another relic). */
  get currentRace(): RaceSetup | null {
    return this.race;
  }

  get started(): boolean {
    return this.mode !== 'title';
  }

  /** The current run's input log so far. */
  get runLog(): string {
    return this.run.log.text;
  }

  /** The current run has taken a beat (it may be playing, won, dying or dead). */
  get runStarted(): boolean {
    return this.run.state !== 'armed';
  }

  /** A clear still waiting out its short delay shows its card now, so a menu taking over cannot lose it. */
  settle(): void {
    if (this.mode === 'clear' && this.clearAt > 0) {
      this.clearAt = 0;
      this.showClear();
    }
  }

  /** Shows the clear card again (a descent card after a menu closed): no beats step; Enter or R go on from it. */
  showCard(over: boolean): void {
    this.mode = over ? 'over' : 'clear';
    this.clearAt = 0;
    this.beats.releaseKeys();
    this.beats.clearPresses();
    $('#clear').hidden = false;
    this.setState(this.mode);
  }

  /**
   * Loads a room with a relic, optionally racing a ghost; opts carries a
   * descent floor's HP and beat cap. Behind the title card it waits for the
   * first key.
   */
  play(room: Room, relic: number, race: RaceSetup | null, opts: RunOpts = {}): void {
    const fresh = new Run(this.sim, room, relic, opts);
    this.run.free();
    this.run = fresh;
    this.race = race;
    this.split = race ? new Split(race.path) : null;
    this.renderer.setRoom(room, this.run.snap);
    this.renderer.setGhost(race?.path ?? null);
    $('#race').hidden = !race;
    $('#race .head').textContent = race?.header ?? '';
    this.layoutDom();
    if (this.mode === 'title') {
      this.renderer.reset(this.run.snap);
      this.showSplit();
      this.syncPanels();
      return;
    }
    this.restart();
  }

  /** The map (or a panel) takes over: no beats step, the run waits armed. */
  setMenu(open: boolean): void {
    if (open) {
      if (this.mode === 'title') this.start();
      this.run.restart();
      this.renderer.reset(this.run.snap);
      this.beats.releaseKeys();
      this.beats.clearPresses();
      $('#clear').hidden = true;
      this.mode = 'menu';
      this.setState('menu');
      this.syncPanels();
    } else if (this.mode === 'menu') {
      this.restart();
    }
  }

  setSkin(skin: SkinId): void {
    this.renderer.skin = skin;
  }

  sfx(name: Sfx): void {
    this.audio?.play(name);
  }

  blip(freq: number, dur = 0.05): void {
    this.audio?.blip(freq, dur);
  }

  /**
   * The beat for the visuals and the smoke helper: the period, the next beat
   * and when it falls due (performance.now() time), the last beat's verdict,
   * the on-beat streak, and the count-in.
   */
  beatInfo(): BeatInfo {
    return this.beats.info();
  }

  /** The timing offset as the control shows it ("Timing +20 ms": the window 20 ms later). */
  get timingLabel(): string {
    return offsetLabel(this.beats.offsetMs);
  }

  /** Earlier or Later on a timing control: moves the beat window 10 ms and saves it for this browser. */
  nudgeTiming(way: 'earlier' | 'later'): void {
    this.beats.offsetMs = nudgeOffset(this.beats.offsetMs, way);
    this.showTiming();
  }

  /** Every timing control on the page (the title card's, the map's) shows the current offset. */
  private showTiming(): void {
    const label = this.timingLabel;
    document.querySelectorAll<HTMLElement>('.timing-value').forEach((el) => {
      el.textContent = label;
    });
  }

  /** The live split against the ghost, above the board. */
  private showSplit(): void {
    const el = $('#race .split');
    const d = this.split?.current ?? null;
    el.dataset.tone = d === null || d === 0 ? 'even' : d > 0 ? 'behind' : 'ahead';
    const n = (k: number) => `${k} ${k === 1 ? 'beat' : 'beats'}`;
    el.textContent = d === null ? 'Ghost ready' : d === 0 ? 'Level with the ghost' : d > 0 ? `Ghost ahead by ${n(d)}` : `Ghost behind by ${n(-d)}`;
  }

  private onVisibility(): void {
    if (document.hidden) {
      this.beats.releaseKeys(); // keyups for keys let go while hidden never arrive
      if (!this.clock.running) return;
      this.clock.setHidden(true);
      this.pause();
    } else {
      this.clock.setHidden(false);
    }
  }

  /**
   * Paused (hidden tab, or a frame stall too long to catch up): no beats, the
   * board hidden, audio suspended. A hold (the sign-in modal, a text field)
   * pauses the same way but leaves the page in view, with a line on the board.
   */
  private pause(hold: HoldReason | null = null): void {
    this.pauseSeq++;
    this.paused = true;
    this.beats.pause(); // nothing is judged until the count-in after the resume
    this.audio?.suspend();
    if (hold) {
      const held = $('#held');
      held.textContent = hold === 'modal' ? 'Paused while you sign in' : 'Paused while you type. Click the board to play on.';
      held.hidden = false;
    } else {
      $('#held').hidden = true;
      $('#paused').hidden = false;
    }
    document.body.dataset.paused = hold ?? '1';
  }

  /** Pauses a run in play while the page holds the beats, and resumes it from the same beat when the hold lifts. */
  private syncHold(): void {
    const reason = holdReason({ modal: !!document.body.dataset.modal, active: document.activeElement as HTMLElement | null });
    const act = this.beatHold.step(reason, { playing: this.mode === 'play' && this.clock.running, paused: this.paused, hidden: document.hidden });
    if (act === 'pause') {
      this.clock.hold();
      this.pause(reason);
    } else if (act === 'resume') {
      this.unpause();
    }
  }

  /**
   * Resumes on a key. The clock waits for the audio context to run again: its
   * heard time stood still while suspended, and reading it before the context
   * restarts would misplace the beat grid. Judging restarts after a two-beat
   * count-in, so the resume is never a miss.
   */
  private unpause(): void {
    this.paused = false;
    $('#paused').hidden = true;
    $('#held').hidden = true;
    delete document.body.dataset.paused;
    this.beats.releaseKeys();
    const seq = this.pauseSeq;
    const go = () => {
      if (this.paused || seq !== this.pauseSeq) return;
      this.clock.resume();
      this.beats.countIn();
      this.audioStallSince = -1;
    };
    if (this.audio) void this.audio.resume().then(() => this.loop.guard(go));
    else go();
  }

  // ----- beats -----

  private frame(_t: number): void {
    const now = performance.now();
    this.syncHold();
    if (!this.paused) {
      this.watchAudio(now);
      this.tick();
      this.sequences(now);
    }
    if (!this.locked) this.syncMusic();
    this.syncLane();
    this.draw(now);
  }

  trace: unknown[] | null = null;

  private tick(): void {
    const due = this.clock.poll();
    if (due === 'stall') {
      this.trace?.push(['stall', Math.round(performance.now())]);
      this.pause();
      return;
    }
    // A long frame may leave up to four beats due: each is judged like any beat, in order.
    for (const b of due) {
      this.trace?.push(['beat', b, Math.round(performance.now()), Math.round(this.clock.beatTime(b)), Math.round(this.clock.now())]);
      const s = this.beats.beat(b, this.mode === 'play');
      if (!s) continue;
      if (s.judged.verdict === 'miss') this.audio?.play('bump');
      this.judged(s);
      if (s.res) this.present(s.res, null);
    }
  }

  /** A beat the run took: the ring's flash or the miss mark, the lane's tick, the streak. */
  private judged(s: Stepped): void {
    this.renderer.judged(s.judged.verdict, performance.now());
    if (s.judged.verdict === 'hit') this.hitBeat = s.beat;
    else if (this.hitBeat === s.beat) this.hitBeat = -1;
    this.panels.update({ streak: this.beats.info().streak });
  }

  /** A press late in the window replayed the beat the run just took. */
  private applyLate(s: Stepped): void {
    if (!s.res) return;
    this.mode = 'play';
    this.setState('play');
    this.judged(s);
    this.present(s.res, s.undone);
  }

  private present(res: BeatResult, undone: BeatResult | null): void {
    const now = performance.now();
    this.renderer.beat(res, now);
    if (this.race) {
      const t = this.run.log.length;
      this.renderer.ghostBeat(t, now);
      this.split!.update(t, res.snap.hx, res.snap.hy);
      this.showSplit();
    }
    this.sounds(res, undone);
    this.stepAt = now;
    if (res.snap.dashCd === 0 && res.prev.dashCd > 0) this.dashReadyAt = now;
    this.syncRun(res.snap);
    if (this.run.state === 'won') {
      this.mode = 'clear';
      this.clearAt = now + CLEAR_DELAY_MS;
      this.beats.clearPresses();
    } else if (this.run.state === 'dead') {
      this.mode = 'dying';
      this.deathAt = now;
      this.setState('dying');
    }
  }

  /** Death hold, rewind playback, and the delayed clear card. */
  private sequences(now: number): void {
    if (this.mode === 'dying' && now - this.deathAt > DEATH_HOLD_MS && this.hooks.over(this.run.endReason)) {
      this.mode = 'over';
      this.beats.clearPresses();
      this.setState('over');
      return;
    }
    if (this.mode === 'dying' && now - this.deathAt > DEATH_HOLD_MS) {
      const keep = Math.ceil(REWIND_SPAN_MS / this.clock.period) + 1;
      this.rewindFrames = this.run.history.slice(-keep);
      this.rewindAt = now;
      this.mode = 'rewind';
      this.setState('rewind');
    }
    if (this.mode === 'rewind') {
      const frames = this.rewindFrames;
      const p = (now - this.rewindAt) / REWIND_MS;
      if (p >= 1 || frames.length < 2) {
        this.restart();
        return;
      }
      // Ease in and out so the rewind gathers speed and settles on the spawn-side frame.
      const q = p * p * (3 - 2 * p);
      const pos = q * (frames.length - 1);
      const i = Math.min(frames.length - 2, Math.floor(pos));
      const n = frames.length - 1;
      this.renderer.rewind(frames[n - i]!, frames[n - i - 1]!, pos - i);
    }
    if (this.mode === 'clear' && this.clearAt > 0 && now >= this.clearAt) {
      this.clearAt = 0;
      this.showClear();
    }
  }

  // ----- clear -----

  private showClear(): void {
    const run = this.run;
    const snap = run.snap;
    const beats = run.log.length;
    // A room on test-play in the Forge has no par yet (par 0): no par star or split.
    const par = run.room.par;
    const stars = [
      { on: true, label: 'Clear' },
      { on: snap.damage === 0, label: 'Flawless' },
      ...(par > 0 ? [{ on: beats <= par, label: 'Par' }] : []),
    ];
    const el = $('#clear');
    el.dataset.log = run.log.text;
    el.dataset.room = run.room.id;
    const starsEl = el.querySelector<HTMLElement>('.stars')!;
    starsEl.replaceChildren(
      ...stars.map((s, i) => {
        const d = document.createElement('div');
        d.className = `star${s.on ? ' on' : ''}`;
        d.style.animationDelay = `${250 + i * 140}ms`;
        d.append(this.spriteEl(s.on ? 'star' : 'star_empty'), s.label);
        return d;
      }),
    );
    const verdict = el.querySelector<HTMLElement>('.race-result')!;
    verdict.hidden = !this.race;
    if (this.race) {
      const v = raceVerdict(beats, this.race.path.beats);
      const n = `${v.by} ${v.by === 1 ? 'beat' : 'beats'}`;
      verdict.dataset.outcome = v.outcome;
      verdict.textContent = v.outcome === 'won' ? `You beat the ghost by ${n}.` : v.outcome === 'lost' ? `The ghost wins by ${n}.` : 'Dead heat with the ghost.';
    }
    const split = beats - par;
    const stats = el.querySelector<HTMLElement>('.stats')!;
    const splitText = split === 0 ? 'on par' : split < 0 ? `${-split} under par` : `${split} over par`;
    stats.innerHTML = '';
    if (par > 0) {
      stats.append(`${beats} beats, par ${par}. `);
      const sp = document.createElement('span');
      sp.className = split <= 0 ? 'under' : 'over';
      sp.textContent = splitText.charAt(0).toUpperCase() + splitText.slice(1) + '.';
      stats.append(sp);
    } else {
      stats.append(`${beats} beats.`);
    }
    el.hidden = false;
    this.setState('clear');
    this.audio?.play('clear_stamp');
    stars.forEach((s, i) => {
      if (s.on) this.audio?.blip(660 * Math.pow(1.26, i), 0.07, 0.25 + i * 0.14, 0.08);
    });
    // Kept for submission (Task 13 listens for this).
    window.dispatchEvent(
      new CustomEvent('torchbeat:clear', {
        detail: { roomId: run.room.id, relic: run.relic, log: run.log.text, beats, damage: snap.damage, kills: snap.kills, chest: snap.chest },
      }),
    );
  }

  spriteEl(name: string): HTMLElement {
    const f = this.renderer.atlasFrame(name);
    const d = document.createElement('div');
    d.className = 'sprite';
    d.style.backgroundImage = `url(${BASE}atlas.png)`;
    d.style.backgroundSize = `calc(var(--px) * ${this.renderer.atlasSize.w}) calc(var(--px) * ${this.renderer.atlasSize.h})`;
    d.style.backgroundPosition = `calc(var(--px) * ${-f.x}) calc(var(--px) * ${-f.y})`;
    return d;
  }

  // ----- audio -----

  private sounds(res: BeatResult, undone: BeatResult | null): void {
    const au = this.audio;
    if (!au) return;
    // A late re-play only sounds what the undone beat did not already sound.
    const ev = undone ? res.snap.ev & ~undone.snap.ev : res.snap.ev;
    if (ev & EV.Shove) au.play('shove');
    else if (ev & EV.Dash) au.play('dash');
    else if (ev & EV.Move) au.play('step');
    if (ev & EV.Bump) au.play('bump');
    if (ev & EV.Kill) au.play('kill');
    else if (ev & EV.Hit) au.play('hit');
    if (ev & EV.Hurt) au.play('hurt');
    if (ev & EV.Fall) au.play('fall');
    if (ev & EV.Chest) au.play('chest');
    if (ev & EV.Gate) au.play('gate');
    if (ev & EV.Crumble) au.play('crumble');
    if (ev & EV.Fire) {
      const snap = res.snap;
      const fresh = snap.projs.filter((p) => snap.mons.some((m) => m.alive && m.x === p.x && m.y === p.y));
      if (fresh.some((p) => p.fire)) au.play('fireball');
      if (fresh.some((p) => !p.fire)) au.play('arrow');
    }
    // Spikes about to rise under or beside the hero rattle.
    const s = res.snap;
    const w = this.run.room.grid.indexOf('\n');
    for (let i = 0; i < s.tiles.length; i++) {
      if (s.tiles[i] !== T.Spikes) continue;
      const x = i % w;
      const y = Math.floor(i / w);
      if (Math.abs(x - s.hx) + Math.abs(y - s.hy) <= 1 && spikeState(s.beat, x, y) === 'rattle') {
        au.play('spike_rattle');
        break;
      }
    }
  }

  /**
   * Starts the music on a quarter-note beat (every other 8th) far enough ahead
   * to schedule, and locks the clock to the audio output from there on. A
   * waiting count-in judges from that beat on.
   */
  private syncMusic(): void {
    const au = this.audio;
    if (!au || this.locked || !au.clockReady || !au.hasMusic || !this.clock.running || this.clock.paused) return;
    const horizon = au.scheduleHorizon * 1000;
    let n = this.clock.lastBeat + 1;
    while (n % 2 !== 0 || au.heardAt(this.clock.beatTime(n)) < horizon) n++;
    const at = au.heardAt(this.clock.beatTime(n));
    au.startMusic(at);
    if (this.trace) {
      const ts = au.ctx!.getOutputTimestamp();
      this.trace.push(['lock', n, Math.round(performance.now()), Math.round(this.clock.beatTime(n)), Math.round(at), au.ctx!.currentTime, ts.contextTime, ts.performanceTime]);
    }
    this.clock.lockTo(au.timeSource(), at, n);
    this.locked = true;
    this.beats.locked(n);
  }

  /** If the audio stalls while visible (device change, OS interruption), fall back to the perf clock. */
  private watchAudio(now: number): void {
    const au = this.audio;
    if (!au || !this.locked || this.clock.paused) return;
    if (au.running) {
      this.audioStallSince = -1;
      return;
    }
    if (this.audioStallSince < 0) {
      this.audioStallSince = now;
      void au.resume();
      return;
    }
    if (now - this.audioStallSince < 300) return;
    // The steps keep their times across the switch, the timing offset included.
    this.clock.handOver(perfTime);
    au.stopMusic();
    this.locked = false;
    this.audioStallSince = -1;
  }

  // ----- drawing -----

  private draw(now: number): void {
    const snap = this.renderer.snapshot;
    this.renderer.draw(now, this.clock.running ? this.clock.lastBeat : -1, {
      hp: snap.hp,
      maxHp: snap.maxHp,
      dashCd: snap.dashCd,
      dashMax: snap.dashMax,
      beats: snap.beat,
      par: this.run.room.par,
      name: this.run.room.name,
      objective: this.run.room.objective,
      hurtAt: this.renderer.hurtAt,
      dashReadyAt: this.dashReadyAt,
      stepAt: this.stepAt,
      rewinding: false,
    }, { rewinding: this.mode === 'rewind', beat: this.beatView(now) });
  }

  /** The beat at the hero while a run is in play and the clock runs (the ring, the count-in). */
  private beatView(now: number): BeatView | null {
    if (this.mode !== 'play' || !this.clock.running || this.paused) return null;
    const i = this.beats.info();
    return { phase: ringPhase(now, i.nextAt, i.period), period: i.period, countIn: i.countIn, locking: i.locking };
  }

  /** Panels for the window, then the board into the space they leave, then the cards over the board. */
  private layoutDom(): void {
    const mode = this.panels.layout(window.innerWidth, window.innerHeight);
    const slot = $('#board').getBoundingClientRect();
    this.renderer.resize({ left: slot.left, top: slot.top, width: slot.width, height: slot.height }, mode === 'compact');
    const { css, s, dpr } = this.renderer.layout;
    const stage = $('#stage');
    stage.style.left = `${css.left}px`;
    stage.style.top = `${css.top}px`;
    stage.style.width = `${css.width}px`;
    stage.style.height = `${css.height}px`;
    const root = document.documentElement.style;
    root.setProperty('--px', `${s / dpr}px`);
    // Fixed overlays (banner, notices, the save tray) keep clear of the header, the lane and the right column.
    root.setProperty('--head-h', `${$('#top').offsetHeight}px`);
    root.setProperty('--lane-h', `${$('#lane').offsetHeight}px`);
    root.setProperty('--side-r', mode === 'wide' ? `${$('#social-panel').offsetWidth}px` : '0px');
  }

  // ----- panels and lane -----

  /** The room, its run and the lane, as the panels show them. Call when the room or run changes. */
  syncPanels(): void {
    const room = this.run.room;
    const kind = room.id.startsWith('descent') ? 'descent' : room.id === 'forge:draft' ? 'test' : 'room';
    const descent = this.hooks.descentView();
    this.panels.update({
      room: { name: room.name, par: room.par, objective: room.objective, kind, ...this.hooks.roomInfo(room) },
      streak: this.beats.info().streak,
      ...(descent ? { descent } : {}),
    });
    this.syncRun(this.run.snap);
  }

  private syncRun(snap: Snapshot): void {
    this.panels.update({ run: { hp: snap.hp, maxHp: snap.maxHp, dashCd: snap.dashCd, dashMax: snap.dashMax, relic: this.run.relic }, beats: snap.beat });
    this.warnings = laneWarnings(snap, snap.beat, this.run.room.grid.indexOf('\n'));
    this.laneKey = '';
  }

  /** The lane moves once per clock beat (and when the warnings change or a late press makes the beat a hit), never per frame. */
  private syncLane(): void {
    const b = this.clock.running ? this.clock.lastBeat : -1;
    const hit = this.mode === 'play' && b >= 0 && this.hitBeat === b;
    const key = `${b}:${hit}`;
    if (key === this.laneKey) return;
    this.laneKey = key;
    this.panels.lane(b, this.mode === 'play' ? this.warnings : [], hit);
  }

  private setState(s: string): void {
    document.body.dataset.state = s;
  }
}

async function boot(): Promise<void> {
  try {
    const [sim, atlas, audio] = await Promise.all([
      loadSim(BASE),
      Atlas.load(`${BASE}atlas.png`),
      AudioEngine.load(BASE).catch((e: unknown) => {
        console.warn('audio unavailable, playing silent', e);
        return null;
      }),
      document.fonts.load('16px "Pixelify Sans"').catch(() => undefined),
    ]);
    const canvas = $<HTMLCanvasElement>('#screen');
    const app = new App(sim, new Renderer(canvas, atlas, $<HTMLCanvasElement>('#backdrop')), audio);
    const shell = new Shell(app, sim, atlas);
    // The map, saves and dares start after the first frame is up.
    requestAnimationFrame(() => setTimeout(() => void shell.start(), 0));
    // ?debug exposes the app for console inspection.
    if (new URLSearchParams(location.search).has('debug')) {
      app.trace = [];
      (window as unknown as { tb: App; tbShell: Shell }).tb = app;
      (window as unknown as { tbShell: Shell }).tbShell = shell;
    }
  } catch (e) {
    console.error('Torchbeat could not start', e);
    const err = $('#boot-error');
    err.textContent = `Could not start: ${e instanceof Error ? e.message : String(e)}`;
    err.hidden = false;
    $('#title').hidden = false;
    document.body.dataset.state = 'error';
  }
}

void boot();
