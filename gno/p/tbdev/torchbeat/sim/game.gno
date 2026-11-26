package sim

// Event bits, reset at the start of every Step.
const (
	EvMove uint32 = 1 << iota
	EvBump
	EvDash
	EvShove
	EvHit
	EvKill
	EvHurt
	EvFall
	EvChest
	EvGate
	EvCrumble
	EvFire
	EvWin
	EvDie
)

// Runtime-only tile states, never produced by Parse.
const (
	TGateOpen     uint8 = 'o'
	TCrumbleMark  uint8 = 'm' // crumble the hero has left; becomes a pit next beat
	invAfterHit   uint8 = 2
	relicDashMax1 uint8 = 3
	relicDashMax2 uint8 = 8
	defaultDash   uint8 = 5
)

// Ent is a live monster.
type Ent struct {
	Kind   uint8
	X, Y   int8
	HP     int8
	Facing uint8
	Phase  uint8
	Alive  bool
	Wind   uint8
	Aim    bool
}

// Proj is an arrow, or a gargoyle fireball when Fire is set.
type Proj struct {
	X, Y, DX, DY int8
	Alive        bool
	Fire         bool
}

// Game is the full simulation state. It contains no pointers except M, which is
// read-only after NewGame.
type Game struct {
	M             *Map
	Tiles         [MaxTiles]uint8
	HX, HY        int8
	HP, MaxHP     int8
	Inv           uint8
	DashCD        uint8
	DashMax       uint8
	Beat          uint16
	Mons          [MaxMonsters]Ent
	Projs         [MaxProjs]Proj
	Damage, Kills uint8
	Chest, Won    bool
	Dead          bool
	Route         uint32
	Ev            uint32
	FailWhy       string

	// Indices of crumble and gate tiles, recorded once by NewGame so the beat loop
	// never scans the whole grid.
	Crumbs  [MaxTiles]uint16
	NCrumbs uint16
	Gates   [MaxTiles]uint16
	NGates  uint16
}

// NewGame starts a game on m with the given relic (0 none, 1 glass, 2 bulwark).
func NewGame(m *Map, relic uint8) Game {
	var g Game
	g.M = m
	g.Tiles = m.Tiles
	g.HX, g.HY = m.StartX, m.StartY
	g.Tiles[int(m.StartY)*int(m.W)+int(m.StartX)] = TFloor
	for i := 0; i < int(m.NMons) && i < MaxMonsters; i++ {
		s := m.Mons[i]
		g.Mons[i] = Ent{Kind: s.Kind, X: s.X, Y: s.Y, HP: s.HP, Facing: s.Facing, Phase: s.Phase, Alive: true}
	}
	for i := 0; i < int(m.W)*int(m.H); i++ {
		switch g.Tiles[i] {
		case TCrumble:
			g.Crumbs[g.NCrumbs] = uint16(i)
			g.NCrumbs++
		case TGate:
			g.Gates[g.NGates] = uint16(i)
			g.NGates++
		}
	}
	g.MaxHP, g.DashMax = 3, defaultDash
	switch relic {
	case 1:
		g.MaxHP, g.DashMax = 2, relicDashMax1
	case 2:
		g.MaxHP, g.DashMax = 4, relicDashMax2
	}
	g.HP = g.MaxHP
	g.Route = 2166136261
	return g
}

func (g *Game) tileAt(x, y int) uint8 {
	if x < 0 || y < 0 || x >= int(g.M.W) || y >= int(g.M.H) {
		return TWall
	}
	return g.Tiles[y*int(g.M.W)+x]
}

func (g *Game) setTile(x, y int, t uint8) {
	g.Tiles[y*int(g.M.W)+x] = t
}

// monsterAt returns the index of a living monster on (x, y), or -1.
func (g *Game) monsterAt(x, y int) int {
	for i := 0; i < MaxMonsters; i++ {
		e := &g.Mons[i]
		if e.Alive && int(e.X) == x && int(e.Y) == y {
			return i
		}
	}
	return -1
}

func solid(t uint8) bool {
	return t == TWall || t == TGate
}

// dirVec maps 1-4 (and 5-8) to N/E/S/W unit vectors.
func dirVec(d uint8) (int, int) {
	switch (d - 1) & 3 {
	case 0:
		return 0, -1
	case 1:
		return 1, 0
	case 2:
		return 0, 1
	}
	return -1, 0
}

// exitOpen reports whether standing on the exit wins.
func (g *Game) exitOpen() bool {
	if g.M.Obj == ObjExit {
		return true
	}
	for i := 0; i < MaxMonsters; i++ {
		if g.Mons[i].Alive && g.Mons[i].Kind != KGargoyle {
			return false
		}
	}
	return true
}

// heroAct resolves the hero's action. It returns true if this beat's damage
// phase is skipped (dash invulnerability).
func (g *Game) heroAct(a uint8) bool {
	switch {
	case a >= 1 && a <= 4:
		dx, dy := dirVec(a)
		nx, ny := int(g.HX)+dx, int(g.HY)+dy
		if solid(g.tileAt(nx, ny)) || g.monsterAt(nx, ny) >= 0 {
			g.Ev |= EvBump
			return false
		}
		g.HX, g.HY = int8(nx), int8(ny)
		g.Ev |= EvMove
	case a >= 5 && a <= 8:
		if g.DashCD != 0 {
			g.Ev |= EvBump
			return false
		}
		dx, dy := dirVec(a)
		x1, y1 := int(g.HX)+dx, int(g.HY)+dy
		if solid(g.tileAt(x1, y1)) || g.monsterAt(x1, y1) >= 0 {
			g.Ev |= EvBump
			return false
		}
		x2, y2 := x1+dx, y1+dy
		if solid(g.tileAt(x2, y2)) || g.monsterAt(x2, y2) >= 0 {
			x2, y2 = x1, y1
		}
		g.HX, g.HY = int8(x2), int8(y2)
		g.DashCD = g.DashMax
		g.Ev |= EvDash
		return true
	}
	return false
}

// Step executes one beat. Order: hero, tile effects, projectiles, monsters,
// hazards, damage, death, timers.
func (g *Game) Step(a uint8) {
	g.Ev = 0
	if g.Won || g.Dead {
		return
	}
	px, py := int(g.HX), int(g.HY)
	dashInv := g.heroAct(a)
	hx, hy := int(g.HX), int(g.HY)

	// Tile effects under the hero.
	markIdx := -1
	if (hx != px || hy != py) && g.tileAt(px, py) == TCrumble {
		g.setTile(px, py, TCrumbleMark)
		markIdx = py*int(g.M.W) + px
	}
	switch g.tileAt(hx, hy) {
	case TChest:
		g.setTile(hx, hy, TFloor)
		g.Chest = true
		g.Ev |= EvChest
	case TExit:
		if g.exitOpen() {
			g.Won = true
			g.Ev |= EvWin
			g.endBeat()
			return
		}
	}

	g.projectilesPhase()
	g.monstersPhase()
	g.hazardsPhase(markIdx)

	// Damage: at most one per beat.
	hurt := false
	if g.tileAt(hx, hy) == TSpikes && (int(g.Beat)+hx+hy)%4 >= 2 && g.Inv == 0 && !dashInv {
		g.HP--
		g.Damage++
		g.Inv = invAfterHit
		g.Ev |= EvHurt
		hurt = true
	}

	// Death.
	if g.HP <= 0 {
		g.Dead = true
		g.Ev |= EvDie
	}
	if g.tileAt(hx, hy) == TPit {
		g.Dead = true
		g.Ev |= EvFall
	}

	if g.Inv > 0 && !hurt {
		g.Inv--
	}
	g.endBeat()
}

// endBeat decrements the dash cooldown, advances the beat and folds the route.
func (g *Game) endBeat() {
	if g.DashCD > 0 {
		g.DashCD--
	}
	g.Beat++
	h := g.Route
	h = (h ^ uint32(uint8(g.HX))) * 16777619
	h = (h ^ uint32(uint8(g.HY))) * 16777619
	g.Route = h
}

// projectilesPhase advances projectiles. Filled in by the monster task.
func (g *Game) projectilesPhase() {}

// monstersPhase lets monsters act in spawn order. Filled in by the monster task.
func (g *Game) monstersPhase() {}

// hazardsPhase turns marked crumbles into pits (except the one marked this beat,
// markIdx) and opens or closes gates from plate occupancy.
func (g *Game) hazardsPhase(markIdx int) {
	w := int(g.M.W)
	hx, hy := int(g.HX), int(g.HY)
	heroIdx := hy*w + hx

	for k := 0; k < int(g.NCrumbs); k++ {
		i := int(g.Crumbs[k])
		if g.Tiles[i] == TCrumbleMark && i != markIdx {
			g.Tiles[i] = TPit
			g.Ev |= EvCrumble
		}
	}

	held := g.tileAt(hx, hy) == TPlate
	for i := 0; i < MaxMonsters && !held; i++ {
		e := &g.Mons[i]
		if e.Alive && g.tileAt(int(e.X), int(e.Y)) == TPlate {
			held = true
		}
	}

	gateChanged := false
	for k := 0; k < int(g.NGates); k++ {
		i := int(g.Gates[k])
		switch g.Tiles[i] {
		case TGate:
			if held {
				g.Tiles[i] = TGateOpen
				gateChanged = true
			}
		case TGateOpen:
			if !held && i != heroIdx && g.monsterAt(i%w, i/w) < 0 {
				g.Tiles[i] = TGate
				gateChanged = true
			}
		}
	}
	if gateChanged {
		g.Ev |= EvGate
	}
}
