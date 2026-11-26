// PKGPATH: gno.land/r/g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5/cellar
package cellar

import (
	"testing"

	"gno.land/p/nt/testutils/v0"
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

const test1 = address("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5")

func init(cur realm) {
	testing.SetRealm(testing.NewUserRealm("g1skl80cuz8zq3lul9pgz5pc35l2pfzgxgfpsqkx")) // r/sys/names admin
	names.Enable(cross(cur))
}

// Publish is the room's crossing function.
func Publish(cur realm) {
	torchbeat.Publish(cross(cur), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
}

// A personal-address namespace authorizes its own address and nobody else,
// with no username registered.
func main(cur realm) {
	testing.SetRealm(testing.NewUserRealm(test1))
	println("owner:", revive(func() { Publish(cross(cur)) }))
	testing.SetRealm(testing.NewUserRealm(testutils.TestAddress("bob")))
	println("stranger:", revive(func() { Publish(cross(cur)) }))
}

// Output:
// owner: cell
// stranger: namespace
