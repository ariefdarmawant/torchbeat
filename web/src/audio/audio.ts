// WebAudio: a sample-accurate music loop, event sound effects, a small synth
// for UI blips, and the heard-time clock the beat locks to.
//
// The AudioContext is created (suspended) and every file decoded at boot, so
// the first key only has to resume it: creating a context costs ~90 ms of main
// thread on a cold start, which would hitch the first step and bunch keys.

import type { TimeSource } from '../game/clock';

export interface Manifest {
  bpm: number;
  music: { file: string; loopStart: number; loopEnd: number; gain: number };
  sfx: Record<string, { file: string; gain: number }>;
}

export type Sfx =
  | 'step' | 'bump' | 'dash' | 'shove' | 'hit' | 'kill' | 'hurt' | 'fall' | 'arrow' | 'fireball'
  | 'gate' | 'crumble' | 'chest' | 'clear_stamp' | 'verified_stamp' | 'spike_rattle';

const MUTE_KEY = 'torchbeat.muted';
const MASTER = 0.8;

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private music: AudioBufferSourceNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private decoded: Promise<void> = Promise.resolve();
  private lastHeard = 0;
  muted = false;

  private constructor(readonly manifest: Manifest) {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      // storage blocked: default to sound on
    }
  }

  /** Loads the manifest, creates the (suspended) context and starts decoding every file. */
  static async load(base: string): Promise<AudioEngine> {
    const res = await fetch(`${base}audio/manifest.json`);
    if (!res.ok) throw new Error(`audio manifest: HTTP ${res.status}`);
    const a = new AudioEngine((await res.json()) as Manifest);
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return a;
    const ctx = new AC({ latencyHint: 'interactive' });
    a.ctx = ctx;
    a.master = ctx.createGain();
    a.master.gain.value = a.muted ? 0 : MASTER;
    a.master.connect(ctx.destination);
    const files = [a.manifest.music.file, ...Object.values(a.manifest.sfx).map((s) => s.file)];
    a.decoded = Promise.all(
      files.map(async (f) => {
        try {
          const r = await fetch(`${base}audio/${f}`);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          a.buffers.set(f, await ctx.decodeAudioData(await r.arrayBuffer()));
        } catch (e) {
          console.warn(`audio: could not load ${f}`, e);
        }
      }),
    ).then(() => undefined);
    return a;
  }

  /**
   * The beat: a 16th note at the manifest's BPM (159.57 ms at 94 BPM, the
   * nominal 160 ms). The decoded loop is exactly 128 of them, so the clock and
   * the music never drift apart.
   */
  get beatMs(): number {
    return 60000 / this.manifest.bpm / 4;
  }

  /** Resumes the context. Call from a key handler. Resolves when every file is decoded. */
  unlock(): Promise<void> {
    void this.ctx?.resume();
    return this.decoded;
  }

  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  /** The output clock is actually advancing (a just-resumed context reports zeros for a while). */
  get clockReady(): boolean {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || ctx.currentTime <= 0) return false;
    return typeof ctx.getOutputTimestamp !== 'function' || (ctx.getOutputTimestamp().performanceTime ?? 0) > 0;
  }

  get hasMusic(): boolean {
    return this.buffers.has(this.manifest.music.file);
  }

  /**
   * Heard time in ms: the context time of the sample now leaving the speakers,
   * extrapolated with performance.now() between updates. Monotonic.
   */
  heardAt(perfMs: number): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
    let t: number;
    if (ts && ts.performanceTime && ts.contextTime !== undefined) {
      t = ts.contextTime * 1000 + (perfMs - ts.performanceTime);
    } else {
      const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
      t = (ctx.currentTime - lat) * 1000 + (perfMs - performance.now());
    }
    return t;
  }

  /** A TimeSource on heard time, for Clock.lockTo. */
  timeSource(): TimeSource {
    return {
      now: () => {
        const t = this.heardAt(performance.now());
        if (t > this.lastHeard) this.lastHeard = t;
        return this.lastHeard;
      },
    };
  }

  /** Context time (s) by which a sound must be scheduled to be heard on time. */
  get scheduleHorizon(): number {
    return (this.ctx?.currentTime ?? 0) + 0.03;
  }

  /** Starts the loop so its first sample is heard at heard-time atMs. Restarts if playing. */
  startMusic(atMs: number): void {
    const ctx = this.ctx;
    const buf = this.buffers.get(this.manifest.music.file);
    if (!ctx || !buf || !this.master) return;
    this.stopMusic();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = this.manifest.music.loopStart;
    src.loopEnd = Math.min(this.manifest.music.loopEnd, buf.duration);
    const g = ctx.createGain();
    g.gain.value = this.manifest.music.gain;
    src.connect(g).connect(this.master);
    src.start(Math.max(ctx.currentTime, atMs / 1000), this.manifest.music.loopStart);
    this.music = src;
  }

  stopMusic(): void {
    try {
      this.music?.stop();
    } catch {
      // never started
    }
    this.music = null;
  }

  play(name: Sfx, gainScale = 1, delayS = 0): void {
    const ctx = this.ctx;
    const info = this.manifest.sfx[name];
    if (!ctx || !info || !this.master || ctx.state !== 'running') return;
    const buf = this.buffers.get(info.file);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = info.gain * gainScale;
    src.connect(g).connect(this.master);
    src.start(ctx.currentTime + delayS);
  }

  /** A short square-wave blip for UI (menu select, stars). */
  blip(freq = 660, durS = 0.06, delayS = 0, gain = 0.12): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return;
    const t = ctx.currentTime + delayS;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 1.5, t + durS);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + durS);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + durS + 0.02);
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      // not persisted
    }
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : MASTER, this.ctx.currentTime, 0.02);
    return this.muted;
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  resume(): void {
    void this.ctx?.resume();
  }
}
