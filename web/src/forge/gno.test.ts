// Runs an exported room through the real Gno toolchain: writes room.gno and
// gnomod.toml (namespace tbforgetest) into the gno/ workspace next to the hub,
// adds a small room_test.gno that replays the proof with sim and asks the hub's
// CheckRoom, then runs `gno lint` and `gno test` and deletes the folder.
// Needs gno (GNOROOT and PATH default to ~/.gno like tools/e2e.sh).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { exportRoom, type ExportInput } from './export';
import { KNOWN } from '../test/forge-room';

const GNO_DIR = fileURLToPath(new URL('../../../gno/', import.meta.url));
const NS = 'tbforgetest';
const HOME = process.env.HOME ?? '';
const ENV = { ...process.env, GNOROOT: process.env.GNOROOT ?? `${HOME}/.gno/src`, PATH: `${process.env.PATH}:${HOME}/.gno/bin` };
const hasGno = spawnSync('sh', ['-c', 'command -v gno'], { env: ENV }).status === 0;

/** The test file written beside the exported room (never shipped by the Forge). */
function roomTest(pkg: string): string {
  return `package ${pkg}

import (
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/p/tbdev/torchbeat/sim"
	torchbeat "gno.land/r/tbdev/torchbeat/v1"
)

func TestProof(t *testing.T) {
	m, why := sim.Parse(grid, props, objective)
	urequire.Equal(t, "", why)
	urequire.Equal(t, "", sim.Validate(&m))
	r := sim.Run(&m, 0, proof)
	uassert.True(t, r.Cleared)
	uassert.Equal(t, "ok", r.Reason)
	uassert.Equal(t, len(proof), int(r.Beats))
	uassert.True(t, r.Beats >= 12)
	uassert.Equal(t, chest != 0, m.HasChest)
}

// The test chain has no rooms, so every cell beside the hub is in the ring:
// a room that passes every check up to the cell reads "cell".
func TestCheckRoom(t *testing.T) {
	uassert.Equal(t, "cell", torchbeat.CheckRoom(roomID, name, objective, grid, props, 1, 0, chest, proof))
}

func TestRoomID(cur realm, t *testing.T) {
	uassert.Equal(t, roomID, cur.PkgPath())
}

// Publish reaches the hub with the author as caller and the cell from its
// arguments: a cell touching nothing is refused there.
func TestPublishTakesTheCell(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm(testutils.TestAddress("author")))
	uassert.AbortsWithMessage(t, cur, "cell", func() { Publish(cross(cur), 5, 5) })
}

func TestClaimRefusesNonClearer(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm(testutils.TestAddress("alice")))
	uassert.AbortsWithMessage(t, cur, "not cleared", func() { Claim(cross(cur)) })
	uassert.Equal(t, 0, Badges())
}

func TestRender(t *testing.T) {
	page := Render("")
	uassert.True(t, strings.HasPrefix(page, "# "+name+"\\n\\n"))
	uassert.True(t, len(lore) > 0)
	for _, l := range lore {
		uassert.True(t, strings.Contains(page, "*"+l+"*"))
	}
	uassert.True(t, strings.Contains(page, "**0** clears · **0** explorers · **0** badges claimed"))
	uassert.True(t, strings.Contains(page, "]("+hubPage+":room/"+roomID+")"))
	uassert.True(t, strings.Contains(renderPage(1, 1), "**1** clear · **1** explorer"))
}

// Lore opens line by line at 10, 50 and 100 clears, as in the launch rooms.
func TestSealedLore(t *testing.T) {
	urequire.Equal(t, 3, len(sealed))
	cases := []struct {
		clears int
		open   int
		next   string
	}{{9, 0, "10 clears"}, {10, 1, "50 clears"}, {49, 1, "50 clears"}, {50, 2, "100 clears"}, {100, 3, ""}}
	for _, c := range cases {
		page := renderPage(c.clears, 1)
		for i, s := range sealed {
			uassert.Equal(t, i < c.open, strings.Contains(page, s.line))
		}
		if c.next != "" {
			uassert.True(t, strings.Contains(page, "opens at "+c.next))
		} else {
			uassert.False(t, strings.Contains(page, "opens at"))
		}
	}
}
`;
}

function gno(args: string[]): { status: number | null; out: string } {
  const r = spawnSync('gno', args, { cwd: GNO_DIR, env: ENV, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

const written: string[] = [];

function writeRoom(input: ExportInput): { dir: string; rel: string } {
  const r = exportRoom(input, { namespace: NS });
  const rel = `./r/${NS}/${r.slug}`;
  const dir = `${GNO_DIR}r/${NS}/${r.slug}`;
  if (existsSync(dir)) rmSync(dir, { recursive: true });
  mkdirSync(dir, { recursive: true });
  written.push(dir);
  writeFileSync(`${dir}/room.gno`, r.roomGno);
  writeFileSync(`${dir}/gnomod.toml`, r.gnomod);
  writeFileSync(`${dir}/room_test.gno`, roomTest(r.slug));
  return { dir, rel };
}

afterAll(() => {
  for (const d of written) rmSync(d, { recursive: true, force: true });
  rmSync(`${GNO_DIR}r/${NS}`, { recursive: true, force: true });
});

describe.skipIf(!hasGno)('exported room against the Gno toolchain', () => {
  it('passes gno lint and gno test (proof replayed through sim, CheckRoom, Publish, Render)', () => {
    const { rel } = writeRoom(KNOWN);
    const lint = gno(['lint', rel]);
    expect(lint.status, lint.out).toBe(0);
    const test = gno(['test', '-v', rel]);
    expect(test.status, test.out).toBe(0);
    for (const name of ['TestProof', 'TestCheckRoom', 'TestRoomID', 'TestPublishTakesTheCell', 'TestClaimRefusesNonClearer', 'TestRender', 'TestSealedLore']) {
      expect(test.out, name).toContain(`--- PASS: ${name}`);
    }
  }, 180_000);

  it('works for a SLAY room with no lore, a Go keyword name and every monster kind', () => {
    const grid = ['#######E#', '#.......#', '#..a..g.#', '#.......#', '#.b...s.#', '#@......#', '#########'].join('\n');
    const input: ExportInput = { ...KNOWN, name: 'Select', objective: 'SLAY', grid, props: '4c08', chest: 0, proof: '', lore: '', sealed: ['', '', ''] };
    // No proof needed for lint; TestProof is expected to fail on an empty proof, so only lint runs here.
    const { rel } = writeRoom(input);
    const lint = gno(['lint', rel]);
    expect(lint.status, lint.out).toBe(0);
  }, 120_000);
});
