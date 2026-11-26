package sim

import "testing"

func vectorMap(t *testing.T, n int) Map {
	v := vectors[n]
	m, why := Parse(v.grid, v.props, v.objective)
	if why != "" {
		t.Fatalf("vector %d: parse %q", n, why)
	}
	if why := Validate(&m); why != "" {
		t.Fatalf("vector %d: validate %q", n, why)
	}
	return m
}

func relicMaxHP(relic uint8) int8 {
	switch relic {
	case 1:
		return 2
	case 2:
		return 4
	}
	return 3
}

func TestRunFromFullHPMatchesRun(t *testing.T) {
	for n, v := range vectors {
		m := vectorMap(t, n)
		want := Run(&m, v.relic, v.log)
		got := RunFrom(&m, v.relic, relicMaxHP(v.relic), v.log)
		if got != want {
			t.Fatalf("vector %d: RunFrom %v, Run %v", n, got, want)
		}
	}
}

func TestRunFromOneHPDiesOnFirstHit(t *testing.T) {
	checked := 0
	for n, v := range vectors {
		if !v.cleared || v.damage != 1 {
			continue
		}
		m := vectorMap(t, n)
		if r := RunFrom(&m, v.relic, relicMaxHP(v.relic), v.log); !r.Cleared {
			t.Fatalf("vector %d: expected clear at max HP, got %v", n, r)
		}
		r := RunFrom(&m, v.relic, 1, v.log)
		if r.Cleared || r.Reason != "dead" {
			t.Fatalf("vector %d: expected dead at 1 HP, got %v", n, r)
		}
		checked++
	}
	if checked == 0 {
		t.Fatal("no cleared vector with 1 damage")
	}
}

func TestRunFromClampsHP(t *testing.T) {
	for n, v := range vectors {
		m := vectorMap(t, n)
		want := Run(&m, v.relic, v.log)
		for _, hp := range []int8{0, 9, -1} {
			if got := RunFrom(&m, v.relic, hp, v.log); got != want {
				t.Fatalf("vector %d hp %d: got %v, want %v", n, hp, got, want)
			}
		}
	}
}
