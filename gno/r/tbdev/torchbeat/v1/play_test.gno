package torchbeat

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/p/tbdev/torchbeat/commit"
	"gno.land/p/tbdev/torchbeat/sim"
)

var (
	bob   = testutils.TestAddress("bob")
	carol = testutils.TestAddress("carol")
	dave  = testutils.TestAddress("dave")
)

const (
	salt1  = "0123456789abcdef0123456789abcdef"
	salt2  = "fedcba9876543210fedcba9876543210"
	tunnel = "gno.land/r/alice/tunnel"
)

// The helpers below are crossing functions, called as helper(cross(cur), ..):
// testing.SetRealm only takes effect in a crossing frame (a plain helper's
// SetRealm is ignored), so each helper sets its user in its own frame.

// commitRun commits u to (roomID, log, relic, salt).
func commitRun(cur realm, u address, roomID, log string, relic int, salt string) {
	testing.SetRealm(testing.NewUserRealm(u))
	Commit(cross(cur), roomID, commit.Hash(u.String(), roomID, relic, log, salt))
}

// clearRun commits, waits a block and reveals.
func clearRun(cur realm, u address, roomID, log string, relic int) {
	commitRun(cross(cur), u, roomID, log, relic, salt1)
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(u))
	Reveal(cross(cur), roomID, log, relic, salt1)
}

// revealAborts asserts that u's reveal panics with want.
func revealAborts(cur realm, t *testing.T, u address, want, roomID, log string, relic int, salt string) {
	t.Helper()
	testing.SetRealm(testing.NewUserRealm(u))
	uassert.AbortsWithMessage(t, cur, want, func() { Reveal(cross(cur), roomID, log, relic, salt) })
}

// world1 publishes admin's launch room at (1,0) (par 12) and alice's cellar
// at (2,0), which is not next to the hub.
func world1(t *testing.T) {
	reset()
	mustPublish(t, valid(admin, launchA, 1, 0, 1))
	mustPublish(t, valid(alice, cellar, 2, 0, 2))
}

func prog(u address, roomID string) *Progress {
	v := progress.Get(u.String() + "|" + roomID)
	if v == nil {
		return nil
	}
	return v.(*Progress)
}

func TestRevealHappyPath(cur realm, t *testing.T) {
	world1(t)
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	h := commits.Get(alice.String()).(*Pending).Entry.Height
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(alice))
	Reveal(cross(cur), launchA, walk(1), 0, salt1)

	uassert.True(t, HasCleared(alice, launchA))
	uassert.False(t, HasCleared(alice, cellar))
	uassert.False(t, HasCleared(bob, launchA))
	uassert.Equal(t, 1, RoomsCleared(alice))
	uassert.Equal(t, 1, Renown(admin))
	uassert.Equal(t, 0, Renown(alice))
	uassert.False(t, commits.Has(alice.String()))
	r := rooms.Get(launchA).(*Room)
	uassert.Equal(t, 1, r.Clears)
	uassert.Equal(t, 1, r.Uniques)

	// 12 beats = par 12, no damage: all three stars.
	uassert.Equal(t, `{"renown":0,"relics":0,"stars":3,"cleared":1,"rooms":[{"id":"gno.land/r/admin/launch_a","best":12,"damage":0,"stars":7}]}`, PlayerData(alice.String()))
	uassert.Equal(t, `{"renown":1,"relics":0,"stars":0,"cleared":0,"rooms":[]}`, PlayerData(admin.String()))
	route := routeHex(simRoute(t, launchA, walk(1), 0))
	uassert.Equal(t, `[{"owner":"`+alice.String()+`","beats":12,"damage":0,"route":"`+route+`","log":"`+walk(1)+`","height":`+strconv.Itoa(int(h))+`,"relic":0}]`, Board(launchA))
	uassert.Equal(t, 8, len(route))
	uassert.True(t, strings.HasSuffix(RoomData(launchA), `"clears":1,"uniques":1,"chest":0}`))

	// The world's next room unlocks: cellar is next to a cleared room. alice
	// authored it, so her own clear earns no renown.
	clearRun(cross(cur), alice, cellar, walk(1), 0)
	uassert.Equal(t, 2, RoomsCleared(alice))
	uassert.Equal(t, 0, Renown(alice))
}

// Replaying one commit: the first reveal clears and deletes the commit, so
// the identical second reveal (say, a resubmitted tx) finds none and rewards
// nothing twice. A filetest cannot reach this: it cannot publish a room.
func TestRevealSameCommitTwice(cur realm, t *testing.T) {
	world1(t)
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(alice))
	Reveal(cross(cur), launchA, walk(1), 0, salt1)
	before := PlayerData(alice.String())

	revealAborts(cross(cur), t, alice, "none", launchA, walk(1), 0, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, alice, "none", launchA, walk(1), 0, salt1)
	uassert.Equal(t, before, PlayerData(alice.String()))
	uassert.Equal(t, 1, rooms.Get(launchA).(*Room).Clears)
	uassert.Equal(t, 1, totalClears)
	uassert.Equal(t, 1, Renown(admin))
}

func TestRevealTiming(cur realm, t *testing.T) {
	world1(t)
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	revealAborts(cross(cur), t, alice, "early", launchA, walk(1), 0, salt1)
	uassert.True(t, commits.Has(alice.String()))

	testing.SkipHeights(601)
	revealAborts(cross(cur), t, alice, "expired", launchA, walk(1), 0, salt1)

	// Exactly 600 blocks later is still inside the window.
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	testing.SkipHeights(600)
	testing.SetRealm(testing.NewUserRealm(alice))
	Reveal(cross(cur), launchA, walk(1), 0, salt1)
	uassert.True(t, HasCleared(alice, launchA))
}

func TestRevealMismatch(cur realm, t *testing.T) {
	world1(t)
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, alice, "mismatch", launchA, walk(1), 0, salt2)
	revealAborts(cross(cur), t, alice, "mismatch", launchA, "0"+walk(1), 0, salt1)
	// Someone else revealing alice's run has no commit of their own.
	revealAborts(cross(cur), t, bob, "none", launchA, walk(1), 0, salt1)
	uassert.True(t, commits.Has(alice.String()))
	uassert.False(t, HasCleared(alice, launchA))
}

func TestCommitReplacedAndCancel(cur realm, t *testing.T) {
	world1(t)
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	commitRun(cross(cur), alice, launchA, "0"+walk(1), 0, salt1)
	uassert.Equal(t, 1, commits.Size())
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, alice, "mismatch", launchA, walk(1), 0, salt1)

	// A commit for another room replaces it too: launch_a now reads "none".
	commitRun(cross(cur), alice, cellar, walk(1), 0, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, alice, "none", launchA, "0"+walk(1), 0, salt1)

	testing.SetRealm(testing.NewUserRealm(alice))
	Cancel(cross(cur))
	uassert.Equal(t, 0, commits.Size())
	revealAborts(cross(cur), t, alice, "none", cellar, walk(1), 0, salt1)
	Cancel(cross(cur)) // nothing pending: no-op

	commitRun(cross(cur), alice, launchA, "0"+walk(1), 0, salt1)
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(alice))
	Reveal(cross(cur), launchA, "0"+walk(1), 0, salt1)
	uassert.Equal(t, uint16(13), prog(alice, launchA).Best)
}

func TestCommitValidation(cur realm, t *testing.T) {
	world1(t)
	testing.SetRealm(testing.NewUserRealm(alice))
	good := commit.Hash(alice.String(), launchA, 0, walk(1), salt1)
	for _, c := range []struct{ room, hash, want string }{
		{launchA, "abc", "hash"},
		{launchA, good[:63], "hash"},
		{launchA, good + "0", "hash"},
		{launchA, strings.ToUpper(good), "hash"},
		{launchA, "g" + good[1:], "hash"},
		{"gno.land/r/alice/nowhere", good, "unknown"},
	} {
		uassert.AbortsWithMessage(t, cur, c.want, func() { Commit(cross(cur), c.room, c.hash) })
	}
	uassert.Equal(t, 0, commits.Size())

	// A hidden room cannot be revealed, so it takes no commit either, and a
	// refused commit leaves the player's pending one alone.
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), cellar, true)
	testing.SetRealm(testing.NewUserRealm(alice))
	hidden := commit.Hash(alice.String(), cellar, 0, walk(1), salt1)
	uassert.AbortsWithMessage(t, cur, "hidden", func() { Commit(cross(cur), cellar, hidden) })
	uassert.Equal(t, launchA, commits.Get(alice.String()).(*Pending).Room)
}

func TestNonUserCallerRejected(cur realm, t *testing.T) {
	world1(t)
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/alice/bot"))
	h := commit.Hash(alice.String(), launchA, 0, walk(1), salt1)
	uassert.AbortsWithMessage(t, cur, "caller", func() { Commit(cross(cur), launchA, h) })
	uassert.AbortsWithMessage(t, cur, "caller", func() { Reveal(cross(cur), launchA, walk(1), 0, salt1) })
	uassert.AbortsWithMessage(t, cur, "caller", func() { Cancel(cross(cur)) })
	uassert.True(t, commits.Has(alice.String()))
}

func TestRevealInputChecks(cur realm, t *testing.T) {
	world1(t)
	long := strings.Repeat("0", 241)
	for _, c := range []struct{ room, log, salt, want string }{
		{launchA, walk(1), "0123", "salt"},
		{launchA, walk(1), strings.ToUpper(salt1), "salt"},
		{launchA, walk(1), salt1 + "0", "salt"},
		{launchA, "", salt1, "log"},
		{launchA, "9", salt1, "log"},
		{launchA, "  ", salt1, "log"},
		{launchA, long, salt1, "log"},
	} {
		commitRun(cross(cur), alice, c.room, c.log, 0, c.salt)
		testing.SkipHeights(1)
		revealAborts(cross(cur), t, alice, c.want, c.room, c.log, 0, c.salt)
	}
	// Room checks come before the commit lookup, so no commit is needed here.
	revealAborts(cross(cur), t, alice, "unknown", "gno.land/r/alice/nowhere", walk(1), 0, salt1)

	// A run that does not clear: the commit stays for a retry.
	commitRun(cross(cur), alice, launchA, walk(2), 0, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, alice, "run:unfinished", launchA, walk(2), 0, salt1)
	uassert.True(t, commits.Has(alice.String()))
	uassert.Equal(t, 0, rooms.Get(launchA).(*Room).Clears)
}

func TestRevealHiddenRoom(cur realm, t *testing.T) {
	world1(t)
	commitRun(cross(cur), alice, launchA, walk(1), 0, salt1)
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), launchA, true)
	revealAborts(cross(cur), t, alice, "hidden", launchA, walk(1), 0, salt1)
	uassert.True(t, commits.Has(alice.String()))
}

func TestRelicOwnership(cur realm, t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.grid = room(1, 1, true)
	p.chest = 2
	mustPublish(t, p)
	mustPublish(t, valid(admin, launchB, -1, 0, 2))

	for _, relic := range []int{1, 2, 3, -1, 258} {
		commitRun(cross(cur), alice, launchB, walk(1), relic, salt1)
		testing.SkipHeights(1)
		revealAborts(cross(cur), t, alice, "relic", launchB, walk(1), relic, salt1)
	}

	// Opening the chest room's chest grants its relic (bit 2).
	clearRun(cross(cur), alice, launchA, chestRun, 0)
	uassert.True(t, strings.HasPrefix(PlayerData(alice.String()), `{"renown":0,"relics":4,`))
	clearRun(cross(cur), alice, launchB, walk(1), 2)
	uassert.True(t, HasCleared(alice, launchB))
	revealAborts(cross(cur), t, alice, "none", launchB, walk(1), 1, salt1)
	commitRun(cross(cur), alice, launchB, walk(1), 1, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, alice, "relic", launchB, walk(1), 1, salt1)
}

func TestAdjacency(cur realm, t *testing.T) {
	world1(t)
	// cellar (2,0) touches only launch_a (1,0), which bob has not cleared.
	commitRun(cross(cur), bob, cellar, walk(1), 0, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, bob, "locked", cellar, walk(1), 0, salt1)

	clearRun(cross(cur), bob, launchA, walk(1), 0)
	// A hidden room bob cleared still unlocks its neighbours.
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), launchA, true)
	clearRun(cross(cur), bob, cellar, walk(1), 0)
	uassert.True(t, HasCleared(bob, cellar))

	// A diagonal neighbour does not count: tunnel (2,1) is diagonal to
	// launch_a (1,0); its only room neighbour is cellar (2,0).
	mustPublish(t, valid(alice, tunnel, 2, 1, 3))
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), launchA, false)
	commitRun(cross(cur), carol, tunnel, walk(1), 0, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, carol, "locked", tunnel, walk(1), 0, salt1)
	clearRun(cross(cur), carol, launchA, walk(1), 0)
	revealAborts(cross(cur), t, carol, "none", tunnel, walk(1), 0, salt1)
	commitRun(cross(cur), carol, tunnel, walk(1), 0, salt1)
	testing.SkipHeights(1)
	revealAborts(cross(cur), t, carol, "locked", tunnel, walk(1), 0, salt1)
}

func TestSecondClearNoDoubleRewards(cur realm, t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.grid = room(1, 1, true)
	p.chest = 1
	mustPublish(t, p)

	clearRun(cross(cur), alice, launchA, "0"+walk(1), 0)
	before := PlayerData(alice.String())
	uassert.Equal(t, `{"renown":0,"relics":0,"stars":2,"cleared":1,"rooms":[{"id":"gno.land/r/admin/launch_a","best":13,"damage":0,"stars":3}]}`, before)
	clearRun(cross(cur), alice, launchA, "0"+walk(1), 0)
	uassert.Equal(t, before, PlayerData(alice.String()))
	r := rooms.Get(launchA).(*Room)
	uassert.Equal(t, 2, r.Clears)
	uassert.Equal(t, 1, r.Uniques)
	uassert.Equal(t, 1, Renown(admin))
	uassert.Equal(t, 1, RoomsCleared(alice))

	// A better run improves best and adds the par star, nothing else.
	clearRun(cross(cur), alice, launchA, walk(1), 0)
	uassert.Equal(t, `{"renown":0,"relics":0,"stars":3,"cleared":1,"rooms":[{"id":"gno.land/r/admin/launch_a","best":12,"damage":0,"stars":7}]}`, PlayerData(alice.String()))
	uassert.Equal(t, 1, Renown(admin))
}

// chestRun clears room(1, _, true) through the chest at (7,3) in 16 beats.
const chestRun = "33" + "222222222222" + "11"

func TestChestNeedsPickup(cur realm, t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.grid = room(1, 1, true)
	p.chest = 1
	mustPublish(t, p)

	// The first clear walks past the chest: no relic.
	clearRun(cross(cur), alice, launchA, walk(1), 0)
	uassert.Equal(t, 0, players.Get(alice.String()).(*Player).Relics)
	// A later clear that opens the chest grants relic 1 (bit 1).
	clearRun(cross(cur), alice, launchA, chestRun, 0)
	uassert.Equal(t, 2, players.Get(alice.String()).(*Player).Relics)
	// Opening it again changes nothing, and the relic is usable.
	clearRun(cross(cur), alice, launchA, chestRun, 1)
	uassert.Equal(t, 2, players.Get(alice.String()).(*Player).Relics)
	uassert.Equal(t, 1, RoomsCleared(alice))
	uassert.Equal(t, 1, Renown(admin))

	// A first clear that opens the chest grants it at once.
	clearRun(cross(cur), bob, launchA, chestRun, 0)
	uassert.Equal(t, 2, players.Get(bob.String()).(*Player).Relics)
}

func TestAuthorSelfClear(cur realm, t *testing.T) {
	world1(t)
	clearRun(cross(cur), admin, launchA, walk(1), 0)
	uassert.Equal(t, 0, Renown(admin))
	uassert.True(t, HasCleared(admin, launchA))
	uassert.Equal(t, 1, RoomsCleared(admin))
	uassert.Equal(t, `{"renown":0,"relics":0,"stars":3,"cleared":1,"rooms":[{"id":"gno.land/r/admin/launch_a","best":12,"damage":0,"stars":7}]}`, PlayerData(admin.String()))
	r := rooms.Get(launchA).(*Room)
	uassert.Equal(t, 1, r.Uniques)
	uassert.Equal(t, 1, r.Clears)
	urequire.Equal(t, 1, len(boardOf(launchA)))
	uassert.Equal(t, admin, boardOf(launchA)[0].Owner)

	// Another player's first clear still pays the author.
	clearRun(cross(cur), bob, launchA, "0"+walk(1), 0)
	uassert.Equal(t, 1, Renown(admin))
	uassert.Equal(t, 2, r.Uniques)
}

// spikeRoom is launch_a with par 21 (nine waits, then the walk). spikeRun steps
// on the spike at (1,5) while it is up: 21 beats, 1 damage.
func spikeRoom(t *testing.T) string {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.proof = strings.Repeat("0", 9) + walk(1)
	mustPublish(t, p)
	return "03333" + walk(1) + "1111"
}

func TestStarsAccumulate(cur realm, t *testing.T) {
	spikeRun := spikeRoom(t)
	clearRun(cross(cur), alice, launchA, spikeRun, 0)
	pr := prog(alice, launchA)
	uassert.Equal(t, uint8(5), pr.Stars) // cleared + par, not flawless
	uassert.Equal(t, uint16(21), pr.Best)
	uassert.Equal(t, uint8(1), pr.Damage)

	slow := strings.Repeat("0", 10) + walk(1) // 22 beats, flawless, over par
	clearRun(cross(cur), alice, launchA, slow, 0)
	pr = prog(alice, launchA)
	uassert.Equal(t, uint8(7), pr.Stars)
	uassert.Equal(t, uint16(21), pr.Best) // the slower run does not replace best
	uassert.Equal(t, uint8(1), pr.Damage)
	uassert.Equal(t, 3, players.Get(alice.String()).(*Player).Stars)

	// Same beats, less damage: best damage improves.
	clearRun(cross(cur), alice, launchA, strings.Repeat("0", 9)+walk(1), 0)
	pr = prog(alice, launchA)
	uassert.Equal(t, uint16(21), pr.Best)
	uassert.Equal(t, uint8(0), pr.Damage)
	uassert.Equal(t, 3, players.Get(alice.String()).(*Player).Stars)
}

func TestBoardFirstFinderAndRanking(cur realm, t *testing.T) {
	spikeRun := spikeRoom(t)
	clearRun(cross(cur), alice, launchA, "00"+walk(1), 0) // 14 beats
	clearRun(cross(cur), bob, launchA, "00"+walk(1), 0)   // same route: stays off
	urequire.Equal(t, 1, len(boardOf(launchA)))
	uassert.Equal(t, alice, boardOf(launchA)[0].Owner)
	uassert.True(t, HasCleared(bob, launchA)) // bob still clears

	clearRun(cross(cur), bob, launchA, spikeRun, 0)       // 21 beats, 1 damage
	clearRun(cross(cur), carol, launchA, "0"+walk(1), 0)  // 13 beats
	clearRun(cross(cur), dave, launchA, "000"+walk(1), 0) // 15 beats
	b := boardOf(launchA)
	urequire.Equal(t, 3, len(b))
	uassert.Equal(t, carol, b[0].Owner)
	uassert.Equal(t, alice, b[1].Owner)
	uassert.Equal(t, dave, b[2].Owner)

	// Worse than the worst: no entry. Better: the worst drops out.
	clearRun(cross(cur), bob, launchA, strings.Repeat("0", 4)+walk(1), 0)
	uassert.Equal(t, dave, boardOf(launchA)[2].Owner)
	clearRun(cross(cur), bob, launchA, walk(1), 0)
	b = boardOf(launchA)
	uassert.Equal(t, bob, b[0].Owner)
	uassert.Equal(t, carol, b[1].Owner)
	uassert.Equal(t, alice, b[2].Owner)
	uassert.Equal(t, uint16(12), b[0].Beats)
	uassert.Equal(t, walk(1), b[0].Log)
	urequire.Equal(t, 3, len(b))
}

func TestBoardTieBreaks(t *testing.T) {
	// Ranked by beats, then damage, then commit height.
	var b []Run
	var ok bool
	for _, r := range []Run{
		{Owner: alice, Beats: 14, Damage: 1, Route: 1, Height: 5},
		{Owner: bob, Beats: 14, Damage: 0, Route: 2, Height: 9},
		{Owner: carol, Beats: 14, Damage: 0, Route: 3, Height: 7},
	} {
		b, ok = rankRun(b, r)
		uassert.True(t, ok)
	}
	uassert.Equal(t, carol, b[0].Owner)
	uassert.Equal(t, bob, b[1].Owner)
	uassert.Equal(t, alice, b[2].Owner)
	// A tie with the worst entry does not displace it; a known route never enters.
	b, ok = rankRun(b, Run{Owner: dave, Beats: 14, Damage: 1, Route: 4, Height: 5})
	uassert.False(t, ok)
	uassert.Equal(t, alice, b[2].Owner)
	b, ok = rankRun(b, Run{Owner: dave, Beats: 1, Damage: 0, Route: 2, Height: 1})
	uassert.False(t, ok)
	uassert.Equal(t, carol, b[0].Owner)
	b, ok = rankRun(b, Run{Owner: dave, Beats: 14, Damage: 1, Route: 4, Height: 4})
	uassert.True(t, ok)
	uassert.Equal(t, dave, b[2].Owner)
	uassert.Equal(t, 3, len(b))
	// Into the middle of a short board.
	b, _ = rankRun(b[:1], Run{Owner: dave, Beats: 20, Route: 5})
	b, _ = rankRun(b, Run{Owner: alice, Beats: 15, Route: 6})
	uassert.Equal(t, 3, len(b))
	uassert.Equal(t, alice, b[1].Owner)
	uassert.Equal(t, uint16(20), b[2].Beats)
}

// One slot per owner: an owner's run replaces their entry only when better
// (beats, then damage, then height), else it is ignored. A route on the board
// still belongs to its first finder.
func TestRankRunOneSlotPerOwner(t *testing.T) {
	b := []Run{
		{Owner: alice, Beats: 14, Damage: 1, Route: 1, Height: 5},
		{Owner: bob, Beats: 15, Damage: 0, Route: 2, Height: 5},
	}
	for _, c := range []struct {
		desc string
		run  Run
	}{
		{"worse", Run{Owner: alice, Beats: 16, Route: 3, Height: 6}},
		{"same score, later", Run{Owner: alice, Beats: 14, Damage: 1, Route: 3, Height: 6}},
		{"same run again", Run{Owner: alice, Beats: 14, Damage: 1, Route: 1, Height: 5}},
		{"better, on another owner's route", Run{Owner: alice, Beats: 10, Route: 2, Height: 6}},
	} {
		nb, ok := rankRun(b, c.run)
		uassert.False(t, ok, c.desc)
		uassert.Equal(t, 2, len(nb), c.desc)
		uassert.Equal(t, uint16(14), nb[0].Beats, c.desc)
	}

	// Better by damage: replaced in place, the board does not grow.
	nb, ok := rankRun(b, Run{Owner: alice, Beats: 14, Damage: 0, Route: 3, Height: 6})
	uassert.True(t, ok)
	urequire.Equal(t, 2, len(nb))
	uassert.Equal(t, alice, nb[0].Owner)
	uassert.Equal(t, uint8(0), nb[0].Damage)
	uassert.Equal(t, uint32(3), nb[0].Route)
	uassert.Equal(t, bob, nb[1].Owner)
	// The owner's own route, run better, also replaces.
	nb, ok = rankRun(b, Run{Owner: bob, Beats: 15, Damage: 0, Route: 2, Height: 4})
	uassert.True(t, ok)
	uassert.Equal(t, int64(4), nb[1].Height)
	uassert.Equal(t, 2, len(nb))
	// Moving up past another owner.
	nb, ok = rankRun(b, Run{Owner: bob, Beats: 12, Route: 4, Height: 6})
	uassert.True(t, ok)
	urequire.Equal(t, 2, len(nb))
	uassert.Equal(t, bob, nb[0].Owner)
	uassert.Equal(t, alice, nb[1].Owner)

	// On a full board, the owner in last place improves without evicting
	// anyone, and an owner in the middle frees their old slot.
	full := []Run{
		{Owner: alice, Beats: 10, Route: 1},
		{Owner: bob, Beats: 11, Route: 2},
		{Owner: carol, Beats: 14, Route: 3},
	}
	nb, ok = rankRun(full, Run{Owner: carol, Beats: 13, Route: 5})
	uassert.True(t, ok)
	urequire.Equal(t, 3, len(nb))
	uassert.Equal(t, carol, nb[2].Owner)
	uassert.Equal(t, uint16(13), nb[2].Beats)
	nb, ok = rankRun(full, Run{Owner: bob, Beats: 9, Route: 6})
	uassert.True(t, ok)
	urequire.Equal(t, 3, len(nb))
	uassert.Equal(t, bob, nb[0].Owner)
	uassert.Equal(t, alice, nb[1].Owner)
	uassert.Equal(t, carol, nb[2].Owner)
	// A newcomer still needs to beat the worst entry.
	_, ok = rankRun(full, Run{Owner: dave, Beats: 14, Route: 7})
	uassert.False(t, ok)
	nb, ok = rankRun(full, Run{Owner: dave, Beats: 12, Route: 7})
	uassert.True(t, ok)
	uassert.Equal(t, dave, nb[2].Owner)
	// full itself is never modified.
	uassert.Equal(t, carol, full[2].Owner)
	uassert.Equal(t, uint16(14), full[2].Beats)
}

// Through Reveal: a player's repeat clears keep one board entry, their best.
func TestBoardOneEntryPerOwner(cur realm, t *testing.T) {
	world1(t)
	clearRun(cross(cur), alice, launchA, "00"+walk(1), 0)  // 14
	clearRun(cross(cur), alice, launchA, "0"+walk(1), 0)   // 13: replaces
	clearRun(cross(cur), alice, launchA, "000"+walk(1), 0) // 15: ignored
	b := boardOf(launchA)
	urequire.Equal(t, 1, len(b))
	uassert.Equal(t, uint16(13), b[0].Beats)
	uassert.Equal(t, "0"+walk(1), b[0].Log)

	clearRun(cross(cur), bob, launchA, "00"+walk(1), 0) // alice's old route is free again
	clearRun(cross(cur), bob, launchA, walk(1), 0)      // 12: replaces bob's 14
	b = boardOf(launchA)
	urequire.Equal(t, 2, len(b))
	uassert.Equal(t, bob, b[0].Owner)
	uassert.Equal(t, uint16(12), b[0].Beats)
	uassert.Equal(t, alice, b[1].Owner)
	// alice's best, 13, is carol's route now: carol cannot take it.
	clearRun(cross(cur), carol, launchA, "0"+walk(1), 0)
	uassert.Equal(t, 2, len(boardOf(launchA)))
	uassert.True(t, HasCleared(carol, launchA))
}

func TestVerifyTable(cur realm, t *testing.T) {
	world1(t)
	mustPublish(t, valid(admin, tunnel, -1, 0, 3))
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), tunnel, true)
	route := routeHex(simRoute(t, launchA, walk(1), 0))
	for _, c := range []struct {
		desc, room, log string
		relic           int
		owner, want     string
	}{
		{"ok", launchA, walk(1), 0, "", `{"ok":true,"beats":12,"damage":0,"stars":7,"route":"` + route + `"}`},
		{"over par", launchA, "0" + walk(1), 0, "", `{"ok":true,"beats":13,"damage":0,"stars":3,"route":"` + routeHex(simRoute(t, launchA, "0"+walk(1), 0)) + `"}`},
		{"bad char", launchA, "9", 0, "", `{"ok":false,"reason":"log","beat":0}`},
		{"spaces", launchA, "  ", 0, "", `{"ok":false,"reason":"log","beat":0}`},
		{"empty", launchA, "", 0, "", `{"ok":false,"reason":"log","beat":0}`},
		{"241", launchA, strings.Repeat("0", 241), 0, "", `{"ok":false,"reason":"log","beat":0}`},
		{"unknown", "gno.land/r/alice/nowhere", walk(1), 0, "", `{"ok":false,"reason":"unknown","beat":0}`},
		{"hidden", tunnel, walk(1), 0, "", `{"ok":false,"reason":"hidden","beat":0}`},
		{"relic 3", launchA, walk(1), 3, "", `{"ok":false,"reason":"relic","beat":0}`},
		{"relic -1", launchA, walk(1), -1, "", `{"ok":false,"reason":"relic","beat":0}`},
		{"relic 2 no owner", launchA, walk(1), 2, "", `{"ok":true,"beats":12,"damage":0,"stars":7,"route":"` + routeHex(simRoute(t, launchA, walk(1), 2)) + `"}`},
		{"relic 2 unowned", launchA, walk(1), 2, bob.String(), `{"ok":false,"reason":"relic","beat":0}`},
		{"locked", cellar, walk(1), 0, bob.String(), `{"ok":false,"reason":"locked","beat":0}`},
		{"locked anon ok", cellar, walk(1), 0, "", `{"ok":true,"beats":12,"damage":0,"stars":7,"route":"` + routeHex(simRoute(t, cellar, walk(1), 0)) + `"}`},
		{"bad owner", launchA, walk(1), 1, "not an address", `{"ok":false,"reason":"owner","beat":0}`},
		{"bad owner first", "gno.land/r/alice/nowhere", "9", 7, "g1abc", `{"ok":false,"reason":"owner","beat":0}`},
		{"uppercase owner", launchA, walk(1), 0, strings.ToUpper(bob.String()), `{"ok":false,"reason":"owner","beat":0}`},
		{"owner with space", launchA, walk(1), 0, bob.String() + " ", `{"ok":false,"reason":"owner","beat":0}`},
		{"valid owner", launchA, walk(1), 0, bob.String(), `{"ok":true,"beats":12,"damage":0,"stars":7,"route":"` + route + `"}`},
		{"unfinished", launchA, walk(2), 0, "", `{"ok":false,"reason":"run:unfinished","beat":11}`},
		{"trailing", launchA, walk(1) + "0", 0, "", `{"ok":false,"reason":"run:trailing","beat":12}`},
	} {
		uassert.Equal(t, c.want, Verify(c.room, c.log, c.relic, c.owner), c.desc)
	}
	uassert.Equal(t, 0, rooms.Get(launchA).(*Room).Clears)
	uassert.Equal(t, 0, players.Size())
}

// Verify with an owner predicts Reveal: ok means Reveal succeeds with those
// beats, otherwise Reveal panics with the same reason.
func TestVerifyParity(cur realm, t *testing.T) {
	spikeRun := spikeRoom(t)
	mustPublish(t, valid(alice, cellar, 2, 0, 2))
	for _, c := range []struct {
		room, log string
		relic     int
	}{
		{cellar, walk(1), 0},           // locked
		{launchA, walk(1), 1},          // relic
		{launchA, walk(2), 0},          // run:unfinished
		{launchA, "9", 0},              // log
		{launchA, spikeRun, 0},         // ok, damaged
		{cellar, walk(1), 0},           // now unlocked
		{launchA, walk(1) + "00", 0},   // run:trailing
		{launchA, "4444" + walk(1), 2}, // relic
		{launchA, strings.Repeat("0", 9) + walk(1), 0},
	} {
		v := Verify(c.room, c.log, c.relic, bob.String())
		commitRun(cross(cur), bob, c.room, c.log, c.relic, salt1)
		testing.SkipHeights(1)
		if strings.HasPrefix(v, `{"ok":true`) {
			testing.SetRealm(testing.NewUserRealm(bob))
			Reveal(cross(cur), c.room, c.log, c.relic, salt1)
			uassert.True(t, strings.HasPrefix(v, `{"ok":true,"beats":`+strconv.Itoa(int(prog(bob, c.room).Best))+`,`))
			continue
		}
		reason := v[len(`{"ok":false,"reason":"`):strings.Index(v, `","beat"`)]
		revealAborts(cross(cur), t, bob, reason, c.room, c.log, c.relic, salt1)
	}
	uassert.Equal(t, 2, RoomsCleared(bob))
}

func TestReadAPIUnknown(t *testing.T) {
	reset()
	zero := `{"renown":0,"relics":0,"stars":0,"cleared":0,"rooms":[]}`
	uassert.Equal(t, zero, PlayerData(""))
	uassert.Equal(t, zero, PlayerData("not an address"))
	uassert.Equal(t, zero, PlayerData(alice.String()))
	uassert.Equal(t, "[]", Board(launchA))
	uassert.False(t, HasCleared(alice, launchA))
	uassert.Equal(t, 0, RoomsCleared(alice))
	uassert.Equal(t, 0, Renown(alice))
}

func TestBoardJSON(cur realm, t *testing.T) {
	world1(t)
	clearRun(cross(cur), alice, launchA, walk(1), 0)
	clearRun(cross(cur), bob, launchA, "0"+walk(1), 0)
	b := Board(launchA)
	uassert.True(t, strings.HasPrefix(b, `[{"owner":"`+alice.String()+`","beats":12,`))
	uassert.True(t, strings.Contains(b, `},{"owner":"`+bob.String()+`","beats":13,"damage":0,"route":"`))
}

// The stored grid is normalized like sim.Parse: CRLF to LF, one leading and one
// trailing newline dropped, so RoomData never returns a CR.
func TestStoredGridNormalized(t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.grid = "\r\n" + strings.ReplaceAll(room(1, 1, false), "\n", "\r\n") + "\r\n"
	mustPublish(t, p)
	uassert.Equal(t, room(1, 1, false), rooms.Get(launchA).(*Room).Static.Grid)
	uassert.False(t, strings.Contains(RoomData(launchA), `\u000d`))

	p = valid(admin, launchB, -1, 0, 2)
	p.grid = "\n" + room(1, 2, false) + "\n"
	mustPublish(t, p)
	uassert.Equal(t, room(1, 2, false), rooms.Get(launchB).(*Room).Static.Grid)
}

// midGrid is a 20x14 room: a 57-beat snake through three corridors past ten
// walled-in monsters, which still move every beat.
const midGrid = `####################
#@.................#
##################.#
#..................#
#.##################
#..................#
##################.#
#.................E#
####################
#.s.b.s.b..........#
####################
#...s.b.s.b........#
#g................g#
####################`

func midLog() string {
	return strings.Repeat("2", 17) + "33" + strings.Repeat("4", 17) + "33" + strings.Repeat("2", 17) + "33"
}

// TestMidRoomReveal is also the gas probe: run it alone with
// -print-runtime-metrics (see the task report).
func TestMidRoomReveal(cur realm, t *testing.T) {
	reset()
	mustPublish(t, pub{admin, launchA, "Snake Hall", "EXIT", midGrid, "0000000000", 1, 0, 0, midLog()})
	clearRun(cross(cur), alice, launchA, midLog(), 0)
	pr := prog(alice, launchA)
	uassert.Equal(t, uint16(57), pr.Best)
	uassert.Equal(t, uint8(7), pr.Stars)
}

func boardOf(roomID string) []Run {
	v := boards.Get(roomID)
	if v == nil {
		return nil
	}
	return v.([]Run)
}

// simRoute replays log on a stored room directly.
func simRoute(t *testing.T, roomID, log string, relic int) uint32 {
	t.Helper()
	r := rooms.Get(roomID).(*Room)
	res := sim.Run(&r.Static.Map, uint8(relic), log)
	urequire.True(t, res.Cleared, "simRoute: "+res.Reason)
	return res.RouteHash
}

// RoomCounts reads a room's clears and unique clearers live; unknown rooms
// read (0, 0).
func TestRoomCounts(cur realm, t *testing.T) {
	world1(t)
	c, u := RoomCounts("gno.land/r/alice/nowhere")
	uassert.Equal(t, 0, c)
	uassert.Equal(t, 0, u)
	c, u = RoomCounts(launchA)
	uassert.Equal(t, 0, c)
	uassert.Equal(t, 0, u)

	clearRun(cross(cur), alice, launchA, walk(1), 0)
	clearRun(cross(cur), alice, launchA, walk(1), 0)
	clearRun(cross(cur), bob, launchA, walk(1), 0)
	c, u = RoomCounts(launchA)
	uassert.Equal(t, 3, c)
	uassert.Equal(t, 2, u)
	c, u = RoomCounts(cellar)
	uassert.Equal(t, 0, c)
	uassert.Equal(t, 0, u)
}
