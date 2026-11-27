import { describe, expect, it } from 'vitest';
import { trapCues, TRAP_VOICES, type TrapCue, type TrapVoice } from './traps';
import { AudioEngine, type Manifest } from './audio';
import { ROOMS } from '../game/rooms';
import { SimGame, T, type Mon, type Snapshot } from '../game/simbridge';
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
  it('spike rattle and rise: one shaker and one hat a tick, however many spikes move', async () => {
    // Spike Waltz: every tick a dozen or more spike tiles rattle and a dozen rise.
    const ticks = await proofTicks('waltz');
    const w = width('waltz');
    for (const [beat, [prev, snap]] of ticks) {
      let rattling = 0;
      let rising = 0;
      for (let i = 0; i < snap.tiles.length; i++) {
        if (snap.tiles[i] !== T.Spikes) continue;
        const p = (((snap.beat - 1 + (i % w) + Math.floor(i / w)) % 4) + 4) % 4;
        if (p === 1) rattling++;
        if (p === 2) rising++;
      }
      expect(rattling, `beat ${beat}`).toBeGreaterThan(1);
      expect(rising, `beat ${beat}`).toBeGreaterThan(1);
      const cues = trapCues(prev, snap, w);
      expect(voices(cues), `beat ${beat}`).toEqual(['hat', 'shaker']);
    }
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

interface Fake {
  ctx: AudioContext;
  starts: number[];
}

/** A stand-in AudioContext that records every source start time. */
function fakeContext(state: AudioContextState, currentTime = 10): Fake {
  const starts: number[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
  });
  const node = <X extends object>(x: X) => ({ ...x, connect: (n: unknown) => n, disconnect() {} });
  const source = () => node({ start: (t = 0) => starts.push(t), stop() {} });
  const ctx = {
    state,
    currentTime,
    sampleRate: 48000,
    destination: {},
    createGain: () => node({ gain: param() }),
    createBiquadFilter: () => node({ type: 'lowpass', frequency: param(), Q: param() }),
    createOscillator: () => ({ ...source(), type: 'sine', frequency: param() }),
    createBufferSource: () => ({ ...source(), buffer: null }),
    createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
  };
  return { ctx: ctx as unknown as AudioContext, starts };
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
