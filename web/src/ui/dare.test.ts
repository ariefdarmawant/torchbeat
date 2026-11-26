import { describe, expect, it } from 'vitest';
import { dareUrl, formatDare, parseDare } from './dare';

const CELLAR = 'gno.land/r/tbdev/torchbeat/rooms/cellar';

describe('dare links', () => {
  it('formats the fixed hash shape #/dare/<roomID>/<relic>/<log>', () => {
    expect(formatDare({ roomID: CELLAR, relic: 0, log: '2222' })).toBe(`#/dare/${CELLAR}/0/2222`);
  });

  it('round-trips room IDs with slashes, every relic, and logs up to 240 beats', () => {
    const ids = [CELLAR, 'gno.land/r/alice/rooms/deep/crypt_2', 'gno.land/r/bob/x'];
    for (const roomID of ids) {
      for (const relic of [0, 1, 2]) {
        for (const log of ['0', '12345678', '5'.repeat(240)]) {
          const d = { roomID, relic, log };
          expect(parseDare(formatDare(d))).toEqual(d);
        }
      }
    }
  });

  it('reads the link the hub room page writes (same shape)', () => {
    expect(parseDare(`#/dare/${CELLAR}/1/2222223344444433222222`)).toEqual({ roomID: CELLAR, relic: 1, log: '2222223344444433222222' });
  });

  it('accepts a percent-encoded hash and a missing leading #', () => {
    expect(parseDare(`#/dare/${encodeURIComponent(CELLAR)}/0/22`)).toEqual({ roomID: CELLAR, relic: 0, log: '22' });
    expect(parseDare(`/dare/${CELLAR}/0/22`)).toEqual({ roomID: CELLAR, relic: 0, log: '22' });
  });

  it('rejects anything malformed', () => {
    const bad = [
      '',
      '#',
      '#/world',
      `#/dare/${CELLAR}/0`, // no log
      `#/dare/${CELLAR}/3/22`, // relic out of range
      `#/dare/${CELLAR}/x/22`,
      `#/dare/${CELLAR}/0/29`, // 9 is not an action
      `#/dare/${CELLAR}/0/${'1'.repeat(241)}`, // over the sim's 240 beats
      '#/dare/gno.land/p/tbdev/pkg/0/22', // a package, not a realm
      '#/dare/example.com/r/x/y/0/22', // another domain
      '#/dare/gno.land/r/Bad/room/0/22', // uppercase
      '#/dare/gno.land/r/solo/0/22', // a namespace with no room path
      `#/dare/${CELLAR}/0/22/extra`,
      '#/dare/%E0%A4%A/0/22', // broken percent-encoding
    ];
    for (const h of bad) expect(parseDare(h), h).toBeNull();
  });

  it('formatDare refuses invalid input instead of writing a broken link', () => {
    expect(() => formatDare({ roomID: 'nope', relic: 0, log: '1' })).toThrow();
    expect(() => formatDare({ roomID: CELLAR, relic: 4, log: '1' })).toThrow();
    expect(() => formatDare({ roomID: CELLAR, relic: 0, log: '' })).toThrow();
  });

  it('builds a full URL from origin and path only, dropping the query and any old hash', () => {
    expect(dareUrl('https://play.example/torchbeat/?debug&room=leap#/old', { roomID: CELLAR, relic: 2, log: '11' })).toBe(
      `https://play.example/torchbeat/#/dare/${CELLAR}/2/11`,
    );
    expect(dareUrl('http://127.0.0.1:4173/', { roomID: CELLAR, relic: 0, log: '1' })).toBe(`http://127.0.0.1:4173/#/dare/${CELLAR}/0/1`);
  });
});
