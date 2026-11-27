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

// measured is the log revealed on floor 10 of day 21083.
const measured = "232002221111222223622212132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324225214414415"

// The costliest Layout+Parse of every floor to 2030-12-31 (gen's
// z_gas_layout_filetest.gno), floor 10 of 2027-09-22 (day 21083), with a
// 240-beat log (gen.DescentMaxBeats) that clears on its last beat: the
// witness with 204 beats of 1324 (dash-less moves into walls and back)
// inserted after beat 24, the costliest of 369 such shapes measured on this
// floor and on 2027-11-24 floor 10 (the costliest per beat).
// This file runs everything before the measured Reveal; the Reveal's cost is the
// difference between z_gas_worst_cap_filetest.gno and z_gas_worst_cap_setup_filetest.gno.
func main(cur realm) {
	at(21083)
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Start(cross(cur))
	clearFloor(cross(cur), 21083, 1, "11144404444843334")
	clearFloor(cross(cur), 21083, 2, "444441114443444384114")
	clearFloor(cross(cur), 21083, 3, "4483441114444521")
	clearFloor(cross(cur), 21083, 4, "3022233333333444441444144444111222211411")
	clearFloor(cross(cur), 21083, 5, "41144414443501244445144303300441144")
	clearFloor(cross(cur), 21083, 6, "112221116220333333322222212222")
	clearFloor(cross(cur), 21083, 7, "00430044144443333444444441110111")
	clearFloor(cross(cur), 21083, 8, "111141111114444443444433441181031424733233332333")
	clearFloor(cross(cur), 21083, 9, "1200222112221111222222273333323")
	commitFloor(cross(cur), 21083, 10, measured)
	testing.SetRealm(testing.NewUserRealm(user))
	println(descent.Attempt(user.String()))
}

// Gas:
// 153315323

// Storage:
// gno.land/r/alice/player: 0
// gno.land/r/tbdev/torchbeat/descent: 5396

// Output:
// {"day":21083,"attempt":1,"floor":10,"floors":9,"hp":3,"relic":0,"beats":270,"damage":0,"ended":"","pending":{"hash":"50f5a6ebacfbdd86367d2f936c55cf5b9e66cae345ed7eff0f75d4dc3248386b","height":132}}
