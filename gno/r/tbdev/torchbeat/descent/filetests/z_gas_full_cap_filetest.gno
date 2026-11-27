// PKGPATH: gno.land/r/alice/player
package player

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/tbdev/torchbeat/commit"
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/r/tbdev/torchbeat/descent"
)

const (
	salt = "0123456789abcdef0123456789abcdef"
	day  = 21083 // 2027-09-22: the costliest Layout+Parse to 2030-12-31
)

// floors 1-9 of day 21083: their witnesses.
var witnesses = []string{
	"11144404444843334",
	"444441114443444384114",
	"4483441114444521",
	"3022233333333444441444144444111222211411",
	"41144414443501244445144303300441144",
	"112221116220333333322222212222",
	"00430044144443333444444441110111",
	"111141111114444443444433441181031424733233332333",
	"1200222112221111222222273333323",
}

// measured is z_gas_worst_cap_filetest.gno's 240-beat floor 10 log.
const measured = "232002221111222223622212132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324132413241324225214414415"

// clearFloor commits and reveals log for floor n of u's first attempt.
func clearFloor(cur realm, u address, n uint8, log string) {
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Commit(cross(cur), commit.Hash(u.String(), gen.RoomID("descent", day, n, 1), 0, log, salt))
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Reveal(cross(cur), log, salt)
}

// nine has u start and clear floors 1-9.
func nine(cur realm, u address) {
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Start(cross(cur))
	for i, l := range witnesses {
		clearFloor(cross(cur), u, uint8(i+1), l)
	}
}

// The worst-cap Reveal on a full board: 50 players clear floors 1-9 and fill
// the board; the measured player does the same, too late to rank (equal
// totals, later commit), then reveals floor 10 with the 240-beat log. That
// Reveal reads all 50 packed rows, enters first, drops the last row, and
// writes the day's first floor 10 best. Minus
// z_gas_full_cap_setup_filetest.gno, Gas is that Reveal's cost (95M cap).
func main(cur realm) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(day*86400+43200, 0)
	testing.SetContext(ctx)
	for i := 0; i < 50; i++ {
		nine(cross(cur), testutils.TestAddress("p"+strconv.Itoa(i)))
	}
	u := testutils.TestAddress("measured")
	nine(cross(cur), u)
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Commit(cross(cur), commit.Hash(u.String(), gen.RoomID("descent", day, 10, 1), 0, measured, salt))
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(u))
	descent.Reveal(cross(cur), measured, salt)
	b := descent.Board(day)
	println(strings.Count(b, `"owner"`), b[:60])
}

// Output:
// 50 [{"owner":"g1d4jkzum4wfjkgh6lta047h6lta047h6lwvsucs","floors

// Gas:
// 8516319260

// Storage:
// gno.land/r/alice/player: 0
// gno.land/r/tbdev/torchbeat/descent: 187800
