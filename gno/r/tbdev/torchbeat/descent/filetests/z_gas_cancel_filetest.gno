// PKGPATH: gno.land/r/alice/player
package player

import (
	"testing"
	"time"

	"gno.land/p/tbdev/torchbeat/commit"
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/r/tbdev/torchbeat/descent"
)

const (
	user = address("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5")
	salt = "0123456789abcdef0123456789abcdef"
)

// at sets the block time to noon UTC of day.
func at(day int64) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(day*86400+43200, 0)
	testing.SetContext(ctx)
}

// commitFloor commits log for floor n of the user's first attempt on day
// (no relic), then waits a block.
func commitFloor(cur realm, day uint32, n uint8, log string) {
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Commit(cross(cur), commit.Hash(user.String(), gen.RoomID("descent", day, n, 1), 0, log, salt))
	testing.SkipHeights(1)
}

// clearFloor commits and reveals log for floor n.
func clearFloor(cur realm, day uint32, n uint8, log string) {
	commitFloor(cross(cur), day, n, log)
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Reveal(cross(cur), log, salt)
}

// Start, Commit floor 1, Cancel.
func main(cur realm) {
	at(20783)
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Start(cross(cur))
	descent.Commit(cross(cur), commit.Hash(user.String(), gen.RoomID("descent", 20783, 1, 1), 0, "2", salt))
	descent.Cancel(cross(cur))
}

// Gas:
// 2568899

// Storage:
// gno.land/r/alice/player: 0
// gno.land/r/tbdev/torchbeat/descent: 2506
