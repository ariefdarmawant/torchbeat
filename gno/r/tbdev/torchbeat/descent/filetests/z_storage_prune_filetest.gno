// PKGPATH: gno.land/r/alice/player
package player

import (
	"strconv"
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/tbdev/torchbeat/commit"
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/r/tbdev/torchbeat/descent"
)

const (
	salt    = "0123456789abcdef0123456789abcdef"
	players = 50
)

// Floors 1-3 of 2026-11-26 (day 20783) and 2026-11-27 (day 20784): witnesses,
// and for each day a second floor 1 route: on 20783 the witness one beat
// slower, taking 1 damage; on 20784 the witness again.
var (
	logs = map[uint32][3]string{
		20783: {"344841144444333344", "222322222221222211612", "441144334444411811122221144441"},
		20784: {"14444444411444", "44144444333344444110444", "1144841440433333444333"},
	}
	slow1 = map[uint32]string{20783: "0344841144444333344", 20784: "14444444411444"}
)

func at(unix int64) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(unix, 0)
	testing.SetContext(ctx)
}

func clearFloor(cur realm, u address, day uint32, n uint8, attempt uint32, log string) {
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Commit(cross(cur), commit.Hash(u.String(), gen.RoomID("descent", day, n, attempt), 0, log, salt))
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Reveal(cross(cur), log, salt)
}

// playDay has each of the players make three attempts on day: floors 1-2,
// then floor 1 by the second route, then floors 1-3.
func playDay(cur realm, day uint32) {
	at(int64(day)*86400 + 3600)
	l := logs[day]
	for i := 0; i < players; i++ {
		u := testutils.TestAddress("player" + strconv.Itoa(i))
		testing.SetRealm(testing.NewUserRealm(u))
		descent.Start(cross(cur))
		clearFloor(cross(cur), u, day, 1, 1, l[0])
		clearFloor(cross(cur), u, day, 2, 1, l[1])
		testing.SetRealm(testing.NewUserRealm(u))
		descent.Start(cross(cur))
		clearFloor(cross(cur), u, day, 1, 2, slow1[day])
		testing.SetRealm(testing.NewUserRealm(u))
		descent.Start(cross(cur))
		clearFloor(cross(cur), u, day, 1, 3, l[0])
		clearFloor(cross(cur), u, day, 2, 3, l[1])
		clearFloor(cross(cur), u, day, 3, 3, l[2])
	}
}

// Day one as in z_storage_day1, then on day 20791 (eight days later) a new
// player's Start cuts day one down to its winner. Minus z_storage_day1,
// Storage is the deposit the prune frees, net of the new player's record
// (z_gas_start_filetest.gno).
func main(cur realm) {
	playDay(cross(cur), 20783)
	at(20791*86400 + 3600)
	testing.SetRealm(testing.NewUserRealm(testutils.TestAddress("late")))
	descent.Start(cross(cur))
	println(descent.Board(20783))
	println(descent.FloorBest(20783, 1))
}

// Output:
// [{"owner":"g1wpkxz7t9wgc97h6lta047h6lta047h6les4a9a","floors":3,"beats":69,"damage":0,"height":128}]
// null

// Storage:
// gno.land/r/alice/player: 0
// gno.land/r/tbdev/torchbeat/descent: 185375
