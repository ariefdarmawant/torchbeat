// The queue's and the descent submitter's event names, and which parked items
// still hold the player's single pending commit. Separate from queue.ts so the
// UI can use them without loading the signing code.

import type { ItemState, QueueItem } from './queue';

/** Parked in these states, the item's commit may still be the player's pending one. */
export const HOLDS_COMMIT: ItemState[] = ['committed', 'revealing'];

/** A parked item whose Commit may be the player's pending one: committing anything else would replace it. */
export function holdsCommit(i: QueueItem): boolean {
  if (i.state !== 'parked') return false;
  return HOLDS_COMMIT.includes(i.parkedFrom ?? 'queued') || (i.parkedFrom === 'committing' && !!i.commitSent);
}

/** The DOM event the DescentSubmitter dispatches on each change (detail: its SubmitState). */
export const DESCENT_EVENT = 'torchbeat:descent';

/** SubmitState.reason when a run is not sent ('not-better'). */
export const NOT_SENT = {
  /** The player's chain best of the day is as good or better. */
  chainBest: 'chain-best',
  /** A better run of the day (another of this browser's) is the one being sent. */
  betterRun: 'better-run',
  /** This run was replaced while live by a better one from another tab; it is sent once it ends, if it is better then. */
  waiting: 'waiting',
  /** This run was replaced after it ended: it stays on this device. */
  replaced: 'replaced',
} as const;

/** DOM events the SubmitQueue dispatches. */
export const QUEUE_EVENTS = {
  queued: 'torchbeat:queued',
  committed: 'torchbeat:committed',
  verified: 'torchbeat:verified',
  failed: 'torchbeat:failed',
  needsSignin: 'torchbeat:needs-signin',
  modeChanged: 'torchbeat:mode-changed',
} as const;
