import { describe, expect, it } from 'vitest';
import { SESSION_LINE, SIGNOUT_LINE, signOutNotice, signinStep } from './signin';
import { SESSION_SPEND_LIMIT, SESSION_TTL_S } from '../chain/session';

describe('sign-in steps', () => {
  const ok = { hasAdena: true, address: 'g1x', chainId: 'onyx-1', balance: 5n, session: false };

  it('walks Adena, network, balance, session in that order', () => {
    expect(signinStep({ ...ok, hasAdena: false }, 'onyx-1')).toBe('install');
    expect(signinStep({ ...ok, address: null }, 'onyx-1')).toBe('connect');
    expect(signinStep({ ...ok, chainId: 'test5' }, 'onyx-1')).toBe('network');
    expect(signinStep({ ...ok, chainId: null }, 'onyx-1')).toBe('network');
    expect(signinStep({ ...ok, balance: 0n }, 'onyx-1')).toBe('fund');
    expect(signinStep({ ...ok, balance: null }, 'onyx-1')).toBe('checking');
    expect(signinStep(ok, 'onyx-1')).toBe('session');
    expect(signinStep({ ...ok, session: true }, 'onyx-1')).toBe('done');
  });

  it('explains the session in one line with the real limits', () => {
    expect(SESSION_LINE).toBe('One signature creates a 7-day play key that can only send runs to Torchbeat and spend at most 50 test GNOT.');
    // The line must stay true to the terms session.ts actually signs.
    expect(SESSION_TTL_S).toBe(7 * 24 * 60 * 60);
    expect(SESSION_SPEND_LIMIT).toBe('50000000ugnot');
  });

  it('says what sign-out does to the play key, and that a key not revoked lives until it expires', () => {
    expect(SIGNOUT_LINE).toBe(
      'Sign out asks Adena to revoke the play key. If you decline, it is forgotten here but stays valid on chain until it expires, up to 7 days.',
    );
    expect(signOutNotice('revoked')).toEqual({ text: 'Signed out. The play key is revoked on chain.', tone: 'info' });
    expect(signOutNotice('forgotten')).toEqual({
      text: 'Signed out. The play key is forgotten in this browser, but it was not revoked: it stays valid on chain until it expires, up to 7 days.',
      tone: 'bad',
    });
    expect(signOutNotice('none')).toEqual({ text: 'Signed out.', tone: 'info' });
  });
});
