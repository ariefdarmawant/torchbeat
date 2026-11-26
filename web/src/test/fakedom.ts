// Test-only: the small slice of the DOM that the panels write to, in Node.
// innerHTML throws, so a test fails if any code path parses markup.

type Node = FakeEl | string;
type Listener = (e: FakeEvent) => void;

export interface FakeEvent {
  type: string;
  target: FakeEl;
  code?: string;
  key?: string;
  isComposing?: boolean;
  defaultPrevented: boolean;
  propagationStopped?: boolean;
  preventDefault(): void;
  stopPropagation?(): void;
}

/** Each child row is this tall in the fake layout (scrollHeight). */
export const ROW_PX = 20;

export class FakeEl {
  readonly tagName: string;
  childNodes: Node[] = [];
  parent: FakeEl | null = null;
  className = '';
  hidden = false;
  title = '';
  type = '';
  id = '';
  value = '';
  placeholder = '';
  maxLength = -1;
  disabled = false;
  readOnly = false;
  focused = false;
  scrollTop = 0;
  clientHeight = 0;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  /** A fake layout: every child row is ROW_PX tall. */
  get scrollHeight(): number {
    return this.children.length * ROW_PX;
  }

  focus(): void {
    this.focused = true;
  }

  blur(): void {
    this.focused = false;
  }

  get children(): FakeEl[] {
    return this.childNodes.filter((n): n is FakeEl => n instanceof FakeEl);
  }

  get textContent(): string {
    return this.childNodes.map((n) => (typeof n === 'string' ? n : n.textContent)).join('');
  }

  set textContent(v: string) {
    this.setNodes(v === '' ? [] : [String(v)]);
  }

  get innerHTML(): string {
    throw new Error('fakedom: innerHTML is not allowed');
  }

  set innerHTML(_v: string) {
    throw new Error('fakedom: innerHTML is not allowed');
  }

  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c: string) => list().includes(c),
      add: (...cs: string[]) => void (this.className = [...new Set([...list(), ...cs])].join(' ')),
      remove: (...cs: string[]) => void (this.className = list().filter((x) => !cs.includes(x)).join(' ')),
      toggle: (c: string, on?: boolean) => {
        const want = on ?? !list().includes(c);
        this.className = want ? [...new Set([...list(), c])].join(' ') : list().filter((x) => x !== c).join(' ');
        return want;
      },
    };
  }

  private setNodes(nodes: Node[]): void {
    for (const n of this.childNodes) if (n instanceof FakeEl) n.parent = null;
    this.childNodes = [];
    this.append(...nodes);
  }

  append(...nodes: Node[]): void {
    for (const n of nodes) {
      if (n instanceof FakeEl) {
        n.parent?.removeChild(n);
        n.parent = this;
      }
      this.childNodes.push(n);
    }
  }

  prepend(...nodes: Node[]): void {
    const rest = this.childNodes;
    this.childNodes = [];
    this.append(...nodes);
    this.childNodes.push(...rest);
  }

  replaceChildren(...nodes: Node[]): void {
    this.setNodes(nodes);
  }

  insertBefore(n: FakeEl, ref: FakeEl | null): void {
    n.parent?.removeChild(n);
    n.parent = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n);
    else this.childNodes.splice(i, 0, n);
  }

  removeChild(n: FakeEl): void {
    this.childNodes = this.childNodes.filter((c) => c !== n);
    n.parent = null;
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  addEventListener(type: string, f: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), f]);
  }

  dispatch(type: string, extra: Partial<FakeEvent> = {}): FakeEvent {
    const e: FakeEvent = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      ...extra,
    };
    for (let el: FakeEl | null = this; el && !e.propagationStopped; el = el.parent) for (const f of el.listeners.get(type) ?? []) f(e);
    return e;
  }

  click(): void {
    this.dispatch('click');
  }

  /** Every element below this one, depth first. */
  all(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }

  find(pred: (e: FakeEl) => boolean): FakeEl | undefined {
    return this.all().find(pred);
  }

  byClass(c: string): FakeEl[] {
    return this.all().filter((e) => e.classList.contains(c));
  }
}

export class FakeDoc {
  readonly body = new FakeEl('body');
  private readonly listeners = new Map<string, Listener[]>();

  createElement(tag: string): FakeEl {
    return new FakeEl(tag);
  }

  addEventListener(type: string, f: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), f]);
  }

  key(code: string): FakeEvent {
    const e: FakeEvent = {
      type: 'keydown',
      target: this.body,
      code,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const f of this.listeners.get('keydown') ?? []) f(e);
    return e;
  }
}
