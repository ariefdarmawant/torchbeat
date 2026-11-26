// Sprite atlas: public/atlas.png plus atlas.json. Frames sit on an 18 px cell
// with a 1 px gutter, so positions always come from the JSON. Characters face
// right; draw() mirrors and rotates.

import atlasJson from './atlas.json';

export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AtlasJson {
  size: number;
  frames: Record<string, Frame>;
  anims: Record<string, string[]>;
}

const DATA = atlasJson as AtlasJson;

export interface DrawOpts {
  flipX?: boolean;
  flipY?: boolean;
  /** Clockwise quarter turns. */
  rot?: 0 | 1 | 2 | 3;
  /** Scale around the anchor. */
  sx?: number;
  sy?: number;
  /** Anchor for scaling: bottom center (feet) or center. */
  anchor?: 'feet' | 'center';
  alpha?: number;
  /** Draw the frame as a solid white silhouette (hit flash). */
  white?: boolean;
}

export class Atlas {
  readonly frames: Record<string, Frame> = DATA.frames;
  readonly anims: Record<string, string[]> = DATA.anims;
  readonly tile = DATA.size;
  private constructor(
    readonly img: HTMLImageElement,
    private readonly whiteImg: HTMLCanvasElement,
  ) {}

  static async load(url: string): Promise<Atlas> {
    const img = new Image();
    img.src = url;
    await img.decode();
    // A white silhouette copy for hit flashes.
    const white = document.createElement('canvas');
    white.width = img.width;
    white.height = img.height;
    const c = white.getContext('2d')!;
    c.drawImage(img, 0, 0);
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = '#fff8e8';
    c.fillRect(0, 0, white.width, white.height);
    return new Atlas(img, white);
  }

  has(name: string): boolean {
    return name in this.frames;
  }

  frame(name: string): Frame {
    const f = this.frames[name];
    if (!f) throw new Error(`atlas: no frame ${name}`);
    return f;
  }

  /** Draws frame `name` with its top-left at (x, y) in the current transform's units. */
  draw(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, o: DrawOpts = {}): void {
    const f = this.frame(name);
    const src = o.white ? this.whiteImg : this.img;
    const simple = !o.flipX && !o.flipY && !o.rot && (o.sx ?? 1) === 1 && (o.sy ?? 1) === 1;
    const alpha = o.alpha ?? 1;
    if (alpha <= 0) return;
    const prevAlpha = ctx.globalAlpha;
    if (alpha !== 1) ctx.globalAlpha = prevAlpha * alpha;
    if (simple) {
      ctx.drawImage(src, f.x, f.y, f.w, f.h, x, y, f.w, f.h);
    } else {
      const ax = x + f.w / 2;
      const ay = o.anchor === 'center' ? y + f.h / 2 : y + f.h;
      ctx.save();
      ctx.translate(ax, ay);
      ctx.scale((o.sx ?? 1) * (o.flipX ? -1 : 1), (o.sy ?? 1) * (o.flipY ? -1 : 1));
      const oy = o.anchor === 'center' ? -f.h / 2 : -f.h;
      if (o.rot) {
        // Rotate around the frame center.
        ctx.translate(0, oy + f.h / 2);
        ctx.rotate((o.rot * Math.PI) / 2);
        ctx.drawImage(src, f.x, f.y, f.w, f.h, -f.w / 2, -f.h / 2, f.w, f.h);
      } else {
        ctx.drawImage(src, f.x, f.y, f.w, f.h, -f.w / 2, oy, f.w, f.h);
      }
      ctx.restore();
    }
    if (alpha !== 1) ctx.globalAlpha = prevAlpha;
  }
}
