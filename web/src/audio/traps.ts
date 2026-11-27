// Trap voices: every trap in the room sounds as percussion on the music's grid,
// so a room can be read by ear. trapCues reads the two snapshots around one
// tick and names at most one voice per trap kind. The beat-bound voices (spikes,
// gargoyles, slimes) and the arrow release are known a tick early from one
// snapshot (nextCues, arrowNext), so they can be scheduled on the tick's heard
// time; the rest follow the hero and sound when they happen. TrapKit
// synthesizes the voices with Web Audio (no files), tuned to the loop's key,
// E-flat minor.

import { EV, KIND, T, type Mon, type Snapshot } from '../game/simbridge';
import { actsNext, spikeState } from '../render/scene';

/** The most tiles the hero covers in one step (a dash). */
const DASH_REACH = 2;

export type TrapVoice = 'shaker' | 'hat' | 'rim' | 'snare' | 'click' | 'tomroll' | 'tom' | 'blip';

/** Every voice, in the order trapCues lists them. */
export const TRAP_VOICES: readonly TrapVoice[] = ['shaker', 'hat', 'rim', 'snare', 'click', 'tomroll', 'tom', 'blip'];

/** Voices that follow the beat, not the hero: nextCues knows them a tick ahead. */
export const AHEAD_VOICES: ReadonlySet<TrapVoice> = new Set<TrapVoice>(['shaker', 'hat', 'rim', 'snare', 'blip']);

export interface TrapCue {
  voice: TrapVoice;
  /** 0.15..1, from the hero's distance to the nearest trap giving this voice. */
  gain: number;
}

/** Tiles (Manhattan) over which a voice fades to its floor. */
const FADE_TILES = 12;
const MIN_GAIN = 0.15;
/** The rattle shaker sounds only for spikes this close to the hero (the glide build rattled for adjacent ones). */
export const SHAKER_TILES = 2;

/** Nearest distance per voice from the hero at (hx, hy); cues() turns it into gains. */
class Near {
  private d = new Map<TrapVoice, number>();
  constructor(
    private readonly hx: number,
    private readonly hy: number,
  ) {}

  hear(v: TrapVoice, x: number, y: number): void {
    const d = Math.abs(x - this.hx) + Math.abs(y - this.hy);
    if (v === 'shaker' && d > SHAKER_TILES) return;
    const was = this.d.get(v);
    if (was === undefined || d < was) this.d.set(v, d);
  }

  cues(): TrapCue[] {
    const out: TrapCue[] = [];
    for (const voice of TRAP_VOICES) {
      const d = this.d.get(voice);
      if (d !== undefined) out.push({ voice, gain: Math.max(MIN_GAIN, 1 - d / FADE_TILES) });
    }
    return out;
  }
}

/** The spike voices of the step that ends at sim beat `after` (snapshot beat): rattle shaker, rise hat. */
function spikes(near: Near, tiles: Uint8Array, w: number, after: number): void {
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] !== T.Spikes) continue;
    const x = i % w;
    const y = (i - x) / w;
    const now = spikeState(after, x, y);
    if (now === 'rattle') near.hear('shaker', x, y);
    else if (now === 'up' && spikeState(after - 1, x, y) === 'rattle') near.hear('hat', x, y);
  }
}

/**
 * The trap voices one tick gave: prev is the snapshot before the step, snap
 * the one after it (snap ran sim beat prev.beat). At most one cue per voice;
 * the nearest trap giving a voice sets its gain. w is the room width.
 *
 * - spikes: a tile showing its rattle frame within SHAKER_TILES of the hero
 *   gives the shaker, any tile rising (rattle before, up now) the hat;
 * - gargoyles: glowing (fires on the next step) gives the rim, a fireball
 *   leaving it this step the snare;
 * - archers: the aim turning on gives the click (the release is the arrow sfx);
 * - brutes: the windup starting gives the tom roll, the strike the tom;
 * - slimes: acting on this step gives the blip.
 */
export function trapCues(prev: Snapshot, snap: Snapshot, w: number): TrapCue[] {
  const near = new Near(snap.hx, snap.hy);
  spikes(near, snap.tiles, w, snap.beat);
  // Monsters keep their index across snapshots (spawn order).
  for (let i = 0; i < snap.mons.length; i++) {
    const m = snap.mons[i]!;
    const pm = prev.mons[i];
    if (!m.alive || !pm) continue;
    switch (m.k) {
      case KIND.Gargoyle:
        if (actsNext(m, snap.beat)) near.hear('rim', m.x, m.y);
        // Projectiles are swap-removed: find the fresh one by place, not index.
        // A winning step ends before projectiles and monsters move: the last one is stale.
        if (!snap.won && snap.projs.some((p) => p.fire && p.x === m.x && p.y === m.y)) near.hear('snare', m.x, m.y);
        break;
      case KIND.Archer:
        if (m.aim && !pm.aim) near.hear('click', m.x, m.y);
        break;
      case KIND.Brute:
        if (m.wind > 0 && pm.wind === 0) near.hear('tomroll', m.x, m.y);
        else if (m.wind === 0 && pm.wind > 0) near.hear('tom', m.x, m.y);
        break;
      case KIND.Slime:
        // A winning step ends before the monsters move.
        if (!snap.won && actsNext(m, prev.beat)) near.hear('blip', m.x, m.y);
        break;
    }
  }
  return near.cues();
}

/**
 * The beat-bound voices (AHEAD_VOICES) the step after snap will give, known
 * from snap alone: the spikes' cycle, a gargoyle firing on its phase and
 * glowing the beat before, a slime acting on its phase. Distances are from
 * snap's hero (where he will stand is not known yet). A monster killed on that
 * step, or a winning step, still gives its cue here.
 */
export function nextCues(snap: Snapshot, w: number): TrapCue[] {
  const near = new Near(snap.hx, snap.hy);
  spikes(near, snap.tiles, w, snap.beat + 1);
  for (const m of snap.mons) {
    if (!m.alive) continue;
    if (m.k === KIND.Gargoyle) {
      if (actsNext(m, snap.beat)) near.hear('snare', m.x, m.y);
      if (actsNext(m, snap.beat + 1)) near.hear('rim', m.x, m.y);
    } else if (m.k === KIND.Slime && actsNext(m, snap.beat)) {
      near.hear('blip', m.x, m.y);
    }
  }
  return near.cues();
}

/**
 * An archer looses an arrow on the step after snap: aiming with one beat of
 * windup left. Only archers the hero cannot reach on that step are named (a
 * dash covers 2 tiles): he may kill a closer one on its release tick, and then
 * no arrow flies, so arrowNow sounds that one on the tick itself.
 */
export function arrowNext(snap: Snapshot): boolean {
  return snap.mons.some(
    (m: Mon) => m.alive && m.k === KIND.Archer && m.aim && m.wind === 1 && Math.abs(m.x - snap.hx) + Math.abs(m.y - snap.hy) > DASH_REACH,
  );
}

/**
 * An arrow left an archer on the step that gave snap: a fresh arrow still on a
 * live monster's tile (not on a winning step, which ends before anything moves).
 */
export function arrowNow(snap: Snapshot): boolean {
  return !snap.won && (snap.ev & EV.Fire) !== 0 && snap.projs.some((p) => !p.fire && snap.mons.some((m) => m.alive && m.x === p.x && m.y === p.y));
}

// ----- the kit -----

/** Pitches in E-flat minor (the loop's key: Eb bass, Eb-Gb-Ab-Bb-Db melody). */
const HZ = { Bb2: 116.54, Eb3: 155.56, Gb3: 185.0, Eb4: 311.13, Bb3: 233.08 } as const;

/**
 * A small synthesized drum kit: short envelopes over shared white noise
 * (shaker, hat, rim, snare, click) or a tuned oscillator (tom roll, tom,
 * blip). play() schedules one hit; every node stops itself.
 */
export class TrapKit {
  private readonly noise: AudioBuffer;

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly out: AudioNode,
  ) {
    const n = Math.round(ctx.sampleRate * 0.5);
    this.noise = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    // A fixed seed keeps every hit of a voice the same.
    let s = 0x2545f491;
    for (let i = 0; i < n; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      d[i] = ((s >>> 0) / 0xffffffff) * 2 - 1;
    }
  }

  /** Schedules voice at context time atS, scaled by gain (0..1). Returns its sources, so a caller can cancel them. */
  play(voice: TrapVoice, gain: number, atS: number): AudioScheduledSourceNode[] {
    const g = Math.max(0, Math.min(1, gain));
    const t = atS;
    switch (voice) {
      case 'shaker': // soft, slightly swelling high noise: the spike rattle
        return [this.noiseHit(t, g * 0.2, 0.012, 0.07, 'bandpass', 6500, 1.4)];
      case 'hat': // closed hat: the spike rising
        return [this.noiseHit(t, g * 0.15, 0.001, 0.045, 'highpass', 8000, 0.7)];
      case 'rim': // a dry rim click: the gargoyle glowing
        return [
          this.noiseHit(t, g * 1.1, 0.001, 0.03, 'bandpass', 1700, 7),
          this.tone(t, g * 0.28, 'triangle', HZ.Eb4 * 2, HZ.Eb4 * 2, 0.025),
        ];
      case 'snare': // snare: the fireball leaving
        return [
          this.noiseHit(t, g * 0.105, 0.001, 0.14, 'highpass', 1200, 0.7),
          this.tone(t, g * 0.07, 'triangle', HZ.Eb4, HZ.Bb3, 0.09),
        ];
      case 'click': // a high, short click: the archer's aim line
        return [this.noiseHit(t, g * 1.4, 0.0005, 0.012, 'bandpass', 4500, 3)];
      case 'tomroll': // three quickening low strokes inside one tick: the brute winding up
        return [
          this.tone(t, g * 0.12, 'sine', HZ.Bb2 * 1.3, HZ.Bb2, 0.06),
          this.tone(t + 0.04, g * 0.17, 'sine', HZ.Bb2 * 1.3, HZ.Bb2, 0.06),
          this.tone(t + 0.075, g * 0.23, 'sine', HZ.Bb2 * 1.3, HZ.Bb2, 0.07),
        ];
      case 'tom': // the strike, a fifth gliding down to the tonic
        return [
          this.tone(t, g * 0.12, 'sine', HZ.Eb3 * 1.5, HZ.Eb3, 0.22),
          this.tone(t, g * 0.028, 'triangle', HZ.Eb3 * 2, HZ.Eb3 * 2, 0.06),
        ];
      case 'blip': // a soft low blip: a slime acting
        return [this.tone(t, g * 0.18, 'triangle', HZ.Gb3, HZ.Gb3 * 0.94, 0.08, 0.005)];
    }
  }

  /** Filtered noise with a linear attack and an exponential decay. */
  private noiseHit(t: number, peak: number, attack: number, decay: number, type: BiquadFilterType, hz: number, q: number): AudioScheduledSourceNode {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = q;
    const env = this.envelope(t, peak, attack, decay);
    src.connect(f).connect(env).connect(this.out);
    src.start(t);
    src.stop(t + attack + decay + 0.02);
    return src;
  }

  /** An oscillator gliding from hz0 to hz1, with a short attack and an exponential decay. */
  private tone(t: number, peak: number, type: OscillatorType, hz0: number, hz1: number, decay: number, attack = 0.002): AudioScheduledSourceNode {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(hz0, t);
    if (hz1 !== hz0) o.frequency.exponentialRampToValueAtTime(hz1, t + Math.min(0.05, decay));
    const env = this.envelope(t, peak, attack, decay);
    o.connect(env).connect(this.out);
    o.start(t);
    o.stop(t + attack + decay + 0.02);
    return o;
  }

  private envelope(t: number, peak: number, attack: number, decay: number): GainNode {
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(peak, t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    return env;
  }
}
