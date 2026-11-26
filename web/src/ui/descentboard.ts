// Today's descent board, under the Tavern: the top 10 of Board(day) from the
// descent realm, the player's own row when it ranks lower, and this device's
// best of the day marked while it beats what the chain holds for the player:
// "not on chain yet" while it is being sent, else "not submitted" (with the
// submitter's reason, when it has one).
//
// The chain decides the order (board.gno: more floors, then fewer beats, less
// damage, earlier commit); this panel only draws it. Names are the shell's
// `@name` or short address, never anything taken from a row but the address,
// and everything is written with textContent.
//
// BoardRefresh decides when to read: when the panel comes into view, at once
// after one of the player's reveals lands or the account changes (once per
// change), and at most every 30 s otherwise, never while it is out of view and
// never two reads at once.

import type { ChainBoardRow } from '../chain/descent';
import { BOARD_ROWS } from '../chain/descent';
import { dayLabel } from './panels';

/** Rows shown from the top of the board. */
export const TOP = 10;
/** The slowest the board is read again while it is in view. */
export const BOARD_REFRESH_MS = 30_000;

/** A result as the board ranks it. */
export interface BoardScore {
  floors: number;
  beats: number;
  damage: number;
}

/**
 * no-descent: the build has no descent realm. offline: the last read failed
 * (rows, if any, are the last ones read). loading: nothing read yet.
 */
export type BoardSource = 'no-descent' | 'offline' | 'loading' | 'online';

export interface BoardFacts {
  source: BoardSource;
  /** The board's UTC day (the chain's, once read). */
  day: number;
  /** This device's UTC day (the one its descent plays): when it is not the board's, the panel says so. */
  deviceDay: number;
  /** Board(day), best first; null before the first read. */
  rows: readonly ChainBoardRow[] | null;
  /** The signed-in account. */
  me: string | null;
  /** The account's chain best of the day when it is not in rows (past the board's 50). */
  mine: BoardScore | null;
  /** This device's best attempt of the day. */
  local: BoardScore | null;
  /** Why this device's best is not on chain (the submitter's line), if known. */
  note: string | null;
  /** This device's best is being sent now (by this tab or another). */
  sending: boolean;
  /** The display name for an address (`@name`, else a short address). */
  name(addr: string): string;
}

export interface BoardLine extends BoardScore {
  /** "1".."50", "50+" past the board, "" for this device's best. */
  rank: string;
  who: string;
  kind: 'row' | 'me' | 'local';
  tag?: string;
}

/** a ranks above b by the board's order (ties are not better: the chain keeps the earlier). */
function better(a: BoardScore, b: BoardScore): boolean {
  if (a.floors !== b.floors) return a.floors > b.floors;
  if (a.beats !== b.beats) return a.beats < b.beats;
  return a.damage < b.damage;
}

const score = (r: BoardScore): BoardScore => ({ floors: r.floors, beats: r.beats, damage: r.damage });

/** The lines the panel draws: the top 10, the player's row below them, then this device's unsent best. */
export function boardLines(f: BoardFacts): BoardLine[] {
  const rows = f.rows ?? [];
  const lines: BoardLine[] = rows.slice(0, TOP).map((r, i) => ({ rank: String(i + 1), who: f.name(r.owner), kind: r.owner === f.me ? 'me' : 'row', ...score(r) }));
  const at = f.me ? rows.findIndex((r) => r.owner === f.me) : -1;
  let chainBest: BoardScore | null = null;
  if (at >= 0) {
    chainBest = score(rows[at]!);
    if (at >= TOP) lines.push({ rank: String(at + 1), who: f.name(f.me!), kind: 'me', ...chainBest });
  } else if (f.me && f.mine) {
    chainBest = f.mine;
    lines.push({ rank: rows.length >= BOARD_ROWS ? `${BOARD_ROWS}+` : '', who: f.name(f.me), kind: 'me', ...score(f.mine) });
  }
  if (f.local && f.local.floors > 0 && (!chainBest || better(f.local, chainBest))) {
    lines.push({ rank: '', who: 'This device', tag: f.sending ? 'not on chain yet' : 'not submitted', kind: 'local', ...score(f.local) });
  }
  return lines;
}

const STATE_TEXT = {
  'no-descent': 'This build has no descent board.',
  offline: 'Offline. The board is on gno.land.',
  loading: 'Reading the board...',
  empty: 'No verified descents yet today.',
  emptyThen: 'No verified descents yet that day.',
  stale: 'Offline. Showing the last read.',
};

export class BoardPanel {
  private readonly head: HTMLElement;
  private readonly table: HTMLElement;
  private readonly tbody: HTMLElement;
  private readonly state: HTMLElement;
  private readonly why: HTMLElement;
  private readonly dayNote: HTMLElement;
  private drawn = '';

  constructor(
    root: HTMLElement,
    private readonly doc: Document = document,
  ) {
    this.head = this.h('h3');
    const th = (t: string, c: string, label?: string) => {
      const e = this.h('th', c, t);
      e.setAttribute('scope', 'col');
      if (label) e.setAttribute('aria-label', label);
      return e;
    };
    this.tbody = this.h('tbody');
    this.table = this.h(
      'table',
      'board-table',
      this.h('thead', '', this.h('tr', '', th('#', 'rank', 'Rank'), th('Player', 'who'), th('Floors', 'num'), th('Beats', 'num'), th('Dmg', 'num', 'Damage'))),
      this.tbody,
    );
    this.table.setAttribute('aria-label', "Today's descent board");
    this.state = this.h('p', 'note board-state');
    this.why = this.h('p', 'note board-why');
    this.dayNote = this.h('p', 'note board-day');
    root.replaceChildren(this.head, this.dayNote, this.table, this.state, this.why);
  }

  update(f: BoardFacts): void {
    const lines = f.source === 'no-descent' ? [] : boardLines(f);
    const state =
      f.source === 'no-descent'
        ? STATE_TEXT['no-descent']
        : f.rows === null
          ? STATE_TEXT[f.source === 'offline' ? 'offline' : 'loading']
          : f.source === 'offline'
            ? STATE_TEXT.stale
            : f.rows.length === 0
              ? STATE_TEXT[f.day === f.deviceDay ? 'empty' : 'emptyThen']
              : '';
    const why = lines.some((l) => l.kind === 'local') ? (f.note ?? '') : '';
    const key = JSON.stringify([f.day, f.deviceDay, lines, state, why]);
    if (key === this.drawn) return;
    this.drawn = key;
    // The board shows the chain's day. A quiet chain's last block can still be yesterday past midnight
    // (or a device clock can be off): then the heading names the day only, and a line says both.
    const same = f.day === f.deviceDay;
    this.head.textContent = `${same ? "Today's descent" : 'Descent board'} · ${dayLabel(f.day)}`;
    this.dayNote.textContent = same ? '' : `gno.land's day is ${dayLabel(f.day)}, this device's is ${dayLabel(f.deviceDay)}.`;
    this.dayNote.hidden = same;
    this.tbody.replaceChildren(...lines.map((l) => this.row(l)));
    this.table.hidden = lines.length === 0;
    this.state.textContent = state;
    this.state.hidden = !state;
    this.why.textContent = why;
    this.why.hidden = !why;
  }

  private row(l: BoardLine): HTMLElement {
    const who = this.h('td', 'who', l.who);
    if (l.tag) who.append(this.h('span', 'tag', l.tag));
    const tr = this.h('tr', `board-row${l.kind === 'row' ? '' : ` ${l.kind}`}`, this.h('td', 'rank', l.rank), who, ...[l.floors, l.beats, l.damage].map((n) => this.h('td', 'num', String(n))));
    tr.title = `${l.who}${l.tag ? ` (${l.tag})` : ''}: ${l.floors} ${l.floors === 1 ? 'floor' : 'floors'}, ${l.beats} beats, ${l.damage} damage`;
    return tr;
  }

  private h(tag: string, className = '', ...kids: (HTMLElement | string)[]): HTMLElement {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    el.append(...kids);
    return el;
  }
}

/** When the board is read: on coming into view, after a reveal lands, and every BOARD_REFRESH_MS while in view. */
export class BoardRefresh {
  private visible = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reading = false;
  private again = false;
  private stopped = false;
  /** The account reads are for now, and the one the last read started for (undefined: none started). */
  private current: string | null = null;
  private asked: string | null | undefined = undefined;

  constructor(private readonly read: () => Promise<void>) {}

  /**
   * The signed-in account (null: none). A change reads once for the new
   * account (at once if in view, else on coming into view); naming the same
   * account again does nothing, so a failing read never re-triggers itself.
   */
  account(me: string | null): void {
    this.current = me;
    if (this.asked !== undefined && me !== this.asked) this.landed();
  }

  /** The panel came into view (reads now) or left it (stops reading). */
  setVisible(v: boolean): void {
    if (v === this.visible) return;
    this.visible = v;
    if (v) this.now();
    else clearTimeout(this.timer);
  }

  /** One of the player's reveals landed: read now if in view (else on coming into view). */
  landed(): void {
    if (this.visible) this.now();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private now(): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    this.asked = this.current;
    this.read()
      .catch(() => {
        // the read reports its own failure (the panel shows offline); the next one still comes
      })
      .finally(() => {
        this.reading = false;
        if (this.again && this.visible) {
          this.again = false;
          return this.now();
        }
        this.again = false;
        if (this.visible && !this.stopped) this.timer = setTimeout(() => this.now(), BOARD_REFRESH_MS);
      });
  }
}
