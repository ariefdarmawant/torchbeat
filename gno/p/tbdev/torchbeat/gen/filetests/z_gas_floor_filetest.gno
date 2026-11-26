package main

import (
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/p/tbdev/torchbeat/sim"
)

// The realm's reveal path on the heaviest generated floor: Layout, Parse and
// the replay of a clear. Floor 10 of 2027-05-06 (day 20944) does the most
// engine work of every floor from 2026-11-26 to 2030-12-31 (monsters and
// projectiles alive per beat over its witness, ranked in Go by cmd/descent's
// heavy-floor probe, the top twelve then measured here). The log is its
// witness. The golden "Gas:" pins the cost; the cap for this path is 75000000.
const witness = "33323322233333344444444411151114444444411112221222222233332144444444444"

func main() {
	f := gen.Layout(20944, 10)
	m, why := sim.Parse(f.Grid, f.Props, f.Objective)
	if why != "" {
		panic(why)
	}
	r := sim.RunFrom(&m, 2, 1, witness)
	println(r.Reason, r.Beats, r.Damage, r.Kills)
}

// Output:
// ok 71 0 5

// Gas:
// 35788374
