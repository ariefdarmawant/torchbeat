// PKGPATH: gno.land/r/alice/bot
package bot

import (
	"testing"

	torchbeat "gno.land/r/tbdev/torchbeat/v1"
)

// With the caller set to a user, Commit passes the caller and hash checks and
// stops at the empty world ("unknown").
func main(cur realm) {
	testing.SetRealm(testing.NewUserRealm("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"))
	torchbeat.Cancel(cross(cur))
	torchbeat.Commit(cross(cur), "gno.land/r/alice/nowhere", "0000000000000000000000000000000000000000000000000000000000000000")
}

// Error:
// unknown
