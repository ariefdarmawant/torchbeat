package main

import (
	"encoding/json"
	"strings"
	"testing"

	"torchbeat/wasm/sim"
)

const cellarGrid = `
##########
#@.......#
#######..#
#....s...#
#..#######
#.......E#
##########`

const cellarProof = "2222223344444433222222"

// bridgeGrid has crumble tiles right of the start and a gargoyle.
const bridgeGrid = `
#############
######g######
#@.%%%%%%%.s#
#~~~~~~~~~..#
#~~~~~~~~~..#
#..%%%%%%%.C#
#..~~~~~~~~~#
#..~~~~~~~~~#
#s.%%%%%%%.E#
#############`

// gateGrid: two steps east put the hero on the plate at (3,1), which opens the gate at (4,1).
const gateGrid = `
#######
#@._|E#
#.....#
#.....#
#.....#
#.....#
#######`

type snapMon struct {
	K      int  `json:"k"`
	X      int  `json:"x"`
	Y      int  `json:"y"`
	HP     int  `json:"hp"`
	Alive  bool `json:"alive"`
	Facing int  `json:"facing"`
	Phase  int  `json:"phase"`
	Wind   int  `json:"wind"`
	Aim    bool `json:"aim"`
	CD     int  `json:"cd"`
}

type snapProj struct {
	X    int  `json:"x"`
	Y    int  `json:"y"`
	DX   int  `json:"dx"`
	DY   int  `json:"dy"`
	Fire bool `json:"fire"`
}

type snap struct {
	Beat    int        `json:"beat"`
	HX      int        `json:"hx"`
	HY      int        `json:"hy"`
	HP      int        `json:"hp"`
	MaxHP   int        `json:"maxHp"`
	Inv     int        `json:"inv"`
	DashCD  int        `json:"dashCd"`
	DashMax int        `json:"dashMax"`
	Won     bool       `json:"won"`
	Dead    bool       `json:"dead"`
	Ev      uint32     `json:"ev"`
	Damage  int        `json:"damage"`
	Kills   int        `json:"kills"`
	Chest   bool       `json:"chest"`
	Mons    []snapMon  `json:"mons"`
	Projs   []snapProj `json:"projs"`
	Tiles   [][2]int   `json:"tiles"`
}

func mustSession(t *testing.T, grid, props, obj string, relic uint8) *session {
	t.Helper()
	s, why := newSession(grid, props, obj, relic, 0)
	if why != "" {
		t.Fatalf("newSession: %q", why)
	}
	return s
}

func decode(t *testing.T, js string) snap {
	t.Helper()
	if !json.Valid([]byte(js)) {
		t.Fatalf("invalid JSON: %s", js)
	}
	var s snap
	dec := json.NewDecoder(strings.NewReader(js))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil {
		t.Fatalf("decode %s: %v", js, err)
	}
	return s
}

func TestNewSessionRejectsBadRooms(t *testing.T) {
	if _, why := newSession("###\n#@#\n###", "", "EXIT", 0, 0); why != "map:size" {
		t.Fatalf("tiny grid: got %q, want map:size", why)
	}
	if _, why := newSession(cellarGrid, "", "WIN", 0, 0); why == "" || !strings.HasPrefix(why, "map:") {
		t.Fatalf("bad objective: got %q", why)
	}
}

func TestFirstSnapshotListsEveryTile(t *testing.T) {
	s := mustSession(t, cellarGrid, "0", "EXIT", 0)
	got := decode(t, s.snapshot())
	if got.Beat != 0 || got.HX != 1 || got.HY != 1 || got.HP != 3 || got.MaxHP != 3 || got.DashMax != 5 {
		t.Fatalf("initial state wrong: %+v", got)
	}
	if len(got.Tiles) != 10*7 {
		t.Fatalf("first snapshot has %d tiles, want 70", len(got.Tiles))
	}
	for i, tv := range got.Tiles {
		if tv[0] != i {
			t.Fatalf("tile %d listed out of order: %v", i, tv)
		}
	}
	// The start tile and the slime's spawn tile are floor at runtime.
	if got.Tiles[1*10+1][1] != int(sim.TFloor) {
		t.Fatalf("start tile = %q, want floor", rune(got.Tiles[11][1]))
	}
	if len(got.Mons) != 1 || got.Mons[0].K != int(sim.KSlime) || got.Mons[0].X != 5 || got.Mons[0].Y != 3 || !got.Mons[0].Alive {
		t.Fatalf("mons wrong: %+v", got.Mons)
	}
	if got.Projs == nil || len(got.Projs) != 0 {
		t.Fatalf("projs should be an empty array, got %v", got.Projs)
	}
	// A second snapshot without a step changes nothing.
	if again := decode(t, s.snapshot()); len(again.Tiles) != 0 {
		t.Fatalf("repeat snapshot re-sent %d tiles", len(again.Tiles))
	}
}

func TestStepSendsOnlyChangedTiles(t *testing.T) {
	s := mustSession(t, bridgeGrid, "900", "EXIT", 0)
	decode(t, s.snapshot())
	w := 13
	// Two steps east: onto the floor, then onto the first crumble tile (3,2).
	for i, want := range []int{0, 0} {
		if got := decode(t, s.step(2)); len(got.Tiles) != want {
			t.Fatalf("step %d: %d changed tiles %v, want %d", i, len(got.Tiles), got.Tiles, want)
		}
	}
	// Leaving the crumble marks it.
	got := decode(t, s.step(2))
	if len(got.Tiles) != 1 || got.Tiles[0] != [2]int{2*w + 3, int(sim.TCrumbleMark)} {
		t.Fatalf("leaving crumble: tiles %v, want [[%d %d]]", got.Tiles, 2*w+3, sim.TCrumbleMark)
	}
	// Next beat the mark becomes a pit, and the tile just left is marked.
	got = decode(t, s.step(2))
	want := map[int]int{2*w + 3: int(sim.TPit), 2*w + 4: int(sim.TCrumbleMark)}
	if len(got.Tiles) != 2 {
		t.Fatalf("collapse: tiles %v, want %v", got.Tiles, want)
	}
	for _, tv := range got.Tiles {
		if want[tv[0]] != tv[1] {
			t.Fatalf("collapse: tiles %v, want %v", got.Tiles, want)
		}
	}
	if got.Ev&sim.EvCrumble == 0 {
		t.Fatalf("collapse beat missing EvCrumble: %b", got.Ev)
	}
}

func TestSnapshotReportsOpenGates(t *testing.T) {
	s := mustSession(t, gateGrid, "", "EXIT", 0)
	first := decode(t, s.snapshot())
	if first.Tiles[1*7+4][1] != int(sim.TGate) {
		t.Fatalf("gate should start closed, got %q", rune(first.Tiles[11][1]))
	}
	got := decode(t, s.step(2)) // onto the floor at (2,1)
	if len(got.Tiles) != 0 {
		t.Fatalf("step to floor changed tiles: %v", got.Tiles)
	}
	got = decode(t, s.step(2)) // onto the plate
	if len(got.Tiles) != 1 || got.Tiles[0] != [2]int{1*7 + 4, int(sim.TGateOpen)} {
		t.Fatalf("plate held: tiles %v, want gate open", got.Tiles)
	}
	if got.Ev&sim.EvGate == 0 {
		t.Fatalf("missing EvGate")
	}
}

func TestUndoRestoresStateAndDiffBaseline(t *testing.T) {
	ref := mustSession(t, bridgeGrid, "900", "EXIT", 0)
	s := mustSession(t, bridgeGrid, "900", "EXIT", 0)
	if s.undo() {
		t.Fatal("undo before any step should fail")
	}
	decode(t, ref.snapshot())
	decode(t, s.snapshot())
	for _, a := range []uint8{2, 2, 2} {
		ref.step(a)
		s.step(a)
	}
	// s waits, then undoes the wait and steps east like ref.
	s.step(0)
	if !s.undo() {
		t.Fatal("undo after a step should succeed")
	}
	if s.undo() {
		t.Fatal("only one step can be undone")
	}
	a, b := ref.step(2), s.step(2)
	if a != b {
		t.Fatalf("after undo and re-step:\n got %s\nwant %s", b, a)
	}
	if ref.g.StateHash() != s.g.StateHash() {
		t.Fatal("state hash differs after undo and re-step")
	}
}

func TestCellarProofWinsOnLastStep(t *testing.T) {
	s := mustSession(t, cellarGrid, "0", "EXIT", 0)
	decode(t, s.snapshot())
	for i := 0; i < len(cellarProof); i++ {
		got := decode(t, s.step(cellarProof[i]-'0'))
		last := i == len(cellarProof)-1
		if got.Won != last {
			t.Fatalf("beat %d: won=%v", i, got.Won)
		}
		if got.Beat != i+1 {
			t.Fatalf("beat %d: snapshot beat %d", i, got.Beat)
		}
		if last && got.Ev&sim.EvWin == 0 {
			t.Fatalf("winning beat lacks EvWin")
		}
	}
}

func TestStepReportsProjectilesAndMonsterFields(t *testing.T) {
	// The bridge gargoyle (phase 1 from props "9" = facing 2, phase 1) fires south.
	s := mustSession(t, bridgeGrid, "900", "EXIT", 0)
	decode(t, s.snapshot())
	var seen bool
	for i := 0; i < 8 && !seen; i++ {
		got := decode(t, s.step(0))
		if len(got.Projs) > 0 {
			p := got.Projs[0]
			if !p.Fire || p.DX != 0 || p.DY != 1 {
				t.Fatalf("fireball wrong: %+v", p)
			}
			seen = true
		}
		if got.Mons[0].K != int(sim.KGargoyle) || got.Mons[0].Facing != 2 || got.Mons[0].Phase != 1 {
			t.Fatalf("gargoyle fields wrong: %+v", got.Mons[0])
		}
	}
	if !seen {
		t.Fatal("no fireball in 8 beats")
	}
}

func TestJSONStringEscapes(t *testing.T) {
	for _, in := range []string{"", "plain", `q"uote`, `back\slash`, "nl\nt\tcr\r", "\x00\x1f\x7f", "héllo ☃", "</script>"} {
		out := string(appendJSONString(nil, in))
		var back string
		if err := json.Unmarshal([]byte(out), &back); err != nil {
			t.Fatalf("%q -> %s: %v", in, out, err)
		}
		if back != in {
			t.Fatalf("%q round-tripped to %q via %s", in, back, out)
		}
	}
}
