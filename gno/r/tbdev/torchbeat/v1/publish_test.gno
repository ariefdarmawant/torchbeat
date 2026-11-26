package torchbeat

import (
	"chain/runtime"
	"strings"
	"testing"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/ownable/v0"
	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/r/sys/names"
)

var (
	admin = testutils.TestAddress("admin")
	alice = testutils.TestAddress("alice")
)

const (
	launchA = "gno.land/r/admin/launch_a"
	launchB = "gno.land/r/admin/launch_b"
	cellar  = "gno.land/r/alice/cellar"
)

// reset empties the world and all play state and makes admin the hub owner. The test harness runs
// init with an empty deployer address, so tests set the owner themselves.
func reset() {
	rooms = avl.NewTree()
	world = avl.NewTree()
	canons = avl.NewTree()
	owner = ownable.NewWithAddress(admin)
	commits = avl.NewTree()
	players = avl.NewTree()
	progress = avl.NewTree()
	boards = avl.NewTree()
}

// room returns a 15x7 EXIT room: hero at (sx, 1), exit at (13, 1), a spike at
// (spike, 5) (none for spike 0) and, if chest, a chest at (7, 3). Each spike
// column gives a distinct canonical hash; walk(sx) clears it in 13-sx beats.
func room(sx, spike int, chest bool) string {
	var b strings.Builder
	for y := 0; y < 7; y++ {
		if y > 0 {
			b.WriteByte('\n')
		}
		for x := 0; x < 15; x++ {
			c := byte('.')
			switch {
			case x == 0 || x == 14 || y == 0 || y == 6:
				c = '#'
			case y == 1 && x == sx:
				c = '@'
			case y == 1 && x == 13:
				c = 'E'
			case y == 5 && x == spike:
				c = '^'
			case y == 3 && x == 7 && chest:
				c = 'C'
			}
			b.WriteByte(c)
		}
	}
	return b.String()
}

func walk(sx int) string { return strings.Repeat("2", 13-sx) }

// pub is one set of Publish arguments plus the author Publish would derive.
type pub struct {
	author                           address
	id, name, objective, grid, props string
	x, y, chest                      int
	proof                            string
}

// valid is a publishable room for author at (x, y) using spike column spike.
func valid(author address, id string, x, y, spike int) pub {
	return pub{author, id, "Launch Room", "EXIT", room(1, spike, false), "", x, y, 0, walk(1)}
}

func (p pub) publish() string {
	return publish(p.author, p.id, p.name, p.objective, p.grid, p.props, p.x, p.y, p.chest, p.proof)
}

func (p pub) checkRoom() string {
	return CheckRoom(p.id, p.name, p.objective, p.grid, p.props, p.x, p.y, p.chest, p.proof)
}

func mustPublish(t *testing.T, p pub) {
	t.Helper()
	if why := p.publish(); why != "" {
		t.Fatalf("publish %s: %q", p.id, why)
	}
}

func TestPublishOpensRoom(t *testing.T) {
	reset()
	urequire.Equal(t, "[]", World())
	mustPublish(t, valid(admin, launchA, 1, 0, 1))

	uassert.Equal(t, `[{"id":"gno.land/r/admin/launch_a","name":"Launch Room","x":1,"y":0,"clears":0,"hidden":false}]`, World())
	want := `{"grid":"` + strings.ReplaceAll(room(1, 1, false), "\n", `\u000a`) +
		`","props":"","objective":"EXIT","par":12,"author":"` + admin.String() +
		`","x":1,"y":0,"clears":0,"uniques":0,"chest":0}`
	uassert.Equal(t, want, RoomData(launchA))
	uassert.Equal(t, "{}", RoomData("gno.land/r/alice/nowhere"))

	r := rooms.Get(launchA).(*Room)
	uassert.Equal(t, launchA, r.ID)
	uassert.Equal(t, admin, r.Author)
	uassert.Equal(t, runtime.ChainHeight(), r.Opened)
	uassert.Equal(t, uint16(12), r.Static.Par)
	uassert.Equal(t, walk(1), r.Static.Proof)
	uassert.Equal(t, launchA, world.Get("1,0").(string))
}

func TestWorldSortedByID(t *testing.T) {
	reset()
	mustPublish(t, valid(admin, launchB, 1, 0, 1))
	mustPublish(t, valid(admin, launchA, -1, 0, 2))
	uassert.Equal(t, `[{"id":"gno.land/r/admin/launch_a","name":"Launch Room","x":-1,"y":0,"clears":0,"hidden":false},`+
		`{"id":"gno.land/r/admin/launch_b","name":"Launch Room","x":1,"y":0,"clears":0,"hidden":false}]`, World())
}

func TestChestAndPar(t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	p.grid = room(1, 1, true)
	p.chest = 2
	mustPublish(t, p)
	uassert.True(t, strings.HasSuffix(RoomData(launchA), `"chest":2}`))

	// Par is the proof's beat count: a wait, then the 12-step walk.
	p = valid(admin, launchB, -1, 0, 2)
	p.proof = "0" + walk(1)
	mustPublish(t, p)
	uassert.Equal(t, uint16(13), rooms.Get(launchB).(*Room).Static.Par)
}

// fixture: admin's launch room at (1,0); alice's next room at (2,0) is valid.
func fixture(t *testing.T) pub {
	reset()
	mustPublish(t, valid(admin, launchA, 1, 0, 1))
	return valid(alice, cellar, 2, 0, 2)
}

type reasonCase struct {
	desc string
	edit func(p *pub)
	want string
}

var reasonCases = []reasonCase{
	{"ok", func(p *pub) {}, ""},
	{"not a realm path", func(p *pub) { p.id = "gno.land/p/alice/cellar" }, "namespace"},
	{"no package under namespace", func(p *pub) { p.id = "gno.land/r/alice" }, "namespace"},
	{"empty namespace", func(p *pub) { p.id = "gno.land/r//cellar" }, "namespace"},
	{"dup", func(p *pub) { p.id = launchA }, "dup"},
	{"name short", func(p *pub) { p.name = "ab" }, "name"},
	{"name long", func(p *pub) { p.name = strings.Repeat("a", 25) }, "name"},
	{"name empty", func(p *pub) { p.name = "" }, "name"},
	{"name leading space", func(p *pub) { p.name = " abc" }, "name"},
	{"name trailing space", func(p *pub) { p.name = "abc " }, "name"},
	{"name lt", func(p *pub) { p.name = "a<b" }, "name"},
	{"name quote", func(p *pub) { p.name = `a"b` }, "name"},
	{"name apostrophe", func(p *pub) { p.name = "a'b" }, "name"},
	{"name newline", func(p *pub) { p.name = "a\nb" }, "name"},
	{"name underscore", func(p *pub) { p.name = "a_b" }, "name"},
	{"name non-ascii", func(p *pub) { p.name = "café" }, "name"},
	{"name min", func(p *pub) { p.name = "a-9" }, ""},
	{"name max", func(p *pub) { p.name = "Zz 09-" + strings.Repeat("x", 18) }, ""},
	{"objective lower", func(p *pub) { p.objective = "exit" }, "objective"},
	{"objective unknown", func(p *pub) { p.objective = "KILL" }, "objective"},
	{"slay ok", func(p *pub) { p.objective = "SLAY" }, ""},
	{"ragged", func(p *pub) { p.grid = p.grid + "#" }, "ragged"},
	{"glyph", func(p *pub) { p.grid = strings.Replace(p.grid, "^", "X", 1) }, "glyph"},
	{"props", func(p *pub) { p.props = "0" }, "props"},
	{"dull", func(p *pub) { p.grid = room(1, 0, false) }, "dull"},
	{"start", func(p *pub) { p.grid = strings.Replace(p.grid, "@", ".", 1) }, "start"},
	{"cell hub", func(p *pub) { p.x, p.y = 0, 0 }, "cell"},
	{"cell taken", func(p *pub) { p.x, p.y = 1, 0 }, "cell"},
	{"cell not adjacent", func(p *pub) { p.x, p.y = 3, 0 }, "cell"},
	{"cell diagonal only", func(p *pub) { p.x, p.y = 2, 1 }, "cell"},
	{"cell x too far", func(p *pub) { p.x = 17 }, "cell"},
	{"cell y too far", func(p *pub) { p.y = -17 }, "cell"},
	{"cell int8 wrap", func(p *pub) { p.x = 258 }, "cell"},
	{"cell huge", func(p *pub) { p.x, p.y = 1<<40, -(1 << 40) }, "cell"},
	{"ring adjacent to hub", func(p *pub) { p.x, p.y = 0, 1 }, "cell"},
	{"ring diagonal next to a room", func(p *pub) { p.x, p.y = 1, 1 }, "cell"},
	{"canon", func(p *pub) { p.grid = room(1, 1, false) }, "canon"},
	{"canon ignores line endings", func(p *pub) { p.grid = strings.ReplaceAll(room(1, 1, false), "\n", "\r\n") }, "canon"},
	{"chest missing relic", func(p *pub) { p.grid = room(1, 2, true) }, "chest"},
	{"chest relic 3", func(p *pub) { p.grid, p.chest = room(1, 2, true), 3 }, "chest"},
	{"chest relic negative", func(p *pub) { p.grid, p.chest = room(1, 2, true), -1 }, "chest"},
	{"chest relic 1", func(p *pub) { p.grid, p.chest = room(1, 2, true), 1 }, ""},
	{"no chest, relic given", func(p *pub) { p.chest = 1 }, "chest"},
	{"proof empty", func(p *pub) { p.proof = "" }, "proof"},
	{"proof dies short", func(p *pub) { p.proof = "1" }, "proof"},
	{"proof trailing", func(p *pub) { p.proof = walk(1) + "0" }, "proof"},
	{"proof bad char", func(p *pub) { p.proof = "x" + walk(2) }, "proof"},
	{"par 11", func(p *pub) { p.grid, p.proof = room(2, 2, false), walk(2) }, "par"},
	// Order: the earlier check wins.
	{"dup before name", func(p *pub) { p.id, p.name = launchA, "" }, "dup"},
	{"name before objective", func(p *pub) { p.name, p.objective = "", "KILL" }, "name"},
	{"parse before cell", func(p *pub) { p.props, p.x = "0", 0 }, "props"},
	{"cell before canon", func(p *pub) { p.grid, p.x = room(1, 1, false), 0 }, "cell"},
	{"canon before chest", func(p *pub) { p.grid, p.chest = room(1, 1, false), 1 }, "canon"},
	{"chest before proof", func(p *pub) { p.chest, p.proof = 1, "" }, "chest"},
	{"proof before par", func(p *pub) { p.grid, p.proof = room(2, 2, false), "1" }, "proof"},
}

func TestReasonCodes(t *testing.T) {
	for _, c := range reasonCases {
		p := fixture(t)
		c.edit(&p)
		size := rooms.Size()
		got := p.publish()
		if got != c.want {
			t.Errorf("%s: publish got %q want %q", c.desc, got, c.want)
		}
		grew := rooms.Size() - size
		if (c.want == "") != (grew == 1) {
			t.Errorf("%s: rooms grew by %d", c.desc, grew)
		}
	}
}

// CheckRoom gives the code Publish gives, for any author other than the hub
// owner, and never writes.
func TestCheckRoomParity(t *testing.T) {
	for _, c := range reasonCases {
		p := fixture(t)
		c.edit(&p)
		before := World()
		got := p.checkRoom()
		if got != c.want {
			t.Errorf("%s: CheckRoom got %q want %q", c.desc, got, c.want)
		}
		if World() != before || rooms.Size() != 1 || world.Size() != 1 || canons.Size() != 1 {
			t.Errorf("%s: CheckRoom wrote state", c.desc)
		}
	}
}

// A CheckRoom caller is anonymous, so the launch ring always reads "cell".
func TestCheckRoomRingIsReserved(t *testing.T) {
	reset()
	p := valid(admin, launchA, 1, 0, 1)
	uassert.Equal(t, "cell", p.checkRoom())
	uassert.Equal(t, "", p.publish())
}

func TestLaunchRing(t *testing.T) {
	reset()
	uassert.Equal(t, "cell", valid(alice, cellar, 1, 0, 1).publish())
	uassert.Equal(t, "", valid(admin, launchA, 1, 0, 1).publish())
	uassert.Equal(t, "cell", valid(alice, cellar, 1, 1, 2).publish())
	uassert.Equal(t, "", valid(admin, launchB, 1, 1, 2).publish())
	uassert.Equal(t, "", valid(alice, cellar, 2, 1, 3).publish())
}

func TestBoundsEdge(t *testing.T) {
	reset()
	world.Set("15,0", "x")
	world.Set("16,0", "y")
	uassert.Equal(t, "cell", valid(alice, cellar, 17, 0, 1).checkRoom())
	uassert.Equal(t, "", valid(alice, cellar, 16, 1, 1).checkRoom())
	uassert.Equal(t, "", valid(alice, cellar, 16, -1, 1).checkRoom())
	world.Set("-16,-15", "z")
	uassert.Equal(t, "", valid(alice, cellar, -16, -16, 1).checkRoom())
	uassert.Equal(t, "cell", valid(alice, cellar, -17, -15, 1).checkRoom())
}

func TestPublishRejectsNonRealmCallers(cur realm, t *testing.T) {
	reset()
	// func() callbacks keep this frame's cur: a func(realm) callback would be
	// crossed into this realm first, making the hub its own caller.
	call := func() {
		p := valid(admin, "", 1, 0, 1)
		Publish(cross(cur), p.name, p.objective, p.grid, p.props, p.x, p.y, p.chest, p.proof)
	}
	// A user calling the hub directly.
	testing.SetRealm(testing.NewUserRealm(admin))
	uassert.AbortsWithMessage(t, cur, "caller", call)
	// A realm whose own caller is not a user call (here: this test package).
	testing.SetRealm(testing.NewCodeRealm(launchA))
	uassert.AbortsWithMessage(t, cur, "caller", call)
	uassert.Equal(t, "[]", World())
}

func TestSetHidden(cur realm, t *testing.T) {
	reset()
	mustPublish(t, valid(admin, launchA, 1, 0, 1))

	testing.SetRealm(testing.NewUserRealm(alice))
	uassert.AbortsWithMessage(t, cur, ownable.ErrUnauthorized.Error(), func() { SetHidden(cross(cur), launchA, true) })

	testing.SetRealm(testing.NewUserRealm(admin))
	uassert.AbortsWithMessage(t, cur, "unknown", func() { SetHidden(cross(cur), cellar, true) })
	SetHidden(cross(cur), launchA, true)
	uassert.Equal(t, `[{"id":"gno.land/r/admin/launch_a","name":"Launch Room","x":1,"y":0,"clears":0,"hidden":true}]`, World())

	// A hidden room keeps its cell and still counts for adjacency.
	uassert.Equal(t, "cell", valid(admin, launchB, 1, 0, 2).publish())
	uassert.Equal(t, "", valid(alice, cellar, 2, 0, 2).publish())

	SetHidden(cross(cur), launchA, false)
	uassert.True(t, strings.Contains(World(), `"id":"gno.land/r/admin/launch_a","name":"Launch Room","x":1,"y":0,"clears":0,"hidden":false`))
}

func TestTransferAdmin(cur realm, t *testing.T) {
	reset()
	testing.SetRealm(testing.NewUserRealm(alice))
	uassert.AbortsWithMessage(t, cur, ownable.ErrUnauthorized.Error(), func() { TransferAdmin(cross(cur), alice) })

	testing.SetRealm(testing.NewUserRealm(admin))
	TransferAdmin(cross(cur), alice)
	uassert.Equal(t, alice, owner.Owner())
	uassert.AbortsWithMessage(t, cur, ownable.ErrUnauthorized.Error(), func() { SetHidden(cross(cur), launchA, true) })

	// The launch ring follows the owner.
	uassert.Equal(t, "cell", valid(admin, launchA, 1, 0, 1).publish())
	uassert.Equal(t, "", valid(alice, cellar, 1, 0, 1).publish())
	testing.SetRealm(testing.NewUserRealm(alice))
	SetHidden(cross(cur), cellar, true)
	uassert.True(t, strings.Contains(World(), `"hidden":true`))
}

func TestJSONEscaping(t *testing.T) {
	got := string(appendQuoted(nil, "a\"b\\c\nd\x01\x1f<>&é"))
	uassert.Equal(t, `"a\"b\\c\u000ad\u0001\u001f<>&`+"é"+`"`, got)
}

// Runs last: enabling r/sys/names cannot be undone.
func TestZNamespace(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm("g1skl80cuz8zq3lul9pgz5pc35l2pfzgxgfpsqkx")) // r/sys/names admin
	names.Enable(cross(cur))
	urequire.True(t, names.IsEnabled())

	reset()
	world.Set("1,0", "launch") // admin's namespace is unregistered now
	p := valid(alice, cellar, 2, 0, 2)
	uassert.Equal(t, "namespace", p.publish())
	// CheckRoom has no caller, so it cannot check the namespace.
	uassert.Equal(t, "", p.checkRoom())
	// A personal-address namespace authorizes its address.
	p.id = "gno.land/r/" + alice.String() + "/cellar"
	uassert.Equal(t, "", p.publish())
	// Namespace comes before dup.
	p.author = admin
	uassert.Equal(t, "namespace", p.publish())
}
