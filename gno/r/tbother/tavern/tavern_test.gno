package tavern

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
)

var alice = testutils.TestAddress("alice")

func TestPostRefusesNonClearer(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm(alice))
	uassert.AbortsWithMessage(t, cur, "explore first", func() { Post(cross(cur), "Hello, torchbearers!") })
	uassert.Equal(t, 0, newest)
}

// The message is checked before the caller, so these refusals need no clear.
func TestPostRefusesBadMessage(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm(alice))
	bad := []string{"", strings.Repeat("a", 141), "<b>hi</b>", "two\nlines", "*bold*", "[x](y)", "café", "tab\there", "a_b"}
	for _, m := range bad {
		uassert.AbortsWithMessage(t, cur, "message", func() { Post(cross(cur), m) })
	}
	uassert.Equal(t, 0, newest)
}

func TestValidMessage(t *testing.T) {
	ok := []string{"a", strings.Repeat("z", 140), "Leapt the pit, lost the slime. Again? Yes!", "it's - fine, 100 times."}
	for _, m := range ok {
		uassert.True(t, validMessage(m), m)
	}
}

func reset() {
	ring = [maxPosts]post{}
	newest = 0
	lastPost = avl.Tree{}
}

func addr(i int) address { return testutils.TestAddress("p" + strconv.Itoa(i)) }

// record keeps the newest 50 posts; Render lists them newest first and
// escapes the text.
func TestRecordAndRender(t *testing.T) {
	reset()
	uassert.True(t, strings.Contains(Render(""), "No one has spoken yet."))
	for i := 0; i < 53; i++ {
		record(addr(i), "post "+strconv.Itoa(i))
	}
	page := Render("")
	uassert.False(t, strings.Contains(page, "No one has spoken yet."))
	uassert.False(t, strings.Contains(page, "post 2\n"))
	uassert.True(t, strings.Contains(page, "post 3\n"))
	uassert.True(t, strings.Index(page, "post 52\n") < strings.Index(page, "post 51\n"))
	uassert.Equal(t, maxPosts, strings.Count(page, "0 rooms cleared · renown 0"))
	short := addr(52).String()
	uassert.True(t, strings.Contains(page, short[:6]+"…"+short[len(short)-4:]))

	// A message starting with "-" would be a list item; it stays text.
	record(alice, "- not a list")
	uassert.False(t, strings.Contains(Render(""), "\n- not a list"))
}

func TestCooldown(cur realm, t *testing.T) {
	reset()
	submit(alice, "one")
	testing.SkipHeights(4)
	uassert.PanicsWithMessage(t, cur, "slow down", func() { submit(alice, "two") })
	// Another author is not held by alice's cooldown.
	submit(addr(1), "other")
	testing.SkipHeights(1)
	submit(alice, "two")
	uassert.Equal(t, 3, newest)
	// A refused post does not restart the clock.
	testing.SkipHeights(4)
	uassert.PanicsWithMessage(t, cur, "slow down", func() { submit(alice, "three") })
	testing.SkipHeights(1)
	submit(alice, "three")
	uassert.Equal(t, 4, newest)
}

func TestManyPostsPerAuthor(t *testing.T) {
	reset()
	for i := 0; i < 3; i++ {
		submit(alice, "word "+strconv.Itoa(i))
		testing.SkipHeights(5)
	}
	page := Render("")
	for i := 0; i < 3; i++ {
		uassert.True(t, strings.Contains(page, "word "+strconv.Itoa(i)+"\n"))
	}
}

func TestRingKeepsNewest50(t *testing.T) {
	reset()
	for i := 1; i <= 60; i++ {
		record(addr(i), "post "+strconv.Itoa(i))
	}
	uassert.Equal(t, 60, newest)
	page := Render("")
	uassert.False(t, strings.Contains(page, "post 10\n"))
	uassert.True(t, strings.Contains(page, "post 11\n"))
	uassert.Equal(t, maxPosts, strings.Count(page, "0 rooms cleared"))
}

func seqs(s string) string {
	// the seq of each post, in order, taken from the "posts" array
	var out []string
	rest := s[strings.Index(s, `"posts"`):]
	for {
		i := strings.Index(rest, `{"seq":`)
		if i < 0 {
			break
		}
		rest = rest[i+7:]
		out = append(out, rest[:strings.Index(rest, ",")])
	}
	return strings.Join(out, " ")
}

func TestSinceIsGapless(t *testing.T) {
	reset()
	uassert.Equal(t, `{"seq":0,"posts":[]}`, Since(0))
	for i := 1; i <= 60; i++ {
		record(addr(i), "post "+strconv.Itoa(i))
	}
	all := Since(0)
	uassert.True(t, strings.HasPrefix(all, `{"seq":60,"posts":[{"seq":11,`))
	uassert.Equal(t, 50, strings.Count(all, `{"seq":`)-1)
	uassert.True(t, strings.HasPrefix(seqs(all), "11 12 13"))
	uassert.True(t, strings.HasSuffix(seqs(all), "59 60"))
	uassert.Equal(t, "56 57 58 59 60", seqs(Since(55)))
	uassert.Equal(t, "11", seqs(Since(10))[:2])
	uassert.Equal(t, "", seqs(Since(60)))
	uassert.Equal(t, `{"seq":60,"posts":[]}`, Since(60))
	uassert.Equal(t, `{"seq":60,"posts":[]}`, Since(99))
	uassert.Equal(t, Since(0), Since(-5))
}

func TestSinceFields(t *testing.T) {
	reset()
	record(alice, `say "hi" \ ok`)
	want := `{"seq":1,"posts":[{"seq":1,"author":"` + alice.String() + `","name":"","msg":"say \"hi\" \\ ok","height":` +
		strconv.FormatInt(ring[1].height, 10) + `}]}`
	uassert.Equal(t, want, Since(0))
	// control characters are escaped, never raw
	reset()
	record(alice, "a\nb\tc")
	uassert.True(t, strings.Contains(Since(0), `"msg":"a\u000ab\u0009c"`))
}
