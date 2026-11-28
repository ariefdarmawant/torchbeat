import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDoc, type FakeEl } from '../test/fakedom';
import { descentTrayRow, OK_MS, reasonText, Tray, trayRow } from './toasts';
import type { QueueItem } from '../chain/queue';
import type { SubmitState } from '../chain/descentq';

const base: QueueItem = {
  roomID: 'gno.land/r/tbdev/torchbeat/rooms/cellar',
  log: '22',
  relic: 0,
  owner: 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5',
  id: 'a',
  salt: '00',
  state: 'queued',
  createdAt: 0,
  recommitted: false,
  attempts: 0,
};
const item = (o: Partial<QueueItem>): QueueItem => ({ ...base, ...o });
const name = () => 'Cellar Door';

describe('queue tray state mapping', () => {
  it('maps the in-flight states to pending and committing rows', () => {
    expect(trayRow(item({ state: 'queued' }), name)).toMatchObject({ tone: 'pending', label: 'Checking the run', room: 'Cellar Door', retry: false });
    expect(trayRow(item({ state: 'committing' }), name)).toMatchObject({ tone: 'busy', label: 'Committing' });
    expect(trayRow(item({ state: 'committed' }), name)).toMatchObject({ tone: 'busy', label: 'Waiting for the next block' });
    expect(trayRow(item({ state: 'revealing' }), name)).toMatchObject({ tone: 'busy', label: 'Revealing' });
  });

  it('shows VERIFIED with the block height and a room page link', () => {
    const r = trayRow(item({ state: 'verified', verified: { height: 412, txHash: 'x' } }), name);
    expect(r).toMatchObject({ tone: 'ok', label: 'VERIFIED', detail: 'Block 412', link: true, retry: false });
    // A reveal settled from the player record has no height.
    expect(trayRow(item({ state: 'verified', verified: {} }), name)).toMatchObject({ tone: 'ok', detail: 'On your record' });
  });

  it('shows failed rows with a readable reason and no retry when not retryable', () => {
    const r = trayRow(item({ state: 'failed', reason: 'locked', retryable: false }), name);
    expect(r).toMatchObject({ tone: 'bad', label: 'Not saved', retry: false });
    expect(r.detail).toBe(reasonText('locked'));
  });

  it('parks with a Retry button, and says when a parked commit blocks later saves', () => {
    const parked = trayRow(item({ state: 'parked', parkedFrom: 'queued', reason: 'network: fetch failed', retryable: true }), name);
    expect(parked).toMatchObject({ tone: 'parked', label: 'Paused', retry: true, blocks: false });
    const holding = trayRow(item({ state: 'parked', parkedFrom: 'committed', reason: 'cancelled', retryable: true }), name);
    expect(holding).toMatchObject({ tone: 'parked', retry: true, blocks: true });
    expect(holding.detail).toContain('Later saves wait for this one.');
    const sentCommit = trayRow(item({ state: 'parked', parkedFrom: 'committing', commitSent: { sentAt: 1, commitHash: 'h' } }), name);
    expect(sentCommit.blocks).toBe(true);
  });

  it('turns hub and queue reason codes into plain sentences', () => {
    expect(reasonText('locked')).toBe('Clear a room next to it on gno.land first.');
    expect(reasonText('relic')).toBe('This account does not own that relic yet.');
    expect(reasonText('hidden')).toBe('This room is hidden.');
    expect(reasonText('unknown')).toBe('This room is not on this chain.');
    expect(reasonText('run:dead')).toBe('On replay the hero dies before the exit.');
    expect(reasonText('run:unfinished')).toBe('On replay the run stops before the exit.');
    expect(reasonText('run:trailing')).toBe('On replay the log goes on after the clear.');
    expect(reasonText('run:map:size')).toBe('The chain replay did not clear (map:size).');
    expect(reasonText('cancelled')).toBe('You cancelled it in Adena.');
    expect(reasonText('network: tx x not included in time')).toBe('Network trouble: tx x not included in time');
    expect(reasonText('std.InsufficientFundsError')).toBe('Not enough GNOT for the fee.');
    expect(reasonText('something new')).toBe('something new');
  });

  it('never uses an em dash in user-facing copy', () => {
    const states: QueueItem['state'][] = ['queued', 'committing', 'committed', 'revealing', 'verified', 'failed', 'parked'];
    for (const s of states) {
      const r = trayRow(item({ state: s, reason: 'locked', parkedFrom: 'committed', verified: { height: 1 } }), name);
      expect(`${r.label} ${r.detail ?? ''}`).not.toMatch(/—/);
    }
  });
});

describe('descent tray row', () => {
  const st = (o: Partial<SubmitState>): SubmitState => ({ status: 'submitting', day: 20785, attempt: 1, id: 'at1', onChain: 0, floors: 1, ...o });
  const href = 'https://gno.example/descent';

  it('says which floor is being saved, then VERIFIED per landed floor with the descent page', () => {
    expect(descentTrayRow(st({ onChain: 2, floors: 4 }), href)).toMatchObject({ id: 'descent:at1', room: 'Daily Descent', tone: 'busy', label: 'Saving floor 3', detail: '2 of 4 floors verified' });
    const ok = descentTrayRow(st({ status: 'caught-up', onChain: 3, floors: 3 }), href)!;
    expect(ok).toMatchObject({ id: 'descent:at1:3', tone: 'ok', label: 'VERIFIED', detail: '3 floors on gno.land', link: true, href });
    expect(descentTrayRow(st({ status: 'done', onChain: 10, floors: 10 }), href)).toMatchObject({ id: 'descent:at1:10', label: 'VERIFIED' });
  });

  it('shows pauses and refusals, and nothing when there is nothing to send', () => {
    expect(descentTrayRow(st({ status: 'paused' }), href)).toMatchObject({ tone: 'parked', label: 'Paused' });
    expect(descentTrayRow(st({ status: 'stopped', reason: 'run:dead' }), href)).toMatchObject({ tone: 'bad', label: 'Not saved', detail: reasonText('run:dead') });
    for (const status of ['idle', 'not-better', 'old-day'] as const) expect(descentTrayRow(st({ status }), href)).toBeNull();
    expect(descentTrayRow(null, href)).toBeNull();
  });
});

describe('Tray', () => {
  let doc: FakeDoc;
  beforeEach(() => {
    doc = new FakeDoc();
    vi.stubGlobal('document', doc);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mk = () => doc.createElement('div');
  const ids = (root: FakeEl) => root.byClass('row').map((r) => r.dataset.id);
  const hooks = { retry: () => {}, roomName: () => 'Cellar Door', roomUrl: () => 'https://gno.example/room', stamped: () => {} };

  it('drops a VERIFIED row a few seconds after it turned verified, and keeps rows still in flight', () => {
    vi.useFakeTimers();
    const root = mk();
    const tray = new Tray(root as unknown as HTMLElement, hooks);
    tray.render([item({ id: 'a', state: 'committing' }), item({ id: 'b', state: 'revealing' })], null);
    tray.render([item({ id: 'a', state: 'verified', verified: { height: 9, txHash: 'x' } }), item({ id: 'b', state: 'revealing' })], null);
    expect(ids(root)).toEqual(['a', 'b']);
    vi.advanceTimersByTime(OK_MS + 50);
    expect(ids(root)).toEqual(['b']);
  });

  it('hides the tray once its last row is gone', () => {
    vi.useFakeTimers();
    const root = mk();
    const tray = new Tray(root as unknown as HTMLElement, hooks);
    tray.render([item({ id: 'a', state: 'revealing' })], null);
    tray.render([item({ id: 'a', state: 'verified', verified: { height: 9, txHash: 'x' } })], null);
    expect(root.hidden).toBe(false);
    vi.advanceTimersByTime(OK_MS + 50);
    expect(root.hidden).toBe(true);
  });

  it('shows the descent row with a link to the descent page', () => {
    const root = mk();
    const tray = new Tray(root as unknown as HTMLElement, hooks);
    tray.render([], null, descentTrayRow({ status: 'submitting', day: 1, attempt: 1, id: 'z', onChain: 0, floors: 1 }, 'https://gno.example/descent'));
    expect(root.byClass('room')[0]!.textContent).toBe('Daily Descent');
    tray.render([], null, descentTrayRow({ status: 'caught-up', day: 1, attempt: 1, id: 'z', onChain: 1, floors: 1 }, 'https://gno.example/descent'));
    expect((root.find((e) => e.tagName === 'A') as unknown as { href: string }).href).toBe('https://gno.example/descent');
  });

  it('leaves the cards alone when a redraw changes nothing, and fades in only new cards', () => {
    const root = mk();
    const tray = new Tray(root as unknown as HTMLElement, hooks);
    tray.render([item({ id: 'a', state: 'committing' })], 'Play key');
    const first = root.byClass('row')[0]!;
    tray.render([item({ id: 'a', state: 'committing' })], 'Play key');
    expect(root.byClass('row')[0]).toBe(first);
    tray.render([item({ id: 'a', state: 'committed' }), item({ id: 'b', state: 'queued' })], 'Play key');
    const [a, b] = root.byClass('row');
    expect(a!.classList.contains('kept')).toBe(true);
    expect(b!.classList.contains('kept')).toBe(false);
  });
});
