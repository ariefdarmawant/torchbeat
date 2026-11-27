// Short-lived visual effects: sprite puffs (dust, sparks), pixel debris,
// afterimages and screen shake. Purely visual: nothing here touches the clock.

import type { Atlas } from './atlas';

interface SpriteFx {
  kind: 'sprite';
  frames: string[];
  x: number;
  y: number;
  t0: number;
  dur: number;
  flipX: boolean;
  above: boolean;
  vy: number;
}

interface Bit {
  kind: 'bit';
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  t0: number;
  dur: number;
  color: string;
  size: number;
  above: boolean;
}

interface Ghost {
  kind: 'ghost';
  frame: string;
  x: number;
  y: number;
  t0: number;
  dur: number;
  flipX: boolean;
}

type Fx = SpriteFx | Bit | Ghost;

/**
 * The quarter-note pulse: 1 at the instant a tick with beat % 4 === 0 is due,
 * easing out to 0 within that tick; 0 on every other tick and before it is due.
 * Visual only (the torch flare and the hero's bob).
 */
export function quarterPulse(nowMs: number, beatTimeMs: number, periodMs: number, beat: number): number {
  if (beat < 0 || beat % 4 !== 0) return 0;
  const x = (nowMs - beatTimeMs) / periodMs;
  if (x < 0 || x >= 1) return 0;
  return (1 - x) * (1 - x);
}

export class Effects {
  private list: Fx[] = [];
  private shakeT0 = -1e9;
  private shakeAmp = 0;
  private seed = 1;
  reducedMotion = false;

  clear(): void {
    this.list = [];
    this.shakeAmp = 0;
  }

  /** A sprite animation (frames spread over dur) with its top-left at (x, y). */
  puff(frames: string[], x: number, y: number, now: number, dur: number, o: { flipX?: boolean; above?: boolean; vy?: number } = {}): void {
    this.list.push({ kind: 'sprite', frames, x, y, t0: now, dur, flipX: !!o.flipX, above: !!o.above, vy: o.vy ?? 0 });
  }

  /** n pixel bits bursting from (x, y). */
  burst(x: number, y: number, now: number, n: number, colors: string[], o: { speed?: number; up?: number; g?: number; dur?: number; above?: boolean; size?: number } = {}): void {
    const speed = o.speed ?? 40;
    for (let i = 0; i < n; i++) {
      const a = this.rand() * Math.PI * 2;
      const v = speed * (0.4 + this.rand() * 0.6);
      this.list.push({
        kind: 'bit',
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - (o.up ?? 20),
        g: o.g ?? 120,
        t0: now,
        dur: (o.dur ?? 380) * (0.7 + this.rand() * 0.6),
        color: colors[i % colors.length]!,
        size: o.size ?? 1,
        above: o.above ?? true,
      });
    }
  }

  ghost(frame: string, x: number, y: number, now: number, dur: number, flipX: boolean): void {
    this.list.push({ kind: 'ghost', frame, x, y, t0: now, dur, flipX });
  }

  shake(now: number, amp: number): void {
    if (this.reducedMotion) return;
    this.shakeT0 = now;
    this.shakeAmp = Math.max(amp, this.shakeAmp * this.decay(now));
  }

  /** Screen offset in game px. */
  shakeOffset(now: number): [number, number] {
    const a = this.shakeAmp * this.decay(now);
    if (a < 0.05) return [0, 0];
    const t = (now - this.shakeT0) / 1000;
    return [Math.sin(t * 91) * a, Math.cos(t * 73) * a * 0.7];
  }

  /** Draws the layer below (above = false) or above the light mask. */
  draw(ctx: CanvasRenderingContext2D, atlas: Atlas, now: number, above: boolean, snap: (v: number) => number): void {
    this.list = this.list.filter((f) => now - f.t0 < f.dur);
    for (const f of this.list) {
      const p = Math.max(0, (now - f.t0) / f.dur);
      if (f.kind === 'sprite') {
        if (f.above !== above) continue;
        if (now < f.t0) continue; // scheduled for later
        const i = Math.min(f.frames.length - 1, Math.floor(p * f.frames.length));
        atlas.draw(ctx, f.frames[i]!, snap(f.x), snap(f.y + f.vy * p), { flipX: f.flipX, alpha: f.vy ? 1 - p * p : 1 });
      } else if (f.kind === 'bit') {
        if (f.above !== above || now < f.t0) continue;
        const t = (now - f.t0) / 1000;
        ctx.globalAlpha = 1 - p * p;
        ctx.fillStyle = f.color;
        ctx.fillRect(Math.round(f.x + f.vx * t), Math.round(f.y + f.vy * t + 0.5 * f.g * t * t), f.size, f.size);
        ctx.globalAlpha = 1;
      } else if (!above && now >= f.t0) {
        atlas.draw(ctx, f.frame, snap(f.x), snap(f.y), { flipX: f.flipX, alpha: 0.3 * (1 - p), white: true });
      }
    }
  }

  private decay(now: number): number {
    const t = (now - this.shakeT0) / 260;
    return t >= 1 ? 0 : (1 - t) * (1 - t);
  }

  private rand(): number {
    // xorshift: effects need variety, not security.
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0 || 1;
    return this.seed / 4294967296;
  }
}
