import { describe, expect, it } from 'vitest';
import { BeatHold, holdReason, startsFromTitle } from './hold';

const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, type: '', isContentEditable: false, ...extra });

describe('holdReason', () => {
  it('is the sign-in modal while it is open, whatever has the focus', () => {
    expect(holdReason({ modal: true, active: null })).toBe('modal');
    expect(holdReason({ modal: true, active: el('INPUT', { type: 'text' }) })).toBe('modal');
  });

  it('is typing while a text field has the keyboard', () => {
    expect(holdReason({ modal: false, active: el('INPUT', { type: 'text' }) })).toBe('typing');
    expect(holdReason({ modal: false, active: el('INPUT', { type: '' }) })).toBe('typing');
    expect(holdReason({ modal: false, active: el('INPUT', { type: 'search' }) })).toBe('typing');
    expect(holdReason({ modal: false, active: el('TEXTAREA') })).toBe('typing');
    expect(holdReason({ modal: false, active: el('DIV', { isContentEditable: true }) })).toBe('typing');
  });

  it('is nothing for buttons, checkboxes, the page or the board', () => {
    expect(holdReason({ modal: false, active: null })).toBeNull();
    expect(holdReason({ modal: false, active: el('BODY') })).toBeNull();
    expect(holdReason({ modal: false, active: el('BUTTON') })).toBeNull();
    expect(holdReason({ modal: false, active: el('INPUT', { type: 'checkbox' }) })).toBeNull();
    expect(holdReason({ modal: false, active: el('CANVAS') })).toBeNull();
  });
});

describe('BeatHold', () => {
  const playing = { playing: true, paused: false, hidden: false };

  it('pauses a run in play when a hold starts, once', () => {
    const h = new BeatHold();
    expect(h.step('modal', playing)).toBe('pause');
    expect(h.step('modal', { ...playing, paused: true })).toBeNull();
    expect(h.holding).toBe(true);
  });

  it('resumes when the hold that paused the run lifts', () => {
    const h = new BeatHold();
    h.step('typing', playing);
    expect(h.step('typing', { ...playing, paused: true })).toBeNull();
    expect(h.step(null, { ...playing, paused: true })).toBe('resume');
    expect(h.holding).toBe(false);
    expect(h.step(null, playing)).toBeNull();
  });

  it('moving from the chat box to the sign-in modal keeps the run paused', () => {
    const h = new BeatHold();
    h.step('typing', playing);
    expect(h.step('modal', { ...playing, paused: true })).toBeNull();
    expect(h.step(null, { ...playing, paused: true })).toBe('resume');
  });

  it('does nothing outside play (title, menu, a card, a death)', () => {
    const h = new BeatHold();
    expect(h.step('modal', { ...playing, playing: false })).toBeNull();
    expect(h.step(null, { ...playing, playing: false })).toBeNull();
  });

  it('pauses a run that starts while the hold is on (Next clicked with the chat box focused)', () => {
    const h = new BeatHold();
    expect(h.step('typing', { ...playing, playing: false })).toBeNull();
    expect(h.step('typing', playing)).toBe('pause');
  });

  it('never resumes a pause it did not make (a hidden tab or a stall waits for a key)', () => {
    const h = new BeatHold();
    expect(h.step('modal', { ...playing, paused: true })).toBeNull();
    expect(h.step(null, { ...playing, paused: true })).toBeNull();
  });

  it('a hold lifted while the tab is hidden leaves the pause to a key', () => {
    const h = new BeatHold();
    h.step('typing', playing);
    expect(h.step(null, { ...playing, paused: true, hidden: true })).toBeNull();
    expect(h.holding).toBe(false);
    expect(h.step(null, { ...playing, paused: true })).toBeNull();
  });

  it('forgets its pause when a key already resumed the run', () => {
    const h = new BeatHold();
    h.step('typing', playing);
    expect(h.step('typing', playing)).toBe('pause'); // resumed elsewhere while still typing: pause again
    expect(h.step(null, playing)).toBeNull(); // not paused: nothing to resume
    expect(h.holding).toBe(false);
  });
});

describe('startsFromTitle', () => {
  it('any key starts the game from the title card', () => {
    for (const code of ['ArrowRight', 'KeyZ', 'Space', 'Enter', 'ShiftLeft', 'KeyQ']) expect(startsFromTitle(code, false)).toBe(true);
  });

  it('Tab moves the focus to the card buttons instead', () => {
    expect(startsFromTitle('Tab', false)).toBe(false);
    expect(startsFromTitle('Tab', true)).toBe(false);
  });

  it('Enter and Space operate a focused card button (Earlier, Later) instead of starting', () => {
    expect(startsFromTitle('Enter', true)).toBe(false);
    expect(startsFromTitle('NumpadEnter', true)).toBe(false);
    expect(startsFromTitle('Space', true)).toBe(false);
    expect(startsFromTitle('ArrowRight', true)).toBe(true); // any other key still starts
  });

  it('Shift on a focused card button is the start of Shift+Tab, not a start', () => {
    expect(startsFromTitle('ShiftLeft', true)).toBe(false);
    expect(startsFromTitle('ShiftRight', true)).toBe(false);
    expect(startsFromTitle('ShiftLeft', false)).toBe(true);
  });
});
