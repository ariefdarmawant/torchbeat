// "Claim your @name": a name from gno.land/r/sys/namereg/v0, the registry that
// writes r/sys/users (where every @name in the game is read). Register needs a
// direct call from the player's own account (the realm checks IsUserCall), so
// it goes through one Adena approval, never the play key.
//
// validNym mirrors the realm's own checks (api.gno ValidateNymFormat, read live
// on Onyx 2026-11-27 and identical to the gno source): the nym-<stem><3 digits>
// format, the reserved stem prefixes, and the reserved role names compared in
// r/sys/users' canonical form. Whether a name is free is the realm's call: a
// taken name or a confusable twin is refused there and said in plain words.

import { adenaContractChecked, mCall, type AdenaApi } from './adena';
import type { ChainConfig } from './config';
import { adenaFee, type FeeRpc } from './fee';
import { NetError, TxError, type Rpc, type TxOutcome } from './rpc';

export const NAMEREG = 'gno.land/r/sys/namereg/v0';
const USERS = 'gno.land/r/sys/users';

/**
 * Gas for a Register that cannot be simulated (the account's first tx):
 * measured on gnodev 2026-11-27 at 28.7M as a first tx and 29.9M after one,
 * so twice the larger.
 */
export const REGISTER_GAS = 60_000_000;

const NYM = /^nym-[a-z]{5,13}[0-9]{3}$/;

/** namereg api.gno reservedPrefixes. */
const RESERVED_PREFIXES = ['gl', 'g1', 'gno', 'atom', 'atone', 'photon', 'cosmos'];

/** namereg blacklist.gno reservedNames; each also reserves its plural (+"s"). */
const RESERVED_NAMES = [
  'about', 'abuse', 'account', 'admin', 'administrator', 'aib', 'aibinc', 'allinbits', 'allinbitsinc', 'anonymous', 'api', 'atom', 'atomone',
  'atomonehub', 'atone', 'atonehub', 'bitcoin', 'blockchain', 'blog', 'bot', 'chain', 'coin', 'community', 'contact', 'cosmos', 'cosmoshub',
  'crypto', 'daemon', 'dashboard', 'default', 'demo', 'doc', 'domain', 'email', 'ether', 'ethereum', 'everyone', 'example', 'gno', 'gnoland',
  'gnolang', 'gnome', 'gnot', 'gnoworld', 'god', 'gov', 'govdao', 'governance', 'guest', 'help', 'home', 'host', 'info', 'invalid',
  'jaekwon', 'jesus', 'jesuschrist', 'local', 'localhost', 'login', 'mail', 'mod', 'moderator', 'new', 'newtendermint', 'newtendermintllc',
  'nt', 'ntllc', 'null', 'owner', 'photon', 'profile', 'register', 'registry', 'resolution', 'resolve', 'resolver', 'root', 'security',
  'service', 'setting', 'shop', 'signup', 'staff', 'store', 'support', 'sys', 'sysadmin', 'system', 'team', 'tendermint', 'test', 'user',
];

/** r/sys/users Canonicalize: l and 1 read as i, 0 as o; - . _ dropped. */
function canonical(s: string): string {
  return s.replace(/[l1]/g, 'i').replace(/0/g, 'o').replace(/[-._]/g, '');
}

const RESERVED = new Set(RESERVED_NAMES.flatMap((n) => [canonical(n), canonical(`${n}s`)]));

const EXAMPLE = 'nym-torch123';

/** Why name does not fit the nym- format, in plain words (only called when it does not). */
function formatProblem(name: string): string {
  if (!name) return `Type a name, like ${EXAMPLE}.`;
  if (!name.startsWith('nym-')) return `Names start with nym-, like ${EXAMPLE}.`;
  const rest = name.slice(4);
  if (/[A-Z]/.test(rest)) return 'Use lowercase letters only.';
  if (!/^[a-z0-9]*$/.test(rest)) return 'After nym-, use only lowercase letters and digits.';
  const m = /^([a-z]*)([0-9]*)$/.exec(rest);
  if (!m) return `After nym-, put the letters first, then 3 digits, like ${EXAMPLE}.`;
  if (m[1]!.length < 5 || m[1]!.length > 13) return 'After nym-, use 5 to 13 letters, then 3 digits.';
  return 'End the name with exactly 3 digits.';
}

/** null when the registry would take name's format, else why not, in plain words. */
export function validNym(name: string): string | null {
  if (!NYM.test(name)) return formatProblem(name);
  const stem = name.slice(4, -3);
  if (RESERVED_PREFIXES.some((p) => stem.startsWith(p))) return `The letters after nym- cannot start with ${RESERVED_PREFIXES.slice(0, -1).join(', ')} or ${RESERVED_PREFIXES.at(-1)}.`;
  if (RESERVED.has(canonical(stem))) return 'That name is reserved. Pick another.';
  return null;
}

/** The registry's price in ugnot (governance can set one; 0 by default), or null when it cannot be read. */
export async function registerPrice(rpc: { qeval(pkg: string, expr: string): Promise<string> }): Promise<bigint | null> {
  try {
    const m = /^\((\d+) int64\)\s*$/.exec(await rpc.qeval(NAMEREG, 'registerPrice'));
    return m ? BigInt(m[1]!) : null;
  } catch {
    return null;
  }
}

/** The registration was sent, but its block was not seen in time: it may well have landed. */
export class ClaimPending extends Error {
  override name = 'ClaimPending';
  constructor() {
    super('the registration was sent but not seen landing');
  }
}

export interface ClaimDeps {
  adena: AdenaApi | null;
  /** The node, for the request's gas and fee. */
  rpc: FeeRpc;
  /** The player's own account (Adena's), the address that gets the name. */
  caller: string;
  /** The registry's current price (registerPrice); null sends nothing. */
  price(): Promise<bigint | null>;
  waitTx(hash: string): Promise<TxOutcome>;
  /** The address's registered name, or null (registeredName): how a claim Adena reported as failed is checked. */
  nameOf(addr: string): Promise<string | null>;
  /** The chain height, for that check's wait of about two blocks. */
  height(): Promise<number>;
  pollMs?: number;
  /** The longest that check waits (default LANDED_WAIT_MS). */
  landedMs?: number;
}

/**
 * addr's r/sys/users name, or null when it has none (the lookup panics on a
 * nil record). A node that cannot be asked throws NetError.
 */
export async function registeredName(rpc: Pick<Rpc, 'qevalString'>, addr: string): Promise<string | null> {
  try {
    return (await rpc.qevalString(USERS, `ResolveAddress(address(${JSON.stringify(addr)})).Name()`)) || null;
  } catch (e) {
    if (e instanceof NetError) throw e;
    return null;
  }
}

/**
 * Registers name for the caller: one Adena approval for one MsgCall to
 * Register, carrying exactly the realm's price. Resolves once the block has
 * it, or once the registry shows the name on the caller after Adena reported a
 * failure (it can report one for a tx it broadcast); throws the realm's
 * refusal, a WalletError, or ClaimPending.
 */
export async function claimName(d: ClaimDeps, name: string): Promise<void> {
  const bad = validNym(name);
  if (bad) throw new Error(bad);
  const price = (await d.price()) ?? 0n;
  const messages = [mCall(d.caller, NAMEREG, 'Register', [name], price > 0n ? `${price}ugnot` : '')];
  const fee = await adenaFee(d.rpc, messages, { budget: REGISTER_GAS, memo: 'torchbeat' });
  const hash = await adenaContractChecked(d.adena, messages, fee, 'torchbeat', {
    landed: async () => (await d.nameOf(d.caller)) === name,
    height: d.height,
    pollMs: d.pollMs,
    timeoutMs: d.landedMs,
  });
  if (hash === null) return; // the registry already shows it
  let out: TxOutcome;
  try {
    out = await d.waitTx(hash);
  } catch (e) {
    if (e instanceof NetError) throw new ClaimPending();
    throw e;
  }
  if (out.error) throw out.error;
}

/** What the claim form says when a claim fails; null for errors it does not know (wallet errors). */
export function claimErrorText(e: unknown, cfg: ChainConfig): { text: string; href?: string } | null {
  if (e instanceof ClaimPending) return { text: 'Sent, but not confirmed yet. Your name shows here once it lands.' };
  if (e instanceof NetError) return { text: 'Could not reach gno.land. Try again in a moment.' };
  if (!(e instanceof TxError)) return null;
  const c = e.code;
  if (c.includes('invalid payment amount')) {
    return { text: 'The name registry now charges a fee. See its page on gno.land.', href: `${cfg.gnowebUrl}${NAMEREG.replace(/^gno\.land/, '')}` };
  }
  if (c.includes('already taken') || c.includes('collides with a confusable')) return { text: 'That name, or one that looks like it, is taken. Try another.' };
  if (c.includes('already registered')) return { text: 'This account already has a name.' };
  if (c.includes('after deleting')) return { text: 'This account had a name that was deleted, so it cannot register a new one.' };
  if (c.endsWith(': paused')) return { text: 'The name registry is paused. Try again later.' };
  if (c.includes('InvalidPkgPathError')) return { text: 'This network has no name registry.' };
  return { text: `The registry refused it: ${c}` };
}
