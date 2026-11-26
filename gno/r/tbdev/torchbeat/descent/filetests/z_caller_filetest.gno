// PKGPATH: gno.land/r/mallory/relay
package relay

import (
	"testing"
	"time"

	"gno.land/r/tbdev/torchbeat/descent"
)

const (
	user = address("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5")
	hash = "0000000000000000000000000000000000000000000000000000000000000000"
	salt = "0123456789abcdef0123456789abcdef"
)

// The relay forwards a user's play, as a front-end realm (or a bot farm)
// might. The descent's caller is then this realm, not the user.
func Start(cur realm) { descent.Start(cross(cur)) }

func Commit(cur realm) { descent.Commit(cross(cur), hash) }

func Reveal(cur realm) { descent.Reveal(cross(cur), "2", salt) }

func Cancel(cur realm) { descent.Cancel(cross(cur)) }

// Every play call through the relay is refused "caller". The same user
// calling directly passes the caller check.
func main(cur realm) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(20783*86400+43200, 0)
	testing.SetContext(ctx)
	testing.SetRealm(testing.NewUserRealm(user))
	println("relay start:", revive(func() { Start(cross(cur)) }))
	println("relay commit:", revive(func() { Commit(cross(cur)) }))
	println("relay reveal:", revive(func() { Reveal(cross(cur)) }))
	println("relay cancel:", revive(func() { Cancel(cross(cur)) }))
	println("direct commit:", revive(func() { descent.Commit(cross(cur), hash) }))
	descent.Start(cross(cur))
	println("direct start: ok")
	println("direct reveal:", revive(func() { descent.Reveal(cross(cur), "2", salt) }))
}

// Output:
// relay start: caller
// relay commit: caller
// relay reveal: caller
// relay cancel: caller
// direct commit: no attempt
// direct start: ok
// direct reveal: none
