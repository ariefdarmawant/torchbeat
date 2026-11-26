// PKGPATH: gno.land/r/alice/bot
package bot

import torchbeat "gno.land/r/tbdev/torchbeat/v1"

// A realm, not a user, calls Commit: refused before any other check.
func main(cur realm) {
	torchbeat.Commit(cross(cur), "gno.land/r/alice/nowhere", "0000000000000000000000000000000000000000000000000000000000000000")
}

// Error:
// caller
