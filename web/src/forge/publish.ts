// Placing and publishing a Forge room: which cells it may take on the world
// map, the hub's CheckRoom asked through vm/qeval (free) with the room's real
// data, the hub's reason codes in plain words, a watcher that polls
// vm/qpkgmeta_json until the uploaded package is live, and the Publish call.
// No DOM and no signing libraries here.

import type { HubQuery } from '../chain/hub';
import { adenaContract, type AdenaApi, type AdenaMessage } from '../chain/adena';
import { adenaFee, type FeeRpc } from '../chain/fee';
import { GAS, goQuote, isAddress } from './export';

export interface Cell {
  x: number;
  y: number;
}

/** Cells lie in [-16, 16] on both axes (publish.gno maxCoord). */
export const MAX_COORD = 16;

/** The 8 cells around the hub: reserved for the hub admin. */
export function inRing(x: number, y: number): boolean {
  return Math.abs(x) <= 1 && Math.abs(y) <= 1 && !(x === 0 && y === 0);
}

const key = (x: number, y: number) => `${x},${y}`;

export type CellProblem = '' | 'bounds' | 'hub' | 'taken' | 'ring' | 'apart';

/** Why the hub would refuse a room at (x, y) for this author, from the map as known here ('' if it would not). */
export function cellProblem(rooms: readonly Cell[], x: number, y: number, owner: boolean): CellProblem {
  if (Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) return 'bounds';
  if (x === 0 && y === 0) return 'hub';
  const taken = new Set(rooms.map((r) => key(r.x, r.y)));
  if (taken.has(key(x, y))) return 'taken';
  if (inRing(x, y) && !owner) return 'ring';
  const occupied = (a: number, b: number) => (a === 0 && b === 0) || taken.has(key(a, b));
  if (!(occupied(x + 1, y) || occupied(x - 1, y) || occupied(x, y + 1) || occupied(x, y - 1))) return 'apart';
  return '';
}

/** Every cell this author may take now, nearest the hub first. Ring cells only for the hub owner. */
export function candidateCells(rooms: readonly Cell[], owner: boolean): (Cell & { ring: boolean })[] {
  const seen = new Set<string>();
  const out: (Cell & { ring: boolean })[] = [];
  for (const r of [{ x: 0, y: 0 }, ...rooms]) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const x = r.x + dx;
      const y = r.y + dy;
      const k = key(x, y);
      if (seen.has(k)) continue;
      seen.add(k);
      if (cellProblem(rooms, x, y, owner) === '') out.push({ x, y, ring: inRing(x, y) });
    }
  }
  return out.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - (Math.abs(b.x) + Math.abs(b.y)) || a.y - b.y || a.x - b.x);
}

// ----- reason codes -----

const CHECK_TEXT: Record<string, string> = {
  namespace: 'The room path must sit in your own namespace: gno.land/r/<your address>/...',
  dup: 'A room already lives at this path. Rename the room to get a new path.',
  name: 'Name the room with 3 to 24 letters, digits, spaces or hyphens.',
  objective: 'Pick an objective: reach the exit or slay every foe.',
  ragged: 'Every row of the map must be the same width.',
  size: 'Rooms are 7 to 20 tiles wide and 7 to 14 tall.',
  glyph: 'The map has a tile the game does not know.',
  props: 'Each monster needs one facing and phase setting.',
  monsters: 'Use at most 16 monsters.',
  start: 'Keep exactly one start tile.',
  exit: 'Add at least one exit.',
  chest: 'The chest relic does not match the map: pick a relic if there is a chest, none if not.',
  gates: 'Use at most 8 gates and 4 pressure plates.',
  dull: 'Add a monster or a hazard.',
  canon: 'This exact map is already on the world. Change something to make it yours.',
  proof: 'Your proof does not clear the room on the hub. Test-play it again.',
  par: 'The proof is shorter than 12 beats. Make the route longer and test-play again.',
  unchecked: 'A cell beside the hub. The hub could not check the rest of the room just now (the cells it tried are taken). Check again.',
  caller: 'Publish must be called by you directly, with gnokey or Adena, not through another realm.',
};

const CELL_TEXT: Record<CellProblem, string> = {
  '': 'The hub says that cell is not free. The map may have changed: reload it and pick again.',
  bounds: 'Cells go out to 16 steps from the hub in each direction. Pick one nearer.',
  hub: 'That is the hub itself. Pick a cell next to a room.',
  taken: 'Someone took that cell. Pick another one.',
  ring: 'The 8 cells around the hub are kept for the hub admin. Pick a cell further out.',
  apart: 'A room has to touch the hub or another room. Pick a cell next to one.',
};

/** A CheckRoom or Publish reason code as a sentence. For "cell", say why from the map. */
export function checkText(code: string, ctx: { problem?: CellProblem } = {}): string {
  if (code === 'cell') return CELL_TEXT[ctx.problem ?? ''];
  return CHECK_TEXT[code] ?? `The hub said no (${code}).`;
}

// ----- CheckRoom -----

export interface PlaceInput {
  roomID: string;
  name: string;
  objective: string;
  grid: string;
  props: string;
  chest: number;
  proof: string;
  x: number;
  y: number;
}

export function checkRoomExpr(i: PlaceInput): string {
  const q = goQuote;
  return `CheckRoom(${q(i.roomID)}, ${q(i.name)}, ${q(i.objective)}, ${q(i.grid)}, ${q(i.props)}, ${i.x}, ${i.y}, ${i.chest}, ${q(i.proof)})`;
}

export interface Placement {
  ok: boolean;
  /** The hub's code: "" when accepted ("cell" for an owner's ring cell). */
  code: string;
  text: string;
}

/**
 * Asks the hub's CheckRoom about this room at its cell. CheckRoom cannot know
 * the caller, so a ring cell always reads "cell"; for the hub owner that is
 * expected, and the rest of the checks (map hash, chest, proof, par) are run
 * by asking again with the same room on a free cell outside the ring.
 */
export async function checkPlacement(q: HubQuery, hubPath: string, i: PlaceInput, ctx: { rooms: readonly Cell[]; owner: boolean }): Promise<Placement> {
  const code = await q.qevalString(hubPath, checkRoomExpr(i));
  if (code === '') return { ok: true, code, text: `The hub accepts this room at (${i.x}, ${i.y}).` };
  if (code !== 'cell') return { ok: false, code, text: checkText(code) };
  const problem = cellProblem(ctx.rooms, i.x, i.y, ctx.owner);
  if (!(ctx.owner && inRing(i.x, i.y) && problem === '')) return { ok: false, code, text: checkText('cell', { problem }) };
  // A probe that also answers "cell" (taken meanwhile) checked nothing past the cell:
  // try the next one, and never call the room ok unless a probe got past the cell check.
  for (const probe of candidateCells(ctx.rooms, false).slice(0, 3)) {
    const rest = await q.qevalString(hubPath, checkRoomExpr({ ...i, x: probe.x, y: probe.y }));
    if (rest === 'cell') continue;
    if (rest === '') return { ok: true, code, text: 'A cell beside the hub: only the hub admin can publish here. Everything else checks out.' };
    return { ok: false, code: rest, text: checkText(rest) };
  }
  return { ok: false, code: 'unchecked', text: checkText('unchecked') };
}

/** The hub admin's address, or null when it cannot be read. */
export async function hubOwner(q: HubQuery, hubPath: string): Promise<string | null> {
  try {
    const a = await q.qevalString(hubPath, 'owner.Owner().String()');
    return isAddress(a) ? a : null;
  } catch {
    return null;
  }
}

// ----- the package going live -----

export interface PkgMeta {
  path: string;
  status: 'live' | 'inert' | 'absent';
  reason?: string;
}

export type PkgUpdate = { status: 'live' | 'inert' | 'absent'; reason?: string } | { status: 'error'; message: string };

export function pkgStatusText(u: PkgUpdate): string {
  switch (u.status) {
    case 'absent':
      return 'Not on the chain yet. Run the addpkg command, then wait here.';
    case 'inert':
      return `Uploaded. Onyx is checking it before it goes live${u.reason ? ` (${u.reason})` : ''}.`;
    case 'live':
      return 'Live. Publish it to put it on the map.';
    case 'error':
      return `Could not ask the chain (${u.message}). Trying again.`;
  }
}

/**
 * Polls a package's status every intervalMs until it is live, one read at a
 * time (the next waits for the last answer). A failed read is reported and
 * polling goes on.
 */
export class PkgWatch {
  live = false;
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by start() and stop(): a read that answers for an older loop is dropped and schedules nothing. */
  private gen = 0;

  constructor(
    private readonly read: () => Promise<PkgMeta>,
    private readonly onUpdate: (u: PkgUpdate) => void,
    private readonly intervalMs = 5000,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.tick(++this.gen);
  }

  stop(): void {
    this.stopped = true;
    this.gen++;
    clearTimeout(this.timer);
  }

  private async tick(gen: number): Promise<void> {
    if (gen !== this.gen) return;
    try {
      const m = await this.read();
      if (gen !== this.gen) return;
      this.onUpdate(m.reason ? { status: m.status, reason: m.reason } : { status: m.status });
      if (m.status === 'live') {
        this.live = true;
        this.stopped = true;
        this.gen++;
        return;
      }
    } catch (e) {
      if (gen !== this.gen) return;
      this.onUpdate({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
    this.timer = setTimeout(() => void this.tick(gen), this.intervalMs);
  }
}

/**
 * Whether the live package at pkgPath holds this exact room.gno. Packages
 * cannot change once uploaded, so a different one means the author must pick
 * a new name (a new path) rather than publish the old version by mistake.
 */
export async function deployedSource(readFile: (path: string) => Promise<string>, pkgPath: string, roomGno: string): Promise<'same' | 'different' | 'unknown'> {
  try {
    const live = await readFile(`${pkgPath}/room.gno`);
    const norm = (s: string) => s.replace(/\r\n/g, '\n').trimEnd();
    return norm(live) === norm(roomGno) ? 'same' : 'different';
  } catch {
    return 'unknown';
  }
}

export type DeployedCheck = 'same' | 'different' | 'unknown';

/** deployedSource, with a failed read ("unknown") tried again up to `attempts` times. */
export async function confirmDeployed(
  readFile: (path: string) => Promise<string>,
  pkgPath: string,
  roomGno: string,
  opts: { attempts?: number; delayMs?: number } = {},
): Promise<DeployedCheck> {
  const attempts = opts.attempts ?? 3;
  let v: DeployedCheck = 'unknown';
  for (let i = 0; i < attempts; i++) {
    if (i > 0 && opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    v = await deployedSource(readFile, pkgPath, roomGno);
    if (v !== 'unknown') return v;
  }
  return v;
}

export interface PublishGate {
  /** The Publish buttons may be pressed. */
  publish: boolean;
  /** The gnokey Publish command may be shown. */
  command: boolean;
  /** Why not, in plain words (null when open). */
  message: string | null;
}

/**
 * Publish calls whatever code is live at the path. It opens only when the
 * package is live and its room.gno is known to be this export: never while
 * that check is pending, failed or found a different version.
 */
export function publishGate(pkg: PkgUpdate | null, deployed: DeployedCheck | null): PublishGate {
  const closed = (message: string): PublishGate => ({ publish: false, command: false, message });
  if (pkg?.status !== 'live') return closed('Publish opens here once the package is live and checked.');
  if (deployed === 'same') return { publish: true, command: true, message: null };
  if (deployed === 'different') {
    return closed('A different version of this room is live at this path, and packages cannot change. Rename the room to get a new path, then export again.');
  }
  if (deployed === 'unknown') return closed('Could not read the uploaded code to check it is this room. Check again.');
  return closed('Checking that the uploaded code is this room.');
}

/** The MsgCall that publishes the room at (x, y), for Adena's DoContract. */
export function publishMessage(caller: string, pkgPath: string, x: number, y: number): AdenaMessage {
  return { type: '/vm.m_call', value: { caller, send: '', max_deposit: '', pkg_path: pkgPath, func: 'Publish', args: [String(x), String(y)] } };
}

/**
 * Publishes the room at (x, y) through one Adena approval and returns the tx
 * hash. Its gas is simulated, or for an account's first tx the same Publish
 * budget the gnokey command carries (GAS.publish), at the chain's live price.
 */
export async function publishWithAdena(adena: AdenaApi | null, rpc: FeeRpc, caller: string, pkgPath: string, x: number, y: number): Promise<string> {
  const messages = [publishMessage(caller, pkgPath, x, y)];
  const fee = await adenaFee(rpc, messages, { budget: GAS.publish.wanted, memo: 'torchbeat forge' });
  return adenaContract(adena, messages, fee, 'torchbeat forge');
}
