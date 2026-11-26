// PKGPATH: gno.land/r/bob/cellar
package cellar

import (
	"testing"

	torchbeat "gno.land/r/tbdev/torchbeat/v1"
	"gno.land/r/sys/names"
)

const grid = `###############
#@...........E#
#.............#
#.............#
#.............#
#^............#
###############`

func init(cur realm) {
	testing.SetRealm(testing.NewUserRealm("g1skl80cuz8zq3lul9pgz5pc35l2pfzgxgfpsqkx")) // r/sys/names admin
	names.Enable(cross(cur))
}

func publish(cur realm) {
	torchbeat.Publish(cross(cur), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
}

// test1 calls the room realm; "bob" is not test1's namespace.
func main(cur realm) {
	testing.SetRealm(testing.NewUserRealm("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"))
	publish(cross(cur))
}

// Error:
// namespace
