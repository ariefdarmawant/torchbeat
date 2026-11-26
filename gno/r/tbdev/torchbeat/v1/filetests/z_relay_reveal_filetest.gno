// PKGPATH: gno.land/r/mallory/relay
package relay

import (
	"testing"

	torchbeat "gno.land/r/tbdev/torchbeat/v1"
)

const (
	user = address("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5")
	room = "gno.land/r/alice/nowhere"
	hash = "0000000000000000000000000000000000000000000000000000000000000000"
	salt = "0123456789abcdef0123456789abcdef"
)

// The relay forwards a user's play to the hub, as a front-end realm (or a bot
// farm) might. The hub's caller is then this realm, not the user.
func Commit(cur realm) { torchbeat.Commit(cross(cur), room, hash) }

func Reveal(cur realm) { torchbeat.Reveal(cross(cur), room, "2", 0, salt) }

func Cancel(cur realm) { torchbeat.Cancel(cross(cur)) }

// Every play call through the relay is refused "caller". The same user calling
// the hub directly passes the caller check and stops at the empty world.
func main(cur realm) {
	testing.SetRealm(testing.NewUserRealm(user))
	println("relay commit:", revive(func() { Commit(cross(cur)) }))
	println("relay reveal:", revive(func() { Reveal(cross(cur)) }))
	println("relay cancel:", revive(func() { Cancel(cross(cur)) }))
	println("direct commit:", revive(func() { torchbeat.Commit(cross(cur), room, hash) }))
	println("direct reveal:", revive(func() { torchbeat.Reveal(cross(cur), room, "2", 0, salt) }))
}

// Output:
// relay commit: caller
// relay reveal: caller
// relay cancel: caller
// direct commit: unknown
// direct reveal: unknown
