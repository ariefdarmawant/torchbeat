package sim

import "testing"

const room7 = `#######
#@....#
#.....#
#..s..#
#.....#
#....E#
#######`

func TestParseBasic(t *testing.T) {
	m, why := Parse(room7, "4", "EXIT")
	if why != "" {
		t.Fatalf("reason %q", why)
	}
	if m.W != 7 || m.H != 7 || m.NMons != 1 {
		t.Fatalf("dims %d %d %d", m.W, m.H, m.NMons)
	}
	want := Mon{KSlime, 3, 3, 1, 1, 0}
	if m.Mons[0] != want {
		t.Fatalf("mon %v", m.Mons[0])
	}
	if m.StartX != 1 || m.StartY != 1 || m.Obj != ObjExit || m.HasChest {
		t.Fatalf("start/obj %d %d %d %v", m.StartX, m.StartY, m.Obj, m.HasChest)
	}
	if m.Tiles[3*7+3] != TFloor {
		t.Fatalf("monster glyph not floor")
	}
}

func TestParseCRLFAndTrailingNewline(t *testing.T) {
	a, _ := Parse(room7, "4", "EXIT")
	crlf := ""
	for i := 0; i < len(room7); i++ {
		if room7[i] == '\n' {
			crlf += "\r"
		}
		crlf += string(room7[i])
	}
	b, why := Parse(crlf+"\r\n", "4", "EXIT")
	if why != "" {
		t.Fatalf("reason %q", why)
	}
	c, why := Parse("\n"+room7+"\n", "4", "EXIT")
	if why != "" {
		t.Fatalf("reason %q", why)
	}
	if CanonHash(&a) != CanonHash(&b) || CanonHash(&a) != CanonHash(&c) || a != b || a != c {
		t.Fatalf("maps differ")
	}
}

// boxGrid builds a walled w x h room with the start at (1,1), the exit at (w-2,h-2)
// and n slimes filling the interior in row-major order.
func boxGrid(w, h, n int) string {
	out := ""
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := "."
			switch {
			case x == 0 || y == 0 || x == w-1 || y == h-1:
				c = "#"
			case x == 1 && y == 1:
				c = "@"
			case x == w-2 && y == h-2:
				c = "E"
			case n > 0:
				c = "s"
				n--
			}
			out += c
		}
		if y < h-1 {
			out += "\n"
		}
	}
	return out
}

func zeros(n int) string {
	s := ""
	for i := 0; i < n; i++ {
		s += "0"
	}
	return s
}

func TestParseBoundaries(t *testing.T) {
	m, why := Parse(boxGrid(7, 7, 16), zeros(16), "EXIT")
	if why != "" || m.NMons != 16 || m.Mons[15].Kind != KSlime {
		t.Fatalf("16 monsters: %q %d", why, m.NMons)
	}
	m, why = Parse(boxGrid(20, 14, 1), "0", "EXIT")
	if why != "" || m.W != 20 || m.H != 14 {
		t.Fatalf("20x14: %q %d %d", why, m.W, m.H)
	}
	if m.Tiles[MaxTiles-1] != TWall {
		t.Fatalf("last tile %c", m.Tiles[MaxTiles-1])
	}
}

func TestParseRejects(t *testing.T) {
	cases := []struct {
		name, grid, props, obj, want string
	}{
		{"ragged", "#######\n#@...E#\n#..s..\n#.....#\n#.....#\n#.....#\n#######", "0", "EXIT", "ragged"},
		{"size", "######\n#@..E#\n#.s..#\n#....#\n#....#\n#....#\n######", "0", "EXIT", "size"},
		{"two starts", "#######\n#@...E#\n#..s..#\n#.....#\n#.....#\n#....@#\n#######", "0", "EXIT", "start"},
		{"no exit", "#######\n#@....#\n#..s..#\n#.....#\n#.....#\n#.....#\n#######", "0", "EXIT", "exit"},
		{"17 monsters", boxGrid(7, 7, 17), zeros(17), "EXIT", "monsters"},
		{"21 wide", boxGrid(21, 7, 1), "0", "EXIT", "size"},
		{"15 high", boxGrid(7, 15, 1), "0", "EXIT", "size"},
		{"props length", room7, "00", "EXIT", "props"},
		{"props not hex", room7, "z", "EXIT", "props"},
		{"unknown glyph", "#######\n#@..x.#\n#..s..#\n#.....#\n#.....#\n#....E#\n#######", "0", "EXIT", "glyph"},
		{"non-ascii", "#######\n#@..\xc3.#\n#..s..#\n#.....#\n#.....#\n#....E#\n#######", "0", "EXIT", "glyph"},
		{"bad objective", room7, "0", "WIN", "objective"},
		{"two chests", "#######\n#@C.CE#\n#..s..#\n#.....#\n#.....#\n#.....#\n#######", "0", "EXIT", "chest"},
		{"dull", "#######\n#@....#\n#.....#\n#.....#\n#.....#\n#....E#\n#######", "", "EXIT", "dull"},
		{"9 gates", "#######\n#@...E#\n#|||||#\n#||||.#\n#..s..#\n#.....#\n#######", "0", "EXIT", "gates"},
		{"5 plates", "#######\n#@...E#\n#_____#\n#..s..#\n#.....#\n#.....#\n#######", "0", "EXIT", "gates"},
	}
	for _, c := range cases {
		_, why := Parse(c.grid, c.props, c.obj)
		if why != c.want {
			t.Fatalf("%s: got %q want %q", c.name, why, c.want)
		}
	}
}

func TestParseGateAndPlateCaps(t *testing.T) {
	g := "#######\n#@...E#\n#||||_#\n#||||_#\n#_._s.#\n#.....#\n#######"
	if _, why := Parse(g, "0", "EXIT"); why != "" {
		t.Fatalf("8 gates and 4 plates rejected: %q", why)
	}
}

// Validate rejects monsters NewGame cannot place: off the grid, off a floor tile
// (wall, start), on another monster, or with a bad kind or HP.
func TestValidateMonsters(t *testing.T) {
	base, why := Parse(room7, "4", "EXIT")
	if why != "" || Validate(&base) != "" {
		t.Fatalf("base: %q %q", why, Validate(&base))
	}
	cases := []struct {
		name string
		mon  Mon
	}{
		{"off grid", Mon{Kind: KArcher, X: 30, Y: 20, HP: 1}},
		{"negative", Mon{Kind: KSlime, X: -1, Y: 3, HP: 1}},
		{"on wall", Mon{Kind: KSlime, X: 0, Y: 3, HP: 1}},
		{"on start", Mon{Kind: KSlime, X: 1, Y: 1, HP: 1}},
		{"on exit", Mon{Kind: KSlime, X: 5, Y: 5, HP: 1}},
		{"shared tile", Mon{Kind: KSlime, X: 3, Y: 3, HP: 1}},
		{"kind 0", Mon{Kind: 0, X: 2, Y: 2, HP: 0}},
		{"kind 5", Mon{Kind: 5, X: 2, Y: 2, HP: 1}},
		{"slime hp 2", Mon{Kind: KSlime, X: 2, Y: 2, HP: 2}},
		{"brute hp 1", Mon{Kind: KBrute, X: 2, Y: 2, HP: 1}},
		{"gargoyle hp 1", Mon{Kind: KGargoyle, X: 2, Y: 2, HP: 1}},
	}
	for _, c := range cases {
		m := base
		m.Mons[1] = c.mon
		m.NMons = 2
		if got := Validate(&m); got != "monsters" {
			t.Fatalf("%s: got %q", c.name, got)
		}
	}
	m := base
	m.Mons[1] = Mon{Kind: KBrute, X: 2, Y: 2, HP: 2}
	m.NMons = 2
	if got := Validate(&m); got != "" {
		t.Fatalf("valid second monster rejected: %q", got)
	}
}

func TestParseHazardIsNotDull(t *testing.T) {
	g := "#######\n#@....#\n#..~..#\n#.....#\n#.....#\n#....E#\n#######"
	if _, why := Parse(g, "", "EXIT"); why != "" {
		t.Fatalf("reason %q", why)
	}
}

func TestParseChest(t *testing.T) {
	g := "#######\n#@..CE#\n#..s..#\n#.....#\n#.....#\n#.....#\n#######"
	m, why := Parse(g, "0", "SLAY")
	if why != "" || !m.HasChest || m.Obj != ObjSlay {
		t.Fatalf("why %q chest %v obj %d", why, m.HasChest, m.Obj)
	}
	if _, why := Parse("#######\n#@C.CE#\n#..s..#\n#.....#\n#.....#\n#.....#\n#######", "0", "EXIT"); why == "" {
		t.Fatalf("two chests accepted")
	}
}

func TestMonsterStats(t *testing.T) {
	g := "#######\n@sabgE#\n#.....#\n#.....#\n#.....#\n#.....#\n#######"
	m, why := Parse(g, "05af", "EXIT")
	if why != "" {
		t.Fatalf("reason %q", why)
	}
	hp := []int8{1, 1, 2, 0}
	for i := 0; i < 4; i++ {
		if m.Mons[i].Kind != uint8(i+1) || m.Mons[i].HP != hp[i] {
			t.Fatalf("mon %d %v", i, m.Mons[i])
		}
	}
	if m.Mons[1].Facing != 1 || m.Mons[1].Phase != 1 || m.Mons[3].Facing != 3 || m.Mons[3].Phase != 3 {
		t.Fatalf("props decode %v %v", m.Mons[1], m.Mons[3])
	}
}

func TestCanonHashDiffers(t *testing.T) {
	a, _ := Parse(room7, "4", "EXIT")
	b, _ := Parse(room7, "0", "EXIT")
	c, _ := Parse(room7, "4", "SLAY")
	if CanonHash(&a) == CanonHash(&b) || CanonHash(&a) == CanonHash(&c) {
		t.Fatalf("hash collision on differing maps")
	}
}
