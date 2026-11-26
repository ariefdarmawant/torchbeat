// The gno/tm2 client libraries (and their cosmjs and ledger deps) expect Node's
// global Buffer. Imported first by session.ts, so it runs before they load.
import { Buffer } from 'buffer';

const g = globalThis as { Buffer?: unknown };
g.Buffer ??= Buffer;
