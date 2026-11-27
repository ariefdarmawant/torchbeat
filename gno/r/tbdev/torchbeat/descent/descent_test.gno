package descent

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/p/tbdev/torchbeat/commit"
	"gno.land/p/tbdev/torchbeat/gen"
	"gno.land/p/tbdev/torchbeat/sim"
)

var (
	alice = testutils.TestAddress("alice")
	bob   = testutils.TestAddress("bob")
	carol = testutils.TestAddress("carol")
)

const (
	salt1 = "0123456789abcdef0123456789abcdef"
	salt2 = "fedcba9876543210fedcba9876543210"
)

// Test vectors, found offline with the Go copy of gen (wasm/build.sh) and
// replayed here on the real floors: the realm only ever replays what gen
// draws. W* are gen.Make witnesses (zero damage under every relic from 1 HP),
// CW* are gen.ChestWitness routes (open the chest, zero damage), D1 is a
// witness with one wait inserted that clears with exactly 1 damage from 3 HP
// with no relic, and dead1 dies on floor 1 from 3 HP.
const (
	dayD = uint32(20783) // 2026-11-26, odd: the chest holds Ironheart (relic 2)

	wD1   = "344841144444333344"
	d1D1  = "0" + wD1 // 19 beats, 1 damage
	dead1 = "48"
	wD2   = "222322222221222211612"
	wD3   = "441144334444411811122221144441"
	wD4   = "2333344444441144444414"
	wD5   = "23222112222211122222223333233"
	wD6   = "334447334413384111122514444434433444414" // the chest floor
	cwD6  = "33444732234448004404481440000000000000022223300017040122225122244454404442833444414"
	wD7   = "233343332222232220011115122233222212"
	wD8   = "3333333222212202111002222222212"
	wD9   = "121112221112230223302333322222222112"
	wD10  = "223633202227332222337223441161212222"

	// 2026-11-27, even: the chest (floor 4) holds Featherboots (relic 1).
	wE1  = "14444444411444"
	wE2  = "44144444333344444110444"
	wE3  = "1144841440433333444333"
	cwE4 = "1144444433033334441122211118444440333300444333"
	wE5  = "23222122222222111122221"

	wF1 = "2211122333322222212" // 2026-11-28
	wF2 = "3322322222222222222"
	wH1 = "23222122226222" // 2026-11-30
	wH2 = "444444444840411443330044"
)

func reset() {
	records = avl.NewTree()
	boards = avl.NewTree()
	pruneFrom = 0
}

// noon returns noon UTC of day d as unix seconds.
func noon(d uint32) int64 { return int64(d)*86400 + 43200 }

// at sets the block time.
func at(unix int64) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(unix, 0)
	testing.SetContext(ctx)
}

// The helpers below are crossing functions, called as helper(cross(cur), ..):
// testing.SetRealm only takes effect in a crossing frame.

func start(cur realm, u address) {
	testing.SetRealm(testing.NewUserRealm(u))
	Start(cross(cur))
}

// hashFor is the hash u commits to play log on their attempt's current floor.
func hashFor(u address, log, salt string) string {
	a := attemptOf(u.String())
	return commit.Hash(u.String(), gen.RoomID(roomPrefix, a.Day, a.Floor, a.N), int(a.Relic), log, salt)
}

func commitLog(cur realm, u address, log string) {
	h := hashFor(u, log, salt1)
	testing.SetRealm(testing.NewUserRealm(u))
	Commit(cross(cur), h)
}

func reveal(cur realm, u address, log string) {
	testing.SetRealm(testing.NewUserRealm(u))
	Reveal(cross(cur), log, salt1)
}

// play commits log, waits a block and reveals it.
func play(cur realm, u address, log string) {
	commitLog(cross(cur), u, log)
	testing.SkipHeights(1)
	reveal(cross(cur), u, log)
}

func playAll(cur realm, u address, logs ...string) {
	for _, l := range logs {
		play(cross(cur), u, l)
	}
}

// aborts asserts f aborts with want. The caller sets the user first: SetRealm
// only takes effect in a crossing frame, and a closure must use the test's cur.
func aborts(t *testing.T, rlm realm, want string, f func()) {
	t.Helper()
	uassert.AbortsWithMessage(t, rlm, want, f)
}

// bestOf is who's best of day as their record holds it, or nil.
func bestOf(day uint32, who string) *Row {
	rec := recordOf(who, false)
	if rec == nil {
		return nil
	}
	if r, ok := ringGet(rec.Days, day); ok {
		return &r
	}
	return nil
}

// rows is day's board, unpacked.
func rows(day uint32) []Row {
	var out []Row
	if bd := boardOf(day, false); bd != nil {
		for i := 0; i < len(bd.Rows); {
			var r Row
			r, i = unpackRow(bd.Rows, i)
			out = append(out, r)
		}
	}
	return out
}

func att(u address) *Record {
	return attemptOf(u.String())
}

func TestToday(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	uassert.Equal(t, `{"day":20783,"floors":10}`, Today())
	at(int64(dayD+1)*86400 - 1)
	uassert.Equal(t, `{"day":20783,"floors":10}`, Today())
	at(int64(dayD+1) * 86400)
	uassert.Equal(t, `{"day":20784,"floors":10}`, Today())
}

func TestStartResets(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	uassert.Equal(t, "null", Attempt(alice.String()))
	start(cross(cur), alice)
	a := att(alice)
	urequire.True(t, a != nil)
	uassert.Equal(t, dayD, a.Day)
	uassert.Equal(t, uint32(1), a.N)
	uassert.Equal(t, uint8(1), a.Floor)
	uassert.Equal(t, int8(3), a.HP)
	uassert.Equal(t, uint8(0), a.Relic)

	play(cross(cur), alice, d1D1)
	uassert.Equal(t, uint8(2), a.Floor)
	uassert.Equal(t, int8(2), a.HP)

	// A pending commit is dropped by a restart.
	commitLog(cross(cur), alice, wD2)
	start(cross(cur), alice)
	a = att(alice)
	uassert.Equal(t, uint32(2), a.N)
	uassert.Equal(t, uint8(1), a.Floor)
	uassert.Equal(t, int8(3), a.HP)
	uassert.Equal(t, uint16(0), a.Beats)
	uassert.Equal(t, uint8(0), a.Damage)
	uassert.Equal(t, "", a.PendingHash)
	uassert.Equal(t, `{"day":20783,"attempt":2,"floor":1,"floors":0,"hp":3,"relic":0,"beats":0,"damage":0,"ended":"","pending":null}`, Attempt(alice.String()))

	// A new day numbers attempts from 1 again.
	at(noon(dayD + 1))
	start(cross(cur), alice)
	a = att(alice)
	uassert.Equal(t, dayD+1, a.Day)
	uassert.Equal(t, uint32(1), a.N)
}

func TestFloorClearAdvancesAndCarriesHP(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	commitLog(cross(cur), alice, d1D1)
	h := att(alice).PendingHeight
	uassert.Equal(t, `{"day":20783,"attempt":1,"floor":1,"floors":0,"hp":3,"relic":0,"beats":0,"damage":0,"ended":"","pending":{"hash":"`+att(alice).PendingHash+`","height":`+strconv.Itoa(int(h))+`}}`, Attempt(alice.String()))
	testing.SkipHeights(1)
	reveal(cross(cur), alice, d1D1)
	a := att(alice)
	uassert.Equal(t, uint8(2), a.Floor)
	uassert.Equal(t, int8(2), a.HP)
	uassert.Equal(t, uint16(19), a.Beats)
	uassert.Equal(t, uint8(1), a.Damage)
	uassert.Equal(t, "", a.PendingHash)

	// HP carries into floor 2, and a zero-damage clear keeps it.
	play(cross(cur), alice, wD2)
	uassert.Equal(t, uint8(3), a.Floor)
	uassert.Equal(t, int8(2), a.HP)
	uassert.Equal(t, uint16(19+len(wD2)), a.Beats)
	uassert.Equal(t, uint8(1), a.Damage)
	uassert.Equal(t, `{"day":20783,"attempt":1,"floor":3,"floors":2,"hp":2,"relic":0,"beats":40,"damage":1,"ended":"","pending":null}`, Attempt(alice.String()))

	// The same log revealed again finds no commit.
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "none", func() { Reveal(cross(cur), wD2, salt1) })
}

func TestHealOnFloors4And8(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	playAll(cross(cur), alice, d1D1, wD2)
	uassert.Equal(t, int8(2), att(alice).HP)
	play(cross(cur), alice, wD3)
	// Arriving on floor 4 heals 1.
	uassert.Equal(t, uint8(4), att(alice).Floor)
	uassert.Equal(t, int8(3), att(alice).HP)

	// Ironheart (max 4) from the floor 6 chest, then floor 8 heals to 4.
	playAll(cross(cur), alice, wD4, wD5, cwD6)
	uassert.Equal(t, uint8(2), att(alice).Relic)
	uassert.Equal(t, int8(3), att(alice).HP)
	play(cross(cur), alice, wD7)
	uassert.Equal(t, uint8(8), att(alice).Floor)
	uassert.Equal(t, int8(4), att(alice).HP)

	// A heal never passes the relic's max HP.
	start(cross(cur), bob)
	playAll(cross(cur), bob, wD1, wD2, wD3)
	uassert.Equal(t, uint8(4), att(bob).Floor)
	uassert.Equal(t, int8(3), att(bob).HP)
}

func TestFullDescent(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wD1, wD2, wD3, wD4, wD5, wD6, wD7, wD8, wD9, wD10)
	a := att(alice)
	uassert.Equal(t, "cleared", a.Ended)
	uassert.Equal(t, uint8(10), a.Floor)
	uassert.Equal(t, uint8(10), a.cleared())
	uassert.Equal(t, uint8(0), a.Relic) // the witness skips the chest
	n := len(wD1 + wD2 + wD3 + wD4 + wD5 + wD6 + wD7 + wD8 + wD9 + wD10)
	uassert.True(t, strings.Contains(Board(int(dayD)), `"floors":10,"beats":`+strconv.Itoa(n)+`,"damage":0`))
	uassert.True(t, strings.HasPrefix(Player(alice.String()), `{"deepest":10,`))
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "done", func() { Commit(cross(cur), strings.Repeat("0", 64)) })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "done", func() { Reveal(cross(cur), wD1, salt1) })
}

func TestDeathEndsAttempt(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	play(cross(cur), alice, dead1)
	a := att(alice)
	uassert.Equal(t, "dead", a.Ended)
	uassert.Equal(t, uint8(1), a.Floor)
	uassert.Equal(t, uint8(0), a.cleared())
	uassert.Equal(t, "", a.PendingHash)
	uassert.True(t, strings.Contains(Attempt(alice.String()), `"ended":"dead"`))
	// The dead hero has no HP left.
	uassert.Equal(t, int8(0), a.HP)
	uassert.True(t, strings.Contains(Attempt(alice.String()), `"hp":0,`))
	// A death after a clear keeps the clear on the board; the dying run adds
	// nothing to the totals.
	start(cross(cur), bob)
	play(cross(cur), bob, wD1)
	start(cross(cur), carol)
	play(cross(cur), carol, wD1)
	uassert.Equal(t, `[{"owner":"`+bob.String()+`","floors":1,"beats":18,"damage":0,"height":`+strconv.Itoa(int(bestOf(dayD, bob.String()).Height))+`},{"owner":"`+carol.String()+`","floors":1,"beats":18,"damage":0,"height":`+strconv.Itoa(int(bestOf(dayD, carol.String()).Height))+`}]`, Board(int(dayD)))
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "done", func() { Commit(cross(cur), strings.Repeat("0", 64)) })
}

// A run that neither clears nor dies is refused and the commit kept, so a
// half-played floor never ends an attempt.
func TestUnfinishedRunRefused(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	commitLog(cross(cur), alice, "0")
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "run:unfinished", func() { Reveal(cross(cur), "0", salt1) })
	uassert.True(t, att(alice).PendingHash != "")
	uassert.Equal(t, "", att(alice).Ended)
}

func TestChestRelicCarries(cur realm, t *testing.T) {
	reset()
	at(noon(dayD + 1)) // even day: Featherboots, max 2 HP
	start(cross(cur), alice)
	playAll(cross(cur), alice, wE1, wE2, wE3)
	uassert.Equal(t, int8(3), att(alice).HP)
	play(cross(cur), alice, cwE4)
	a := att(alice)
	uassert.Equal(t, uint8(1), a.Relic)
	uassert.Equal(t, int8(2), a.HP) // clamped to Featherboots' max
	uassert.Equal(t, uint8(5), a.Floor)
	// The next floor's commit names the relic and the replay uses it.
	play(cross(cur), alice, wE5)
	uassert.Equal(t, uint8(6), a.Floor)
	uassert.Equal(t, uint8(1), a.Relic)
	// The floor's best keeps the relic and HP the run started from.
	uassert.True(t, strings.HasSuffix(FloorBest(int(dayD+1), 5), `"relic":1,"hp":2}`))
	uassert.True(t, strings.HasSuffix(FloorBest(int(dayD+1), 4), `"relic":0,"hp":3}`))

	// A commit made for the old relic does not match after the chest.
	start(cross(cur), bob)
	playAll(cross(cur), bob, wE1, wE2, wE3, cwE4)
	h := commit.Hash(bob.String(), gen.RoomID(roomPrefix, dayD+1, 5, 1), 0, wE5, salt1)
	testing.SetRealm(testing.NewUserRealm(bob))
	Commit(cross(cur), h)
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(bob))
	aborts(t, cur, "mismatch", func() { Reveal(cross(cur), wE5, salt1) })

	// Passing the chest by leaves the relic alone; a restart drops it.
	start(cross(cur), carol)
	playAll(cross(cur), carol, wE1, wE2, wE3, "1144444433841131128144333300444333")
	uassert.Equal(t, uint8(0), att(carol).Relic)
	start(cross(cur), alice)
	uassert.Equal(t, uint8(0), att(alice).Relic)
	uassert.Equal(t, int8(3), att(alice).HP)
}

// spec 13.4: an attempt belongs to the day it started.
func TestMidnight(cur realm, t *testing.T) {
	reset()
	at(int64(dayD+1)*86400 - 10) // 23:59:50 on day D
	start(cross(cur), alice)
	commitLog(cross(cur), alice, wD1)
	testing.SkipHeights(1)
	at(int64(dayD+1)*86400 + 5) // 00:00:05 on D+1
	reveal(cross(cur), alice, wD1)
	a := att(alice)
	uassert.Equal(t, dayD, a.Day)
	uassert.Equal(t, uint8(2), a.Floor)
	uassert.True(t, strings.Contains(Board(int(dayD)), alice.String()))
	uassert.Equal(t, "[]", Board(int(dayD+1)))

	// No new commit for the old day's attempt.
	h := hashFor(alice, wD2, salt1)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "old day", func() { Commit(cross(cur), h) })

	// Starting again plays D+1.
	start(cross(cur), alice)
	uassert.Equal(t, dayD+1, att(alice).Day)
	play(cross(cur), alice, wE1)
	uassert.True(t, strings.Contains(Board(int(dayD+1)), alice.String()))
}

func TestCommitRevealErrors(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	hash := strings.Repeat("a", 64)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "no attempt", func() { Commit(cross(cur), hash) })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "no attempt", func() { Reveal(cross(cur), wD1, salt1) })
	start(cross(cur), alice)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "hash", func() { Commit(cross(cur), "AA") })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "none", func() { Reveal(cross(cur), wD1, salt1) })

	commitLog(cross(cur), alice, wD1)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "pending", func() { Commit(cross(cur), hash) })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "early", func() { Reveal(cross(cur), wD1, salt1) })
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "salt", func() { Reveal(cross(cur), wD1, "xyz") })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "log", func() { Reveal(cross(cur), "", salt1) })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "log", func() { Reveal(cross(cur), "9", salt1) })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "too long", func() { Reveal(cross(cur), strings.Repeat("0", gen.DescentMaxBeats+1), salt1) })
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "mismatch", func() { Reveal(cross(cur), wD1, salt2) })
	testing.SetRealm(testing.NewUserRealm(bob))
	aborts(t, cur, "no attempt", func() { Reveal(cross(cur), wD1, salt1) })

	// Past the window the reveal is refused and a new commit may replace it.
	testing.SkipHeights(revealWindow)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "expired", func() { Reveal(cross(cur), wD1, salt1) })
	play(cross(cur), alice, wD1)
	uassert.Equal(t, uint8(2), att(alice).Floor)

	// Cancel drops a live commit, so another may follow.
	commitLog(cross(cur), alice, wD2)
	testing.SetRealm(testing.NewUserRealm(alice))
	Cancel(cross(cur))
	uassert.Equal(t, "", att(alice).PendingHash)
	play(cross(cur), alice, wD2)
	uassert.Equal(t, uint8(3), att(alice).Floor)

	// Cancel without an attempt is a no-op.
	testing.SetRealm(testing.NewUserRealm(carol))
	Cancel(cross(cur))
	uassert.True(t, att(carol) == nil)
}

// A log of exactly DescentMaxBeats is replayed (and here refused as
// unfinished), not rejected as too long.
func TestLogCapBoundary(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	log := strings.Repeat("0", gen.DescentMaxBeats)
	commitLog(cross(cur), alice, log)
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(alice))
	aborts(t, cur, "run:unfinished", func() { Reveal(cross(cur), log, salt1) })
}

// note records a result for who on day d as Reveal does.
func note(d uint32, who string, floors uint8, beats uint16, damage uint8, height int64) {
	noteResult(recordOf(who, true), boardOf(d, true), Row{Owner: address(who), Floors: floors, Beats: beats, Damage: damage, Height: height})
}

func TestBoardOrder(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	d := dayD
	a, b, c, e := alice.String(), bob.String(), carol.String(), testutils.TestAddress("erin").String()
	note(d, a, 3, 90, 0, 10)
	note(d, b, 4, 200, 2, 11)
	note(d, c, 3, 90, 1, 9)
	note(d, e, 3, 90, 0, 8)
	want := `[{"owner":"` + b + `","floors":4,"beats":200,"damage":2,"height":11},` +
		`{"owner":"` + e + `","floors":3,"beats":90,"damage":0,"height":8},` +
		`{"owner":"` + a + `","floors":3,"beats":90,"damage":0,"height":10},` +
		`{"owner":"` + c + `","floors":3,"beats":90,"damage":1,"height":9}]`
	uassert.Equal(t, want, Board(int(d)))

	// A better result replaces the player's row; one row per player.
	note(d, c, 3, 80, 1, 12)
	uassert.True(t, strings.Contains(Board(int(d)), `[{"owner":"`+b+`","floors":4,"beats":200,"damage":2,"height":11},{"owner":"`+c+`","floors":3,"beats":80`))
	uassert.Equal(t, 4, strings.Count(Board(int(d)), `"owner"`))

	// The board shows the top 50.
	for i := 0; i < 60; i++ {
		note(d, testutils.TestAddress("p"+strconv.Itoa(i)).String(), 1, uint16(10+i), 0, int64(100+i))
	}
	bd := Board(int(d))
	uassert.Equal(t, boardSize, strings.Count(bd, `"owner"`))
	uassert.True(t, strings.Contains(bd, `"beats":55,`))
	uassert.False(t, strings.Contains(bd, `"beats":56,`))
	// Every player's best is kept in their record, on the board or not.
	uassert.True(t, bestOf(d, testutils.TestAddress("p59").String()) != nil)
	uassert.Equal(t, "[]", Board(int(d+1)))
	uassert.Equal(t, "[]", Board(-1))
}

func TestBestAttemptCounts(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wD1, wD2)
	best := *bestOf(dayD, alice.String())
	uassert.Equal(t, uint8(2), best.Floors)
	uassert.Equal(t, uint16(len(wD1+wD2)), best.Beats)

	// Fewer floors: not better.
	start(cross(cur), alice)
	play(cross(cur), alice, wD1)
	uassert.True(t, best == *bestOf(dayD, alice.String()))
	// Same floors, more beats and damage: not better.
	play(cross(cur), alice, wD2)
	uassert.True(t, best == *bestOf(dayD, alice.String()))
	start(cross(cur), alice)
	playAll(cross(cur), alice, d1D1, wD2)
	uassert.True(t, best == *bestOf(dayD, alice.String()))
	// A deeper attempt replaces it.
	play(cross(cur), alice, wD3)
	uassert.Equal(t, uint8(3), bestOf(dayD, alice.String()).Floors)
	uassert.Equal(t, 1, strings.Count(Board(int(dayD)), `"owner"`))
	uassert.Equal(t, 1, len(rows(dayD)))
}

func TestFloorBest(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	uassert.Equal(t, "null", FloorBest(int(dayD), 1))
	start(cross(cur), alice)
	play(cross(cur), alice, d1D1)
	h := bestOf(dayD, alice.String()).Height
	uassert.Equal(t, `{"owner":"`+alice.String()+`","beats":19,"damage":1,"height":`+strconv.Itoa(int(h))+`,"log":"`+d1D1+`","relic":0,"hp":3}`, FloorBest(int(dayD), 1))
	play(cross(cur), alice, wD2)
	uassert.True(t, strings.HasSuffix(FloorBest(int(dayD), 2), `"log":"`+wD2+`","relic":0,"hp":2}`))

	// A faster run takes the floor; a slower one does not.
	start(cross(cur), bob)
	play(cross(cur), bob, wD1)
	uassert.True(t, strings.HasPrefix(FloorBest(int(dayD), 1), `{"owner":"`+bob.String()+`","beats":18,"damage":0`))
	start(cross(cur), alice)
	play(cross(cur), alice, d1D1)
	uassert.True(t, strings.HasPrefix(FloorBest(int(dayD), 1), `{"owner":"`+bob.String()+`"`))
	uassert.Equal(t, "null", FloorBest(int(dayD), 0))
	uassert.Equal(t, "null", FloorBest(int(dayD), 11))
	uassert.Equal(t, "null", FloorBest(-5, 1))
}

func TestStreak(cur realm, t *testing.T) {
	reset()
	// Day D: reach floor 3.
	at(noon(dayD))
	start(cross(cur), alice)
	play(cross(cur), alice, wD1)
	uassert.True(t, strings.Contains(Player(alice.String()), `"streak":0,`))
	play(cross(cur), alice, wD2)
	uassert.True(t, strings.Contains(Player(alice.String()), `"streak":1,"longest":1`))
	// A second attempt the same day counts once.
	start(cross(cur), alice)
	playAll(cross(cur), alice, wD1, wD2)
	uassert.True(t, strings.Contains(Player(alice.String()), `"streak":1,"longest":1`))

	// D+1: again.
	at(noon(dayD + 1))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wE1, wE2)
	uassert.True(t, strings.Contains(Player(alice.String()), `"streak":2,"longest":2`))

	// D+2: only floor 2. The streak still stands on D+2 (today can still
	// extend it) but has lapsed by D+3.
	at(noon(dayD + 2))
	start(cross(cur), alice)
	play(cross(cur), alice, wF1)
	uassert.True(t, strings.Contains(Player(alice.String()), `"streak":2,"longest":2`))
	at(noon(dayD + 3))
	uassert.True(t, strings.Contains(Player(alice.String()), `"streak":0,"longest":2`))

	// D+4: a new streak of 1.
	at(noon(dayD + 4))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wH1, wH2)
	uassert.True(t, strings.Contains(Player(alice.String()), `"streak":1,"longest":2`))
}

func TestPlayerJSON(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	uassert.Equal(t, `{"deepest":0,"streak":0,"longest":0,"total":0,"played":0,"days":[]}`, Player(alice.String()))
	uassert.Equal(t, `{"deepest":0,"streak":0,"longest":0,"total":0,"played":0,"days":[]}`, Player("nope"))
	uassert.Equal(t, "null", Attempt("nope"))
	start(cross(cur), alice)
	play(cross(cur), alice, wD1)
	h1 := bestOf(dayD, alice.String()).Height
	at(noon(dayD + 1))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wE1, wE2)
	h2 := bestOf(dayD+1, alice.String()).Height
	uassert.Equal(t, `{"deepest":2,"streak":1,"longest":1,"total":3,"played":2,"days":[`+
		`{"day":20784,"floors":2,"beats":`+strconv.Itoa(len(wE1+wE2))+`,"damage":0,"height":`+strconv.Itoa(int(h2))+`},`+
		`{"day":20783,"floors":1,"beats":18,"damage":0,"height":`+strconv.Itoa(int(h1))+`}]}`, Player(alice.String()))
}

func TestPruneOldDays(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	play(cross(cur), alice, wD1)
	start(cross(cur), bob)
	playAll(cross(cur), bob, wD1, wD2)
	at(noon(dayD + 1))
	start(cross(cur), alice)
	play(cross(cur), alice, wE1)

	// Seven days on, D still keeps its detail.
	at(noon(dayD + 7))
	start(cross(cur), carol)
	uassert.Equal(t, 2, strings.Count(Board(int(dayD)), `"owner"`))
	uassert.True(t, FloorBest(int(dayD), 2) != "null")

	// Eight days on, D keeps only its winner.
	at(noon(dayD + 8))
	start(cross(cur), carol)
	uassert.Equal(t, `[{"owner":"`+bob.String()+`","floors":2,"beats":`+strconv.Itoa(len(wD1+wD2))+`,"damage":0,"height":`+strconv.Itoa(int(rows(dayD)[0].Height))+`}]`, Board(int(dayD)))
	uassert.Equal(t, "null", FloorBest(int(dayD), 1))
	uassert.Equal(t, "null", FloorBest(int(dayD), 2))
	uassert.True(t, FloorBest(int(dayD+1), 1) != "null")
	uassert.Equal(t, 1, strings.Count(Board(int(dayD+1)), `"owner"`))
	// Player pages list the days still kept; deepest and streaks stay.
	uassert.Equal(t, `{"deepest":2,"streak":0,"longest":1,"total":2,"played":1,"days":[]}`, Player(bob.String()))
	uassert.True(t, strings.Contains(Player(alice.String()), `"day":20784`))
	uassert.False(t, strings.Contains(Player(alice.String()), `"day":20783`))
}

// prune cuts one old day per call, oldest first, skips days nobody played,
// and never touches the days still kept.
func TestPruneOneDayPerCall(cur realm, t *testing.T) {
	reset()
	for i := 0; i < 60; i++ {
		note(dayD, testutils.TestAddress("p"+strconv.Itoa(i)).String(), 1, uint16(80-i), 0, int64(i))
	}
	note(dayD+3, alice.String(), 2, 40, 0, 1)
	note(dayD+3, bob.String(), 1, 9, 0, 2)
	for n := uint8(1); n <= gen.Floors; n++ {
		noteFloor(boardOf(dayD, true), n, FloorRun{Owner: alice, Beats: 9, Log: "1", HP: 3})
		noteFloor(boardOf(dayD+3, true), n, FloorRun{Owner: alice, Beats: 9, Log: "1", HP: 3})
	}
	uassert.Equal(t, boardSize, len(rows(dayD)))

	// Day D+10 keeps D+3..D+10: D goes first, then D+3 is still kept.
	uassert.False(t, prune(dayD+7))
	uassert.True(t, prune(dayD+10))
	uassert.Equal(t, 1, len(rows(dayD)))
	uassert.Equal(t, testutils.TestAddress("p59"), rows(dayD)[0].Owner)
	uassert.Equal(t, "null", FloorBest(int(dayD), 1))
	uassert.False(t, prune(dayD+10))
	uassert.Equal(t, 2, len(rows(dayD+3)))
	uassert.True(t, FloorBest(int(dayD+3), 10) != "null")

	// A day later D+3 falls past the cutoff; days in between had no board.
	uassert.True(t, prune(dayD+11))
	uassert.Equal(t, 1, len(rows(dayD+3)))
	uassert.Equal(t, alice, rows(dayD + 3)[0].Owner)
	uassert.Equal(t, "null", FloorBest(int(dayD+3), 10))
	uassert.False(t, prune(dayD+11))
	uassert.Equal(t, dayD+4, pruneFrom)
}

func TestMaxHPMatchesSim(t *testing.T) {
	f := gen.Layout(dayD, 1)
	m, why := sim.Parse(f.Grid, f.Props, f.Objective)
	urequire.Equal(t, "", why)
	for r := uint8(0); r <= 2; r++ {
		g := sim.NewGameFrom(&m, r, 0)
		uassert.Equal(t, g.MaxHP, maxHP(r))
	}
}

func TestRender(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wD1, wD2)
	at(noon(dayD + 1))
	start(cross(cur), bob)
	play(cross(cur), bob, wE1)

	home := Render("")
	uassert.True(t, strings.Contains(home, "2026-11-27"))
	uassert.True(t, strings.Contains(home, "Yesterday"))
	uassert.True(t, strings.Contains(home, "player/"+alice.String()))
	uassert.True(t, strings.Contains(home, "player/"+bob.String()))
	uassert.True(t, strings.Contains(home, "](data:image/svg+xml;"))

	p := Render("player/" + alice.String())
	uassert.True(t, strings.Contains(p, "Deepest"))
	uassert.True(t, strings.Contains(p, "2026-11-26"))
	uassert.True(t, strings.Contains(Render("nowhere"), "Not found"))
	uassert.True(t, strings.Contains(Render("player/nope"), "Not found"))
}

// A day keeps its rows and floor bests packed on its one board object.
func TestPackedDayBoard(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wD1, wD2)
	bd := boardOf(dayD, false)
	urequire.True(t, bd != nil)
	f, ok := floorGet(bd.Floors, 2)
	urequire.True(t, ok)
	uassert.Equal(t, alice, f.Owner)
	uassert.Equal(t, wD2, f.Log)
	uassert.Equal(t, int8(3), f.HP)
	uassert.Equal(t, uint16(len(wD2)), f.Beats)
	_, ok = floorGet(bd.Floors, 3)
	uassert.False(t, ok)
	r, next := unpackRow(bd.Rows, 0)
	uassert.Equal(t, alice, r.Owner)
	uassert.Equal(t, uint8(2), r.Floors)
	uassert.Equal(t, len(bd.Rows), next)
}

// Floor slots round-trip every field at its extremes, and setting one slot
// leaves the others as they were.
func TestFloorSlots(t *testing.T) {
	long := strings.Repeat("8", gen.DescentMaxBeats)
	runs := map[uint8]FloorRun{
		10: {Owner: alice, Beats: 65535, Damage: 255, Height: 1<<62 + 7, Log: long, Relic: 2, HP: 4},
		1:  {Owner: bob, Beats: 1, Damage: 0, Height: 0, Log: "2", Relic: 0, HP: 1},
		5:  {Owner: carol, Beats: 300, Damage: 3, Height: 123456789, Log: "123", Relic: 1, HP: 2},
	}
	s := ""
	for _, n := range []uint8{10, 1, 5} {
		r := runs[n]
		s = floorSet(s, n, &r)
	}
	for n := uint8(1); n <= gen.Floors; n++ {
		got, ok := floorGet(s, n)
		want, has := runs[n]
		urequire.Equal(t, has, ok)
		if has {
			uassert.True(t, got == want)
		}
	}
	r := FloorRun{Owner: bob, Beats: 2, Log: "44", HP: 3}
	s = floorSet(s, 10, &r)
	got, _ := floorGet(s, 10)
	uassert.True(t, got == r)
	got, _ = floorGet(s, 5)
	uassert.True(t, got == runs[5])
}

// Rows round-trip and stay in board order.
func TestPackedRows(t *testing.T) {
	bd := &DayBoard{Day: dayD}
	enterBoard(bd, Row{Owner: alice, Floors: 1, Beats: 18, Damage: 0, Height: 5})
	enterBoard(bd, Row{Owner: bob, Floors: 10, Beats: 1600, Damage: 30, Height: 1 << 40})
	enterBoard(bd, Row{Owner: alice, Floors: 2, Beats: 40, Damage: 1, Height: 9})
	r0, i := unpackRow(bd.Rows, 0)
	r1, j := unpackRow(bd.Rows, i)
	uassert.Equal(t, len(bd.Rows), j)
	uassert.True(t, r0 == Row{Owner: bob, Floors: 10, Beats: 1600, Damage: 30, Height: 1 << 40})
	uassert.True(t, r1 == Row{Owner: alice, Floors: 2, Beats: 40, Damage: 1, Height: 9})
}

// Total sums each day's best floors and Played counts the days with a floor.
func TestTotals(cur realm, t *testing.T) {
	reset()
	at(noon(dayD))
	start(cross(cur), alice)
	play(cross(cur), alice, wD1)
	uassert.True(t, strings.Contains(Player(alice.String()), `"total":1,"played":1,`))
	play(cross(cur), alice, wD2)
	uassert.True(t, strings.Contains(Player(alice.String()), `"total":2,"played":1,`))
	// A second attempt the same day adds only floors past the day's best.
	start(cross(cur), alice)
	playAll(cross(cur), alice, wD1, wD2)
	uassert.True(t, strings.Contains(Player(alice.String()), `"total":2,"played":1,`))
	play(cross(cur), alice, wD3)
	uassert.True(t, strings.Contains(Player(alice.String()), `"total":3,"played":1,`))

	at(noon(dayD + 1))
	start(cross(cur), alice)
	playAll(cross(cur), alice, wE1, wE2)
	uassert.True(t, strings.Contains(Player(alice.String()), `"total":5,"played":2,`))
	uassert.True(t, strings.Contains(Player(bob.String()), `"total":0,"played":0,`))
}
