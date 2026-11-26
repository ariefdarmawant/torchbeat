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
	day  = 20783 // 2026-11-26
)

// play commits log for floor n of attempt, waits a block and reveals it.
func play(cur realm, n uint8, attempt uint32, relic int, log string) {
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Commit(cross(cur), commit.Hash(user.String(), gen.RoomID("descent", day, n, attempt), relic, log, salt))
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Reveal(cross(cur), log, salt)
}

func start(cur realm) {
	testing.SetRealm(testing.NewUserRealm(user))
	descent.Start(cross(cur))
}

func main(cur realm) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(day*86400+43200, 0)
	testing.SetContext(ctx)
	// A Start over an attempt with nothing cleared emits nothing. Then floor
	// 1 with 1 damage (the witness one beat late), a restart that ends that
	// live attempt, and the next attempt dies on floor 1.
	start(cross(cur))
	start(cross(cur))
	play(cross(cur), 1, 2, 0, "0344841144444333344")
	start(cross(cur))
	play(cross(cur), 1, 3, 0, "48")
	println(descent.Attempt(user.String()))
}

// Output:
// {"day":20783,"attempt":3,"floor":1,"floors":0,"hp":0,"relic":0,"beats":0,"damage":0,"ended":"dead","pending":null}

// Events:
// [
//   {
//     "type": "DescentFloor",
//     "attrs": [
//       {
//         "key": "player",
//         "value": "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"
//       },
//       {
//         "key": "day",
//         "value": "20783"
//       },
//       {
//         "key": "floor",
//         "value": "1"
//       },
//       {
//         "key": "attempt",
//         "value": "2"
//       },
//       {
//         "key": "beats",
//         "value": "19"
//       },
//       {
//         "key": "damage",
//         "value": "1"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
//   {
//     "type": "DescentEnd",
//     "attrs": [
//       {
//         "key": "player",
//         "value": "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"
//       },
//       {
//         "key": "day",
//         "value": "20783"
//       },
//       {
//         "key": "attempt",
//         "value": "2"
//       },
//       {
//         "key": "floors",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "19"
//       },
//       {
//         "key": "damage",
//         "value": "1"
//       },
//       {
//         "key": "reason",
//         "value": "restart"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
//   {
//     "type": "DescentEnd",
//     "attrs": [
//       {
//         "key": "player",
//         "value": "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"
//       },
//       {
//         "key": "day",
//         "value": "20783"
//       },
//       {
//         "key": "attempt",
//         "value": "3"
//       },
//       {
//         "key": "floors",
//         "value": "0"
//       },
//       {
//         "key": "beats",
//         "value": "0"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       },
//       {
//         "key": "reason",
//         "value": "dead"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   }
// ]
