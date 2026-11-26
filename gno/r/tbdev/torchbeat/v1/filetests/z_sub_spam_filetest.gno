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

// A room realm minting sub-realm identities (cur.Sub) to publish many rooms
// from one package is refused: one room per package path. The room realm
// itself, called by the same user, passes the caller checks and stops at the
// launch ring (the harness's hub has no owner).
func main(cur realm) {
	for _, sub := range []string{"a", "spam/1", "a/b/c"} {
		s := cur.Sub(sub)
		println(sub+":", revive(func() {
			torchbeat.Publish(cross(s), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
		}))
	}
	println("room:", revive(func() {
		torchbeat.Publish(cross(cur), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
	}))
}

// Output:
// a: caller
// spam/1: caller
// a/b/c: caller
// room: cell
