// PKGPATH: gno.land/r/tbdev/namer
package namer

import (
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	torchbeat "gno.land/r/tbdev/torchbeat/v1"
	"gno.land/r/sys/users"
)

// A player page shows the r/sys/users name, escaped, once one is registered;
// an address without a name shows shortened.
func main(cur realm) {
	erin := testutils.TestAddress("erin")
	heading := func(a address) string {
		page := torchbeat.Render("player/" + a.String())
		return page[:strings.IndexByte(page, '\n')]
	}
	println(heading(erin))
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/sys/users/init")) // a users controller on the dev chain
	if err := users.RegisterUser(cross(cur), "erin_b", erin); err != nil {
		panic(err)
	}
	println(heading(erin))
	println(heading(testutils.TestAddress("bob")))
}

// Output:
// # Explorer g1v4ex…sj8d
// # Explorer @erin\_b
// # Explorer g1vfhk…vdhu
