package torchbeat

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/p/tbdev/torchbeat/sim"
	"gno.land/r/sys/users"
)

const svgPrefix = "data:image/svg+xml;charset=utf-8,"

// unpct is a reference percent-decoder for the tests.
func unpct(t *testing.T, s string) string {
	t.Helper()
	var b []byte
	for i := 0; i < len(s); i++ {
		if s[i] != '%' {
			b = append(b, s[i])
			continue
		}
		urequire.True(t, i+2 < len(s), "truncated escape")
		n, err := strconv.ParseUint(s[i+1:i+3], 16, 8)
		urequire.NoError(t, err)
		b = append(b, byte(n))
		i += 2
	}
	return string(b)
}

// svgIn returns the decoded SVG of the n-th (0-based) data-URI image in md.
func svgIn(t *testing.T, md string, n int) string {
	t.Helper()
	parts := strings.Split(md, "]("+svgPrefix)
	urequire.True(t, len(parts) > n+1, "no image "+strconv.Itoa(n))
	s := parts[n+1]
	end := strings.IndexByte(s, ')')
	urequire.True(t, end > 0, "unterminated image")
	return unpct(t, s[:end])
}

// between returns the text of s between the first open and the next close.
func between(s, open, close string) string {
	i := strings.Index(s, open)
	if i < 0 {
		return ""
	}
	s = s[i+len(open):]
	j := strings.Index(s, close)
	if j < 0 {
		return ""
	}
	return s[:j]
}

const hostile = `"/><script>alert('x')</script><a b='&amp;#1%41`

// The writer's escape of hostile: XML entities for & < > " ', and '#' '%'
// pre-encoded for the data URI.
const hostileEsc = `&quot;/&gt;&lt;script&gt;alert(&apos;x&apos;)&lt;/script&gt;&lt;a b=&apos;&amp;amp;%231%2541`

func TestSVGWriterEscapes(t *testing.T) {
	var w svgW
	w.raw("<text")
	w.attr("fill", hostile)
	w.raw(">")
	w.text(hostile)
	w.raw("</text>")
	uassert.Equal(t, `<text fill="`+hostileEsc+`">`+hostileEsc+`</text>`, string(w.b))
	// Only the writer's own markup is left: one open tag, one close tag, one
	// quoted attribute, and no raw '#'.
	uassert.Equal(t, 2, strings.Count(string(w.b), "<"))
	uassert.Equal(t, 2, strings.Count(string(w.b), `"`))
	uassert.False(t, strings.Contains(string(w.b), "#"))

	w = svgW{}
	w.num("x", -16)
	w.num("y", 1234)
	w.num("z", 0)
	uassert.Equal(t, ` x="-16" y="1234" z="0"`, string(w.b))
}

func TestDataURIEncoding(t *testing.T) {
	odd := " (x) [y] \\ `z` {|}^\n\té"
	w := newSVG(16)
	w.raw(`<svg a="b"><text>`)
	w.text(hostile + odd)
	w.raw(`</text><rect fill="` + colHub + `"/></svg>`)
	u := dataURI(w.b)
	urequire.True(t, strings.HasPrefix(u, svgPrefix))
	body := u[len(svgPrefix):]
	for i := 0; i < len(body); i++ {
		c := body[i]
		// No space, quote, paren, backslash, '<', '&', '#' or control byte
		// survives: the URI cannot end the Markdown image, start an entity
		// or cut the data at a fragment.
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("-_.~/:;=,!*+?@$%[]", c) >= 0
		uassert.True(t, ok, "unsafe byte "+strconv.Quote(string(c)))
		if c == '%' {
			uassert.True(t, i+2 < len(body) && isHex(body[i+1]) && isHex(body[i+2]), "bad escape")
		}
	}
	want := `<svg a="b"><text>&quot;/&gt;&lt;script&gt;alert(&apos;x&apos;)&lt;/script&gt;&lt;a b=&apos;&amp;amp;#1%41` +
		odd + `</text><rect fill="#e8b04a"/></svg>`
	uassert.Equal(t, want, unpct(t, body))
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'A' && c <= 'F' || c >= 'a' && c <= 'f'
}

func TestMarkdownEscape(t *testing.T) {
	s := "x](javascript:alert(1)) *b* <i>\n# h | c"
	got := mdText(s)
	uassert.False(t, strings.Contains(got, "]("), got)
	uassert.False(t, strings.Contains(got, "\n"), got)
	uassert.True(t, strings.Contains(got, `\<i\>`), got)
	uassert.True(t, strings.Contains(got, `\*b\*`), got)
	cell := mdCell(s)
	uassert.False(t, strings.Contains(strings.ReplaceAll(cell, `\|`, ""), "|"), cell)
}

func TestShortAddr(t *testing.T) {
	uassert.Equal(t, "g1jg8m…sqf5", shortAddr("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"))
	uassert.Equal(t, "abc", shortAddr("abc"))
}

func TestRoutes(t *testing.T) {
	world1(t)
	home := Render("")
	uassert.True(t, strings.HasPrefix(home, "# Torchbeat\n"), home)
	uassert.True(t, strings.Contains(home, "A dungeon the gno.land community digs together."))
	uassert.True(t, strings.Contains(home, "]("+playURL+")"), "play link")

	room := Render("room/" + launchA)
	uassert.True(t, strings.HasPrefix(room, "# Launch Room\n"), room)
	uassert.True(t, strings.Contains(room, "]("+playURL+")"), "play link")
	// A query string is ignored.
	uassert.Equal(t, room, Render("room/"+launchA+"?tab=1"))

	player := Render("player/" + alice.String())
	uassert.True(t, strings.HasPrefix(player, "# Explorer "), player)
	uassert.True(t, strings.Contains(player, "]("+playURL+")"), "play link")

	for _, p := range []string{"nope", "room/", "room/gno.land/r/alice/nowhere", "player/", "player/g1nope", "room", "player"} {
		got := Render(p)
		uassert.True(t, strings.HasPrefix(got, "# Not found\n"), p+": "+got)
		uassert.True(t, strings.Contains(got, "]("+hubPath+")"), p+": home link")
	}
}

func TestHomeWorldMap(t *testing.T) {
	world1(t)
	mustPublish(t, valid(admin, launchB, -1, 0, 3))
	home := Render("")
	urequire.True(t, strings.Contains(home, "![")) // the map is an image
	svg := svgIn(t, home, 0)
	urequire.True(t, strings.HasPrefix(svg, "<svg "), svg)
	uassert.True(t, strings.HasSuffix(svg, "</svg>"))
	uassert.True(t, strings.Contains(svg, `<g id="hub">`), "hub cell")
	uassert.True(t, strings.Contains(svg, `fill="#e8b04a"`), "hub gold")
	cells := between(svg, `<g id="rooms">`, "</g>")
	uassert.Equal(t, 3, strings.Count(cells, "<rect"), cells)
	// The newest room (launch_b, published last) pulses.
	uassert.Equal(t, 1, strings.Count(svg, `<animate attributeName="opacity" values="1;0.55;1" dur="1.6s" repeatCount="indefinite"/>`))
	// Bounding box: x in [-1, 2] plus a 1-cell margin, y in [0, 0] plus margin:
	// 6 x 3 cells of 20 px.
	uassert.True(t, strings.Contains(svg, `viewBox="0 0 120 60"`), svg)
	uassert.True(t, strings.Contains(home, "**3** rooms"), home)
}

func TestHomeHiddenRoomHatched(cur realm, t *testing.T) {
	world1(t)
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), cellar, true)
	home := Render("")
	svg := svgIn(t, home, 0)
	cells := between(svg, `<g id="rooms">`, "</g>")
	uassert.Equal(t, 2, strings.Count(cells, "<rect"), cells)
	uassert.Equal(t, 1, strings.Count(cells, `fill="url(#hatch)"`), cells)
	// The newest visible room pulses; the hidden cellar is not among the newest rooms.
	newestList := between(home, "## Newest rooms\n", "\n## ")
	uassert.True(t, strings.Contains(newestList, "](/r/tbdev/torchbeat/v1:room/"+launchA+")"), newestList)
	uassert.False(t, strings.Contains(newestList, ":room/"+cellar+")"), newestList)
}

func TestHomeHiddenList(cur realm, t *testing.T) {
	world1(t)
	home := Render("")
	list := between(home, "## Hidden rooms\n", "\n## ")
	uassert.True(t, strings.Contains(list, "No room is hidden."), list)

	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), cellar, true)
	home = Render("")
	list = between(home, "## Hidden rooms\n", "\n## ")
	uassert.True(t, strings.Contains(list, "The admin has hidden **1** room."), list)
	uassert.True(t, strings.Contains(list, "\n- ["+mdText(cellar)+"](/r/tbdev/torchbeat/v1:room/gno.land/r/alice/cellar), hidden by the admin\n"), list)
	uassert.Equal(t, 1, strings.Count(list, "\n- "), list)

	// Shown again, it leaves the list.
	SetHidden(cross(cur), cellar, false)
	list = between(Render(""), "## Hidden rooms\n", "\n## ")
	uassert.True(t, strings.Contains(list, "No room is hidden."), list)
	uassert.False(t, strings.Contains(list, cellar), list)
	uassert.Equal(t, 0, hiddenRooms.Size())
}

func TestHomeHiddenListCapped(cur realm, t *testing.T) {
	seedHidden(cross(cur), t, 34)
	list := between(Render(""), "## Hidden rooms\n", "\n## ")
	uassert.True(t, strings.Contains(list, "The admin has hidden **34** rooms."), list)
	uassert.Equal(t, hiddenShown, strings.Count(list, "\n- "), list)
	uassert.True(t, strings.Contains(list, "and 2 more"), list)
}

func TestHomeShadesByClears(t *testing.T) {
	uassert.Equal(t, 0, shadeStep(0))
	uassert.Equal(t, 1, shadeStep(1))
	uassert.Equal(t, 1, shadeStep(9))
	uassert.Equal(t, 2, shadeStep(10))
	uassert.Equal(t, 2, shadeStep(49))
	uassert.Equal(t, 3, shadeStep(50))
}

func TestWorldMapBoundsCapped(t *testing.T) {
	reset()
	// A room at the edge: the margin never leaves [-16, 16].
	rooms.Set("gno.land/r/admin/edge", &Room{ID: "gno.land/r/admin/edge", Name: "Edge", Author: admin, Static: &RoomStatic{}, X: 16, Y: -16})
	rooms.Set("gno.land/r/admin/far", &Room{ID: "gno.land/r/admin/far", Name: "Far", Author: admin, Static: &RoomStatic{}, X: -16, Y: 16})
	svg := string(worldSVG(false, nil))
	uassert.True(t, strings.Contains(svg, `viewBox="0 0 660 660"`), svg[:120])
}

func TestTopExplorersOrder(cur realm, t *testing.T) {
	world1(t)
	mustPublish(t, valid(admin, launchB, -1, 0, 3))
	uassert.Equal(t, 0, explorers.Size())

	clearRun(cross(cur), bob, launchA, "0"+walk(1), 0)   // bob: 1 room, 2 stars
	clearRun(cross(cur), carol, launchA, walk(1), 0)     // carol: 1 room, 3 stars
	clearRun(cross(cur), alice, launchA, "0"+walk(1), 0) // alice: 1 room, 2 stars
	clearRun(cross(cur), alice, launchB, walk(1), 0)     // alice: 2 rooms, 5 stars
	uassert.Equal(t, 3, explorers.Size())

	top := topExplorers(10)
	urequire.Equal(t, 3, len(top))
	uassert.Equal(t, alice.String(), top[0].addr)
	uassert.Equal(t, 2, top[0].cleared)
	uassert.Equal(t, 5, top[0].stars)
	uassert.Equal(t, carol.String(), top[1].addr)
	uassert.Equal(t, bob.String(), top[2].addr)

	// bob improves to 3 stars on the same room: his old key is replaced, and
	// the tie with carol (1 room, 3 stars) falls back to address order.
	clearRun(cross(cur), bob, launchA, walk(1), 0)
	uassert.Equal(t, 3, explorers.Size())
	top = topExplorers(2)
	urequire.Equal(t, 2, len(top))
	uassert.Equal(t, alice.String(), top[0].addr)
	first, second := bob.String(), carol.String()
	if second < first {
		first, second = second, first
	}
	uassert.Equal(t, first, top[1].addr)
	uassert.Equal(t, 3, top[1].stars)

	home := Render("")
	uassert.True(t, strings.Contains(home, "**3** explorers"), home)
	uassert.True(t, strings.Contains(home, "**5** clears"), home)
	uassert.True(t, strings.Contains(home, "| 1 | ["+shortAddr(alice.String())+"]("+hubPath+":player/"+alice.String()+") | 2 | 5 |"), home)
}

func TestExplorerKey(t *testing.T) {
	uassert.Equal(t, "99979994"+alice.String(), explorerKey(alice.String(), 2, 5))
	uassert.Equal(t, "", explorerKey(alice.String(), 0, 0))
	// Out-of-range counts clamp instead of breaking the fixed width.
	uassert.Equal(t, "00000000"+alice.String(), explorerKey(alice.String(), 20000, 20000))
}

func TestNewestRooms(cur realm, t *testing.T) {
	reset()
	ids := []string{launchA, launchB, "gno.land/r/admin/c", "gno.land/r/admin/d", "gno.land/r/admin/e", "gno.land/r/admin/f"}
	cells := [][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {2, 0}, {3, 0}}
	for i, id := range ids {
		mustPublish(t, valid(admin, id, cells[i][0], cells[i][1], i+1))
	}
	got := newestRooms(5)
	urequire.Equal(t, 5, len(got))
	for i := 0; i < 5; i++ {
		uassert.Equal(t, ids[5-i], got[i].ID)
	}
	// A hidden room drops out; the list still fills from older rooms.
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), ids[5], true)
	got = newestRooms(5)
	urequire.Equal(t, 5, len(got))
	uassert.Equal(t, ids[4], got[0].ID)
	uassert.Equal(t, ids[0], got[4].ID)

	home := Render("")
	list := between(home, "## Newest rooms\n", "\n## ")
	uassert.Equal(t, 5, strings.Count(list, "\n- "), list)
	uassert.True(t, strings.Index(list, ":room/"+ids[4]+")") < strings.Index(list, ":room/"+ids[3]+")"), list)
}

func TestRoomPage(cur realm, t *testing.T) {
	world1(t)
	clearRun(cross(cur), alice, launchA, walk(1), 0)
	page := Render("room/" + launchA)

	uassert.True(t, strings.Contains(page, "["+shortAddr(admin.String())+"]("+hubPath+":player/"+admin.String()+")"), "author link")
	uassert.True(t, strings.Contains(page, "par **12**"), page)
	uassert.True(t, strings.Contains(page, "**1** clears"), page)
	uassert.True(t, strings.Contains(page, "**1** explorers"), page)
	uassert.True(t, strings.Contains(page, "cell (1, 0)"), page)
	uassert.True(t, strings.Contains(page, "reach the exit"), page)
	uassert.True(t, strings.Contains(page, "]("+playURL+"/#/dare/"+launchA+"/0/"+walk(1)+")"), "dare link")
	uassert.True(t, strings.Contains(page, "| 1 | ["+shortAddr(alice.String())+"]("+hubPath+":player/"+alice.String()+") | 12 | 0 | `"), page)
	uassert.True(t, strings.Contains(page, "["+mdText(launchA)+"](/r/admin/launch_a)"), "room realm link")

	svg := svgIn(t, page, 0)
	uassert.True(t, strings.Contains(svg, `<animate attributeName="x" calcMode="linear"`), svg)
	uassert.True(t, strings.Contains(svg, `<animate attributeName="y" calcMode="linear"`), svg)
	uassert.True(t, strings.Contains(svg, `repeatCount="indefinite"`))
	// 12 beats plus a 6-beat hold at 0.16 s per beat.
	uassert.True(t, strings.Contains(svg, `dur="2.88s"`), svg)
	uassert.True(t, strings.Contains(svg, "<title>Launch Room</title>"))
}

func TestRoomPageNoBoard(t *testing.T) {
	world1(t)
	page := Render("room/" + launchA)
	uassert.False(t, strings.Contains(page, "/#/dare/"), page)
	uassert.True(t, strings.Contains(page, "No clears yet"), page)
	svg := svgIn(t, page, 0)
	uassert.False(t, strings.Contains(svg, "<animate"), "no ghost without a run")
}

func TestRoomPageHidden(cur realm, t *testing.T) {
	world1(t)
	testing.SetRealm(testing.NewUserRealm(admin))
	SetHidden(cross(cur), launchA, true)
	page := Render("room/" + launchA)
	uassert.True(t, strings.HasPrefix(page, "# Hidden room\n"), page)
	uassert.False(t, strings.Contains(page, "Launch Room"), page)
	uassert.False(t, strings.Contains(page, svgPrefix), page)
}

// ghostGrid: the hero walks east 12 tiles on row 1. Row 2 is pits, so the
// slime on row 3 chases him along it without ever reaching him; the slime on
// row 5 is walled in and never moves.
const ghostGrid = `###############
#@...........E#
#~~~~~~~~~~~~~#
#s............#
###############
#s#...........#
###############`

func ghostRoom(t *testing.T, id, grid, props, log string) *Room {
	t.Helper()
	m, why := sim.Parse(grid, props, "EXIT")
	urequire.Equal(t, "", why)
	res := sim.Run(&m, 0, log)
	urequire.True(t, res.Cleared, "ghost run: "+res.Reason)
	return &Room{ID: id, Name: "Ghost", Author: admin, Static: &RoomStatic{Map: m, Objective: "EXIT", Par: res.Beats}}
}

func TestGhostMonsterKeyframes(t *testing.T) {
	log := strings.Repeat("2", 12)
	r := ghostRoom(t, launchA, ghostGrid, "00", log)
	svg := string(roomSVG(r, &Run{Owner: alice, Beats: 12, Log: log}))

	mons := between(svg, `<g id="mons">`, `</g><g id="hero">`)
	uses := strings.Split(mons, "<use ")
	urequire.Equal(t, 3, len(uses), mons) // "" + two monsters
	chaser, walled := uses[1], uses[2]
	uassert.True(t, strings.Contains(chaser, `<animateTransform attributeName="transform" type="translate" calcMode="linear"`), chaser)
	uassert.False(t, strings.Contains(walled, "<animate"), walled)
	// The chaser moves on beats 1, 3, 5...: it slides during each move's beat
	// and holds in between (18 beats with the hold, so beat b is b/18).
	uassert.True(t, strings.Contains(chaser, `keyTimes="0;0.0555;0.1111;0.1666;`), chaser)
	uassert.True(t, strings.Contains(chaser, `values="16,48;32,48;32,48;48,48;`), chaser)
	uassert.True(t, strings.Contains(chaser, `;0.6111;1" values="`), chaser)

	// The hero gets one keyframe per beat plus the end of the hold.
	hero := between(svg, `<g id="hero">`, "</g>")
	xs := between(hero, `<animate attributeName="x" calcMode="linear" keyTimes="`, `"`)
	uassert.Equal(t, 14, len(strings.Split(xs, ";")), xs)
	vals := between(hero, `attributeName="x" calcMode="linear" keyTimes="`+xs+`" values="`, `"`)
	parts := strings.Split(vals, ";")
	urequire.Equal(t, 14, len(parts), vals)
	uassert.Equal(t, "19", parts[0])   // tile 1 * 16 + 3
	uassert.Equal(t, "211", parts[12]) // tile 13
	uassert.Equal(t, "211", parts[13]) // held
}

// pitGrid: the hero dashes east and shoves the slime into the pit, then walks
// around it to the exit.
const pitGrid = `###############
#@s~.........E#
#.............#
#.............#
#.............#
#.............#
###############`

func TestGhostMonsterDies(t *testing.T) {
	log := "6" + "3" + strings.Repeat("2", 10) + "1" + "2"
	r := ghostRoom(t, launchA, pitGrid, "0", log)
	svg := string(roomSVG(r, &Run{Owner: alice, Beats: 14, Log: log}))
	mons := between(svg, `<g id="mons">`, `</g><g id="hero">`)
	uassert.True(t, strings.Contains(mons, `<animate attributeName="opacity" calcMode="linear"`), mons)
	uassert.True(t, strings.Contains(mons, `values="1;1;0;0"`), mons)
}

func TestGhostUsesRunRelic(cur realm, t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.grid = room(1, 1, true)
	p.chest = 1
	mustPublish(t, p)
	clearRun(cross(cur), alice, launchA, chestRun, 0)
	mustPublish(t, valid(admin, launchB, 2, 0, 2))
	clearRun(cross(cur), alice, launchB, walk(1), 1)
	b := boardOf(launchB)
	urequire.Equal(t, 1, len(b))
	uassert.Equal(t, uint8(1), b[0].Relic)
	uassert.True(t, strings.HasSuffix(Board(launchB), `,"relic":1}]`), Board(launchB))
	page := Render("room/" + launchB)
	uassert.True(t, strings.Contains(page, "with Featherboots"))
	// The race link carries the relic, so the dare replays the same run.
	uassert.True(t, strings.Contains(page, "]("+playURL+"/#/dare/"+launchB+"/1/"+walk(1)+")"), page)
}

func TestPlayerPage(cur realm, t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.grid = room(1, 1, true)
	p.chest = 1
	mustPublish(t, p)
	mustPublish(t, valid(alice, cellar, 2, 0, 2))
	clearRun(cross(cur), bob, launchA, chestRun, 0)
	clearRun(cross(cur), bob, cellar, "0"+walk(1), 0)

	page := Render("player/" + bob.String())
	uassert.True(t, strings.HasPrefix(page, "# Explorer "+shortAddr(bob.String())+"\n"), page)
	uassert.True(t, strings.Contains(page, "**2** rooms cleared"), page)
	uassert.True(t, strings.Contains(page, "Featherboots"), page)
	uassert.False(t, strings.Contains(page, "Ironheart"), page)
	uassert.True(t, strings.Contains(page, "| [Launch Room]("+hubPath+":room/"+launchA+") | 16 | 0 |"), page)
	uassert.True(t, strings.Contains(page, "| [Launch Room]("+hubPath+":room/"+cellar+") | 13 | 0 |"), page)

	svg := svgIn(t, page, 0)
	cells := between(svg, `<g id="rooms">`, "</g>")
	uassert.Equal(t, 2, strings.Count(cells, `fill="#5fbf77"`), cells)

	// An uppercase address is the same bech32 address: it renders the
	// canonical lowercase page.
	uassert.Equal(t, page, Render("player/"+strings.ToUpper(bob.String())))

	// The author's page shows renown; a stranger's page is empty, not missing.
	uassert.True(t, strings.Contains(Render("player/"+alice.String()), "**1** renown"))
	nobody := Render("player/" + testutils.TestAddress("nobody").String())
	uassert.True(t, strings.Contains(nobody, "No clears yet"), nobody)
}

// erin is the one test address with an r/sys/users name. Registering cannot
// be undone, so no other test renders erin.
var erin = testutils.TestAddress("erin")

const erinHall = "gno.land/r/erin/hall"

// registerErin names erin "erin_b" (the users init realm is a controller on
// the dev chain). It is a crossing function: SetRealm only holds in one.
func registerErin(cur realm, t *testing.T) {
	if users.ResolveAddress(erin) != nil {
		return
	}
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/sys/users/init"))
	urequire.NoError(t, users.RegisterUser(cross(cur), "erin_b", erin))
}

// Wherever Render shows an author or a player, a registered name shows as
// @name (escaped), still linking to the player page by address; an address
// without a name shows shortened.
func TestRenderUsernames(cur realm, t *testing.T) {
	registerErin(cross(cur), t)
	world1(t)
	mustPublish(t, valid(erin, erinHall, 3, 0, 3)) // next to the cellar
	erinLink := `[@erin\_b](` + hubPath + ":player/" + erin.String() + ")"
	adminLink := "[" + shortAddr(admin.String()) + "](" + hubPath + ":player/" + admin.String() + ")"
	clearRun(cross(cur), erin, launchA, walk(1), 0)

	home := Render("")
	uassert.True(t, strings.Contains(home, "| 1 | "+erinLink+" | 1 | 3 |"), "top explorers: "+home)
	uassert.True(t, strings.Contains(home, " by "+erinLink+" at (3, 0)"), "newest rooms: "+home)
	uassert.True(t, strings.Contains(home, " by "+adminLink+" at (1, 0)"), "unnamed author: "+home)

	launch := Render("room/" + launchA)
	uassert.True(t, strings.Contains(launch, "By "+adminLink+" · "), launch)
	uassert.True(t, strings.Contains(launch, " beats by "+erinLink+".*"), "caption: "+launch)
	uassert.True(t, strings.Contains(launch, "| 1 | "+erinLink+" | 12 | 0 | `"), "board: "+launch)

	hall := Render("room/" + erinHall)
	uassert.True(t, strings.Contains(hall, "By "+erinLink+" · "), hall)

	page := Render("player/" + erin.String())
	uassert.True(t, strings.HasPrefix(page, "# Explorer @erin\\_b\n"), page)
	uassert.True(t, strings.Contains(page, "\n"+erin.String()+"\n"), "full address: "+page)
	uassert.True(t, strings.HasPrefix(Render("player/"+admin.String()), "# Explorer "+shortAddr(admin.String())+"\n"))
}
