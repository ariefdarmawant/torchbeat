package main

import torchbeat "gno.land/r/tbdev/torchbeat/v1"

const grid = `###############
#@...........E#
#.............#
#.............#
#.............#
#^............#
###############`

// CheckRoom needs no crossing (clients reach it through vm/qeval).
func main() {
	println(torchbeat.World())
	println(torchbeat.CheckRoom("gno.land/r/alice/cellar", "a<b", "EXIT", grid, "", 1, 0, 0, "222222222222"))
	println(torchbeat.CheckRoom("gno.land/r/alice/cellar", "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222"))
	println(torchbeat.RoomData("gno.land/r/alice/cellar"))
}

// Output:
// []
// name
// cell
// {}
