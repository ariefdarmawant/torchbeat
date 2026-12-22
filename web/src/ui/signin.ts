// The sign-in panel's steps. signinStep is pure: it reads what is known about
// the wallet and says which step the panel shows.

import { shortAddr } from '../chain/hub';
import type { SignOutResult } from '../chain/session';
import { RENEW_LINE } from './descentnote';

export type SigninStep = 'install' | 'connect' | 'network' | 'checking' | 'fund' | 'session' | 'done';

export interface WalletFacts {
  hasAdena: boolean;
  /** The connected Adena account, or null before connecting. */
  address: string | null;
  /** Adena's current network, or null if unknown. */
  chainId: string | null;
  /** ugnot on the target chain, or null while unknown. */
  balance: bigint | null;
  /** A session key (or the per-save fallback) is ready to sign. */
  session: boolean;
}

export const SESSION_LINE = 'One signature creates a 7-day play key that can only send runs to Torchbeat and spend at most 50 test GNOT.';
export const FALLBACK_LINE = 'Each save asks Adena.';
export const SIGNOUT_LINE =
  'Sign out asks Adena to revoke the play key. If you decline, this browser stops using it and revokes it the next time you make a play key here; otherwise it expires within 7 days.';

/** The notice after sign-out, by what happened to the play key. */
export function signOutNotice(r: SignOutResult): { text: string; tone: 'info' | 'bad' } {
  if (r === 'revoked') return { text: 'Signed out. The play key is revoked on chain.', tone: 'info' };
  if (r === 'forgotten') {
    return {
      text: 'Signed out. The play key was not revoked: this browser no longer uses it and revokes it the next time you make a play key here; otherwise it expires within 7 days.',
      tone: 'bad',
    };
  }
  return { text: 'Signed out.', tone: 'info' };
}
/** "Claim your @name": what a name is, before the form. */
export const NAME_LINE = 'Your name shows on boards, races and in the Tavern. It is nym-, then 5 to 13 lowercase letters, then 3 digits.';

/** The claim form's cost line: the registry's price (ugnot), or only the approval when it could not be read. */
export function namePriceLine(price: bigint | null): string {
  if (price === null) return 'One Adena approval.';
  if (price === 0n) return 'Free. One Adena approval.';
  return `Costs ${Number(price) / 1_000_000} GNOT, paid to the registry. One Adena approval.`;
}

/** The claim is for a signed-in player whose name is known to be missing; the dev key has no Adena to sign it. */
export function canClaimName(o: { signedIn: boolean; name: string | null; nameKnown: boolean; mode: SignMode | null }): boolean {
  return o.signedIn && o.nameKnown && !o.name && o.mode !== 'direct';
}

export const ADENA_URL = 'https://adena.app';
/** The fund step's line: a test network points at its faucet, mainnet (no faucet) asks for a transfer. */
export function fundLine(chainId: string, faucetUrl: string | null): string {
  return faucetUrl
    ? `This account has no test GNOT on ${chainId} yet. Get some from the faucet, then check again.`
    : `This account has no GNOT on ${chainId} yet. Send some to it, then check again.`;
}

export function signinStep(f: WalletFacts, chainId: string): SigninStep {
  if (!f.hasAdena) return 'install';
  if (!f.address) return 'connect';
  if (f.chainId !== chainId) return 'network';
  if (f.balance === null) return 'checking';
  if (f.balance === 0n) return 'fund';
  return f.session ? 'done' : 'session';
}

// ----- DOM -----

export type SignMode = 'session' | 'wallet' | 'direct';

export interface SigninView {
  step: SigninStep;
  /** A local build with the dev key available. */
  dev: boolean;
  address: string | null;
  name: string | null;
  walletChain: string | null;
  chainId: string;
  chainName: string;
  /** The chain's faucet; null hides the faucet link (mainnet). */
  faucetUrl: string | null;
  mode: SignMode | null;
  busy: string | null;
  error: string | null;
  /** Guest clears that can be claimed now, and why others cannot. */
  claim: { count: number; skipped: string[]; offline: boolean; loading: boolean };
  /** Signed in, but the play key cannot sign the descent and chat (made before them, or Adena per save). */
  renew: boolean;
  /** "Claim your @name" (canClaimName), with what was typed, the last error and the registry's price; null hides it. */
  nym: { value: string; error: string | null; href: string | null; price: bigint | null } | null;
}

export type SigninAction = 'connect' | 'network' | 'recheck' | 'copy' | 'session' | 'wallet' | 'dev' | 'claim' | 'name' | 'signout' | 'close';

/** The claim form's input, kept focused across re-renders. */
export const NYM_INPUT_ID = 'nym-input';

const MODE_LINE: Record<SignMode, string> = {
  session: 'Play key active. Saves need no popups.',
  wallet: FALLBACK_LINE,
  direct: 'Dev key. Local gnodev only.',
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function act(a: SigninAction, label: string, primary = false, disabled = false): HTMLButtonElement {
  const b = h('button', { type: 'button', className: primary ? 'primary' : '', textContent: label, disabled });
  b.dataset.act = a;
  return b;
}

function ext(href: string, label: string, primary = false): HTMLAnchorElement {
  return h('a', { href, target: '_blank', rel: 'noopener', className: `btn${primary ? ' primary' : ''}`, textContent: label });
}

const NYM_ERROR_ID = 'nym-error';

/** The "Claim your @name" box: an error is announced (role alert) and tied to the input. */
export function nymForm(n: NonNullable<SigninView['nym']>, busy: boolean): HTMLElement {
  const input = h('input', {
    id: NYM_INPUT_ID,
    type: 'text',
    value: n.value,
    placeholder: 'nym-torch123',
    maxLength: 20,
    autocomplete: 'off',
    spellcheck: false,
    disabled: busy,
  });
  input.setAttribute('autocapitalize', 'none');
  input.setAttribute('aria-label', 'Your name');
  const box = h(
    'div',
    { className: 'nym' },
    h('h3', { textContent: 'Claim your @name' }),
    h('p', { className: 'quiet', textContent: `${NAME_LINE} ${namePriceLine(n.price)}` }),
    h('div', { className: 'row' }, input, act('name', 'Claim', true, busy || !n.value.trim())),
  );
  if (n.error) {
    const err = h('p', { className: 'error', id: NYM_ERROR_ID, textContent: n.error });
    err.setAttribute('role', 'alert');
    if (n.href) err.append(' ', ext(n.href, 'Open the registry'));
    box.append(err);
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', NYM_ERROR_ID);
  }
  return box;
}

/** Draws the sign-in card for one state. Buttons carry data-act; the shell handles clicks. */
export function renderSignin(root: HTMLElement, v: SigninView): void {
  // A re-render (a queue event, say) must not take the claim input away from someone typing in it.
  const typing = document.activeElement?.id === NYM_INPUT_ID ? (document.activeElement as HTMLInputElement) : null;
  const caret: [number | null, number | null] | null = typing ? [typing.selectionStart, typing.selectionEnd] : null;
  const card = h('div', { className: 'card signin-card' });
  const head = h('header', {}, h('h2', { id: 'signin-title', textContent: v.step === 'done' ? 'Your account' : 'Save to gno.land' }), act('close', 'Close'));
  head.lastElementChild!.className = 'close';
  card.append(head);
  const busy = !!v.busy;

  if (v.step !== 'done') {
    card.append(h('p', { className: 'lead', textContent: 'Your clears stay in this browser until you save them. Saving replays each run on chain and puts it on the board.' }));
  }
  if (v.dev && v.step !== 'done') {
    card.append(h('div', { className: 'step' }, act('dev', 'Use the dev key', true, busy), h('p', { className: 'quiet', textContent: 'Local gnodev build only. No wallet needed.' })));
  }

  const step = h('div', { className: 'step' });
  switch (v.step) {
    case 'install':
      step.append(
        h('p', { textContent: 'Saving needs Adena, the gno.land wallet. Install it, then reload this page.' }),
        h('div', { className: 'row' }, ext('https://adena.app', 'Install Adena', true), act('close', 'Keep playing as a guest')),
      );
      break;
    case 'connect':
      step.append(h('p', { textContent: 'Adena is installed. Connect it to choose the account your runs belong to.' }), act('connect', 'Connect Adena', true, busy));
      break;
    case 'network':
      step.append(
        h('p', { textContent: `Adena is on ${v.walletChain ?? 'another network'}. Torchbeat saves to ${v.chainName} (${v.chainId}).` }),
        act('network', `Switch Adena to ${v.chainId}`, true, busy),
      );
      break;
    case 'checking':
      step.append(h('p', { className: 'quiet', textContent: 'Checking the balance...' }));
      break;
    case 'fund':
      step.append(
        h('p', { textContent: fundLine(v.chainId, v.faucetUrl) }),
        h('div', { className: 'addr' }, h('code', { textContent: v.address ?? '' }), act('copy', 'Copy address')),
        v.faucetUrl
          ? h('div', { className: 'row' }, ext(v.faucetUrl, 'Open the faucet', true), act('recheck', 'Check again', false, busy))
          : h('div', { className: 'row' }, act('recheck', 'Check again', true, busy)),
      );
      break;
    case 'session':
      step.append(
        h('p', { textContent: SESSION_LINE }),
        h('div', { className: 'row' }, act('session', 'Create play key', true, busy), act('wallet', 'Approve each save instead', false, busy)),
      );
      break;
    case 'done': {
      step.append(h('p', {}, 'Signed in as ', h('strong', { textContent: v.name ?? shortAddr(v.address ?? '') })));
      if (v.address) step.append(h('p', { className: 'quiet mono', textContent: v.address }));
      if (v.mode) step.append(h('p', { className: 'mode', textContent: MODE_LINE[v.mode] }));
      if (v.renew) step.append(act('session', RENEW_LINE, true, busy));
      if (v.nym) step.append(nymForm(v.nym, busy));
      const c = v.claim;
      if (c.offline) step.append(h('p', { className: 'quiet', textContent: 'Claims need gno.land. Offline for now.' }));
      else if (c.loading) step.append(h('p', { className: 'quiet', textContent: 'Loading your record...' }));
      else if (c.count > 0) step.append(act('claim', `Claim your ${c.count} ${c.count === 1 ? 'clear' : 'clears'}`, true, busy));
      if (c.skipped.length) step.append(h('h3', { className: 'skipped-head', textContent: 'Skipped' }), h('ul', { className: 'skipped' }, ...c.skipped.map((s) => h('li', { textContent: s }))));
      if (v.mode === 'session') step.append(h('p', { className: 'quiet', textContent: SIGNOUT_LINE }));
      step.append(h('div', { className: 'row end' }, act('signout', 'Sign out', false, busy)));
      break;
    }
  }
  card.append(step);
  if (v.busy) card.append(h('p', { className: 'busy', textContent: v.busy }));
  if (v.error) card.append(h('p', { className: 'error', textContent: v.error }));
  root.replaceChildren(card);
  const again = caret && card.querySelector<HTMLInputElement>(`#${NYM_INPUT_ID}`);
  if (again && !again.disabled) {
    again.focus();
    again.setSelectionRange(caret[0], caret[1]);
  }
}
