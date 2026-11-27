import { describe, expect, it } from 'vitest';
import { AHEAD_VOICES, arrowNext, arrowNow, nextCues, trapCues, TRAP_VOICES, type TrapCue, type TrapVoice } from './traps';
import { AudioEngine, sfxFiles, SFX, type Manifest } from './audio';
import { ROOMS } from '../game/rooms';
import { EV, KIND, SimGame, T, type Mon, type Snapshot } from '../game/simbridge';
import { loadNodeSim } from '../test/nodesim';

const room = (slug: string) => ROOMS.find((r) => r.slug === slug)!;
const width = (slug: string) => room(slug).grid.indexOf('\n');

/** Every (prev, snap) pair of a room's proof run on the real sim, by the snapshot's beat. */
async function proofTicks(slug: string): Promise<Map<number, [Snapshot, Snapshot]>> {
  const r = room(slug);
  const g = new SimGame(await loadNodeSim(), r, 0);
  const out = new Map<number, [Snapshot, Snapshot]>();
  let prev = g.initial;
  for (const ch of r.proof) {
    const snap = g.step(Number(ch));
    out.set(snap.beat, [prev, snap]);
    prev = snap;
  }
  g.free();
  return out;
}

async function cuesAt(slug: string, beat: number): Promise<TrapCue[]> {
  const [prev, snap] = (await proofTicks(slug)).get(beat)!;
  return trapCues(prev, snap, width(slug));
}

const voices = (cues: readonly TrapCue[]) => cues.map((c) => c.voice).sort();

describe('trapCues on the launch rooms', () => {
  it('spike rattle and rise: one hat a tick however many spikes rise, the shaker only for spikes within 2 tiles', async () => {
    // Spike Waltz: every tick a dozen or more spike tiles rattle and a dozen rise.
    const ticks = await proofTicks('waltz');
    const w = width('waltz');
    let shakers = 0;
    let quiet = 0;
    for (const [beat, [prev, snap]] of ticks) {
      let rattling = 0;
      let rattlingNear = 0;
      let rising = 0;
      for (let i = 0; i < snap.tiles.length; i++) {
        if (snap.tiles[i] !== T.Spikes) continue;
        const x = i % w;
        const y = Math.floor(i / w);
        const p = (((snap.beat - 1 + x + y) % 4) + 4) % 4;
        if (p === 1) rattling++;
        if (p === 1 && Math.abs(x - snap.hx) + Math.abs(y - snap.hy) <= 2) rattlingNear++;
        if (p === 2) rising++;
      }
      expect(rattling, `beat ${beat}`).toBeGreaterThan(1);
      expect(rising, `beat ${beat}`).toBeGreaterThan(1);
      const cues = trapCues(prev, snap, w);
      expect(voices(cues), `beat ${beat}`).toEqual(rattlingNear > 0 ? ['hat', 'shaker'] : ['hat']);
      if (rattlingNear > 0) shakers++;
      else quiet++;
    }
    // Spike Waltz is spikes wall to wall: a 2-tile reach always holds a rattling one.
    expect(shakers).toBe(ticks.size);
    expect(quiet).toBe(0);
  });

  it('the shaker reaches 2 tiles, no further', () => {
    // A rattling spike (snap beat 3, x 3: (3 - 1 + 3) % 4 === 1) at distance 2, then 3.
    const w = 8;
    const tiles = row(w, [3]);
    expect(voices(trapCues(mk({ beat: 2, hx: 1, hy: 0, tiles }), mk({ beat: 3, hx: 1, hy: 0, tiles }), w))).toEqual(['shaker']);
    expect(trapCues(mk({ beat: 2, hx: 0, hy: 0, tiles }), mk({ beat: 3, hx: 0, hy: 0, tiles }), w)).toEqual([]);
  });

  it('spike rattle then rise: a tile rattling on one tick sounds the hat on the next', () => {
    // One spike at (3, 0), hero beside it. (snap beat - 1 + 3) % 4: 1 rattles, 2 rises, 3 stays up, 0 down.
    const w = 6;
    const tiles = row(w, [3]);
    const at = (beat: number) => mk({ beat, hx: 2, hy: 0, tiles });
    expect(voices(trapCues(at(2), at(3), w))).toEqual(['shaker']);
    expect(voices(trapCues(at(3), at(4), w))).toEqual(['hat']);
    expect(trapCues(at(4), at(5), w)).toEqual([]); // still up: no second hat
    expect(trapCues(at(5), at(6), w)).toEqual([]); // down
  });

  it('a winning step gives no snare or arrow from a projectile that never moved', async () => {
    // The Crumbling Bridge is won on beat 29; the fireball spawned on 28 still sits on the gargoyle.
    const [prev, snap] = (await proofTicks('bridge')).get(29)!;
    expect(snap.won).toBe(true);
    expect(snap.projs.some((p) => p.fire && p.x === 6 && p.y === 1)).toBe(true);
    expect(voices(trapCues(prev, snap, width('bridge')))).not.toContain('snare');
    expect(arrowNow({ ...snap, projs: [{ x: 6, y: 1, dx: 0, dy: 1, fire: false }] })).toBe(false);
  });

  it('a monster walking onto an arrow tile is not a release (no Fire event)', async () => {
    const [, snap] = (await proofTicks('bridge')).get(5)!;
    const arrow = { x: 6, y: 1, dx: 0, dy: 1, fire: false };
    const withMon = { ...snap, won: false, ev: snap.ev & ~EV.Fire, projs: [arrow], mons: [{ ...snap.mons[0]!, alive: true, x: 6, y: 1 }] };
    expect(arrowNow(withMon)).toBe(false);
    expect(arrowNow({ ...withMon, ev: withMon.ev | EV.Fire })).toBe(true);
  });

  it('gargoyle glow and fire: rim the tick before it fires, snare when it fires', async () => {
    // The Crumbling Bridge: the gargoyle (6, 1), phase 1, glows after beat 3 and fires on beat 4.
    const glow = await cuesAt('bridge', 3);
    const fire = await cuesAt('bridge', 4);
    expect(voices(glow)).toContain('rim');
    expect(voices(glow)).not.toContain('snare');
    expect(voices(fire)).toContain('snare');
    expect(voices(fire)).not.toContain('rim');
    // And again four beats on.
    expect(voices(await cuesAt('bridge', 7))).toContain('rim');
    expect(voices(await cuesAt('bridge', 8))).toContain('snare');
    expect(voices(await cuesAt('bridge', 5))).not.toContain('snare');
  });

  it('archer aim: a click on the tick the aim turns on, nothing while it keeps aiming', async () => {
    // Archers Gallery: both archers start aiming after beat 3, keep aiming on 4, release on 5.
    const on = await cuesAt('gallery', 3);
    expect(on.filter((c) => c.voice === 'click')).toHaveLength(1);
    expect(voices(await cuesAt('gallery', 4))).not.toContain('click');
    expect(voices(await cuesAt('gallery', 5))).not.toContain('click');
    expect(voices(await cuesAt('gallery', 8))).toContain('click');
  });

  it('brute windup and strike: tom roll as the windup starts, tom on the strike', async () => {
    // Brutes Gate: the brute winds up after beat 9 (wind 2), holds on 10, strikes on 11.
    expect(voices(await cuesAt('gate', 9))).toContain('tomroll');
    const hold = voices(await cuesAt('gate', 10));
    expect(hold).not.toContain('tomroll');
    expect(hold).not.toContain('tom');
    const strike = voices(await cuesAt('gate', 11));
    expect(strike).toContain('tom');
    expect(strike).not.toContain('tomroll');
  });

  it('slime acts: a blip on the ticks a live slime acted, none between or once it is dead', async () => {
    // Cellar Door: the slime (phase 0) acts on even sim beats, so after beats 1, 3, 5, 7; it dies on 9.
    for (const b of [1, 3, 5, 7]) expect(voices(await cuesAt('cellar', b)), `beat ${b}`).toEqual(['blip']);
    for (const b of [2, 4, 6, 8]) expect(await cuesAt('cellar', b), `beat ${b}`).toEqual([]);
    for (const b of [9, 11, 13]) expect(await cuesAt('cellar', b), `beat ${b}`).toEqual([]);
  });

  it('gives at most one cue per voice on every tick of every launch room', async () => {
    for (const r of ROOMS) {
      for (const [beat, [prev, snap]] of await proofTicks(r.slug)) {
        const v = trapCues(prev, snap, width(r.slug)).map((c) => c.voice);
        expect(new Set(v).size, `${r.slug} beat ${beat}`).toBe(v.length);
      }
    }
  });
});

describe('nextCues and arrowNext: the next tick, known a tick ahead', () => {
  it('names the beat-bound voices the next step gives, on every tick of every launch room', async () => {
    // The prediction from snapshot b, with the hero where b+1 puts him (the
    // hero's next move is the only thing it cannot know), against what b+1 gave.
    let checked = 0;
    for (const r of ROOMS) {
      const w = width(r.slug);
      for (const [beat, [prev, snap]] of await proofTicks(r.slug)) {
        const truth = voices(trapCues(prev, snap, w).filter((c) => AHEAD_VOICES.has(c.voice)));
        const told = voices(nextCues({ ...prev, hx: snap.hx, hy: snap.hy }, w));
        expect(told.every((v) => AHEAD_VOICES.has(v)), `${r.slug} beat ${beat}`).toBe(true);
        // Accepted: a monster killed (or a room won) on b+1 still gives its predicted cue.
        if (snap.won || snap.ev & EV.Kill) {
          expect(told, `${r.slug} beat ${beat}`).toEqual(expect.arrayContaining(truth));
          expect(arrowNext(prev) || !arrowNow(snap), `${r.slug} beat ${beat}`).toBe(true);
        } else {
          expect(told, `${r.slug} beat ${beat}`).toEqual(truth);
          expect(arrowNext(prev), `${r.slug} beat ${beat}`).toBe(arrowNow(snap));
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('knows the gargoyle and the arrows a tick early', async () => {
    const bridge = await proofTicks('bridge');
    const w = width('bridge');
    // After beat 3 the gargoyle glows: it fires on 4 (snare) and glows again after 7 (rim).
    expect(voices(nextCues(bridge.get(3)![1], w))).toContain('snare');
    expect(voices(nextCues(bridge.get(6)![1], w))).toContain('rim');
    expect(voices(nextCues(bridge.get(4)![1], w))).not.toContain('snare');
    const gallery = await proofTicks('gallery');
    // Aiming from beat 3 (wind 2), wind 1 after 4: the arrows leave on 5.
    expect(arrowNext(gallery.get(3)![1])).toBe(false);
    expect(arrowNext(gallery.get(4)![1])).toBe(true);
    expect(arrowNow(gallery.get(5)![1])).toBe(true);
    expect(arrowNext(gallery.get(5)![1])).toBe(false);
  });

  it('arrowNext leaves an archer the hero can reach next tick to the tick itself', () => {
    const tiles = row(12, []);
    const archer = { k: KIND.Archer, x: 8, y: 0, hp: 1, alive: true, facing: 3, phase: 0, wind: 1, aim: true, cd: 0 } as Mon;
    const at = (hx: number) => mk({ beat: 4, hx, hy: 0, tiles, mons: [archer] });
    expect(arrowNext(at(0))).toBe(true); // 8 away
    expect(arrowNext(at(5))).toBe(true); // 3 away: out of a dash's reach
    expect(arrowNext(at(6))).toBe(false); // 2 away: a dash reaches it
    expect(arrowNext(at(7))).toBe(false);
    expect(arrowNext({ ...at(0), mons: [{ ...archer, wind: 2 }] })).toBe(false);
    expect(arrowNext({ ...at(0), mons: [{ ...archer, aim: false }] })).toBe(false);
    expect(arrowNext({ ...at(0), mons: [{ ...archer, alive: false }] })).toBe(false);
    // Manhattan, not along the row.
    expect(arrowNext({ ...at(7), hy: 3 })).toBe(true);
  });

  it('gains by the hero of the snapshot it is given', () => {
    // A spike at (3, 0) rises on the step after snap beat 3.
    const w = 8;
    const tiles = row(w, [3]);
    const hat = nextCues(mk({ beat: 3, hx: 0, hy: 0, tiles }), w).find((c) => c.voice === 'hat')!;
    expect(hat.gain).toBeCloseTo(1 - 3 / 12);
  });
});

describe('trapCues gain', () => {
  it('nearest sets the gain: spikes at distance 2 and 10 give one hat at 1 - 2/12', () => {
    // Spikes rising on one tick share (x + y) % 4, so their distances to the hero share parity.
    const w = 14;
    const tiles = row(w, [2, 10]);
    const prev = mk({ beat: 0, hx: 0, hy: 0, tiles });
    const snap = mk({ beat: 1, hx: 0, hy: 0, tiles });
    const hats = trapCues(prev, snap, w).filter((c) => c.voice === 'hat');
    expect(hats).toHaveLength(1);
    expect(hats[0]!.gain).toBeCloseTo(1 - 2 / 12);
  });

  it('falls with distance and floors at 0.15', () => {
    const w = 20;
    const far = (x: number) => {
      const tiles = row(w, [x]);
      // (beat - 1 + x) % 4 === 2 on the snapshot: x rises.
      const beat = (((3 - x) % 4) + 4) % 4;
      return trapCues(mk({ beat: beat - 1, hx: 0, hy: 0, tiles }), mk({ beat, hx: 0, hy: 0, tiles }), w)[0]!;
    };
    expect(far(10).gain).toBeCloseTo(1 - 10 / 12);
    expect(far(14).gain).toBeCloseTo(0.15);
    expect(far(0).gain).toBeCloseTo(1);
  });

  it('is pure: the snapshots are not changed', () => {
    const w = 6;
    const tiles = row(w, [3]);
    const prev = mk({ beat: 0, hx: 2, hy: 0, tiles });
    const snap = mk({ beat: 1, hx: 2, hy: 0, tiles });
    const before = JSON.stringify([prev, snap, [...tiles]]);
    trapCues(prev, snap, w);
    trapCues(prev, snap, w);
    expect(JSON.stringify([prev, snap, [...tiles]])).toBe(before);
  });
});

// ----- Audio.trapAt with a fake context -----

const manifest: Manifest = { bpm: 94, music: { file: 'm.mp3', loopStart: 0, loopEnd: 1, gain: 0.5 }, sfx: {} };

interface FakeSource {
  at: number;
  stops: number[];
  cut: boolean;
}

interface Fake {
  ctx: AudioContext & { currentTime: number };
  starts: number[];
  sources: FakeSource[];
  nodes: { kind: string; out: unknown[]; [k: string]: unknown }[];
}

/** A stand-in AudioContext that records every node, connection, start, stop and cut. */
function fakeContext(state: AudioContextState, currentTime = 10): Fake {
  const starts: number[] = [];
  const sources: FakeSource[] = [];
  const nodes: Fake['nodes'] = [];
  const param = (value = 0) => ({
    value,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
  });
  const node = <X extends object>(kind: string, x: X) => {
    const n = {
      kind,
      out: [] as unknown[],
      ...x,
      connect(to: unknown) {
        n.out.push(to);
        return to;
      },
      disconnect() {
        n.out = [];
      },
    };
    nodes.push(n);
    return n;
  };
  const source = (kind: string, x: object) => {
    const rec: FakeSource = { at: NaN, stops: [], cut: false };
    const n = node(kind, {
      ...x,
      start: (t = 0) => {
        rec.at = t;
        starts.push(t);
        sources.push(rec);
      },
      stop: (t = 0) => rec.stops.push(t),
    });
    const disconnect = n.disconnect;
    n.disconnect = () => {
      rec.cut = true;
      disconnect();
    };
    return n;
  };
  const ctx = {
    state,
    currentTime,
    sampleRate: 48000,
    destination: { kind: 'destination' },
    createGain: () => node('gain', { gain: param(1) }),
    createDynamicsCompressor: () =>
      node('compressor', { threshold: param(-24), knee: param(30), ratio: param(12), attack: param(0.003), release: param(0.25) }),
    createBiquadFilter: () => node('filter', { type: 'lowpass', frequency: param(), Q: param() }),
    createOscillator: () => source('osc', { type: 'sine', frequency: param() }),
    createBufferSource: () => source('buffer', { buffer: null }),
    createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
  };
  return { ctx: ctx as unknown as Fake['ctx'], starts, sources, nodes };
}

const ALL: TrapCue[] = TRAP_VOICES.map((voice: TrapVoice) => ({ voice, gain: 1 }));

describe('Audio.trapAt', () => {
  it('schedules every voice at the cue time on a running context', () => {
    const f = fakeContext('running');
    const a = AudioEngine.create(manifest, f.ctx);
    a.muted = false;
    a.trapAt(ALL, 10_250);
    expect(f.starts.length).toBeGreaterThanOrEqual(ALL.length);
    // The tom roll's later strokes start after the cue time; nothing starts before it.
    expect(Math.min(...f.starts)).toBeCloseTo(10.25);
    expect(Math.max(...f.starts)).toBeLessThan(10.25 + 0.16);
  });

  it('plays a cue whose time has passed now, never in the past', () => {
    const f = fakeContext('running', 10);
    const a = AudioEngine.create(manifest, f.ctx);
    a.muted = false;
    a.trapAt([{ voice: 'hat', gain: 1 }], 9_000);
    expect(f.starts).toEqual([10]);
  });

  it('muted or no context schedules nothing', () => {
    const muted = fakeContext('running');
    const a = AudioEngine.create(manifest, muted.ctx);
    a.muted = false;
    a.toggleMute();
    expect(a.muted).toBe(true);
    expect(() => a.trapAt(ALL, 10_250)).not.toThrow();
    expect(muted.starts).toEqual([]);

    // Before the first key the context is created but suspended.
    const suspended = fakeContext('suspended');
    const b = AudioEngine.create(manifest, suspended.ctx);
    b.muted = false;
    expect(() => b.trapAt(ALL, 10_250)).not.toThrow();
    expect(suspended.starts).toEqual([]);

    // No Web Audio at all.
    const none = AudioEngine.create(manifest, null);
    none.muted = false;
    expect(() => none.trapAt(ALL, 10_250)).not.toThrow();
  });

  it('does not stack one voice twice on the same instant (catch-up beats clamped to now)', () => {
    const f = fakeContext('running', 10);
    const a = AudioEngine.create(manifest, f.ctx);
    a.muted = false;
    a.trapAt([{ voice: 'hat', gain: 1 }], 9_700);
    a.trapAt([{ voice: 'hat', gain: 1 }, { voice: 'shaker', gain: 1 }], 9_860);
    expect(f.starts).toEqual([10, 10]); // one hat, one shaker
  });

  it('cancelAhead silences what is scheduled ahead, not what already started', () => {
    const f = fakeContext('running', 10);
    const a = AudioEngine.create(manifest, f.ctx);
    a.muted = false;
    a.trapAt([{ voice: 'shaker', gain: 1 }], 0); // now
    a.trapAt([{ voice: 'hat', gain: 1 }, { voice: 'snare', gain: 1 }], 10_160); // a tick ahead
    const now = f.sources.filter((s) => s.at === 10);
    const ahead = f.sources.filter((s) => s.at > 10);
    expect(now).toHaveLength(1);
    expect(ahead.length).toBeGreaterThanOrEqual(2);
    a.cancelAhead();
    for (const s of ahead) expect(s.cut).toBe(true);
    for (const s of now) expect(s.cut).toBe(false);
    // Cancelled, the same voice at the same time can be scheduled again.
    const before = f.sources.length;
    a.trapAt([{ voice: 'hat', gain: 1 }], 10_160);
    expect(f.sources.length).toBe(before + 1);
    expect(f.sources.at(-1)!.at).toBeCloseTo(10.16);
    // Once its time has come, a cue is no longer ahead: cancelAhead leaves it.
    f.ctx.currentTime = 10.2;
    a.cancelAhead();
    expect(f.sources.at(-1)!.cut).toBe(false);
  });

  it('sfxAt schedules a sound effect ahead, and cancelAhead stops it', () => {
    const f = fakeContext('running', 10);
    const m: Manifest = { ...manifest, sfx: { arrow: { file: 'arrow.mp3', gain: 0.7 } } };
    const a = AudioEngine.create(m, f.ctx);
    (a as unknown as { buffers: Map<string, unknown> }).buffers.set('arrow.mp3', {});
    a.sfxAt('arrow', 10_160);
    expect(f.sources.map((s) => s.at)).toEqual([10.16]);
    a.sfxAt('arrow', 5_000);
    expect(f.sources.at(-1)!.at).toBe(10); // a passed time plays now
    a.cancelAhead();
    expect(f.sources[0]!.cut).toBe(true);
    expect(f.sources[1]!.cut).toBe(false);
  });

  it('reports the context clock in ms', () => {
    const f = fakeContext('running', 12.5);
    expect(AudioEngine.create(manifest, f.ctx).nowMs).toBe(12_500);
    expect(AudioEngine.create(manifest, null).nowMs).toBe(0);
  });
});

describe('the master bus', () => {
  it('runs through a limiter, trimmed back by its makeup gain, into the speakers', () => {
    const f = fakeContext('running');
    AudioEngine.create(manifest, f.ctx);
    const lim = f.nodes.find((n) => n.kind === 'compressor')!;
    expect(lim).toBeDefined();
    const threshold = (lim.threshold as { value: number }).value;
    const ratio = (lim.ratio as { value: number }).value;
    expect(threshold).toBeLessThanOrEqual(-3);
    expect(ratio).toBe(20);
    expect((lim.knee as { value: number }).value).toBe(0);
    expect((lim.attack as { value: number }).value).toBeLessThanOrEqual(0.002);
    // The compressor's fixed makeup gain (Web Audio spec) is taken back out, so
    // everything under the threshold plays at the level it had without it.
    const [trim] = lim.out as { kind: string; gain: { value: number }; out: unknown[] }[];
    expect(trim!.kind).toBe('gain');
    const makeupDb = -0.6 * threshold * (1 - 1 / ratio);
    expect(20 * Math.log10(trim!.gain.value)).toBeCloseTo(-makeupDb, 5);
    expect(trim!.out).toEqual([f.ctx.destination]);
    // Nothing else reaches the speakers.
    expect(f.nodes.filter((n) => n.out.includes(f.ctx.destination))).toEqual([trim]);
  });
});

describe('sfxFiles', () => {
  it('downloads only the sounds the game plays', () => {
    const m: Manifest = {
      ...manifest,
      sfx: {
        step: { file: 'step.mp3', gain: 1 },
        arrow: { file: 'arrow.mp3', gain: 1 },
        spike_rattle: { file: 'spike_rattle.mp3', gain: 1 },
        fireball: { file: 'fireball.mp3', gain: 1 },
      },
    };
    expect(sfxFiles(m).sort()).toEqual(['arrow.mp3', 'step.mp3']);
    expect(SFX).not.toContain('spike_rattle');
    expect(SFX).not.toContain('fireball');
  });
});

// ----- synthetic snapshots -----

/** A one-row room of floor with spikes at xs. */
function row(w: number, xs: number[]): Uint8Array {
  const t = new Uint8Array(w).fill(T.Floor);
  for (const x of xs) t[x] = T.Spikes;
  return t;
}

function mk(o: { beat: number; hx: number; hy: number; tiles: Uint8Array; mons?: Mon[] }): Snapshot {
  return {
    beat: o.beat,
    hx: o.hx,
    hy: o.hy,
    hp: 3,
    maxHp: 3,
    inv: 0,
    dashCd: 0,
    dashMax: 3,
    won: false,
    dead: false,
    ev: 0,
    damage: 0,
    kills: 0,
    chest: false,
    mons: o.mons ?? [],
    projs: [],
    tiles: o.tiles,
  };
}
