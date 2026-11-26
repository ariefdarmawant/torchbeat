import { describe, expect, it } from 'vitest';
import { GAS, exportRoom, gnokeyCommands, gnomodToml, goQuote, isAddress, roomRealmUrl, slugFor } from './export';

import { AUTHOR, HUB, KNOWN } from '../test/forge-room';

describe('slugFor', () => {
  it('lowercases and joins words with underscores', () => {
    expect(slugFor('Slime Cellar')).toBe('slime_cellar');
    expect(slugFor('The  Long--Walk ')).toBe('the_long_walk');
    expect(slugFor('ALLCAPS')).toBe('allcaps');
  });

  it('never starts with a digit or an underscore', () => {
    expect(slugFor('99 Problems')).toBe('room_99_problems');
    expect(slugFor('-edge-')).toBe('edge');
    expect(slugFor('7 7')).toBe('room_7_7');
  });

  it('steers clear of Go keywords, predeclared names and the template imports', () => {
    for (const kw of ['func', 'go', 'map', 'type', 'select', 'range', 'import', 'package', 'chan', 'defer', 'goto', 'var', 'const', 'struct', 'switch', 'case', 'default', 'else', 'for', 'if', 'interface', 'return', 'break', 'continue', 'fallthrough']) {
      expect(slugFor(kw), kw).toBe(`${kw}_room`);
      expect(slugFor(kw.toUpperCase()), kw).toBe(`${kw}_room`);
    }
    for (const name of ['strings', 'strconv', 'avl', 'torchbeat', 'main', 'len', 'nil', 'true', 'string', 'realm', 'cross', 'testing']) {
      expect(slugFor(name), name).toBe(`${name}_room`);
    }
    expect(slugFor('Go Go')).toBe('go_go');
  });

  it('always matches the realm path rules', () => {
    for (const n of ['abc', 'a b', 'A-1', '123', 'x--y', 'Long Name With Many Words', 'z9']) {
      expect(slugFor(n), n).toMatch(/^[a-z][a-z0-9_]{1,}$/);
      expect(slugFor(n)).not.toMatch(/__|_$/);
    }
  });
});

describe('isAddress', () => {
  it('accepts a bech32 g1 address only', () => {
    expect(isAddress(AUTHOR)).toBe(true);
    expect(isAddress(AUTHOR.toUpperCase())).toBe(false);
    expect(isAddress('g1short')).toBe(false);
    expect(isAddress(`${AUTHOR}x`)).toBe(false);
    expect(isAddress('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqfb')).toBe(false); // b is not in the bech32 alphabet
    expect(isAddress('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf4')).toBe(false); // checksum
    expect(isAddress('cosmos1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsq')).toBe(false);
  });
});

describe('exportRoom', () => {
  it('derives the package path from the author address and the name', () => {
    const r = exportRoom(KNOWN);
    expect(r.slug).toBe('slime_cellar');
    expect(r.pkgPath).toBe(`gno.land/r/${AUTHOR}/slime_cellar`);
  });

  it('renders room.gno for a known room', () => {
    expect(exportRoom(KNOWN).roomGno).toMatchSnapshot();
  });

  it('puts the room data in the constants the hub reads', () => {
    const src = exportRoom(KNOWN).roomGno;
    expect(src).toContain('package slime_cellar\n');
    expect(src).toContain(`roomID    = "gno.land/r/${AUTHOR}/slime_cellar"`);
    expect(src).toContain(`torchbeat "${HUB}"`);
    expect(src).toContain('hubPage   = "/r/tbdev/torchbeat/v1"');
    expect(src).toContain(`grid      = \`\n${KNOWN.grid}\``);
    expect(src).toContain('props     = "4"');
    expect(src).toContain('chest     = 1');
    expect(src).toContain(`proof     = "${KNOWN.proof}"`);
    expect(src).toContain('func Publish(cur realm, cellX, cellY int) {');
    expect(src).toContain('torchbeat.Publish(cross(cur), name, objective, grid, props, cellX, cellY, chest, proof)');
    expect(src).toContain('torchbeat.RoomCounts(roomID)');
    expect(src).not.toMatch(/\{\{|\}\}/);
    expect(src).not.toContain('—');
  });

  it('writes each lore paragraph as its own quoted line, and an empty list for none', () => {
    const src = exportRoom(KNOWN).roomGno;
    expect(src).toContain('\t"The slime was here first.",\n\t"It has opinions about doors. Don\'t argue.",\n');
    expect(exportRoom({ ...KNOWN, lore: '' }).roomGno).toContain('var lore = []string{}\n');
    expect(exportRoom({ ...KNOWN, lore: '\n\nOne.\n\n' }).roomGno).toContain('var lore = []string{\n\t"One.",\n}\n');
  });

  it('writes the lore that unlocks at 10, 50 and 100 clears, skipping empty lines', () => {
    const head = 'var sealed = []struct {\n\tat   int\n\tline string\n}{';
    expect(exportRoom(KNOWN).roomGno).toContain(
      `${head}\n\t{10, "Ten pairs of boots have crossed this floor."},\n\t{50, "The chest refills itself. Nobody asks how."},\n\t{100, "A hundred clears, and the slime finally moves out."},\n}\n`,
    );
    expect(exportRoom({ ...KNOWN, sealed: ['', ' Halfway. ', ''] }).roomGno).toContain(`${head}\n\t{50, "Halfway."},\n}\n`);
    expect(exportRoom({ ...KNOWN, sealed: ['', '', ''] }).roomGno).toContain(`${head}}\n`);
    expect(exportRoom({ ...KNOWN, sealed: undefined }).roomGno).toContain(`${head}}\n`);
    expect(exportRoom({ ...KNOWN, sealed: ['"`*x*`"\nnext', '', ''] }).roomGno).toContain('\t{10, "x next"},\n');
  });

  it('cleans what it is given rather than trusting it', () => {
    const src = exportRoom({ ...KNOWN, lore: 'Break `out` "here" \\ now *x* [y](z)' }).roomGno;
    expect(src).toContain('\t"Break out here  now x y(z)",\n');
  });

  it('refuses input that would not make a valid room package', () => {
    expect(() => exportRoom({ ...KNOWN, author: 'nope' })).toThrow(/address/);
    expect(() => exportRoom({ ...KNOWN, name: 'x' })).toThrow(/name/);
    expect(() => exportRoom({ ...KNOWN, objective: 'WIN' as 'EXIT' })).toThrow(/objective/);
    expect(() => exportRoom({ ...KNOWN, grid: '##`##' })).toThrow(/grid/);
    expect(() => exportRoom({ ...KNOWN, props: '4"' })).toThrow(/props/);
    expect(() => exportRoom({ ...KNOWN, proof: '12a' })).toThrow(/proof/);
    expect(() => exportRoom({ ...KNOWN, chest: 3 })).toThrow(/chest/);
    expect(() => exportRoom({ ...KNOWN, hubPath: 'gno.land/r/x"' })).toThrow(/hub/);
  });

  it('writes a gnomod.toml for the package path', () => {
    expect(gnomodToml(`gno.land/r/${AUTHOR}/slime_cellar`)).toBe(`module = "gno.land/r/${AUTHOR}/slime_cellar"\ngno = "0.9"\n`);
    expect(exportRoom(KNOWN).gnomod).toBe(gnomodToml(exportRoom(KNOWN).pkgPath));
  });

  it('can target another namespace (the gno test harness uses one)', () => {
    const r = exportRoom(KNOWN, { namespace: 'tbforgetest' });
    expect(r.pkgPath).toBe('gno.land/r/tbforgetest/slime_cellar');
    expect(r.roomGno).toContain('roomID    = "gno.land/r/tbforgetest/slime_cellar"');
  });
});

describe('goQuote', () => {
  it('quotes a Go string literal', () => {
    expect(goQuote('plain')).toBe('"plain"');
    expect(goQuote('a"b\\c\nd\te')).toBe('"a\\"b\\\\c\\nd\\te"');
    expect(goQuote('\u0001é')).toBe('"\\x01é"');
  });
});

describe('gnokeyCommands', () => {
  const base = { pkgPath: `gno.land/r/${AUTHOR}/slime_cellar`, chainId: 'onyx-1', remote: 'https://rpc.onyx.testnets.gno.land:443', key: 'mykey' };

  it('adds the package, then calls Publish with the cell', () => {
    const c = gnokeyCommands({ ...base, x: 2, y: -3 });
    expect(c.addpkg).toBe(
      `gnokey maketx addpkg -pkgpath gno.land/r/${AUTHOR}/slime_cellar -pkgdir . -gas-fee 60000ugnot -gas-wanted 60000000 -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 mykey`,
    );
    expect(c.publish).toBe(
      `gnokey maketx call -pkgpath gno.land/r/${AUTHOR}/slime_cellar -func Publish -args 2 -args -3 -gas-fee 250000ugnot -gas-wanted 250000000 -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 mykey`,
    );
  });

  it('also lays each command out one flag per line for reading (same shell command)', () => {
    const c = gnokeyCommands({ ...base, x: 2, y: -3 });
    expect(c.lines.publish).toBe(
      [
        'gnokey maketx call',
        `-pkgpath gno.land/r/${AUTHOR}/slime_cellar`,
        '-func Publish',
        '-args 2',
        '-args -3',
        '-gas-fee 250000ugnot',
        '-gas-wanted 250000000',
        '-chainid onyx-1',
        '-remote https://rpc.onyx.testnets.gno.land:443',
        'mykey',
      ].join(' \\\n  '),
    );
    expect(c.lines.addpkg.replace(/ \\\n {2}/g, ' ')).toBe(c.addpkg);
  });

  it('pays exactly the minimum price (1 ugnot per 1000 gas): Gno charges the whole fee and a bigger one buys nothing', () => {
    for (const g of Object.values(GAS)) expect(Number(g.fee.replace('ugnot', ''))).toBe(g.wanted / 1000);
  });

  it('quotes a key name with spaces or shell characters', () => {
    expect(gnokeyCommands({ ...base, x: 1, y: 1, key: "my key's" }).addpkg.endsWith(` 'my key'\\''s'`)).toBe(true);
    expect(gnokeyCommands({ ...base, x: 1, y: 1, key: '' }).addpkg.endsWith(' mykey')).toBe(true);
  });
});

describe('roomRealmUrl', () => {
  it('links the room realm on gnoweb', () => {
    expect(roomRealmUrl('https://onyx.testnets.gno.land', `gno.land/r/${AUTHOR}/slime_cellar`)).toBe(`https://onyx.testnets.gno.land/r/${AUTHOR}/slime_cellar`);
  });
});
