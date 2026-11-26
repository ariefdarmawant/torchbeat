import { describe, expect, it } from 'vitest';
import { reasonText, trayRow } from './toasts';
import type { QueueItem } from '../chain/queue';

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
