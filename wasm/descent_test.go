package main

import (
	"encoding/json"
	"math"
	"strings"
	"testing"

	"torchbeat/wasm/gen"
	"torchbeat/wasm/sim"
)

// dayD is 2026-11-26 (odd: its chest holds Ironheart), the descent realm's
// test day.
const dayD = 20783

type floorWire struct {
	Grid        string `json:"grid"`
	Props       string `json:"props"`
	Objective   string `json:"objective"`
	Witness     string `json:"witness"`
	Pattern     int    `json:"pattern"`
	PatternName string `json:"patternName"`
	HasChest    bool   `json:"hasChest"`
	ChestRelic  int    `json:"chestRelic"`
}

func decodeFloor(t *testing.T, js string) floorWire {
	t.Helper()
	var f floorWire
	dec := json.NewDecoder(strings.NewReader(js))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&f); err != nil {
		t.Fatalf("decode %.80s: %v", js, err)
	}
	return f
}

func TestFloorJSONMatchesGen(t *testing.T) {
	for _, d := range []uint32{dayD, dayD + 1} {
		for n := uint8(1); n <= gen.Floors; n++ {
			want := gen.Make(d, n)
			got := decodeFloor(t, floorJSON(float64(d), float64(n)))
			if got.Grid != want.Grid || got.Props != want.Props || got.Objective != want.Objective || got.Witness != want.Witness {
				t.Fatalf("day %d floor %d: JSON floor differs from gen.Make", d, n)
			}
			if got.Pattern != int(want.Pattern) || got.PatternName != gen.PatternName(want.Pattern) || got.HasChest != want.HasChest {
				t.Fatalf("day %d floor %d: pattern or chest differs: %+v", d, n, got)
			}
			if got.ChestRelic != int(gen.ChestRelic(d)) {
				t.Fatalf("day %d: chestRelic %d, want %d", d, got.ChestRelic, gen.ChestRelic(d))
			}
		}
	}
}

func TestFloorJSONRejectsBadArgs(t *testing.T) {
	cases := []struct {
		day, n float64
		want   string
	}{
		{dayD, 0, "error:floor"},
		{dayD, 11, "error:floor"},
		{dayD, 1.5, "error:floor"},
		{dayD, math.NaN(), "error:floor"},
		{-1, 1, "error:day"},
		{1.5, 1, "error:day"},
		{math.Inf(1), 1, "error:day"},
		{4294967296, 1, "error:day"},
		{math.NaN(), 1, "error:day"},
	}
	for _, c := range cases {
		if got := floorJSON(c.day, c.n); got != c.want {
			t.Errorf("floorJSON(%v, %v) = %.40q, want %q", c.day, c.n, got, c.want)
		}
	}
}

func TestHPArg(t *testing.T) {
	for _, c := range []struct {
		in   float64
		want int8
	}{{1, 1}, {4, 4}, {0, 0}, {-1, 0}, {2.5, 0}, {200, 0}, {math.NaN(), 0}} {
		if got := hpArg(c.in); got != c.want {
			t.Errorf("hpArg(%v) = %d, want %d", c.in, got, c.want)
		}
	}
}

// A session started from a carried hp shows it, and the floor's witness
// clears from 1 HP (gen's guarantee) through the same session code tbNew uses.
func TestSessionFromCarriedHP(t *testing.T) {
	f := gen.Make(dayD, 1)
	s, why := newSession(f.Grid, f.Props, f.Objective, 0, 1)
	if why != "" {
		t.Fatalf("newSession: %q", why)
	}
	got := decode(t, s.snapshot())
	if got.HP != 1 || got.MaxHP != 3 {
		t.Fatalf("hp %d/%d, want 1/3", got.HP, got.MaxHP)
	}
	var last snap
	for i := 0; i < len(f.Witness); i++ {
		last = decode(t, s.step(f.Witness[i]-'0'))
	}
	if !last.Won || last.HP != 1 {
		t.Fatalf("witness from 1 HP: won=%v hp=%d", last.Won, last.HP)
	}
	// hp 0 starts at the relic's max, as sim.NewGameFrom does.
	s, _ = newSession(f.Grid, f.Props, f.Objective, 2, 0)
	if got := decode(t, s.snapshot()); got.HP != 4 || got.MaxHP != 4 {
		t.Fatalf("Ironheart default hp %d/%d, want 4/4", got.HP, got.MaxHP)
	}
}

// runFrom is tbRun's body: it replays from a carried hp.
func TestRunFromCarriedHP(t *testing.T) {
	f := gen.Make(dayD, 1)
	d1 := "0" + f.Witness // one wait inserted: 1 damage from 3 HP (the realm's d1D1)
	var r struct {
		Cleared bool   `json:"cleared"`
		Damage  int    `json:"damage"`
		Reason  string `json:"reason"`
	}
	if err := json.Unmarshal([]byte(run(f.Grid, f.Props, f.Objective, 0, 0, d1)), &r); err != nil || !r.Cleared || r.Damage != 1 {
		t.Fatalf("d1 from 3 HP: %+v %v", r, err)
	}
	if err := json.Unmarshal([]byte(run(f.Grid, f.Props, f.Objective, 0, 1, d1)), &r); err != nil || r.Cleared || r.Reason != "dead" {
		t.Fatalf("d1 from 1 HP should die: %+v %v", r, err)
	}
	if want := sim.MaxBeats; want < gen.DescentMaxBeats {
		t.Fatalf("sim.MaxBeats %d below the descent cap", want)
	}
}
