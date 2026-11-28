import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel, chatGate, type ChatHooks } from './chat';
import { FakeDoc, ROW_PX, type FakeEl } from '../test/fakedom';
import type { PostResult, TavernPost } from '../chain/tavern';

const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const OTHER = 'g1us8428u2a5satrlxzagqqa5m6vmuze025anjlj';

let seq = 0;
const post = (o: Partial<TavernPost> = {}): TavernPost => ({ seq: ++seq, author: OTHER, name: '', msg: `post ${seq}`, height: 10 + seq, ...o });

function setup(o: Partial<ChatHooks> = {}) {
  const doc = new FakeDoc();
  const root = doc.createElement('div');
  const hooks: ChatHooks = {
    post: vi.fn(async (): Promise<PostResult> => ({ ok: true })),
    signin: vi.fn(),
    renew: vi.fn(),
    height: vi.fn(async () => 0),
    ...o,
  };
  const chat = new ChatPanel(root as unknown as HTMLElement, hooks, doc as unknown as Document);
  const q = (cls: string) => root.byClass(cls)[0]!;
  const list = q('chat-list');
  list.clientHeight = 5 * ROW_PX;
  return { doc, root, chat, hooks, q, list, input: q('chat-input'), state: () => q('chat-state').textContent };
}

const rows = (list: FakeEl) => list.children.filter((c) => c.classList.contains('post'));
const type = (input: FakeEl, text: string) => {
  input.value = text;
  input.dispatch('input');
};
const enter = (input: FakeEl) => input.dispatch('keydown', { code: 'Enter', key: 'Enter' });
/** Blocked for typing and posting, but still focusable (a disabled input drops focus to the page, where keys are game keys). */
const blocked = (input: FakeEl) => {
  expect(input.disabled).toBe(false);
  return input.readOnly && input.getAttribute('aria-disabled') === 'true';
};

beforeEach(() => {
  seq = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('chatGate', () => {
  const base = { tavern: true, online: true, signedIn: true, canSign: true, cleared: 1 as number | null, floors: 0 as number | null, recordFailed: false };
  it('picks the one state the panel shows, most blocking first', () => {
    expect(chatGate({ ...base, tavern: false })).toBe('no-tavern');
    expect(chatGate({ ...base, online: false })).toBe('offline');
    expect(chatGate({ ...base, signedIn: false })).toBe('guest');
    expect(chatGate({ ...base, canSign: false })).toBe('renew');
    expect(chatGate({ ...base, cleared: null })).toBe('checking');
    // The record could not be read (hub unreachable): say so, and let the realm decide.
    expect(chatGate({ ...base, cleared: null, recordFailed: true })).toBe('unchecked');
    expect(chatGate({ ...base, cleared: 0 })).toBe('not-clearer');
    expect(chatGate(base)).toBe('ready');
  });

  it('lets a descent floor stand in for a room', () => {
    expect(chatGate({ ...base, cleared: 0, floors: 1 })).toBe('ready');
    expect(chatGate({ ...base, cleared: null, floors: 3 })).toBe('ready');
    expect(chatGate({ ...base, cleared: 0, floors: null })).toBe('checking');
    expect(chatGate({ ...base, cleared: 0, floors: null, recordFailed: true })).toBe('unchecked');
  });
});

describe('ChatPanel', () => {
  it('renders posts as text, never as markup, with @name or a short address', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: [post({ name: 'nym-torch123', msg: '<b>hi</b>' }), post({ author: OTHER, name: '<img src=x onerror=alert(1)>' }), post({ author: ME })], gap: false });
    const r = rows(list);
    expect(r.map((x) => x.byClass('who')[0]!.textContent)).toEqual(['@nym-torch123', '@<img src=x onerror=alert(1)>', 'g1jg8m…sqf5']);
    expect(r[0]!.byClass('msg')[0]!.textContent).toBe('<b>hi</b>');
    expect(list.all().some((e) => e.tagName === 'B' || e.tagName === 'IMG')).toBe(false);
    expect(r.map((x) => x.classList.contains('mine'))).toEqual([false, false, true]);
    expect(r[1]!.byClass('who')[0]!.title).toBe(OTHER);
  });

  it('says it is loading, then that the Tavern is quiet, until someone speaks', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'guest', loaded: false, me: null });
    expect(list.textContent).toBe('Reading the Tavern...');
    chat.update({ loaded: true });
    expect(list.textContent).toBe('No one has spoken yet.');
    chat.add({ posts: [post()], gap: false });
    expect(list.textContent).not.toContain('No one has spoken yet.');
  });

  it('keeps the newest message in view while the reader is at the bottom', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: Array.from({ length: 10 }, () => post()), gap: false });
    expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight);
    chat.add({ posts: [post()], gap: false });
    expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight);
  });

  it('does not yank a reader who scrolled up: a "New messages" button instead', () => {
    const { chat, list, q } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: Array.from({ length: 10 }, () => post()), gap: false });
    const more = q('chat-new');
    expect(more.hidden).toBe(true);
    list.scrollTop = 40;
    list.dispatch('scroll');
    chat.add({ posts: [post()], gap: false });
    expect(list.scrollTop).toBe(40);
    expect(more.hidden).toBe(false);
    expect(more.textContent).toBe('New messages');
    more.click();
    expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight);
    expect(more.hidden).toBe(true);
    // Scrolling down by hand clears it too.
    list.scrollTop = 0;
    list.dispatch('scroll');
    chat.add({ posts: [post()], gap: false });
    expect(more.hidden).toBe(false);
    list.scrollTop = list.scrollHeight - list.clientHeight;
    list.dispatch('scroll');
    expect(more.hidden).toBe(true);
  });

  it('marks a gap where older messages scrolled away unseen', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: [post()], gap: false });
    chat.add({ posts: [post({ seq: 40 })], gap: true });
    expect(list.children.map((c) => c.className)).toEqual(['post', 'gap', 'post']);
    expect(list.byClass('gap')[0]!.textContent).toBe('Some older messages scrolled away.');
  });

  it('shows the cooldown after your post, counting blocks down, with the input blocked (never disabled) until it ends', async () => {
    vi.useFakeTimers();
    let h = 0;
    const { chat, input, state } = setup({ height: vi.fn(async () => h) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    h = 21;
    chat.add({ posts: [post({ author: ME, height: 20 })], gap: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(blocked(input)).toBe(true);
    expect(state()).toBe('One message every 5 blocks. Next in 4.');
    h = 24;
    await vi.advanceTimersByTimeAsync(2000);
    expect(state()).toBe('One message every 5 blocks. Next in 1.');
    h = 25;
    await vi.advanceTimersByTimeAsync(2000);
    expect(blocked(input)).toBe(false);
    expect(state()).toBe('');
  });

  it('posts with Enter after checking the realm’s charset, and clears the input once it lands', async () => {
    const { chat, hooks, input, state, q } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    expect(input.maxLength).toBe(140);
    type(input, 'café time');
    expect(q('chat-count').textContent).toBe('9/140');
    enter(input);
    await Promise.resolve();
    expect(hooks.post).not.toHaveBeenCalled();
    expect(state()).toMatch(/letters, digits, spaces/);
    type(input, '  Lit the torches.  ');
    enter(input);
    expect(state()).toBe('Sending...');
    expect(blocked(input)).toBe(true);
    await vi.waitFor(() => expect(input.value).toBe(''));
    expect(hooks.post).toHaveBeenCalledWith('Lit the torches.');
    expect(state()).toBe('');
    // Blank input: nothing is sent.
    enter(input);
    expect(hooks.post).toHaveBeenCalledTimes(1);
  });

  it('keeps game keys out of the chat input', () => {
    const { chat, input, root } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    const seen: string[] = [];
    root.addEventListener('keydown', (e) => seen.push(e.code!));
    for (const code of ['KeyM', 'KeyR', 'ArrowUp', 'Space', 'KeyF']) {
      const e = input.dispatch('keydown', { code, key: code });
      expect(e.propagationStopped).toBe(true);
    }
    expect(seen).toEqual([]);
    // Escape leaves the input, and stops there too.
    input.focus();
    expect(input.dispatch('keydown', { code: 'Escape', key: 'Escape' }).propagationStopped).toBe(true);
    expect(input.focused).toBe(false);
  });

  it('says "Sent?" when a post was not seen landing, and does not invite a duplicate', async () => {
    const { chat, input, state } = setup({ post: vi.fn(async (): Promise<PostResult> => ({ ok: false, reason: 'unknown', text: 'x' })) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    type(input, 'Hello');
    enter(input);
    await vi.waitFor(() => expect(state()).toBe('Sent? It will show here if it landed.'));
    expect(input.value).toBe('');
  });

  it('keeps the text and says why when the Tavern refuses it', async () => {
    const { chat, input, state } = setup({ post: vi.fn(async (): Promise<PostResult> => ({ ok: false, reason: 'network', text: 'Could not reach gno.land. Try again in a moment.' })) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    type(input, 'Hello');
    enter(input);
    await vi.waitFor(() => expect(state()).toBe('Could not reach gno.land. Try again in a moment.'));
    expect(input.value).toBe('Hello');
    expect(blocked(input)).toBe(false);
  });

  it('shows each gate honestly, with the sign-in and renew actions', () => {
    const { chat, hooks, q, state } = setup();
    const form = q('chat-form');
    const act = () => q('chat-state').all().find((c) => c.tagName === 'BUTTON');

    chat.update({ gate: 'no-tavern', loaded: false, me: null });
    expect(state()).toBe('This build has no Tavern set.');
    expect(form.hidden).toBe(true);
    expect(q('chat-list').hidden).toBe(true);

    chat.update({ gate: 'offline' });
    expect(state()).toBe('Offline. The Tavern is on gno.land.');
    expect(form.hidden).toBe(true);
    expect(q('chat-list').hidden).toBe(false);

    chat.update({ gate: 'guest' });
    expect(state()).toContain('Players who cleared a descent floor or a room post here.');
    act()!.click();
    expect(hooks.signin).toHaveBeenCalled();

    chat.update({ gate: 'not-clearer' });
    expect(state()).toBe('Clear a descent floor or a room to join the conversation.');
    expect(form.hidden).toBe(true);

    chat.update({ gate: 'renew' });
    expect(act()!.textContent).toBe('Sign once more to enable the descent and chat.');
    act()!.click();
    expect(hooks.renew).toHaveBeenCalled();

    chat.update({ gate: 'checking' });
    expect(state()).toBe('Loading your record...');
    expect(blocked(q('chat-input'))).toBe(true);

    chat.update({ gate: 'unchecked' });
    expect(state()).toBe('Your record did not load. The Tavern checks it when you post.');
    expect(form.hidden).toBe(false);
    expect(blocked(q('chat-input'))).toBe(false);

    chat.update({ gate: 'ready' });
    expect(form.hidden).toBe(false);
    expect(blocked(q('chat-input'))).toBe(false);
  });

  it('shows a new name on your earlier posts after you claim it', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: [post({ author: ME }), post()], gap: false });
    chat.rename(ME, 'nym-arief123');
    expect(rows(list).map((r) => r.byClass('who')[0]!.textContent)).toEqual(['@nym-arief123', 'g1us84…njlj']);
  });

  it('keeps your cooldown when the account arrives after the feed (add, then me)', async () => {
    vi.useFakeTimers();
    const { chat, input, state } = setup({ height: vi.fn(async () => 21) });
    chat.update({ gate: 'guest', loaded: true, me: null });
    chat.add({ posts: [post({ author: ME, height: 20 }), post({ height: 19 })], gap: false });
    chat.update({ gate: 'ready', me: ME });
    await vi.advanceTimersByTimeAsync(0);
    expect(blocked(input)).toBe(true);
    expect(state()).toBe('One message every 5 blocks. Next in 4.');
    // Another account signing in on this page has no cooldown of its own.
    chat.update({ me: OTHER });
    await vi.advanceTimersByTimeAsync(0);
    expect(state()).toBe('One message every 5 blocks. Next in 3.'); // OTHER posted at 19
  });

  it('holds a cooldown after "slow down" even when it saw no post of yours (another tab)', async () => {
    vi.useFakeTimers();
    let h = 30;
    const slow: PostResult = { ok: false, reason: 'slow-down', text: 'One message every 5 blocks. Try again in a few seconds.' };
    const { chat, input, state, hooks } = setup({ height: vi.fn(async () => h), post: vi.fn(async () => slow) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    type(input, 'Hello');
    enter(input);
    await vi.advanceTimersByTimeAsync(0);
    expect(blocked(input)).toBe(true);
    expect(state()).toBe('One message every 5 blocks. Next in 5.');
    h = 33;
    await vi.advanceTimersByTimeAsync(2000);
    expect(state()).toBe('One message every 5 blocks. Next in 2.');
    enter(input);
    expect(hooks.post).toHaveBeenCalledTimes(1);
    // The real post shows up (sent from another tab at 29): the cooldown follows it.
    chat.add({ posts: [post({ author: ME, height: 29 })], gap: false });
    expect(state()).toBe('One message every 5 blocks. Next in 1.');
    h = 34;
    await vi.advanceTimersByTimeAsync(2000);
    expect(blocked(input)).toBe(false);
    expect(input.value).toBe('Hello');
  });

  it('keeps game keys on the input while sending and during the cooldown', async () => {
    vi.useFakeTimers();
    let land!: (r: PostResult) => void;
    const { chat, input, root, hooks } = setup({ height: vi.fn(async () => 41), post: vi.fn(() => new Promise<PostResult>((r) => (land = r))) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    const seen: string[] = [];
    root.addEventListener('keydown', (e) => seen.push(e.code!));
    input.focus();
    type(input, 'Onward');
    enter(input);
    const keys = () => ['KeyR', 'KeyM'].map((code) => input.dispatch('keydown', { code, key: code.slice(3).toLowerCase() }).propagationStopped);
    expect(blocked(input)).toBe(true); // sending
    expect(keys()).toEqual([true, true]);
    chat.add({ posts: [post({ author: ME, height: 40, msg: 'Onward' })], gap: false });
    land({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(blocked(input)).toBe(true); // cooldown
    expect(input.focused).toBe(true);
    expect(keys()).toEqual([true, true]);
    enter(input);
    expect(hooks.post).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([]);
  });

  it('keeps "slow down" when no height can be read, rather than an open input with no reason', async () => {
    vi.useFakeTimers();
    const slow: PostResult = { ok: false, reason: 'slow-down', text: 'One message every 5 blocks. Try again in a few seconds.' };
    const { chat, input, state } = setup({ height: vi.fn(() => Promise.reject(new Error('down'))), post: vi.fn(async () => slow) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    type(input, 'Hello');
    enter(input);
    await vi.advanceTimersByTimeAsync(0);
    expect(state()).toBe('One message every 5 blocks. Try again in a few seconds.');
  });

  it('drops "Sent?" once your post shows, so the cooldown is visible', async () => {
    vi.useFakeTimers();
    const { chat, input, state } = setup({ height: vi.fn(async () => 51), post: vi.fn(async (): Promise<PostResult> => ({ ok: false, reason: 'unknown', text: 'x' })) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    type(input, 'Hello');
    enter(input);
    await vi.advanceTimersByTimeAsync(0);
    expect(state()).toBe('Sent? It will show here if it landed.');
    chat.add({ posts: [post({ author: ME, height: 50, msg: 'Hello' })], gap: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(state()).toBe('One message every 5 blocks. Next in 4.');
  });

  it('announces new posts, but not the backlog of a first read or a catch-up after a gap', async () => {
    vi.useFakeTimers();
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: false, me: ME });
    expect(list.getAttribute('role')).toBe('log');
    expect(list.getAttribute('aria-live')).toBe('off');
    chat.add({ posts: Array.from({ length: 50 }, () => post()), gap: false });
    expect(list.getAttribute('aria-live')).toBe('off'); // appended silently
    await vi.advanceTimersByTimeAsync(0);
    expect(list.getAttribute('aria-live')).toBe('polite');
    chat.add({ posts: [post()], gap: false });
    expect(list.getAttribute('aria-live')).toBe('polite');
    chat.add({ posts: Array.from({ length: 50 }, () => post({ seq: 900 + seq })), gap: true });
    expect(list.getAttribute('aria-live')).toBe('off');
    await vi.advanceTimersByTimeAsync(0);
    expect(list.getAttribute('aria-live')).toBe('polite');
  });

  it('says what went wrong in a status line that stays in the page while empty, so a screen reader hears what lands in it', () => {
    const { chat, q } = setup();
    expect(q('chat-state').all().some((e) => e.getAttribute('role') === 'status')).toBe(true);
    chat.update({ gate: 'ready', loaded: true, me: ME });
    expect(q('chat-state').textContent).toBe('');
    // Visually collapsed, never hidden: display:none would drop the live region.
    expect(q('chat-state').hidden).toBe(false);
    expect(q('chat-state').classList.contains('quiet')).toBe(true);
    chat.update({ gate: 'offline', loaded: true, me: ME });
    expect(q('chat-state').classList.contains('quiet')).toBe(false);
  });

  it('starts over with an honest line when the board was reset', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: [post(), post()], gap: false });
    chat.add({ posts: [post({ seq: 1, msg: 'fresh' })], gap: true, reset: true });
    expect(list.children.map((c) => c.className)).toEqual(['gap', 'post']);
    expect(list.byClass('gap')[0]!.textContent).toBe('The chat was reset.');
    expect(rows(list).map((r) => r.byClass('msg')[0]!.textContent)).toEqual(['fresh']);
    // A reset to an empty board: the line, and the empty Tavern.
    chat.add({ posts: [], gap: true, reset: true });
    expect(list.textContent).toBe('The chat was reset.No one has spoken yet.');
  });

  it('caps the rows while the reader is scrolled up, without moving what they read', () => {
    const { chat, list, q } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: Array.from({ length: 100 }, () => post()), gap: false });
    list.scrollTop = 400;
    list.dispatch('scroll');
    const reading = rows(list)[20]!; // the row at offset 400
    chat.add({ posts: Array.from({ length: 10 }, () => post()), gap: false });
    expect(rows(list)).toHaveLength(100);
    expect(rows(list).indexOf(reading) * ROW_PX).toBe(list.scrollTop);
    expect(q('chat-new').hidden).toBe(false);
  });

  it('keeps at most 100 messages', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    for (let i = 0; i < 3; i++) chat.add({ posts: Array.from({ length: 50 }, () => post()), gap: false });
    expect(rows(list)).toHaveLength(100);
    expect(rows(list)[0]!.byClass('msg')[0]!.textContent).toBe('post 51');
  });
});
