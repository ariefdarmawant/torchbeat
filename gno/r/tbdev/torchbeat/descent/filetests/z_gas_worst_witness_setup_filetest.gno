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

// measured is the log revealed on floor 10 of day 21181.
const measured = "373443300343300332222222221111511111122332212142233332232"

// The costliest replay of a witness on the realm path (gen's
// z_gas_floor_filetest.gno): floor 10 of 2027-12-29 (day 21181).
// This file runs everything before the measured Reveal; the Reveal's cost is the
// difference between z_gas_worst_witness_filetest.gno and z_gas_worst_witness_setup_filetest.gno.
func main(cur realm) {
	at(21181)
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Start(cross(cur))
	clearFloor(cross(cur), 21181, 1, "21223222022222")
	clearFloor(cross(cur), 21181, 2, "4334444444411114444434")
	clearFloor(cross(cur), 21181, 3, "237433444444444")
	clearFloor(cross(cur), 21181, 4, "4444444411443373333443")
	clearFloor(cross(cur), 21181, 5, "114112222621122336222")
	clearFloor(cross(cur), 21181, 6, "11221110112222622233333300333")
	clearFloor(cross(cur), 21181, 7, "233333338441144444444434")
	clearFloor(cross(cur), 21181, 8, "334447333334444444114433384411111112512221")
	clearFloor(cross(cur), 21181, 9, "1111221111122222633333333333262222111122")
	commitFloor(cross(cur), 21181, 10, measured)
	testing.SetRealm(testing.NewUserRealm(user))
	println(descent.Attempt(user.String()))
}

// Gas:
// 143781145

// Storage:
// gno.land/r/alice/player: 0
// gno.land/r/tbdev/torchbeat/descent: 32597

// Output:
// {"day":21181,"attempt":1,"floor":10,"floors":9,"hp":3,"relic":0,"beats":229,"damage":0,"ended":"","pending":{"hash":"b860adaa203d0a5ba048dfa2fe9814b3fc1f54434ad249265a8058ba645be958","height":132}}
