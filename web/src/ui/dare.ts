// Dare links: `#/dare/<roomID>/<relic>/<log>`, the shape the hub's room page
// writes for "Race this run". Room IDs are realm paths with slashes, so the
// relic and the log are read from the end.
//
// A descent floor's dare is `#/dare/descent/<day>/<floor>/<relic>/<hp>/<log>`:
// the floor is drawn from the day, and the run is replayed from the relic and
// HP it started with. "descent" is never a realm path, so the two shapes
// cannot be confused.

import { DESCENT_FIRST_DAY, maxHp } from '../game/descent';

export interface Dare {
  roomID: string;
  relic: number;
  log: string;
}

/** A realm on the chain's domain, as the hub and the queue accept it. */
export const ROOM_ID_RE = /^gno\.land\/r\/[a-z0-9_]+(\/[a-z0-9_]+)+$/;
const RELIC_RE = /^[0-2]$/;
/** One action per beat, at most the sim's 240 beats. */
const LOG_RE = /^[0-8]{1,240}$/;

const PREFIX = '/dare/';

function valid(d: Dare): boolean {
  return ROOM_ID_RE.test(d.roomID) && RELIC_RE.test(String(d.relic)) && LOG_RE.test(d.log);
}

export function formatDare(d: Dare): string {
  if (!valid(d)) throw new Error(`not a valid dare: ${d.roomID} ${d.relic} ${d.log.slice(0, 20)}`);
  return `#${PREFIX}${d.roomID}/${d.relic}/${d.log}`;
}

/** The decoded part of a dare hash after `/dare/`, or null. */
function dareBody(hash: string): string | null {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!h.startsWith(PREFIX)) return null;
  try {
    return decodeURIComponent(h.slice(PREFIX.length));
  } catch {
    return null;
  }
}

/** The dare in a location hash, or null if the hash is not a well-formed dare. */
export function parseDare(hash: string): Dare | null {
  const h = dareBody(hash);
  if (h === null) return null;
  const parts = h.split('/');
  if (parts.length < 3) return null;
  const log = parts.pop()!;
  const relic = parts.pop()!;
  const d = { roomID: parts.join('/'), relic: Number(relic), log };
  return RELIC_RE.test(relic) && valid(d) ? d : null;
}

/** A shareable URL: the page's origin and path (no query, so no ?debug or ?room) plus the dare hash. */
export function dareUrl(pageHref: string, d: Dare): string {
  const u = new URL(pageHref);
  return u.origin + u.pathname + formatDare(d);
}

export interface DescentDare {
  day: number;
  floor: number;
  relic: number;
  /** The HP the run started from, 1 to the relic's max. */
  hp: number;
  log: string;
}

/** What a descent dare is checked against: the generator's rules and today's UTC day. */
export interface DescentDareLimits {
  floors: number;
  maxBeats: number;
  /** A dare names a day from the first descent day up to today (tomorrow allowed for clock skew). */
  today: number;
}

const DESCENT = 'descent/';
const UINT_RE = /^(0|[1-9][0-9]{0,9})$/;

function validDescent(d: DescentDare, lim: DescentDareLimits): boolean {
  const int = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  return (
    int(d.day, DESCENT_FIRST_DAY, lim.today + 1) &&
    int(d.floor, 1, lim.floors) &&
    int(d.relic, 0, 2) &&
    int(d.hp, 1, maxHp(d.relic)) &&
    d.log.length <= lim.maxBeats &&
    /^[0-8]+$/.test(d.log)
  );
}

export function formatDescentDare(d: DescentDare, lim: DescentDareLimits): string {
  if (!validDescent(d, lim)) throw new Error(`not a valid descent dare: ${d.day} ${d.floor} ${d.relic} ${d.hp} ${d.log.slice(0, 20)}`);
  return `#${PREFIX}${DESCENT}${d.day}/${d.floor}/${d.relic}/${d.hp}/${d.log}`;
}

/** The descent dare in a location hash, or null if the hash is not a well-formed one within the limits. */
export function parseDescentDare(hash: string, lim: DescentDareLimits): DescentDare | null {
  const h = dareBody(hash);
  if (h === null || !h.startsWith(DESCENT)) return null;
  const parts = h.slice(DESCENT.length).split('/');
  if (parts.length !== 5 || !parts.slice(0, 4).every((p) => UINT_RE.test(p))) return null;
  const [day, floor, relic, hp] = parts.slice(0, 4).map(Number) as [number, number, number, number];
  const d = { day, floor, relic, hp, log: parts[4]! };
  return validDescent(d, lim) ? d : null;
}

/** A shareable URL for a descent dare: origin and path plus the dare hash. */
export function descentDareUrl(pageHref: string, d: DescentDare, lim: DescentDareLimits): string {
  const u = new URL(pageHref);
  return u.origin + u.pathname + formatDescentDare(d, lim);
}
