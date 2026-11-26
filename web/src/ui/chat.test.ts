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

beforeEach(() => {
  seq = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('chatGate', () => {
  const base = { tavern: true, online: true, signedIn: true, canSign: true, cleared: 1 as number | null };
  it('picks the one state the panel shows, most blocking first', () => {
    expect(chatGate({ ...base, tavern: false })).toBe('no-tavern');
    expect(chatGate({ ...base, online: false })).toBe('offline');
    expect(chatGate({ ...base, signedIn: false })).toBe('guest');
    expect(chatGate({ ...base, canSign: false })).toBe('renew');
    expect(chatGate({ ...base, cleared: null })).toBe('checking');
    expect(chatGate({ ...base, cleared: 0 })).toBe('not-clearer');
    expect(chatGate(base)).toBe('ready');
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

  it('shows the cooldown after your post, counting blocks down, with the input disabled until it ends', async () => {
    vi.useFakeTimers();
    let h = 0;
    const { chat, input, state } = setup({ height: vi.fn(async () => h) });
    chat.update({ gate: 'ready', loaded: true, me: ME });
    h = 21;
    chat.add({ posts: [post({ author: ME, height: 20 })], gap: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(input.disabled).toBe(true);
    expect(state()).toBe('One message every 5 blocks. Next in 4.');
    h = 24;
    await vi.advanceTimersByTimeAsync(2000);
    expect(state()).toBe('One message every 5 blocks. Next in 1.');
    h = 25;
    await vi.advanceTimersByTimeAsync(2000);
    expect(input.disabled).toBe(false);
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
    expect(input.disabled).toBe(true);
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
    expect(input.disabled).toBe(false);
  });

  it('shows each gate honestly, with the sign-in and renew actions', () => {
    const { chat, hooks, q, state } = setup();
    const form = q('chat-form');
    const act = () => q('chat-state').children.find((c) => c.tagName === 'BUTTON');

    chat.update({ gate: 'no-tavern', loaded: false, me: null });
    expect(state()).toBe('This build has no Tavern set.');
    expect(form.hidden).toBe(true);
    expect(q('chat-list').hidden).toBe(true);

    chat.update({ gate: 'offline' });
    expect(state()).toBe('Offline. The Tavern is on gno.land.');
    expect(form.hidden).toBe(true);
    expect(q('chat-list').hidden).toBe(false);

    chat.update({ gate: 'guest' });
    expect(state()).toContain('Players who cleared a room post here.');
    act()!.click();
    expect(hooks.signin).toHaveBeenCalled();

    chat.update({ gate: 'not-clearer' });
    expect(state()).toBe('Clear a room to join the conversation.');
    expect(form.hidden).toBe(true);

    chat.update({ gate: 'renew' });
    expect(act()!.textContent).toBe('Sign once more to enable the descent and chat.');
    act()!.click();
    expect(hooks.renew).toHaveBeenCalled();

    chat.update({ gate: 'checking' });
    expect(state()).toBe('Loading your record...');
    expect(q('chat-input').disabled).toBe(true);

    chat.update({ gate: 'ready' });
    expect(form.hidden).toBe(false);
    expect(q('chat-input').disabled).toBe(false);
  });

  it('shows a new name on your earlier posts after you claim it', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    chat.add({ posts: [post({ author: ME }), post()], gap: false });
    chat.rename(ME, 'nym-arief123');
    expect(rows(list).map((r) => r.byClass('who')[0]!.textContent)).toEqual(['@nym-arief123', 'g1us84…njlj']);
  });

  it('keeps at most 100 messages', () => {
    const { chat, list } = setup();
    chat.update({ gate: 'ready', loaded: true, me: ME });
    for (let i = 0; i < 3; i++) chat.add({ posts: Array.from({ length: 50 }, () => post()), gap: false });
    expect(rows(list)).toHaveLength(100);
    expect(rows(list)[0]!.byClass('msg')[0]!.textContent).toBe('post 51');
  });
});
