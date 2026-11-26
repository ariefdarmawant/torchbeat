package main

import (
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/p/tbdev/torchbeat/sim"
)

// Generation alone on the worst floor: Layout and Parse of floor 10 of
// 2027-09-22 (day 21083), the costliest of every floor from 2026-11-26 to
// 2030-12-31 (wasm/cmd/gasrank measured all 14,970 in Gno). A reveal pays this
// before replaying the player's log, so the realm sizes its log cap from it.
// The golden "Gas:" pins the cost.
func main() {
	f := gen.Layout(21083, 10)
	m, why := sim.Parse(f.Grid, f.Props, f.Objective)
	if why != "" {
		panic(why)
	}
	println(f.Pattern, m.W, m.H, m.NMons)
}

// Output:
// 4 20 14 5

// Gas:
// 49170812
