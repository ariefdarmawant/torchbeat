package torchbeat

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/p/tbdev/torchbeat/sim"
)

// Render gas probes. gno test cannot read gas from inside a test, so each probe
// is a pair: <Name>Seed builds the state, <Name>Render builds the same state and
// renders. Run them alone with
//
//	gno test -v -print-runtime-metrics -run 'TestGas' .
//
// and subtract: the difference is the Render cost. The budget for a room page
// is 500,000,000 gas (the query ceiling is 3B).

// worstGrid is a 20x14 room with 16 monsters: the hero paces row 1 over a plate
// that toggles 7 gates while slimes and brutes in four corridors chase him
// (pits keep them off row 1) and two gargoyles fire into the walls.
const worstGrid = `####################
#@......._........E#
#~~~~~~~~~~~~~~~~~~#
#s.b.s.b...........#
###|###|###|###|####
#.s.b.s.b..........#
#####|###|###|######
#...s.b.s.b........#
####################
#g.....s.b........g#
####################
#..................#
#..................#
####################`

const (
	worstProps = "0101" + "1010" + "0101" + "0100"
	worstID    = "gno.land/r/admin/gauntlet"
)

// worstLog paces row 1 six times and finishes on the exit at beat 240.
func worstLog() string {
	lap := strings.Repeat("2", 16) + strings.Repeat("4", 16)
	return "0" + strings.Repeat(lap, 6) + strings.Repeat("2", 16) + strings.Repeat("4", 15) + strings.Repeat("2", 16)
}

func seedWorst(t *testing.T) {
	reset()
	log := worstLog()
	urequire.Equal(t, sim.MaxBeats, len(log))
	mustPublish(t, pub{admin, worstID, "Gauntlet", "EXIT", worstGrid, worstProps, 1, 0, 0, log})
	r := rooms.Get(worstID).(*Room)
	urequire.Equal(t, uint16(240), r.Static.Par)
	enterBoard(worstID, Run{Owner: alice, Beats: 240, Log: log, Height: 1})
}

func TestGasWorstRoomSeed(t *testing.T) {
	seedWorst(t)
}

func TestGasWorstRoomRender(t *testing.T) {
	seedWorst(t)
	_ = Render("room/" + worstID)
}

// TestWorstRoomPage checks what the worst-room probe renders (kept apart: the
// test-side decoding costs far more gas than Render).
func TestWorstRoomPage(t *testing.T) {
	seedWorst(t)
	r := rooms.Get(worstID).(*Room)
	urequire.True(t, sim.Run(&r.Static.Map, 0, worstLog()).Cleared)
	page := Render("room/" + worstID)
	svg := svgIn(t, page, 0)
	uassert.True(t, strings.Contains(svg, `dur="39.36s"`), "246 beats at 0.16 s") // 240 + 6 hold
	mons := between(svg, `<g id="mons">`, `</g><g id="hero">`)
	uassert.Equal(t, 16, strings.Count(mons, "<use "))
	uassert.True(t, strings.Count(mons, "<animateTransform") >= 12, "walkers chase the hero")
	uassert.Equal(t, 7, strings.Count(svg, `attributeName="fill" calcMode="discrete"`), "every gate toggles")
	println("room page bytes:", len(page), "svg bytes:", len(svg))
}

// seedHome publishes 20 rooms in a row through the hub and has 6 players
// clear some of them.
func seedHome(cur realm, t *testing.T) {
	reset()
	for i := 0; i < 20; i++ {
		x := i/2 + 1
		if i%2 == 1 {
			x = -x
		}
		p := valid(admin, "gno.land/r/admin/r"+strconv.Itoa(i), x, 0, i%13+1)
		if i >= 13 {
			p.grid = room(1, i%13+1, true)
			p.chest = 1
		}
		mustPublish(t, p)
	}
	for i := 0; i < 6; i++ {
		u := testutils.TestAddress("explorer" + strconv.Itoa(i))
		clearRun(cross(cur), u, "gno.land/r/admin/r0", walk(1), 0)
		if i%2 == 0 {
			clearRun(cross(cur), u, "gno.land/r/admin/r1", "0"+walk(1), 0)
		}
	}
}

func TestGasHome20Seed(cur realm, t *testing.T) {
	seedHome(cross(cur), t)
}

func TestGasHome20Render(cur realm, t *testing.T) {
	seedHome(cross(cur), t)
	_ = Render("")
}

func TestHome20Page(cur realm, t *testing.T) {
	seedHome(cross(cur), t)
	home := Render("")
	cells := between(svgIn(t, home, 0), `<g id="rooms">`, "</g>")
	uassert.Equal(t, 20, strings.Count(cells, "<rect"))
	uassert.True(t, strings.Contains(home, "**6** explorers"), home)
	println("home page bytes:", len(home))
}

// hiddenGrid is a distinct clearable room for index i: 13 spike columns, with
// and without a chest, then a wall placed on row 3.
func hiddenGrid(i int) (string, int) {
	chest := (i/13)%2 == 1
	g := room(1, i%13+1, chest && i < 26)
	if i >= 26 {
		b := []byte(g)
		b[3*16+(i-25)] = '#'
		g = string(b)
	}
	if chest && i < 26 {
		return g, 1
	}
	return g, 0
}

// seedHidden publishes n rooms (at most 34) in two rows and hides them all.
func seedHidden(cur realm, t *testing.T, n int) {
	reset()
	for i := 0; i < n; i++ {
		x, y := i/2+1, 0
		if i%2 == 1 {
			x = -x
		}
		if i >= 32 {
			x, y = i-30, 1
		}
		p := valid(admin, "gno.land/r/admin/h"+strconv.Itoa(i), x, y, 1)
		p.grid, p.chest = hiddenGrid(i)
		mustPublish(t, p)
	}
	testing.SetRealm(testing.NewUserRealm(admin))
	for i := 0; i < n; i++ {
		SetHidden(cross(cur), "gno.land/r/admin/h"+strconv.Itoa(i), true)
	}
}

// Measured with the probe pairs at v1.8.0-rc.1: the home with 34 hidden rooms
// (32 listed) renders for 19,638,314 gas; the 20-room home for 9,789,190.
func TestGasHomeHidden34Seed(cur realm, t *testing.T) {
	seedHidden(cross(cur), t, 34)
}

func TestGasHomeHidden34Render(cur realm, t *testing.T) {
	seedHidden(cross(cur), t, 34)
	_ = Render("")
}
