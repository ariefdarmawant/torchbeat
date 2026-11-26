package main

import "gno.land/p/tbdev/torchbeat/sim"

// Worst monster room: 16 monsters, constant fire, a 240-beat log (see TestWorstCaseBudget).
// The golden "Gas:" below pins the cost; the on-chain budget is 100000000.
const (
	grid  = `####################
#@.................#
##################|#
#.s.b.s.b..........#
####################
#...s.b.s.b........#
####################
#.........s.b.s....#
####################
#........b.s.b.....#
####################
#g.................E
#.........._......g#
####################`
	props = "01011010010101" + "4e"
	log   = "222222222222222224444444444444444422222222222222222444444444444444442222222222222222244444444444444444222222222222222224444444444444444422222222222222222444444444444444442222222222222222244444444444444444222222222222222224444444444444444422"
)

func main() {
	m, why := sim.Parse(grid, props, "EXIT")
	if why != "" {
		panic(why)
	}
	r := sim.Run(&m, 0, log)
	println(r.Reason, r.Beats, r.Damage, r.Kills)
}

// Output:
// unfinished 240 0 0

// Gas:
// 95162652
