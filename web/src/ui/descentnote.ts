// The descent card's line about gno.land: where the attempt on the card
// stands with the DescentSubmitter. Pure, so the copy is tested.

import type { SubmitState } from '../chain/descentq';

/** Shown when the play key cannot send descent floors or chat (made before they existed, expired, or none). */
export const RENEW_LINE = 'Sign once more to enable the descent and chat.';
/** A run of a day the chain has left. */
export const OLD_DAY_LINE = "Yesterday's run, kept on this device.";
const LOCAL_LINE = 'Played locally. Not saved to gno.land.';

const floors = (n: number) => `${n} ${n === 1 ? 'floor' : 'floors'}`;

/**
 * The line for the card. `action: 'save'` makes it a button that opens the
 * sign-in panel (which offers the new play key).
 */
export function descentNote(s: SubmitState | null, o: { signedIn: boolean; renew: boolean }): { text: string; action?: 'save' } {
  if (!o.signedIn) return { text: LOCAL_LINE };
  if (o.renew || s?.status === 'needs-session') return { text: RENEW_LINE, action: 'save' };
  switch (s?.status) {
    case 'submitting':
      return { text: `Sending to gno.land: ${s.onChain} of ${floors(s.floors)} verified.` };
    case 'caught-up':
      return { text: `${floors(s.onChain)} verified on gno.land.` };
    case 'done':
      return { text: `All ${s.onChain} floors verified on gno.land.` };
    case 'not-better':
      return { text: 'Not sent: your best today on gno.land is as good or better.' };
    case 'busy':
      return { text: 'Another tab is sending your descent to gno.land.' };
    case 'old-day':
      return { text: OLD_DAY_LINE };
    case 'paused':
      return { text: 'Sending paused. It tries again after your next floor or a reload.' };
    case 'stopped':
      return { text: `gno.land did not accept this run (${s.reason ?? 'refused'}).` };
    default:
      return { text: 'Played locally.' };
  }
}
