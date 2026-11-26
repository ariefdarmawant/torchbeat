// PKGPATH: gno.land/r/alice/bot
package bot

import torchbeat "gno.land/r/tbdev/torchbeat/v1"

// A realm, not a user, calls Reveal: refused before any other check.
func main(cur realm) {
	torchbeat.Reveal(cross(cur), "gno.land/r/alice/nowhere", "2", 0, "0123456789abcdef0123456789abcdef")
}

// Error:
// caller
