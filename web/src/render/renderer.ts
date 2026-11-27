// Canvas 2D renderer. The sim moves in whole tiles once per beat; this draws
// the 60 fps in-between: an ease-out tween that starts on the beat, squash and
// stretch, dust, flashes and knockback, a banded light mask, and the threat
// telegraphs on top of the dark so a threat always reads. Monsters outside the
// light show through the dark, dimmer (darkLift), and the torches cover every
// tile of a room (placeTorches). In play the beat shows at the hero, so it
// reads muted: a ring at the feet closes on each step and flashes on a hit, a
// "miss" mark sits over a stumble, the count-in stands beside the hero, and
// the hero bobs and the torches flicker on the step.

import type { Atlas } from './atlas';
import { Effects, ringPoints } from './fx';
import { LightLayer, type Light } from './light';
import { drawHud, HUD_H, CAPTION_H, FONT, GOLD, INK, RED, type HudInfo } from './hud';
import { Surround } from './surround';
import { aimLine, actsNext, darkLift, FACING, placeTorches, spikeState, tileHash, torchGlow, torchLight, wallSprite, TORCH_FLICKER, type Torch } from './scene';
import { EV, KIND, T, type Mon, type Snapshot } from '../game/simbridge';
import type { Room } from '../game/rooms';
import type { BeatResult } from '../game/run';
import type { GhostPath } from '../game/ghost';

const TILE = 16;
const PAD = 8;
/** Room around the board inside its canvas, in game px, so a screen shake never clips it. */
const MARGIN = 6;
const STEP_MS = 100;
const DASH_MS = 115;
const MON_MS = 120;
const LIGHT_R = 4.5 * TILE;
/** The beat ring at the hero's feet, game px: the closed ring's radii, and how much wider it opens. */
const RING_RX = 8;
const RING_RY = 3;
const RING_OPEN = 0.75;
/** A hit's flash at the ring, and the longest a miss mark stays (it never outlasts the beat). */
const HIT_MS = 170;
const MISS_MS = 300;
/** How long the hero's bob and the torches' flare take to settle after a step. */
const ON_BEAT_MS = 120;

export type Skin = 'ember' | 'ash' | 'moss' | 'gold';

const easeOut = (x: number) => 1 - (1 - x) ** 3;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Visual track of one projectile across beats (the sim swap-removes slots). */
interface ProjVis {
  x: number;
  y: number;
  dx: number;
  dy: number;
  fire: boolean;
  /** Drawn from (fx, fy) to (tx, ty) in tiles during the beat. */
  fx: number;
  fy: number;
  tx: number;
  ty: number;
}

const MON_COLORS: Record<number, string[]> = {
  [KIND.Slime]: ['#7bc96f', '#b6e88f', '#3c7448'],
  [KIND.Archer]: ['#d07a6a', '#8a4440', '#e0d4b0'],
  [KIND.Brute]: ['#9a7bd0', '#5d4690', '#b08d57'],
  [KIND.Gargoyle]: ['#6f93c9', '#a9c3e8'],
};

/** The beat at the hero, while a run is in play (null hides it all). */
export interface BeatView {
  /** ringPhase now: 1 just after a step, closing to 0 on the next. */
  phase: number;
  period: number;
  /** Beats of count-in left: 0 while presses are judged. */
  countIn: number;
  /** Waiting for the music to lock the grid: nothing is judged, the ring is not drawn yet. */
  locking: boolean;
}

/** A rect in CSS px, window coordinates. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Layout {
  /** Device px per game px. */
  s: number;
  dpr: number;
  /** Board origin in the board canvas, device px. */
  ox: number;
  oy: number;
  /** Board rect in CSS px (window coordinates), for DOM overlays. */
  css: Rect;
  /** The HUD strip and caption are drawn on the canvas (the side panels are collapsed). */
  hud: boolean;
}

export class Renderer {
  private readonly ctx: CanvasRenderingContext2D;
  readonly fx = new Effects();
  layout: Layout = { s: 2, dpr: 1, ox: 0, oy: 0, css: { left: 0, top: 0, width: 0, height: 0 }, hud: true };
  /** The space the board is fitted into, and whether it carries the HUD (the last resize). */
  private slot: Rect | null = null;
  private withHud = true;
  private readonly surround: Surround | null;

  private room!: Room;
  private w = 0;
  private h = 0;
  private base!: HTMLCanvasElement;
  private light!: LightLayer;
  private torches: Torch[] = [];
  /** Source grid glyphs (start marker, chest that was picked up). */
  private glyphs: string[] = [];

  private prev!: Snapshot;
  private cur!: Snapshot;
  private t0 = 0;
  private result: BeatResult | null = null;
  private projs: ProjVis[] = [];
  /** Explicit interpolation for rewind playback (null: time-based tween). */
  private fixedP: number | null = null;

  heroFlip = false;
  skin: Skin = 'ember';
  /** A race: the ghost's path, the beat it is on, and when that beat started. */
  private ghost: { path: GhostPath; t: number; t0: number; flip: boolean } | null = null;
  private stepParity = 0;
  hurtAt = -1e9;
  /** perf ms of the last on-beat press and the last stumble, for the ring's flash and the miss mark. */
  private hitAt = -1e9;
  private missAt = -1e9;
  /** The beat at the hero for the frame being drawn. */
  private beatView: BeatView | null = null;

  /** canvas: the board's own canvas, sized to the board; backdrop: a window-sized canvas behind it for the dungeon around the room. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly atlas: Atlas,
    backdrop: HTMLCanvasElement | null = null,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.surround = backdrop ? new Surround(backdrop, atlas) : null;
    this.fx.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /** Loads a room: bakes the static floor and walls, places torches, resets state. */
  setRoom(room: Room, initial: Snapshot): void {
    this.room = room;
    const rows = room.grid.split('\n');
    this.h = rows.length;
    this.w = rows[0]!.length;
    this.glyphs = rows.join('').split('');
    this.torches = placeTorches(this.w, this.h, initial.tiles);
    this.light = new LightLayer(this.w * TILE, this.h * TILE);
    this.base = this.bake(initial.tiles);
    this.reset(initial);
    if (this.slot) this.resize(this.slot, this.withHud);
  }

  /** Shows a snapshot with no motion (spawn, restart). */
  reset(s: Snapshot): void {
    this.prev = this.cur = s;
    this.result = null;
    this.fixedP = null;
    this.projs = s.projs.map((p) => ({ ...p, fx: p.x, fy: p.y, tx: p.x, ty: p.y }));
    this.fx.clear();
    this.heroFlip = false;
    this.hurtAt = -1e9;
    this.hitAt = -1e9;
    this.missAt = -1e9;
    if (this.ghost) this.ghost = { ...this.ghost, t: 0, t0: -1e9, flip: false };
  }

  /** Starts (or with null, ends) drawing a ghost hero for a race. */
  setGhost(path: GhostPath | null): void {
    this.ghost = path ? { path, t: 0, t0: -1e9, flip: false } : null;
  }

  /** The ghost moves to beat t (in step with the player's beat count). */
  ghostBeat(t: number, now: number): void {
    const g = this.ghost;
    if (!g || t === g.t) return;
    const a = g.path.at(g.t);
    const b = g.path.at(t);
    if (b.x !== a.x) g.flip = b.x < a.x;
    g.t = t;
    g.t0 = now;
  }

  /** A beat (or a late re-play) happened: tween from its prev to its snap starting now. */
  beat(r: BeatResult, now: number): void {
    this.fixedP = null;
    this.prev = r.prev;
    this.cur = r.snap;
    this.result = r;
    this.t0 = now;
    this.trackProjectiles(r.snap, now);
    this.spawnBeatFx(r, now);
  }

  /** A beat was judged: a hit flashes the ring, a miss (the stumble) marks the hero. */
  judged(verdict: 'hit' | 'miss' | 'none', now: number): void {
    if (verdict === 'hit') {
      this.hitAt = now;
      this.missAt = -1e9;
    } else if (verdict === 'miss') {
      this.missAt = now;
    }
  }

  /** Rewind playback: shows `to` blended back from `from` at p (0..1). */
  rewind(from: Snapshot, to: Snapshot, p: number): void {
    this.prev = from;
    this.cur = to;
    this.result = null;
    this.fixedP = p;
    this.projs = to.projs.map((q) => ({ ...q, fx: q.x + q.dx, fy: q.y + q.dy, tx: q.x, ty: q.y }));
    if (to.hx !== from.hx) this.heroFlip = to.hx < from.hx ? false : true;
  }

  get snapshot(): Snapshot {
    return this.cur;
  }

  atlasFrame(name: string): { x: number; y: number; w: number; h: number } {
    return this.atlas.frame(name);
  }

  get atlasSize(): { w: number; h: number } {
    return { w: this.atlas.img.width, h: this.atlas.img.height };
  }

  /**
   * Fits the board into slot (CSS px) at the largest whole scale, centered,
   * with the HUD strip above and the caption below when hud is set. The board
   * canvas covers just the board (plus a margin for shakes, and the HUD); the
   * backdrop fills the window around it on the same tile grid.
   */
  resize(slot: Rect, hud: boolean): void {
    this.slot = slot;
    this.withHud = hud;
    if (!this.w) return;
    const dpr = window.devicePixelRatio || 1;
    const top = hud ? HUD_H : 0;
    const bottom = hud ? CAPTION_H : 0;
    const gw = this.w * TILE + PAD * 2;
    const gh = this.h * TILE + top + bottom + PAD * 2;
    const fit = Math.floor(Math.min((slot.width * dpr) / gw, (slot.height * dpr) / gh));
    const s = Math.max(1, fit);
    const bw = this.w * TILE * s;
    const bh = this.h * TILE * s;
    // Board top-left in window device px.
    const bx = Math.round(slot.left * dpr + (slot.width * dpr - bw) / 2);
    const by = Math.round(slot.top * dpr + (slot.height * dpr - bh - (top + bottom) * s) / 2 + top * s);
    const m = MARGIN * s;
    const cx = bx - m;
    const cy = by - m - top * s;
    const W = bw + 2 * m;
    const H = bh + 2 * m + (top + bottom) * s;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    const st = this.canvas.style;
    st.left = `${cx / dpr}px`;
    st.top = `${cy / dpr}px`;
    st.width = `${W / dpr}px`;
    st.height = `${H / dpr}px`;
    this.layout = { s, dpr, ox: m, oy: m + top * s, css: { left: bx / dpr, top: by / dpr, width: bw / dpr, height: bh / dpr }, hud };
    this.surround?.draw(Math.round(window.innerWidth * dpr), Math.round(window.innerHeight * dpr), bx, by, this.w, this.h, s, dpr);
  }

  /** Draws one frame. musicBeat is the clock's beat index (-1 before it starts), hud the strip's data, o.beat the beat at the hero. */
  draw(now: number, musicBeat: number, hud: HudInfo, o: { dim?: number; rewinding?: boolean; beat?: BeatView | null } = {}): void {
    const { ctx } = this;
    const { s, ox, oy } = this.layout;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    const [shx, shy] = this.fx.shakeOffset(now);
    const tx = ox + Math.round(shx * s);
    const ty = oy + Math.round(shy * s);
    ctx.setTransform(s, 0, 0, s, tx, ty);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.w * TILE, this.h * TILE);
    ctx.clip();

    const snap = (v: number) => Math.round(v * s) / s;
    const dt = now - this.t0;
    const beat = musicBeat >= 0 ? musicBeat : Math.floor(now / 320);
    const bv = o.beat && !this.cur.dead && this.fixedP === null ? o.beat : null;
    this.beatView = bv;
    // 1 on a step, settling to 0 over ON_BEAT_MS: the hero's bob and the torches' flare (neither under reduced motion).
    const onBeat = bv && !this.fx.reducedMotion ? clamp01(1 - ((1 - bv.phase) * bv.period) / ON_BEAT_MS) ** 2 : 0;

    ctx.drawImage(this.base, 0, 0);
    this.drawTiles(now);
    this.drawShadows(dt);
    const feet = this.drawRing(now, dt);
    // Under the monsters and the dark, so every threat drawn later stays on top of it.
    if (feet) this.drawMiss(now, feet[0], feet[1]);
    const { above: monsAbove, lift } = this.drawMonsters(now, dt, beat, snap);
    const heroLight = this.drawHero(now, dt, beat, snap, onBeat);
    this.fx.draw(ctx, this.atlas, now, false, snap);

    // Light: hero torch, wall torches, fireballs, the open exit, a closed chest's glint.
    const lights: Light[] = [];
    const flick = (seed: number, amt: number) => 1 + amt * (Math.sin(now * 0.011 + seed) * 0.6 + Math.sin(now * 0.029 + seed * 3) * 0.4);
    // The hero's torch gutters out on death.
    const gutter = this.cur.dead && this.fixedP === null ? 1 - 0.6 * clamp01((dt - 60) / 320) : 1;
    lights.push({ x: heroLight[0], y: heroLight[1], r: LIGHT_R * flick(0, 0.03) * gutter, k: gutter, glow: 0.14 });
    for (const [i, t] of this.torches.entries()) {
      const { x, y } = torchLight(t);
      const g = torchGlow(t);
      lights.push({ x, y, r: g.r * flick(i + 1, TORCH_FLICKER) * (1 + 0.06 * onBeat), k: g.k, glow: 0.2 + 0.08 * onBeat });
    }
    for (const p of this.projPositions(now)) {
      if (p.fire) lights.push({ x: p.x * TILE + 8, y: p.y * TILE + 8, r: 26, k: 0.7, tint: [255, 120, 40], glow: 0.18 });
    }
    const exitOpen = this.exitOpen();
    for (let i = 0; i < this.cur.tiles.length; i++) {
      const t = this.cur.tiles[i];
      const x = (i % this.w) * TILE + 8;
      const y = Math.floor(i / this.w) * TILE + 8;
      if (t === T.Exit && exitOpen) lights.push({ x, y, r: 30, k: 0.5, tint: [95, 191, 119], glow: 0.3 });
      else if (t === T.Chest) lights.push({ x, y, r: 16, k: 0.35, tint: [232, 176, 74], glow: 0.3 });
    }
    for (const m of this.cur.mons) {
      if (m.k === KIND.Gargoyle && m.alive && actsNext(m, this.cur.beat)) {
        lights.push({ x: m.x * TILE + 8, y: m.y * TILE + 8, r: 22, k: 0.55, tint: [255, 138, 61], glow: 0.4 });
      }
    }
    this.light.render(lights, o.dim ?? 1);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(this.light.glow, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(this.light.mask, 0, 0);

    // Above the dark: flames, telegraphs, projectiles, sparks.
    // In play the flames turn over on the step; otherwise on their own time.
    for (const [i, t] of this.torches.entries()) {
      const f = bv && musicBeat >= 0 ? (musicBeat + i) % 3 : Math.floor(now / 110 + i * 1.7) % 3;
      this.atlas.draw(ctx, `torch${f}`, t.x * TILE, t.y * TILE + 1);
    }
    // Monsters in the dark show through it, dimmer than in torchlight: a threat always reads.
    for (const l of lift) l((x, y) => darkLift(this.light.level(x, y)));
    this.drawTelegraphs(now, dt);
    for (const a of monsAbove) a();
    this.drawGhost(now, dt);
    this.drawProjectiles(now, snap);
    this.fx.draw(ctx, this.atlas, now, true, snap);
    if (feet) this.drawCountIn(feet[0], feet[1]);
    ctx.restore();

    // Board-wide washes.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const bw = this.w * TILE * s;
    const bh = this.h * TILE * s;
    const hurtT = now - this.hurtAt;
    if (hurtT < 260) {
      ctx.globalAlpha = 0.28 * (1 - hurtT / 260);
      ctx.fillStyle = '#c4501f';
      ctx.fillRect(tx, ty, bw, bh);
      ctx.globalAlpha = 1;
    }
    if (o.rewinding) {
      ctx.globalCompositeOperation = 'color';
      ctx.fillStyle = 'rgba(70, 90, 150, 0.55)';
      ctx.fillRect(ox, oy, bw, bh);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(169, 195, 232, 0.07)';
      const band = Math.round(2 * s);
      const off = Math.floor(now / 30) % 6;
      for (let y = oy + off * band; y < oy + bh; y += band * 6) ctx.fillRect(ox, y, bw, band);
    }
    if (this.layout.hud) drawHud(ctx, this.atlas, s, ox, oy, this.w * TILE, this.h * TILE, { ...hud, rewinding: !!o.rewinding }, now);
  }

  // ----- static layer -----

  private bake(tiles: Uint8Array): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = this.w * TILE;
    c.height = this.h * TILE;
    const g = c.getContext('2d')!;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const t = tiles[y * this.w + x];
        if (t === T.Wall) {
          this.atlas.draw(g, wallSprite(this.w, this.h, tiles, x, y), x * TILE, y * TILE);
          continue;
        }
        const v = tileHash(x, y) % 10;
        this.atlas.draw(g, `floor${v < 6 ? 0 : v < 8 ? 1 : v < 9 ? 2 : 3}`, x * TILE, y * TILE);
        // Contact shade under a wall face, and along a wall to the left.
        if (y > 0 && tiles[(y - 1) * this.w + x] === T.Wall) {
          g.fillStyle = 'rgba(10, 7, 5, 0.45)';
          g.fillRect(x * TILE, y * TILE, TILE, 2);
          g.fillStyle = 'rgba(10, 7, 5, 0.2)';
          g.fillRect(x * TILE, y * TILE + 2, TILE, 2);
        }
        if (x > 0 && tiles[y * this.w + x - 1] === T.Wall) {
          g.fillStyle = 'rgba(10, 7, 5, 0.25)';
          g.fillRect(x * TILE, y * TILE, 2, TILE);
        }
      }
    }
    return c;
  }

  // ----- tiles -----

  private exitOpen(): boolean {
    return this.room.objective === 'EXIT' || this.cur.mons.every((m) => !m.alive || m.k === KIND.Gargoyle);
  }

  private drawTiles(now: number): void {
    const { ctx, atlas, cur, w } = this;
    const exitOpen = this.exitOpen();
    const occupied = new Set<number>([cur.hy * w + cur.hx]);
    for (const m of cur.mons) if (m.alive) occupied.add(m.y * w + m.x);
    for (let i = 0; i < cur.tiles.length; i++) {
      const t = cur.tiles[i]!;
      const x = (i % w) * TILE;
      const y = Math.floor(i / w) * TILE;
      let name: string | null = null;
      switch (t) {
        case T.Pit: {
          const above = i >= w ? cur.tiles[i - w] : T.Wall;
          name = above === T.Pit ? 'pit' : 'pit_edge';
          break;
        }
        case T.Spikes:
          name = `spikes_${spikeState(cur.beat, i % w, Math.floor(i / w))}`;
          break;
        case T.Crumble:
          name = 'crumble0';
          break;
        case T.CrumbleMark: {
          // A cracked tile trembles until it drops next beat.
          const j = Math.sin(now * 0.09 + i) > 0 ? 0.5 : -0.5;
          atlas.draw(ctx, 'crumble1', x + j, y);
          continue;
        }
        case T.Plate:
          name = occupied.has(i) ? 'plate_down' : 'plate_up';
          break;
        case T.Gate:
          name = 'gate_closed';
          break;
        case T.GateOpen:
          name = 'gate_open';
          break;
        case T.Chest:
          name = 'chest_closed';
          break;
        case T.Exit:
          name = exitOpen ? 'exit_open' : 'exit_closed';
          break;
        case T.Floor:
          if (this.glyphs[i] === '@') name = 'start';
          else if (this.glyphs[i] === 'C') name = 'chest_open';
          break;
      }
      if (name) atlas.draw(ctx, name, x, y);
    }
  }

  // ----- actors -----

  private progress(dt: number, dur: number): number {
    return this.fixedP ?? clamp01(dt / dur);
  }

  private drawShadows(dt: number): void {
    const { ctx, prev, cur } = this;
    ctx.fillStyle = 'rgba(8, 5, 4, 0.4)';
    const shadow = (x: number, y: number, wd: number) => {
      const px = Math.round(x * TILE + 8 - wd / 2);
      const py = Math.round(y * TILE + 14);
      ctx.fillRect(px, py, wd, 1);
      ctx.fillRect(px + 1, py + 1, wd - 2, 1);
    };
    const e = easeOut(this.progress(dt, STEP_MS));
    if (!(cur.dead && cur.ev & EV.Fall)) shadow(lerp(prev.hx, cur.hx, e), lerp(prev.hy, cur.hy, e), 10);
    const em = easeOut(this.progress(dt, MON_MS));
    cur.mons.forEach((m, i) => {
      if (!m.alive) return;
      const pm = prev.mons[i] ?? m;
      shadow(lerp(pm.x, m.x, em), lerp(pm.y, m.y, em), m.k === KIND.Brute ? 12 : 10);
    });
  }

  /** Draws the hero; returns the torch light position in game px. */
  private drawHero(now: number, dt: number, beat: number, snap: (v: number) => number, onBeat = 0): [number, number] {
    const { ctx, atlas, prev, cur, result } = this;
    const ev = result ? cur.ev : 0;
    const dash = !!(ev & EV.Dash);
    const p = this.progress(dt, dash ? DASH_MS : STEP_MS);
    const e = easeOut(p);
    let x = lerp(prev.hx, cur.hx, e) * TILE;
    let y = lerp(prev.hy, cur.hy, e) * TILE;
    const mdx = Math.sign(cur.hx - prev.hx);
    const mdy = Math.sign(cur.hy - prev.hy);
    const moved = mdx !== 0 || mdy !== 0;
    let sx = 1;
    let sy = 1;
    let frame = `hero_${this.skin}_idle${Math.floor(beat / 2) % 2}`;
    const skinFrame = (n: string) => `hero_${this.skin}_${n}`;

    if (moved && this.fixedP === null) {
      if (dash) {
        frame = skinFrame('dash');
      } else {
        frame = skinFrame(`step${this.stepParity}`);
        y -= Math.sin(Math.PI * clamp01(dt / STEP_MS)) * 2; // a small hop
      }
      // Stretch along the move, then a soft landing squash.
      const k = (1 - clamp01(dt / 140)) ** 2;
      const land = dt > 90 && dt < 190 ? Math.sin(((dt - 90) / 100) * Math.PI) : 0;
      if (mdx !== 0) {
        sx = 1 + 0.2 * k - 0.05 * land;
        sy = 1 - 0.14 * k + 0.07 * land;
      } else {
        sy = 1 + 0.2 * k - 0.07 * land;
        sx = 1 - 0.14 * k + 0.05 * land;
      }
      if (dt > STEP_MS + 40 && !dash) frame = `hero_${this.skin}_idle${Math.floor(beat / 2) % 2}`;
    } else if (result && this.fixedP === null) {
      // Bumped or attacked in place: a nudge toward the action's direction.
      const a = result.taken.action;
      const nudge = ev & (EV.Hit | EV.Kill) || ev & EV.Bump;
      if (a > 0 && nudge) {
        const [dx, dy] = FACING[(a - 1) & 3]!;
        const amp = ev & (EV.Hit | EV.Kill) ? 5 : 2.5;
        const q = clamp01(dt / 130);
        const n = Math.sin(Math.PI * q) * amp;
        x += dx * n;
        y += dy * n;
        if (ev & (EV.Hit | EV.Kill) && q < 1) frame = skinFrame('step1');
      }
    }
    if (!moved && onBeat > 0) {
      // Standing on the beat: a small dip on the step, feet planted.
      sy *= 1 - 0.08 * onBeat;
      sx *= 1 + 0.04 * onBeat;
    }

    const hurtT = now - this.hurtAt;
    let white = false;
    let alpha = 1;
    if (hurtT < 220) {
      white = hurtT < 70;
      frame = skinFrame('hurt');
    } else if (cur.inv > 0 && !cur.dead && Math.floor(now / 70) % 2 === 0) {
      alpha = 0.45;
    }

    // Falling into a pit: shrink and darken after the step lands.
    if (cur.dead && cur.ev & EV.Fall && this.fixedP === null) {
      const f = clamp01((dt - STEP_MS) / 380);
      sx = sy = 1 - f;
      alpha = 1 - f * 0.6;
      frame = skinFrame('hurt');
      if (f >= 1) return [x + 8, y + 8];
    } else if (cur.dead && this.fixedP === null) {
      // Struck down: flash, then sink and fade.
      frame = skinFrame('hurt');
      const f = clamp01((dt - 90) / 300);
      sy = 1 - 0.45 * f;
      sx = 1 + 0.2 * f;
      alpha = 1 - 0.55 * f;
      white = dt < 90;
    }

    const cx = snap(x);
    const cy = snap(y);
    atlas.draw(ctx, frame, cx, cy, { flipX: this.heroFlip, sx, sy, alpha, white, anchor: cur.dead && cur.ev & EV.Fall ? 'center' : 'feet' });
    // The torch flame sits at (13, 2) of the frame, mirrored when facing left.
    return [x + (this.heroFlip ? 3 : 13), y + 3];
  }

  /**
   * The beat ring at the hero's feet, under the hero: a faint closed ring, and
   * a gold one that closes onto it from RING_OPEN wider as the step nears. A
   * hit flashes it bright and lets it spread for HIT_MS. Returns the ring's
   * centre (game px) for the count-in and the miss mark, or null when the beat
   * is hidden.
   */
  private drawRing(now: number, dt: number): [number, number] | null {
    const bv = this.beatView;
    if (!bv) return null;
    const { ctx, prev, cur } = this;
    const e = easeOut(this.progress(dt, STEP_MS));
    const cx = Math.round(lerp(prev.hx, cur.hx, e) * TILE + 8);
    const cy = Math.round(lerp(prev.hy, cur.hy, e) * TILE + 14);
    if (bv.locking) return [cx, cy];
    // Each ring sits on a dark line a pixel below it, so it reads on any floor.
    const plot = (rx: number, ry: number, color: string, alpha: number) => {
      if (alpha <= 0.01) return;
      const pts = ringPoints(rx, ry);
      ctx.globalAlpha = alpha * 0.55;
      ctx.fillStyle = '#0a0705';
      for (const [x, y] of pts) ctx.fillRect(cx + x, cy + y + 1, 1, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      for (const [x, y] of pts) ctx.fillRect(cx + x, cy + y, 1, 1);
    };
    plot(RING_RX, RING_RY, GOLD, 0.35);
    const p = bv.phase;
    const open = RING_OPEN * p;
    plot(RING_RX * (1 + open), RING_RY * (1 + open), GOLD, 0.5 + 0.5 * (1 - p) ** 2);
    // A hit: the closed ring flashes white over the ring and spreads a pixel or two as it fades.
    const hitT = now - this.hitAt;
    if (hitT >= 0 && hitT < HIT_MS) {
      const f = hitT / HIT_MS;
      plot(RING_RX, RING_RY, '#fff8e8', 1 - f * f);
      plot(RING_RX + 1 + Math.round(3 * f), RING_RY + 1 + Math.round(1.5 * f), GOLD, 0.8 * (1 - f));
    }
    ctx.globalAlpha = 1;
    return [cx, cy];
  }

  /** A small label in the game's font on a dark drop line, in game px. */
  private beatLabel(text: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign, alpha = 1): void {
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    ctx.font = `${size}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(10, 7, 5, 0.85)';
    ctx.fillText(text, x, y + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.globalAlpha = 1;
  }

  /**
   * Above the dark, beside the hero (on the side with more room, never over
   * it): the count-in beats left, or "Ready" while the music locks the grid.
   */
  private drawCountIn(cx: number, cy: number): void {
    const bv = this.beatView;
    if (!bv || (!bv.locking && bv.countIn <= 0)) return;
    const right = cx < (this.w * TILE) / 2;
    const align: CanvasTextAlign = right ? 'left' : 'right';
    if (bv.locking) this.beatLabel('Ready', right ? cx + 10 : cx - 10, cy - 7, 7, INK, align);
    else this.beatLabel(String(bv.countIn), right ? cx + 11 : cx - 11, cy - 7, 11, INK, align);
  }

  /** A stumble's "miss" over the hero's head for at most a beat, drawn under the monsters, the dark and every threat. */
  private drawMiss(now: number, cx: number, cy: number): void {
    const bv = this.beatView;
    if (!bv) return;
    const missT = now - this.missAt;
    const missMs = Math.min(MISS_MS, bv.period);
    if (missT < 0 || missT >= missMs) return;
    const f = missT / missMs;
    this.beatLabel('miss', cx, cy - 19 - Math.round(2 * f), 7, RED, 'center', f < 0.6 ? 1 : 1 - (f - 0.6) / 0.4);
  }

  /**
   * The ghost hero, above the dark so it reads anywhere: a pale silhouette
   * with the skin faintly showing through. It fades out once its run is over.
   */
  private drawGhost(now: number, heroDt: number): void {
    const g = this.ghost;
    if (!g) return;
    const { path } = g;
    const over = g.t >= path.beats;
    const dt = now - g.t0;
    const fade = over ? 1 - clamp01((dt - 120) / 500) : 1;
    if (fade <= 0) return;
    const prev = path.at(g.t - 1);
    const cur = path.at(g.t);
    const dash = !!(cur.ev & EV.Dash);
    const e = easeOut(clamp01(dt / (dash ? DASH_MS : STEP_MS)));
    const x = Math.round(lerp(prev.x, cur.x, e) * TILE);
    const bob = Math.round(Math.sin(now / 260) * 1);
    const y = Math.round(lerp(prev.y, cur.y, e) * TILE) - 1 + bob;
    const moving = (prev.x !== cur.x || prev.y !== cur.y) && dt < STEP_MS + 40;
    const frame = `hero_${this.skin}_${dash && moving ? 'dash' : moving ? 'step0' : `idle${Math.floor(now / 640) % 2}`}`;
    // On the hero's own tile the ghost fades away so the hero stays clean (the split line says "level").
    const he = easeOut(clamp01(heroDt / STEP_MS));
    const hx = lerp(this.prev.hx, this.cur.hx, he) * TILE;
    const hy = lerp(this.prev.hy, this.cur.hy, he) * TILE;
    const sep = clamp01((Math.hypot(hx - x, hy - y) / TILE - 0.3) / 0.6);
    const alpha = fade * 0.75 * sep * sep * (3 - 2 * sep);
    if (alpha <= 0.01) return;
    const sprite = this.ghostSprite(frame);
    const ctx = this.ctx;
    ctx.save();
    if (g.flip) {
      ctx.translate(x + sprite.width, y);
      ctx.scale(-1, 1);
    } else {
      ctx.translate(x, y);
    }
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, 0, 0);
    // A soft additive pass: it glows a little in the dark.
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha * 0.35;
    ctx.drawImage(sprite, 0, 0);
    ctx.restore();
  }

  private ghostSprites = new Map<string, HTMLCanvasElement>();

  /** A hero frame washed in pale moonlight blue, keeping a little of its own shading. */
  private ghostSprite(frame: string): HTMLCanvasElement {
    let c = this.ghostSprites.get(frame);
    if (c) return c;
    const f = this.atlas.frame(frame);
    c = document.createElement('canvas');
    c.width = f.w;
    c.height = f.h;
    const g = c.getContext('2d')!;
    g.drawImage(this.atlas.img, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
    g.globalCompositeOperation = 'source-atop';
    g.globalAlpha = 0.8;
    g.fillStyle = '#c4dcff';
    g.fillRect(0, 0, f.w, f.h);
    this.ghostSprites.set(frame, c);
    return c;
  }

  /**
   * Draws monsters under the light mask. Monsters showing a telegraph (a slime
   * about to act, a gargoyle about to fire) are returned as callbacks to draw
   * above the mask; the rest as callbacks that draw them again above it at an
   * alpha the light level of their spot sets (darkLift).
   */
  private drawMonsters(
    now: number,
    dt: number,
    beat: number,
    snap: (v: number) => number,
  ): { above: (() => void)[]; lift: ((alphaAt: (x: number, y: number) => number) => void)[] } {
    const { ctx, atlas, prev, cur } = this;
    const above: (() => void)[] = [];
    const lift: ((alphaAt: (x: number, y: number) => number) => void)[] = [];
    const e = easeOut(this.progress(dt, MON_MS));
    cur.mons.forEach((m, i) => {
      const pm = prev.mons[i] ?? m;
      if (!m.alive && !pm.alive) return;
      const dying = pm.alive && !m.alive;
      if (dying && (this.fixedP !== null || dt > 320)) return;
      let x = lerp(pm.x, m.x, e) * TILE;
      let y = lerp(pm.y, m.y, e) * TILE;
      const hit = m.hp < pm.hp && this.fixedP === null;
      if (hit && dt < 150) {
        // Knockback: 2 px away from the hero, easing back.
        const kx = Math.sign(m.x - cur.hx);
        const ky = Math.sign(m.y - cur.hy);
        const k = 2 * (1 - dt / 150);
        x += kx * k;
        y += ky * k;
      }
      const flip = m.facing === 3 || ((m.facing === 0 || m.facing === 2) && cur.hx < m.x);
      let frame: string;
      let tele = false;
      switch (m.k) {
        case KIND.Slime:
          tele = actsNext(m, cur.beat) && !dying;
          frame = tele ? 'slime_squash' : `slime_idle${beat % 2}`;
          if (hit || dying) frame = 'slime_hit';
          break;
        case KIND.Archer: {
          const vertical = m.facing === 0 || m.facing === 2;
          const fired = m.cd === 2 && pm.aim;
          frame = m.aim ? (vertical ? 'archer_aim_v' : 'archer_aim_h') : fired ? (vertical ? 'archer_aim_v' : 'archer_fire') : 'archer_idle';
          if (hit || dying) frame = 'archer_hit';
          break;
        }
        case KIND.Brute: {
          const struck = pm.wind === 1 && m.wind === 0;
          frame = m.wind > 0 ? 'brute_windup' : struck && dt < 200 ? 'brute_strike' : 'brute_idle';
          if (hit || dying) frame = 'brute_hit';
          break;
        }
        default:
          tele = actsNext(m, cur.beat);
          frame = tele ? 'gargoyle_glow' : 'gargoyle_idle';
      }
      const white = (hit || dying) && dt < 80;
      let sx = 1;
      let sy = 1;
      let alpha = 1;
      if (dying) {
        const fell = cur.tiles[m.y * this.w + m.x] === T.Pit;
        const f = clamp01((dt - MON_MS) / 200);
        if (fell) {
          sx = sy = 1 - f;
        } else {
          alpha = 1 - f;
          sy = 1 + 0.2 * f;
          sx = 1 - 0.3 * f;
        }
      } else if (m.k === KIND.Slime && tele) {
        // Breathing in before the hop.
        const q = Math.sin(now / 60) * 0.03;
        sx = 1 + q;
      }
      const draw = (a = alpha) => {
        atlas.draw(ctx, frame, snap(x), snap(y), { flipX: flip, sx, sy, alpha: a, white });
        if (m.k === KIND.Brute && m.alive) this.drawShield(m, x, y, a);
      };
      if (tele) {
        above.push(draw);
        return;
      }
      draw();
      lift.push((alphaAt) => {
        const a = alpha * alphaAt(x + 8, y + 8);
        if (a > 0.01) draw(a);
      });
    });
    return { above, lift };
  }

  /** A bronze bar on the side a brute's shield faces (its blocking side). */
  private drawShield(m: Mon, x: number, y: number, alpha = 1): void {
    const { ctx } = this;
    ctx.fillStyle = '#b08d57';
    ctx.globalAlpha = alpha;
    const rx = Math.round(x);
    const ry = Math.round(y);
    switch (m.facing & 3) {
      case 0:
        ctx.fillRect(rx + 3, ry, 10, 1);
        break;
      case 1:
        ctx.fillRect(rx + 15, ry + 3, 1, 10);
        break;
      case 2:
        ctx.fillRect(rx + 3, ry + 15, 10, 1);
        break;
      default:
        ctx.fillRect(rx, ry + 3, 1, 10);
    }
    ctx.globalAlpha = 1;
  }

  // ----- telegraphs and projectiles -----

  /** Tiles an actor covers this frame (both ends while tweening), so floor telegraphs never paint over one. */
  private occupiedTiles(dt: number): Set<number> {
    const { prev, cur, w } = this;
    const tweening = this.fixedP !== null || dt < MON_MS;
    const occ = new Set<number>([cur.hy * w + cur.hx]);
    if (tweening) occ.add(prev.hy * w + prev.hx);
    cur.mons.forEach((m, i) => {
      if (!m.alive) return;
      occ.add(m.y * w + m.x);
      const pm = prev.mons[i];
      if (tweening && pm) occ.add(pm.y * w + pm.x);
    });
    return occ;
  }

  private drawTelegraphs(now: number, dt: number): void {
    const { ctx, atlas, cur, w, h } = this;
    const pulse = 0.65 + 0.35 * Math.cos(((now % 320) / 320) * Math.PI * 2);
    // Spikes about to rise, lifted above the dark. A tile under an actor keeps
    // its unlit copy (drawn with the floor) so the actor stays on top.
    const occ = this.occupiedTiles(dt);
    for (let i = 0; i < cur.tiles.length; i++) {
      if (cur.tiles[i] !== T.Spikes || occ.has(i)) continue;
      const x = i % w;
      const y = Math.floor(i / w);
      if (spikeState(cur.beat, x, y) === 'rattle') {
        const j = Math.sin(now * 0.12 + i) > 0 ? 0.5 : -0.5;
        atlas.draw(ctx, 'spikes_rattle', x * TILE + j, y * TILE);
      }
    }
    for (const m of cur.mons) {
      if (!m.alive) continue;
      if (m.k === KIND.Archer && m.aim) {
        const urgent = m.wind <= 1;
        for (const [ax, ay] of aimLine(w, h, cur.tiles, m)) {
          atlas.draw(ctx, 'aim_dot', ax * TILE, ay * TILE, { alpha: urgent ? 1 : pulse });
          // A second dot a half tile on keeps the line continuous.
          const [dx, dy] = FACING[m.facing & 3]!;
          atlas.draw(ctx, 'aim_dot', ax * TILE - dx * 8, ay * TILE - dy * 8, { alpha: (urgent ? 1 : pulse) * 0.6 });
        }
      }
      if (m.k === KIND.Brute && m.wind > 0) {
        const [dx, dy] = FACING[m.facing & 3]!;
        atlas.draw(ctx, 'target_glow', (m.x + dx) * TILE, (m.y + dy) * TILE, { alpha: m.wind === 1 ? 1 : pulse });
      }
    }
  }

  private trackProjectiles(cur: Snapshot, now: number): void {
    const old = this.projs;
    const used = new Set<number>();
    const next: ProjVis[] = [];
    for (const p of cur.projs) {
      const k = old.findIndex((q, j) => !used.has(j) && q.x + q.dx === p.x && q.y + q.dy === p.y && q.dx === p.dx && q.dy === p.dy && q.fire === p.fire);
      if (k >= 0) {
        used.add(k);
        const q = old[k]!;
        next.push({ ...p, fx: q.tx, fy: q.ty, tx: p.x, ty: p.y });
      } else {
        // Fresh from the shooter's tile: slide out ahead of it.
        next.push({ ...p, fx: p.x, fy: p.y, tx: p.x + p.dx * 0.45, ty: p.y + p.dy * 0.45 });
      }
    }
    // Spent projectiles burst where they stopped.
    old.forEach((q, j) => {
      if (used.has(j)) return;
      const x = (q.tx + q.dx * 0.5) * TILE;
      const y = (q.ty + q.dy * 0.5) * TILE;
      this.fx.puff(['spark0', 'spark1', 'spark2'], x, y, now, 180, { above: true });
      if (q.fire) this.fx.burst(x + 8, y + 8, now, 10, ['#ff8a3d', '#ffd27a', '#c4501f'], { speed: 50 });
    });
    this.projs = next;
  }

  private projPositions(now: number): { x: number; y: number; fire: boolean; p: ProjVis }[] {
    const t = this.fixedP ?? clamp01((now - this.t0) / 150);
    return this.projs.map((p) => ({ x: lerp(p.fx, p.tx, t), y: lerp(p.fy, p.ty, t), fire: p.fire, p }));
  }

  private drawProjectiles(now: number, snap: (v: number) => number): void {
    const { ctx, atlas } = this;
    for (const { x, y, fire, p } of this.projPositions(now)) {
      const px = snap(x * TILE);
      const py = snap(y * TILE);
      if (fire) {
        atlas.draw(ctx, `fireball${Math.floor(now / 90) % 2}`, px, py, { flipX: p.dx < 0 });
      } else if (p.dy === 0) {
        atlas.draw(ctx, 'arrow_h', px, py, { flipX: p.dx < 0 });
      } else {
        atlas.draw(ctx, 'arrow_v', px, py, { flipY: p.dy < 0 });
      }
    }
  }

  // ----- beat effects -----

  private spawnBeatFx(r: BeatResult, now: number): void {
    const { prev, snap: cur, taken } = r;
    const ev = cur.ev;
    const a = taken.action;
    if (a > 0) {
      const dir = ((a - 1) & 3) + 1;
      if (dir === 2) this.heroFlip = false;
      else if (dir === 4) this.heroFlip = true;
    }
    const moved = cur.hx !== prev.hx || cur.hy !== prev.hy;
    if (moved) {
      this.stepParity ^= 1;
      const behind = this.heroFlip ? 4 : -4;
      this.fx.puff(['dust0', 'dust1', 'dust2'], prev.hx * TILE + (prev.hy === cur.hy ? behind : 0), prev.hy * TILE + 1, now, 240, { flipX: this.heroFlip, vy: -3 });
    }
    if (ev & EV.Dash) {
      const steps = Math.max(Math.abs(cur.hx - prev.hx), Math.abs(cur.hy - prev.hy));
      for (let k = 0; k <= steps; k++) {
        const f = steps ? k / (steps + 0.6) : 0;
        this.fx.ghost(`hero_${this.skin}_dash`, lerp(prev.hx, cur.hx, f) * TILE, lerp(prev.hy, cur.hy, f) * TILE, now + k * 25, 200, this.heroFlip);
      }
      this.fx.puff(['dust0', 'dust1', 'dust2'], cur.hx * TILE, cur.hy * TILE + 1, now + 60, 260, { flipX: !this.heroFlip, vy: -3 });
    }
    if (ev & EV.Bump && !(ev & (EV.Hit | EV.Kill)) && a > 0) {
      const [dx, dy] = FACING[(a - 1) & 3]!;
      this.fx.burst(cur.hx * TILE + 8 + dx * 7, cur.hy * TILE + 9 + dy * 7, now, 3, ['#7a6957', '#4a3f36'], { speed: 18, up: 8, dur: 220, above: false });
    }
    // Monster hits and kills.
    cur.mons.forEach((m, i) => {
      const pm = prev.mons[i];
      if (!pm) return;
      const cx = m.x * TILE + 8;
      const cy = m.y * TILE + 8;
      if (pm.alive && !m.alive) {
        const fell = cur.tiles[m.y * this.w + m.x] === T.Pit;
        if (!fell) {
          this.fx.burst(cx, cy, now + MON_MS, 14, MON_COLORS[m.k] ?? ['#fff'], { speed: 55 });
          this.fx.puff(['spark0', 'spark1', 'spark2'], m.x * TILE, m.y * TILE, now, 200, { above: true });
        }
        this.fx.shake(now, 1.5);
      } else if (m.hp < pm.hp) {
        this.fx.puff(['spark0', 'spark1', 'spark2'], (m.x + cur.hx) * 8, (m.y + cur.hy) * 8, now, 180, { above: true });
        this.fx.burst(cx, cy, now, 5, MON_COLORS[m.k] ?? ['#fff'], { speed: 35, dur: 260 });
        this.fx.shake(now, 1);
      }
      if (m.alive && pm.alive && (m.x !== pm.x || m.y !== pm.y) && m.k === KIND.Slime) {
        this.fx.puff(['dust0', 'dust1'], pm.x * TILE, pm.y * TILE + 2, now + 40, 160);
      }
    });
    if (ev & EV.Hurt) {
      this.hurtAt = now;
      this.fx.shake(now, cur.dead ? 4.5 : 3);
      if (cur.dead) this.fx.burst(cur.hx * TILE + 8, cur.hy * TILE + 10, now + 90, 18, ['#d07a6a', '#ff8a3d', '#ffd27a', '#8a4440'], { speed: 60, up: 35, dur: 520 });
      this.fx.burst(cur.hx * TILE + 8, cur.hy * TILE + 8, now, 8, ['#d07a6a', '#8a4440', '#fff8e8'], { speed: 45 });
    }
    if (ev & EV.Crumble) {
      for (let i = 0; i < cur.tiles.length; i++) {
        if (cur.tiles[i] === T.Pit && prev.tiles[i] !== T.Pit) {
          const x = (i % this.w) * TILE + 8;
          const y = Math.floor(i / this.w) * TILE + 8;
          this.fx.burst(x, y, now, 12, ['#6b5a48', '#4a3f36', '#7a6957'], { speed: 25, up: -10, g: 220, dur: 420, above: false, size: 2 });
        }
      }
    }
    if (ev & EV.Chest) {
      this.fx.burst(cur.hx * TILE + 8, cur.hy * TILE + 6, now, 16, ['#ffd27a', '#e8b04a', '#fff8e8'], { speed: 50, up: 30 });
    }
    if (ev & EV.Gate) {
      for (let i = 0; i < cur.tiles.length; i++) {
        const t = cur.tiles[i];
        if ((t === T.Gate || t === T.GateOpen) && t !== prev.tiles[i]) {
          this.fx.burst((i % this.w) * TILE + 8, Math.floor(i / this.w) * TILE + 12, now, 6, ['#b08d57', '#7a6957'], { speed: 20, up: 5, dur: 300, above: false });
        }
      }
    }
    if (ev & EV.Win) {
      this.fx.burst(cur.hx * TILE + 8, cur.hy * TILE + 8, now + 80, 24, ['#5fbf77', '#b6e88f', '#ffd27a', '#fff8e8'], { speed: 70, up: 40, dur: 600 });
    }
  }
}
