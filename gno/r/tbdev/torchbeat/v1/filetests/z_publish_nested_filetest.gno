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

func publish(cur realm) {
	torchbeat.Publish(cross(cur), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
}

// The room realm's caller is the room realm itself, not a user call.
func main(cur realm) {
	publish(cross(cur))
}

// Error:
// caller
