// Turns a finished Forge room into a Gno package: room.gno from the template
// (the cellar pattern with Publish taking its cell), gnomod.toml, the realm
// path under the author's address namespace, and the gnokey commands that
// deploy and publish it. Pure: every input is checked before it reaches Go
// source, so nothing the author types can break out of a string literal.

import TEMPLATE from './room.gno.tmpl?raw';
import { SEALED_AT, sanitizeLine, sanitizeLore, validName } from './draft';
import type { Objective } from '../game/rooms';

export interface ExportInput {
  /** The author's g1 address: the realm lives in its namespace. */
  author: string;
  name: string;
  objective: Objective;
  /** Rows joined by \n. */
  grid: string;
  props: string;
  chest: number;
  proof: string;
  lore: string;
  /** Lore that opens at 10, 50 and 100 clears; empty lines are left out. */
  sealed?: readonly string[];
  /** The hub realm the room imports. */
  hubPath: string;
}

export interface ExportedRoom {
  slug: string;
  pkgPath: string;
  roomGno: string;
  gnomod: string;
}

// Go keywords, predeclared identifiers, the template's own imports and names
// gno treats specially: a package named after any of them gets "_room".
const RESERVED = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if',
  'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var',
  'any', 'append', 'bool', 'byte', 'cap', 'clear', 'close', 'comparable', 'complex', 'complex64', 'complex128', 'copy', 'delete',
  'error', 'false', 'float32', 'float64', 'imag', 'int', 'int8', 'int16', 'int32', 'int64', 'iota', 'len', 'make', 'max', 'min',
  'new', 'nil', 'panic', 'print', 'println', 'real', 'recover', 'rune', 'string', 'true', 'uint', 'uint8', 'uint16', 'uint32',
  'uint64', 'uintptr', 'address', 'realm', 'cross', 'crossing', 'gnocoin', 'gnocoins',
  'strings', 'strconv', 'avl', 'torchbeat', 'main', 'testing', 'std', 'chain', 'runtime', 'banker',
]);

/**
 * The package name and path segment for a room name: lowercase, words joined
 * by "_", never starting with a digit ("room_" prefix) and never a Go keyword
 * or a name the template uses ("_room" suffix). Always [a-z][a-z0-9_]+.
 */
export function slugFor(name: string): string {
  let s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!s) s = 'room';
  if (/^[0-9]/.test(s)) s = `room_${s}`;
  if (RESERVED.has(s)) s = `${s}_room`;
  if (s.length < 2) s = `${s}_room`;
  return s;
}

// ----- bech32 addresses -----

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function polymod(values: number[]): number {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]!;
  }
  return chk >>> 0;
}

/** A gno.land user address: lowercase bech32 with prefix "g", 20 bytes, valid checksum. */
export function isAddress(s: string): boolean {
  if (!/^g1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{38}$/.test(s)) return false;
  const data = [...s.slice(2)].map((c) => CHARSET.indexOf(c));
  const hrp = 'g';
  const expand = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  return polymod([...expand, ...data]) === 1;
}

// ----- Go source -----

/** A Go interpreted string literal for s. */
export function goQuote(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\r') out += '\\r';
    else if (c < 0x20 || c === 0x7f) out += `\\x${c.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

function loreLiteral(lore: string): string {
  const lines = sanitizeLore(lore)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '[]string{}';
  return `[]string{\n${lines.map((l) => `\t${goQuote(l)},\n`).join('')}}`;
}

/** The sealed lore entries after `}` of the struct type: `{}` or one `{at, "line"},` per non-empty line. */
function sealedLiteral(sealed: readonly string[] = []): string {
  const rows = SEALED_AT.map((at, i) => [at, sanitizeLine(sealed[i] ?? '').trim()] as const).filter(([, l]) => l);
  if (rows.length === 0) return '{}';
  return `{\n${rows.map(([at, l]) => `\t{${at}, ${goQuote(l)}},\n`).join('')}}`;
}

function fill(template: string, values: Record<string, string>): string {
  const out = template.replace(/\{\{([A-Z_]+)\}\}/g, (_, k: string) => {
    const v = values[k];
    if (v === undefined) throw new Error(`template: no value for ${k}`);
    return v;
  });
  return out;
}

export function gnomodToml(pkgPath: string): string {
  return `module = ${goQuote(pkgPath)}\ngno = "0.9"\n`;
}

/**
 * The room package. `namespace` replaces the author's address in the path
 * (the gno test harness writes rooms under a test namespace).
 */
export function exportRoom(input: ExportInput, opts: { namespace?: string } = {}): ExportedRoom {
  const { author, name, objective, grid, props, chest, proof, hubPath } = input;
  if (!isAddress(author)) throw new Error('author: not a g1 address');
  if (!validName(name)) throw new Error('name: 3 to 24 letters, digits, spaces or hyphens');
  if (objective !== 'EXIT' && objective !== 'SLAY') throw new Error('objective: EXIT or SLAY');
  if (!/^[#.~^%_|C@Esabg]+(\n[#.~^%_|C@Esabg]+)*$/.test(grid)) throw new Error('grid: map glyphs only');
  if (!/^[0-9a-f]{0,16}$/.test(props)) throw new Error('props: one hex char per monster');
  if (!/^[0-8]{0,240}$/.test(proof)) throw new Error('proof: actions 0-8, at most 240');
  if (!Number.isInteger(chest) || chest < 0 || chest > 2) throw new Error('chest: 0, 1 or 2');
  if (!/^gno\.land\/r\/[a-z0-9_]+(\/[a-z0-9_]+)+$/.test(hubPath)) throw new Error('hub: not a realm path');
  const ns = opts.namespace ?? author;
  if (!/^[a-z0-9_]+$/.test(ns)) throw new Error('namespace: [a-z0-9_]');
  const slug = slugFor(name);
  const pkgPath = `gno.land/r/${ns}/${slug}`;
  const roomGno = fill(TEMPLATE, {
    PKG: slug,
    NAME: name,
    HUB_PATH: hubPath,
    ROOM_ID: pkgPath,
    HUB_PAGE: hubPath.replace(/^gno\.land/, ''),
    OBJECTIVE: objective,
    PROPS: props,
    CHEST: String(chest),
    PROOF: proof,
    GRID: grid,
    LORE: loreLiteral(input.lore),
    SEALED: sealedLiteral(input.sealed),
  });
  return { slug, pkgPath, roomGno, gnomod: gnomodToml(pkgPath) };
}

// ----- deploying -----

/**
 * Gas for the two transactions. Gno charges the whole -gas-fee and paying more
 * buys no priority, so each fee is the minimum price (1 ugnot per 1000 gas,
 * Onyx's auth/gasprice) and the headroom sits in gas_wanted. Measured on
 * gnodev with the largest room (20x14, 16 monsters, a 240-beat proof, 280
 * chars of lore and three 140-char unlockable lines): addpkg 26.9M gas,
 * Publish 75.7M. Publish allows for the design's worst replay (100M) plus the
 * rest of Publish, about 2x over.
 */
export const GAS = {
  addpkg: { wanted: 60_000_000, fee: '60000ugnot' },
  publish: { wanted: 250_000_000, fee: '250000ugnot' },
} as const;

/** A shell word: as is when plain, else single-quoted. */
function shellWord(s: string): string {
  return /^[A-Za-z0-9_.@:/=+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface CommandInput {
  pkgPath: string;
  chainId: string;
  remote: string;
  /** The gnokey key name (default mykey). */
  key: string;
  x: number;
  y: number;
}

export interface Commands {
  addpkg: string;
  publish: string;
  /** The same commands, one flag per line with backslash continuations, for reading and copying. */
  lines: { addpkg: string; publish: string };
}

/** The two gnokey commands, run from the folder holding room.gno and gnomod.toml. */
export function gnokeyCommands(o: CommandInput): Commands {
  const key = shellWord(o.key.trim() || 'mykey');
  const net = [`-chainid ${shellWord(o.chainId)}`, `-remote ${shellWord(o.remote)}`, key];
  const addpkg = ['gnokey maketx addpkg', `-pkgpath ${o.pkgPath}`, '-pkgdir .', `-gas-fee ${GAS.addpkg.fee}`, `-gas-wanted ${GAS.addpkg.wanted}`, ...net];
  const publish = [
    'gnokey maketx call',
    `-pkgpath ${o.pkgPath}`,
    '-func Publish',
    `-args ${o.x}`,
    `-args ${o.y}`,
    `-gas-fee ${GAS.publish.fee}`,
    `-gas-wanted ${GAS.publish.wanted}`,
    ...net,
  ];
  const nl = ' \\\n  ';
  return { addpkg: addpkg.join(' '), publish: publish.join(' '), lines: { addpkg: addpkg.join(nl), publish: publish.join(nl) } };
}

/** The room realm's own page on gnoweb. */
export function roomRealmUrl(gnowebUrl: string, pkgPath: string): string {
  return `${gnowebUrl}${pkgPath.replace(/^gno\.land/, '')}`;
}
