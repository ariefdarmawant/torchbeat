import { describe, expect, it } from 'vitest';
import { Panels, panelMode, type PanelEls } from './panels';
import { FakeDoc, FakeEl } from '../test/fakedom';

function setup() {
  const doc = new FakeDoc();
  const el = (tag: string) => doc.createElement(tag);
  const els = {
    runPanel: el('aside'),
    socialPanel: el('aside'),
    runToggle: el('button'),
    socialToggle: el('button'),
    roomName: el('span'),
    roomBy: el('span'),
    lane: el('footer'),
    race: el('section'),
    raceSlot: el('div'),
  };
  els.runPanel.append(els.race);
  const sprite = (name: string) => {
    const s = doc.createElement('div');
    s.className = 'sprite';
    s.dataset.frame = name;
    return s;
  };
  const panels = new Panels(els as unknown as PanelEls, sprite as unknown as (n: string) => HTMLElement, doc as unknown as Document);
  return { doc, els, panels };
}

const frames = (root: FakeEl, cls: string) => root.byClass(cls).flatMap((r) => r.children.map((c) => c.dataset.frame));
const tags = (root: FakeEl) => new Set(root.all().map((e) => e.tagName));

describe('panelMode', () => {
  it('keeps the side panels from 1000 px wide and 560 px tall', () => {
    expect(panelMode(1440, 900)).toBe('wide');
    expect(panelMode(1000, 560)).toBe('wide');
    expect(panelMode(999, 900)).toBe('compact');
    expect(panelMode(1280, 559)).toBe('compact');
    expect(panelMode(390, 844)).toBe('compact');
  });
});

describe('Panels', () => {
  it('renders chain strings as text, never as markup', () => {
    const { els, panels } = setup();
    panels.update({
      room: { name: 'Cellar <b>Door</b>', author: '<img src=x onerror=alert(1)>', par: 22, objective: 'EXIT', kind: 'room', best: null },
    });
    expect(els.roomName.textContent).toBe('Cellar <b>Door</b>');
    expect(els.roomBy.textContent).toBe('by <img src=x onerror=alert(1)> · par 22');
    expect(els.roomName.children).toEqual([]);
    expect(els.roomBy.children).toEqual([]);
    for (const root of [els.runPanel, els.socialPanel]) expect(tags(root).has('IMG')).toBe(false);
  });

  it('collapses both panels behind toggles in a narrow window, one open at a time', () => {
    const { doc, els, panels } = setup();
    expect(panels.layout(390, 844)).toBe('compact');
    expect(doc.body.dataset.layout).toBe('compact');
    for (const t of [els.runToggle, els.socialToggle]) {
      expect(t.hidden).toBe(false);
      expect(t.getAttribute('aria-expanded')).toBe('false');
    }
    expect(els.runPanel.hidden).toBe(true);
    expect(els.socialPanel.hidden).toBe(true);

    els.runToggle.click();
    expect(els.runToggle.getAttribute('aria-expanded')).toBe('true');
    expect(els.runPanel.hidden).toBe(false);

    els.socialToggle.click();
    expect(els.socialToggle.getAttribute('aria-expanded')).toBe('true');
    expect(els.socialPanel.hidden).toBe(false);
    expect(els.runToggle.getAttribute('aria-expanded')).toBe('false');
    expect(els.runPanel.hidden).toBe(true);

    // Escape closes the open panel; the toggle closes it too.
    doc.key('Escape');
    expect(els.socialPanel.hidden).toBe(true);
    expect(els.socialToggle.getAttribute('aria-expanded')).toBe('false');
    els.runToggle.click();
    els.runToggle.click();
    expect(els.runPanel.hidden).toBe(true);
  });

  it('shows both panels and hides the toggles in a wide window', () => {
    const { doc, els, panels } = setup();
    panels.layout(390, 844);
    els.runToggle.click();
    expect(panels.layout(1440, 900)).toBe('wide');
    expect(doc.body.dataset.layout).toBe('wide');
    expect(els.runToggle.hidden).toBe(true);
    expect(els.socialToggle.hidden).toBe(true);
    expect(els.runPanel.hidden).toBe(false);
    expect(els.socialPanel.hidden).toBe(false);
    // Back to narrow: collapsed again.
    panels.layout(800, 900);
    expect(els.runPanel.hidden).toBe(true);
  });

  it('keeps the race line in view: above the board when compact, in the run panel when wide', () => {
    const { els, panels } = setup();
    panels.layout(390, 844);
    expect(els.race.parent).toBe(els.raceSlot);
    expect(els.runPanel.all()).not.toContain(els.race);
    panels.layout(1440, 900);
    expect(els.race.parent).toBe(els.runPanel);
    // Between this room and the descent.
    const order = els.runPanel.children.map((c) => (c === els.race ? 'race' : c.className));
    expect(order).toEqual(['sec run-sec', 'sec room-sec', 'race', 'sec descent-sec']);
  });

  it('draws hearts, dash pips and the relic from the run', () => {
    const { els, panels } = setup();
    panels.update({ run: { hp: 1, maxHp: 2, dashCd: 1, dashMax: 3, relic: 1 } });
    expect(frames(els.runPanel, 'hearts')).toEqual(['heart_full', 'heart_empty']);
    const pips = els.runPanel.byClass('pips')[0]!.children;
    expect(pips.map((p) => p.classList.contains('on'))).toEqual([true, true, false]);
    expect(els.runPanel.byClass('relic')[0]!.textContent).toBe('Featherboots');
    panels.update({ run: { hp: 3, maxHp: 3, dashCd: 0, dashMax: 5, relic: 0 } });
    expect(els.runPanel.byClass('relic')[0]!.textContent).toBe('No relic');
  });

  it('counts beats against par and shows the best with its stars', () => {
    const { els, panels } = setup();
    panels.update({
      room: { name: 'Cellar Door', author: null, par: 22, objective: 'EXIT', kind: 'room', best: { beats: 18, stars: 1 | 4 } },
      beats: 14,
    });
    const room = els.runPanel.byClass('room-sec')[0]!;
    expect(room.byClass('count')[0]!.textContent).toBe('Beat 14 / par 22');
    expect(room.byClass('best')[0]!.textContent).toBe('Your best: 18 beats');
    expect(frames(room, 'stars')).toEqual(['star', 'star_empty', 'star']);
    expect(els.roomBy.textContent).toBe('par 22');
    // A descent floor has no par: beats only, no best line.
    panels.update({ room: { name: 'Descent floor 2/10', author: null, par: 0, objective: 'SLAY', kind: 'descent', best: null }, beats: 3 });
    expect(room.byClass('count')[0]!.textContent).toBe('Beat 3');
    // A descent floor with a beat limit counts against it, with the bar.
    panels.update({ room: { name: 'Descent floor 2/10', author: null, par: 0, limit: 240, objective: 'SLAY', kind: 'descent', best: null }, beats: 60 });
    expect(room.byClass('count')[0]!.textContent).toBe('Beat 60 / 240');
    expect(room.byClass('bar')[0]!.hidden).toBe(false);
    expect(room.byClass('bar')[0]!.classList.contains('over')).toBe(false);
    // The last 40 beats turn the count and the bar red.
    panels.update({ beats: 201 });
    expect(room.byClass('bar')[0]!.classList.contains('over')).toBe(true);
    expect(room.byClass('count')[0]!.byClass('over')).toHaveLength(1);
    expect(room.byClass('best')).toEqual([]);
    expect(room.textContent).toContain('Slay every foe to open the exit');
  });

  it('shows the descent attempt, else today’s best on this device', () => {
    const { els, panels } = setup();
    panels.update({ descent: { day: 20784, floors: 10, live: { floor: 4, attempt: 3 }, bestToday: 6 } });
    const sec = () => els.runPanel.byClass('descent-sec')[0]!;
    expect(sec().textContent).toContain('Floor 4 / 10');
    expect(sec().textContent).toContain('Attempt 3');
    expect(sec().textContent).toContain('Best today: 6 of 10 floors');
    panels.update({ descent: { day: 20784, floors: 10, live: null, bestToday: null } });
    expect(sec().textContent).toContain('Not played today on this device.');
    expect(sec().textContent).not.toContain('All time');
    // All-time totals, once there are any.
    panels.update({ descent: { day: 20784, floors: 10, live: null, bestToday: 3, total: { floors: 23, days: 4 } } });
    expect(sec().textContent).toContain('All time: 23 floors over 4 days');
    panels.update({ descent: { day: 20784, floors: 10, live: null, bestToday: 1, total: { floors: 1, days: 1 } } });
    expect(sec().textContent).toContain('All time: 1 floor over 1 day');
  });

  it('gives the Tavern a heading and leaves both bodies to their panels', () => {
    const { els, panels } = setup();
    // Headings are title case in the DOM (CSS sets the small caps look).
    expect(els.socialPanel.textContent).toContain('The Tavern');
    const chat = panels.chatBody as unknown as FakeEl;
    expect(chat.parent).toBe(els.socialPanel.byClass('chat-sec')[0]);
    expect(chat.children).toEqual([]);
    // The board panel (ui/descentboard.ts) draws its own heading and rows.
    const board = panels.boardBody as unknown as FakeEl;
    expect(board.parent).toBe(els.socialPanel.byClass('board-sec')[0]);
    expect(board.children).toEqual([]);
    expect(els.socialPanel.children.map((c) => c.className)).toEqual(['sec chat-sec', 'sec board-sec']);
  });

  it('says when the social column shows or hides, so the board reads only while it is seen', () => {
    const { els, panels } = setup();
    const seen: boolean[] = [];
    panels.onSocial = (v) => seen.push(v);
    panels.layout(1440, 900);
    expect(seen).toEqual([true]);
    panels.layout(1280, 900); // still wide: no change
    panels.layout(390, 844);
    els.socialToggle.click();
    els.runToggle.click();
    panels.layout(1440, 900);
    expect(seen).toEqual([true, false, true, false, true]);
    expect(panels.socialShown).toBe(true);
  });

  it('lays out the lane: ticks with the kick and threats, and a chip per warning', () => {
    const { els, panels } = setup();
    panels.lane(7, [
      { label: 'Spikes rise', inBeats: 1 },
      { label: 'Gargoyle fires', inBeats: 2 },
    ]);
    const ticks = els.lane.byClass('tick');
    expect(ticks.map((t) => t.classList.contains('kick')).slice(0, 6)).toEqual([false, true, false, false, false, true]);
    expect(ticks.map((t) => t.classList.contains('threat')).slice(0, 4)).toEqual([false, true, true, false]);
    expect(els.lane.byClass('chip-warn').map((c) => c.textContent)).toEqual(['Spikes rise in 1', 'Gargoyle fires in 2']);
    panels.lane(8, []);
    expect(els.lane.byClass('chip-warn')).toEqual([]);
  });
});
