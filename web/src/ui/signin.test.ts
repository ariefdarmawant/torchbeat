import { afterEach, describe, expect, it } from 'vitest';
import { NAME_LINE, SESSION_LINE, SIGNOUT_LINE, canClaimName, fundLine, namePriceLine, nymForm, signOutNotice, signinStep } from './signin';
import { FakeDoc, type FakeEl } from '../test/fakedom';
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

  it('says what sign-out does to the play key, and that a key not revoked is revoked at the next sign-in here or expires', () => {
    expect(SIGNOUT_LINE).toBe(
      'Sign out asks Adena to revoke the play key. If you decline, this browser stops using it and revokes it the next time you make a play key here; otherwise it expires within 7 days.',
    );
    expect(signOutNotice('revoked')).toEqual({ text: 'Signed out. The play key is revoked on chain.', tone: 'info' });
    expect(signOutNotice('forgotten')).toEqual({
      text: 'Signed out. The play key was not revoked: this browser no longer uses it and revokes it the next time you make a play key here; otherwise it expires within 7 days.',
      tone: 'bad',
    });
    expect(signOutNotice('none')).toEqual({ text: 'Signed out.', tone: 'info' });
  });
});

describe('Claim your @name', () => {
  it('is offered to a signed-in player without a name, never for the dev key', () => {
    expect(canClaimName({ signedIn: true, name: null, nameKnown: true, mode: 'session' })).toBe(true);
    expect(canClaimName({ signedIn: true, name: null, nameKnown: true, mode: 'wallet' })).toBe(true);
    expect(canClaimName({ signedIn: true, name: '@nym-arief123', nameKnown: true, mode: 'session' })).toBe(false);
    expect(canClaimName({ signedIn: false, name: null, nameKnown: true, mode: null })).toBe(false);
    expect(canClaimName({ signedIn: true, name: null, nameKnown: true, mode: 'direct' })).toBe(false);
    // Not before the account's name has been looked up: it may have one.
    expect(canClaimName({ signedIn: true, name: null, nameKnown: false, mode: 'session' })).toBe(false);
  });

  it('says what it costs: nothing by default, else the registry’s price in GNOT', () => {
    expect(namePriceLine(0n)).toBe('Free. One Adena approval.');
    expect(namePriceLine(null)).toBe('One Adena approval.');
    expect(namePriceLine(1_500_000n)).toBe('Costs 1.5 GNOT, paid to the registry. One Adena approval.');
    expect(NAME_LINE).toBe('Your name shows on boards, races and in the Tavern. It is nym-, then 5 to 13 lowercase letters, then 3 digits.');
    for (const s of [NAME_LINE, namePriceLine(1n)]) expect(s).not.toMatch(/\u2014/);
  });
});

describe('the fund step', () => {
  it('sends a test network to its faucet and mainnet to a plain transfer', () => {
    expect(fundLine('onyx-1', 'https://faucet.gno.land')).toBe('This account has no test GNOT on onyx-1 yet. Get some from the faucet, then check again.');
    expect(fundLine('gnoland-1', null)).toBe('This account has no GNOT on gnoland-1 yet. Send some to it, then check again.');
  });
});

describe('the claim form', () => {
  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
  });

  it('announces an error and ties it to the input', () => {
    (globalThis as { document?: unknown }).document = new FakeDoc();
    const box = nymForm({ value: 'nym-Torch12', error: 'Use lowercase letters only.', href: null, price: 0n }, false) as unknown as FakeEl;
    const input = box.find((e) => e.id === 'nym-input')!;
    const err = box.byClass('error')[0]!;
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.id).toBe('nym-error');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('nym-error');
    const fine = nymForm({ value: 'nym-torch123', error: null, href: null, price: 0n }, false) as unknown as FakeEl;
    const input2 = fine.find((e) => e.id === 'nym-input')!;
    expect(input2.getAttribute('aria-invalid')).toBeNull();
    expect(input2.getAttribute('aria-describedby')).toBeNull();
  });
});
