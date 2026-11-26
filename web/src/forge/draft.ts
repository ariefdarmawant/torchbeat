// The Forge's room model, pure (no DOM): the map being painted, its monsters'
// facing and phase, the room's name, objective, chest relic and lore, and the
// proof the author played. Validation goes through the real sim (tbNew), so
// the editor never re-implements a map rule; the codes become plain sentences.

import type { Objective } from '../game/rooms';
import type { SimApi } from '../game/simbridge';

export const TILES = ['#', '.', '~', '^', '%', '_', '|', 'C', '@', 'E'] as const;
export const MONSTERS = ['s', 'a', 'b', 'g'] as const;
export type TileGlyph = (typeof TILES)[number];
export type MonsterGlyph = (typeof MONSTERS)[number];
export type Glyph = TileGlyph | MonsterGlyph;

/** The sim's caps (sim/map.gno) and the hub's (publish.gno). */
export const LIMITS = {
  minW: 7,
  maxW: 20,
  minH: 7,
  maxH: 14,
  monsters: 16,
  gates: 8,
  plates: 4,
  minPar: 12,
  maxBeats: 240,
  lore: 280,
  /** Each line of lore that unlocks at 10, 50 and 100 clears. */
  sealed: 140,
  nameMin: 3,
  nameMax: 24,
} as const;

const GLYPHS = new Set<string>([...TILES, ...MONSTERS]);
const MONSTER_SET = new Set<string>(MONSTERS);
const HAZARDS = new Set<string>(['~', '^', '%', '_', '|']);

export const isMonster = (g: string): g is MonsterGlyph => MONSTER_SET.has(g);

/**
 * The map: `cells` holds w*h glyphs row-major, `meta` one hex char per cell
 * (a monster's facing in bits 3-2 and phase in bits 1-0, '0' elsewhere).
 * Values are never mutated: every edit returns a new MapState.
 */
export interface MapState {
  readonly w: number;
  readonly h: number;
  readonly cells: string;
  readonly meta: string;
}

/** The author's clearing log, tied to the exact map it cleared (mapKey). Par is its length. */
export interface Proof {
  log: string;
  key: string;
}

export interface Draft {
  map: MapState;
  objective: Objective;
  name: string;
  /** Relic in the chest: 0 none, 1 Featherboots, 2 Ironheart. Ignored when the map has no chest. */
  chest: number;
  lore: string;
  /** Lore that opens at 10, 50 and 100 clears (design section 8); empty lines are left out. */
  sealed: [string, string, string];
  proof: Proof | null;
}

/** The clear counts at which each sealed lore line opens. */
export const SEALED_AT = [10, 50, 100] as const;

export interface Counts {
  starts: number;
  exits: number;
  chests: number;
  gates: number;
  plates: number;
  monsters: number;
  hazards: number;
}

// ----- building and reading maps -----

/** A map from rows of glyphs; props give the monsters' facing and phase in row-major order (missing ones are 0). */
export function fromRows(rows: readonly string[], props: string): MapState {
  const h = rows.length;
  const w = rows[0]?.length ?? 0;
  if (rows.some((r) => r.length !== w)) throw new Error('rows differ in width');
  const cells = rows.join('');
  let k = 0;
  const meta = [...cells].map((c) => (isMonster(c) ? (props[k++] ?? '0').toLowerCase() : '0')).join('');
  return { w, h, cells, meta };
}

export function gridOf(m: MapState): string {
  const rows: string[] = [];
  for (let y = 0; y < m.h; y++) rows.push(m.cells.slice(y * m.w, (y + 1) * m.w));
  return rows.join('\n');
}

/** One hex char per monster, row-major: what sim.Parse reads. */
export function propsOf(m: MapState): string {
  let s = '';
  for (let i = 0; i < m.cells.length; i++) if (isMonster(m.cells[i]!)) s += m.meta[i];
  return s;
}

export function counts(m: MapState): Counts {
  const n: Counts = { starts: 0, exits: 0, chests: 0, gates: 0, plates: 0, monsters: 0, hazards: 0 };
  for (const c of m.cells) {
    if (c === '@') n.starts++;
    else if (c === 'E') n.exits++;
    else if (c === 'C') n.chests++;
    else if (c === '|') n.gates++;
    else if (c === '_') n.plates++;
    else if (isMonster(c)) n.monsters++;
    if (HAZARDS.has(c)) n.hazards++;
  }
  return n;
}

export function glyphAt(m: MapState, x: number, y: number): string {
  return x >= 0 && y >= 0 && x < m.w && y < m.h ? m.cells[y * m.w + x]! : '#';
}

export function metaAt(m: MapState, x: number, y: number): number {
  return parseInt(m.meta[y * m.w + x] ?? '0', 16);
}

function replaceAt(s: string, i: number, c: string): string {
  return s.slice(0, i) + c + s.slice(i + 1);
}

// ----- editing -----

export interface PaintResult {
  map: MapState;
  /** Why nothing changed, when a cap stopped the paint. */
  refused?: string;
}

/**
 * Paints one cell. There is one start and at most one chest, so painting
 * another moves it. The monster, gate and plate caps refuse with a reason.
 * Painting a monster over the same kind keeps its facing and phase.
 */
export function paint(m: MapState, x: number, y: number, glyph: string, meta = 0): PaintResult {
  if (!GLYPHS.has(glyph) || x < 0 || y < 0 || x >= m.w || y >= m.h) return { map: m };
  const i = y * m.w + x;
  const cur = m.cells[i]!;
  if (cur === glyph) return { map: m };
  const n = counts(m);
  if (isMonster(glyph) && !isMonster(cur) && n.monsters >= LIMITS.monsters) return { map: m, refused: `At most ${LIMITS.monsters} monsters fit in a room.` };
  if (glyph === '|' && n.gates >= LIMITS.gates) return { map: m, refused: `At most ${LIMITS.gates} gates fit in a room.` };
  if (glyph === '_' && n.plates >= LIMITS.plates) return { map: m, refused: `At most ${LIMITS.plates} pressure plates fit in a room.` };
  let cells = m.cells;
  let metas = m.meta;
  if (glyph === '@' || glyph === 'C') {
    // Unique tiles move: the old one becomes floor.
    for (let j = cells.indexOf(glyph); j >= 0; j = cells.indexOf(glyph, j + 1)) cells = replaceAt(cells, j, '.');
  }
  cells = replaceAt(cells, i, glyph);
  metas = replaceAt(metas, i, isMonster(glyph) ? (meta & 15).toString(16) : '0');
  return { map: { ...m, cells, meta: metas } };
}

/** Sets a monster's facing (bits 3-2) and phase (bits 1-0). Other cells are left alone. */
export function setMeta(m: MapState, x: number, y: number, meta: number): MapState {
  if (x < 0 || y < 0 || x >= m.w || y >= m.h) return m;
  const i = y * m.w + x;
  if (!isMonster(m.cells[i]!)) return m;
  const v = (meta & 15).toString(16);
  if (m.meta[i] === v) return m;
  return { ...m, meta: replaceAt(m.meta, i, v) };
}

/**
 * Resizes within the caps, keeping the far border: columns and rows are added
 * or removed just inside the right and bottom edges. Added columns are floor
 * with wall at the top and bottom rows; added rows are floor with wall at both
 * ends. What stood in a removed column or row is dropped.
 */
export function resize(m: MapState, w: number, h: number): MapState {
  const tw = Math.min(LIMITS.maxW, Math.max(LIMITS.minW, Math.round(w)));
  const th = Math.min(LIMITS.maxH, Math.max(LIMITS.minH, Math.round(h)));
  let rows: string[][] = [];
  let metas: string[][] = [];
  for (let y = 0; y < m.h; y++) {
    rows.push([...m.cells.slice(y * m.w, (y + 1) * m.w)]);
    metas.push([...m.meta.slice(y * m.w, (y + 1) * m.w)]);
  }
  let cw = m.w;
  while (cw < tw) {
    rows.forEach((r, y) => r.splice(cw - 1, 0, y === 0 || y === m.h - 1 ? '#' : '.'));
    metas.forEach((r) => r.splice(cw - 1, 0, '0'));
    cw++;
  }
  while (cw > tw) {
    rows.forEach((r) => r.splice(cw - 2, 1));
    metas.forEach((r) => r.splice(cw - 2, 1));
    cw--;
  }
  let ch = m.h;
  while (ch < th) {
    rows.splice(ch - 1, 0, Array.from({ length: cw }, (_, x) => (x === 0 || x === cw - 1 ? '#' : '.')));
    metas.splice(ch - 1, 0, Array.from({ length: cw }, () => '0'));
    ch++;
  }
  while (ch > th) {
    rows.splice(ch - 2, 1);
    metas.splice(ch - 2, 1);
    ch--;
  }
  rows = rows.map((r) => r.slice());
  metas = metas.map((r) => r.slice());
  return { w: cw, h: ch, cells: rows.map((r) => r.join('')).join(''), meta: metas.map((r) => r.join('')).join('') };
}

function sameMap(a: MapState, b: MapState): boolean {
  return a === b || (a.w === b.w && a.h === b.h && a.cells === b.cells && a.meta === b.meta);
}

/** Undo and redo over map states (one entry per stroke or command). */
export class History {
  private past: MapState[] = [];
  private future: MapState[] = [];

  constructor(
    private cur: MapState,
    private readonly cap = 200,
  ) {}

  get current(): MapState {
    return this.cur;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Records a new state; a state equal to the current one is not an edit. */
  push(m: MapState): void {
    if (sameMap(m, this.cur)) return;
    this.past.push(this.cur);
    if (this.past.length > this.cap) this.past.shift();
    this.cur = m;
    this.future = [];
  }

  undo(): MapState | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(this.cur);
    this.cur = prev;
    return prev;
  }

  redo(): MapState | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(this.cur);
    this.cur = next;
    return next;
  }

  /** Starts over from m (a new room), forgetting both stacks. */
  reset(m: MapState): void {
    this.cur = m;
    this.past = [];
    this.future = [];
  }
}

// ----- the starting room -----

/** A 12x8 bordered room with a start, an exit and one slime: valid at once, but under the 12-beat par floor until the author grows it. */
export function newDraft(): Draft {
  const map = fromRows(
    ['############', '#..........#', '#..........#', '#@.....s..E#', '#..........#', '#..........#', '#..........#', '############'],
    'c', // the slime faces west, toward the start
  );
  return { map, objective: 'EXIT', name: '', chest: 0, lore: '', sealed: ['', '', ''], proof: null };
}

// ----- validation -----

export interface Issue {
  code: string;
  /** 'map' blocks test-play; 'export' only blocks exporting. */
  scope: 'map' | 'export';
  text: string;
}

const NAME_RE = /^[A-Za-z0-9 -]{3,24}$/;

/** The hub's name rule: 3 to 24 of [A-Za-z0-9 -], no space at either end. */
export function validName(s: string): boolean {
  return NAME_RE.test(s) && s[0] !== ' ' && s[s.length - 1] !== ' ';
}

/** A sim or hub reason code as an instruction to the author. */
export function issueText(code: string, n: Counts): string {
  switch (code) {
    case 'start':
      return n.starts === 0 ? 'Add a start tile for the hero.' : `Keep exactly one start tile. This room has ${n.starts}.`;
    case 'exit':
      return 'Add at least one exit.';
    case 'chest':
      return 'Keep at most one chest.';
    case 'gates':
      return `Use at most ${LIMITS.gates} gates and ${LIMITS.plates} pressure plates.`;
    case 'dull':
      return 'Add a monster or a hazard (pit, spikes, crumbling floor, plate or gate).';
    case 'monsters':
      return `Use at most ${LIMITS.monsters} monsters.`;
    case 'size':
      return `Rooms are ${LIMITS.minW} to ${LIMITS.maxW} tiles wide and ${LIMITS.minH} to ${LIMITS.maxH} tall.`;
    case 'ragged':
      return 'Every row must be the same width.';
    case 'glyph':
      return 'The map has a tile the game does not know.';
    case 'props':
      return 'Each monster needs one facing and phase setting.';
    case 'objective':
      return 'Pick an objective: reach the exit or slay every foe.';
    case 'name':
      return `Name the room: ${LIMITS.nameMin} to ${LIMITS.nameMax} letters, digits, spaces or hyphens.`;
    case 'relic':
      return 'Pick the relic the chest holds.';
    default:
      return `The game refused this map (${code}).`;
  }
}

/** Every problem with the draft: the sim's verdict on the map, then the hub's name and chest-relic rules. */
export function validate(sim: SimApi, d: Draft): Issue[] {
  const out: Issue[] = [];
  const n = counts(d.map);
  const id = sim.tbNew(gridOf(d.map), propsOf(d.map), d.objective, 0);
  if (typeof id === 'number') sim.tbFree(id);
  else {
    const code = id.replace(/^error:(map:)?/, '');
    out.push({ code, scope: 'map', text: issueText(code, n) });
  }
  if (!validName(d.name)) out.push({ code: 'name', scope: 'export', text: issueText('name', n) });
  if (n.chests === 1 && d.chest !== 1 && d.chest !== 2) out.push({ code: 'relic', scope: 'export', text: issueText('relic', n) });
  return out;
}

// ----- the proof -----

/** What a proof is tied to: the map, its monsters and the objective (not the name, lore or chest relic). */
export function mapKey(d: Pick<Draft, 'map' | 'objective'>): string {
  return `${d.objective}|${gridOf(d.map)}|${propsOf(d.map)}`;
}

export type ProofState = { state: 'none' } | { state: 'stale' } | { state: 'valid'; par: number };

export function proofState(d: Draft): ProofState {
  if (!d.proof) return { state: 'none' };
  return d.proof.key === mapKey(d) ? { state: 'valid', par: d.proof.log.length } : { state: 'stale' };
}

export type ProofResult = { ok: true; draft: Draft } | { ok: false; message: string };

/**
 * Makes a test-play clear the room's proof. The log is replayed with no relic
 * (as the hub does) and must clear in at least 12 beats.
 */
export function recordProof(sim: SimApi, d: Draft, log: string): ProofResult {
  const r = JSON.parse(sim.tbRun(gridOf(d.map), propsOf(d.map), d.objective, 0, log)) as { cleared: boolean; beats: number };
  if (!r.cleared || r.beats !== log.length) return { ok: false, message: 'That run does not clear the room on replay, so it cannot be the proof. Play it again.' };
  if (log.length < LIMITS.minPar) {
    return { ok: false, message: `That clear took ${log.length} beats. A proof needs at least ${LIMITS.minPar}, so make the route longer and play it again.` };
  }
  return { ok: true, draft: { ...d, proof: { log, key: mapKey(d) } } };
}

/**
 * A proof read back from storage is not trusted: it is kept only if its key
 * is this map's and its log still clears it in 12+ beats on replay. Anything
 * else is dropped (a proof for another map cannot be checked after a reload).
 */
export function restoreProof(sim: SimApi, d: Draft): Draft {
  if (!d.proof) return d;
  if (d.proof.key !== mapKey(d)) return { ...d, proof: null };
  return recordProof(sim, { ...d, proof: null }, d.proof.log).ok ? d : { ...d, proof: null };
}

// ----- text fields -----

/** Keeps a name to the hub charset and length. Spaces at the ends are left for validation to flag (the author may be typing). */
export function sanitizeName(s: string): string {
  return s.replace(/[^A-Za-z0-9 -]/g, '').slice(0, LIMITS.nameMax);
}

/**
 * Keeps lore to plain prose for the room's Markdown page: ASCII letters,
 * digits, spaces, line breaks and . , ! ? ' : ; - ( ) /. No markup survives
 * (no * _ [ ] < > ` " \ # |). At most one blank line in a row, 280 chars.
 */
export function sanitizeLore(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[^A-Za-z0-9 \n.,!?':;()/-]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .slice(0, LIMITS.lore);
}

/** One line of unlockable lore: the lore charset without line breaks (they become spaces), 140 chars. */
export function sanitizeLine(s: string): string {
  return s
    .replace(/\r?\n|\r/g, ' ')
    .replace(/[^A-Za-z0-9 .,!?':;()/-]/g, '')
    .slice(0, LIMITS.sealed);
}

// ----- storage -----

const VERSION = 1;

export function serialize(d: Draft): string {
  return JSON.stringify({ v: VERSION, ...d });
}

/** Loads a stored draft, or null if it is missing, corrupt or out of bounds. Text fields are re-cleaned. */
export function deserialize(raw: string | null): Draft | null {
  if (!raw) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || j.v !== VERSION) return null;
  const m = j.map as Partial<MapState> | undefined;
  if (!m || !Number.isInteger(m.w) || !Number.isInteger(m.h)) return null;
  const w = m.w!;
  const h = m.h!;
  if (w < LIMITS.minW || w > LIMITS.maxW || h < LIMITS.minH || h > LIMITS.maxH) return null;
  if (typeof m.cells !== 'string' || m.cells.length !== w * h || [...m.cells].some((c) => !GLYPHS.has(c))) return null;
  if (typeof m.meta !== 'string' || m.meta.length !== w * h || !/^[0-9a-f]*$/.test(m.meta)) return null;
  if (j.objective !== 'EXIT' && j.objective !== 'SLAY') return null;
  const chest = Number(j.chest);
  if (!Number.isInteger(chest) || chest < 0 || chest > 2) return null;
  let proof: Proof | null = null;
  const p = j.proof as Partial<Proof> | null | undefined;
  if (p) {
    if (typeof p.log !== 'string' || !/^[0-8]{1,240}$/.test(p.log) || typeof p.key !== 'string') return null;
    proof = { log: p.log, key: p.key };
  }
  return {
    map: { w, h, cells: m.cells, meta: m.meta },
    objective: j.objective,
    name: sanitizeName(String(j.name ?? '')),
    chest,
    lore: sanitizeLore(String(j.lore ?? '')),
    sealed: sealedOf(j.sealed),
    proof,
  };
}

/** Stored unlockable lore, cleaned; anything but a list of strings reads as none (drafts saved before it existed). */
function sealedOf(v: unknown): [string, string, string] {
  const a = Array.isArray(v) ? v : [];
  const line = (i: number) => (typeof a[i] === 'string' ? sanitizeLine(a[i] as string) : '');
  return [line(0), line(1), line(2)];
}
