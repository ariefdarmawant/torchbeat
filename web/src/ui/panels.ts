// The panels around the board: the header's room line, the run on the left
// (hearts, dash, relic, this room, the descent), the social side on the right
// (the Tavern, drawn by ui/chat.ts into chatBody, and today's descent board,
// drawn by ui/descentboard.ts into boardBody), and the beat
// lane along the bottom. Below 1000 x 560 px the side panels collapse behind
// two header toggles, one open at a time, and the board keeps the window.
//
// Everything is written with textContent: names and messages come from the
// chain or a URL and are never parsed as markup.

import { laneTicks, type LaneWarning } from '../render/lane';
import { RELICS } from '../game/progress';
import type { Objective } from '../game/rooms';

export type PanelMode = 'wide' | 'compact';

export const WIDE_MIN_W = 1000;
export const WIDE_MIN_H = 560;
/** Beats the lane shows, from now. */
export const LANE_TICKS = 16;

/** Side panels from WIDE_MIN_W x WIDE_MIN_H up; below, toggles. */
export function panelMode(w: number, h: number): PanelMode {
  return w >= WIDE_MIN_W && h >= WIDE_MIN_H ? 'wide' : 'compact';
}

/** The last beats of a beat limit, shown in red. */
const LIMIT_WARN = 40;

export interface RunView {
  hp: number;
  maxHp: number;
  dashCd: number;
  dashMax: number;
  /** 0 none, 1 Featherboots, 2 Ironheart. */
  relic: number;
}

export interface RoomView {
  name: string;
  /** The author's display name, once known (a chain string). */
  author: string | null;
  /** 0: no par (a descent floor, a Forge test-play). */
  par: number;
  /** Beats before the run is out of time, shown when there is no par (a descent floor); 0 or absent: none shown. */
  limit?: number;
  objective: Objective;
  kind: 'room' | 'descent' | 'test';
  /** Your best clear of the room (this device and the signed-in account), stars as hub bits: 1 clear, 2 flawless, 4 par. */
  best: { beats: number; stars: number } | null;
}

export interface DescentView {
  /** The UTC day (days since the epoch). */
  day: number;
  floors: number;
  /** The attempt in play, if any. */
  live: { floor: number; attempt: number } | null;
  /** Floors cleared by this device's best attempt today. */
  bestToday: number | null;
  /** All time on this device: each day's best floors added up, and the days played. */
  total?: { floors: number; days: number };
}

export interface PanelState {
  run: RunView;
  room: RoomView;
  /** Beats taken in this run. */
  beats: number;
  descent: DescentView;
}

export interface PanelEls {
  runPanel: HTMLElement;
  socialPanel: HTMLElement;
  runToggle: HTMLButtonElement;
  socialToggle: HTMLButtonElement;
  roomName: HTMLElement;
  roomBy: HTMLElement;
  lane: HTMLElement;
  /** The race line (App writes it), kept between this room and the descent. */
  race: HTMLElement;
  /** Where the race line goes in compact mode, so it stays in view above the board. */
  raceSlot: HTMLElement;
}

const OBJECTIVE: Record<Objective, string> = { EXIT: 'Find the exit', SLAY: 'Slay every foe to open the exit' };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "27 Nov" for a UTC day number. */
export function dayLabel(day: number): string {
  const d = new Date(day * 86_400_000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

const DEFAULT: PanelState = {
  run: { hp: 3, maxHp: 3, dashCd: 0, dashMax: 5, relic: 0 },
  room: { name: '', author: null, par: 0, objective: 'EXIT', kind: 'room', best: null },
  beats: 0,
  descent: { day: 0, floors: 10, live: null, bestToday: null },
};

type Key = keyof PanelState;
type Child = HTMLElement | string;

export class Panels {
  private state: PanelState = DEFAULT;
  private mode: PanelMode = 'wide';
  private open: 'run' | 'social' | null = null;
  /** The run last drawn, to mark a heart just lost or a dash just ready. */
  private drawnRun: RunView | null = null;
  private laneKey = '';

  private readonly hearts: HTMLElement;
  private readonly pips: HTMLElement;
  private readonly relic: HTMLElement;
  private readonly roomSec: HTMLElement;
  private readonly count: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly barFill: HTMLElement;
  private readonly roomRest: HTMLElement;
  private readonly descentRows: HTMLElement;
  private readonly descentSec: HTMLElement;
  private readonly ticks: HTMLElement[];
  private readonly warn: HTMLElement;
  /** The Tavern panel (ui/chat.ts) draws here. */
  readonly chatBody: HTMLElement;
  /** The descent board panel (ui/descentboard.ts) draws here. */
  readonly boardBody: HTMLElement;
  private social: ((shown: boolean) => void) | null = null;
  private shown = false;

  constructor(
    private readonly els: PanelEls,
    private readonly sprite: (name: string) => HTMLElement,
    private readonly doc: Document = document,
  ) {
    const h = this.h.bind(this);
    this.hearts = h('div', 'row hearts');
    this.pips = h('div', 'row pips');
    this.relic = h('div', 'row relic');
    const runSec = this.section('Run', 'run-sec', this.hearts, this.pips, this.relic);

    this.count = h('div', 'row count');
    this.barFill = h('i');
    this.bar = h('div', 'bar', this.barFill);
    this.roomRest = h('div', 'room-rest');
    this.roomSec = this.section('This room', 'room-sec', this.count, this.bar, this.roomRest);

    this.descentRows = h('div', 'descent-rows');
    this.descentSec = this.section('Daily descent', 'descent-sec', this.descentRows);
    els.runPanel.prepend(runSec, this.roomSec);
    els.runPanel.append(this.descentSec);

    this.chatBody = h('div', 'chat-body');
    this.boardBody = h('div', 'board-body');
    els.socialPanel.append(this.section('The Tavern', 'chat-sec', this.chatBody), h('section', 'sec board-sec', this.boardBody));

    this.ticks = Array.from({ length: LANE_TICKS }, () => h('span', 'tick'));
    this.warn = h('div', 'warn');
    els.lane.append(h('span', 'lane-label', 'Beat'), h('div', 'ticks', h('span', 'now'), ...this.ticks), this.warn);

    els.runToggle.addEventListener('click', () => this.toggle('run'));
    els.socialToggle.addEventListener('click', () => this.toggle('social'));
    doc.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).code === 'Escape' && this.mode === 'compact' && this.open) {
        this.open = null;
        this.applyOpen();
      }
    });

    for (const k of Object.keys(DEFAULT) as Key[]) this.render(k);
    this.applyOpen();
    this.lane(-1, []);
  }

  /** Merges in new state and redraws only the parts it touches. */
  update(patch: Partial<PanelState>): void {
    const changed = (Object.keys(patch) as Key[]).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(this.state[k]));
    if (!changed.length) return;
    this.state = { ...this.state, ...patch };
    for (const k of changed) this.render(k);
  }

  /** Picks wide or compact for the window and shows the panels and toggles to match. */
  layout(w: number, h: number): PanelMode {
    const mode = panelMode(w, h);
    if (mode !== this.mode) this.open = null;
    this.mode = mode;
    this.doc.body.dataset.layout = mode;
    // The race line stays in view: above the board when the run panel is collapsed.
    if (mode === 'compact') this.els.raceSlot.append(this.els.race);
    else this.els.runPanel.insertBefore(this.els.race, this.descentSec);
    this.applyOpen();
    return mode;
  }

  /** The lane at clock beat `beat` (-1 before the clock runs): the ticks, and a chip per warning. Call once per beat. */
  lane(beat: number, warnings: readonly LaneWarning[]): void {
    for (const [i, t] of laneTicks(beat, LANE_TICKS, warnings).entries()) {
      const el = this.ticks[i]!;
      el.classList.toggle('kick', t.kick);
      el.classList.toggle('threat', t.threat);
    }
    const key = JSON.stringify(warnings);
    if (key === this.laneKey) return;
    this.laneKey = key;
    this.warn.replaceChildren(
      ...warnings.map((x) => {
        const chip = this.h('span', 'chip-warn', `${x.label} in `, this.h('b', '', String(x.inBeats)));
        chip.dataset.in = String(x.inBeats);
        return chip;
      }),
    );
  }

  // ----- drawing -----

  private render(k: Key): void {
    switch (k) {
      case 'run':
        return this.renderRun();
      case 'room':
        this.renderHeader();
        this.renderCount();
        return this.renderRoom();
      case 'beats':
        return this.renderCount();
      case 'descent':
        return this.renderDescent();
    }
  }

  private renderHeader(): void {
    const { name, author, par } = this.state.room;
    this.els.roomName.textContent = name;
    this.els.roomBy.textContent = [author ? `by ${author}` : '', par > 0 ? `par ${par}` : ''].filter(Boolean).join(' · ');
  }

  private renderRun(): void {
    const r = this.state.run;
    const was = this.drawnRun;
    this.drawnRun = r;
    this.hearts.replaceChildren(
      ...Array.from({ length: r.maxHp }, (_, i) => {
        const s = this.sprite(i < r.hp ? 'heart_full' : 'heart_empty');
        // The heart lost this beat pops once.
        if (was && i >= r.hp && i < was.hp && was.maxHp === r.maxHp) s.classList.add('lost');
        return s;
      }),
    );
    const lit = r.dashMax - r.dashCd;
    this.pips.replaceChildren(
      ...Array.from({ length: r.dashMax }, (_, i) => {
        const s = this.sprite('dash_pip');
        s.classList.add('pip', i < lit ? 'on' : 'off');
        return s;
      }),
    );
    this.pips.classList.toggle('ready', r.dashCd === 0);
    // Ready again this beat: the pips flash once.
    this.pips.classList.toggle('ready-now', r.dashCd === 0 && !!was && was.dashCd > 0);
    this.pips.classList.toggle('long', r.dashMax > 5);
    this.pips.setAttribute('aria-label', r.dashCd === 0 ? 'Dash ready' : `Dash in ${r.dashCd} ${r.dashCd === 1 ? 'beat' : 'beats'}`);
    this.hearts.setAttribute('aria-label', `${r.hp} of ${r.maxHp} hearts`);
    const relic = RELICS[r.relic];
    this.relic.replaceChildren(...(relic ? [this.sprite(relic.sprite), this.h('span', '', relic.name)] : [this.h('span', 'muted', 'No relic')]));
  }

  private renderCount(): void {
    const { par, limit = 0 } = this.state.room;
    const n = this.state.beats;
    // A par to beat, else a limit to stay under: red past par, or in the limit's last LIMIT_WARN beats.
    const target = par > 0 ? par : limit;
    const over = par > 0 ? n > par : limit > 0 && n > limit - LIMIT_WARN;
    this.count.replaceChildren('Beat ', this.h('b', over ? 'over' : '', String(n)), ...(par > 0 ? [` / par ${par}`] : limit > 0 ? [` / ${limit}`] : []));
    this.bar.hidden = target <= 0;
    this.bar.classList.toggle('over', over);
    this.barFill.style.width = target > 0 ? `${Math.min(100, (n / target) * 100)}%` : '0%';
  }

  private renderRoom(): void {
    const { objective, kind, best, par } = this.state.room;
    const rows: Child[] = [this.h('p', 'muted', kind === 'test' ? 'Test-play. Clear it to record your proof.' : OBJECTIVE[objective])];
    if (kind === 'room') {
      if (best) {
        rows.push(this.h('p', 'best', `Your best: ${best.beats} ${best.beats === 1 ? 'beat' : 'beats'}`));
        const bits = [1, 2, ...(par > 0 ? [4] : [])];
        rows.push(this.h('div', 'row stars', ...bits.map((b) => this.sprite(best.stars & b ? 'star' : 'star_empty'))));
      } else {
        rows.push(this.h('p', 'best muted', 'Not cleared yet'));
      }
    }
    this.roomRest.replaceChildren(...rows);
  }

  private renderDescent(): void {
    const { live, bestToday, floors, total } = this.state.descent;
    const best = bestToday === null ? '' : `Best today: ${bestToday} of ${floors} floors`;
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const rows: Child[] = live
      ? [this.h('div', 'row', 'Floor ', this.h('b', '', String(live.floor)), ` / ${floors}`), this.h('p', 'muted', [`Attempt ${live.attempt}`, best].filter(Boolean).join(' · '))]
      : [this.h('p', 'muted', best || 'Not played today on this device.')];
    if (total && total.floors > 0) rows.push(this.h('p', 'muted', `All time: ${plural(total.floors, 'floor')} over ${plural(total.days, 'day')}`));
    this.descentRows.replaceChildren(...rows);
  }

  // ----- collapse -----

  private toggle(which: 'run' | 'social'): void {
    if (this.mode !== 'compact') return;
    this.open = this.open === which ? null : which;
    this.applyOpen();
  }

  private applyOpen(): void {
    const compact = this.mode === 'compact';
    const pairs: ['run' | 'social', HTMLElement, HTMLButtonElement][] = [
      ['run', this.els.runPanel, this.els.runToggle],
      ['social', this.els.socialPanel, this.els.socialToggle],
    ];
    for (const [key, panel, toggle] of pairs) {
      toggle.hidden = !compact;
      toggle.setAttribute('aria-expanded', String(compact && this.open === key));
      panel.hidden = compact && this.open !== key;
    }
    if (compact && this.open) this.doc.body.dataset.panel = this.open;
    else delete this.doc.body.dataset.panel;
    const shown = !this.els.socialPanel.hidden;
    if (shown !== this.shown) {
      this.shown = shown;
      this.social?.(shown);
    }
  }

  /** Called now and whenever the social column comes into view or leaves it (wide, or opened when compact). */
  set onSocial(f: ((shown: boolean) => void) | null) {
    this.social = f;
    f?.(this.shown);
  }

  /** The social column (the Tavern and the board) is in view. */
  get socialShown(): boolean {
    return this.shown;
  }

  // ----- helpers -----

  private h(tag: string, className = '', ...kids: Child[]): HTMLElement {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    el.append(...kids);
    return el;
  }

  private section(title: string, className: string, ...kids: Child[]): HTMLElement {
    return this.h('section', `sec ${className}`, this.h('h3', '', title), ...kids);
  }
}
