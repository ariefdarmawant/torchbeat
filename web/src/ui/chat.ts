// The Tavern panel: the realm's latest posts, newest at the bottom, and a
// one-line input for clearers. The feed (chain/tavern.ts) hands it batches;
// the shell says which gate applies (offline, guest, not a clearer, a play
// key without the Tavern, ready). Posts are signed by the page's key, so
// posting opens no popup.
//
// Names and messages are chain strings: written with textContent only. The
// author is the feed's `name` (r/sys/users) or a short address, never
// anything taken from the message.
//
// Cooldown: the realm takes one post per author every 5 blocks. From the
// height of your newest post shown (whenever the account arrives, before or
// after the posts), the panel reads the chain height until the 5 blocks have
// passed and blocks the input, counting the blocks down. A "slow down" for a
// post it never saw (another tab) holds a cooldown from the current height
// until that post shows.
//
// The input is never `disabled` while it has the keyboard: a disabled input
// drops focus to the page, where R restarts the descent and M opens the map.
// Blocked is readOnly + aria-disabled, and the input keeps every key.

import { shortAddr } from '../chain/hub';
import { TAVERN_MAX_LEN, TAVERN_TEXT, validPost, type PostResult, type TavernBatch, type TavernPost } from '../chain/tavern';
import { RENEW_LINE } from './descentnote';

/** What blocks posting, most blocking first; 'ready' and 'unchecked' post. */
export type ChatGate = 'no-tavern' | 'offline' | 'guest' | 'renew' | 'checking' | 'unchecked' | 'not-clearer' | 'ready';

export interface ChatFacts {
  /** The build has a Tavern. */
  tavern: boolean;
  /** The last read of the Tavern reached the node. */
  online: boolean;
  signedIn: boolean;
  /** A key in the page can sign Tavern posts (the play key covers it, or the dev key). */
  canSign: boolean;
  /** Rooms the account has cleared on chain; null until its record loads. */
  cleared: number | null;
  /** The account's deepest Daily Descent floor on chain; null until it loads. */
  floors: number | null;
  /** The record could not be read (the hub is unreachable): the realm decides at the post. */
  recordFailed: boolean;
}

export function chatGate(f: ChatFacts): ChatGate {
  if (!f.tavern) return 'no-tavern';
  if (!f.online) return 'offline';
  if (!f.signedIn) return 'guest';
  if (!f.canSign) return 'renew';
  if ((f.cleared ?? 0) >= 1 || (f.floors ?? 0) >= 1) return 'ready';
  if (f.cleared === null || f.floors === null) return f.recordFailed ? 'unchecked' : 'checking';
  return 'not-clearer';
}

export interface ChatHooks {
  post(msg: string): Promise<PostResult>;
  /** Opens sign-in. */
  signin(): void;
  /** Opens sign-in to make a play key that covers the Tavern. */
  renew(): void;
  /** The chain's latest block height. */
  height(): Promise<number>;
}

export interface ChatState {
  gate: ChatGate;
  /** The feed's first read has landed. */
  loaded: boolean;
  /** The signed-in account, to mark its posts and time its cooldown. */
  me: string | null;
}

/** Blocks between two posts by one author (tavern.gno cooldown). */
export const COOLDOWN_BLOCKS = 5;
const HEIGHT_POLL_MS = 2000;
/** Rows kept in the list (the realm keeps 50). */
const MAX_ROWS = 100;
/** How close to the bottom (px) still counts as reading the newest. */
const BOTTOM_SLACK = 24;

const GATE_TEXT: Record<'no-tavern' | 'offline' | 'checking' | 'unchecked' | 'not-clearer', string> = {
  'no-tavern': 'This build has no Tavern set.',
  offline: 'Offline. The Tavern is on gno.land.',
  checking: 'Loading your record...',
  unchecked: 'Your record did not load. The Tavern checks it when you post.',
  'not-clearer': TAVERN_TEXT['explore-first'],
};

export const SENT_UNSURE = 'Sent? It will show here if it landed.';
export const GAP_TEXT = 'Some older messages scrolled away.';
export const RESET_TEXT = 'The chat was reset.';

const canPost = (g: ChatGate) => g === 'ready' || g === 'unchecked';

export class ChatPanel {
  private s: ChatState = { gate: 'offline', loaded: false, me: null };
  private readonly list: HTMLElement;
  private readonly more: HTMLButtonElement;
  private readonly state: HTMLElement;
  /** The state line's announced part (role status): gates, sending, errors. */
  private readonly say: HTMLElement;
  /** The countdown: shown, not announced every block. */
  private readonly wait: HTMLElement;
  private readonly form: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly placeholder: HTMLElement;
  private posts = 0;
  private placeholderShown = false;
  /** New posts are announced once the backlog of the first read is in. */
  private announced = false;
  /** The reader is at the bottom: new posts keep it there. */
  private pinned = true;
  private sending = false;
  /** A line under the list after a post (an error, or "Sent?"); cleared on the next try. */
  private said = '';
  /** The height of your newest post shown, and the newest chain height known. */
  private lastMine = 0;
  private height = 0;
  /** lastMine is a stand-in from "slow down" (the post itself not seen yet). */
  private provisional = false;
  /** Set lastMine from the next height read if no post of yours explains a "slow down". */
  private holdNext = false;
  private heightTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: ChatHooks,
    private readonly doc: Document = document,
  ) {
    this.list = this.h('ol', 'chat-list');
    this.list.setAttribute('role', 'log');
    this.list.setAttribute('aria-live', 'off');
    this.list.setAttribute('aria-label', 'Tavern messages');
    this.placeholder = this.h('li', 'empty');
    this.more = this.h('button', 'chat-new', 'New messages') as HTMLButtonElement;
    this.more.type = 'button';
    this.more.hidden = true;
    this.say = this.h('span', 'say');
    this.say.setAttribute('role', 'status');
    this.wait = this.h('span', 'wait');
    this.state = this.h('p', 'chat-state note', this.say, this.wait);
    this.input = this.h('input', 'chat-input') as HTMLInputElement;
    this.input.type = 'text';
    this.input.maxLength = TAVERN_MAX_LEN;
    this.input.placeholder = 'Say something';
    this.input.setAttribute('aria-label', 'Message to the Tavern');
    this.input.setAttribute('autocomplete', 'off');
    this.count = this.h('span', 'chat-count', `0/${TAVERN_MAX_LEN}`);
    this.form = this.h('div', 'chat-form', this.input, this.count);
    root.replaceChildren(this.list, this.more, this.state, this.form);

    this.list.addEventListener('scroll', () => {
      this.pinned = this.atBottom();
      if (this.pinned) this.more.hidden = true;
    });
    this.more.addEventListener('click', () => this.toBottom());
    this.input.addEventListener('input', () => {
      this.count.textContent = `${this.input.value.length}/${TAVERN_MAX_LEN}`;
      if (this.said) {
        this.said = '';
        this.render();
      }
    });
    this.input.addEventListener('keydown', (ev) => {
      const e = ev as KeyboardEvent;
      // The chat has the keyboard, blocked or not: no game key (move, map, restart, Forge) sees what is typed here.
      e.stopPropagation();
      if (e.key === 'Escape' || e.code === 'Escape') return this.input.blur();
      if ((e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter') && !e.isComposing) {
        e.preventDefault();
        void this.send();
      }
    });
    this.render();
  }

  /** Merges in what the shell knows now and redraws. */
  update(patch: Partial<ChatState>): void {
    const next = { ...this.s, ...patch };
    if (next.gate === this.s.gate && next.loaded === this.s.loaded && next.me === this.s.me) return;
    const newMe = next.me !== this.s.me;
    this.s = next;
    if (newMe) {
      // The account may arrive after its posts are shown: its cooldown comes from the rows.
      this.lastMine = 0;
      this.provisional = false;
      this.holdNext = false;
      for (const r of this.rows()) {
        const mine = !!next.me && r.dataset.author === next.me;
        r.classList.toggle('mine', mine);
        if (mine) this.lastMine = Math.max(this.lastMine, Number(r.dataset.height) || 0);
      }
    }
    if (next.loaded && this.posts === 0 && !this.announced) this.announce();
    this.render();
    if (newMe && this.cooldown() > 0) this.watchHeight();
  }

  /** Appends a batch from the feed, oldest first. */
  add(b: TavernBatch): void {
    if (!b.posts.length && !b.gap) return;
    const stick = this.pinned || this.atBottom();
    // A backlog (the first read, a catch-up after a gap, a reset) goes in without being read out post by post.
    const backlog = !this.announced || b.gap;
    if (backlog) this.list.setAttribute('aria-live', 'off');
    if (b.reset) {
      for (const c of [...(this.list.children as unknown as HTMLElement[])]) if (c !== this.placeholder) this.list.removeChild(c);
      this.posts = 0;
      this.lastMine = 0;
      this.height = 0;
      this.provisional = false;
      this.list.append(this.h('li', 'gap', RESET_TEXT));
    } else if (b.gap && this.posts > 0) {
      this.list.append(this.h('li', 'gap', GAP_TEXT));
    }
    for (const p of b.posts) {
      this.list.append(this.row(p));
      this.posts++;
      this.height = Math.max(this.height, p.height);
      if (this.s.me && p.author === this.s.me) {
        // The post a "slow down" stood in for: the cooldown follows the real one.
        this.lastMine = this.provisional ? p.height : Math.max(this.lastMine, p.height);
        this.provisional = false;
        if (this.said === SENT_UNSURE) this.said = '';
      }
    }
    // Drawn first (the empty line goes), then scrolled, so the bottom is the real bottom.
    this.render();
    if (stick) {
      this.trim();
      this.toBottom();
    } else {
      this.trim(true);
      if (b.posts.length) this.more.hidden = false;
    }
    if (backlog) setTimeout(() => this.announce(), 0);
    if (this.cooldown() > 0) this.watchHeight();
  }

  /** Shows a new name on the author's rows already drawn (after a claim). */
  rename(author: string, name: string): void {
    for (const r of this.rows()) if (r.dataset.author === author) r.children[0]!.textContent = `@${name}`;
  }

  // ----- posting -----

  private async send(): Promise<void> {
    if (!canPost(this.s.gate) || this.sending || this.cooldown() > 0) return;
    const msg = this.input.value.trim();
    if (!msg) return;
    if (!validPost(msg)) {
      this.said = TAVERN_TEXT.message;
      return this.render();
    }
    this.sending = true;
    this.said = '';
    this.render();
    let r: PostResult;
    try {
      r = await this.hooks.post(msg);
    } catch {
      r = { ok: false, reason: 'refused', text: TAVERN_TEXT.refused };
    }
    this.sending = false;
    if (r.ok || r.reason === 'unknown') {
      this.input.value = '';
      this.count.textContent = `0/${TAVERN_MAX_LEN}`;
      this.pinned = true;
      this.toBottom();
    }
    if (!r.ok) this.said = r.reason === 'unknown' ? SENT_UNSURE : r.text;
    if (!r.ok && r.reason === 'slow-down') {
      // The realm knows a post of yours this panel has not shown: hold from the chain's height.
      if (this.cooldown() === 0) this.holdNext = true;
      this.watchHeight();
    }
    this.render();
  }

  /** Blocks left before the realm takes your next post (0: now). */
  private cooldown(): number {
    return this.lastMine ? Math.max(0, this.lastMine + COOLDOWN_BLOCKS - this.height) : 0;
  }

  /** Reads the chain height every 2 s until the cooldown is over. */
  private watchHeight(): void {
    clearTimeout(this.heightTimer);
    void this.hooks
      .height()
      .then((h) => {
        this.height = Math.max(this.height, h);
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.holdNext) {
          this.holdNext = false;
          if (this.cooldown() === 0 && this.height > 0) {
            this.lastMine = this.height;
            this.provisional = true;
          }
        }
        // The countdown says it now, or the window has passed; with no height known at all, the line stays.
        if (this.said === TAVERN_TEXT['slow-down'] && this.lastMine > 0) this.said = '';
        this.render();
        if (this.cooldown() > 0) this.heightTimer = setTimeout(() => this.watchHeight(), HEIGHT_POLL_MS);
      });
  }

  // ----- drawing -----

  private render(): void {
    const { gate, loaded } = this.s;
    this.list.hidden = gate === 'no-tavern';
    this.form.hidden = !canPost(gate) && gate !== 'checking';
    // Until someone speaks: reading, or empty. Offline before any read: the state line says it.
    const empty = this.posts === 0 && gate !== 'no-tavern' && (loaded || gate !== 'offline');
    this.placeholder.textContent = loaded ? 'No one has spoken yet.' : 'Reading the Tavern...';
    if (empty && !this.placeholderShown) this.list.append(this.placeholder);
    if (!empty && this.placeholderShown) this.list.removeChild(this.placeholder);
    this.placeholderShown = empty;
    const wait = this.cooldown();
    const blocked = !canPost(gate) || this.sending || wait > 0;
    this.input.readOnly = blocked;
    this.input.setAttribute('aria-disabled', String(blocked));
    this.state.classList.toggle('error', !!this.said && this.said !== SENT_UNSURE);
    this.wait.textContent = '';
    switch (gate) {
      case 'guest':
        this.say.replaceChildren('Players who cleared a descent floor or a room post here. ', this.action('Sign in to post', () => this.hooks.signin()));
        break;
      case 'renew':
        this.say.replaceChildren(this.action(RENEW_LINE, () => this.hooks.renew()));
        break;
      case 'ready':
      case 'unchecked': {
        const line = this.sending ? 'Sending...' : this.said;
        this.say.textContent = line || (wait > 0 || gate === 'ready' ? '' : GATE_TEXT.unchecked);
        if (!line && wait > 0) this.wait.textContent = `One message every ${COOLDOWN_BLOCKS} blocks. Next in ${wait}.`;
        break;
      }
      default:
        this.say.textContent = GATE_TEXT[gate];
    }
    // Collapsed, never hidden: the status span stays a live region while empty.
    this.state.classList.toggle('quiet', !this.state.textContent);
  }

  private row(p: TavernPost): HTMLElement {
    const who = this.h('span', 'who', p.name ? `@${p.name}` : shortAddr(p.author));
    who.title = p.author;
    const li = this.h('li', 'post', who, this.h('span', 'msg', p.msg));
    li.dataset.author = p.author;
    li.dataset.height = String(p.height);
    if (this.s.me && p.author === this.s.me) li.classList.add('mine');
    return li;
  }

  private rows(): HTMLElement[] {
    return [...(this.list.children as unknown as HTMLElement[])].filter((c) => c.classList.contains('post'));
  }

  /**
   * Drops the oldest rows (and a gap line left at the top) beyond MAX_ROWS.
   * keepView: the reader is scrolled up; what they read stays where it is.
   */
  private trim(keepView = false): void {
    const before = this.list.scrollHeight;
    const rows = this.rows();
    for (const r of rows.slice(0, Math.max(0, rows.length - MAX_ROWS))) {
      this.list.removeChild(r);
      this.posts--;
    }
    const first = this.list.children[0] as HTMLElement | undefined;
    if (first?.classList.contains('gap') && rows.length > MAX_ROWS) this.list.removeChild(first);
    if (keepView) this.list.scrollTop = Math.max(0, this.list.scrollTop - (before - this.list.scrollHeight));
  }

  private announce(): void {
    this.list.setAttribute('aria-live', 'polite');
    this.announced = true;
  }

  private atBottom(): boolean {
    return this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight <= BOTTOM_SLACK;
  }

  private toBottom(): void {
    this.list.scrollTop = Math.max(0, this.list.scrollHeight - this.list.clientHeight);
    this.pinned = true;
    this.more.hidden = true;
  }

  private action(label: string, run: () => void): HTMLButtonElement {
    const b = this.h('button', 'link', label) as HTMLButtonElement;
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  }

  private h(tag: string, className = '', ...kids: (Node | string)[]): HTMLElement {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    el.append(...kids);
    return el;
  }
}
