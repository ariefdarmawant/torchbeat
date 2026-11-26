package main

import (
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/p/tbdev/torchbeat/sim"
)

// The realm's reveal path on the heaviest generated floor: Layout, Parse and
// the replay of a clear. Floor 10 of 2029-03-03 (day 21611) costs the most on
// this path of every floor measured: cmd/descent ranked all floors from
// 2026-11-26 to 2030-12-31 by the engine work of their witness replay and by
// Layout's placement tries, and the top ten of each were measured here (its
// Layout takes 8 tries; Layout and Parse alone cost about 40.9M). The log is
// its witness. The golden "Gas:" pins the cost; the cap for this path is
// 75000000.
const witness = "111122222111144448440000411144444444444"

func main() {
	f := gen.Layout(21611, 10)
	m, why := sim.Parse(f.Grid, f.Props, f.Objective)
	if why != "" {
		panic(why)
	}
	r := sim.RunFrom(&m, 2, 1, witness)
	println(r.Reason, r.Beats, r.Damage, r.Kills)
}

// Output:
// ok 39 0 5

// Gas:
// 50076181
