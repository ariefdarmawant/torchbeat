// Short-lived visual effects: sprite puffs (dust, sparks), pixel debris,
// afterimages and screen shake, and the beat ring's geometry. Purely visual:
// nothing here touches the clock.

import type { Atlas } from './atlas';

/**
 * How far the beat ring is from closing: 1 at the previous step (a period
 * before nextAt), 0 at the next step (nextAt), clamped to 0..1. All three in
 * the same ms domain. A period or time it cannot use gives 0 (closed).
 */
export function ringPhase(now: number, nextAt: number, period: number): number {
  if (!(period > 0)) return 0;
  const p = (nextAt - now) / period;
  if (!Number.isFinite(p)) return 0;
  return p < 0 ? 0 : p > 1 ? 1 : p;
}

const ringCache = new Map<string, readonly (readonly [number, number])[]>();

/**
 * The pixels of an ellipse outline with whole radii rx, ry around (0, 0): one
 * pixel thick (midpoint algorithm), closed, symmetric, no pixel twice. Cached.
 */
export function ringPoints(rx: number, ry: number): readonly (readonly [number, number])[] {
  rx = Math.max(0, Math.round(rx));
  ry = Math.max(0, Math.round(ry));
  const key = `${rx},${ry}`;
  const hit = ringCache.get(key);
  if (hit) return hit;
  const seen = new Set<string>();
  const pts: [number, number][] = [];
  const add = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (seen.has(k)) return;
    seen.add(k);
    pts.push([x, y]);
  };
  const add4 = (x: number, y: number) => {
    add(x, y);
    add(-x, y);
    add(x, -y);
    add(-x, -y);
  };
  if (rx === 0 || ry === 0) {
    for (let x = 0; x <= rx; x++) add4(x, 0);
    for (let y = 0; y <= ry; y++) add4(0, y);
  } else {
    const rx2 = rx * rx;
    const ry2 = ry * ry;
    let x = 0;
    let y = ry;
    let dx = 0;
    let dy = 2 * rx2 * y;
    // Region 1: the flat top and bottom, stepping x.
    let d = ry2 - rx2 * ry + 0.25 * rx2;
    while (dx < dy) {
      add4(x, y);
      x++;
      dx += 2 * ry2;
      if (d < 0) {
        d += dx + ry2;
      } else {
        y--;
        dy -= 2 * rx2;
        d += dx - dy + ry2;
      }
    }
    // Region 2: the steep sides, stepping y.
    d = ry2 * (x + 0.5) ** 2 + rx2 * (y - 1) ** 2 - rx2 * ry2;
    while (y >= 0) {
      add4(x, y);
      y--;
      dy -= 2 * rx2;
      if (d > 0) {
        d += rx2 - dy;
      } else {
        x++;
        dx += 2 * ry2;
        d += dx - dy + rx2;
      }
    }
  }
  ringCache.set(key, pts);
  return pts;
}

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
