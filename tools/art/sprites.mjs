// Torchbeat sprites: 16x16 string matrices, one palette key per pixel ('.' = transparent).
// Characters face right (the renderer mirrors for left). Light falls from the top-left.
// Tiles that sit on the floor include their floor; overlays (torch, fx) are transparent around the subject.
import { PALETTE, TRANSPARENT } from './palette.mjs';

const N = 16;

// ---------- helpers (pure, return new matrices) ----------

function check(name, rows) {
  if (rows.length !== N) throw new Error(`${name}: ${rows.length} rows`);
  rows.forEach((r, i) => {
    if (r.length !== N) throw new Error(`${name}: row ${i} has ${r.length} px: "${r}"`);
  });
  return rows;
}

const blank = () => Array.from({ length: N }, () => TRANSPARENT.repeat(N));

/** Paints the opaque pixels of `top` (any size) onto `base` at (dx, dy). */
function overlay(base, top, dx = 0, dy = 0) {
  const out = base.map((r) => r.split(''));
  top.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      const X = x + dx, Y = y + dy;
      if (ch !== TRANSPARENT && X >= 0 && X < N && Y >= 0 && Y < N) out[Y][X] = ch;
    });
  });
  return out.map((r) => r.join(''));
}

/** Replaces keys per `map` (unmapped keys stay). */
const recolor = (rows, map) => rows.map((r) => [...r].map((c) => map[c] ?? c).join(''));

/** Moves the whole sprite; pixels pushed off the edge are dropped. */
const shift = (rows, dx, dy) => overlay(blank(), rows, dx, dy);

/** Rotates 90 degrees clockwise. */
const rotateCW = (rows) => rows.map((_, y) => rows.map((_, x) => rows[N - 1 - x][y]).join(''));

/** Hit flash: the silhouette and outline stay, the body goes pale so the hit reads on any background. */
const FLASH = {
  K: 'K', '2': 'H', '3': 'H', '4': 'h', '5': 'H', '6': 'h', '7': 'h', c: 'h', '8': 'h', a: 'w',
  h: 'w', H: 'h', Y: 'w', g: 'w', y: 'w', G: 'h', b: 'H', o: 'w', O: 'h', r: 'w', R: 'h',
  l: 'w', s: 'w', e: 'w', S: 'h', P: 'w', p: 'h', v: 'w', V: 'h', n: 'w', u: 'w', U: 'h', '0': 'H',
};
const flash = (rows) => recolor(rows, FLASH);

// ---------- hero ----------
// Template keys A/B/D are the cloak ramp (light/base/dark), swapped per skin below.

const FLAME = [
  ['.o.', 'oYo', 'oYo', '.O.'],
  ['o..', '.oo', 'oYo', '.O.'],
  ['..o', 'oo.', 'oYo', '.O.'],
];
const FLAME_DASH = ['oo..', '.oYo', '..YO'];

const HERO_IDLE0 = [
  '................',
  '................',
  '................',
  '......KKKKK.....',
  '.....KAAABBK....',
  '....KAABBBBBK.K.',
  '....KABBBBBBKGK.',
  '....KABBHHHhKGK.',
  '....KABBhhKhKGK.',
  '....KABDhhhHKGK.',
  '...KABBBBBBKhhK.',
  '...KbbbbbgbKKGK.',
  '..KAABBBBDDDKbK.',
  '..KDDDDDDDDDKK..',
  '....KbbK.KbbK...',
  '....KKKK.KKKK...',
];

const HERO_IDLE1 = [
  '................',
  '................',
  '................',
  '................',
  '......KKKKK.....',
  '.....KAAABBK....',
  '....KAABBBBBK.K.',
  '....KABBBBBBKGK.',
  '....KABBHHHhKGK.',
  '....KABBhhKhKGK.',
  '...KAABDhhhHKGK.',
  '..KAABBBBBBKhhK.',
  '..KbbbbbbgbKKbK.',
  '..KDDDDDDDDDDKK.',
  '....KbbK.KbbK...',
  '....KKKK.KKKK...',
];

const HERO_STEP0 = [
  ...HERO_IDLE0.slice(0, 13),
  '..KDDDDDDDDDKK..',
  '..KbbK....KbbK..',
  '..KKKK....KKKK..',
];

const HERO_STEP1 = [
  ...HERO_IDLE0.slice(1, 14),
  '.....KbbKbbK....',
  '.....KbbKKKK....',
  '.....KKKK.......',
];

const HERO_DASH = [
  '................',
  '................',
  '................',
  '................',
  '.......KKKKK....',
  '......KAAABBK...',
  '.....KAABBBBBK.K',
  '.....KABBBBBBKGK',
  '.....KABBHHHhKGK',
  '.....KABBhhKhKGK',
  'KK...KABDhhhHKGK',
  'KAAKKABBBBBBKhhK',
  'KABBAbbbbbgbKKGK',
  '.KDDBBBBBBDDDKbK',
  '..KKDDDDDDDDDKK.',
  '...KbbKKKKKbbK..',
];

const HERO_HURT = [
  '................',
  '................',
  '................',
  '................',
  '.....KKKKK......',
  '....KAAABBK.....',
  '...KAABBBBBK..K.',
  '...KABBBBBBK.KGK',
  '...KABBHHHhK.KGK',
  '...KABBhKKhK.KGK',
  '..KAABDhRRhKKKGK',
  '..KbbbbbbgbKhhK.',
  '.KAABBBBBBDKKbK.',
  '.KDDDDDDDDDDKK..',
  '...KbbK..KbbK...',
  '...KKKK..KKKK...',
];

const SKINS = {
  ember: { A: 'o', B: 'O', D: 'R' },
  ash: { A: 'a', B: '8', D: '6' },
  moss: { A: 's', B: 'S', D: 'p' },
  gold: { A: 'Y', B: 'g', D: 'G' },
};

function heroFrames(skin, map) {
  const f = (rows, flame, fx, fy) => recolor(overlay(rows, flame, fx, fy), map);
  return {
    [`hero_${skin}_idle0`]: f(HERO_IDLE0, FLAME[0], 12, 2),
    [`hero_${skin}_idle1`]: f(HERO_IDLE1, FLAME[1], 12, 3),
    [`hero_${skin}_step0`]: f(HERO_STEP0, FLAME[2], 12, 2),
    [`hero_${skin}_step1`]: f(HERO_STEP1, FLAME[1], 12, 1),
    [`hero_${skin}_dash`]: f(HERO_DASH, FLAME_DASH, 12, 3),
    [`hero_${skin}_hurt`]: f(HERO_HURT, FLAME[2], 13, 3),
  };
}

// ---------- slime ----------

const SLIME_IDLE0 = [
  '................',
  '................',
  '................',
  '................',
  '................',
  '................',
  '................',
  '......KKKK......',
  '....KKllssKK....',
  '...KlwlsssssK...',
  '..KllsssssssSK..',
  '..KlssssKssKSK..',
  '.KlsssssKssKSSK.',
  '.KsssssssssSSSK.',
  '.KSSssssSSSSSSK.',
  '..KKKKKKKKKKKK..',
];

const SLIME_IDLE1 = [
  ...blank().slice(0, 8),
  ...SLIME_IDLE0.slice(7, 10),
  ...SLIME_IDLE0.slice(11),
];

const SLIME_SQUASH = [
  ...blank().slice(0, 10),
  '....KKKKKKKK....',
  '..KKllllssssKK..',
  '.KllwlsssssssSK.',
  'KlsssssKKsKKsSSK',
  'KSsssssssssSSSSK',
  '.KKKKKKKKKKKKKK.',
];

// ---------- archer ----------

const ARCHER_IDLE = [
  '................',
  '....KK..........',
  '...KrrK....K....',
  '...KrrrK...GK...',
  '..KrrrrrK..aGK..',
  '..KrrRRRRK.a.GK.',
  '..KrRK222K.a.GK.',
  '..KrRK2a2K.a..GK',
  '..KrrrrRRKKKKKGK',
  '..KrrrrRRrrrrHGK',
  '..KrrrRRRKKKKGK.',
  '..KrrrRRRK.a.GK.',
  '.KrrrRRRRRKaGK..',
  '.KRRRRRRRRKGK...',
  '.KRRRRRRRRK.....',
  '..KbbKKbbK......',
];

const ARCHER_AIM_H = [
  '................',
  '....KK..........',
  '...KrrK....K....',
  '...KrrrK...GK...',
  '..KrrrrrK.aGK...',
  '..KrrRRRRKa.GK..',
  '..KrRK222Ka..GK.',
  '..KrRK2w2Ka...GK',
  '..KrrrrRHaaaaaGw',
  '..KrrrrRRKa...HK',
  '..KrrrRRRKa..GK.',
  '..KrrrRRRK.a.GK.',
  '.KrrrRRRRRKaGK..',
  '.KRRRRRRRRKGK...',
  '.KRRRRRRRRK.....',
  '..KbbKKbbK......',
];

const ARCHER_AIM_V = [
  '................',
  '.......KK.......',
  '......KrrK......',
  '.....KrrrrK.....',
  '....KrrRRrrK....',
  '....KrR22RRK....',
  '...KrR2w2w2RK...',
  '...KrRR222RRK...',
  '.GK.KrrrrRRK.KG.',
  '.KGGKHrrrRHKGGK.',
  '..KKGGGwwGGGKK..',
  '...KrKGawGKRK...',
  '..KrrrRKaKRRRK..',
  '..KRRRRRKRRRRK..',
  '..KRRRRRRRRRRK..',
  '...KbbKKKKbbK...',
];

const ARCHER_FIRE = [
  '................',
  '....KK..........',
  '...KrrK....K....',
  '...KrrrK...GK...',
  '..KrrrrrK..aGK..',
  '..KrrRRRRK.a.GK.',
  '..KrRK222K.a.GKa',
  '..KrRK2w2KKa..GK',
  '..KrrrrRHHKa..Gw',
  '..KrrrrRRKKa..HK',
  '..KrrrRRRK.a.GKa',
  '..KrrrRRRK.a.GK.',
  '.KrrrRRRRRKaGK..',
  '.KRRRRRRRRKGK...',
  '.KRRRRRRRRK.....',
  '..KbbKKbbK......',
];

// ---------- brute ----------

const BRUTE_BODY = [
  '................',
  '.K........K.....',
  'KaK......KaK....',
  'KaaKKKKKKaaK....',
  '.KavvvvvvvaK....',
  '.KvvvvvvvvVK....',
  '.KvKKKKKKKVK....',
  '.KvK!KKK!KVK....',
  'Ka8VKKKKKV8VK...',
  'K88vvvvvvv86K...',
  'KvVvvvvvvvVVK...',
  'KvvVvvvvvVVVK...',
  'KVvvvvvvVVVVK...',
  '.KVVVVVVVVVK....',
  '..KVVKKKVVK.....',
  '..KKKK.KKKK.....',
];
const SHIELD = [
  'KKKKKKK',
  'KgGGGbK',
  'KGaa8bK',
  'KGaY8bK',
  'KG8g8bK',
  'KG888bK',
  'KG888bK',
  'KG888bK',
  'KbbbbbK',
  'KKKKKKK',
];
const CLUB_DOWN = ['.K.', 'KbK', 'KbK', 'KGKK', 'KG8GK', 'KGGbK', '.KKK.'];
const CLUB_UP = ['.KKK.', 'KG8GK', 'KGGbK', '.KbK.', '..KbK', '...Kb', '....K'];
const CLUB_SLAM = ['KKK....', 'bbbKKK.', 'KKKG8GK', '..KGGbK', '...KKK.'];
const eyes = (rows, ch) => rows.map((r) => r.replaceAll('!', ch));

const BRUTE_IDLE = overlay(overlay(eyes(BRUTE_BODY, 'w'), SHIELD, 9, 6), CLUB_DOWN, 0, 9);
// Windup: crouched a pixel, club hauled back overhead, eyes burning.
const BRUTE_WINDUP = overlay(overlay(shift(eyes(BRUTE_BODY, 'o'), 1, 1), SHIELD, 9, 6), CLUB_UP, 0, 0);
// Strike: lunges a pixel forward, club smashed down past the shield edge, impact flecks.
const BRUTE_STRIKE = overlay(
  overlay(overlay(shift(eyes(BRUTE_BODY, 'o'), 1, 1), SHIELD, 9, 6), CLUB_SLAM, 7, 9),
  ['w...', '.w.w', 'w...'], 12, 6,
);

// ---------- gargoyle ----------

const GARGOYLE_IDLE = [
  '................',
  '.KK.............',
  'KnnK.....KK.....',
  'KnuUK...KnK.....',
  'KnuuUK.KKuKK....',
  '.KnuUKKuuuuuK...',
  '.KnuuUuuKuuuuK..',
  '..KnuUuuuuUUUUK.',
  '..KnuuuuuUKKKKK.',
  '..KuuuuuuuUUK...',
  '..KUuKUuuKUUK...',
  '.KKKKKKKKKKKKK..',
  '.K77777777776K..',
  '.K66666666665K..',
  '.K66556655555K..',
  '..KKKKKKKKKKK...',
];

const GARGOYLE_GLOW = [
  '................',
  '.KK.............',
  'KnnK.....KK.....',
  'KnuUK...KnK.....',
  'KnuuUK.KKuKK....',
  '.KnuUKKuuuuuK...',
  '.KnuuUuuYuuuuK..',
  '..KnuUuuoOUUUUK.',
  '..KnuuuuOUoYYoo.',
  '..KuuuuuuuUUK.o.',
  '..KUuKUuuKUUK...',
  '.KKKKKKKKKKKKK..',
  '.K77777777776K..',
  '.K66666666665K..',
  '.K66556655555K..',
  '..KKKKKKKKKKK...',
];

// ---------- tiles ----------

const FLOOR = [
  [
    '4444444444444442',
    '4333333333333332',
    '4333333333333332',
    '4333333343333332',
    '4333333333333332',
    '4333333333333332',
    '4334333333333332',
    '4333333333333332',
    '4333333333333332',
    '4333333333323332',
    '4333333333333332',
    '4333333333333332',
    '4333333343333332',
    '4333333333333332',
    '4333333333333332',
    '2222222222222222',
  ],
  [
    '4444444444444442',
    '4333333333333332',
    '4333333333333332',
    '4333333333333332',
    '4333333333334332',
    '4333333333333332',
    '4333333333333332',
    '2222222222222222',
    '4444444442444442',
    '4333333332433332',
    '4333333332433332',
    '4333333332433332',
    '4334333332433332',
    '4333333332433332',
    '4333333332433332',
    '2222222222222222',
  ],
  [
    '4444444444444442',
    '4333333333333332',
    '4333333333333332',
    '4333332333333332',
    '4333333233333332',
    '4333333323333332',
    '4333333322333332',
    '4333333333233332',
    '4333333333323332',
    '4333333333333332',
    '4333333333333332',
    '4333333333333332',
    '4333333333333432',
    '4333333333333332',
    '4333333333333332',
    '2222222222222222',
  ],
  [
    '4444442444444442',
    '4333332433333332',
    '4333332433333332',
    '4333332433343332',
    '4333332433333332',
    '4333332433333332',
    '2222222222222222',
    '4444444444442442',
    '4333333333332432',
    '4333333333332432',
    '4334333333332432',
    '4333333333332432',
    '4333333333332432',
    '4333333333332432',
    '4333333333332432',
    '2222222222222222',
  ],
];

const WALL = [
  [
    '7777777777777777',
    '6666666666666666',
    '2222222222222222',
    '7666662766666662',
    '6555552655555552',
    '5555552555555552',
    '2222222222222222',
    '6662766666662766',
    '5552655555552655',
    '5552555555552555',
    '2222222222222222',
    '7666662766666662',
    '6555552655555552',
    '5555552555555552',
    '2222222222222222',
    'KKKKKKKKKKKKKKKK',
  ],
  [
    '7777777777777777',
    '6666666666666666',
    '2222222222222222',
    '7666662766666662',
    '6555552655525552',
    '5555552555552552',
    '2222222222222222',
    '6662766662662766',
    '5552655552552655',
    '5552555525552555',
    '2222222222222222',
    '7666662766666662',
    '6555552655555552',
    '5555552555555552',
    '2222222222222222',
    'KKKKKKKKKKKKKKKK',
  ],
  [
    '7777777777777777',
    '6666666666666666',
    '2222222222222222',
    '7666662766666662',
    '6555552655555552',
    '5555552555555552',
    '2222222222222222',
    '6662766666662766',
    '555265SS55552655',
    '5552555SS5552555',
    '2222222SS2222222',
    '7666662766666662',
    '6555552655555552',
    '5555552555555552',
    '2222222222222222',
    'KKKKKKKKKKKKKKKK',
  ],
];

const WALL_TOP = [
  '2222222K22222222',
  '2333332K23333332',
  '2322222K23222222',
  '2222222K22222222',
  'KKKKKKKKKKKKKKKK',
  '2222K22222222K22',
  '3332K23333332K23',
  '2222K23222222K22',
  '2222K22222222K22',
  'KKKKKKKKKKKKKKKK',
  '2222222K22222222',
  '2333332K23333332',
  '2322222K23222222',
  '2222222K22222222',
  '2222222K22222222',
  'KKKKKKKKKKKKKKKK',
];

const PIT = Array.from({ length: N }, () => '0'.repeat(N));

const PIT_EDGE = [
  '4444444444444444',
  '3333333333333333',
  '3323333333233333',
  '2222222222222222',
  'KKKKKKKKKKKKKKKK',
  'KK2KKKKKKK2KKKKK',
  'K0KKKK0KKKKKK0KK',
  '000K0000000K0000',
  '0000000000000000',
  '0000000000000000',
  '0000000000000000',
  '0000000000000000',
  '0000000000000000',
  '0000000000000000',
  '0000000000000000',
  '0000000000000000',
];

const HOLE = ['KKK', '2K2'];
const HOLES = [[2, 4], [10, 4], [6, 10], [2, 13], [10, 13]];
const SPIKES_DOWN = HOLES.reduce((t, [x, y]) => overlay(t, HOLE, x, y), FLOOR[0]);

const TIP = ['..a..', '7.a.7', '.KaK.', '.2K2.'];
const SPIKES_RATTLE = HOLES.reduce((t, [x, y]) => overlay(t, TIP, x - 1, y - 2), FLOOR[0]);

const SPIKE = [
  '..K..',
  '.KaK.',
  '.Ka8K',
  'Ka88K',
  'Ka86K',
  'K886K',
  'K286K',
  '.KKK.',
];
const SPIKES_UP = HOLES.reduce((t, [x, y]) => overlay(t, SPIKE, x - 1, y - 6), SPIKES_DOWN);

const CRUMBLE0 = [
  '4444444444444442',
  '4KKKKKKKKKKKKK32',
  '4K7777c77777cK32',
  '4K7cccc2ccccc5K2',
  '4Kccccc2cccc5cK2',
  '4K7ccc2cccccc5K2',
  '4Kcccc2ccc7cc5K2',
  '4Kcc22cccccc55K2',
  '4K7cccc22ccc25K2',
  '4Kccccccc2cc25K2',
  '4K7cccccc2c2c5K2',
  '4Kcccc7ccc2cc5K2',
  '4Kccccccccc2c5K2',
  '4Kc55555555555K2',
  '4KKKKKKKKKKKKKK2',
  '2222222222222222',
];

const CRUMBLE1 = [
  '4444444444444442',
  '4KKKKKKKKKKKKK32',
  '4K7777cK7777cK32',
  '4K7ccccK0cccc5K2',
  '4KccccK00ccc5cK2',
  '4K7ccK00cccc75K2',
  '4KcccK0cc7c0c5K2',
  '4KKKK0ccccc00KK2',
  '4K7cc0K00K00c5K2',
  '4Kcccc000Kcc05K2',
  '4K7ccccK0cKK05K2',
  '4Kcccc7cK0Kcc5K2',
  '4Kcc7ccccK0Kc5K2',
  '4Kc5555555K055K2',
  '4KKKKKKKKKKKKKK2',
  '2222222227222222',
];

const PLATE_UP = overlay(FLOOR[0], [
  'KKKKKKKKKK',
  'KPPPPPPPPK',
  'KPppppppp2',
  'KPpPppPpp2',
  'KPppppppp2',
  'KPppppppp2',
  'KPpPppPpp2',
  'KPppppppp2',
  'K222222222',
  'KKKKKKKKKK',
], 3, 3);

const PLATE_DOWN = overlay(FLOOR[0], [
  'KKKKKKKKKK',
  'K22222222K',
  'K2pppppppK',
  'K2pppppppK',
  'K2ppSppSpK',
  'K2pppppppK',
  'K2pppppppK',
  'K2ppSppSpK',
  'K2ppppppPK',
  'KKKKKKKKKK',
], 3, 4);

const GATE_CLOSED = [
  'KKKKKKKKKKKKKKKK',
  'KgGGGgGGGgGGGgGK',
  'GGbbGGbbGGbbGGbb',
  'KKKKKKKKKKKKKKKK',
  'K2gGb2gGb2gGb2gK',
  '22gGb2gGb2gGb22K',
  'KKgGbKgGbKgGbKKK',
  'gGGGGGGGGGGGGGGb',
  'GbbbbbbbbbbbbbbK',
  'KKgGbKgGbKgGbKKK',
  '22gGb2gGb2gGb22K',
  'K2gGb2gGb2gGb2gK',
  'K2gGb2gGb2gGb22K',
  'K2gGb2gGb2gGb22K',
  'K2YGb2YGb2YGb2YK',
  'KKKKKKKKKKKKKKKK',
];

const GATE_OPEN = overlay(FLOOR[0], [
  'KKKKKKKKKKKKKKKK',
  'KgGbKgGbKgGbKgGK',
  'KKKKKKKKKKKKKKKK',
  '2222222222222222',
  '.2...2...2...2..',
], 0, 0);

const CHEST_CLOSED = overlay(FLOOR[0], [
  '...KKKKKKKKKK...',
  '..KYgggggggggK..',
  '.KgyyyyyyyyyyGK.',
  '.KgbyyyyyyyybGK.',
  '.KgbyyyyyyyybGK.',
  '.KKKKKKYYKKKKKK.',
  '.KgbyyyKKyyybGK.',
  '.KgbyyyYGyyybGK.',
  '.KybyyyyyyyybGK.',
  '.KybyyyyyyyybGK.',
  '.KGbGGGGGGGGbGK.',
  '..KKKKKKKKKKKK..',
  '..22222222222...',
], 0, 2);

const CHEST_OPEN = overlay(FLOOR[0], [
  '...KKKKKKKKKK...',
  '..KbbbbbbbbbbK..',
  '.KGb2222222bbGK.',
  '.KgK22222222KGK.',
  '.KKwYYYwYYYYYKK.',
  '.KgYYwYYYYwYYGK.',
  '.KgbYYYYYYYYbGK.',
  '.KKKKKKYYKKKKKK.',
  '.KgbyyyKKyyybGK.',
  '.KybyyyyyyyybGK.',
  '.KGbGGGGGGGGbGK.',
  '..KKKKKKKKKKKK..',
  '..22222222222...',
], 0, 2);

const EXIT_FRAME = [
  '....KKKKKKKK....',
  '..KK77777777KK..',
  '.K776666666667K.',
  '.K76K......K65K.',
  'K76K........K65K',
  'K75K........K55K',
  'K65K........K55K',
  'K65K........K55K',
  'K65K........K55K',
  'K65K........K55K',
  'K65K........K55K',
  'K65K........K55K',
  'K65K........K55K',
  'K55K........K55K',
  'K55K........K55K',
  'KKKK22222222KKKK',
];

const EXIT_CLOSED = overlay(EXIT_FRAME, [
  '....bbbbbb..',
  '...bGbGbGbb.',
  '..GbGbGbGbGb',
  '..GbGbGbGbGb',
  '..8888888888',
  '..GbGbSbGbGb',
  '..GbGbGbGbGb',
  '..GbGbGbGbgb',
  '..GbGbGbGbGb',
  '..8888888888',
  '..GbGbGbGbGb',
  '..bbbbbbbbbb',
], 2, 3);

const EXIT_OPEN = overlay(EXIT_FRAME, [
  '...KKKKKK...',
  '..KSSSSSSK..',
  '..SSpSSpSS..',
  '..eeeeeeee..',
  '..SSSSSSSS..',
  '..llllllll..',
  '..eeeeeeee..',
  '..llwlllwl..',
  '..llllllll..',
  '..llwlllll..',
  '..lllllwll..',
  '..elllllle..',
], 2, 3);

const START = overlay(FLOOR[0], [
  '....bbbb....',
  '..bbGGGGbb..',
  '.bGb....bGb.',
  '.bb......bb.',
  'bG...gg...Gb',
  'bG..gYYg..Gb',
  'bG..gYYg..Gb',
  'bG...gg...Gb',
  '.bb......bb.',
  '.bGb....bGb.',
  '..bbGGGGbb..',
  '....bbbb....',
], 2, 2);

const TORCH_BASE = [
  '................',
  '................',
  '................',
  '................',
  '................',
  '................',
  '.......KK.......',
  '......KbGK......',
  '.....KG88GK.....',
  '.....K8aa8K.....',
  '......K88K......',
  '.......8K.......',
  '......K8K.......',
  '.......K........',
  '................',
  '................',
];
const TORCH_FLAMES = [
  ['...o..', '..oo..', '.oYo..', '.oYYo.', 'oYwYo.', '.oYYo.', '..OO..'],
  ['..o...', '..oo..', '..oYo.', '.oYYo.', '.oYwYo', '.oYYo.', '..OO..'],
  ['......', '...o..', '..oYo.', '.oYYo.', 'oYwYYo', '.oYYo.', '..OO..'],
];
const TORCH = TORCH_FLAMES.map((fl) => overlay(TORCH_BASE, fl, 5, 1));

// ---------- fx ----------

const ARROW_H = [
  '................',
  '................',
  '................',
  '................',
  '................',
  '................',
  '.rR.........KK..',
  '..rRaaaaaaaa8wK.',
  '.rR.........KK..',
  '................',
  '................',
  '................',
  '................',
  '................',
  '................',
  '................',
];

const FIREBALL0 = [
  '................',
  '................',
  '.....O..O.......',
  '....O.oOo.O.....',
  '.....oooooO.....',
  '...OoooYYooO....',
  '...ooYYYYYooO...',
  '..OoYYwwwYYoO...',
  '...oYYwwwYYoo...',
  '...ooYYwYYYoO...',
  '...OooYYYYooO...',
  '....OooooooO....',
  '.....OOooOO.....',
  '................',
  '................',
  '................',
];

const FIREBALL1 = [
  '................',
  '................',
  '......O...O.....',
  '...O..oOOo......',
  '....OooooooO....',
  '...ooooYYoooO...',
  '..OooYYYYYYoO...',
  '...oYYwwwYYooO..',
  '..OoYYwwwYYoo...',
  '...ooYYwwYYoO...',
  '...OoooYYYooO...',
  '....OooooooO....',
  '......OOOO......',
  '................',
  '................',
  '................',
];

const DUST = [
  [
    ...blank().slice(0, 10),
    '................',
    '......7a7.......',
    '....77aa777.....',
    '...7777777777...',
    '....76777776....',
    '................',
  ],
  [
    ...blank().slice(0, 9),
    '................',
    '...7a7.....7a7..',
    '..7a777...7777..',
    '..77776....7776.',
    '...666......66..',
    '................',
    '................',
  ],
  [
    ...blank().slice(0, 9),
    '.66..........66.',
    '.6............6.',
    '................',
    '6..............6',
    '................',
    '................',
    '................',
  ],
];

const SPARK = [
  [
    ...blank().slice(0, 6),
    '.......Y........',
    '......YwY.......',
    '.......Y........',
    ...blank().slice(0, 7),
  ],
  [
    '................',
    '................',
    '................',
    '....Y.....Y.....',
    '.....Y...Y......',
    '......Y.Y.......',
    '.......w........',
    '..YYY.wwwY.YYY..',
    '.......w........',
    '......Y.Y.......',
    '.....Y...Y......',
    '....Y.....Y.....',
    '................',
    '................',
    '................',
    '................',
  ],
  [
    '................',
    '................',
    '...o.......o....',
    '................',
    '................',
    '.......Y........',
    '..o..........o..',
    '................',
    '................',
    '......o..o......',
    '................',
    '..o.........o...',
    '................',
    '................',
    '................',
    '................',
  ],
];

const AIM_DOT = [
  ...blank().slice(0, 6),
  '................',
  '.......wr.......',
  '.......rR.......',
  ...blank().slice(0, 7),
];

const TARGET_GLOW = [
  'oooo........oooo',
  'oYoo........ooYo',
  'oo............oo',
  'oo..OOO..OOO..oo',
  '...O........O...',
  '...O........O...',
  '...O........O...',
  '................',
  '................',
  '...O........O...',
  '...O........O...',
  '...O........O...',
  'oo..OOO..OOO..oo',
  'oo............oo',
  'oYoo........ooYo',
  'oooo........oooo',
];

// ---------- ui ----------

const HEART_FULL = [
  '................',
  '................',
  '...KKK....KKK...',
  '..KwhrK..KrrrK..',
  '.KwhrrrKKrrrrRK.',
  '.KhrrrrrrrrrrRK.',
  '.KrrrrrrrrrrrRK.',
  '..KrrrrrrrrrRK..',
  '...KrrrrrrrRK...',
  '....KrrrrrRK....',
  '.....KrrrRK.....',
  '......KrRK......',
  '.......KK.......',
  '................',
  '................',
  '................',
];

const HEART_EMPTY = recolor(HEART_FULL, { K: '5', w: '4', h: '3', r: '2', R: '2' });

const DASH_PIP = [
  ...blank().slice(0, 3),
  '.......KK.......',
  '......KnnK......',
  '.....KnnuuK.....',
  '....KnnuuuuK....',
  '...KnnuuuuUUK...',
  '...KuuuuuuUUK...',
  '....KuuuuUUK....',
  '.....KuuUUK.....',
  '......KUUK......',
  '.......KK.......',
  ...blank().slice(0, 3),
];

const STAR = [
  '................',
  '.......KK.......',
  '......KYYK......',
  '......KYgK......',
  '.....KYggGK.....',
  'KKKKKKYgggKKKKKK',
  'KYYYYYggggggggGK',
  '.KYggggggggggGK.',
  '..KKgggggggGKK..',
  '...KggggggggK...',
  '...KgggGGgggK...',
  '..KgggGKKGgggK..',
  '..KggGK..KGggK..',
  '.KgGGK....KGGgK.',
  '.KKKK......KKKK.',
  '................',
];

const STAR_EMPTY = recolor(STAR, { K: '5', Y: '4', g: '2', G: '2' });

const RELIC_FEATHERBOOTS = [
  '................',
  '.KKK............',
  'KhhaKK..........',
  '.KhhaaKKKKKKK...',
  '..KhhhaKgYggGK..',
  '.KhhhaaKGbbbbK..',
  '..KKhhaKGbbbbK..',
  '.KhhhaaKGbbbbK..',
  '..KKhaaKGbbbbK..',
  '....KKKKGbbbbKK.',
  '.......KGbbbbbbK',
  '.......KGbbbbbbK',
  '.......KgGGGGGGK',
  '.......KKKKKKKKK',
  '................',
  '................',
];

const RELIC_IRONHEART = overlay(recolor(HEART_FULL, { w: 'a', h: 'a', r: '8', R: '6' }), [
  '.OO.',
  'OooO',
  'OoYo',
  '.Oo.',
], 6, 5);

// ---------- assemble ----------

const raw = {
  ...Object.assign({}, ...Object.entries(SKINS).map(([s, m]) => heroFrames(s, m))),

  slime_idle0: SLIME_IDLE0,
  slime_idle1: SLIME_IDLE1,
  slime_squash: SLIME_SQUASH,
  slime_hit: flash(SLIME_IDLE0),

  archer_idle: ARCHER_IDLE,
  archer_aim_h: ARCHER_AIM_H,
  archer_aim_v: ARCHER_AIM_V,
  archer_fire: ARCHER_FIRE,
  archer_hit: flash(ARCHER_IDLE),

  brute_idle: BRUTE_IDLE,
  brute_windup: BRUTE_WINDUP,
  brute_strike: BRUTE_STRIKE,
  brute_hit: flash(BRUTE_IDLE),

  gargoyle_idle: GARGOYLE_IDLE,
  gargoyle_glow: GARGOYLE_GLOW,

  floor0: FLOOR[0], floor1: FLOOR[1], floor2: FLOOR[2], floor3: FLOOR[3],
  wall0: WALL[0], wall1: WALL[1], wall2: WALL[2],
  wall_top: WALL_TOP,
  pit: PIT,
  pit_edge: PIT_EDGE,
  spikes_down: SPIKES_DOWN,
  spikes_rattle: SPIKES_RATTLE,
  spikes_up: SPIKES_UP,
  crumble0: CRUMBLE0,
  crumble1: CRUMBLE1,
  plate_up: PLATE_UP,
  plate_down: PLATE_DOWN,
  gate_closed: GATE_CLOSED,
  gate_open: GATE_OPEN,
  chest_closed: CHEST_CLOSED,
  chest_open: CHEST_OPEN,
  exit_closed: EXIT_CLOSED,
  exit_open: EXIT_OPEN,
  start: START,
  torch0: TORCH[0], torch1: TORCH[1], torch2: TORCH[2],

  arrow_h: ARROW_H,
  arrow_v: rotateCW(ARROW_H),
  fireball0: FIREBALL0,
  fireball1: FIREBALL1,
  dust0: DUST[0], dust1: DUST[1], dust2: DUST[2],
  spark0: SPARK[0], spark1: SPARK[1], spark2: SPARK[2],
  aim_dot: AIM_DOT,
  target_glow: TARGET_GLOW,

  heart_full: HEART_FULL,
  heart_empty: HEART_EMPTY,
  dash_pip: DASH_PIP,
  star: STAR,
  star_empty: STAR_EMPTY,
  relic_featherboots: RELIC_FEATHERBOOTS,
  relic_ironheart: RELIC_IRONHEART,
};

export const SPRITES = Object.fromEntries(
  Object.entries(raw).map(([name, rows]) => {
    check(name, rows);
    for (const row of rows) {
      for (const ch of row) {
        if (ch !== TRANSPARENT && !(ch in PALETTE)) throw new Error(`${name}: unknown palette key '${ch}'`);
      }
    }
    return [name, rows];
  }),
);

export const ANIMS = {
  ...Object.fromEntries(
    Object.keys(SKINS).flatMap((s) => [
      [`hero_${s}_idle`, [`hero_${s}_idle0`, `hero_${s}_idle1`]],
      [`hero_${s}_step`, [`hero_${s}_step0`, `hero_${s}_step1`]],
    ]),
  ),
  slime_idle: ['slime_idle0', 'slime_idle1'],
  torch: ['torch0', 'torch1', 'torch2'],
  fireball: ['fireball0', 'fireball1'],
  dust: ['dust0', 'dust1', 'dust2'],
  spark: ['spark0', 'spark1', 'spark2'],
};
