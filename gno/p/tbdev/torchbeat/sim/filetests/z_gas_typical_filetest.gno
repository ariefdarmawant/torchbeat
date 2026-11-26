package main

import "gno.land/p/tbdev/torchbeat/sim"

// Typical room: 6 monsters, a 90-beat log.
// The golden "Gas:" below pins the cost; the on-chain budget is 100000000.
const (
	grid  = `####################
#@.................#
##################|#
#.s.b.s.b..........#
####################
#...s..............#
####################
#..................#
####################
#..................#
####################
#g.................E
#.........._.......#
####################`
	props = "010114"
	log   = "222222222222222224444444444444444422222222222222222444444444444444442222222222222222244444"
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
// unfinished 90 0 0

// Gas:
// 25737743
