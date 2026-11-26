package tavern

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
)

var alice = testutils.TestAddress("alice")

func TestPostRefusesNonClearer(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm(alice))
	uassert.AbortsWithMessage(t, cur, "explore first", func() { Post(cross(cur), "Hello, torchbearers!") })
	uassert.Equal(t, 0, count)
}

// The message is checked before the caller, so these refusals need no clear.
func TestPostRefusesBadMessage(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm(alice))
	bad := []string{"", strings.Repeat("a", 141), "<b>hi</b>", "two\nlines", "*bold*", "[x](y)", "café", "tab\there", "a_b"}
	for _, m := range bad {
		uassert.AbortsWithMessage(t, cur, "message", func() { Post(cross(cur), m) })
	}
	uassert.Equal(t, 0, count)
}

func TestValidMessage(t *testing.T) {
	ok := []string{"a", strings.Repeat("z", 140), "Leapt the pit, lost the slime. Again? Yes!", "it's - fine, 100 times."}
	for _, m := range ok {
		uassert.True(t, validMessage(m), m)
	}
}

// record keeps the newest 50 posts; Render lists them newest first with each
// poster's live stats from the hub and escapes the text.
func TestRecordAndRender(t *testing.T) {
	uassert.True(t, strings.Contains(Render(""), "No one has spoken yet."))
	for i := 0; i < 53; i++ {
		record(testutils.TestAddress("p"+strconv.Itoa(i)), "post "+strconv.Itoa(i))
	}
	uassert.Equal(t, maxPosts, count)
	page := Render("")
	uassert.False(t, strings.Contains(page, "No one has spoken yet."))
	uassert.False(t, strings.Contains(page, "post 2\n"))
	uassert.True(t, strings.Contains(page, "post 3\n"))
	uassert.True(t, strings.Index(page, "post 52\n") < strings.Index(page, "post 51\n"))
	uassert.Equal(t, maxPosts, strings.Count(page, "0 rooms cleared · renown 0"))
	short := testutils.TestAddress("p52").String()
	uassert.True(t, strings.Contains(page, short[:6]+"…"+short[len(short)-4:]))

	// A message starting with "-" would be a list item; it stays text.
	record(alice, "- not a list")
	uassert.False(t, strings.Contains(Render(""), "\n- not a list"))
}
