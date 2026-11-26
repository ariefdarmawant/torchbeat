// PKGPATH: gno.land/r/alice/player
package player

import (
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/tbdev/torchbeat/commit"
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/r/tbdev/torchbeat/descent"
)

const salt = "0123456789abcdef0123456789abcdef"

var (
	alice = testutils.TestAddress("alice")
	bob   = testutils.TestAddress("bob")
)

// clearFloor1 has u start an attempt and clear floor 1 of 2026-11-26 with log.
func clearFloor1(cur realm, u address, log string, reveal bool) {
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Start(cross(cur))
	descent.Commit(cross(cur), commit.Hash(u.String(), gen.RoomID("descent", 20783, 1, 1), 0, log, salt))
	testing.SkipHeights(1)
	if reveal {
		testing.SetRealm(testing.NewUserRealm(u))
		descent.Reveal(cross(cur), log, salt)
	}
}

// A typical improving reveal: alice holds floor 1 (one beat late, 1 damage);
// bob's witness run beats it, so it takes the floor best and enters the
// board. This file stops before bob's reveal;
// minus it, z_storage_improve_filetest.gno's Storage is that reveal's deposit.
func main(cur realm) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(20783*86400+43200, 0)
	testing.SetContext(ctx)
	clearFloor1(cross(cur), alice, "0344841144444333344", true)
	clearFloor1(cross(cur), bob, "344841144444333344", false)
	println(descent.FloorBest(20783, 1)[:60])
}

// Output:
// {"owner":"g1v9kxjcm9ta047h6lta047h6lta047h6lzd40gh","beats":

// Storage:
// gno.land/r/alice/player: 0
// gno.land/r/tbdev/torchbeat/descent: 8101
