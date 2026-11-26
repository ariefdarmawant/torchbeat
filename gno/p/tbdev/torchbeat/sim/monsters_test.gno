package sim

import "testing"

// addMon appends a monster at (x, y) with its kind's spawn HP. Facing is 0 N, 1 E,
// 2 S, 3 W.
func addMon(m *Map, k uint8, x, y int8, facing, phase uint8) *Map {
	m.Mons[m.NMons] = Mon{Kind: k, X: x, Y: y, HP: hpForKind(k), Facing: facing, Phase: phase}
	m.NMons++
	return m
}

// open7 is a walled 7x7 room with row 1 given and an open interior below it.
func open7(row1 string) *Map {
	return mk("#######", row1, "#.....#", "#.....#", "#.....#", "#.....#", "#######")
}

func TestSlimeChases(t *testing.T) {
	m := mk("#######", "#@....#", "#.....#", "#.....#", "#.....#", "#.....#", "#######")
	addMon(m, KSlime, 5, 4, 0, 0)
	g := NewGame(m, 0)
	g.Step(0) // beat 0 acts: dx -4, dy -3 -> west
	if e := g.Mons[0]; e.X != 4 || e.Y != 4 || e.Facing != 3 {
		t.Fatalf("beat 0: %v", e)
	}
	g.Step(0) // beat 1: off beat
	if e := g.Mons[0]; e.X != 4 || e.Y != 4 {
		t.Fatalf("moved off beat: %v", e)
	}
	g.Step(0) // beat 2: dx -3, dy -3 tie -> horizontal
	if e := g.Mons[0]; e.X != 3 || e.Y != 4 {
		t.Fatalf("tie: %v", e)
	}
	g.Step(0)
	g.Step(0) // beat 4: dx -2, dy -3 -> north
	if e := g.Mons[0]; e.X != 3 || e.Y != 3 || e.Facing != 0 {
		t.Fatalf("vertical: %v", e)
	}
	if g.monsterAt(3, 3) != 0 || g.monsterAt(5, 4) >= 0 || g.monsterAt(4, 4) >= 0 {
		t.Fatalf("occupancy stale")
	}

	// Primary axis blocked by a wall: tries the other axis.
	m = mk("#######", "#@....#", "#.....#", "#...#s#", "#.....#", "#.....#", "#######")
	addMon(m, KSlime, 5, 3, 0, 0)
	g = NewGame(m, 0)
	g.Step(0)
	if e := g.Mons[0]; e.X != 5 || e.Y != 2 || e.Facing != 0 {
		t.Fatalf("fallback: %v", e)
	}

	// Blocked by a pit with no other axis: stays.
	m = corridor("#@.~s.#")
	addMon(m, KSlime, 4, 1, 1, 0)
	g = NewGame(m, 0)
	g.Step(0)
	if e := g.Mons[0]; e.X != 4 || e.Facing != 1 || !e.Alive {
		t.Fatalf("walked into pit: %v", e)
	}

	// Phase 1 does not act on beat 0.
	m = corridor("#@..s.#")
	addMon(m, KSlime, 4, 1, 0, 1)
	g = NewGame(m, 0)
	g.Step(0)
	if g.Mons[0].X != 4 {
		t.Fatalf("phase ignored")
	}
	g.Step(0)
	if g.Mons[0].X != 3 {
		t.Fatalf("phase 1 did not act on beat 1")
	}
}

func TestSlimeAttacksAdjacent(t *testing.T) {
	m := corridor("#@s...#")
	addMon(m, KSlime, 2, 1, 1, 0)
	g := NewGame(m, 0)
	g.Step(0)
	e := g.Mons[0]
	if e.X != 2 || e.Facing != 3 {
		t.Fatalf("slime %v", e)
	}
	if g.HP != 2 || g.Damage != 1 || g.Ev&EvHurt == 0 {
		t.Fatalf("hp %d dmg %d ev %b", g.HP, g.Damage, g.Ev)
	}
}

// A slime only attacks a hero who was already next to it when the beat began:
// stepping up to it on its acting beat is not punished that beat.
func TestSlimeNoAmbushOnApproach(t *testing.T) {
	m := corridor("#@.s..#")
	addMon(m, KSlime, 3, 1, 1, 0) // acts on even beats
	g := NewGame(m, 0)
	g.Step(2) // beat 0: hero steps next to it on its acting beat
	if g.HP != 3 || g.Ev&EvHurt != 0 || g.Mons[0].X != 3 || g.Mons[0].Facing != 3 {
		t.Fatalf("beat 0: hp %d slime %v", g.HP, g.Mons[0])
	}
	g.Step(0) // beat 1: off beat
	g.Step(0) // beat 2: the hero stayed: attacked
	if g.HP != 2 || g.Ev&EvHurt == 0 {
		t.Fatalf("beat 2: hp %d", g.HP)
	}

	// Stepping away during the off beat escapes it.
	g = NewGame(m, 0)
	g.Step(2)
	g.Step(4)
	g.Step(0)
	if g.HP != 3 {
		t.Fatalf("escaped hero hit: hp %d", g.HP)
	}
}

func TestInvulnerabilityAfterHit(t *testing.T) {
	m := corridor("#@s...#")
	addMon(m, KSlime, 2, 1, 1, 0)
	g := NewGame(m, 0)
	want := []int8{2, 2, 2, 2, 1}
	for b := 0; b < len(want); b++ {
		g.Step(0)
		if g.HP != want[b] {
			t.Fatalf("beat %d: hp %d want %d", b, g.HP, want[b])
		}
	}

	// Two attackers in one beat: one damage.
	m = corridor("#.s@s.#")
	addMon(m, KSlime, 2, 1, 1, 0)
	addMon(m, KSlime, 4, 1, 3, 0)
	g = NewGame(m, 0)
	g.Step(0)
	if g.HP != 2 || g.Damage != 1 {
		t.Fatalf("double hit: hp %d dmg %d", g.HP, g.Damage)
	}

	// Dash invulnerability skips pending damage.
	m = open7("#@s...#")
	addMon(m, KSlime, 2, 1, 1, 0)
	g = NewGame(m, 0)
	g.Step(7) // dash south away; slime then chases but is not adjacent
	if g.HP != 3 {
		t.Fatalf("hp %d", g.HP)
	}
}

func TestArcherTelegraphThenFires(t *testing.T) {
	m := corridor("#@...a#")
	addMon(m, KArcher, 5, 1, 0, 0)
	g := NewGame(m, 0)
	g.Step(0) // sees the hero: turns and aims
	if e := g.Mons[0]; !e.Aim || e.Facing != 3 || e.Wind != 2 || g.NProjs != 0 {
		t.Fatalf("beat 0: %v projs %d", e, g.NProjs)
	}
	g.Step(0) // still aiming, nothing in the air
	if e := g.Mons[0]; !e.Aim || g.NProjs != 0 || g.Ev&EvFire != 0 {
		t.Fatalf("beat 1: %v projs %d", e, g.NProjs)
	}
	g.Step(0) // fires: arrow spawns on the archer's tile
	p := g.Projs[0]
	if e := g.Mons[0]; e.Aim || e.CD != 2 || g.Ev&EvFire == 0 {
		t.Fatalf("beat 2: %v ev %b", e, g.Ev)
	}
	if !p.Alive || p.Fire || p.X != 5 || p.Y != 1 || p.DX != -1 || p.DY != 0 || g.NProjs != 1 {
		t.Fatalf("arrow %v", p)
	}
	g.Step(0) // arrow moves off the shooter without hitting it
	if p := g.Projs[0]; p.X != 4 || !g.Mons[0].Alive {
		t.Fatalf("beat 3: arrow %v archer %v", p, g.Mons[0])
	}
	g.Step(0)
	g.Step(0)
	if g.HP != 3 {
		t.Fatalf("hit early: hp %d", g.HP)
	}
	g.Step(0) // beat 6: arrow reaches the hero
	if g.HP != 2 || g.Ev&EvHurt == 0 || g.Projs[0].Alive || g.NProjs != 0 {
		t.Fatalf("beat 6: hp %d arrow %v", g.HP, g.Projs[0])
	}
}

func TestArcherSightBlocked(t *testing.T) {
	for _, row := range []string{"#@.#.a#", "#@.|.a#"} {
		m := corridor(row)
		addMon(m, KArcher, 5, 1, 0, 0)
		g := NewGame(m, 0)
		for b := 0; b < 4; b++ {
			g.Step(0)
		}
		if e := g.Mons[0]; e.Aim || e.Facing != 0 || g.NProjs != 0 {
			t.Fatalf("%s: aimed through %v", row, e)
		}
	}
	// Off-axis hero: no aim.
	m := open7("#@....#")
	addMon(m, KArcher, 5, 3, 0, 0)
	g := NewGame(m, 0)
	g.Step(0)
	if g.Mons[0].Aim {
		t.Fatalf("aimed off axis")
	}
}

// visibleRef is the obvious scan visible must match.
func visibleRef(s uint32, p, n int) uint32 {
	var v uint32
	for q := 0; q < n; q++ {
		if q == p {
			continue
		}
		lo, hi := q, p
		if lo > hi {
			lo, hi = hi, lo
		}
		clear := true
		for k := lo + 1; k < hi; k++ {
			if s&(1<<uint(k)) != 0 {
				clear = false
			}
		}
		if clear && s&(1<<uint(q)) == 0 {
			v |= 1 << uint(q)
		}
	}
	return v
}

func TestVisibleMask(t *testing.T) {
	masks := []uint32{0, 1, 1 << 19, 0x80001, 0x00404, 0x55555, 0xAAAAA, 0x0F0F0, 0xFFFFF}
	for _, s := range masks {
		for p := 0; p < MaxW; p++ {
			if s&(1<<uint(p)) != 0 {
				continue // the hero never stands on a solid tile
			}
			got := visible(s, uint(p)) & (1<<MaxW - 1) &^ s
			if want := visibleRef(s, p, MaxW); got != want {
				t.Fatalf("s %x p %d: got %x want %x", s, p, got, want)
			}
		}
	}
}

func TestArcherSightNotBlockedByMonster(t *testing.T) {
	m := corridor("#@.g.a#")
	addMon(m, KGargoyle, 3, 1, 0, 3) // fires north into the wall at beat 1
	addMon(m, KArcher, 5, 1, 0, 0)
	g := NewGame(m, 0)
	g.Step(0)
	if !g.Mons[1].Aim || g.Mons[1].Facing != 3 {
		t.Fatalf("archer %v", g.Mons[1])
	}
	// Arrow spawns beat 2, moves to x=4 beat 3, dies on the gargoyle beat 4.
	for b := 1; b <= 4; b++ {
		g.Step(0)
	}
	if g.Projs[0].Alive || g.HP != 3 || !g.Mons[0].Alive || g.Mons[0].HP != 0 {
		t.Fatalf("arrow %v gargoyle %v hp %d", g.Projs[0], g.Mons[0], g.HP)
	}
}

func TestArrowHitsMonster(t *testing.T) {
	m := corridor("#@..s.#")
	addMon(m, KSlime, 4, 1, 0, 1)
	g := NewGame(m, 0)
	g.Projs[0] = Proj{X: 5, Y: 1, DX: -1, Alive: true}
	g.NProjs = 1
	g.Step(0)
	if g.Mons[0].Alive || g.Kills != 1 || g.Ev&EvKill == 0 || g.Projs[0].Alive || g.NProjs != 0 {
		t.Fatalf("slime %v kills %d arrow %v", g.Mons[0], g.Kills, g.Projs[0])
	}
	if g.monsterAt(4, 1) >= 0 {
		t.Fatalf("dead slime still occupies its tile")
	}
}

func TestProjectilePassesHazards(t *testing.T) {
	m := corridor("#@.~^_#")
	g := NewGame(m, 0)
	g.Projs[0] = Proj{X: 5, Y: 1, DX: -1, Alive: true}
	g.NProjs = 1
	for b := 0; b < 3; b++ {
		g.Step(0)
	}
	if p := g.Projs[0]; !p.Alive || p.X != 2 {
		t.Fatalf("arrow %v", p)
	}
}

func TestHeroCannotPassThroughArrow(t *testing.T) {
	// The arrow flies west into the hero's old tile while he steps east into the
	// arrow's tile: he stands on it at the projectile phase and is hit.
	g := NewGame(corridor("#@....#"), 0)
	g.Projs[0] = Proj{X: 2, Y: 1, DX: -1, Alive: true}
	g.NProjs = 1
	g.Step(2)
	if g.HX != 2 || g.HP != 2 || g.Ev&EvHurt == 0 || g.NProjs != 0 || g.Projs[0].Alive {
		t.Fatalf("hx %d hp %d projs %d %v", g.HX, g.HP, g.NProjs, g.Projs[0])
	}
	// Stepping onto an arrow flying the same way also hits.
	g = NewGame(corridor("#@....#"), 0)
	g.Projs[0] = Proj{X: 2, Y: 1, DX: 1, Alive: true}
	g.NProjs = 1
	g.Step(2)
	if g.HP != 2 || g.NProjs != 0 {
		t.Fatalf("same way: hp %d projs %d", g.HP, g.NProjs)
	}
	// An arrow beside the hero that moves away does not.
	g = NewGame(corridor("#@....#"), 0)
	g.Projs[0] = Proj{X: 3, Y: 1, DX: 1, Alive: true}
	g.NProjs = 1
	g.Step(2)
	if g.HP != 3 || g.NProjs != 1 || g.Projs[0].X != 4 {
		t.Fatalf("away: hp %d %v", g.HP, g.Projs[0])
	}
}

func TestShooterNotHitByOwnArrow(t *testing.T) {
	// A shooter on its arrow's next tile is skipped. In play this needs a shove,
	// which puts the hero on the arrow (he is hit first), so set the state up
	// directly: archer 0 at (3,1), its arrow at (2,1) flying east, hero away.
	m := open7("#.....#")
	m.Tiles[4*7+3] = TStart
	m.StartX, m.StartY = 3, 4
	addMon(m, KArcher, 3, 1, 1, 0)
	g := NewGame(m, 0)
	g.Projs[0] = Proj{X: 2, Y: 1, DX: 1, Alive: true, Src: 1}
	g.NProjs = 1
	g.Step(0)
	if p := g.Projs[0]; !p.Alive || p.X != 3 || !g.Mons[0].Alive || g.Mons[0].HP != 1 {
		t.Fatalf("arrow %v archer %v", p, g.Mons[0])
	}
	g.Step(0)
	if p := g.Projs[0]; !p.Alive || p.X != 4 || !g.Mons[0].Alive {
		t.Fatalf("arrow %v archer %v", p, g.Mons[0])
	}
	// Another monster on the arrow's path is hit.
	g = NewGame(m, 0)
	g.Projs[0] = Proj{X: 2, Y: 1, DX: 1, Alive: true, Src: 2}
	g.NProjs = 1
	g.Step(0)
	if g.Mons[0].Alive || g.NProjs != 0 {
		t.Fatalf("non-shooter not hit: %v", g.Mons[0])
	}
}

func TestBruteShieldFront(t *testing.T) {
	// Hero bump from the faced tile: blocked.
	m := corridor("#@b...#")
	addMon(m, KBrute, 2, 1, 3, 1)
	g := NewGame(m, 0)
	g.Step(2)
	if g.Mons[0].HP != 2 || g.Ev&EvBump == 0 || g.Ev&EvHit != 0 || g.HX != 1 {
		t.Fatalf("front bump: %v ev %b", g.Mons[0], g.Ev)
	}
	// Hero bump from behind: hits.
	m = corridor("#@b...#")
	addMon(m, KBrute, 2, 1, 1, 1)
	g = NewGame(m, 0)
	g.Step(2)
	if g.Mons[0].HP != 1 || g.Ev&EvHit == 0 || g.HX != 1 {
		t.Fatalf("back bump: %v ev %b", g.Mons[0], g.Ev)
	}
	g.Step(2) // the hero acts before the brute turns: second hit from behind kills
	if g.Mons[0].Alive || g.Kills != 1 || g.Ev&EvKill == 0 {
		t.Fatalf("second hit: %v", g.Mons[0])
	}

	// Projectile from the front: blocked; from behind: hits.
	m = corridor("#@..b..")
	m.Tiles[13] = TWall
	addMon(m, KBrute, 4, 1, 1, 1)
	g = NewGame(m, 0)
	g.Projs[0] = Proj{X: 5, Y: 1, DX: -1, Alive: true}
	g.NProjs = 1
	g.Step(0)
	if g.Mons[0].HP != 2 || g.Projs[0].Alive {
		t.Fatalf("front arrow: %v %v", g.Mons[0], g.Projs[0])
	}
	g.Mons[0].Facing = 3
	g.Projs[0] = Proj{X: 5, Y: 1, DX: -1, Alive: true}
	g.NProjs = 1
	g.Step(0)
	if g.Mons[0].HP != 1 || g.Projs[0].Alive {
		t.Fatalf("back arrow: %v %v", g.Mons[0], g.Projs[0])
	}
}

func TestBruteWindupTwoBeats(t *testing.T) {
	m := open7("#@b...#")
	addMon(m, KBrute, 2, 1, 1, 0)
	g := NewGame(m, 0)
	g.Step(0) // adjacent on its beat: turns and winds up
	if e := g.Mons[0]; e.Wind != 2 || e.Facing != 3 || g.HP != 3 {
		t.Fatalf("beat 0: %v hp %d", e, g.HP)
	}
	g.Step(0)
	if e := g.Mons[0]; e.Wind != 1 || g.HP != 3 || e.X != 2 {
		t.Fatalf("beat 1: %v hp %d", e, g.HP)
	}
	g.Step(0)
	if e := g.Mons[0]; e.Wind != 0 || g.HP != 2 || g.Ev&EvHurt == 0 {
		t.Fatalf("beat 2: %v hp %d", e, g.HP)
	}

	// Stepping off the glowing tile dodges the strike.
	g = NewGame(m, 0)
	g.Step(0)
	g.Step(3) // south
	g.Step(0)
	if g.HP != 3 || g.Mons[0].X != 2 || g.Mons[0].Y != 1 {
		t.Fatalf("dodge: hp %d brute %v", g.HP, g.Mons[0])
	}
	g.Step(0)
	g.Step(0) // beat 4: brute's next acting beat; hero at (1,2) is diagonal -> steps
	if e := g.Mons[0]; e.X != 1 || e.Y != 1 || e.Facing != 3 {
		t.Fatalf("brute did not step: %v", e)
	}
}

func TestBruteStrikeHitsMonster(t *testing.T) {
	m := corridor("#@..bs#")
	addMon(m, KBrute, 4, 1, 1, 1)
	addMon(m, KSlime, 5, 1, 0, 1)
	g := NewGame(m, 0)
	g.Mons[0].Wind = 1 // mid-windup: winding brutes are on the every-beat schedule
	g.Tick |= 1
	g.Step(0)
	if g.Mons[1].Alive || g.Kills != 1 || g.Ev&EvKill == 0 {
		t.Fatalf("slime %v kills %d", g.Mons[1], g.Kills)
	}

	// A brute struck from the tile it faces is shielded.
	m = corridor("#@..bb#")
	addMon(m, KBrute, 4, 1, 1, 1)
	addMon(m, KBrute, 5, 1, 3, 1)
	g = NewGame(m, 0)
	g.Mons[0].Wind = 1
	g.Tick |= 1
	g.Step(0)
	if g.Mons[1].HP != 2 {
		t.Fatalf("shield ignored: %v", g.Mons[1])
	}
}

func TestGargoyleFireballPeriod(t *testing.T) {
	m := open7("#@...g#")
	addMon(m, KGargoyle, 5, 1, 2, 1) // acts when (beat+1)%4 == 0
	g := NewGame(m, 0)
	fired := []int{}
	for b := 0; b < 12; b++ {
		g.Step(0)
		if g.Ev&EvFire != 0 {
			fired = append(fired, b)
		}
		if b == 3 {
			p := g.Projs[0]
			if !p.Alive || !p.Fire || p.X != 5 || p.Y != 1 || p.DY != 1 {
				t.Fatalf("fireball %v", p)
			}
		}
		if b == 4 && g.Projs[0].Y != 2 {
			t.Fatalf("fireball did not move: %v", g.Projs[0])
		}
	}
	if len(fired) != 3 || fired[0] != 3 || fired[1] != 7 || fired[2] != 11 {
		t.Fatalf("fired on %v", fired)
	}
	if g.HP != 3 {
		t.Fatalf("hp %d", g.HP)
	}
}

func TestGargoyleNotPushable(t *testing.T) {
	m := corridor("#@g...#")
	addMon(m, KGargoyle, 2, 1, 0, 1)
	g := NewGame(m, 0)
	g.Step(6)
	if g.HX != 1 || g.Ev&EvBump == 0 || g.Ev&EvShove != 0 || g.DashCD != 0 || g.Mons[0].X != 2 {
		t.Fatalf("hx %d ev %b cd %d", g.HX, g.Ev, g.DashCD)
	}
	g.Step(2)
	if g.HX != 1 || g.Ev&EvBump == 0 || g.Ev&EvHit != 0 || !g.Mons[0].Alive || g.Mons[0].HP != 0 {
		t.Fatalf("bump: ev %b %v", g.Ev, g.Mons[0])
	}
}

func TestProjectileCap(t *testing.T) {
	m := open7("#@...g#")
	addMon(m, KGargoyle, 5, 1, 2, 0)
	g := NewGame(m, 0)
	for k := 0; k < MaxProjs; k++ {
		g.Projs[k] = Proj{X: int8(1 + k%5), Y: 4, Alive: true} // parked, never moving
	}
	g.NProjs = MaxProjs
	g.Step(0)
	if g.Ev&EvFire != 0 || g.NProjs != MaxProjs {
		t.Fatalf("fired past the cap: ev %b n %d", g.Ev, g.NProjs)
	}
}

func TestShoveIntoPit(t *testing.T) {
	m := corridor("#@s~.E#")
	addMon(m, KSlime, 2, 1, 0, 1)
	g := NewGame(m, 0)
	g.Step(6)
	if g.Mons[0].Alive || g.Kills != 1 || g.HX != 2 || g.Dead {
		t.Fatalf("slime %v kills %d hx %d", g.Mons[0], g.Kills, g.HX)
	}
	want := EvShove | EvDash | EvKill | EvFall
	if g.Ev&want != want || g.DashCD != g.DashMax-1 {
		t.Fatalf("ev %b cd %d", g.Ev, g.DashCD)
	}
}

// Regression: a shove into a pit must not leave a phantom gate bit (OccPit & 7 =
// 6), which kept gate 6 open for good.
func TestShoveIntoPitLeavesGatesAlone(t *testing.T) {
	m := mk(
		"##########",
		"#._@s~...#",
		"#||||||||#",
		"##########",
		"##########",
		"##########",
		"##########",
	)
	addMon(m, KSlime, 4, 1, 0, 1)
	g := NewGame(m, 0)
	g.Step(6) // shove the slime into the pit
	if g.Mons[0].Alive || g.GateOcc != 0 || g.Mons[0].Under != 0 {
		t.Fatalf("slime %v gateOcc %b", g.Mons[0], g.GateOcc)
	}
	g.Step(4)
	g.Step(4) // onto the plate: all gates open
	if g.Tile(27) != TGateOpen {
		t.Fatalf("gate 6 did not open")
	}
	g.Step(4) // off the plate: all gates close
	for x := 1; x <= 8; x++ {
		if g.Tile(20+x) != TGate {
			t.Fatalf("gate at x=%d stayed open: stuck %b", x, g.Stuck)
		}
	}
}

func TestShoveBlockedByWall(t *testing.T) {
	for _, row := range []string{"#@s#..#", "#@ss..#", "#@s|_.#"} {
		m := corridor(row)
		addMon(m, KSlime, 2, 1, 0, 1)
		if row[3] == 's' {
			addMon(m, KSlime, 3, 1, 0, 1)
		}
		g := NewGame(m, 0)
		g.Step(6)
		if g.HX != 1 || g.Ev&EvBump == 0 || g.Ev&EvShove != 0 || g.DashCD != 0 || g.Mons[0].X != 2 {
			t.Fatalf("%s: hx %d ev %b cd %d", row, g.HX, g.Ev, g.DashCD)
		}
	}
}

func TestShoveOntoSpikes(t *testing.T) {
	// Spikes at (5,1) are up on beat 0: (0+5+1)%4 = 2. The brute faces the hero:
	// its shield does not stop a shove.
	m := corridor("#..@b^#")
	addMon(m, KBrute, 4, 1, 3, 1)
	g := NewGame(m, 0)
	g.Step(6)
	if e := g.Mons[0]; e.X != 5 || e.HP != 1 || !e.Alive || g.HX != 4 || g.Ev&EvShove == 0 {
		t.Fatalf("brute %v hx %d ev %b", e, g.HX, g.Ev)
	}
	if g.HP != 3 {
		t.Fatalf("hp %d", g.HP)
	}

	// Down spikes: (0+4+1)%4 = 1, no damage.
	m = corridor("#.@s^.#")
	addMon(m, KSlime, 3, 1, 0, 1)
	g = NewGame(m, 0)
	g.Step(6)
	if e := g.Mons[0]; e.X != 4 || !e.Alive {
		t.Fatalf("slime %v", e)
	}
}

func TestMonsterFallsWhenCrumbleCollapses(t *testing.T) {
	m := open7("#.@%s.#")
	addMon(m, KSlime, 4, 1, 0, 1)
	g := NewGame(m, 0)
	g.Step(2) // onto the crumble
	g.Step(3) // leave south: crumble marked; slime steps onto it
	if e := g.Mons[0]; e.X != 3 || e.Y != 1 {
		t.Fatalf("slime %v", e)
	}
	g.Step(0) // collapses
	want := EvCrumble | EvKill | EvFall
	if g.Mons[0].Alive || g.Kills != 1 || g.Ev&want != want || g.Dead {
		t.Fatalf("slime %v ev %b dead %v", g.Mons[0], g.Ev, g.Dead)
	}
}

func TestMonsterHoldsPlate(t *testing.T) {
	m := corridor("#@.|._#")
	addMon(m, KSlime, 5, 1, 0, 1)
	g := NewGame(m, 0)
	g.Step(0)
	if g.Tile(10) != TGateOpen {
		t.Fatalf("gate %c", g.Tile(10))
	}
}

func TestGatesWithMonstersAndArrows(t *testing.T) {
	// Plate (2,1), gate (3,1) = tile 10. A closed gate stops an arrow.
	g := NewGame(corridor("#@_|..#"), 0)
	g.Projs[0] = Proj{X: 4, Y: 1, DX: -1, Alive: true}
	g.NProjs = 1
	g.Step(0)
	if g.NProjs != 0 || g.HP != 3 {
		t.Fatalf("closed gate: projs %d hp %d", g.NProjs, g.HP)
	}
	// Held plate: the open gate lets it through to the hero.
	g = NewGame(corridor("#@_|..#"), 0)
	g.Step(2) // onto the plate; the gate opens
	g.Projs[0] = Proj{X: 4, Y: 1, DX: -1, Alive: true}
	g.NProjs = 1
	g.Step(0)
	if p := g.Projs[0]; g.NProjs != 1 || p.X != 3 {
		t.Fatalf("open gate: %v", p)
	}
	g.Step(0)
	if g.HP != 2 || g.NProjs != 0 {
		t.Fatalf("arrow past gate: hp %d", g.HP)
	}

	// A slime in the open gate keeps it open after the plate is released, and
	// the gate is restored when it walks on.
	m := corridor("#@_|s.#")
	addMon(m, KSlime, 4, 1, 3, 0)
	g = NewGame(m, 0)
	g.Step(2) // beat 0: hero on plate; slime blocked by the still-closed gate
	if g.Mons[0].X != 4 || g.Tile(10) != TGateOpen {
		t.Fatalf("beat 0: slime %v gate %c", g.Mons[0], g.Tile(10))
	}
	g.Step(0)
	g.Step(0) // beat 2: slime steps into the gate
	if g.Mons[0].X != 3 || g.GateOcc != 1 {
		t.Fatalf("beat 2: slime %v gateOcc %b", g.Mons[0], g.GateOcc)
	}
	g.Step(4) // beat 3: hero off the plate; the occupied gate stays open
	if g.Tile(10) != TGateOpen || g.GatesUp || g.Stuck != 1 {
		t.Fatalf("beat 3: gate %c up %v stuck %b", g.Tile(10), g.GatesUp, g.Stuck)
	}
	g.Step(0) // beat 4: slime onto the plate, holding the gates open itself
	if g.Mons[0].X != 2 || g.GateOcc != 0 || g.Occ[(1+1)*9+3+1] != OccGate || g.Tile(10) != TGateOpen {
		t.Fatalf("beat 4: slime %v gateOcc %b occ %x gate %c", g.Mons[0], g.GateOcc, g.Occ[(1+1)*9+3+1], g.Tile(10))
	}
}

func TestSlayObjectiveOpensExit(t *testing.T) {
	m := corridor("#@s.E.#")
	m.Obj = ObjSlay
	addMon(m, KSlime, 2, 1, 0, 1)
	g := NewGame(m, 0)
	g.Step(2) // bump-attack kills, hero stays
	if g.HX != 1 || g.Mons[0].Alive || g.Ev&(EvHit|EvKill) != EvHit|EvKill {
		t.Fatalf("hx %d ev %b", g.HX, g.Ev)
	}
	r := Run(m, 0, "2222")
	if !r.Cleared || r.Kills != 1 || r.Beats != 4 {
		t.Fatalf("%v", r)
	}
	// Exit stays shut while the slime lives.
	m2 := corridor("#@E.s.#")
	m2.Obj = ObjSlay
	addMon(m2, KSlime, 4, 1, 0, 1)
	if r := Run(m2, 0, "2"); r.Cleared {
		t.Fatalf("cleared with slime alive: %v", r)
	}
}

// worstGrid is the most expensive mix measured (per beat: a walker acting is
// the costliest monster, then a live projectile, then archers and gargoyles).
// The hero sweeps a sealed corridor in row 1 (worstLog: 17 steps east, 17 west,
// repeated), so he acts every beat. 14 slimes and brutes in walled lanes chase
// his column: on most acting beats they try the blocked vertical axis, then step
// sideways. Two gargoyles in their own lanes keep all 8 projectile slots full.
// A closed gate and an unheld plate keep the plate bookkeeping on.
const worstGrid = `####################
#@.................#
##################|#
#.s.b.s.b..........#
####################
#...s.b.s.b........#
####################
#.........s.b.s....#
####################
#........b.s.b.....#
####################
#g.................E
#.........._......g#
####################`

// Props (facing<<2 | phase, row-major): walkers alternate phases; gargoyle
// (1,11) faces E with phase 0, gargoyle (18,12) faces W with phase 2.
const worstProps = "01011010010101" + "4e"

const worstLog = "222222222222222224444444444444444422222222222222222444444444444444442222222222222222244444444444444444222222222222222224444444444444444422222222222222222444444444444444442222222222222222244444444444444444222222222222222224444444444444444422"

func TestWorstCaseBudget(t *testing.T) {
	m, why := Parse(worstGrid, worstProps, "EXIT")
	if why != "" || m.W != MaxW || m.H != MaxH || m.NMons != MaxMonsters {
		t.Fatalf("parse %q %dx%d mons %d", why, m.W, m.H, m.NMons)
	}
	r := Run(&m, 0, worstLog)
	if r.Reason != "unfinished" || r.Beats != MaxBeats || r.Damage != 0 || r.Kills != 0 {
		t.Fatalf("%v", r)
	}
}

// TestBudgetMapSaturates checks the budget map really is a worst case: the
// projectile slots stay (nearly) full and walkers keep moving.
func TestBudgetMapSaturates(t *testing.T) {
	m, _ := Parse(worstGrid, worstProps, "EXIT")
	g := NewGame(&m, 0)
	live, moves := 0, 0
	var last [MaxMonsters]int8
	for b := 0; b < MaxBeats; b++ {
		g.Step(worstLog[b] - '0')
		live += int(g.NProjs)
		for i := 0; i < 14; i++ {
			if g.Mons[i].X != last[i] {
				moves++
				last[i] = g.Mons[i].X
			}
		}
	}
	// At the cap a skipped shot leaves a gap, so slots hover at 7-8. 14 walkers
	// act on 120 beats each: 1680 chances to move.
	if live < 7*MaxBeats-200 || moves < 1200 || g.Kills != 0 || g.Damage != 0 {
		t.Fatalf("live %d moves %d kills %d damage %d", live, moves, g.Kills, g.Damage)
	}
}

// gatesGrid is the worst map with the gate and plate caps in play: 4 plates in the
// hero's corridor, so every step of his sweep (gatesLog) goes on or off a plate
// and toggles all 8 gates (between the last walker lane and a gargoyle lane, so
// opening them frees nobody toward the hero).
const gatesGrid = `####################
#@_._._._..........#
####################
#.s.b.s.b..........#
####################
#...s.b.s.b........#
####################
#.........s.b.s....#
####################
#........b.s.b.....#
##||||||||##########
#g.................E
#.................g#
####################`

const gatesLog = "222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444"

func TestWorstCaseGates(t *testing.T) {
	m, why := Parse(gatesGrid, worstProps, "EXIT")
	if why != "" || m.NMons != MaxMonsters {
		t.Fatalf("parse %q mons %d", why, m.NMons)
	}
	r := Run(&m, 0, gatesLog)
	if r.Reason != "unfinished" || r.Beats != MaxBeats || r.Damage != 0 || r.Kills != 0 {
		t.Fatalf("%v", r)
	}
}

func TestGatesMapTogglesEveryBeat(t *testing.T) {
	m, _ := Parse(gatesGrid, worstProps, "EXIT")
	g := NewGame(&m, 0)
	for b := 0; b < MaxBeats; b++ {
		g.Step(gatesLog[b] - '0')
		if g.Ev&EvGate == 0 {
			t.Fatalf("beat %d: gates did not toggle", b)
		}
	}
}
