import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PkgWatch,
  confirmDeployed,
  deployedSource,
  publishGate,
  candidateCells,
  cellProblem,
  checkPlacement,
  checkRoomExpr,
  checkText,
  hubOwner,
  inRing,
  pkgStatusText,
  publishMessage,
  publishWithAdena,
  type PkgMeta,
  type PlaceInput,
} from './publish';
import { GAS } from './export';
import type { AdenaApi } from '../chain/adena';
import { GasPriceError } from '../chain/rpc';
import { feeNode, meetsPrice } from '../test/feenode';

const HUB = 'gno.land/r/tbdev/torchbeat/v1';
const ME = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
// The six launch rooms' cells.
const LAUNCH = [
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: 0, y: -1 },
];

describe('cells', () => {
  it('knows the reserved ring', () => {
    expect(inRing(1, 1)).toBe(true);
    expect(inRing(-1, 0)).toBe(true);
    expect(inRing(0, 0)).toBe(false);
    expect(inRing(2, 0)).toBe(false);
  });

  it('offers free cells next to the world, outside the ring for players', () => {
    const c = candidateCells(LAUNCH, false);
    const keys = c.map((p) => `${p.x},${p.y}`).sort();
    expect(keys).toEqual(['-1,2', '-2,0', '-2,1', '0,-2', '0,2', '1,2', '2,0', '2,1'].sort());
    expect(c.every((p) => !p.ring)).toBe(true);
  });

  it('adds the free ring cells for the hub owner', () => {
    const c = candidateCells(LAUNCH, true);
    expect(c.filter((p) => p.ring).map((p) => `${p.x},${p.y}`).sort()).toEqual(['-1,-1', '1,-1']);
    // An empty world: only the four cells beside the hub, and only for the owner.
    expect(candidateCells([], false)).toEqual([]);
    expect(candidateCells([], true).map((p) => `${p.x},${p.y}`).sort()).toEqual(['-1,0', '0,-1', '0,1', '1,0']);
  });

  it('stays inside the 16-cell bounds', () => {
    const edge = [{ x: 16, y: 0 }];
    const c = candidateCells([...LAUNCH, { x: 2, y: 0 }, ...Array.from({ length: 14 }, (_, i) => ({ x: 3 + i, y: 0 })), ...edge], false);
    expect(c.some((p) => p.x > 16)).toBe(false);
  });

  it('says why a cell will not do', () => {
    expect(cellProblem(LAUNCH, 1, 0, false)).toBe('taken');
    expect(cellProblem(LAUNCH, 0, 0, false)).toBe('hub');
    expect(cellProblem(LAUNCH, 1, -1, false)).toBe('ring');
    expect(cellProblem(LAUNCH, 1, -1, true)).toBe('');
    expect(cellProblem(LAUNCH, 3, 3, false)).toBe('apart');
    expect(cellProblem(LAUNCH, 17, 0, false)).toBe('bounds');
    expect(cellProblem(LAUNCH, 2, 0, false)).toBe('');
  });
});

describe('checkText', () => {
  it('turns every hub reason code into a plain sentence', () => {
    const codes = ['namespace', 'dup', 'name', 'objective', 'ragged', 'size', 'glyph', 'props', 'monsters', 'start', 'exit', 'chest', 'gates', 'dull', 'cell', 'canon', 'proof', 'par', 'caller'];
    for (const c of codes) {
      const t = checkText(c);
      expect(t, c).toMatch(/^[A-Z].*\.$/);
      expect(t).not.toContain('—');
    }
    expect(checkText('dup')).toBe('A room already lives at this path. Rename the room to get a new path.');
    expect(checkText('canon')).toBe('This exact map is already on the world. Change something to make it yours.');
    expect(checkText('something-new')).toBe('The hub said no (something-new).');
  });

  it('explains a refused cell from what the map shows', () => {
    expect(checkText('cell', { problem: 'taken' })).toBe('Someone took that cell. Pick another one.');
    expect(checkText('cell', { problem: 'ring' })).toBe('The 8 cells around the hub are kept for the hub admin. Pick a cell further out.');
    expect(checkText('cell', { problem: 'apart' })).toBe('A room has to touch the hub or another room. Pick a cell next to one.');
    expect(checkText('cell', { problem: '' })).toBe('The hub says that cell is not free. The map may have changed: reload it and pick again.');
  });
});

describe('checkRoom through qeval', () => {
  const input: PlaceInput = {
    roomID: `gno.land/r/${ME}/slime_cellar`,
    name: 'Slime Cellar',
    objective: 'EXIT',
    grid: '#######\n#@..E.#',
    props: '',
    chest: 0,
    proof: '2222222222222',
    x: 2,
    y: -1,
  };

  it('builds the call with Go string literals', () => {
    expect(checkRoomExpr(input)).toBe(
      `CheckRoom("gno.land/r/${ME}/slime_cellar", "Slime Cellar", "EXIT", "#######\\n#@..E.#", "", 2, -1, 0, "2222222222222")`,
    );
  });

  const fakeQ = (answers: Record<string, string>) => {
    const calls: string[] = [];
    return {
      calls,
      q: {
        async qevalString(pkg: string, expr: string) {
          expect(pkg).toBe(HUB);
          calls.push(expr);
          const key = Object.keys(answers).find((k) => k !== '*' && expr.includes(k)) ?? (answers['*'] !== undefined ? '*' : undefined);
          if (key === undefined) throw new Error(`unexpected ${expr}`);
          return answers[key]!;
        },
      },
    };
  };

  it('passes when the hub answers ""', async () => {
    const { q } = fakeQ({ ', 2, -1,': '' });
    expect(await checkPlacement(q, HUB, input, { rooms: LAUNCH, owner: false })).toEqual({ ok: true, code: '', text: 'The hub accepts this room at (2, -1).' });
  });

  it('fails with the reason in plain words', async () => {
    const { q } = fakeQ({ ', 2, -1,': 'par' });
    expect(await checkPlacement(q, HUB, input, { rooms: LAUNCH, owner: false })).toEqual({ ok: false, code: 'par', text: checkText('par') });
  });

  it('for the owner on a ring cell, accepts "cell" and checks the rest on a free outer cell', async () => {
    const ring = { ...input, x: 1, y: -1 };
    const { q, calls } = fakeQ({ ', 1, -1,': 'cell', '*': '' });
    const r = await checkPlacement(q, HUB, ring, { rooms: LAUNCH, owner: true });
    expect(r.ok).toBe(true);
    expect(r.code).toBe('cell');
    expect(r.text).toBe('A cell beside the hub: only the hub admin can publish here. Everything else checks out.');
    expect(calls).toHaveLength(2);
    // The second call is the same room on a free cell outside the ring.
    const m = /, (-?\d+), (-?\d+), 0, "/.exec(calls[1]!)!;
    expect(candidateCells(LAUNCH, false).some((p) => p.x === Number(m[1]) && p.y === Number(m[2]))).toBe(true);
  });

  it('for the owner on a ring cell, never calls it ok when no outer probe could check the rest', async () => {
    // Every probe cell answers "cell" too (taken meanwhile): nothing past the cell was checked.
    const { q, calls } = fakeQ({ ', 1, -1,': 'cell', '*': 'cell' });
    const r = await checkPlacement(q, HUB, { ...input, x: 1, y: -1 }, { rooms: LAUNCH, owner: true });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('unchecked');
    expect(r.text).toBe('A cell beside the hub. The hub could not check the rest of the room just now (the cells it tried are taken). Check again.');
    expect(calls.length).toBe(4); // the ring cell, then up to 3 outer probes
    // No free outer cell at all: nothing can be checked either.
    const lone = fakeQ({ ', 1, 0,': 'cell' });
    const r2 = await checkPlacement(lone.q, HUB, { ...input, x: 1, y: 0 }, { rooms: [], owner: true });
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('unchecked');
  });

  it('for the owner on a ring cell, uses the next probe when the first is taken', async () => {
    let n = 0;
    const q = {
      async qevalString(_pkg: string, expr: string) {
        if (expr.includes(', 1, -1,')) return 'cell';
        return ++n === 1 ? 'cell' : '';
      },
    };
    expect((await checkPlacement(q, HUB, { ...input, x: 1, y: -1 }, { rooms: LAUNCH, owner: true })).ok).toBe(true);
  });

  it('for the owner on a ring cell, still fails on the other checks', async () => {
    const { q } = fakeQ({ ', 1, -1,': 'cell', '*': 'canon' });
    expect(await checkPlacement(q, HUB, { ...input, x: 1, y: -1 }, { rooms: LAUNCH, owner: true })).toEqual({ ok: false, code: 'canon', text: checkText('canon') });
  });

  it('does not accept "cell" on a ring cell for anyone else', async () => {
    const { q } = fakeQ({ ', 1, -1,': 'cell' });
    const r = await checkPlacement(q, HUB, { ...input, x: 1, y: -1 }, { rooms: LAUNCH, owner: false });
    expect(r).toEqual({ ok: false, code: 'cell', text: checkText('cell', { problem: 'ring' }) });
  });

  it('reads the hub owner, or null when it cannot', async () => {
    expect(await hubOwner(fakeQ({ 'owner.Owner()': ME }).q, HUB)).toBe(ME);
    expect(await hubOwner({ qevalString: async () => Promise.reject(new Error('down')) }, HUB)).toBeNull();
    expect(await hubOwner(fakeQ({ 'owner.Owner()': 'junk' }).q, HUB)).toBeNull();
  });
});

describe('PkgWatch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('polls every 5 s until the package is live, then stops', async () => {
    const answers: (PkgMeta | Error)[] = [
      { path: 'p', status: 'absent' },
      new Error('network down'),
      { path: 'p', status: 'inert', reason: 'waiting for a package approver to enable it' },
      { path: 'p', status: 'live' },
    ];
    const read = vi.fn(async () => {
      const a = answers.shift()!;
      if (a instanceof Error) throw a;
      return a;
    });
    const seen: string[] = [];
    const w = new PkgWatch(read, (u) => seen.push(u.status));
    w.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['absent']);
    await vi.advanceTimersByTimeAsync(4999);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(['absent', 'error']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toEqual(['absent', 'error', 'inert', 'live']);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(4);
    expect(w.live).toBe(true);
  });

  it('runs a single loop after stop() and start() while a read is in flight', async () => {
    const resolvers: ((m: PkgMeta) => void)[] = [];
    const read = vi.fn(() => new Promise<PkgMeta>((r) => resolvers.push(r)));
    const seen: string[] = [];
    const w = new PkgWatch(read, (u) => seen.push(u.status));
    w.start();
    await vi.advanceTimersByTimeAsync(0);
    w.stop();
    w.start(); // a second loop begins while the first read is still out
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    resolvers[0]!({ path: 'p', status: 'absent' }); // the old loop's answer: ignored, nothing scheduled
    resolvers[1]!({ path: 'p', status: 'absent' });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['absent']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(3);
    resolvers[2]!({ path: 'p', status: 'absent' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(4); // one read per 5 s: one loop
    w.stop();
  });

  it('stops on request and never overlaps reads', async () => {
    let resolve: (m: PkgMeta) => void = () => undefined;
    const read = vi.fn(() => new Promise<PkgMeta>((r) => (resolve = r)));
    const w = new PkgWatch(read, () => undefined);
    w.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(read).toHaveBeenCalledTimes(1); // the first read has not answered
    resolve({ path: 'p', status: 'absent' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(2);
    w.stop();
    resolve({ path: 'p', status: 'absent' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('status and publish', () => {
  it('explains each package status', () => {
    expect(pkgStatusText({ status: 'absent' })).toBe('Not on the chain yet. Run the addpkg command, then wait here.');
    expect(pkgStatusText({ status: 'inert', reason: 'waiting for a package approver to enable it' })).toBe(
      'Uploaded. Onyx is checking it before it goes live (waiting for a package approver to enable it).',
    );
    expect(pkgStatusText({ status: 'live' })).toBe('Live. Publish it to put it on the map.');
    expect(pkgStatusText({ status: 'error', message: 'timeout' })).toBe('Could not ask the chain (timeout). Trying again.');
  });

  it('builds the Publish call for Adena', () => {
    expect(publishMessage(ME, `gno.land/r/${ME}/slime_cellar`, -2, 0)).toEqual({
      type: '/vm.m_call',
      value: { caller: ME, send: '', max_deposit: '', pkg_path: `gno.land/r/${ME}/slime_cellar`, func: 'Publish', args: ['-2', '0'] },
    });
  });
});

describe('publishWithAdena', () => {
  const pkg = `gno.land/r/${ME}/slime_cellar`;
  function adena() {
    const calls: Parameters<AdenaApi['DoContract']>[0][] = [];
    const api = {
      DoContract: async (p: Parameters<AdenaApi['DoContract']>[0]) => (
        calls.push(p), { code: 0, status: 'success', type: 'TRANSACTION_SUCCESS', message: '', data: { hash: 'ab'.repeat(32) } }
      ),
    } as unknown as AdenaApi;
    return { api, calls };
  }

  it('sends the Publish call with its simulated gas and a fee at the live price', async () => {
    const { api, calls } = adena();
    const { rpc, simulated } = feeNode({ gasUsed: 75_700_000 });
    expect(await publishWithAdena(api, rpc, ME, pkg, -2, 0)).toMatch(/=$/);
    expect(simulated).toHaveLength(1);
    expect(calls).toEqual([{ messages: [publishMessage(ME, pkg, -2, 0)], memo: 'torchbeat forge', gasWanted: 98_410_000, gasFee: 98_410 }]);
    expect(meetsPrice(calls[0]!)).toBe(true);
  });

  it('gives a first tx the same Publish budget the gnokey command uses, priced live', async () => {
    const { api, calls } = adena();
    await publishWithAdena(api, feeNode({ pubKey: false, price: async () => ({ gas: 1000n, amount: 2n }) }).rpc, ME, pkg, 3, 1);
    expect(calls[0]).toMatchObject({ gasWanted: GAS.publish.wanted, gasFee: (GAS.publish.wanted * 2) / 1000 });
  });

  it('asks Adena nothing when the gas price cannot be read', async () => {
    const { api, calls } = adena();
    const rpc = feeNode({ price: () => Promise.reject(new GasPriceError('unreadable')) }).rpc;
    await expect(publishWithAdena(api, rpc, ME, pkg, 3, 1)).rejects.toBeInstanceOf(GasPriceError);
    expect(calls).toEqual([]);
  });
});

describe('deployedSource', () => {
  const ours = 'package x\n\nconst a = 1\n';
  it('compares the live room.gno with the export', async () => {
    const at: string[] = [];
    const read = async (p: string) => (at.push(p), ours);
    expect(await deployedSource(read, 'gno.land/r/a/x', ours)).toBe('same');
    expect(at).toEqual(['gno.land/r/a/x/room.gno']);
    expect(await deployedSource(async () => ours.replace(/\n/g, '\r\n'), 'gno.land/r/a/x', ours)).toBe('same');
    expect(await deployedSource(async () => 'package x\n\nconst a = 2\n', 'gno.land/r/a/x', ours)).toBe('different');
    expect(await deployedSource(async () => Promise.reject(new Error('down')), 'gno.land/r/a/x', ours)).toBe('unknown');
  });
});

describe('confirmDeployed', () => {
  const ours = 'package x\n';
  it('retries a failed read, then gives its answer', async () => {
    const answers = [new Error('down'), new Error('down'), ours];
    const read = vi.fn(async () => {
      const a = answers.shift()!;
      if (a instanceof Error) throw a;
      return a;
    });
    expect(await confirmDeployed(read, 'gno.land/r/a/x', ours, { attempts: 3, delayMs: 0 })).toBe('same');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('stays unknown when every read fails, and does not retry a real answer', async () => {
    const fail = vi.fn(async () => Promise.reject(new Error('down')));
    expect(await confirmDeployed(fail, 'p', ours, { attempts: 3, delayMs: 0 })).toBe('unknown');
    expect(fail).toHaveBeenCalledTimes(3);
    const other = vi.fn(async () => 'package y\n');
    expect(await confirmDeployed(other, 'p', ours, { attempts: 3, delayMs: 0 })).toBe('different');
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe('publishGate', () => {
  const live = { status: 'live' as const };
  it('allows Publish (button and gnokey command) only once the live code is this room', () => {
    expect(publishGate(live, 'same')).toEqual({ publish: true, command: true, message: null });
    for (const d of [null, 'unknown', 'different'] as const) {
      const g = publishGate(live, d);
      expect(g.publish, String(d)).toBe(false);
      expect(g.command, String(d)).toBe(false);
      expect(g.message, String(d)).toMatch(/^[A-Z].*\.$/);
    }
    expect(publishGate(live, null).message).toBe('Checking that the uploaded code is this room...'.replace('...', '.'));
    expect(publishGate(live, 'unknown').message).toBe('Could not read the uploaded code to check it is this room. Check again.');
    expect(publishGate(live, 'different').message).toBe(
      'A different version of this room is live at this path, and packages cannot change. Rename the room to get a new path, then export again.',
    );
  });

  it('keeps Publish closed until the package is live', () => {
    for (const u of [null, { status: 'absent' as const }, { status: 'inert' as const }, { status: 'error' as const, message: 'x' }]) {
      const g = publishGate(u, 'same');
      expect(g.publish).toBe(false);
      expect(g.command).toBe(false);
      expect(g.message).toBe('Publish opens here once the package is live and checked.');
    }
  });
});
