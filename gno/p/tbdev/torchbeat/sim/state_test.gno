package sim

import "testing"

func TestStateHashTracksState(t *testing.T) {
	m, why := Parse(gatesGrid, worstProps, "EXIT")
	if why != "" {
		t.Fatal(why)
	}
	a, b := NewGame(&m, 0), NewGame(&m, 0)
	if a.StateHash() != b.StateHash() {
		t.Fatal("equal games hash differently")
	}
	start := a.StateHash()
	a.Step(2)
	if a.StateHash() == start {
		t.Fatal("hash did not move with the game")
	}
	b.Step(2)
	if a.StateHash() != b.StateHash() {
		t.Fatal("same input, different hash")
	}
	b.Step(4)
	if a.StateHash() == b.StateHash() {
		t.Fatal("different state, same hash")
	}
}

func TestStateHashFoldsOutcome(t *testing.T) {
	m, _ := Parse(gatesGrid, worstProps, "EXIT")
	g := NewGame(&m, 0)
	h := g.StateHash()
	g.Won = true
	hw := g.StateHash()
	g.Won, g.Dead = false, true
	hd := g.StateHash()
	if h == hw || h == hd || hw == hd {
		t.Fatalf("won/dead not folded: %x %x %x", h, hw, hd)
	}
}
