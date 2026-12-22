// The Forge: Torchbeat's room editor, where the community digs the shared
// dungeon. Paint a room with the game's own tiles and monsters, test-play it
// in the real game loop (the clear becomes the proof and par), pick a free
// cell on the World map, ask the hub's CheckRoom (free, through qeval), then
// export room.gno and gnomod.toml with the gnokey commands, watch the package
// go live and publish it. The draft lives in localStorage while editing.
//
// Loaded on demand (dynamic import from the shell). The model is draft.ts,
// the package text export.ts, the chain side publish.ts; this file is DOM.

import {
  History,
  LIMITS,
  counts,
  deserialize,
  glyphAt,
  gridOf,
  isMonster,
  mapKey,
  metaAt,
  newDraft,
  paint,
  proofState,
  propsOf,
  recordProof,
  resize,
  restoreProof,
  SEALED_AT,
  sanitizeLine,
  sanitizeLore,
  sanitizeName,
  serialize,
  setMeta,
  validate,
  type Draft,
  type Glyph,
  type Issue,
  type MapState,
} from './draft';
import { exportRoom, gnokeyCommands, isAddress, roomRealmUrl, slugFor, type ExportedRoom } from './export';
import {
  PkgWatch,
  candidateCells,
  cellProblem,
  checkPlacement,
  checkText,
  confirmDeployed,
  hubOwner,
  pkgStatusText,
  publishGate,
  publishWithAdena as sendPublish,
  type Cell,
  type Placement,
  type PkgUpdate,
} from './publish';
import { adenaConnect, ensureNetwork, getAdena } from '../chain/adena';
import { requireHub, type ChainConfig } from '../chain/config';
import { TxError, type Rpc } from '../chain/rpc';
import type { Room } from '../game/rooms';
import { RELICS } from '../game/progress';
import type { SimApi } from '../game/simbridge';
import type { Atlas } from '../render/atlas';
import { tileHash, wallSprite } from '../render/scene';
import type { PickCell } from '../ui/world';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Tool = Glyph | 'select';

const DRAFT_KEY = 'torchbeat/forge/draft/v1';
const META_KEY = 'torchbeat/forge/meta/v1';
/** The room ID a test-play runs under: never a realm path, so it is never saved or claimed. */
export const TEST_ROOM_ID = 'forge:draft';
const TILE = 16;

export interface ForgeDeps {
  sim: SimApi;
  atlas: Atlas;
  cfg: ChainConfig;
  rpc: Rpc;
  storage: Store;
  spriteEl(name: string): HTMLElement;
  /** The signed-in player's address, if any. */
  account(): string | null;
  /** The rooms on the world map (for free cells), and whether that map came from the chain. */
  world(): { rooms: readonly Cell[]; online: boolean };
  /** Reloads World() from the chain so free cells are current. */
  refreshWorld(): Promise<void>;
  /** Opens the World map in pick mode; resolves with the chosen free cell, or null if cancelled. */
  pickCell(cells: PickCell[], current: Cell | null): Promise<PickCell | null>;
  /** Plays the draft in the real game loop. */
  testPlay(room: Room): void;
  /** Leaves the Forge (back to the game). */
  close(): void;
  /** The room is on the map: refresh the world and show it pulsing there. */
  published(roomID: string, cell: Cell): void;
  notice(text: string, tone?: 'info' | 'bad' | 'ok'): void;
  blip(freq: number): void;
  /** Set only in a local dev build: publishes with the dev key instead of Adena. */
  devPublish?: (pkgPath: string, x: number, y: number) => Promise<string>;
}

/** Side state kept with the draft: who the author is, the chosen cell, the gnokey key name, what was published. */
interface Meta {
  author: string;
  cell: Cell | null;
  keyName: string;
  published: string | null;
}

interface PaletteItem {
  g: Glyph;
  label: string;
  key: string;
  sprite: string;
  note: string;
}

const TILE_ITEMS: PaletteItem[] = [
  { g: '#', label: 'Wall', key: '1', sprite: 'wall0', note: 'Blocks the way and stops arrows.' },
  { g: '.', label: 'Floor', key: '2', sprite: 'floor0', note: 'Open ground. Right-click paints it too.' },
  { g: '~', label: 'Pit', key: '3', sprite: 'pit', note: 'Whatever ends a beat on it falls. A dash crosses one.' },
  { g: '^', label: 'Spikes', key: '4', sprite: 'spikes_up', note: 'Rise two beats in four, in a wave across the floor.' },
  { g: '%', label: 'Crumble', key: '5', sprite: 'crumble0', note: 'Turns to pit one beat after the hero leaves it.' },
  { g: '_', label: 'Plate', key: '6', sprite: 'plate_up', note: 'While anyone stands on a plate, every gate is open.' },
  { g: '|', label: 'Gate', key: '7', sprite: 'gate_closed', note: 'Closed unless a plate is held.' },
  { g: 'C', label: 'Chest', key: '8', sprite: 'chest_closed', note: 'Holds one relic for the first clear. One per room.' },
  { g: '@', label: 'Start', key: '9', sprite: 'hero_ember_idle0', note: 'Where the hero wakes. One per room.' },
  { g: 'E', label: 'Exit', key: '0', sprite: 'exit_open', note: 'Reach it to clear. In a Slay room it opens once every foe is down.' },
];

const MONSTER_ITEMS: PaletteItem[] = [
  { g: 's', label: 'Slime', key: 'S', sprite: 'slime_idle0', note: '1 heart. Steps toward the hero every 2 beats; phase picks which beats.' },
  { g: 'a', label: 'Archer', key: 'A', sprite: 'archer_idle', note: '1 heart. Turns and aims when it sees the hero on a row or column. Phase does nothing.' },
  { g: 'b', label: 'Brute', key: 'B', sprite: 'brute_idle', note: '2 hearts. The shield faces its way until it moves. Acts every 2 beats.' },
  { g: 'g', label: 'Gargoyle', key: 'G', sprite: 'gargoyle_idle', note: 'Cannot die. Fires a fireball its way every 4 beats; phase picks which.' },
];

const ITEMS = [...TILE_ITEMS, ...MONSTER_ITEMS];
const FACINGS = ['N', 'E', 'S', 'W'] as const;

const TILE_SPRITE: Partial<Record<string, string>> = {
  '~': 'pit',
  '^': 'spikes_up',
  '%': 'crumble0',
  _: 'plate_up',
  '|': 'gate_closed',
  C: 'chest_closed',
  E: 'exit_open',
};
const MON_SPRITE: Record<string, string> = { s: 'slime_idle0', a: 'archer_idle', b: 'brute_idle', g: 'gargoyle_idle' };

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { cls?: string; data?: Record<string, string> } = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  const { cls, data, ...rest } = props;
  if (cls) e.className = cls;
  Object.assign(e, rest);
  if (data) for (const [k, v] of Object.entries(data)) e.dataset[k] = v;
  e.append(...kids);
  return e;
}

const btn = (label: (Node | string)[], act: string, cls = '') => h('button', { type: 'button', cls, data: { act } }, ...label);
const kbd = (k: string) => h('kbd', {}, k);

function readMeta(store: Store): Meta {
  const def: Meta = { author: '', cell: null, keyName: 'mykey', published: null };
  try {
    const j = JSON.parse(store.getItem(META_KEY) ?? 'null') as Partial<Meta> | null;
    if (!j || typeof j !== 'object') return def;
    const cell = j.cell && Number.isInteger(j.cell.x) && Number.isInteger(j.cell.y) ? { x: j.cell.x, y: j.cell.y } : null;
    return {
      author: typeof j.author === 'string' && isAddress(j.author) ? j.author : '',
      cell,
      keyName: typeof j.keyName === 'string' ? j.keyName.slice(0, 64) : 'mykey',
      published: typeof j.published === 'string' ? j.published : null,
    };
  } catch {
    return def;
  }
}

type PlaceState = { key: string; status: 'checking' } | { key: string; status: 'done'; result: Placement } | { key: string; status: 'error'; message: string };

export class Forge {
  readonly root: HTMLElement;
  isOpen = false;

  private draft: Draft;
  private readonly history: History;
  private meta: Meta;
  private tool: Tool = '#';
  /** Facing and phase for newly painted monsters. */
  private brush = 0;
  private selected: Cell | null = null;
  private hover: Cell | null = null;
  private issues: Issue[] = [];
  private place: PlaceState | null = null;
  private owner: string | null | undefined;
  /** The last test-play's verdict, for the map it was played on. */
  private lastTest: { text: string; ok: boolean; key: string } | null = null;
  private view: 'edit' | 'export' = 'edit';

  // canvas
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly board: HTMLElement;
  private scale = 2;
  private raf = 0;
  private stroke: { start: MapState; last: Cell | null; erase: boolean } | null = null;

  // panel parts
  private readonly el: Record<string, HTMLElement> = {};
  private readonly status: HTMLElement;
  private statusTimer = 0;

  // export
  private exported: ExportedRoom | null = null;
  private watch: PkgWatch | null = null;
  private pkg: PkgUpdate | null = null;
  private deployed: 'same' | 'different' | 'unknown' | null = null;
  private publishing = false;
  private publishErr: string | null = null;
  private fileTab: 'room' | 'mod' = 'room';

  constructor(private readonly d: ForgeDeps) {
    // A stored proof is replayed before it is trusted (storage can be edited by hand).
    this.draft = restoreProof(d.sim, deserialize(d.storage.getItem(DRAFT_KEY)) ?? newDraft());
    this.history = new History(this.draft.map);
    this.meta = readMeta(d.storage);

    this.root = h('section', { id: 'forge', cls: 'forge', hidden: true });
    this.root.setAttribute('aria-label', 'Forge: room editor');

    // Header
    const head = h(
      'header',
      { cls: 'forge-head' },
      h('h2', {}, 'Forge'),
      h('p', { cls: 'forge-sub' }, 'Paint a room. Prove it. Put it on the map.'),
      btn(['New room'], 'new', 'chip'),
      btn([kbd('Esc'), 'Back'], 'back', 'chip'),
    );

    // Tools
    const tools = h('aside', { cls: 'forge-tools' });
    tools.setAttribute('aria-label', 'Tools');
    const group = (title: string, items: PaletteItem[]) => {
      const g = h('div', { cls: 'tool-group' }, h('h4', {}, title));
      for (const it of items) {
        const b = btn([this.d.spriteEl(it.sprite), h('span', { cls: 'tool-label' }, it.label), kbd(it.key)], 'tool', 'tool');
        b.dataset.tool = it.g;
        b.title = `${it.label} (${it.key}). ${it.note}`;
        g.append(b);
      }
      return g;
    };
    const select = btn([h('span', { cls: 'tool-icon' }, '+'), h('span', { cls: 'tool-label' }, 'Select'), kbd('V')], 'tool', 'tool');
    select.dataset.tool = 'select';
    select.title = 'Select (V). Click a monster to set its facing and phase.';
    tools.append(group('Tiles', TILE_ITEMS), group('Monsters', MONSTER_ITEMS), h('div', { cls: 'tool-group' }, h('h4', {}, 'Edit'), select));

    // Board
    this.canvas = h('canvas');
    this.canvas.setAttribute('aria-label', 'Room map. Paint with the selected tool.');
    this.ctx = this.canvas.getContext('2d')!;
    this.status = h('p', { cls: 'forge-status' });
    this.status.setAttribute('aria-live', 'polite');
    const undo = btn(['Undo'], 'undo', 'chip small');
    const redo = btn(['Redo'], 'redo', 'chip small');
    undo.title = 'Undo (Ctrl+Z or Cmd+Z)';
    redo.title = 'Redo (Ctrl+Shift+Z or Cmd+Shift+Z)';
    this.el.undo = undo;
    this.el.redo = redo;
    this.board = h('div', { cls: 'forge-board' }, h('div', { cls: 'forge-canvas' }, this.canvas), h('div', { cls: 'forge-boardbar' }, this.status, undo, redo));

    // Panel
    const panel = h('aside', { cls: 'forge-panel' });
    panel.append(this.buildRoomSection(), this.buildMonsterSection(), this.buildChecklist());
    this.el.panel = panel;

    const body = h('div', { cls: 'forge-body' }, tools, this.board, panel);
    this.el.body = body;
    const exp = h('div', { cls: 'forge-export', hidden: true });
    this.el.export = exp;
    const foot = h('footer', { cls: 'forge-foot' });
    this.el.foot = foot;
    this.root.append(head, body, exp, foot);
    document.body.append(this.root);

    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('input', (e) => this.onInput(e));
    this.root.addEventListener('change', (e) => this.onInput(e));
    this.canvas.addEventListener('pointerdown', (e) => this.onPointer(e, 'down'));
    this.canvas.addEventListener('pointermove', (e) => this.onPointer(e, 'move'));
    addEventListener('pointerup', () => this.endStroke());
    this.canvas.addEventListener('pointerleave', () => {
      this.hover = null;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('keydown', (e) => this.onKey(e));
    addEventListener('resize', () => this.isOpen && this.layout());
  }

  // ----- open and close -----

  open(): void {
    if (!this.meta.author) {
      const a = this.d.account();
      if (a) this.setMeta({ author: a });
    }
    this.root.hidden = false;
    this.isOpen = true;
    document.body.dataset.forge = '1';
    if (this.view === 'edit') this.setFoot('edit');
    this.revalidate();
    this.refresh();
    if (this.view === 'export') this.showExport();
    requestAnimationFrame(() => this.layout());
    cancelAnimationFrame(this.raf);
    const loop = (t: number) => {
      if (!this.isOpen) return;
      this.draw(t);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    this.recheckPlacement();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.hidden = true;
    delete document.body.dataset.forge;
    cancelAnimationFrame(this.raf);
    this.watch?.stop();
    this.endStroke();
  }

  private leave(): void {
    this.close();
    this.d.close();
  }

  // ----- the draft -----

  private save(): void {
    try {
      this.d.storage.setItem(DRAFT_KEY, serialize(this.draft));
    } catch {
      // kept for this page only
    }
  }

  private setMeta(p: Partial<Meta>): void {
    this.meta = { ...this.meta, ...p };
    try {
      this.d.storage.setItem(META_KEY, JSON.stringify(this.meta));
    } catch {
      // kept for this page only
    }
  }

  private setDraft(p: Partial<Draft>, opts: { history?: boolean } = {}): void {
    this.draft = { ...this.draft, ...p };
    if (p.map && opts.history !== false) this.history.push(p.map);
    // A chest needs a relic: the first chest picks Featherboots so the author has one less step.
    if (p.map && counts(this.draft.map).chests === 1 && this.draft.chest === 0) this.draft.chest = 1;
    if (this.meta.published) this.setMeta({ published: null });
    this.save();
    this.revalidate();
    this.refresh();
    this.recheckSoon();
  }

  private recheckTimer = 0;

  /** CheckRoom after typing settles. */
  private recheckSoon(): void {
    clearTimeout(this.recheckTimer);
    this.recheckTimer = window.setTimeout(() => this.recheckPlacement(), 400);
  }

  private revalidate(): void {
    this.issues = validate(this.d.sim, this.draft);
  }

  private get author(): string {
    return this.meta.author;
  }

  /** Everything CheckRoom and the export depend on, so a stale check is never trusted. */
  private placeKey(): string {
    const c = this.meta.cell;
    return [mapKey(this.draft), this.draft.name, this.chestRelic(), this.draft.proof?.log ?? '', this.author, c ? `${c.x},${c.y}` : '', this.d.cfg.hubPath].join('|');
  }

  private chestRelic(): number {
    return counts(this.draft.map).chests === 1 ? this.draft.chest : 0;
  }

  private roomID(): string | null {
    return isAddress(this.author) && this.draft.name ? `gno.land/r/${this.author}/${slugFor(this.draft.name)}` : null;
  }

  // ----- the room section -----

  private buildRoomSection(): HTMLElement {
    const name = h('input', { type: 'text', id: 'forge-name', maxLength: LIMITS.nameMax, placeholder: 'Name your room', autocomplete: 'off', spellcheck: false });
    name.dataset.field = 'name';
    const path = h('p', { cls: 'path' });
    this.el.name = name;
    this.el.path = path;

    const objective = h('div', { cls: 'seg', role: 'group' } as Partial<HTMLDivElement>);
    objective.setAttribute('aria-label', 'Objective');
    objective.append(btn(['Reach the exit'], 'objective', 'opt'), btn(['Slay every foe'], 'objective', 'opt'));
    (objective.children[0] as HTMLElement).dataset.value = 'EXIT';
    (objective.children[1] as HTMLElement).dataset.value = 'SLAY';
    this.el.objective = objective;

    const stepper = (axis: 'w' | 'h', label: string) => {
      const v = h('span', { cls: 'val' });
      this.el[`size-${axis}`] = v;
      const minus = btn(['-'], 'size', 'step');
      minus.dataset.axis = axis;
      minus.dataset.delta = '-1';
      minus.setAttribute('aria-label', `${label} smaller`);
      const plus = btn(['+'], 'size', 'step');
      plus.dataset.axis = axis;
      plus.dataset.delta = '1';
      plus.setAttribute('aria-label', `${label} larger`);
      return h('div', { cls: 'stepper' }, h('span', { cls: 'lbl' }, label), minus, v, plus);
    };

    const relic = h('select', { id: 'forge-relic' });
    relic.dataset.field = 'chest';
    relic.append(h('option', { value: '1' }, RELICS[1]!.name), h('option', { value: '2' }, RELICS[2]!.name));
    const relicNote = h('p', { cls: 'quiet' });
    this.el.relic = relic;
    this.el.relicNote = relicNote;

    const lore = h('textarea', { id: 'forge-lore', rows: 3, maxLength: LIMITS.lore, placeholder: 'What waits in this room? A line or two for its page on gno.land.' });
    lore.dataset.field = 'lore';
    const loreCount = h('span', { cls: 'count' });
    this.el.lore = lore;
    this.el.loreCount = loreCount;

    // Lore that opens as the room's clears grow (design section 8): three optional lines.
    const sealed = SEALED_AT.map((at, i) => {
      const input = h('input', { type: 'text', id: `forge-sealed-${i}`, maxLength: LIMITS.sealed, placeholder: 'Optional', autocomplete: 'off', spellcheck: false });
      input.dataset.field = 'sealed';
      input.dataset.index = String(i);
      this.el[`sealed-${i}`] = input;
      return [h('label', { htmlFor: input.id }, `Opens at ${at} clears`), input];
    }).flat();

    return h(
      'section',
      { cls: 'fsec' },
      h('h3', {}, 'Room'),
      h('label', { htmlFor: 'forge-name' }, 'Name'),
      name,
      path,
      h('span', { cls: 'lbl' }, 'Objective'),
      objective,
      h('div', { cls: 'sizes' }, stepper('w', 'Width'), stepper('h', 'Height')),
      h('label', { htmlFor: 'forge-relic' }, 'Chest relic'),
      relic,
      relicNote,
      h('label', { htmlFor: 'forge-lore' }, 'Lore ', loreCount),
      lore,
      h('p', { cls: 'quiet' }, 'More lore can open as players clear the room. Each line shows on its page once the clears reach it.'),
      ...sealed,
    );
  }

  private buildMonsterSection(): HTMLElement {
    const title = h('h3', {});
    const note = h('p', { cls: 'quiet' });
    const facing = h('div', { cls: 'seg four' });
    facing.setAttribute('aria-label', 'Facing');
    FACINGS.forEach((f, i) => {
      const b = btn([f], 'facing', 'opt');
      b.dataset.value = String(i);
      b.title = ['North', 'East', 'South', 'West'][i]!;
      facing.append(b);
    });
    const phase = h('div', { cls: 'seg four' });
    phase.setAttribute('aria-label', 'Phase');
    for (let i = 0; i < 4; i++) {
      const b = btn([String(i)], 'phase', 'opt');
      b.dataset.value = String(i);
      phase.append(b);
    }
    this.el.monTitle = title;
    this.el.monNote = note;
    this.el.facing = facing;
    this.el.phase = phase;
    const sec = h('section', { cls: 'fsec monster' }, title, h('span', { cls: 'lbl' }, 'Facing'), facing, h('span', { cls: 'lbl' }, 'Phase'), phase, note);
    this.el.monster = sec;
    return sec;
  }

  private buildChecklist(): HTMLElement {
    const list = h('ol', { cls: 'checks' });
    this.el.checks = list;
    const test = btn([kbd('T'), 'Test-play'], 'test', 'primary');
    this.el.test = test;
    const testNote = h('p', { cls: 'test-note' });
    this.el.testNote = testNote;

    const addr = h('input', { type: 'text', id: 'forge-author', placeholder: 'g1...', autocomplete: 'off', spellcheck: false });
    addr.dataset.field = 'author';
    this.el.author = addr;
    const addrNote = h('p', { cls: 'quiet' });
    this.el.authorNote = addrNote;

    const pick = btn(['Choose a cell'], 'pick');
    const recheck = btn(['Check again'], 'recheck');
    this.el.pick = pick;
    this.el.recheck = recheck;
    const cellNote = h('p', { cls: 'cell-note' });
    this.el.cellNote = cellNote;

    const exp = btn(['Export'], 'export', 'primary');
    this.el.exportBtn = exp;
    const published = h('p', { cls: 'published', hidden: true });
    this.el.published = published;

    return h(
      'section',
      { cls: 'fsec' },
      h('h3', {}, 'Ready to publish'),
      list,
      h('div', { cls: 'row' }, test),
      testNote,
      h('label', { htmlFor: 'forge-author' }, 'Your gno.land address'),
      addr,
      addrNote,
      h('div', { cls: 'row' }, pick, recheck),
      cellNote,
      h('div', { cls: 'row' }, exp),
      published,
    );
  }

  /** Updates every part of the editor from the state (inputs keep focus and caret). */
  private refresh(): void {
    const d = this.draft;
    const n = counts(d.map);
    const name = this.el.name as HTMLInputElement;
    if (document.activeElement !== name) name.value = d.name;
    const id = this.roomID();
    this.el.path!.textContent = id ? id : `gno.land/r/${isAddress(this.author) ? this.author : '<your address>'}/${d.name ? slugFor(d.name) : '<name>'}`;
    for (const b of this.el.objective!.children) (b as HTMLElement).setAttribute('aria-pressed', String((b as HTMLElement).dataset.value === d.objective));
    this.el['size-w']!.textContent = String(d.map.w);
    this.el['size-h']!.textContent = String(d.map.h);
    const relic = this.el.relic as HTMLSelectElement;
    relic.disabled = n.chests === 0;
    relic.value = String(d.chest === 2 ? 2 : 1);
    this.el.relicNote!.textContent = n.chests === 0 ? 'Add a chest to give a relic.' : `${RELICS[d.chest === 2 ? 2 : 1]!.note}.`;
    const lore = this.el.lore as HTMLTextAreaElement;
    if (document.activeElement !== lore) lore.value = d.lore;
    this.el.loreCount!.textContent = `${d.lore.length} / ${LIMITS.lore}`;
    SEALED_AT.forEach((_, i) => {
      const input = this.el[`sealed-${i}`] as HTMLInputElement;
      if (document.activeElement !== input) input.value = d.sealed[i]!;
    });
    (this.el.undo as HTMLButtonElement).disabled = !this.history.canUndo;
    (this.el.redo as HTMLButtonElement).disabled = !this.history.canRedo;

    // Tools
    for (const b of this.root.querySelectorAll<HTMLElement>('.tool')) b.setAttribute('aria-pressed', String(b.dataset.tool === this.tool));

    // Monster settings: the selected monster, else the brush when a monster tool is on.
    const sel = this.selected && isMonster(glyphAt(d.map, this.selected.x, this.selected.y)) ? this.selected : null;
    if (!sel) this.selected = null;
    const kind = sel ? glyphAt(d.map, sel.x, sel.y) : isMonster(this.tool) ? this.tool : null;
    const sec = this.el.monster!;
    sec.hidden = !kind;
    if (kind) {
      const item = MONSTER_ITEMS.find((m) => m.g === kind)!;
      const meta = sel ? metaAt(d.map, sel.x, sel.y) : this.brush;
      this.el.monTitle!.textContent = sel ? `${item.label} at ${sel.x}, ${sel.y}` : `New ${item.label.toLowerCase()}s`;
      this.el.monNote!.textContent = item.note;
      for (const b of this.el.facing!.children) (b as HTMLElement).setAttribute('aria-pressed', String(Number((b as HTMLElement).dataset.value) === meta >> 2));
      for (const b of this.el.phase!.children) (b as HTMLElement).setAttribute('aria-pressed', String(Number((b as HTMLElement).dataset.value) === (meta & 3)));
    }

    this.refreshChecks();
  }

  private refreshChecks(): void {
    const d = this.draft;
    const list = this.el.checks!;
    list.replaceChildren();
    const mapIssues = this.issues.filter((i) => i.scope === 'map');
    const item = (state: 'ok' | 'todo' | 'bad', text: string) => list.append(h('li', { cls: state }, text));
    if (mapIssues.length) for (const i of mapIssues) item('bad', i.text);
    else item('ok', `Map: ${d.map.w} by ${d.map.h}, ${counts(d.map).monsters} ${counts(d.map).monsters === 1 ? 'monster' : 'monsters'}.`);
    const nameIssue = this.issues.find((i) => i.code === 'name');
    item(nameIssue ? 'todo' : 'ok', nameIssue ? nameIssue.text : `Name: ${d.name}.`);
    const relicIssue = this.issues.find((i) => i.code === 'relic');
    if (relicIssue) item('todo', relicIssue.text);
    const p = proofState(d);
    if (p.state === 'valid') item('ok', `Proof: ${p.par} beats. Par is ${p.par}.`);
    else if (p.state === 'stale') item('todo', 'The map changed since your proof. Test-play it again.');
    else item('todo', `Test-play and clear the room. The clear becomes the proof (at least ${LIMITS.minPar} beats).`);
    const authorOk = isAddress(this.author);
    if (!authorOk) item('todo', 'Add your gno.land address: the room lives in its namespace.');
    const c = this.meta.cell;
    const pl = this.place && this.place.key === this.placeKey() ? this.place : null;
    const prereq = this.issues.length === 0 && p.state === 'valid' && authorOk;
    if (c && this.meta.published && this.meta.published === this.roomID()) item('ok', `Published at cell ${c.x}, ${c.y}.`);
    else if (!c) item('todo', 'Choose a free cell on the World map.');
    else if (!prereq) item('todo', `Cell ${c.x}, ${c.y} chosen. The hub checks it once the steps above are done.`);
    else if (!pl || pl.status === 'checking') item('todo', `Cell ${c.x}, ${c.y}: checking with the hub...`);
    else if (pl.status === 'error') item('bad', `Cell ${c.x}, ${c.y}: ${pl.message}`);
    else item(pl.result.ok ? 'ok' : 'bad', `Cell ${c.x}, ${c.y}: ${pl.result.text}`);

    const test = this.el.test as HTMLButtonElement;
    test.disabled = mapIssues.length > 0;
    const t = this.lastTest && this.lastTest.key === mapKey(d) ? this.lastTest : null;
    this.el.testNote!.textContent = t?.text ?? '';
    this.el.testNote!.dataset.tone = t ? (t.ok ? 'ok' : 'bad') : '';

    const addr = this.el.author as HTMLInputElement;
    if (document.activeElement !== addr) addr.value = this.author;
    const acct = this.d.account();
    this.el.authorNote!.textContent = authorOk
      ? acct && acct !== this.author
        ? 'This is not the signed-in account. Publish from this address.'
        : 'Your rooms live at gno.land/r/<this address>/.'
      : this.author
        ? 'That is not a g1 address.'
        : 'Sign in to fill it, or paste the address of the gnokey key you will deploy with.';

    const ready = this.canExport();
    (this.el.pick as HTMLButtonElement).disabled = !this.d.world().online;
    (this.el.recheck as HTMLButtonElement).hidden = !c || !pl || pl.status === 'checking';
    this.el.cellNote!.textContent = this.d.world().online ? '' : 'The World map is offline, so cells cannot be checked now.';
    (this.el.exportBtn as HTMLButtonElement).disabled = !ready;
    const pub = this.el.published!;
    pub.hidden = !this.meta.published;
    if (this.meta.published) {
      pub.replaceChildren('Published. ', h('a', { href: roomRealmUrl(this.d.cfg.gnowebUrl, this.meta.published), target: '_blank', rel: 'noopener' }, 'Room page'), '. ', btn(['Start a new room'], 'new', 'link'));
    }
  }

  private canExport(): boolean {
    const pl = this.place;
    return (
      this.issues.length === 0 &&
      proofState(this.draft).state === 'valid' &&
      isAddress(this.author) &&
      !!this.meta.cell &&
      !!pl &&
      pl.key === this.placeKey() &&
      pl.status === 'done' &&
      pl.result.ok
    );
  }

  // ----- events -----

  private onClick(e: MouseEvent): void {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!b || (b as HTMLButtonElement).disabled) return;
    const act = b.dataset.act;
    switch (act) {
      case 'back':
        return this.view === 'export' ? this.showEdit() : this.leave();
      case 'new':
        return this.newRoom();
      case 'tool':
        return this.setTool(b.dataset.tool as Tool);
      case 'undo':
        return this.undo();
      case 'redo':
        return this.redo();
      case 'objective':
        return this.setDraft({ objective: b.dataset.value === 'SLAY' ? 'SLAY' : 'EXIT' });
      case 'size': {
        const m = this.draft.map;
        const dw = b.dataset.axis === 'w' ? Number(b.dataset.delta) : 0;
        const dh = b.dataset.axis === 'h' ? Number(b.dataset.delta) : 0;
        const next = resize(m, m.w + dw, m.h + dh);
        if (next.w === m.w && next.h === m.h) return this.flash(`Rooms are ${LIMITS.minW} to ${LIMITS.maxW} wide and ${LIMITS.minH} to ${LIMITS.maxH} tall.`);
        this.setDraft({ map: next });
        return this.layout();
      }
      case 'facing':
      case 'phase':
        return this.setMonsterMeta(act, Number(b.dataset.value));
      case 'test':
        return this.testPlay();
      case 'pick':
        return void this.pickCell();
      case 'recheck':
        this.place = null;
        return this.recheckPlacement();
      case 'export':
        return this.showExport();
      case 'copy':
        return void this.copy(b.dataset.copy ?? '', b);
      case 'download':
        return this.download();
      case 'tab':
        this.fileTab = b.dataset.tab === 'mod' ? 'mod' : 'room';
        return this.renderExport();
      case 'recheck-code':
        this.checkDeployed();
        return this.renderExportStatus();
      case 'publish-adena':
        return void this.publishWithAdena();
      case 'publish-dev':
        return void this.publishWithDevKey();
      case 'to-map':
        if (this.meta.published && this.meta.cell) this.d.published(this.meta.published, this.meta.cell);
        return;
      case 'repick':
        this.showEdit();
        return void this.pickCell();
    }
  }

  private onInput(e: Event): void {
    const t = e.target as HTMLInputElement;
    const f = t.dataset.field;
    if (!f) return;
    if (f === 'name') {
      const v = sanitizeName(t.value);
      if (v !== t.value) t.value = v;
      if (v !== this.draft.name) this.setDraft({ name: v });
    } else if (f === 'lore') {
      const v = sanitizeLore(t.value);
      if (v !== t.value) {
        const pos = Math.max(0, (t.selectionStart ?? v.length) - (t.value.length - v.length));
        t.value = v;
        t.setSelectionRange(pos, pos);
      }
      if (v !== this.draft.lore) this.setDraft({ lore: v });
    } else if (f === 'sealed') {
      const i = Number(t.dataset.index);
      const v = sanitizeLine(t.value);
      if (v !== t.value) t.value = v;
      if (v !== this.draft.sealed[i]) {
        const sealed = [...this.draft.sealed] as Draft['sealed'];
        sealed[i] = v;
        this.setDraft({ sealed });
      }
    } else if (f === 'chest') {
      this.setDraft({ chest: t.value === '2' ? 2 : 1 });
    } else if (f === 'author') {
      const v = t.value.trim();
      this.setMeta({ author: v });
      this.refresh();
      this.recheckSoon();
    } else if (f === 'key') {
      this.setMeta({ keyName: t.value.slice(0, 64) });
      this.renderExportCommands();
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.isOpen || e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
    if (e.code === 'Escape') {
      e.preventDefault();
      if (typing) return t.blur();
      return this.view === 'export' ? this.showEdit() : this.leave();
    }
    if (typing || e.repeat && !/^Key[ZY]$/.test(e.code)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyZ') {
      e.preventDefault();
      return e.shiftKey ? this.redo() : this.undo();
    }
    if (mod && e.code === 'KeyY') {
      e.preventDefault();
      return this.redo();
    }
    if (mod || e.altKey || this.view !== 'edit') return;
    const k = e.key.length === 1 ? e.key.toUpperCase() : '';
    const item = ITEMS.find((i) => i.key === k);
    if (item) {
      e.preventDefault();
      return this.setTool(item.g);
    }
    if (e.code === 'KeyV') return this.setTool('select');
    if (e.code === 'KeyT') {
      e.preventDefault();
      return this.testPlay();
    }
  }

  private setTool(t: Tool): void {
    this.tool = t;
    if (t !== 'select' && !isMonster(t)) this.selected = null;
    const item = ITEMS.find((i) => i.g === t);
    this.flash(item ? `${item.label}: ${item.note}` : 'Select: click a monster to set its facing and phase.', 'info', 0);
    this.d.blip(520);
    this.refresh();
  }

  private undo(): void {
    const m = this.history.undo();
    if (!m) return;
    this.setDraft({ map: m }, { history: false });
    this.layout();
  }

  private redo(): void {
    const m = this.history.redo();
    if (!m) return;
    this.setDraft({ map: m }, { history: false });
    this.layout();
  }

  private newArmed = 0;

  /** "New room" asks for a second click within 3 s: it clears everything, and undo will not bring it back. */
  private newRoom(): void {
    const now = Date.now();
    if (now - this.newArmed > 3000) {
      this.newArmed = now;
      this.flash('Click New room again to clear this room. Undo will not bring it back.', 'bad', 3000);
      return;
    }
    this.newArmed = 0;
    const fresh = newDraft();
    this.history.reset(fresh.map);
    this.selected = null;
    this.lastTest = null;
    this.place = null;
    this.setMeta({ cell: null, published: null });
    this.showEdit();
    this.setDraft({ ...fresh });
    this.layout();
  }

  private setMonsterMeta(which: 'facing' | 'phase', v: number): void {
    const sel = this.selected;
    const cur = sel ? metaAt(this.draft.map, sel.x, sel.y) : this.brush;
    const next = which === 'facing' ? ((v & 3) << 2) | (cur & 3) : (cur & 12) | (v & 3);
    this.brush = next;
    if (sel) this.setDraft({ map: setMeta(this.draft.map, sel.x, sel.y, next) });
    else this.refresh();
  }

  private flash(text: string, tone: 'info' | 'bad' = 'bad', ms = 3500): void {
    this.status.textContent = text;
    this.status.dataset.tone = tone;
    clearTimeout(this.statusTimer);
    if (ms > 0) this.statusTimer = window.setTimeout(() => (this.status.textContent = this.idleStatus()), ms);
  }

  private idleStatus(): string {
    const item = ITEMS.find((i) => i.g === this.tool);
    return item ? `${item.label}: ${item.note}` : 'Select: click a monster to set its facing and phase.';
  }

  // ----- painting -----

  private cellAt(e: PointerEvent): Cell | null {
    const r = this.canvas.getBoundingClientRect();
    const m = this.draft.map;
    const x = Math.floor(((e.clientX - r.left) / r.width) * m.w);
    const y = Math.floor(((e.clientY - r.top) / r.height) * m.h);
    return x >= 0 && y >= 0 && x < m.w && y < m.h ? { x, y } : null;
  }

  private onPointer(e: PointerEvent, kind: 'down' | 'move'): void {
    const c = this.cellAt(e);
    this.hover = c;
    if (kind === 'down') {
      if (!c) return;
      e.preventDefault();
      // preventDefault keeps focus where it was: let go of a text field so the tool keys work.
      if (document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement)) document.activeElement.blur();
      this.canvas.setPointerCapture?.(e.pointerId);
      const erase = e.button === 2;
      if (this.tool === 'select' && !erase) {
        this.selected = isMonster(glyphAt(this.draft.map, c.x, c.y)) ? c : null;
        if (!this.selected) this.flash('Click a monster to select it.', 'info');
        return this.refresh();
      }
      this.stroke = { start: this.draft.map, last: null, erase };
      this.paintTo(c);
      return;
    }
    if (this.stroke && c && e.buttons) this.paintTo(c);
  }

  /** Paints from the stroke's last cell to c (a line, so fast drags leave no gaps). */
  private paintTo(c: Cell): void {
    const s = this.stroke!;
    const from = s.last ?? c;
    const steps = Math.max(Math.abs(c.x - from.x), Math.abs(c.y - from.y));
    let m = this.draft.map;
    let refused: string | undefined;
    const glyph = s.erase ? '.' : (this.tool as Glyph);
    for (let i = s.last ? 1 : 0; i <= steps; i++) {
      const x = Math.round(from.x + ((c.x - from.x) * i) / (steps || 1));
      const y = Math.round(from.y + ((c.y - from.y) * i) / (steps || 1));
      const r = paint(m, x, y, glyph, this.brush);
      if (r.refused) refused = r.refused;
      m = r.map;
      if (!s.erase && isMonster(glyph) && isMonster(glyphAt(m, x, y))) this.selected = { x, y };
    }
    s.last = c;
    if (refused) this.flash(refused);
    if (m !== this.draft.map) {
      // The stroke is one undo step: history records it when the pointer lifts.
      this.draft = { ...this.draft, map: m };
      if (counts(m).chests === 1 && this.draft.chest === 0) this.draft.chest = 1;
      this.revalidate();
      this.refresh();
    }
  }

  private endStroke(): void {
    const s = this.stroke;
    if (!s) return;
    this.stroke = null;
    if (this.draft.map !== s.start) {
      this.history.push(this.draft.map);
      if (this.meta.published) this.setMeta({ published: null });
      this.save();
      this.recheckPlacement();
      this.refresh();
    }
  }

  // ----- drawing -----

  private layout(): void {
    if (!this.isOpen) return;
    const m = this.draft.map;
    const box = this.canvas.parentElement!.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const fit = Math.floor(Math.min((box.width * dpr) / (m.w * TILE), (box.height * dpr) / (m.h * TILE)));
    this.scale = Math.max(1, Math.min(fit, Math.round(6 * dpr)));
    this.canvas.width = m.w * TILE * this.scale;
    this.canvas.height = m.h * TILE * this.scale;
    this.canvas.style.width = `${this.canvas.width / dpr}px`;
    this.canvas.style.height = `${this.canvas.height / dpr}px`;
  }

  private draw(now: number): void {
    const m = this.draft.map;
    if (this.canvas.width !== m.w * TILE * this.scale || this.canvas.height !== m.h * TILE * this.scale) this.layout();
    const { ctx, scale: s } = this;
    const a = this.d.atlas;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.imageSmoothingEnabled = false;
    const tiles = Uint8Array.from(m.cells, (c) => (isMonster(c) ? 46 : c.charCodeAt(0)));
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        const c = m.cells[y * m.w + x]!;
        const px = x * TILE;
        const py = y * TILE;
        if (c === '#') {
          a.draw(ctx, wallSprite(m.w, m.h, tiles, x, y), px, py);
          continue;
        }
        const v = tileHash(x, y) % 10;
        a.draw(ctx, `floor${v < 6 ? 0 : v < 8 ? 1 : v < 9 ? 2 : 3}`, px, py);
        if (y > 0 && tiles[(y - 1) * m.w + x] === 35) {
          ctx.fillStyle = 'rgba(10, 7, 5, 0.45)';
          ctx.fillRect(px, py, TILE, 2);
        }
        const sp = c === 'E' && this.draft.objective === 'SLAY' ? 'exit_closed' : TILE_SPRITE[c];
        if (sp) a.draw(ctx, sp, px, py);
        if (c === '@') {
          a.draw(ctx, 'start', px, py);
          a.draw(ctx, 'hero_ember_idle0', px, py);
        }
        if (isMonster(c)) this.drawMonster(c, metaAt(m, x, y), px, py);
      }
    }
    // A faint grid for placing tiles precisely.
    ctx.fillStyle = 'rgba(242, 227, 198, 0.06)';
    for (let x = 1; x < m.w; x++) ctx.fillRect(x * TILE, 0, 1 / s, m.h * TILE);
    for (let y = 1; y < m.h; y++) ctx.fillRect(0, y * TILE, m.w * TILE, 1 / s);
    // Hover and selection.
    if (this.hover && this.tool !== 'select') {
      ctx.strokeStyle = 'rgba(242, 227, 198, 0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(this.hover.x * TILE + 0.5, this.hover.y * TILE + 0.5, TILE - 1, TILE - 1);
    }
    if (this.selected) {
      const o = Math.round((Math.sin(now / 180) + 1) / 2);
      const x0 = this.selected.x * TILE - o;
      const y0 = this.selected.y * TILE - o;
      const L = TILE + 2 * o;
      ctx.fillStyle = '#ff8a3d';
      for (const [cx, cy, fx, fy] of [
        [x0, y0, 1, 1],
        [x0 + L - 1, y0, -1, 1],
        [x0, y0 + L - 1, 1, -1],
        [x0 + L - 1, y0 + L - 1, -1, -1],
      ] as const) {
        ctx.fillRect(fx > 0 ? cx : cx - 3, cy, 4, 1);
        ctx.fillRect(cx, fy > 0 ? cy : cy - 3, 1, 4);
      }
    }
  }

  /** A monster with its facing (a gold notch on that side) and phase (the lit pip of four). */
  private drawMonster(c: string, meta: number, px: number, py: number): void {
    const ctx = this.ctx;
    const facing = meta >> 2;
    this.d.atlas.draw(ctx, MON_SPRITE[c]!, px, py, { flipX: facing === 3 });
    ctx.fillStyle = '#e8b04a';
    const cx = px + TILE / 2;
    const cy = py + TILE / 2;
    if (facing === 0) ctx.fillRect(cx - 2, py, 4, 2);
    else if (facing === 1) ctx.fillRect(px + TILE - 2, cy - 2, 2, 4);
    else if (facing === 2) ctx.fillRect(cx - 2, py + TILE - 2, 4, 2);
    else ctx.fillRect(px, cy - 2, 2, 4);
    // Phase pips only while working on monsters: phase does nothing for archers.
    if (c === 'a' || !(this.tool === 'select' || isMonster(this.tool))) return;
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = i === (meta & 3) ? '#f2e3c6' : 'rgba(20, 17, 15, 0.7)';
      ctx.fillRect(px + 1 + i * 2, py + 1, 1, 1);
    }
  }

  // ----- test-play and the proof -----

  private testRoom(): Room {
    const d = this.draft;
    return {
      id: TEST_ROOM_ID,
      slug: 'forge',
      name: d.name || 'Your room',
      objective: d.objective,
      grid: gridOf(d.map),
      props: propsOf(d.map),
      chest: this.chestRelic(),
      proof: '',
      par: 0,
      x: 0,
      y: 0,
    };
  }

  private testPlay(): void {
    if (this.issues.some((i) => i.scope === 'map')) {
      this.flash('Fix the map first: see the list on the right.');
      return;
    }
    this.close();
    this.d.testPlay(this.testRoom());
  }

  /**
   * A clear in test-play: the proof if it replays for this exact map and is at
   * least 12 beats. Returns the line to show on the clear card.
   */
  recordClear(roomID: string, grid: string, props: string, objective: string, log: string): { ok: boolean; text: string } {
    const d = this.draft;
    const key = mapKey(d);
    if (roomID !== TEST_ROOM_ID || grid !== gridOf(d.map) || props !== propsOf(d.map) || objective !== d.objective) {
      return { ok: false, text: 'The room changed during the test. Play it again.' };
    }
    const r = recordProof(this.d.sim, d, log);
    if (!r.ok) {
      this.lastTest = { ok: false, text: r.message, key };
      return this.lastTest;
    }
    this.draft = r.draft;
    this.save();
    this.lastTest = { ok: true, text: `Proof recorded: ${log.length} beats. Par is ${log.length}.`, key };
    this.recheckPlacement();
    return this.lastTest;
  }

  // ----- the cell and CheckRoom -----

  private async ownerFlag(): Promise<boolean> {
    if (!this.d.cfg.hubPath) return false; // no hub in this build: nothing to own
    if (this.owner === undefined) this.owner = await hubOwner(this.d.rpc, this.d.cfg.hubPath);
    return !!this.owner && this.owner === this.author;
  }

  private async pickCell(): Promise<void> {
    await this.d.refreshWorld();
    const owner = await this.ownerFlag();
    const cells = candidateCells(this.d.world().rooms, owner);
    if (cells.length === 0) return this.flash('No free cell touches the world right now.');
    this.close();
    const c = await this.d.pickCell(cells, this.meta.cell);
    if (c) {
      this.setMeta({ cell: { x: c.x, y: c.y } });
      this.place = null;
    }
    this.open();
  }

  /** Runs CheckRoom when everything it needs is known and the last answer is for other data. */
  private recheckPlacement(): void {
    const c = this.meta.cell;
    const d = this.draft;
    const id = this.roomID();
    const p = proofState(d);
    if (!c || !id || p.state !== 'valid' || this.issues.length) return void (this.isOpen && this.refreshChecks());
    const key = this.placeKey();
    if (this.place?.key === key) return;
    this.place = { key, status: 'checking' };
    if (this.isOpen) this.refreshChecks();
    void (async () => {
      try {
        const owner = await this.ownerFlag();
        const result = await checkPlacement(
          this.d.rpc,
          requireHub(this.d.cfg),
          { roomID: id, name: d.name, objective: d.objective, grid: gridOf(d.map), props: propsOf(d.map), chest: this.chestRelic(), proof: d.proof!.log, x: c.x, y: c.y },
          { rooms: this.d.world().rooms, owner },
        );
        if (this.place?.key === key) this.place = { key, status: 'done', result };
      } catch (e) {
        if (this.place?.key === key) this.place = { key, status: 'error', message: `Could not reach the hub (${e instanceof Error ? e.message : String(e)}).` };
      }
      if (this.isOpen) this.refresh();
    })();
  }

  // ----- export -----

  /** The footer's key help, with each key set apart (the pixel font's B and G read like 8 and 6). */
  private setFoot(view: 'edit' | 'export'): void {
    const k = (t: string) => kbd(t);
    this.el.foot!.replaceChildren(
      ...(view === 'edit'
        ? [k('1'), 'to', k('0'), 'tiles. ', k('S'), k('A'), k('B'), k('G'), 'monsters. ', k('V'), 'select. Right-click paints floor. ', k('Ctrl+Z'), 'undo. ', k('T'), 'test-play. ', k('Esc'), 'back.']
        : ['Copy or download the files, run the commands, then publish. ', k('Esc'), 'back to the editor.']),
    );
  }

  private showEdit(): void {
    this.view = 'edit';
    this.setFoot('edit');
    this.watch?.stop();
    this.el.body!.hidden = false;
    this.el.export!.hidden = true;
    this.root.dataset.view = 'edit';
    this.refresh();
    requestAnimationFrame(() => this.layout());
  }

  private showExport(): void {
    if (!this.canExport()) return this.showEdit();
    const d = this.draft;
    this.exported = exportRoom({
      author: this.author,
      name: d.name,
      objective: d.objective,
      grid: gridOf(d.map),
      props: propsOf(d.map),
      chest: this.chestRelic(),
      proof: d.proof!.log,
      lore: d.lore,
      sealed: d.sealed,
      hubPath: requireHub(this.d.cfg),
    });
    this.view = 'export';
    this.setFoot('export');
    this.root.dataset.view = 'export';
    this.el.body!.hidden = true;
    this.el.export!.hidden = false;
    this.publishErr = null;
    this.pkg = null;
    this.deployed = null;
    this.renderExport();
    this.startWatch();
  }

  private startWatch(): void {
    this.watch?.stop();
    const r = this.exported!;
    this.watch = new PkgWatch(
      () => this.d.rpc.pkgMeta(r.pkgPath),
      (u) => {
        this.pkg = u;
        if (u.status === 'live') this.checkDeployed();
        this.renderExportStatus();
      },
    );
    this.watch.start();
  }

  /**
   * Publish runs whatever code is live at the path, so it opens only once the
   * live room.gno is known to be this export (publishGate). Failed reads are
   * retried; an answer for an older export is dropped.
   */
  private checkDeployed(): void {
    const r = this.exported!;
    this.deployed = null;
    void confirmDeployed((p) => this.d.rpc.qfile(p), r.pkgPath, r.roomGno, { attempts: 3, delayMs: 2000 }).then((v) => {
      if (this.exported !== r) return;
      this.deployed = v;
      this.renderExportStatus();
    });
  }

  private renderExport(): void {
    const r = this.exported!;
    const c = this.meta.cell!;
    const box = this.el.export!;
    const text = this.fileTab === 'room' ? r.roomGno : r.gnomod;
    const tab = (id: 'room' | 'mod', label: string) => {
      const b = btn([label], 'tab', 'tab');
      b.dataset.tab = id;
      b.setAttribute('aria-pressed', String(this.fileTab === id));
      return b;
    };
    const copyFile = btn(['Copy'], 'copy', 'chip small');
    copyFile.dataset.copy = text;
    const files = h(
      'div',
      { cls: 'files' },
      h('div', { cls: 'tabs' }, tab('room', 'room.gno'), tab('mod', 'gnomod.toml'), h('span', { cls: 'grow' }), copyFile),
      h('pre', { cls: 'code', tabIndex: 0 }, text),
    );
    const key = h('input', { type: 'text', id: 'forge-key', value: this.meta.keyName, autocomplete: 'off', spellcheck: false });
    key.dataset.field = 'key';
    const steps = h(
      'div',
      { cls: 'steps' },
      h('h3', {}, `Put ${this.draft.name} on the map`),
      h('p', { cls: 'quiet' }, `Package ${r.pkgPath}, cell ${c.x}, ${c.y}.`),
      h(
        'ol',
        {},
        h('li', {}, h('p', {}, `Save both files into an empty folder named ${r.slug}.`), h('div', { cls: 'row' }, btn(['Download files'], 'download', 'primary'))),
        h(
          'li',
          {},
          h('p', {}, 'In a terminal in that folder, upload the package with gnokey:'),
          h('div', { cls: 'keyrow' }, h('label', { htmlFor: 'forge-key' }, 'gnokey key name'), key),
          h('div', { cls: 'cmd', data: { cmd: 'addpkg' } }),
          h(
            'p',
            { cls: 'quiet' },
            this.d.cfg.network === 'local'
              ? `${this.d.cfg.chainName} enables a new package at once. On Onyx and gno.land it takes a short automatic check first.`
              : `${this.d.cfg.chainName} enables a new package after a short automatic check, usually within a minute.`,
          ),
        ),
        h('li', {}, h('p', {}, 'Wait for it to go live. This page checks every 5 seconds.'), h('p', { cls: 'pkg-status', data: { status: 'waiting' } }, 'Checking...')),
        h(
          'li',
          {},
          h('p', {}, `Publish it at cell ${c.x}, ${c.y}. Adena will ask you to approve the call.`),
          h('div', { cls: 'row publish-row' }),
          h('p', { cls: 'publish-gate' }),
          h('p', { cls: 'quiet publish-cmd-label' }, 'Or with gnokey:'),
          h('div', { cls: 'cmd', data: { cmd: 'publish' } }),
          h('p', { cls: 'publish-result', hidden: true }),
        ),
      ),
    );
    box.replaceChildren(h('div', { cls: 'export-grid' }, files, steps));
    this.renderExportCommands();
    this.renderExportStatus();
  }

  private renderExportCommands(): void {
    const r = this.exported;
    const c = this.meta.cell;
    if (!r || !c || this.view !== 'export') return;
    const cmds = gnokeyCommands({ pkgPath: r.pkgPath, chainId: this.d.cfg.chainId, remote: this.d.cfg.rpcUrl, key: this.meta.keyName, x: c.x, y: c.y });
    for (const [k, v] of Object.entries(cmds.lines)) {
      const el = this.el.export!.querySelector<HTMLElement>(`.cmd[data-cmd="${k}"]`);
      if (!el) continue;
      const copy = btn(['Copy'], 'copy', 'chip small');
      copy.dataset.copy = v;
      el.replaceChildren(h('code', {}, v), copy);
    }
  }

  private renderExportStatus(): void {
    if (this.view !== 'export' || !this.exported) return;
    const box = this.el.export!;
    const st = box.querySelector<HTMLElement>('.pkg-status');
    const u = this.pkg;
    if (st) {
      st.dataset.status = u?.status ?? 'waiting';
      st.textContent = u ? pkgStatusText(u) : 'Checking...';
      if (u?.status === 'live' && this.deployed === 'different') st.dataset.status = 'error';
    }
    const gate = publishGate(u, this.deployed);
    const note = box.querySelector<HTMLElement>('.publish-gate');
    if (note) {
      note.hidden = !gate.message || !!this.meta.published;
      note.dataset.tone = this.deployed === 'different' ? 'bad' : '';
      note.replaceChildren(gate.message ?? '');
      if (u?.status === 'live' && this.deployed === 'unknown') note.append(' ', btn(['Check again'], 'recheck-code', 'link'));
    }
    // The gnokey Publish command would run the live code too: shown only when the gate is open.
    for (const e of box.querySelectorAll<HTMLElement>('.cmd[data-cmd="publish"], .publish-cmd-label')) e.hidden = !gate.command;
    const row = box.querySelector<HTMLElement>('.publish-row');
    if (row) {
      const live = gate.publish;
      const done = !!this.meta.published;
      const adena = btn([this.publishing ? 'Waiting for Adena...' : 'Publish with Adena'], 'publish-adena', 'primary');
      (adena as HTMLButtonElement).disabled = !live || this.publishing || done;
      row.replaceChildren(adena);
      if (this.d.devPublish) {
        const dev = btn(['Publish with the dev key'], 'publish-dev');
        (dev as HTMLButtonElement).disabled = !live || this.publishing || done;
        row.append(dev);
      }
    }
    const res = box.querySelector<HTMLElement>('.publish-result');
    if (res) {
      res.hidden = !this.publishErr && !this.meta.published;
      if (this.meta.published) {
        res.dataset.tone = 'ok';
        res.replaceChildren(
          `Published. ${this.draft.name} is on the map at ${this.meta.cell!.x}, ${this.meta.cell!.y}. `,
          btn(['See it on the map'], 'to-map', 'link'),
          ' ',
          h('a', { href: roomRealmUrl(this.d.cfg.gnowebUrl, this.meta.published), target: '_blank', rel: 'noopener' }, 'Room page'),
        );
      } else if (this.publishErr) {
        res.dataset.tone = 'bad';
        res.replaceChildren(this.publishErr);
        if (this.publishErrCell) res.append(' ', btn(['Choose another cell'], 'repick', 'link'));
      }
    }
  }

  private publishErrCell = false;

  private async copy(text: string, b: HTMLElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      const prev = b.textContent;
      b.textContent = 'Copied';
      setTimeout(() => (b.textContent = prev), 1500);
    } catch {
      this.d.notice('Could not copy. Select the text and copy it by hand.', 'bad');
    }
  }

  /** Two Blob downloads: room.gno and gnomod.toml. */
  private download(): void {
    const r = this.exported!;
    const files: [string, string][] = [
      ['room.gno', r.roomGno],
      ['gnomod.toml', r.gnomod],
    ];
    files.forEach(([name, text], i) => {
      setTimeout(() => {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        const a = h('a', { href: url, download: name });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, i * 400);
    });
    document.body.dataset.forgeDownloaded = files.map((f) => f[0]).join(',');
  }

  // ----- publishing -----

  /** CheckRoom again right before the paid call: the map may have changed since. */
  private async precheck(): Promise<boolean> {
    this.place = null;
    this.recheckPlacement();
    for (let i = 0; i < 100 && this.place && (this.place as PlaceState).status === 'checking'; i++) await new Promise((r) => setTimeout(r, 100));
    const p = this.place as PlaceState | null;
    if (p?.status === 'done' && p.result.ok) return true;
    this.publishErr = p?.status === 'done' ? p.result.text : p?.status === 'error' ? p.message : 'Could not check the room with the hub.';
    this.publishErrCell = p?.status === 'done' && p.result.code === 'cell';
    return false;
  }

  private async publishWith(send: () => Promise<string>): Promise<void> {
    const r = this.exported!;
    const c = this.meta.cell!;
    // Never call Publish unless the live code is known to be this export.
    if (!publishGate(this.pkg, this.deployed).publish) return;
    this.publishing = true;
    this.publishErr = null;
    this.publishErrCell = false;
    this.renderExportStatus();
    try {
      if (!(await this.precheck())) return;
      const hash = await send();
      const out = await this.d.rpc.waitTx(hash, { timeoutMs: 90_000 });
      document.body.dataset.forgePublishGas = String(out.gasUsed ?? '');
      if (out.error) {
        const code = out.error instanceof TxError && out.error.vm ? out.error.code : out.error.message;
        const problem = code === 'cell' ? cellProblem(this.d.world().rooms, c.x, c.y, await this.ownerFlag()) : undefined;
        this.publishErr = `Not published: ${checkText(code, { problem })}`;
        this.publishErrCell = code === 'cell';
        return;
      }
      this.setMeta({ published: r.pkgPath });
      this.d.notice(`${this.draft.name} is on the map.`, 'ok');
      this.d.published(r.pkgPath, c);
    } catch (e) {
      this.publishErr = `Not published: ${walletText(e)}`;
    } finally {
      this.publishing = false;
      this.renderExportStatus();
      this.refreshChecks();
    }
  }

  private publishWithAdena(): Promise<void> {
    const r = this.exported!;
    const c = this.meta.cell!;
    return this.publishWith(async () => {
      const adena = getAdena();
      const address = await adenaConnect(adena);
      if (address !== this.author) throw new Error(`Adena is on ${address}, but this room's path uses ${this.author}. Switch accounts in Adena.`);
      await ensureNetwork(adena, this.d.cfg);
      return sendPublish(adena, this.d.rpc, address, r.pkgPath, c.x, c.y);
    });
  }

  private publishWithDevKey(): Promise<void> {
    const r = this.exported!;
    const c = this.meta.cell!;
    return this.publishWith(() => this.d.devPublish!(r.pkgPath, c.x, c.y));
  }
}

function walletText(e: unknown): string {
  const kind = (e as { kind?: string }).kind;
  if (kind === 'cancelled') return 'you cancelled it in Adena.';
  if (kind === 'locked') return 'Adena is locked. Unlock it and try again.';
  if (kind === 'missing') return 'Adena is not installed. Use the gnokey command instead.';
  if (kind === 'busy') return 'Adena already has a request open. Finish or close it first.';
  if (kind === 'not-connected') return 'Adena is not connected to this site. Try again.';
  return e instanceof Error ? e.message : String(e);
}

