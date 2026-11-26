package main

import "gno.land/p/tbdev/torchbeat/sim"

// Gates room: every step toggles all 8 gates (see TestWorstCaseGates).
// The golden "Gas:" below pins the cost; the on-chain budget is 100000000.
const (
	grid  = `####################
#@_._._._..........#
####################
#.s.b.s.b..........#
####################
#...s.b.s.b........#
####################
#.........s.b.s....#
####################
#........b.s.b.....#
##||||||||##########
#g.................E
#.................g#
####################`
	props = "01011010010101" + "4e"
	log   = "222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444222222224444444422222222444444442222222244444444"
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
// 98122481
