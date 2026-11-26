import { describe, expect, it } from 'vitest';
import { NOT_SENT, type SubmitState } from '../chain/descentq';
import { OLD_DAY_LINE, RENEW_LINE, descentNote } from './descentnote';

const st = (status: SubmitState['status'], o: Partial<SubmitState> = {}): SubmitState => ({ status, day: 20784, attempt: 2, id: 'run-a', onChain: 1, floors: 3, ...o });

describe('descentNote', () => {
  it('stays the local line for a guest', () => {
    expect(descentNote(st('caught-up'), { signedIn: false, renew: false })).toEqual({ text: 'Played locally. Not saved to gno.land.' });
  });

  it('offers to sign once more when the play key cannot send the descent', () => {
    expect(descentNote(st('submitting'), { signedIn: true, renew: true })).toEqual({ text: RENEW_LINE, action: 'save' });
    expect(descentNote(st('needs-session'), { signedIn: true, renew: false })).toEqual({ text: RENEW_LINE, action: 'save' });
    expect(RENEW_LINE).toBe('Sign once more to enable the descent and chat.');
  });

  it('says where the run stands on gno.land', () => {
    const on = { signedIn: true, renew: false };
    expect(descentNote(st('submitting'), on).text).toBe('Sending to gno.land: 1 of 3 floors verified.');
    expect(descentNote(st('caught-up', { onChain: 3 }), on).text).toBe('3 floors verified on gno.land.');
    expect(descentNote(st('caught-up', { onChain: 1, floors: 1 }), on).text).toBe('1 floor verified on gno.land.');
    expect(descentNote(st('done', { onChain: 10, floors: 10 }), on).text).toBe('All 10 floors verified on gno.land.');
    expect(descentNote(st('not-better', { reason: NOT_SENT.chainBest }), on).text).toBe('Not sent: your best today on gno.land is as good or better.');
    expect(descentNote(st('not-better', { reason: NOT_SENT.betterRun }), on).text).toBe('Not sent: a better run of yours today is being sent.');
    expect(descentNote(st('not-better', { reason: NOT_SENT.waiting }), on).text).toBe(
      'Not sent yet: a better run from another tab is being sent. This one goes if it ends better.',
    );
    expect(descentNote(st('not-better', { reason: NOT_SENT.replaced }), on).text).toBe('Not sent: a better run from another tab replaced it.');
    expect(descentNote(st('old-day'), on).text).toBe(OLD_DAY_LINE);
    expect(OLD_DAY_LINE).toBe("Yesterday's run, kept on this device.");
    expect(descentNote(st('waiting-day'), on).text).toBe("Waiting for gno.land's day to start. Your clock is ahead of it.");
    expect(descentNote(st('waiting-day', { reason: 'the chain day has not started' }), on).text).toBe(
      "gno.land's day has not started yet. It tries again after your next floor or a reload.",
    );
    expect(descentNote(st('busy'), on).text).toBe('Another tab is sending your descent to gno.land.');
    expect(descentNote(st('paused', { reason: 'network: fetch failed' }), on).text).toBe('Sending paused. It tries again after your next floor or a reload.');
    expect(descentNote(st('stopped', { reason: 'mismatch' }), on).text).toBe('gno.land did not accept this run (mismatch).');
    expect(descentNote(null, on).text).toBe('Played locally.');
  });

  it('never uses an em dash', () => {
    const all = (['submitting', 'caught-up', 'done', 'not-better', 'busy', 'old-day', 'waiting-day', 'needs-session', 'paused', 'stopped', 'idle'] as const).map(
      (s) => descentNote(st(s, { reason: 'x' }), { signedIn: true, renew: false }).text,
    );
    for (const t of all) expect(t).not.toMatch(/\u2014/);
  });
});
