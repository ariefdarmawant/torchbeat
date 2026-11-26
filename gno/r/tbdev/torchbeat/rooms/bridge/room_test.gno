package bridge

import (
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/p/tbdev/torchbeat/sim"
	torchbeat "gno.land/r/tbdev/torchbeat/v1"
)

// The proof clears the room in exactly par beats, flawless, and par meets the
// hub's minimum of 12. The chest constant matches the grid.
func TestProof(t *testing.T) {
	m, why := sim.Parse(grid, props, objective)
	urequire.Equal(t, "", why)
	urequire.Equal(t, "", sim.Validate(&m))
	r := sim.Run(&m, 0, proof)
	uassert.True(t, r.Cleared)
	uassert.Equal(t, "ok", r.Reason)
	uassert.Equal(t, uint16(29), r.Beats)
	uassert.True(t, r.Beats >= 12)
	uassert.Equal(t, uint8(0), r.Damage)
	uassert.Equal(t, uint8(2), r.Kills)
	uassert.Equal(t, chest != 0, m.HasChest)
}

// CheckRoom runs every Publish check up to the cell. The launch ring is
// reserved for the hub admin and CheckRoom has no caller, so a room that
// passes everything before the cell check reads exactly "cell". TestProof
// covers the checks after it (chest, proof, par).
func TestCheckRoom(t *testing.T) {
	uassert.Equal(t, "cell", torchbeat.CheckRoom(roomID, name, objective, grid, props, cellX, cellY, chest, proof))
}

// roomID is this realm's own package path: the hub's ID for the room.
func TestRoomID(cur realm, t *testing.T) {
	uassert.Equal(t, roomID, cur.PkgPath())
}

func TestClaimRefusesNonClearer(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm(testutils.TestAddress("alice")))
	uassert.AbortsWithMessage(t, cur, "not cleared", func() { Claim(cross(cur)) })
	uassert.Equal(t, 0, Badges())
}

func TestRender(t *testing.T) {
	page := Render("")
	uassert.True(t, strings.HasPrefix(page, "# The Crumbling Bridge\n\n"))
	uassert.True(t, strings.Contains(page, "**0** clears · **0** explorers · **0** badges claimed"))
	uassert.True(t, strings.Contains(page, "](/r/tbdev/torchbeat/v1:room/gno.land/r/tbdev/torchbeat/rooms/bridge)"))
	for _, l := range lore {
		uassert.True(t, strings.Contains(page, l))
	}
	uassert.True(t, strings.Contains(page, "10 clears"))
	uassert.False(t, strings.Contains(page, sealed[0].line))
}

// Sealed lore opens line by line at 10, 50 and 100 clears.
func TestSealedLore(t *testing.T) {
	cases := []struct {
		clears int
		open   int
		next   string
	}{{9, 0, "10 clears"}, {10, 1, "50 clears"}, {49, 1, "50 clears"}, {50, 2, "100 clears"}, {100, 3, ""}}
	for _, c := range cases {
		page := renderPage(c.clears, 1)
		for i, s := range sealed {
			uassert.Equal(t, i < c.open, strings.Contains(page, s.line))
		}
		if c.next != "" {
			uassert.True(t, strings.Contains(page, "opens at "+c.next))
		} else {
			uassert.False(t, strings.Contains(page, "opens at"))
		}
	}
	uassert.True(t, strings.Contains(renderPage(1, 1), "**1** clear · **1** explorer · **0** badges claimed"))
}

// The chest is reachable: this route (the solver's shortest that opens it)
// clears without damage.
func TestChestRoute(t *testing.T) {
	m, _ := sim.Parse(grid, props, objective)
	r := sim.Run(&m, 0, "022262222633348444483332622226")
	uassert.True(t, r.Cleared)
	uassert.True(t, r.Chest)
	uassert.Equal(t, uint16(30), r.Beats)
	uassert.Equal(t, uint8(0), r.Damage)
}
