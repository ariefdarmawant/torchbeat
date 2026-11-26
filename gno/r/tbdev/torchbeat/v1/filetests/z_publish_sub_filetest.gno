// PKGPATH: gno.land/r/tbdev/rooms/cellar
package cellar

import torchbeat "gno.land/r/tbdev/torchbeat/v1"

const grid = `###############
#@...........E#
#.............#
#.............#
#.............#
#^............#
###############`

// A sub-realm identity cannot publish (one room per package path).
func main(cur realm) {
	sub := cur.Sub("spam/1")
	torchbeat.Publish(cross(sub), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
}

// Error:
// caller
