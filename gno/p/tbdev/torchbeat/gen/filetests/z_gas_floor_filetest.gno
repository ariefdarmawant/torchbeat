package main

import (
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/p/tbdev/torchbeat/sim"
)

// The realm's reveal path on the worst floor: Layout, Parse and the replay
// of a clear. Floor 10 of 2027-12-29 (day 21181) costs the most on this path
// of every floor from 2026-11-26 to 2030-12-31: wasm/cmd/gasrank measured all
// 14,970 in Gno (Layout+Parse, and Layout+Parse plus the witness replay at
// relic 2). The log is its witness. The golden "Gas:" pins the cost; the cap
// for this path is 75000000. z_gas_layout_filetest.gno pins the worst
// Layout+Parse alone.
const witness = "373443300343300332222222221111511111122332212142233332232"

func main() {
	f := gen.Layout(21181, 10)
	m, why := sim.Parse(f.Grid, f.Props, f.Objective)
	if why != "" {
		panic(why)
	}
	r := sim.RunFrom(&m, 2, 1, witness)
	println(r.Reason, r.Beats, r.Damage, r.Kills)
}

// Output:
// ok 57 0 5

// Gas:
// 57326314
