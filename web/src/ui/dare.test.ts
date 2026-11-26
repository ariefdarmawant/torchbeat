import { describe, expect, it } from 'vitest';
import { dareUrl, descentDareUrl, formatDare, formatDescentDare, parseDare, parseDescentDare, type DescentDareLimits } from './dare';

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

describe('descent dare links', () => {
  const day = 20783;
  const lim: DescentDareLimits = { floors: 10, maxBeats: 160, today: day + 1 };
  const d = { day, floor: 6, relic: 2, hp: 4, log: '2211' };

  it('formats #/dare/descent/<day>/<floor>/<relic>/<hp>/<log> and round-trips', () => {
    expect(formatDescentDare(d, lim)).toBe(`#/dare/descent/${day}/6/2/4/2211`);
    for (const relic of [0, 1, 2]) {
      const max = relic === 1 ? 2 : relic === 2 ? 4 : 3;
      for (const hp of [1, max]) {
        for (const floor of [1, 10]) {
          for (const log of ['0', '5'.repeat(160)]) {
            const x = { day, floor, relic, hp, log };
            expect(parseDescentDare(formatDescentDare(x, lim), lim)).toEqual(x);
          }
        }
      }
    }
    expect(parseDescentDare(`/dare/descent/${day + 1}/1/0/3/22`, lim)).toEqual({ day: day + 1, floor: 1, relic: 0, hp: 3, log: '22' });
    expect(parseDescentDare(`#/dare/descent%2F${day}%2F1/0/3/22`, lim)).toEqual({ day, floor: 1, relic: 0, hp: 3, log: '22' });
  });

  it('rejects anything malformed or out of range', () => {
    const bad = [
      '#/dare/descent',
      `#/dare/descent/${day}/1/0/3`, // no log
      `#/dare/descent/${day}/1/0/3/22/x`,
      `#/dare/descent/${day}/0/0/3/22`, // floor 1-10
      `#/dare/descent/${day}/11/0/3/22`,
      `#/dare/descent/${day}/01/0/3/22`,
      `#/dare/descent/${day}/1/3/3/22`, // relic 0-2
      `#/dare/descent/${day}/1/0/0/22`, // hp from 1
      `#/dare/descent/${day}/1/0/4/22`, // over the max with no relic
      `#/dare/descent/${day}/1/1/3/22`, // over Featherboots' 2
      `#/dare/descent/${day}/1/2/5/22`, // over Ironheart's 4
      `#/dare/descent/${day}/1/0/3/29`, // 9 is not an action
      `#/dare/descent/${day}/1/0/3/${'1'.repeat(161)}`, // over the descent cap
      `#/dare/descent/${day}/1/0/3/`,
      `#/dare/descent/${day + 3}/1/0/3/22`, // a day that has not started (today is day + 1, one day of clock skew allowed)
      '#/dare/descent/20782/1/0/3/22', // before the first descent day
      '#/dare/descent/2e4/1/0/3/22',
      '#/dare/descent/-1/1/0/3/22',
      '#/dare/descent/20783.5/1/0/3/22',
      '#/dare/descent/%E0%A4%A/1/0/3/22',
      `#/dare/gno.land/r/tbdev/torchbeat/rooms/cellar/0/22`, // a room dare is not a descent dare
    ];
    for (const h of bad) expect(parseDescentDare(h, lim), h).toBeNull();
  });

  it('is never read as a room dare', () => {
    expect(parseDare(`#/dare/descent/${day}/1/0/3/22`)).toBeNull();
  });

  it('formatDescentDare refuses invalid input', () => {
    expect(() => formatDescentDare({ ...d, hp: 5 }, lim)).toThrow();
    expect(() => formatDescentDare({ ...d, log: '' }, lim)).toThrow();
    expect(() => formatDescentDare({ ...d, floor: 11 }, lim)).toThrow();
  });

  it('builds a full URL from origin and path only', () => {
    expect(descentDareUrl('https://play.example/tb/?debug#/old', d, lim)).toBe(`https://play.example/tb/#/dare/descent/${day}/6/2/4/2211`);
  });
});
