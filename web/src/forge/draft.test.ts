import { describe, expect, it } from 'vitest';
import {
  History,
  LIMITS,
  counts,
  deserialize,
  fromRows,
  gridOf,
  issueText,
  mapKey,
  newDraft,
  paint,
  proofState,
  propsOf,
  recordProof,
  restoreProof,
  resize,
  sanitizeLore,
  sanitizeLine,
  sanitizeName,
  serialize,
  setMeta,
  validate,
  type Draft,
  type MapState,
} from './draft';
import { loadNodeSim } from '../test/nodesim';

const rows = (m: MapState) => gridOf(m).split('\n');

// 9x7: a winding corridor from the start (bottom left) to the exit (top right), one slime on the way.
// Shortest clears, found once with a BFS over the real sim (and re-checked here by recordProof's replay).
const LONG_PROOF = '2226221184444522226';
const NEW_DRAFT_CLEAR = '22622226';
const LONG = fromRows(['#########', '#......E#', '#.#######', '#.......#', '#######.#', '#@..s...#', '#########'], '0');

describe('new drafts', () => {
  it('start as a valid, bordered room the author can play at once', async () => {
    const sim = await loadNodeSim();
    const d = newDraft();
    const g = rows(d.map);
    expect(g.length).toBe(d.map.h);
    expect(g.every((r) => r.length === d.map.w)).toBe(true);
    expect(g[0]).toMatch(/^#+$/);
    expect(g[g.length - 1]).toMatch(/^#+$/);
    expect(counts(d.map)).toMatchObject({ starts: 1, exits: 1, monsters: 1 });
    expect(validate(sim, d).filter((i) => i.scope === 'map')).toEqual([]);
    expect(validate(sim, d).map((i) => i.code)).toEqual(['name']);
    expect(d.objective).toBe('EXIT');
    expect(d.proof).toBeNull();
    expect(d.sealed).toEqual(['', '', '']);
  });
});

describe('painting', () => {
  it('paints tiles and monsters, and props follow row-major monster order', () => {
    let m = fromRows(['#######', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '#######'], '');
    m = paint(m, 3, 1, 'a', 0b0110).map; // archer facing S (2), phase 2
    m = paint(m, 1, 1, 'b', 0b0011).map; // brute facing N, phase 3
    m = paint(m, 5, 4, 'g', 0b1101).map; // gargoyle facing W (3), phase 1
    expect(rows(m)[1]).toBe('#b.a..#');
    expect(propsOf(m)).toBe('36d');
    m = paint(m, 1, 1, '.').map; // erasing a monster drops its prop
    expect(propsOf(m)).toBe('6d');
  });

  it('keeps one start and one chest: painting another moves it', () => {
    let m = newDraft().map;
    const before = counts(m);
    m = paint(m, 2, 2, '@').map;
    m = paint(m, 3, 2, 'C').map;
    m = paint(m, 4, 2, 'C').map;
    expect(counts(m)).toMatchObject({ starts: 1, chests: 1 });
    expect(rows(m)[2]![2]).toBe('@');
    expect(rows(m)[2]![4]).toBe('C');
    expect(before.starts).toBe(1);
  });

  it('refuses a 17th monster, a 9th gate and a 5th plate, with a reason', () => {
    let m = fromRows(Array.from({ length: 14 }, (_, y) => (y === 0 || y === 13 ? '#'.repeat(20) : '#' + '.'.repeat(18) + '#')), '');
    for (let i = 0; i < LIMITS.monsters; i++) m = paint(m, 1 + i, 1, 's').map;
    const r = paint(m, 1, 2, 's');
    expect(r.refused).toBe('At most 16 monsters fit in a room.');
    expect(r.map).toBe(m);
    // Repainting an existing monster with another kind is not a new monster.
    expect(paint(m, 1, 1, 'a').refused).toBeUndefined();
    for (let i = 0; i < LIMITS.gates; i++) m = paint(m, 1 + i, 3, '|').map;
    expect(paint(m, 1, 4, '|').refused).toBe('At most 8 gates fit in a room.');
    for (let i = 0; i < LIMITS.plates; i++) m = paint(m, 1 + i, 5, '_').map;
    expect(paint(m, 1, 6, '_').refused).toBe('At most 4 pressure plates fit in a room.');
  });

  it('sets a monster facing and phase, and ignores other tiles', () => {
    let m = paint(newDraft().map, 2, 2, 'a', 0).map;
    m = setMeta(m, 2, 2, 0b1001);
    expect(propsOf(m).includes('9')).toBe(true);
    expect(setMeta(m, 1, 1, 5)).toBe(m);
  });

  it('ignores clicks outside the grid and unknown glyphs', () => {
    const m = newDraft().map;
    expect(paint(m, -1, 0, '#').map).toBe(m);
    expect(paint(m, m.w, 0, '#').map).toBe(m);
    expect(paint(m, 1, 1, 'x').map).toBe(m);
  });
});

describe('resizing', () => {
  it('grows inside the border and keeps the border walls', () => {
    const m = resize(newDraft().map, 14, 9);
    expect([m.w, m.h]).toEqual([14, 9]);
    const g = rows(m);
    expect(g[0]).toBe('#'.repeat(14));
    expect(g[8]).toBe('#'.repeat(14));
    expect(g.every((r) => r[0] === '#' && r[13] === '#')).toBe(true);
  });

  it('shrinks from just inside the far border, dropping what was there', () => {
    let m = fromRows(['##########', '#@....s..#', '#........#', '#........#', '#........#', '#......E.#', '#.......a#', '##########'], '00');
    m = resize(m, 8, 7);
    expect(rows(m)).toEqual(['########', '#@....s#', '#......#', '#......#', '#......#', '#......#', '########']);
    expect(propsOf(m)).toBe('0');
  });

  it('clamps to the size caps', () => {
    const m = newDraft().map;
    expect(resize(m, 40, 40)).toMatchObject({ w: 20, h: 14 });
    expect(resize(m, 1, 1)).toMatchObject({ w: 7, h: 7 });
  });
});

describe('history', () => {
  it('undoes and redoes, and a new edit drops the redo branch', () => {
    const a = newDraft().map;
    const h = new History(a);
    const b = paint(a, 2, 2, '^').map;
    const c = paint(b, 3, 3, '~').map;
    h.push(b);
    h.push(c);
    expect(h.undo()).toBe(b);
    expect(h.undo()).toBe(a);
    expect(h.undo()).toBeNull();
    expect(h.redo()).toBe(b);
    const d = paint(b, 4, 4, '%').map;
    h.push(d);
    expect(h.canRedo).toBe(false);
    expect(h.undo()).toBe(b);
  });

  it('skips a push that changed nothing and caps its depth', () => {
    const a = newDraft().map;
    const h = new History(a, 3);
    h.push(a);
    expect(h.canUndo).toBe(false);
    let m = a;
    for (let i = 0; i < 5; i++) h.push((m = paint(m, 1 + i, 2, '^').map));
    let n = 0;
    while (h.undo()) n++;
    expect(n).toBe(3);
  });
});

describe('validation messages', () => {
  const draft = (r: string[], props = '', extra: Partial<Draft> = {}): Draft => ({ ...newDraft(), name: 'Fine Name', map: fromRows(r, props), ...extra });
  const texts = async (d: Draft) => validate(await loadNodeSim(), d).map((i) => i.text);

  it('maps each sim code to a plain sentence', async () => {
    const box = (mid: string[]) => ['#######', ...mid, '#######'];
    expect(await texts(draft(box(['#.....#', '#..s..#', '#.....#', '#....E#', '#.....#'])))).toEqual(['Add a start tile for the hero.']);
    expect(await texts(draft(box(['#@...@#', '#..s..#', '#.....#', '#....E#', '#.....#'])))).toEqual(['Keep exactly one start tile. This room has 2.']);
    expect(await texts(draft(box(['#@....#', '#..s..#', '#.....#', '#.....#', '#.....#'])))).toEqual(['Add at least one exit.']);
    expect(await texts(draft(box(['#@....#', '#.....#', '#.....#', '#....E#', '#.....#'])))).toEqual([
      'Add a monster or a hazard (pit, spikes, crumbling floor, plate or gate).',
    ]);
  });

  it('checks the name and the chest relic too', async () => {
    const ok = LONG;
    expect(await texts({ ...newDraft(), map: ok, name: ' x' })).toEqual(['Name the room: 3 to 24 letters, digits, spaces or hyphens.']);
    expect(await texts({ ...newDraft(), map: ok, name: 'Fine Name' })).toEqual([]);
    const chest = paint(ok, 2, 3, 'C').map;
    const sim = await loadNodeSim();
    const issues = validate(sim, { ...newDraft(), map: chest, name: 'Fine Name', chest: 0 });
    expect(issues).toEqual([{ code: 'relic', scope: 'export', text: 'Pick the relic the chest holds.' }]);
    expect(await texts({ ...newDraft(), map: ok, name: 'Fine Name', chest: 2 })).toEqual([]); // no chest: the relic is ignored, not an error
  });

  it('has a sentence for every hub reason code, none with an em dash', () => {
    for (const code of ['ragged', 'size', 'glyph', 'props', 'monsters', 'objective', 'start', 'exit', 'chest', 'gates', 'dull', 'name', 'relic']) {
      const t = issueText(code, counts(newDraft().map));
      expect(t, code).toMatch(/^[A-Z].*\.$/);
      expect(t).not.toContain('—');
    }
  });
});

describe('restoring a stored proof', () => {
  it('keeps a proof that still replays, and drops one that does not', async () => {
    const sim = await loadNodeSim();
    const base: Draft = { ...newDraft(), map: LONG };
    const good: Draft = { ...base, proof: { log: LONG_PROOF, key: mapKey(base) } };
    expect(restoreProof(sim, good)).toEqual(good);
    // A tampered key that matches the map, with a log that does not clear.
    expect(restoreProof(sim, { ...base, proof: { log: '000000000000', key: mapKey(base) } }).proof).toBeNull();
    // A matching key with a clear under 12 beats.
    const short = newDraft();
    expect(restoreProof(sim, { ...short, proof: { log: NEW_DRAFT_CLEAR, key: mapKey(short) } }).proof).toBeNull();
    // A key for another map: no longer provable after a reload, dropped.
    expect(restoreProof(sim, { ...base, proof: { log: LONG_PROOF, key: 'EXIT|other|' } }).proof).toBeNull();
    expect(restoreProof(sim, base)).toEqual(base);
  });
});

describe('proofs', () => {
  it('records a clear of 12+ beats as the proof and par', async () => {
    const sim = await loadNodeSim();
    const d: Draft = { ...newDraft(), map: LONG };
    const log = LONG_PROOF;
    const r = recordProof(sim, d, log);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft.proof).toEqual({ log, key: mapKey(d) });
    expect(proofState(r.draft)).toEqual({ state: 'valid', par: log.length });
    expect(log.length).toBeGreaterThanOrEqual(12);
  });

  it('rejects a clear under 12 beats, saying why', async () => {
    const sim = await loadNodeSim();
    const d = newDraft();
    const log = NEW_DRAFT_CLEAR;
    expect(log.length).toBeLessThan(12);
    const r = recordProof(sim, d, log);
    expect(r).toEqual({ ok: false, message: `That clear took ${log.length} beats. A proof needs at least 12, so make the route longer and play it again.` });
  });

  it('rejects a log that does not clear', async () => {
    const r = recordProof(await loadNodeSim(), { ...newDraft(), map: LONG }, '000000000000');
    expect(r.ok).toBe(false);
  });

  it('goes stale when the map or objective changes, and holds for name and lore', async () => {
    const sim = await loadNodeSim();
    const base: Draft = { ...newDraft(), map: LONG };
    const r = recordProof(sim, base, LONG_PROOF);
    if (!r.ok) throw new Error(r.message);
    const d = r.draft;
    expect(proofState({ ...d, name: 'Other Name', lore: 'New lore.', sealed: ['a', 'b', 'c'] }).state).toBe('valid');
    expect(proofState({ ...d, map: paint(d.map, 3, 3, '^').map }).state).toBe('stale');
    expect(proofState({ ...d, map: setMeta(d.map, 4, 5, 0b0100) }).state).toBe('stale');
    expect(proofState({ ...d, objective: 'SLAY' }).state).toBe('stale');
    // Undoing back to the proven map makes the proof good again: same map, same run.
    expect(proofState({ ...d, map: paint(paint(d.map, 3, 3, '^').map, 3, 3, '.').map }).state).toBe('valid');
    expect(proofState(newDraft())).toEqual({ state: 'none' });
  });
});

describe('storage', () => {
  it('round-trips a draft', () => {
    const d: Draft = { ...newDraft(), map: LONG, name: 'Long Walk', lore: 'One.\nTwo.', sealed: ['Ten.', '', 'A hundred.'], chest: 0, proof: { log: '123', key: 'k' } };
    expect(deserialize(serialize(d))).toEqual(d);
  });

  it('refuses corrupt or hostile data instead of loading it', () => {
    expect(deserialize('not json')).toBeNull();
    expect(deserialize('null')).toBeNull();
    const d = JSON.parse(serialize(newDraft()));
    expect(deserialize(JSON.stringify({ ...d, map: { ...d.map, w: 99 } }))).toBeNull();
    expect(deserialize(JSON.stringify({ ...d, map: { ...d.map, cells: d.map.cells.replace('.', 'X') } }))).toBeNull();
    expect(deserialize(JSON.stringify({ ...d, map: { ...d.map, meta: 'zz' } }))).toBeNull();
    expect(deserialize(JSON.stringify({ ...d, objective: 'WIN' }))).toBeNull();
    // Text fields are cleaned, not trusted.
    const dirty = deserialize(JSON.stringify({ ...d, name: 'A<b>c', lore: '`rm`[x](y)' }))!;
    expect(dirty.name).toBe('Abc');
    expect(dirty.lore).toBe('rmx(y)');
    // Lore that unlocks: a draft saved before it existed loads with none; junk is cleaned or dropped.
    const { sealed: _s, ...old } = d;
    expect(deserialize(JSON.stringify(old))!.sealed).toEqual(['', '', '']);
    expect(deserialize(JSON.stringify({ ...d, sealed: 'x' }))!.sealed).toEqual(['', '', '']);
    expect(deserialize(JSON.stringify({ ...d, sealed: ['<b>', 7, 'ok\nnow', 'extra'] }))!.sealed).toEqual(['b', '', 'ok now']);
  });
});

describe('text fields', () => {
  it('keeps names to the hub charset and length', () => {
    expect(sanitizeName('Hall of <Echoes>!')).toBe('Hall of Echoes');
    expect(sanitizeName('x'.repeat(40)).length).toBe(24);
  });

  it('keeps each unlockable lore line to one line of plain prose, 140 chars', () => {
    expect(sanitizeLine('The *door* [opens].\r\nAgain!')).toBe('The door opens. Again!');
    expect(sanitizeLine('z'.repeat(200)).length).toBe(140);
    expect(LIMITS.sealed).toBe(140);
  });

  it('keeps lore to plain prose, 280 chars, no markup', () => {
    expect(sanitizeLore('A *bold* [link](javascript:x) <b>tag</b> `code` "quote"\\ #h |t|')).toBe('A bold link(javascript:x) btag/b code quote h t');
    expect(sanitizeLore("It's dark. Run, now! Why? (Because.) A-b; c:d")).toBe("It's dark. Run, now! Why? (Because.) A-b; c:d");
    expect(sanitizeLore('a\r\n\n\n\nb')).toBe('a\n\nb');
    expect(sanitizeLore('y'.repeat(400)).length).toBe(280);
  });
});
