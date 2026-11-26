package gen

import (
	"strings"
	"testing"

	"gno.land/p/tbdev/torchbeat/sim"
)

// testDay0 is 2026-11-26 UTC, the first day the sample covers.
const (
	testDay0 = uint32(20783)
	testDays = 30
)

// sample holds Make for testDays days from testDay0, built once at package
// init (a Gno package cannot change its globals after init) and shared by the
// tests below.
var sample = makeSample()

func makeSample() *[testDays][Floors]Floor {
	var s [testDays][Floors]Floor
	for d := 0; d < testDays; d++ {
		for n := 1; n <= Floors; n++ {
			s[d][n-1] = Make(testDay0+uint32(d), uint8(n))
		}
	}
	return &s
}

func floors(t *testing.T) *[testDays][Floors]Floor {
	return sample
}

func parseFloor(t *testing.T, f Floor, day uint32, n int) sim.Map {
	t.Helper()
	m, why := sim.Parse(f.Grid, f.Props, f.Objective)
	if why != "" {
		t.Fatalf("day %d floor %d: parse %q\n%s", day, n, why, f.Grid)
	}
	return m
}

func TestDeterministic(t *testing.T) {
	// Make again on a sample day equals the sample built at init; Layout,
	// which Make starts from, on far-off days (it never runs the engine).
	fs := floors(t)
	for n := 1; n <= Floors; n += 3 {
		if Make(testDay0+5, uint8(n)) != fs[5][n-1] {
			t.Fatalf("day %d floor %d: two calls differ", testDay0+5, n)
		}
	}
	for _, d := range []uint32{0, testDay0 + 400, 22279} {
		for n := 1; n <= Floors; n++ {
			if Layout(d, uint8(n)) != Layout(d, uint8(n)) {
				t.Fatalf("day %d floor %d: two calls differ", d, n)
			}
		}
	}
}

func TestMakePanicsOutsideFloors(t *testing.T) {
	for _, n := range []uint8{0, Floors + 1, 255} {
		func() {
			defer func() {
				if recover() == nil {
					t.Fatalf("Make(_, %d) did not panic", n)
				}
			}()
			Make(testDay0, n)
		}()
	}
}

func TestParsesAndValidates(t *testing.T) {
	fs := floors(t)
	for d := 0; d < testDays; d++ {
		for n := 1; n <= Floors; n++ {
			f := fs[d][n-1]
			m := parseFloor(t, f, testDay0+uint32(d), n)
			if why := sim.Validate(&m); why != "" {
				t.Fatalf("day %d floor %d: validate %q", testDay0+uint32(d), n, why)
			}
			if m.HasChest != f.HasChest {
				t.Fatalf("day %d floor %d: HasChest %v, map says %v", testDay0+uint32(d), n, f.HasChest, m.HasChest)
			}
		}
	}
}

func TestWitnessClearsAllRelics(t *testing.T) {
	fs := floors(t)
	for d := 0; d < testDays; d++ {
		for n := 1; n <= Floors; n++ {
			f := fs[d][n-1]
			m := parseFloor(t, f, testDay0+uint32(d), n)
			for relic := uint8(0); relic <= 2; relic++ {
				r := sim.RunFrom(&m, relic, 1, f.Witness)
				if !r.Cleared || r.Damage != 0 {
					t.Fatalf("day %d floor %d relic %d: witness %q gives %s after %d beats, damage %d\n%s",
						testDay0+uint32(d), n, relic, f.Witness, r.Reason, r.Beats, r.Damage, f.Grid)
				}
			}
		}
	}
}

func TestArc(t *testing.T) {
	fs := floors(t)
	// Mean monster count per band: 1-3, 4-7, 8-9, 10.
	var sum [4]int
	cnt := [4]int{3, 4, 2, 1}
	for d := 0; d < testDays; d++ {
		for n := 1; n <= Floors; n++ {
			f := fs[d][n-1]
			m := parseFloor(t, f, testDay0+uint32(d), n)
			want := "EXIT"
			if n == Floors {
				want = "SLAY"
			}
			if f.Objective != want {
				t.Fatalf("day %d floor %d: objective %q, want %q", testDay0+uint32(d), n, f.Objective, want)
			}
			if n <= 3 && m.NMons > 3 {
				t.Fatalf("day %d floor %d: %d monsters on a warmup floor", testDay0+uint32(d), n, m.NMons)
			}
			sum[bandOf(uint8(n))] += int(m.NMons)
		}
	}
	for b := 1; b < 4; b++ {
		// Compare means without division: sum[b]/cnt[b] >= sum[b-1]/cnt[b-1].
		if sum[b]*cnt[b-1] < sum[b-1]*cnt[b] {
			t.Fatalf("band %d averages fewer monsters than band %d (%d/%d vs %d/%d)",
				b, b-1, sum[b], cnt[b], sum[b-1], cnt[b-1])
		}
	}
}

func TestDayVariety(t *testing.T) {
	fs := floors(t)
	var prev uint32
	for d := 0; d < testDays; d++ {
		var set uint32
		for n := 1; n <= Floors; n++ {
			p := fs[d][n-1].Pattern
			if p >= NumPatterns {
				t.Fatalf("day %d floor %d: pattern %d out of range", testDay0+uint32(d), n, p)
			}
			if set&(uint32(1)<<p) != 0 {
				t.Fatalf("day %d: pattern %s on two floors", testDay0+uint32(d), PatternName(p))
			}
			set |= uint32(1) << p
		}
		if d > 0 && set == prev {
			t.Fatalf("day %d: same main-pattern set as the day before", testDay0+uint32(d))
		}
		prev = set
	}
	// The first sample day against the day before it, which the sample skips.
	var before uint32
	for n := 1; n <= Floors; n++ {
		before |= uint32(1) << Make(testDay0-1, uint8(n)).Pattern
	}
	var first uint32
	for n := 1; n <= Floors; n++ {
		first |= uint32(1) << fs[0][n-1].Pattern
	}
	if before == first {
		t.Fatalf("day %d: same main-pattern set as the day before", testDay0)
	}
}

func TestChestOnOneMiddleFloor(t *testing.T) {
	fs := floors(t)
	for d := 0; d < testDays; d++ {
		chests := 0
		for n := 1; n <= Floors; n++ {
			if fs[d][n-1].HasChest {
				chests++
				if n < 4 || n > 7 {
					t.Fatalf("day %d: chest on floor %d", testDay0+uint32(d), n)
				}
			}
		}
		if chests != 1 {
			t.Fatalf("day %d: %d chests, want 1", testDay0+uint32(d), chests)
		}
	}
}

// The walk runs on a map built without Parse (simMap); it must be exactly
// what Parse makes of the output.
func TestSimMapMatchesParse(t *testing.T) {
	for _, d := range []uint32{testDay0, testDay0 + 3, testDay0 + 17} {
		for n := 1; n <= Floors; n++ {
			f, b := layout(d, uint8(n))
			walked := b.simMap()
			m := parseFloor(t, f, d, n)
			if m != walked {
				t.Fatalf("day %d floor %d: simMap differs from Parse of the grid", d, n)
			}
		}
	}
}

// Layout is what the realm calls: the same floor as Make, without the witness.
func TestLayoutIsMakeWithoutWitness(t *testing.T) {
	fs := floors(t)
	for d := 0; d < testDays; d += 7 {
		for n := 1; n <= Floors; n++ {
			want := fs[d][n-1]
			want.Witness = ""
			if got := Layout(testDay0+uint32(d), uint8(n)); got != want {
				t.Fatalf("day %d floor %d: Layout differs from Make", testDay0+uint32(d), n)
			}
		}
	}
}

// checkChestRoute replays ChestWitness for a chest floor: it must open the
// chest and still clear with zero damage under every relic.
func checkChestRoute(t *testing.T, day uint32, n int) {
	t.Helper()
	f := Make(day, uint8(n))
	if !f.HasChest {
		t.Fatalf("day %d floor %d: no chest", day, n)
	}
	w := ChestWitness(day, uint8(n))
	if w == "" {
		t.Fatalf("day %d floor %d: no route takes the chest and clears\n%s", day, n, f.Grid)
	}
	m := parseFloor(t, f, day, n)
	for relic := uint8(0); relic <= 2; relic++ {
		r := sim.RunFrom(&m, relic, 1, w)
		if !r.Cleared || r.Damage != 0 || !r.Chest {
			t.Fatalf("day %d floor %d relic %d: chest route %q gives %s, damage %d, chest %v\n%s",
				day, n, relic, w, r.Reason, r.Damage, r.Chest, f.Grid)
		}
	}
}

// A chest must never strand the hero: on every chest floor of the sample a
// route that takes it still clears.
func TestChestRouteClears(t *testing.T) {
	fs := floors(t)
	for d := 0; d < testDays; d++ {
		for n := 1; n <= Floors; n++ {
			if fs[d][n-1].HasChest {
				checkChestRoute(t, testDay0+uint32(d), n)
			}
		}
	}
}

// Floors whose chest room was a trap before fix round 1 (crumble outside the
// door, a pit beyond it): 2026-12-21 floor 6 and 2027-11-17 floor 4.
func TestFormerChestTraps(t *testing.T) {
	checkChestRoute(t, 20808, 6)
	checkChestRoute(t, 21139, 4)
}

// Archer galleries mostly hold two archers or more: at least 70% on floors
// 4-7 (the full range measures 76%) and 90% on floors 8-10 (99%).
func TestArcherGalleriesHoldSeveral(t *testing.T) {
	fs := floors(t)
	var total, several [2]int
	for d := 0; d < testDays; d++ {
		for n := 4; n <= Floors; n++ {
			f := fs[d][n-1]
			if f.Pattern != PatArchers {
				continue
			}
			b := 0
			if n >= 8 {
				b = 1
			}
			total[b]++
			if strings.Count(f.Grid, "a") >= 2 {
				several[b]++
			}
		}
	}
	for b, bar := range [2]int{70, 90} {
		if total[b] == 0 || several[b]*100 < total[b]*bar {
			t.Fatalf("floors %s: %d of %d archer galleries hold two archers or more, want %d%%",
				[2]string{"4-7", "8-10"}[b], several[b], total[b], bar)
		}
	}
}

// A room's plan has room for maxSteps steps; one more is a pattern bug and
// must fail loudly.
func TestAddStepPanicsPastMax(t *testing.T) {
	var r room
	for i := 0; i < maxSteps; i++ {
		r.addStep(opGoto, i, 0)
	}
	defer func() {
		msg, _ := recover().(string)
		if !strings.Contains(msg, "gen: more than") {
			t.Fatalf("addStep past maxSteps: recovered %q, want a gen panic", msg)
		}
	}()
	r.addStep(opGoto, 99, 0)
}

// No two gargoyles stand next to each other (a wall of fire), and no monster
// of any kind starts within two tiles (Chebyshev) of the start.
func TestMonsterSpacing(t *testing.T) {
	fs := floors(t)
	for d := 0; d < testDays; d++ {
		for n := 1; n <= Floors; n++ {
			f := fs[d][n-1]
			m := parseFloor(t, f, testDay0+uint32(d), n)
			for i := 0; i < int(m.NMons); i++ {
				a := m.Mons[i]
				if cheb(int(a.X), int(a.Y), int(m.StartX), int(m.StartY)) <= 2 {
					t.Fatalf("day %d floor %d: monster %d at (%d,%d) next to the start\n%s",
						testDay0+uint32(d), n, i, a.X, a.Y, f.Grid)
				}
				for j := i + 1; j < int(m.NMons); j++ {
					b := m.Mons[j]
					if a.Kind == sim.KGargoyle && b.Kind == sim.KGargoyle && cheb(int(a.X), int(a.Y), int(b.X), int(b.Y)) <= 1 {
						t.Fatalf("day %d floor %d: gargoyles side by side at (%d,%d) and (%d,%d)\n%s",
							testDay0+uint32(d), n, a.X, a.Y, b.X, b.Y, f.Grid)
					}
				}
			}
		}
	}
}

func cheb(x0, y0, x1, y1 int) int {
	dx, dy := x0-x1, y0-y1
	if dx < 0 {
		dx = -dx
	}
	if dy < 0 {
		dy = -dy
	}
	if dx > dy {
		return dx
	}
	return dy
}

// The finale draws from at least six patterns over a year.
func TestFinaleVariety(t *testing.T) {
	var seen uint32
	for d := uint32(0); d < 365; d++ {
		pats, _ := dayPlan(testDay0 + d)
		seen |= uint32(1) << pats[Floors-1]
	}
	n := 0
	for p := uint8(0); p < NumPatterns; p++ {
		if seen&(uint32(1)<<p) != 0 {
			n++
		}
	}
	if n < 6 {
		t.Fatalf("floor 10 drew %d patterns over a year, want 6 or more", n)
	}
}

// A chest that finds no place is not claimed: HasChest stays honest.
func TestChestWithNoPlaceIsNotClaimed(t *testing.T) {
	r := newRng(1, 1)
	b := &builder{}
	b.init(&r, 5, PatSpikes, true, false)
	b.w, b.h = 7, 7
	for i := 0; i < b.w*b.h; i++ {
		b.tiles[i] = tileWall
	}
	b.placeChest()
	if b.chest {
		t.Fatal("placeChest found no tile but the floor still claims a chest")
	}
}

func TestDayOf(t *testing.T) {
	cases := []struct {
		unix int64
		day  uint32
	}{
		{0, 0},
		{86399, 0},
		{86400, 1},
		{1795651200, 20783}, // 2026-11-26 00:00:00 UTC
		{1795737599, 20783}, // 23:59:59 the same day
		{-1, 0},
	}
	for _, c := range cases {
		if got := DayOf(c.unix); got != c.day {
			t.Fatalf("DayOf(%d) = %d, want %d", c.unix, got, c.day)
		}
	}
}

func TestRoomID(t *testing.T) {
	id := RoomID("descent", 20783, 7, 12)
	if id != "descent:20783:7:12" {
		t.Fatalf("RoomID = %q", id)
	}
	if strings.Contains(RoomID("d", 4294967295, 10, 4294967295), "|") {
		t.Fatal("RoomID contains |")
	}
	defer func() {
		if recover() == nil {
			t.Fatal("RoomID accepted a prefix with |")
		}
	}()
	RoomID("a|b", 1, 1, 1)
}
