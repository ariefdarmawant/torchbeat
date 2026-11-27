// One-time hints: the first time a room holds a monster or trap the player has
// not met, a notice says how it works and how to get past it. Each hint shows
// once per browser, kept in storage.

interface Store {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

export interface Hint {
  key: string;
  text: string;
}

// Grid glyph, hint. In this order when a room brings several at once.
const HINTS: readonly (readonly [string, Hint])[] = [
  ['^', { key: 'spikes', text: 'Spikes rise on the beat. Listen for the shaker, then cross while they are down.' }],
  ['%', { key: 'crumble', text: 'Cracked floor falls into a pit once you step off it. There is no going back that way.' }],
  ['s', { key: 'slime', text: 'Slime: it only attacks if you were already next to it. Walk into it to hit it, or dash to shove it.' }],
  ['a', { key: 'archer', text: 'Archer: it fires along its row or column when it sees you. Watch its aim line and step out of it.' }],
  ['b', { key: 'brute', text: 'Brute: its shield blocks hits from the front, and the low drum roll means it is about to strike. Step aside and hit it from the side, or dash to shove it, into a pit if there is one.' }],
  ['g', { key: 'gargoyle', text: 'Gargoyle: it cannot be hurt. It glows, then fires. Stay out of its line.' }],
];

const KEY = 'torchbeat/hints';

/** The hints for everything a grid holds, once each. */
export function hintsFor(grid: string): Hint[] {
  return HINTS.filter(([glyph]) => grid.includes(glyph)).map(([, h]) => h);
}

/** Which hints this browser has already shown. */
export class HintBook {
  private readonly seen: Set<string>;

  constructor(private readonly store: Store) {
    let keys: unknown = [];
    try {
      keys = JSON.parse(store.getItem(KEY) ?? '[]');
    } catch {
      // junk in storage: start over
    }
    this.seen = new Set(Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : []);
  }

  /** The hints for grid not shown before, now marked shown. */
  fresh(grid: string): Hint[] {
    const out = hintsFor(grid).filter((h) => !this.seen.has(h.key));
    if (out.length === 0) return out;
    for (const h of out) this.seen.add(h.key);
    this.store.setItem(KEY, JSON.stringify([...this.seen]));
    return out;
  }
}
