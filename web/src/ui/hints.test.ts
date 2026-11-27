import { describe, expect, it } from 'vitest';
import { HintBook, hintsFor } from './hints';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('hintsFor', () => {
  it('names each monster and trap in a grid once, in a fixed order', () => {
    const grid = '#######\n#@.b.^#\n#.s.b.#\n#....E#\n#######';
    expect(hintsFor(grid).map((h) => h.key)).toEqual(['spikes', 'slime', 'brute']);
  });

  it('finds nothing in a plain room', () => {
    expect(hintsFor('#####\n#@.E#\n#####')).toEqual([]);
  });

  it('tells how to pass a brute', () => {
    expect(hintsFor('#b#')[0]!.text).toMatch(/shield.*front.*dash to shove/is);
  });
});

describe('HintBook', () => {
  it('gives each hint once, ever, and remembers it across books on the same storage', () => {
    const store = mem();
    const book = new HintBook(store);
    expect(book.fresh('#@b^#').map((h) => h.key)).toEqual(['spikes', 'brute']);
    expect(book.fresh('#@b^s#').map((h) => h.key)).toEqual(['slime']);
    expect(new HintBook(store).fresh('#@b^s#')).toEqual([]);
  });

  it('survives storage holding junk', () => {
    const store = mem();
    store.setItem('torchbeat/hints', '{not json');
    expect(new HintBook(store).fresh('#a#').map((h) => h.key)).toEqual(['archer']);
  });
});
