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

// measured is the log revealed on floor 1 of day 20783.
const measured = "344841144444333344"

// A typical first floor: floor 1 of 2026-11-26 with its witness.
// This file runs everything before the measured Reveal; the Reveal's cost is the
// difference between z_gas_reveal1_filetest.gno and z_gas_reveal1_setup_filetest.gno.
func main(cur realm) {
	at(20783)
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Start(cross(cur))
	commitFloor(cross(cur), 20783, 1, measured)
	testing.SetRealm(testing.NewUserRealm(user))
	println(descent.Attempt(user.String()))
}

// Output:
// {"day":20783,"attempt":1,"floor":1,"floors":0,"hp":3,"relic":0,"beats":0,"damage":0,"ended":"","pending":{"hash":"6f1aa2e7658931c7d4aaff733ce9df60bebd01df74087b865a5352cbb0f03570","height":123}}

// Gas:
// 3967577

// Storage:
// gno.land/r/alice/player: 0
// gno.land/r/tbdev/torchbeat/descent: 2574
