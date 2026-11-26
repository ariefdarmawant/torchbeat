import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOARD_REFRESH_MS, BoardPanel, BoardRefresh, boardLines, type BoardFacts } from './descentboard';
import { FakeDoc, FakeEl } from '../test/fakedom';
import type { ChainBoardRow } from '../chain/descent';

const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const addr = (i: number) => `g1player${String(i).padStart(2, '0')}`;

/** n rows, best first: row i cleared 10 - i/2 floors in 100 + i beats. */
function rows(n: number, me?: { at: number }): ChainBoardRow[] {
  return Array.from({ length: n }, (_, i) => ({
    owner: me && i === me.at ? ME : addr(i + 1),
    floors: 10 - Math.floor(i / 2),
    beats: 100 + i,
    damage: i % 3,
    height: 1000 + i,
  }));
}

function facts(over: Partial<BoardFacts> = {}): BoardFacts {
  return {
    source: 'online',
    day: 20784,
    deviceDay: 20784,
    rows: rows(3),
    me: null,
    mine: null,
    local: null,
    note: null,
    sending: false,
    name: (a) => (a === ME ? '@nym-torch123' : a),
    ...over,
  };
}

describe('boardLines', () => {
  it("lists today's top 10, best first, with ranks", () => {
    const lines = boardLines(facts({ rows: rows(14) }));
    expect(lines).toHaveLength(10);
    expect(lines.map((l) => l.rank)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    expect(lines[0]).toMatchObject({ who: addr(1), floors: 10, beats: 100, damage: 0, kind: 'row' });
    expect(lines.every((l) => l.kind === 'row')).toBe(true);
  });

  it("adds the player's own row, with its rank, when it is outside the top 10", () => {
    const lines = boardLines(facts({ rows: rows(14, { at: 12 }), me: ME }));
    expect(lines).toHaveLength(11);
    expect(lines[10]).toMatchObject({ rank: '13', who: '@nym-torch123', kind: 'me', floors: 4, beats: 112 });
    // Inside the top 10 it is marked where it stands, never repeated.
    const top = boardLines(facts({ rows: rows(14, { at: 2 }), me: ME }));
    expect(top).toHaveLength(10);
    expect(top[2]).toMatchObject({ rank: '3', who: '@nym-torch123', kind: 'me' });
  });

  it("past the board's 50 rows, the player's own chain best shows as 50+", () => {
    const lines = boardLines(facts({ rows: rows(50), me: ME, mine: { floors: 1, beats: 40, damage: 2 } }));
    expect(lines.at(-1)).toMatchObject({ rank: '50+', who: '@nym-torch123', kind: 'me', floors: 1, beats: 40, damage: 2 });
  });

  it('marks a local best that beats the chain row as not submitted, under the board', () => {
    const chain = rows(14, { at: 12 }); // ME: 4 floors, 112 beats on chain
    const lines = boardLines(facts({ rows: chain, me: ME, local: { floors: 5, beats: 130, damage: 1 }, note: 'Sending paused.' }));
    expect(lines.map((l) => l.kind)).toEqual([...Array(10).fill('row'), 'me', 'local']);
    expect(lines.at(-1)).toMatchObject({ rank: '', who: 'This device', tag: 'not submitted', floors: 5, beats: 130, damage: 1 });
    // Fewer beats on as many floors is better too; equal or worse is not shown.
    expect(boardLines(facts({ rows: chain, me: ME, local: { floors: 4, beats: 111, damage: 9 } })).at(-1)!.kind).toBe('local');
    expect(boardLines(facts({ rows: chain, me: ME, local: { floors: 4, beats: 112, damage: 0 } })).at(-1)!.kind).toBe('me'); // a tie: the chain keeps the earlier
    expect(boardLines(facts({ rows: chain, me: ME, local: { floors: 3, beats: 50, damage: 0 } })).at(-1)!.kind).toBe('me');
    // Less damage on the same floors and beats is better (ME here: 3 floors, 114 beats, 2 damage).
    const hurt = rows(16, { at: 14 });
    expect(boardLines(facts({ rows: hurt, me: ME, local: { floors: 3, beats: 114, damage: 1 } })).at(-1)!.kind).toBe('local');
    expect(boardLines(facts({ rows: hurt, me: ME, local: { floors: 3, beats: 114, damage: 2 } })).at(-1)!.kind).toBe('me');
  });

  it('while the run is being sent, the local line says it is not on chain yet instead of not submitted', () => {
    const line = boardLines(facts({ me: ME, local: { floors: 2, beats: 50, damage: 0 }, sending: true })).at(-1)!;
    expect(line).toMatchObject({ kind: 'local', tag: 'not on chain yet' });
    expect(boardLines(facts({ me: ME, local: { floors: 2, beats: 50, damage: 0 }, sending: false })).at(-1)!.tag).toBe('not submitted');
  });

  it('signed out, or with no chain row, any local best with a floor cleared is not submitted', () => {
    expect(boardLines(facts({ local: { floors: 1, beats: 20, damage: 0 } })).at(-1)).toMatchObject({ kind: 'local', tag: 'not submitted' });
    expect(boardLines(facts({ me: ME, local: { floors: 2, beats: 50, damage: 0 } })).at(-1)!.kind).toBe('local');
    // Nothing cleared: nothing to rank.
    expect(boardLines(facts({ local: { floors: 0, beats: 3, damage: 3 } })).every((l) => l.kind === 'row')).toBe(true);
  });
});

function panel() {
  const doc = new FakeDoc();
  const root = doc.createElement('div');
  const p = new BoardPanel(root as unknown as HTMLElement, doc as unknown as Document);
  return { root, p };
}

const text = (root: FakeEl) => root.textContent;
const rowsOf = (root: FakeEl) => root.byClass('board-row');

describe('BoardPanel', () => {
  it('draws the heading and the rows as text, never as markup', () => {
    const { root, p } = panel();
    const evil = '<img src=x onerror=alert(1)>';
    p.update(facts({ rows: [{ owner: evil, floors: 10, beats: 321, damage: 1, height: 5 }] }));
    expect(root.find((e) => e.tagName === 'H3')!.textContent).toBe("Today's descent · 27 Nov");
    const r = rowsOf(root);
    expect(r).toHaveLength(1);
    expect(r[0]!.textContent).toBe(`1${evil}103211`);
    expect(root.all().some((e) => e.tagName === 'IMG')).toBe(false);
    expect(root.find((e) => e.tagName === 'TABLE')!.getAttribute('aria-label')).toBe("Today's descent board");
  });

  it("labels the board with the chain's day and says so when this device's day differs (P3)", () => {
    const { root, p } = panel();
    const head = () => root.find((e) => e.tagName === 'H3')!.textContent;
    const day = () => root.byClass('board-day')[0]!;
    p.update(facts());
    expect(head()).toBe("Today's descent · 27 Nov");
    expect(day().hidden).toBe(true);
    // A quiet chain whose last block is still yesterday, while the device has passed midnight.
    p.update(facts({ day: 20783, rows: [] }));
    expect(head()).toBe('Descent board · 26 Nov');
    expect(day().hidden).toBe(false);
    expect(day().textContent).toBe("gno.land's day is 26 Nov, this device's is 27 Nov.");
    expect(text(root)).toContain('No verified descents yet that day.');
    expect(text(root)).not.toContain('yet today');
    // The other way round.
    p.update(facts({ day: 20785 }));
    expect(head()).toBe('Descent board · 28 Nov');
    expect(day().textContent).toBe("gno.land's day is 28 Nov, this device's is 27 Nov.");
  });

  it("marks the player's row and the local best that is not submitted, with the reason", () => {
    const { root, p } = panel();
    p.update(facts({ rows: rows(12, { at: 11 }), me: ME, local: { floors: 9, beats: 400, damage: 0 }, note: 'Sign once more to enable the descent and chat.' }));
    const r = rowsOf(root);
    expect(r).toHaveLength(12);
    expect(r[10]!.classList.contains('me')).toBe(true);
    expect(r[10]!.textContent).toContain('@nym-torch123');
    expect(r[11]!.classList.contains('local')).toBe(true);
    expect(r[11]!.textContent).toContain('not submitted');
    expect(text(root)).toContain('Sign once more to enable the descent and chat.');
  });

  it('says honestly when there is no board, no connection, nothing read yet, or no runs yet', () => {
    const { root, p } = panel();
    p.update(facts({ source: 'no-descent', rows: null }));
    expect(text(root)).toContain('This build has no descent board.');
    p.update(facts({ source: 'offline', rows: null }));
    expect(text(root)).toContain('Offline. The board is on gno.land.');
    p.update(facts({ source: 'loading', rows: null }));
    expect(text(root)).toContain('Reading the board...');
    p.update(facts({ rows: [] }));
    expect(text(root)).toContain('No verified descents yet today.');
    expect(rowsOf(root)).toHaveLength(0);
    // A failed refresh keeps the last rows and says so.
    p.update(facts({ source: 'offline' }));
    expect(rowsOf(root)).toHaveLength(3);
    expect(text(root)).toContain('Offline. Showing the last read.');
  });

  it("offline, this device's best still shows as not submitted", () => {
    const { root, p } = panel();
    p.update(facts({ source: 'offline', rows: null, local: { floors: 3, beats: 60, damage: 0 }, note: 'Played locally. Not saved to gno.land.' }));
    expect(rowsOf(root).map((r) => r.classList.contains('local'))).toEqual([true]);
    expect(text(root)).toContain('Played locally. Not saved to gno.land.');
  });
});

describe('BoardRefresh', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function refresh() {
    let reads = 0;
    let release: (() => void) | null = null;
    let hold = false;
    const r = new BoardRefresh(
      () =>
        new Promise<void>((res) => {
          reads++;
          if (hold) release = res;
          else res();
        }),
    );
    return {
      r,
      reads: () => reads,
      hold: (v: boolean) => void (hold = v),
      release: () => release?.(),
    };
  }

  it('reads when the panel becomes visible, then at most every 30 s while it stays visible', async () => {
    const t = refresh();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.reads()).toBe(0); // hidden: never
    t.r.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.reads()).toBe(1);
    t.r.setVisible(true); // no change, no read
    await vi.advanceTimersByTimeAsync(BOARD_REFRESH_MS - 1);
    expect(t.reads()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.reads()).toBe(2);
    t.r.setVisible(false);
    await vi.advanceTimersByTimeAsync(5 * BOARD_REFRESH_MS);
    expect(t.reads()).toBe(2);
    t.r.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.reads()).toBe(3);
  });

  it('reads at once when a reveal lands, and the 30 s count starts again from there', async () => {
    const t = refresh();
    t.r.setVisible(true);
    await vi.advanceTimersByTimeAsync(20_000);
    t.r.landed();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.reads()).toBe(2);
    await vi.advanceTimersByTimeAsync(BOARD_REFRESH_MS - 1);
    expect(t.reads()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.reads()).toBe(3);
    // Hidden: a landed reveal waits for the panel to show.
    t.r.setVisible(false);
    t.r.landed();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.reads()).toBe(3);
  });

  it('never runs two reads at once: a request during a read runs once after it', async () => {
    const t = refresh();
    t.hold(true);
    t.r.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    t.r.landed();
    t.r.landed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.reads()).toBe(1);
    t.hold(false);
    t.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.reads()).toBe(2);
  });

  it('a failed read is quiet and the next one still comes', async () => {
    let n = 0;
    const r = new BoardRefresh(async () => {
      n++;
      throw new Error('offline');
    });
    r.setVisible(true);
    await vi.advanceTimersByTimeAsync(BOARD_REFRESH_MS);
    expect(n).toBe(2);
    r.stop();
    await vi.advanceTimersByTimeAsync(5 * BOARD_REFRESH_MS);
    expect(n).toBe(2);
  });

  it('an account change reads once; failing reads then keep the 30 s pace, never a hot loop', async () => {
    let n = 0;
    let me: string | null = null;
    const r: BoardRefresh = new BoardRefresh(async () => {
      n++;
      // The shell redraws inside every read (syncBoard), naming the current account each time.
      r.account(me);
      throw new Error('offline');
    });
    r.account(me);
    r.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(1);
    // Sign-in: one read for the new account at once.
    me = 'g1new';
    r.account(me);
    r.account(me);
    await vi.advanceTimersByTimeAsync(1000);
    expect(n).toBe(2);
    // Every redraw names the same account again: nothing more until the 30 s read.
    for (let i = 0; i < 100; i++) r.account('g1new');
    await vi.advanceTimersByTimeAsync(BOARD_REFRESH_MS - 1001);
    expect(n).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(n).toBe(3);
    await vi.advanceTimersByTimeAsync(BOARD_REFRESH_MS);
    expect(n).toBe(4);
  });

  it('an account change while hidden waits for the panel to show, then reads once', async () => {
    let n = 0;
    const r = new BoardRefresh(async () => void n++);
    r.account(null);
    r.account('g1new');
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(0);
    r.setVisible(true);
    r.account('g1new');
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(1);
  });
});
