// The save tray (one row per queued clear, in a corner), the VERIFIED stamp,
// and short notices. trayRow and reasonText are pure; the DOM classes only
// draw what they return.

import { holdsCommit } from '../chain/hold';
import type { QueueItem } from '../chain/queue';
import type { SubmitState } from '../chain/descentq';
import { RENEW_LINE } from './descentnote';

export type TrayTone = 'pending' | 'busy' | 'ok' | 'bad' | 'parked';

export interface TrayRow {
  id: string;
  roomID: string;
  room: string;
  tone: TrayTone;
  label: string;
  detail?: string;
  /** Show a Retry button. */
  retry: boolean;
  /** A parked item that still holds the player's commit: later saves wait for it. */
  blocks: boolean;
  /** Link to the room page on gnoweb. */
  link: boolean;
  /** Where the link goes instead of the room page (the descent's). */
  href?: string;
}

const REASONS: Record<string, string> = {
  locked: 'Clear a room next to it on gno.land first.',
  relic: 'This account does not own that relic yet.',
  hidden: 'This room is hidden.',
  unknown: 'This room is not on this chain.',
  log: 'The run log is malformed.',
  owner: 'The account address is not valid.',
  cancelled: 'You cancelled it in Adena.',
  locked_wallet: 'Adena is locked.',
  expired: 'The commit expired before the reveal.',
  none: 'No matching commit on chain.',
  'std.InsufficientFundsError': 'Not enough GNOT for the fee.',
  'std.InsufficientFeeError': 'The fee was too low.',
  'std.OutOfGasError': 'The transaction ran out of gas.',
  'std.UnknownAddressError': 'This account has no GNOT yet.',
  'no new block for 5 minutes': 'No new block for 5 minutes.',
};

/** The sim's reasons for a replay that does not clear (sim/run.gno). */
const RUN_REASONS: Record<string, string> = {
  'run:dead': 'On replay the hero dies before the exit.',
  'run:unfinished': 'On replay the run stops before the exit.',
  'run:trailing': 'On replay the log goes on after the clear.',
};

/** A hub or queue reason code as a sentence for players. */
export function reasonText(reason: string | undefined): string {
  if (!reason) return 'Unknown problem.';
  if (REASONS[reason]) return REASONS[reason]!;
  if (RUN_REASONS[reason]) return RUN_REASONS[reason]!;
  if (reason.startsWith('run:')) return `The chain replay did not clear (${reason.slice(4)}).`;
  if (reason.startsWith('network: ')) return `Network trouble: ${reason.slice(9)}`;
  return reason;
}

export function trayRow(item: QueueItem, roomName: (id: string) => string): TrayRow {
  const row: TrayRow = { id: item.id, roomID: item.roomID, room: roomName(item.roomID), tone: 'busy', label: '', retry: false, blocks: false, link: false };
  switch (item.state) {
    case 'queued':
      return { ...row, tone: 'pending', label: 'Checking the run' };
    case 'committing':
      return { ...row, label: 'Committing' };
    case 'committed':
      return { ...row, label: 'Waiting for the next block' };
    case 'revealing':
      return { ...row, label: 'Revealing' };
    case 'verified': {
      const h = item.verified?.height;
      return { ...row, tone: 'ok', label: 'VERIFIED', detail: h ? `Block ${h}` : 'On your record', link: true };
    }
    case 'failed':
      return { ...row, tone: 'bad', label: 'Not saved', detail: reasonText(item.reason), retry: false };
    case 'parked': {
      const blocks = holdsCommit(item);
      const detail = reasonText(item.reason) + (blocks ? ' Later saves wait for this one.' : '');
      return { ...row, tone: 'parked', label: 'Paused', detail, retry: true, blocks };
    }
  }
}

const floorsText = (n: number) => `${n} ${n === 1 ? 'floor' : 'floors'}`;

/**
 * The tray row for the descent attempt being sent, or null when nothing is
 * being sent. A VERIFIED row's id carries the count on chain, so each floor
 * that lands stamps (and later fades) on its own.
 */
export function descentTrayRow(st: SubmitState | null, href: string): TrayRow | null {
  if (!st?.id) return null;
  const row: TrayRow = { id: `descent:${st.id}`, roomID: '', room: 'Daily Descent', tone: 'busy', label: '', retry: false, blocks: false, link: false };
  switch (st.status) {
    case 'submitting':
      return { ...row, label: `Saving floor ${st.onChain + 1}`, detail: `${st.onChain} of ${floorsText(st.floors)} verified` };
    case 'caught-up':
    case 'done':
      return { ...row, id: `descent:${st.id}:${st.onChain}`, tone: 'ok', label: 'VERIFIED', detail: `${floorsText(st.onChain)} on gno.land`, link: true, href };
    case 'busy':
      return { ...row, tone: 'pending', label: 'Another tab is sending' };
    case 'waiting-day':
      return { ...row, tone: 'pending', label: "Waiting for gno.land's day" };
    case 'needs-session':
      return { ...row, tone: 'parked', label: 'Paused', detail: RENEW_LINE };
    case 'paused':
      return { ...row, tone: 'parked', label: 'Paused', detail: 'It tries again after your next floor or a reload.' };
    case 'stopped':
      return { ...row, tone: 'bad', label: 'Not saved', detail: reasonText(st.reason) };
    default:
      return null;
  }
}

// ----- DOM -----

export interface TrayHooks {
  retry(id: string): void;
  roomName(id: string): string;
  roomUrl(id: string): string;
  /** A row just turned VERIFIED (plays the stamp sound). */
  stamped(): void;
}

const MAX_ROWS = 5;
/** How long a VERIFIED row stays after it turned verified. */
export const OK_MS = 6000;

/**
 * The corner tray: this page's saves, newest last. Rows verified before the
 * page loaded stay hidden, and a row leaves OK_MS after it turned VERIFIED.
 */
export class Tray {
  private old: Set<string> | null = null;
  private stampedIds = new Set<string>();
  /** When each VERIFIED row was first drawn. */
  private okSince = new Map<string, number>();
  private last: [QueueItem[], string | null, TrayRow | null | undefined] = [[], null, null];
  private fade: ReturnType<typeof setTimeout> | undefined;
  /** What is on screen: redrawing the same rows would replay their fade-in on every poll. */
  private drawn = '';
  private drawnIds = new Set<string>();

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: TrayHooks,
  ) {
    root.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-retry]');
      if (b) hooks.retry(b.dataset.retry!);
    });
  }

  render(items: QueueItem[], modeLabel: string | null, descent?: TrayRow | null): void {
    this.last = [items, modeLabel, descent];
    if (!this.old) {
      this.old = new Set(items.filter((i) => i.state === 'verified').map((i) => i.id));
      for (const id of this.old) this.stampedIds.add(id);
    }
    const now = Date.now();
    const all = items.filter((i) => !this.old!.has(i.id)).map((i) => trayRow(i, this.hooks.roomName));
    if (descent) all.push(descent);
    for (const r of all) if (r.tone === 'ok' && !this.okSince.has(r.id)) this.okSince.set(r.id, now);
    const rows = all.filter((r) => r.tone !== 'ok' || now - this.okSince.get(r.id)! < OK_MS).slice(-MAX_ROWS);
    this.scheduleFade(rows, now);
    this.root.hidden = rows.length === 0;
    const sig = JSON.stringify([modeLabel, rows]);
    if (sig === this.drawn) return;
    this.drawn = sig;
    if (rows.length === 0) return void (this.drawnIds = new Set());
    const head = document.createElement('header');
    head.append(Object.assign(document.createElement('span'), { textContent: 'Saves to gno.land' }));
    if (modeLabel) head.append(Object.assign(document.createElement('span'), { className: 'mode', textContent: modeLabel }));
    const list = rows.map((r) => this.row(r));
    this.drawnIds = new Set(rows.map((r) => r.id));
    this.root.replaceChildren(head, ...list);
  }

  /** Draws again when the next VERIFIED row on screen is due to leave. */
  private scheduleFade(rows: TrayRow[], now: number): void {
    clearTimeout(this.fade);
    const due = rows.filter((r) => r.tone === 'ok').map((r) => this.okSince.get(r.id)! + OK_MS - now);
    if (due.length) this.fade = setTimeout(() => this.render(...this.last), Math.max(0, Math.min(...due)));
  }

  private row(r: TrayRow): HTMLElement {
    const el = document.createElement('div');
    // A card already on screen keeps still; only a new one fades in.
    el.className = `row tone-${r.tone}${this.drawnIds.has(r.id) ? ' kept' : ''}`;
    el.dataset.id = r.id;
    el.dataset.state = r.label;
    const main = document.createElement('div');
    main.className = 'row-main';
    const room = Object.assign(document.createElement('span'), { className: 'room', textContent: r.room });
    const label = Object.assign(document.createElement('span'), { className: 'label', textContent: r.label });
    if (r.tone === 'busy' || r.tone === 'pending') label.classList.add('working');
    main.append(room, label);
    el.append(main);
    if (r.tone === 'ok' && !this.stampedIds.has(r.id)) {
      this.stampedIds.add(r.id);
      label.classList.add('stamp-in');
      this.hooks.stamped();
    }
    if (r.detail || r.link) {
      const d = document.createElement('div');
      d.className = 'detail';
      if (r.detail) d.append(r.detail);
      if (r.link) {
        if (r.detail) d.append(', ');
        const a = Object.assign(document.createElement('a'), { href: r.href ?? this.hooks.roomUrl(r.roomID), target: '_blank', rel: 'noopener', textContent: 'on gno.land' });
        d.append(a);
      }
      el.append(d);
    }
    if (r.retry) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'retry', textContent: 'Retry' });
      b.dataset.retry = r.id;
      el.append(b);
    }
    return el;
  }
}

/** Short notices under the top bar; each fades after a few seconds. */
export class Notices {
  private readonly root: HTMLElement;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'notices';
    this.root.setAttribute('role', 'status');
    document.body.append(this.root);
  }

  show(text: string, tone: 'info' | 'bad' | 'ok' = 'info', ms = 4200): void {
    const n = Object.assign(document.createElement('p'), { className: `notice ${tone}`, textContent: text });
    this.root.append(n);
    while (this.root.children.length > 3) this.root.firstElementChild!.remove();
    setTimeout(() => {
      n.classList.add('out');
      setTimeout(() => n.remove(), 400);
    }, ms);
  }
}
