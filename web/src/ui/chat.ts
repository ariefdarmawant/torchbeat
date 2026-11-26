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
// Cooldown: the realm takes one post per author every 5 blocks. After your
// post lands the panel reads the chain height until the 5 blocks have passed
// and keeps the input disabled, counting the blocks down.

import { shortAddr } from '../chain/hub';
import { TAVERN_MAX_LEN, TAVERN_TEXT, validPost, type PostResult, type TavernBatch, type TavernPost } from '../chain/tavern';
import { RENEW_LINE } from './descentnote';

/** What blocks posting, most blocking first, or 'ready'. */
export type ChatGate = 'no-tavern' | 'offline' | 'guest' | 'renew' | 'checking' | 'not-clearer' | 'ready';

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
}

export function chatGate(f: ChatFacts): ChatGate {
  if (!f.tavern) return 'no-tavern';
  if (!f.online) return 'offline';
  if (!f.signedIn) return 'guest';
  if (!f.canSign) return 'renew';
  if (f.cleared === null) return 'checking';
  return f.cleared < 1 ? 'not-clearer' : 'ready';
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

const GATE_TEXT: Record<Exclude<ChatGate, 'ready' | 'guest' | 'renew'>, string> = {
  'no-tavern': 'This build has no Tavern set.',
  offline: 'Offline. The Tavern is on gno.land.',
  checking: 'Loading your record...',
  'not-clearer': TAVERN_TEXT['explore-first'],
};

export const SENT_UNSURE = 'Sent? It will show here if it landed.';
export const GAP_TEXT = 'Some older messages scrolled away.';

export class ChatPanel {
  private s: ChatState = { gate: 'offline', loaded: false, me: null };
  private readonly list: HTMLElement;
  private readonly more: HTMLButtonElement;
  private readonly state: HTMLElement;
  private readonly form: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly placeholder: HTMLElement;
  private posts = 0;
  private placeholderShown = false;
  /** The reader is at the bottom: new posts keep it there. */
  private pinned = true;
  private sending = false;
  /** A line under the list after a post (an error, or "Sent?"); cleared on the next try. */
  private said = '';
  /** The height of your newest post seen, and the newest chain height known. */
  private lastMine = 0;
  private height = 0;
  private heightTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: ChatHooks,
    private readonly doc: Document = document,
  ) {
    this.list = this.h('ol', 'chat-list');
    this.list.setAttribute('aria-live', 'polite');
    this.list.setAttribute('aria-label', 'Tavern messages');
    this.placeholder = this.h('li', 'empty');
    this.more = this.h('button', 'chat-new', 'New messages') as HTMLButtonElement;
    this.more.type = 'button';
    this.more.hidden = true;
    this.state = this.h('p', 'chat-state note');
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
      // The chat has the keyboard: no game key (move, map, restart, Forge) sees what is typed here.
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
    if (next.me !== this.s.me) {
      this.lastMine = 0;
      for (const r of this.rows()) r.classList.toggle('mine', !!next.me && r.dataset.author === next.me);
    }
    this.s = next;
    this.render();
  }

  /** Appends a batch from the feed, oldest first. */
  add(b: TavernBatch): void {
    if (!b.posts.length && !b.gap) return;
    const stick = this.pinned || this.atBottom();
    if (b.gap && this.posts > 0) this.list.append(this.h('li', 'gap', GAP_TEXT));
    for (const p of b.posts) {
      this.list.append(this.row(p));
      this.posts++;
      this.height = Math.max(this.height, p.height);
      if (this.s.me && p.author === this.s.me) this.lastMine = Math.max(this.lastMine, p.height);
    }
    // Drawn first (the empty line goes), then scrolled, so the bottom is the real bottom.
    this.render();
    if (stick) {
      this.trim();
      this.toBottom();
    } else if (b.posts.length) {
      this.more.hidden = false;
    }
    if (this.cooldown() > 0) this.watchHeight();
  }

  /** Shows a new name on the author's rows already drawn (after a claim). */
  rename(author: string, name: string): void {
    for (const r of this.rows()) if (r.dataset.author === author) r.children[0]!.textContent = `@${name}`;
  }

  // ----- posting -----

  private async send(): Promise<void> {
    if (this.s.gate !== 'ready' || this.sending || this.cooldown() > 0) return;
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
    if (!r.ok && r.reason === 'slow-down') this.watchHeight();
    this.render();
    if (this.s.gate === 'ready' && this.cooldown() === 0) this.input.focus();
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
        this.render();
        if (this.cooldown() > 0) this.heightTimer = setTimeout(() => this.watchHeight(), HEIGHT_POLL_MS);
        else if (this.s.gate === 'ready' && this.said === TAVERN_TEXT['slow-down']) {
          this.said = '';
          this.render();
        }
      });
  }

  // ----- drawing -----

  private render(): void {
    const { gate, loaded } = this.s;
    this.list.hidden = gate === 'no-tavern';
    this.form.hidden = gate !== 'ready' && gate !== 'checking';
    // Until someone speaks: reading, or empty. Offline before any read: the state line says it.
    const empty = this.posts === 0 && gate !== 'no-tavern' && (loaded || gate !== 'offline');
    this.placeholder.textContent = loaded ? 'No one has spoken yet.' : 'Reading the Tavern...';
    if (empty && !this.placeholderShown) this.list.append(this.placeholder);
    if (!empty && this.placeholderShown) this.list.removeChild(this.placeholder);
    this.placeholderShown = empty;
    const wait = this.cooldown();
    this.input.disabled = gate !== 'ready' || this.sending || wait > 0;
    this.state.classList.toggle('error', !!this.said && this.said !== SENT_UNSURE);
    switch (gate) {
      case 'guest':
        return this.state.replaceChildren('Players who cleared a room post here. ', this.action('Sign in to post', () => this.hooks.signin()));
      case 'renew':
        return this.state.replaceChildren(this.action(RENEW_LINE, () => this.hooks.renew()));
      case 'ready':
        this.state.textContent = this.sending ? 'Sending...' : this.said || (wait > 0 ? `One message every ${COOLDOWN_BLOCKS} blocks. Next in ${wait}.` : '');
        return;
      default:
        this.state.textContent = GATE_TEXT[gate];
    }
  }

  private row(p: TavernPost): HTMLElement {
    const who = this.h('span', 'who', p.name ? `@${p.name}` : shortAddr(p.author));
    who.title = p.author;
    const li = this.h('li', 'post', who, this.h('span', 'msg', p.msg));
    li.dataset.author = p.author;
    if (this.s.me && p.author === this.s.me) li.classList.add('mine');
    return li;
  }

  private rows(): HTMLElement[] {
    return [...(this.list.children as unknown as HTMLElement[])].filter((c) => c.classList.contains('post'));
  }

  /** Drops the oldest rows (and a gap line left at the top) beyond MAX_ROWS. */
  private trim(): void {
    const rows = this.rows();
    for (const r of rows.slice(0, Math.max(0, rows.length - MAX_ROWS))) {
      this.list.removeChild(r);
      this.posts--;
    }
    const first = this.list.children[0] as HTMLElement | undefined;
    if (first?.classList.contains('gap')) this.list.removeChild(first);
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
