// The map. Its first view is today's Daily Descent: the ten floors in order,
// each as a small plan marked cleared, current, next or locked. Its second,
// Rooms, is the world: every room on its cell around the gold hub, drawn in the
// game's pixel style on a canvas (each room as a tiny plan of its own grid),
// with a side panel for the room under the cursor: name, author, par, clears,
// its top three runs, the relic and hero pickers, Play and Race the best.
// The Forge also uses it to pick a free cell for a new room (pick mode), and
// a newly published room pulses on it.

import type { Atlas } from '../render/atlas';
import { RELICS, SKINS, cellKey, popcount, type SkinId, type WorldRoom } from '../game/progress';
import type { DescentMapModel, DescentMapFloor } from './descentmap';

export type MapView = 'descent' | 'rooms';

export interface WorldModel {
  rooms: readonly WorldRoom[];
  offline: boolean;
  /** Star bits per cleared room (chain and this browser). */
  cleared: ReadonlyMap<string, number>;
  unlocked: ReadonlySet<string>;
  /** Grids known so far, for the room plans. */
  grids: ReadonlyMap<string, string>;
  stars: number;
  /** Today's descent floors for the first view (null: the build has no descent). */
  descent?: DescentMapModel | null;
}

export interface RoomDetails {
  author: string;
  par: number;
  clears: number;
  board: { who: string; beats: number; damage: number; relic: number }[];
}

export interface WorldHooks {
  details(id: string): Promise<RoomDetails | null>;
  play(id: string): void;
  race(id: string): void;
  close(): void;
  relics(): { owned: number[]; current: number };
  setRelic(r: number): void;
  skins(): { stars: number; current: SkinId };
  setSkin(s: SkinId): void;
  blip(freq: number): void;
  /** Opens the Forge (the room editor). */
  forge(): void;
  /** Starts a new Daily Descent attempt. */
  descent(): void;
}

/** A free cell the Forge may build on. */
export interface PickCell {
  x: number;
  y: number;
  ring: boolean;
}

interface PickMode {
  cells: Map<string, PickCell>;
  onPick(c: PickCell): void;
  onCancel(): void;
}

const CELL = 32;
const GAP = 10;
const PAD = 14;
const HUB_ID = '';
const PICK = 'pick:';
const pickId = (x: number, y: number) => `${PICK}${x},${y}`;

const C = {
  bg: '#14110f',
  stone: '#4a3f36',
  stoneDark: '#2a2420',
  ink: '#f2e3c6',
  dim: '#7a6957',
  gold: '#e8b04a',
  goldDark: '#8a6a2c',
  flame: '#ff8a3d',
  floor: '#5b4c40',
  wall: '#231d19',
  pit: '#0a0807',
  exit: '#5fbf77',
  hazard: '#c4501f',
  mon: '#d07a6a',
};

const GLYPH: Record<string, string> = {
  '#': C.wall,
  '.': C.floor,
  '@': C.flame,
  E: C.exit,
  '~': C.pit,
  '^': '#8a7a66',
  '%': '#6e5a46',
  _: '#9a8a70',
  '|': '#8a6a2c',
  C: C.gold,
  s: '#7bc96f',
  a: C.mon,
  b: '#9a7bd0',
  g: '#6f93c9',
};

// 7x8 padlock, 5x5 star (1 = ink).
const LOCK = ['..###..', '.#...#.', '.#...#.', '#######', '###.###', '###.###', '#######', '.......'];
const STAR = ['..#..', '.###.', '#####', '.###.', '.#.#.'];

/** A grid's rows as a plan, t px per tile, in the map's glyph colours. */
function plan(rows: readonly string[], t: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = rows[0]!.length * t;
  c.height = rows.length * t;
  const g = c.getContext('2d')!;
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      g.fillStyle = GLYPH[ch] ?? C.floor;
      g.fillRect(x * t, y * t, t, t);
    }),
  );
  return c;
}

const FLOOR_STATE: Record<DescentMapFloor['state'], string> = { cleared: 'Cleared', current: 'You are here', next: 'Next', locked: 'Locked' };
const OBJECTIVE_TEXT = { EXIT: 'Find the exit.', SLAY: 'Slay every foe to open the exit.' } as const;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export class WorldScreen {
  readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly mapBox: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly sub: HTMLElement;
  private readonly title: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly forgeBtn: HTMLButtonElement;
  /** Switches between the two views (Tab). */
  private readonly viewBtn: HTMLButtonElement;
  private readonly floorsBox: HTMLElement;
  private view: MapView = 'rooms';
  private floorSel = 1;
  private model: WorldModel | null = null;
  private picking: PickMode | null = null;
  /** A newly published room: its cell pulses, and its panel links its realm page. */
  private pulse: { x: number; y: number; id?: string; href?: string } | null = null;
  private sel = HUB_ID;
  private scale = 2;
  private origin = { x: 0, y: 0 };
  private bounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  private raf = 0;
  private detailSeq = 0;
  private thumbs = new Map<string, HTMLCanvasElement>();
  isOpen = false;

  constructor(
    private readonly atlas: Atlas,
    private readonly hooks: WorldHooks,
    private readonly spriteEl: (name: string) => HTMLElement,
  ) {
    this.root = el('section', 'world');
    this.root.id = 'world';
    this.root.hidden = true;
    this.root.setAttribute('aria-label', 'Map');
    const head = el('header', 'world-head');
    this.title = el('h2', '', 'World');
    this.sub = el('p', 'world-sub');
    this.forgeBtn = el('button', 'chip gold');
    this.forgeBtn.type = 'button';
    this.forgeBtn.dataset.act = 'forge';
    this.forgeBtn.append(el('kbd', '', 'F'), 'Build a room');
    this.forgeBtn.addEventListener('click', () => this.hooks.forge());
    this.viewBtn = el('button', 'chip gold');
    this.viewBtn.type = 'button';
    this.viewBtn.dataset.act = 'view';
    this.viewBtn.addEventListener('click', () => this.setView(this.view === 'descent' ? 'rooms' : 'descent'));
    const back = el('button', 'chip');
    back.type = 'button';
    back.append(el('kbd', '', 'Esc'), 'Back');
    back.addEventListener('click', () => this.back());
    head.append(this.title, this.sub, this.viewBtn, this.forgeBtn, back);
    this.mapBox = el('div', 'world-map');
    this.canvas = el('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    this.mapBox.append(this.canvas);
    this.floorsBox = el('ol', 'world-floors');
    this.floorsBox.setAttribute('aria-label', "Today's floors");
    this.ctx = this.canvas.getContext('2d')!;
    this.panel = el('aside', 'world-panel');
    this.panel.setAttribute('aria-live', 'polite');
    const body = el('div', 'world-body');
    body.append(this.mapBox, this.floorsBox, this.panel);
    this.foot = el('footer', 'world-foot');
    this.root.append(head, body, this.foot);
    document.body.append(this.root);

    this.canvas.addEventListener('pointermove', (e) => this.hover(e, false));
    this.canvas.addEventListener('click', (e) => this.hover(e, true));
    this.canvas.addEventListener('dblclick', () => this.playSelected());
    addEventListener('keydown', (e) => this.onKey(e));
    addEventListener('resize', () => this.isOpen && this.layout());
  }

  open(model: WorldModel, select?: string, opts: { pulse?: { x: number; y: number; id?: string; href?: string }; view?: MapView } = {}): void {
    this.picking = null;
    this.pulse = opts.pulse ?? null;
    this.view = model.descent && opts.view !== 'rooms' ? 'descent' : 'rooms';
    if (this.view === 'descent') this.floorSel = model.descent!.live?.floor ?? Math.min(model.descent!.bestToday + 1, model.descent!.floors.length);
    this.show(model, select);
  }

  /**
   * Pick mode for the Forge: the free cells glow, the cursor moves over them
   * and Enter (or a click) picks one. Esc cancels.
   */
  pick(model: WorldModel, cells: readonly PickCell[], current: { x: number; y: number } | null, onPick: (c: PickCell) => void, onCancel: () => void): void {
    this.picking = { cells: new Map(cells.map((c) => [pickId(c.x, c.y), c])), onPick, onCancel };
    this.view = 'rooms';
    this.pulse = null;
    const first = current && this.picking.cells.has(pickId(current.x, current.y)) ? current : cells[0];
    this.show(model, first ? pickId(first.x, first.y) : HUB_ID);
  }

  private back(): void {
    const p = this.picking;
    if (!p) return this.hooks.close();
    this.picking = null;
    p.onCancel();
  }

  private show(model: WorldModel, select?: string): void {
    this.model = model;
    this.thumbs.clear();
    const picking = !!this.picking;
    this.root.dataset.mode = picking ? 'pick' : 'browse';
    const floors = this.view === 'descent';
    this.root.dataset.view = this.view;
    this.title.textContent = picking ? 'Choose a cell' : floors ? "Today's descent" : 'Rooms';
    this.forgeBtn.hidden = picking;
    this.viewBtn.hidden = picking || !model.descent;
    this.viewBtn.replaceChildren(el('kbd', '', 'Tab'), floors ? 'Rooms' : "Today's descent");
    this.mapBox.hidden = floors;
    this.floorsBox.hidden = !floors;
    this.foot.textContent = picking
      ? 'Arrows move between the glowing free cells. Enter builds there. Esc goes back to the Forge.'
      : floors
        ? 'Arrows choose a floor. Enter plays the descent from floor 1, or goes back to your floor. Tab shows the rooms. Esc goes back.'
        : 'Arrows choose a room. Enter plays it. G races its best run. Tab shows today\'s descent. F opens the Forge. Esc goes back.';
    if (select !== undefined && (select === HUB_ID || model.rooms.some((r) => r.id === select) || this.picking?.cells.has(select))) this.sel = select;
    else if (!model.rooms.some((r) => r.id === this.sel)) this.sel = this.firstOpen();
    this.root.hidden = false;
    this.isOpen = true;
    document.body.dataset.world = '1';
    this.layout();
    this.renderFloors();
    this.renderPanel();
    cancelAnimationFrame(this.raf);
    const loop = (t: number) => {
      if (!this.isOpen) return;
      this.draw(t);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** New data while open (a clear landed, names arrived): redraw and keep the selection. */
  update(model: WorldModel): void {
    if (!this.isOpen) return;
    const regrid = model.grids.size !== this.model?.grids.size || model.rooms.length !== this.model?.rooms.length;
    this.model = model;
    if (regrid) {
      this.thumbs.clear();
      this.layout();
    }
    this.renderFloors();
    this.renderPanel();
  }

  close(): void {
    this.isOpen = false;
    this.picking = null;
    this.root.hidden = true;
    delete document.body.dataset.world;
    cancelAnimationFrame(this.raf);
  }

  get selected(): string {
    return this.sel;
  }

  private firstOpen(): string {
    const m = this.model!;
    const open = m.rooms.filter((r) => m.unlocked.has(r.id) && !m.cleared.has(r.id));
    const pick = open.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - (Math.abs(b.x) + Math.abs(b.y)))[0];
    return pick?.id ?? m.rooms[0]?.id ?? HUB_ID;
  }

  // ----- input -----

  private onKey(e: KeyboardEvent): void {
    // defaultPrevented: the key that opened the map (handled by the game) must not also close it.
    if (!this.isOpen || e.repeat || e.defaultPrevented) return;
    const dirs: Record<string, [number, number]> = {
      ArrowUp: [0, -1],
      KeyW: [0, -1],
      ArrowDown: [0, 1],
      KeyS: [0, 1],
      ArrowLeft: [-1, 0],
      KeyA: [-1, 0],
      ArrowRight: [1, 0],
      KeyD: [1, 0],
    };
    if (e.code === 'Tab' && !this.picking && this.model?.descent) {
      e.preventDefault();
      this.setView(this.view === 'descent' ? 'rooms' : 'descent');
      return;
    }
    const d = dirs[e.code];
    if (d) {
      e.preventDefault();
      if (this.view === 'descent') this.moveFloor(d[0] + d[1]);
      else this.move(d[0], d[1]);
      return;
    }
    // Let a focused panel button take Enter itself.
    if (e.code === 'Enter' && !(document.activeElement instanceof HTMLButtonElement && this.panel.contains(document.activeElement))) {
      e.preventDefault();
      this.playSelected();
    } else if (e.code === 'KeyG' && !this.picking && this.view === 'rooms') {
      e.preventDefault();
      this.raceSelected();
    } else if (e.code === 'KeyF' && !this.picking) {
      e.preventDefault();
      this.hooks.forge();
    } else if (e.code === 'Escape' || (e.code === 'KeyM' && !this.picking)) {
      e.preventDefault();
      this.back();
    }
  }

  private cellOf(id: string): { x: number; y: number } {
    if (id === HUB_ID) return { x: 0, y: 0 };
    const p = this.picking?.cells.get(id);
    if (p) return { x: p.x, y: p.y };
    const r = this.model!.rooms.find((x) => x.id === id);
    return r ? { x: r.x, y: r.y } : { x: 0, y: 0 };
  }

  /** Moves to the nearest cell in a direction (straight ahead first, then off-axis). */
  private move(dx: number, dy: number): void {
    const m = this.model;
    if (!m) return;
    const from = this.cellOf(this.sel);
    const cells = [
      { id: HUB_ID, x: 0, y: 0 },
      ...m.rooms.map((r) => ({ id: r.id, x: r.x, y: r.y })),
      ...[...(this.picking?.cells.values() ?? [])].map((c) => ({ id: pickId(c.x, c.y), x: c.x, y: c.y })),
    ];
    let best: { id: string; score: number } | null = null;
    for (const c of cells) {
      const along = (c.x - from.x) * dx + (c.y - from.y) * dy;
      if (along <= 0) continue;
      const across = Math.abs((c.x - from.x) * dy) + Math.abs((c.y - from.y) * dx);
      const score = along + across * 2;
      if (!best || score < best.score) best = { id: c.id, score };
    }
    if (best) {
      this.sel = best.id;
      this.hooks.blip(520);
      this.renderPanel();
    }
  }

  private cellAt(e: MouseEvent): string | null {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const gx = ((e.clientX - rect.left) * dpr - this.origin.x) / this.scale;
    const gy = ((e.clientY - rect.top) * dpr - this.origin.y) / this.scale;
    const step = CELL + GAP;
    const cx = Math.floor(gx / step);
    const cy = Math.floor(gy / step);
    if (gx - cx * step > CELL || gy - cy * step > CELL) return null;
    const x = cx + this.bounds.minX;
    const y = cy + this.bounds.minY;
    if (x === 0 && y === 0) return HUB_ID;
    if (this.picking?.cells.has(pickId(x, y))) return pickId(x, y);
    return this.model?.rooms.find((r) => r.x === x && r.y === y)?.id ?? null;
  }

  private hover(e: MouseEvent, click: boolean): void {
    const id = this.cellAt(e);
    this.canvas.style.cursor = id === null ? 'default' : 'pointer';
    if (id === null || (!click && id === this.sel)) return;
    if (id !== this.sel) {
      this.sel = id;
      this.renderPanel();
    }
  }

  private playSelected(): void {
    if (this.view === 'descent' && !this.picking) return this.descentGo();
    if (this.picking) {
      const c = this.picking.cells.get(this.sel);
      if (!c) return this.hooks.blip(180);
      const p = this.picking;
      this.hooks.blip(880);
      this.picking = null;
      p.onPick(c);
      return;
    }
    const m = this.model;
    if (!m || this.sel === HUB_ID || !m.unlocked.has(this.sel)) {
      this.hooks.blip(180);
      return;
    }
    this.hooks.play(this.sel);
  }

  private raceSelected(): void {
    const btn = this.panel.querySelector<HTMLButtonElement>('[data-act="race"]');
    if (!btn || btn.disabled) {
      this.hooks.blip(180);
      return;
    }
    this.hooks.race(this.sel);
  }

  // ----- layout and drawing -----

  private layout(): void {
    const m = this.model;
    if (!m) return;
    const extra = [...(this.picking?.cells.values() ?? [])];
    const xs = [0, ...m.rooms.map((r) => r.x), ...extra.map((c) => c.x)];
    const ys = [0, ...m.rooms.map((r) => r.y), ...extra.map((c) => c.y)];
    this.bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    const cols = this.bounds.maxX - this.bounds.minX + 1;
    const rows = this.bounds.maxY - this.bounds.minY + 1;
    const gw = cols * CELL + (cols - 1) * GAP + PAD * 2;
    const gh = rows * CELL + (rows - 1) * GAP + PAD * 2;
    const dpr = window.devicePixelRatio || 1;
    const box = this.mapBox.getBoundingClientRect();
    const fit = Math.floor(Math.min((box.width * dpr) / gw, (box.height * dpr) / gh));
    // Never below 2 device px per art px: a large world scrolls instead.
    this.scale = Math.max(Math.round(2 * dpr), Math.min(fit, Math.round(5 * dpr)));
    const W = Math.max(Math.round(box.width * dpr), gw * this.scale);
    const H = Math.max(Math.round(box.height * dpr), gh * this.scale);
    this.canvas.width = W;
    this.canvas.height = H;
    this.canvas.style.width = `${W / dpr}px`;
    this.canvas.style.height = `${H / dpr}px`;
    this.origin = {
      x: Math.round((W - gw * this.scale) / 2) + PAD * this.scale,
      y: Math.round((H - gh * this.scale) / 2) + PAD * this.scale,
    };
  }

  private cellPos(x: number, y: number): [number, number] {
    return [(x - this.bounds.minX) * (CELL + GAP), (y - this.bounds.minY) * (CELL + GAP)];
  }

  private draw(now: number): void {
    const m = this.model!;
    const { ctx, scale: s } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(s, 0, 0, s, this.origin.x, this.origin.y);

    const at = new Map<string, WorldRoom>();
    for (const r of m.rooms) at.set(cellKey(r.x, r.y), r);
    const present = (x: number, y: number) => (x === 0 && y === 0) || at.has(cellKey(x, y));
    const lit = (x: number, y: number) => (x === 0 && y === 0) || (() => {
      const r = at.get(cellKey(x, y));
      return !!r && !r.hidden && (m.unlocked.has(r.id) || m.cleared.has(r.id));
    })();

    // Corridors first, under the cells: a short floor passage between neighbours.
    const cells: [number, number][] = [[0, 0], ...m.rooms.map((r) => [r.x, r.y] as [number, number])];
    for (const [x, y] of cells) {
      for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
        if (!present(x + dx, y + dy)) continue;
        const [px, py] = this.cellPos(x, y);
        const open = lit(x, y) && lit(x + dx, y + dy);
        ctx.fillStyle = C.stoneDark;
        if (dx) ctx.fillRect(px + CELL - 1, py + CELL / 2 - 4, GAP + 2, 8);
        else ctx.fillRect(px + CELL / 2 - 4, py + CELL - 1, 8, GAP + 2);
        ctx.fillStyle = open ? C.floor : '#30281f';
        if (dx) ctx.fillRect(px + CELL - 1, py + CELL / 2 - 2, GAP + 2, 4);
        else ctx.fillRect(px + CELL / 2 - 2, py + CELL - 1, 4, GAP + 2);
      }
    }

    // The hub: a gold cell with a burning torch.
    {
      const [px, py] = this.cellPos(0, 0);
      this.frame(px, py, C.gold, C.goldDark);
      ctx.fillStyle = '#2b2116';
      ctx.fillRect(px + 3, py + 3, CELL - 6, CELL - 6);
      this.atlas.draw(ctx, `torch${Math.floor(now / 110) % 3}`, px + 8, py + 6);
      const glow = 0.18 + 0.06 * Math.sin(now / 300);
      ctx.fillStyle = `rgba(255, 170, 80, ${glow})`;
      ctx.fillRect(px + 6, py + 6, CELL - 12, CELL - 12);
    }

    for (const r of m.rooms) {
      const [px, py] = this.cellPos(r.x, r.y);
      if (r.hidden) {
        this.frame(px, py, '#2a2420', '#1b1714');
        ctx.fillStyle = '#211b17';
        ctx.fillRect(px + 3, py + 3, CELL - 6, CELL - 6);
        ctx.fillStyle = C.stone;
        for (const [rx, ry, rw] of [[6, 18, 6], [14, 21, 8], [9, 12, 4], [20, 15, 5]] as const) ctx.fillRect(px + rx, py + ry, rw, 3);
        continue;
      }
      const stars = m.cleared.get(r.id);
      const open = m.unlocked.has(r.id) || stars !== undefined;
      const cleared = stars !== undefined;
      this.frame(px, py, cleared ? '#b08d57' : open ? '#8a7560' : '#3a312a', cleared ? '#5d4a2e' : '#1b1714');
      ctx.fillStyle = '#0f0c0a';
      ctx.fillRect(px + 3, py + 3, CELL - 6, CELL - 6);
      const thumb = this.thumb(r.id);
      if (thumb) {
        ctx.globalAlpha = open ? 1 : 0.28;
        ctx.drawImage(thumb, px + Math.round((CELL - thumb.width) / 2), py + 4 + Math.round(((cleared ? 18 : 24) - thumb.height) / 2));
        ctx.globalAlpha = 1;
      }
      if (!open) this.pixels(LOCK, px + 12, py + 11, C.dim, '#0f0c0a');
      if (cleared) {
        // Three star slots along the bottom: clear, flawless, par.
        ctx.fillStyle = 'rgba(15, 12, 10, 0.85)';
        ctx.fillRect(px + 4, py + CELL - 10, CELL - 8, 7);
        for (let i = 0; i < 3; i++) this.pixels(STAR, px + 6 + i * 7, py + CELL - 9, stars! & (1 << i) ? C.gold : '#3a312a');
      } else if (open) {
        // An open, uncleared room breathes a little torchlight.
        const a = 0.1 + 0.08 * Math.sin(now / 400 + r.x + r.y * 3);
        ctx.fillStyle = `rgba(255, 138, 61, ${a})`;
        ctx.fillRect(px + 3, py + 3, CELL - 6, CELL - 6);
      }
    }

    // Pick mode: free cells as glowing dashed outlines with a plus.
    if (this.picking) {
      const a = 0.55 + 0.35 * Math.sin(now / 260);
      for (const c of this.picking.cells.values()) {
        const [px, py] = this.cellPos(c.x, c.y);
        ctx.fillStyle = 'rgba(255, 138, 61, 0.07)';
        ctx.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);
        ctx.fillStyle = `rgba(255, 138, 61, ${a})`;
        for (let i = 0; i < CELL; i += 4) {
          ctx.fillRect(px + i, py, 2, 1);
          ctx.fillRect(px + i, py + CELL - 1, 2, 1);
          ctx.fillRect(px, py + i, 1, 2);
          ctx.fillRect(px + CELL - 1, py + i, 1, 2);
        }
        ctx.fillRect(px + CELL / 2 - 3, py + CELL / 2 - 1, 6, 2);
        ctx.fillRect(px + CELL / 2 - 1, py + CELL / 2 - 3, 2, 6);
        if (c.ring) this.pixels(STAR, px + 3, py + 3, C.gold);
      }
    }

    // A newly published room: gold rings that spread out from it.
    if (this.pulse) {
      const [px, py] = this.cellPos(this.pulse.x, this.pulse.y);
      for (let k = 0; k < 2; k++) {
        const t = ((now / 1400 + k / 2) % 1 + 1) % 1;
        const r = Math.round(t * 9);
        ctx.fillStyle = `rgba(232, 176, 74, ${(1 - t) * 0.9})`;
        ctx.fillRect(px - r, py - r, CELL + 2 * r, 1);
        ctx.fillRect(px - r, py + CELL + r - 1, CELL + 2 * r, 1);
        ctx.fillRect(px - r, py - r, 1, CELL + 2 * r);
        ctx.fillRect(px + CELL + r - 1, py - r, 1, CELL + 2 * r);
      }
    }

    // The cursor: flame brackets that breathe.
    const sel = this.cellOf(this.sel);
    const [sx, sy] = this.cellPos(sel.x, sel.y);
    const o = 2 + Math.round((Math.sin(now / 180) + 1) / 2);
    ctx.fillStyle = C.flame;
    for (const [cx, cy, fx, fy] of [
      [sx - o, sy - o, 1, 1],
      [sx + CELL + o - 1, sy - o, -1, 1],
      [sx - o, sy + CELL + o - 1, 1, -1],
      [sx + CELL + o - 1, sy + CELL + o - 1, -1, -1],
    ] as const) {
      ctx.fillRect(fx > 0 ? cx : cx - 4, cy, 5, 1);
      ctx.fillRect(cx, fy > 0 ? cy : cy - 4, 1, 5);
    }
  }

  /** A 2 px bevelled frame. */
  private frame(px: number, py: number, light: string, dark: string): void {
    const ctx = this.ctx;
    ctx.fillStyle = dark;
    ctx.fillRect(px, py, CELL, CELL);
    ctx.fillStyle = light;
    ctx.fillRect(px, py, CELL - 1, 1);
    ctx.fillRect(px, py, 1, CELL - 1);
    ctx.fillRect(px + 1, py + 1, CELL - 3, 1);
    ctx.fillRect(px + 1, py + 1, 1, CELL - 3);
  }

  private pixels(rows: string[], x: number, y: number, color: string, outline?: string): void {
    const ctx = this.ctx;
    if (outline) {
      ctx.fillStyle = outline;
      rows.forEach((row, j) => [...row].forEach((c, i) => c === '#' && ctx.fillRect(x + i - 1, y + j - 1, 3, 3)));
    }
    ctx.fillStyle = color;
    rows.forEach((row, j) => [...row].forEach((c, i) => c === '#' && ctx.fillRect(x + i, y + j, 1, 1)));
  }

  /** The room's grid as a tiny plan, 1 or 2 px per tile. */
  private thumb(id: string): HTMLCanvasElement | null {
    const cached = this.thumbs.get(id);
    if (cached) return cached;
    const grid = this.model?.grids.get(id);
    if (!grid) return null;
    const rows = grid.replace(/^\n/, '').split('\n');
    const w = rows[0]!.length;
    const h = rows.length;
    const c = plan(rows, Math.max(1, Math.min(2, Math.floor((CELL - 8) / w), Math.floor((CELL - 10) / h))));
    this.thumbs.set(id, c);
    return c;
  }

  // ----- the panel -----

  private renderPanel(): void {
    const m = this.model;
    if (!m) return;
    if (this.view === 'descent' && m.descent && !this.picking) return this.renderDescentPanel(m.descent);
    const seq = ++this.detailSeq;
    const p = this.panel;
    p.replaceChildren();
    const cleared = [...m.cleared.keys()].filter((id) => m.rooms.some((r) => r.id === id)).length;
    this.sub.textContent = `${m.rooms.length} rooms. ${cleared} cleared. ${m.stars} ${m.stars === 1 ? 'star' : 'stars'}.${m.offline ? ' Offline: playing the launch rooms.' : ''}`;
    if (this.picking) return this.renderPickPanel(p);

    if (this.sel === HUB_ID) {
      p.append(el('h3', '', 'The Hub'), el('p', 'meta', 'Every path starts here.'), el('p', 'state', 'Rooms next to the hub are open to everyone. Clear a room to open the rooms beside it.'));
      this.pickers(p);
      return;
    }
    const r = m.rooms.find((x) => x.id === this.sel);
    if (!r) return;
    const stars = m.cleared.get(r.id);
    const open = m.unlocked.has(r.id) || stars !== undefined;
    p.append(el('h3', '', r.hidden ? 'Sealed room' : r.name));
    const meta = el('p', 'meta', m.offline ? 'Launch room' : 'Loading...');
    p.append(meta);
    if (this.pulse?.id === r.id && this.pulse.href) {
      const a = Object.assign(el('a', '', 'its page on gno.land'), { href: this.pulse.href, target: '_blank', rel: 'noopener' });
      const fresh = el('p', 'state done', 'Just published. See ');
      fresh.append(a, '.');
      p.append(fresh);
    }
    let state: string;
    if (r.hidden) state = 'Sealed by the hub admin. It still counts as a path for those who cleared it.';
    else if (stars !== undefined) {
      const got = [stars & 2 ? 'flawless' : '', stars & 4 ? 'on par' : ''].filter(Boolean);
      state = `Cleared, ${popcount(stars)} of 3 stars${got.length ? ` (${got.join(', ')})` : ''}.`;
    } else if (open) state = 'Open. Not cleared yet.';
    else state = 'Locked. Clear a room next to it to open it.';
    const st = el('p', `state${!open ? ' locked' : stars !== undefined ? ' done' : ''}`, state);
    p.append(st);

    const board = el('div', 'board');
    board.append(el('h4', '', 'Best runs'));
    const list = el('ol');
    board.append(list);
    p.append(board);

    const actions = el('div', 'actions');
    const play = el('button', 'primary');
    play.type = 'button';
    play.dataset.act = 'play';
    play.append(el('kbd', '', 'Enter'), 'Play');
    play.disabled = !open || r.hidden;
    play.addEventListener('click', () => this.playSelected());
    const race = el('button');
    race.type = 'button';
    race.dataset.act = 'race';
    race.append(el('kbd', '', 'G'), 'Race the best');
    race.disabled = true;
    race.addEventListener('click', () => this.raceSelected());
    actions.append(play, race);
    p.append(actions);
    this.pickers(p);

    if (m.offline) {
      list.replaceWith(el('p', 'quiet', 'Boards need gno.land. Offline for now.'));
      meta.textContent = 'Launch room';
      return;
    }
    list.append(el('li', 'quiet', 'Loading...'));
    void this.hooks.details(r.id).then((d) => {
      if (seq !== this.detailSeq) return;
      if (!d) {
        meta.textContent = '';
        list.replaceChildren(el('li', 'quiet', 'Could not reach gno.land.'));
        return;
      }
      meta.textContent = `By ${d.author}. Par ${d.par}. ${d.clears} ${d.clears === 1 ? 'clear' : 'clears'}.`;
      list.replaceChildren();
      if (d.board.length === 0) list.append(el('li', 'quiet', 'No runs yet. Be the first.'));
      for (const [i, b] of d.board.slice(0, 3).entries()) {
        const li = el('li');
        li.append(el('span', 'rank', String(i + 1)), el('span', 'who', b.who), el('span', 'beats', `${b.beats} beats`));
        if (b.relic) li.append(this.spriteEl(RELICS[b.relic]!.sprite));
        list.append(li);
      }
      race.disabled = !open || d.board.length === 0;
    });
  }

  // ----- today's descent -----

  private setView(v: MapView): void {
    if (!this.model || this.picking || (v === 'descent' && !this.model.descent) || v === this.view) return;
    this.hooks.blip(660);
    this.view = v;
    this.show(this.model);
  }

  private moveFloor(d: number): void {
    const n = this.model?.descent?.floors.length ?? 0;
    const next = Math.min(n, Math.max(1, this.floorSel + Math.sign(d)));
    if (next === this.floorSel) return;
    this.floorSel = next;
    this.hooks.blip(520);
    this.renderFloors();
    this.renderPanel();
  }

  /** Enter in the descent view: back to the live attempt's floor, or a new attempt from floor 1. */
  private descentGo(): void {
    if (this.model?.descent?.live) return this.hooks.close();
    this.hooks.descent();
  }

  /** The floors as a list of plans, floor 1 at the top. */
  private renderFloors(): void {
    const d = this.model?.descent;
    if (this.view !== 'descent' || !d) return;
    this.floorsBox.replaceChildren(
      ...d.floors.map((f) => {
        const li = el('li', `floor ${f.state}${f.n === this.floorSel ? ' sel' : ''}`);
        li.dataset.floor = String(f.n);
        const rows = f.grid.replace(/^\n/, '').split('\n');
        const p = plan(rows, Math.max(1, Math.min(5, Math.floor(120 / rows[0]!.length), Math.floor(60 / rows.length))));
        p.setAttribute('aria-hidden', 'true');
        const text = el('div', 'floor-text');
        text.append(el('b', '', `Floor ${f.n}`), el('span', 'state', f.state === 'cleared' && f.best !== null ? `Cleared in ${f.best} beats` : FLOOR_STATE[f.state]));
        if (f.chest) text.append(el('span', 'chest', 'Chest'));
        li.append(p, text);
        li.addEventListener('click', () => {
          this.floorSel = f.n;
          this.renderFloors();
          this.renderPanel();
        });
        li.addEventListener('dblclick', () => this.descentGo());
        return li;
      }),
    );
    this.floorsBox.querySelector('.sel')?.scrollIntoView?.({ block: 'nearest' });
  }

  private renderDescentPanel(d: DescentMapModel): void {
    const p = this.panel;
    p.replaceChildren();
    const f = d.floors[this.floorSel - 1];
    const date = new Date(d.day * 86400000).toISOString().slice(0, 10);
    this.sub.textContent = `${date}. The same ten floors for everyone, new at 00:00 UTC.`;
    if (f) {
      p.append(el('h3', '', `Floor ${f.n}`), el('p', 'meta', `${f.pattern[0]!.toUpperCase()}${f.pattern.slice(1)}. ${OBJECTIVE_TEXT[f.objective]}${f.chest ? ' A chest holds a relic.' : ''}`));
      const state =
        f.state === 'cleared'
          ? `Cleared today${f.best !== null ? `, best ${f.best} beats` : ''}.`
          : f.state === 'current'
            ? 'Your attempt is on this floor.'
            : f.state === 'next'
              ? 'Your next floor. Reach it in one attempt from floor 1.'
              : 'Locked until an attempt reaches it.';
      p.append(el('p', `state${f.state === 'locked' ? ' locked' : f.state === 'cleared' ? ' done' : ''}`, state));
    }
    p.append(el('p', 'quiet', d.bestToday > 0 ? `Your best today: ${d.bestToday} of ${d.floors.length} floors.` : 'No floors cleared today yet.'));
    const actions = el('div', 'actions');
    const go = el('button', 'primary');
    go.type = 'button';
    go.dataset.act = 'descent';
    go.append(el('kbd', '', 'Enter'), d.live ? `Back to floor ${d.live.floor}` : "Play today's descent");
    go.addEventListener('click', () => this.descentGo());
    actions.append(go);
    if (d.live) {
      const fresh = el('button');
      fresh.type = 'button';
      fresh.dataset.act = 'restart';
      fresh.textContent = 'New attempt';
      fresh.addEventListener('click', () => this.hooks.descent());
      actions.append(fresh);
    }
    p.append(actions);
  }

  private renderPickPanel(p: HTMLElement): void {
    const m = this.model!;
    const pick = this.picking!;
    this.sub.textContent = `${pick.cells.size} free ${pick.cells.size === 1 ? 'cell' : 'cells'} touch the world.`;
    const c = pick.cells.get(this.sel);
    if (c) {
      p.append(el('h3', '', `Cell ${c.x}, ${c.y}`));
      p.append(el('p', 'state done', 'Free. Your room would open here, next to the rooms around it.'));
      if (c.ring) p.append(el('p', 'quiet', 'A cell beside the hub: only the hub admin can publish here.'));
      const actions = el('div', 'actions');
      const go = el('button', 'primary');
      go.type = 'button';
      go.dataset.act = 'pick';
      go.append(el('kbd', '', 'Enter'), 'Build here');
      go.addEventListener('click', () => this.playSelected());
      actions.append(go);
      p.append(actions);
      return;
    }
    if (this.sel === HUB_ID) {
      p.append(el('h3', '', 'The Hub'), el('p', 'state', 'Pick a glowing cell. A new room has to touch the world.'));
      return;
    }
    const r = m.rooms.find((x) => x.id === this.sel);
    p.append(el('h3', '', r ? (r.hidden ? 'Sealed room' : r.name) : 'Taken'), el('p', 'state locked', 'This cell is taken. Pick a glowing one.'));
  }

  /** Relic and hero pickers: owned relics only, locked skins show their star price. */
  private pickers(p: HTMLElement): void {
    const relics = this.hooks.relics();
    const rel = el('div', 'picker');
    rel.append(el('h4', '', 'Relic for the next run'));
    const ropts = el('div', 'opts');
    const choices = [0, ...relics.owned];
    for (const r of choices) {
      const b = el('button', `opt${relics.current === r ? ' on' : ''}`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(relics.current === r));
      if (r) b.append(this.spriteEl(RELICS[r]!.sprite));
      b.append(r ? RELICS[r]!.name : 'None');
      if (r) b.title = RELICS[r]!.note;
      b.addEventListener('click', () => {
        this.hooks.setRelic(r);
        this.renderPanel();
      });
      ropts.append(b);
    }
    rel.append(ropts);
    if (relics.owned.length === 0) rel.append(el('p', 'quiet', 'Open a chest to find a relic.'));
    p.append(rel);

    const sk = this.hooks.skins();
    const hero = el('div', 'picker');
    hero.append(el('h4', '', 'Hero'));
    const hopts = el('div', 'opts skins');
    for (const s of SKINS) {
      const locked = sk.stars < s.stars;
      const b = el('button', `opt skin${sk.current === s.id ? ' on' : ''}${locked ? ' locked' : ''}`);
      b.type = 'button';
      b.disabled = locked;
      b.setAttribute('aria-pressed', String(sk.current === s.id));
      b.append(this.spriteEl(`hero_${s.id}_idle0`), locked ? `${s.stars} stars` : s.name);
      b.title = locked ? `${s.name}: unlocks at ${s.stars} stars` : s.name;
      b.addEventListener('click', () => {
        this.hooks.setSkin(s.id);
        this.renderPanel();
      });
      hopts.append(b);
    }
    hero.append(hopts);
    p.append(hero);
  }
}
