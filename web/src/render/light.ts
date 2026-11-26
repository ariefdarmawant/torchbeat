// Candlelight. Every light adds k * (1 - d^2) into one light field at game
// resolution (one texel per art pixel); the summed field is quantized into a
// few flat bands, so overlapping lights merge into single crisp contours like
// the art preview instead of stacking ring on ring. The field becomes a dark
// layer (warm near-black, high alpha where unlit) and a tinted glow layer.

export interface Light {
  /** Center in game px. */
  x: number;
  y: number;
  /** Radius in game px. */
  r: number;
  /** Strength 0..1. */
  k: number;
  /** Glow color as r,g,b (0..255); default warm torch orange. */
  tint?: readonly [number, number, number];
  /** Glow strength 0..1. */
  glow?: number;
}

/** Light levels the field is quantized into. */
export const BANDS = 6;
export const DARK: readonly [number, number, number] = [13, 9, 7];
// Unlit floor keeps about a fifth of its color, so a room's shape still reads in the dark.
export const DARK_ALPHA = 0.8;
const WARM: readonly [number, number, number] = [255, 150, 70];

export class LightLayer {
  readonly mask: HTMLCanvasElement;
  readonly glow: HTMLCanvasElement;
  private readonly m: CanvasRenderingContext2D;
  private readonly g: CanvasRenderingContext2D;
  private readonly field: Float32Array;
  private readonly tint: Float32Array; // r, g, b glow sums per texel
  private readonly maskImg: ImageData;
  private readonly glowImg: ImageData;

  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.mask = document.createElement('canvas');
    this.glow = document.createElement('canvas');
    this.mask.width = this.glow.width = w;
    this.mask.height = this.glow.height = h;
    this.m = this.mask.getContext('2d')!;
    this.g = this.glow.getContext('2d')!;
    this.field = new Float32Array(w * h);
    this.tint = new Float32Array(w * h * 3);
    this.maskImg = this.m.createImageData(w, h);
    this.glowImg = this.g.createImageData(w, h);
  }

  /** The quantized light level (0 unlit .. 1 full) at game px (x, y), as of the last render. */
  level(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    if (xi < 0 || yi < 0 || xi >= this.w || yi >= this.h) return 0;
    return Math.min(1, Math.round(this.field[yi * this.w + xi]! * BANDS) / BANDS);
  }

  /** Recomputes both layers. darkness scales the dark layer's opacity. */
  render(lights: readonly Light[], darkness = 1): void {
    const { w, h, field, tint } = this;
    field.fill(0);
    tint.fill(0);
    for (const l of lights) {
      if (l.r <= 0 || l.k <= 0) continue;
      const [tr, tg, tb] = l.tint ?? WARM;
      const gk = l.glow ?? 0.15;
      const x0 = Math.max(0, Math.floor(l.x - l.r));
      const x1 = Math.min(w - 1, Math.ceil(l.x + l.r));
      const y0 = Math.max(0, Math.floor(l.y - l.r));
      const y1 = Math.min(h - 1, Math.ceil(l.y + l.r));
      const inv = 1 / (l.r * l.r);
      for (let y = y0; y <= y1; y++) {
        const dy = y + 0.5 - l.y;
        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - l.x;
          const d2 = (dx * dx + dy * dy) * inv;
          if (d2 >= 1) continue;
          const f = l.k * (1 - d2);
          const i = y * w + x;
          field[i]! += f;
          const gf = f * gk;
          tint[i * 3]! += gf * tr;
          tint[i * 3 + 1]! += gf * tg;
          tint[i * 3 + 2]! += gf * tb;
        }
      }
    }
    const md = this.maskImg.data;
    const gd = this.glowImg.data;
    const dark = DARK_ALPHA * darkness * 255;
    for (let i = 0, n = w * h; i < n; i++) {
      const L = field[i]!;
      const q = Math.min(1, Math.round(L * BANDS) / BANDS);
      const o = i * 4;
      md[o] = DARK[0];
      md[o + 1] = DARK[1];
      md[o + 2] = DARK[2];
      md[o + 3] = dark * (1 - q);
      // The glow follows the same bands: scale the tint sums to the quantized level.
      const s = L > 0 ? q / L : 0;
      gd[o] = tint[i * 3]! * s;
      gd[o + 1] = tint[i * 3 + 1]! * s;
      gd[o + 2] = tint[i * 3 + 2]! * s;
      gd[o + 3] = 255;
    }
    this.m.putImageData(this.maskImg, 0, 0);
    this.g.putImageData(this.glowImg, 0, 0);
  }
}
