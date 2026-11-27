// The page holds the beats while the player is busy elsewhere on it: the
// sign-in modal is open, or a text field (the Tavern chat, the name claim) has
// the keyboard. A beat is about 320 ms, so a floor's 160-beat cap is about 51 s,
// shorter than an Adena sign-in; a run in play pauses instead of losing beats
// it cannot answer, and goes on from the same beat after a short count-in.

/** What the page holds the beats for, if anything. */
export type HoldReason = 'modal' | 'typing';

/** The part of an element holdReason reads (an HTMLElement in the page). */
export interface FocusLike {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
}

/** input types that take typed text (the rest are buttons, boxes and pickers that leave game keys alone). */
const TEXT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'password', 'number']);

/** Whether `el` takes typed text. */
export function isTextEntry(el: FocusLike | null | undefined): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  return tag === 'INPUT' && TEXT_TYPES.has((el.type ?? '').toLowerCase());
}

/** Keys a focused button takes for itself (activation). */
const BUTTON_KEYS = new Set(['Enter', 'NumpadEnter', 'Space']);

/** Whether a focused button takes this key (Enter or Space press it) instead of the game. */
export function buttonTakesKey(code: string): boolean {
  return BUTTON_KEYS.has(code);
}

/**
 * Whether a key starts the game from the title card. Any key does, except Tab
 * (it moves the focus to the card's buttons), and on a focused card button
 * Enter or Space (they press it: Earlier, Later, Daily descent) and Shift (the
 * start of Shift+Tab back).
 */
export function startsFromTitle(code: string, onButton: boolean): boolean {
  if (code === 'Tab') return false;
  return !(onButton && (buttonTakesKey(code) || code === 'ShiftLeft' || code === 'ShiftRight'));
}

export function holdReason(page: { modal: boolean; active: FocusLike | null | undefined }): HoldReason | null {
  if (page.modal) return 'modal';
  return isTextEntry(page.active) ? 'typing' : null;
}

/**
 * Decides, each frame, when a hold pauses the run and when it resumes it. It
 * resumes only a pause it made, and only while the tab is visible: a hidden
 * tab or a stall waits for the player's key, as before.
 */
export class BeatHold {
  private held = false;

  /** A pause made by a hold is in effect. */
  get holding(): boolean {
    return this.held;
  }

  step(reason: HoldReason | null, s: { playing: boolean; paused: boolean; hidden: boolean }): 'pause' | 'resume' | null {
    if (reason) {
      if (!s.playing || s.paused) return null;
      this.held = true;
      return 'pause';
    }
    if (!this.held) return null;
    this.held = false;
    return s.paused && !s.hidden ? 'resume' : null;
  }
}
