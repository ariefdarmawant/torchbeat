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
	// The whole descent of 2026-11-26 on its witnesses: ten DescentFloor
	// events, then DescentEnd "cleared".
	start(cross(cur))
	play(cross(cur), 1, 1, 0, "344841144444333344")
	play(cross(cur), 2, 1, 0, "222322222221222211612")
	play(cross(cur), 3, 1, 0, "441144334444411811122221144441")
	play(cross(cur), 4, 1, 0, "2333344444441144444414")
	play(cross(cur), 5, 1, 0, "23222112222211122222223333233")
	play(cross(cur), 6, 1, 0, "334447334413384111122514444434433444414")
	play(cross(cur), 7, 1, 0, "233343332222232220011115122233222212")
	play(cross(cur), 8, 1, 0, "3333333222212202111002222222212")
	play(cross(cur), 9, 1, 0, "121112221112230223302333322222222112")
	play(cross(cur), 10, 1, 0, "223633202227332222337223441161212222")
	println(descent.Attempt(user.String()))
}

// Output:
// {"day":20783,"attempt":1,"floor":10,"floors":10,"hp":3,"relic":0,"beats":298,"damage":0,"ended":"cleared","pending":null}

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
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "18"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "2"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "21"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "3"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "30"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "4"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "22"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "5"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "29"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "6"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "39"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "7"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "36"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "8"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "31"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "9"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "36"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   },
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
//         "value": "10"
//       },
//       {
//         "key": "attempt",
//         "value": "1"
//       },
//       {
//         "key": "beats",
//         "value": "36"
//       },
//       {
//         "key": "damage",
//         "value": "0"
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
//         "value": "1"
//       },
//       {
//         "key": "floors",
//         "value": "10"
//       },
//       {
//         "key": "beats",
//         "value": "298"
//       },
//       {
//         "key": "damage",
//         "value": "0"
//       },
//       {
//         "key": "reason",
//         "value": "cleared"
//       }
//     ],
//     "pkg_path": "gno.land/r/tbdev/torchbeat/descent"
//   }
// ]
