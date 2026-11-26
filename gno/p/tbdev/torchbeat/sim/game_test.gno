package sim

import "testing"

// mk builds a map from rows of equal width, bypassing Validate.
func mk(rows ...string) *Map {
	m := &Map{W: uint8(len(rows[0])), H: uint8(len(rows))}
	for y := 0; y < len(rows); y++ {
		for x := 0; x < len(rows[y]); x++ {
			c := rows[y][x]
			m.Tiles[y*int(m.W)+x] = c
			if c == TStart {
				m.StartX, m.StartY = int8(x), int8(y)
			}
		}
	}
	return m
}

// corridor puts a 7-wide row at y=1 of a walled 7x7 room.
func corridor(row string) *Map {
	return mk("#######", row, "#######", "#######", "#######", "#######", "#######")
}

func TestNewGameRelics(t *testing.T) {
	m := corridor("#@...E#")
	cases := []struct {
		relic    uint8
		hp, dash int8
	}{{0, 3, 5}, {1, 2, 3}, {2, 4, 8}}
	for _, c := range cases {
		g := NewGame(m, c.relic)
		if g.HP != c.hp || g.MaxHP != c.hp || int8(g.DashMax) != c.dash {
			t.Fatalf("relic %d: hp %d maxhp %d dash %d", c.relic, g.HP, g.MaxHP, g.DashMax)
		}
		if g.HX != 1 || g.HY != 1 || g.Tiles[8] != TFloor {
			t.Fatalf("start %d,%d tile %c", g.HX, g.HY, g.Tiles[8])
		}
	}
}

func TestNewGameSpawnsMonsters(t *testing.T) {
	m := corridor("#@.s.E#")
	m.Mons[0] = Mon{KSlime, 3, 1, 1, 2, 1}
	m.NMons = 1
	g := NewGame(m, 0)
	e := g.Mons[0]
	if !e.Alive || e.Kind != KSlime || e.X != 3 || e.HP != 1 || e.Facing != 2 || e.Phase != 1 {
		t.Fatalf("ent %v", e)
	}
	if g.Mons[1].Alive {
		t.Fatalf("extra ent alive")
	}
}

func TestWalkToExit(t *testing.T) {
	r := Run(corridor("#@...E#"), 0, "2222")
	if !r.Cleared || r.Beats != 4 || r.Reason != "ok" || r.Damage != 0 {
		t.Fatalf("%v", r)
	}
}

func TestRouteHash(t *testing.T) {
	r := Run(corridor("#@...E#"), 0, "2222")
	h := uint32(2166136261)
	for _, x := range []uint8{2, 3, 4, 5} {
		h = (h ^ uint32(x)) * 16777619
		h = (h ^ 1) * 16777619
	}
	if r.RouteHash != h {
		t.Fatalf("route %d want %d", r.RouteHash, h)
	}
}

func TestWallBlocks(t *testing.T) {
	g := NewGame(corridor("#@...E#"), 0)
	g.Step(4) // west into wall
	if g.HX != 1 || g.Ev&EvBump == 0 || g.Ev&EvMove != 0 {
		t.Fatalf("hx %d ev %b", g.HX, g.Ev)
	}
	g.Step(1) // north into wall
	g.Step(3) // south into wall
	if g.HX != 1 || g.HY != 1 || g.Beat != 3 {
		t.Fatalf("pos %d,%d beat %d", g.HX, g.HY, g.Beat)
	}
	g.Step(2)
	if g.HX != 2 || g.Ev != EvMove {
		t.Fatalf("hx %d ev %b", g.HX, g.Ev)
	}
}

func TestPitKills(t *testing.T) {
	g := NewGame(corridor("#@~.E.#"), 0)
	g.Step(2)
	if !g.Dead || g.Ev&EvFall == 0 {
		t.Fatalf("dead %v ev %b", g.Dead, g.Ev)
	}
	r := Run(corridor("#@~.E.#"), 0, "22")
	if r.Cleared || r.Reason != "dead" || r.FailBeat != 1 {
		t.Fatalf("%v", r)
	}
}

func TestSpikePhase(t *testing.T) {
	// Spikes at x=2,y=1: up when (beat+3)%4 >= 2, i.e. beat%4 in {3,0}.
	// Step east at beat 0 lands on spikes with beat 0: (0+2+1)%4=3 -> up.
	g := NewGame(corridor("#@^.E.#"), 0)
	g.Step(2)
	if g.HP != 2 || g.Damage != 1 || g.Inv != 2 || g.Ev&EvHurt == 0 {
		t.Fatalf("hp %d dmg %d inv %d", g.HP, g.Damage, g.Inv)
	}
	// Wait on the spikes during invulnerability: no further damage.
	g.Step(0)
	g.Step(0)
	if g.HP != 2 || g.Inv != 0 {
		t.Fatalf("hp %d inv %d", g.HP, g.Inv)
	}
	// Beat 3: (3+3)%4=2 -> up, inv gone: hurt again.
	g.Step(0)
	if g.HP != 1 || g.Damage != 2 {
		t.Fatalf("hp %d dmg %d", g.HP, g.Damage)
	}

	// Beat 1 arrival: (1+3)%4=0 -> down, no damage.
	g = NewGame(corridor("#@^.E.#"), 0)
	g.Step(0)
	g.Step(2)
	if g.HP != 3 {
		t.Fatalf("down spikes hurt: hp %d", g.HP)
	}
	// Beat 2 wait on spikes: (2+3)%4=1 -> down. Beat 3: up.
	g.Step(0)
	if g.HP != 3 {
		t.Fatalf("hp %d", g.HP)
	}
	g.Step(0)
	if g.HP != 2 {
		t.Fatalf("up spikes did not hurt: hp %d", g.HP)
	}
}

func TestSpikeDeath(t *testing.T) {
	g := NewGame(corridor("#@^.E.#"), 1) // 2 HP
	g.Step(2)                            // hurt, HP 1
	g.Step(0)
	g.Step(0)
	g.Step(0) // beat 3, up again
	if !g.Dead || g.Ev&EvDie == 0 {
		t.Fatalf("hp %d dead %v", g.HP, g.Dead)
	}
}

func TestCrumble(t *testing.T) {
	g := NewGame(corridor("#@%..E#"), 0)
	g.Step(2) // onto crumble
	if g.Tiles[9] != TCrumble {
		t.Fatalf("crumble changed early: %c", g.Tiles[9])
	}
	g.Step(2) // leave: marked, not yet pit
	if g.Tiles[9] == TPit || g.Tiles[9] == TCrumble {
		t.Fatalf("marked tile is %c", g.Tiles[9])
	}
	g.Step(2) // one beat later: pit
	if g.Tiles[9] != TPit || g.Ev&EvCrumble == 0 {
		t.Fatalf("tile %c ev %b", g.Tiles[9], g.Ev)
	}
	if g.Dead {
		t.Fatalf("died")
	}
	// Going back onto the pit kills.
	g.Step(4)
	g.Step(4)
	if !g.Dead {
		t.Fatalf("not dead")
	}
}

func TestCrumbleStandingBackFalls(t *testing.T) {
	g := NewGame(corridor("#@%..E#"), 0)
	g.Step(2)
	g.Step(2) // leave, marked
	g.Step(4) // step back onto marked tile; it turns to pit this beat
	if !g.Dead || g.Ev&EvFall == 0 {
		t.Fatalf("dead %v ev %b", g.Dead, g.Ev)
	}
}

func TestPlateOpensGate(t *testing.T) {
	m := mk("#######", "#@_|.E#", "#######", "#######", "#######", "#######", "#######")
	g := NewGame(m, 0)
	g.Step(2) // onto plate
	if g.Tiles[10] == TGate || g.Ev&EvGate == 0 {
		t.Fatalf("gate %c ev %b", g.Tiles[10], g.Ev)
	}
	g.Step(2) // through the gate
	if g.HX != 3 {
		t.Fatalf("hx %d", g.HX)
	}
	// plate released but hero stands in the gate: stays open
	if g.Tiles[10] == TGate {
		t.Fatalf("gate closed on hero")
	}
	g.Step(2)
	if g.Tiles[10] != TGate {
		t.Fatalf("gate did not close: %c", g.Tiles[10])
	}
	// closed gate bumps
	g.Step(4)
	if g.HX != 4 || g.Ev&EvBump == 0 {
		t.Fatalf("hx %d ev %b", g.HX, g.Ev)
	}
}

func TestClosedGateBumps(t *testing.T) {
	m := mk("#######", "#@|_.E#", "#######", "#######", "#######", "#######", "#######")
	g := NewGame(m, 0)
	g.Step(2)
	if g.HX != 1 || g.Ev&EvBump == 0 {
		t.Fatalf("hx %d ev %b", g.HX, g.Ev)
	}
}

func TestDashOverPit(t *testing.T) {
	r := Run(corridor("#@~.E.#"), 0, "62")
	if !r.Cleared || r.Beats != 2 {
		t.Fatalf("%v", r)
	}
}

func TestDashLandsOnPitDies(t *testing.T) {
	g := NewGame(corridor("#@.~E.#"), 0)
	g.Step(6)
	if !g.Dead || g.Ev&EvFall == 0 {
		t.Fatalf("dead %v", g.Dead)
	}
}

func TestDashOverSpikesSafe(t *testing.T) {
	g := NewGame(corridor("#@^.E.#"), 0)
	g.Step(6)
	if g.HX != 3 || g.HP != 3 || g.Ev&EvDash == 0 {
		t.Fatalf("hx %d hp %d", g.HX, g.HP)
	}
}

func TestDashInvulnerable(t *testing.T) {
	// Tile1 spikes, tile2 wall: lands on tile1 at beat 0, where (0+2+1)%4 = 3 is up.
	m := corridor("#@^#E.#")
	g := NewGame(m, 0)
	g.Step(6)
	if g.HX != 2 || g.HP != 3 {
		t.Fatalf("hx %d hp %d", g.HX, g.HP)
	}
	if g.Inv != 0 {
		t.Fatalf("dash invulnerability leaked into Inv: %d", g.Inv)
	}
}

func TestDashStopsBeforeWall(t *testing.T) {
	g := NewGame(corridor("#@.#E.#"), 0)
	g.Step(6)
	if g.HX != 2 || g.DashCD == 0 {
		t.Fatalf("hx %d cd %d", g.HX, g.DashCD)
	}
	g = NewGame(corridor("#@##E.#"), 0)
	g.Step(6)
	if g.HX != 1 || g.Ev&EvBump == 0 || g.DashCD != 0 {
		t.Fatalf("blocked dash: hx %d ev %b cd %d", g.HX, g.Ev, g.DashCD)
	}
}

func TestDashCooldown(t *testing.T) {
	g := NewGame(corridor("#@....#"), 0)
	g.Step(6)
	if g.HX != 3 || g.DashCD != 4 {
		t.Fatalf("hx %d cd %d", g.HX, g.DashCD)
	}
	g.Step(6) // on cooldown: wait + bump
	if g.HX != 3 || g.Ev&EvBump == 0 || g.Ev&EvDash != 0 {
		t.Fatalf("hx %d ev %b", g.HX, g.Ev)
	}
	g.Step(0)
	g.Step(0)
	g.Step(0) // cd 4 -> 0 after 4 decrements total (one per beat)
	if g.DashCD != 0 {
		t.Fatalf("cd %d", g.DashCD)
	}
	g.Step(8)
	if g.Ev&EvDash == 0 {
		t.Fatalf("dash not allowed after cooldown, ev %b", g.Ev)
	}
}

func TestChestPickup(t *testing.T) {
	g := NewGame(corridor("#@C.E.#"), 0)
	g.Step(2)
	if !g.Chest || g.Ev&EvChest == 0 || g.Tiles[9] != TFloor {
		t.Fatalf("chest %v tile %c", g.Chest, g.Tiles[9])
	}
}

func TestSlayExit(t *testing.T) {
	m := corridor("#@.sE.#")
	m.Obj = ObjSlay
	m.Mons[0] = Mon{KSlime, 3, 1, 1, 0, 0}
	m.NMons = 1
	g := NewGame(m, 0)
	g.Step(2)
	if g.Won {
		t.Fatalf("won early")
	}
	// Gargoyles do not count.
	m3 := corridor("#@E.g.#")
	m3.Obj = ObjSlay
	m3.Mons[0] = Mon{KGargoyle, 4, 1, 0, 0, 0}
	m3.NMons = 1
	g = NewGame(m3, 0)
	g.Step(2)
	if !g.Won || g.Ev&EvWin == 0 {
		t.Fatalf("gargoyle blocked exit")
	}
	// Living slime keeps exit shut.
	m4 := corridor("#@E.s.#")
	m4.Obj = ObjSlay
	m4.Mons[0] = Mon{KSlime, 4, 1, 1, 0, 0}
	m4.NMons = 1
	g = NewGame(m4, 0)
	g.Step(2)
	if g.Won {
		t.Fatalf("won with slime alive")
	}
	g.kill(0)
	g.Step(0)
	if !g.Won {
		t.Fatalf("exit did not open when slime dead")
	}
}

// A gargoyle is the one monster that blocks both a step and a dash; other monsters
// are bump-attacked or shoved (monsters_test.gno).
func TestMonsterBlocksHero(t *testing.T) {
	m := corridor("#@g..E#")
	m.Mons[0] = Mon{KGargoyle, 2, 1, 0, 0, 1}
	m.NMons = 1
	g := NewGame(m, 0)
	g.Step(2)
	if g.HX != 1 || g.Ev&EvBump == 0 {
		t.Fatalf("hx %d", g.HX)
	}
	g.Step(6)
	if g.HX != 1 {
		t.Fatalf("dashed through monster: hx %d", g.HX)
	}
}

func TestStepAfterWinIsNoop(t *testing.T) {
	g := NewGame(corridor("#@E...#"), 0)
	g.Step(2)
	b, r := g.Beat, g.Route
	g.Step(2)
	if g.Beat != b || g.Route != r || g.Ev != 0 {
		t.Fatalf("step after win changed state")
	}
}

func TestRunRejects(t *testing.T) {
	m := corridor("#@...E#")
	long := ""
	for i := 0; i < 241; i++ {
		long += "0"
	}
	cases := []struct {
		name, log, reason string
		fail              uint16
	}{
		{"char", "9", "char", 0},
		{"char mixed", "22a2", "char", 0},
		{"long", long, "long", 0},
		{"empty", "", "empty", 0},
		{"trailing", "22222", "trailing", 4},
		{"unfinished", "222", "unfinished", 3},
		{"waiting", "0000", "unfinished", 4},
	}
	for _, c := range cases {
		r := Run(m, 0, c.log)
		if r.Cleared || r.Reason != c.reason || r.FailBeat != c.fail {
			t.Fatalf("%s: %v", c.name, r)
		}
	}
	if r := Run(m, 0, long[:240]); r.Reason != "unfinished" {
		t.Fatalf("240 chars: %v", r)
	}
}
