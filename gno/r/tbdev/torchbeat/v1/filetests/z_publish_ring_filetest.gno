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

// A room realm called by a user (main stands in for the room's crossing
// function) passes the caller checks. The harness runs the hub's init with an
// empty deployer, so this author is not the owner and the launch ring refuses it.
func main(cur realm) {
	torchbeat.Publish(cross(cur), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
}

// Error:
// cell
