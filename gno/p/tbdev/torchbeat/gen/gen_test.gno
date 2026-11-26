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
	for _, d := range []uint32{0, testDay0, testDay0 + 400, 22279} {
		for n := 1; n <= Floors; n += 3 {
			a, b := Make(d, uint8(n)), Make(d, uint8(n))
			if a != b {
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
