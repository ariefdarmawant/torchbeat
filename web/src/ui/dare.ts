// Dare links: `#/dare/<roomID>/<relic>/<log>`, the shape the hub's room page
// writes for "Race this run". Room IDs are realm paths with slashes, so the
// relic and the log are read from the end.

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

/** The dare in a location hash, or null if the hash is not a well-formed dare. */
export function parseDare(hash: string): Dare | null {
  let h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!h.startsWith(PREFIX)) return null;
  try {
    h = decodeURIComponent(h.slice(PREFIX.length));
  } catch {
    return null;
  }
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
