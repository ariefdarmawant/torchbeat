// PKGPATH: gno.land/r/bob/cellar
package cellar

import (
	"testing"

	"gno.land/p/nt/testutils/v0"
	torchbeat "gno.land/r/tbdev/torchbeat/v1"
	"gno.land/r/sys/names"
	"gno.land/r/sys/users"
)

const grid = `###############
#@...........E#
#.............#
#.............#
#.............#
#^............#
###############`

var (
	bob     = testutils.TestAddress("bob")
	mallory = testutils.TestAddress("mallory")
)

// bob owns the "bob" namespace: his username is registered and the namespace
// verifier is on (both cannot be undone, which is why this is a filetest).
func init(cur realm) {
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/sys/users/init")) // a users controller on the dev chain
	if err := users.RegisterUser(cross(cur), "bob", bob); err != nil {
		panic(err)
	}
	testing.SetRealm(testing.NewUserRealm("g1skl80cuz8zq3lul9pgz5pc35l2pfzgxgfpsqkx")) // r/sys/names admin
	names.Enable(cross(cur))
}

// Publish is the room's crossing function.
func Publish(cur realm) {
	torchbeat.Publish(cross(cur), "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222")
}

// Each user calls bob's room realm. mallory, a stranger, tries to publish a
// room path she does not own and is refused "namespace"; bob passes the
// namespace check and stops at the launch ring. CheckRoom has no caller, so it
// never checks the namespace.
func main(cur realm) {
	testing.SetRealm(testing.NewUserRealm(mallory))
	println("mallory:", revive(func() { Publish(cross(cur)) }))
	testing.SetRealm(testing.NewUserRealm(bob))
	println("bob:", revive(func() { Publish(cross(cur)) }))
	println("checkroom:", torchbeat.CheckRoom("gno.land/r/bob/cellar", "Cellar", "EXIT", grid, "", 1, 0, 0, "222222222222"))
}

// Output:
// mallory: namespace
// bob: cell
// checkroom: cell
