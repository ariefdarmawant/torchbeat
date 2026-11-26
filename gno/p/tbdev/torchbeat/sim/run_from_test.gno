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

func TestNewGameFromHP(t *testing.T) {
	m := vectorMap(t, 0)
	for relic := uint8(0); relic <= 2; relic++ {
		max := relicMaxHP(relic)
		for hp := int8(-1); hp <= 9; hp++ {
			want := hp
			if hp < 1 || hp > max {
				want = max
			}
			g := NewGameFrom(&m, relic, hp)
			if g.HP != want || g.MaxHP != max {
				t.Fatalf("relic %d hp %d: HP %d MaxHP %d, want %d/%d", relic, hp, g.HP, g.MaxHP, want, max)
			}
		}
	}
	for _, c := range []struct {
		relic uint8
		hp    int8
		want  int8
	}{{1, 3, 2}, {2, 5, 4}, {0, 2, 2}, {2, 3, 3}, {1, 2, 2}, {0, -1, 3}} {
		if g := NewGameFrom(&m, c.relic, c.hp); g.HP != c.want {
			t.Fatalf("relic %d hp %d: HP %d, want %d", c.relic, c.hp, g.HP, c.want)
		}
	}
}

func TestRunFromHPLeftIsHPMinusDamage(t *testing.T) {
	checked := 0
	for n, v := range vectors {
		if !v.cleared || v.damage == 0 {
			continue
		}
		m := vectorMap(t, n)
		max := relicMaxHP(v.relic)
		for hp := int8(v.damage) + 1; hp <= max; hp++ {
			r := RunFrom(&m, v.relic, hp, v.log)
			if !r.Cleared || r.Damage != v.damage {
				t.Fatalf("vector %d hp %d: %v", n, hp, r)
			}
			g := NewGameFrom(&m, v.relic, hp)
			for i := 0; i < len(v.log); i++ {
				g.Step(v.log[i] - '0')
			}
			if g.HP != hp-int8(r.Damage) {
				t.Fatalf("vector %d hp %d: HP left %d, want %d", n, hp, g.HP, hp-int8(r.Damage))
			}
			checked++
		}
	}
	if checked == 0 {
		t.Fatal("no clearing run that took damage with HP to spare")
	}
}
