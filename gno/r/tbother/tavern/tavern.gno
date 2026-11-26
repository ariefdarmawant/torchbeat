// Package tavern is a short message board built on Torchbeat from another
// namespace: only players the hub records as having cleared at least one room
// may post, and every post is shown with its author's live stats read from
// the hub. Each author has one live post (a new one replaces the old), and the
// board keeps the newest 50.
package tavern

import (
	"chain/runtime"
	"strconv"
	"strings"

	"gno.land/p/nt/markdown/sanitize/v0"
	"gno.land/r/sys/users"
	torchbeat "gno.land/r/tbdev/torchbeat/v1"
)

const (
	maxPosts = 50
	maxLen   = 140
	hubPage  = "/r/tbdev/torchbeat/v1"
)

type post struct {
	author address
	msg    string
	height int64
}

// posts holds at most maxPosts posts, oldest first, at most one per author.
var posts []post

// Post puts msg on the board for the caller, replacing the caller's previous
// post: 1 to 140 characters of letters, digits, spaces and . , ! ? ' -
// ("message"), from a player who has cleared at least one Torchbeat room
// ("explore first").
func Post(cur realm, msg string) {
	if !validMessage(msg) {
		panic("message")
	}
	caller := cur.Previous().Address()
	if torchbeat.RoomsCleared(caller) < 1 {
		panic("explore first")
	}
	record(caller, msg)
}

func validMessage(s string) bool {
	if len(s) < 1 || len(s) > maxLen {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' ||
			c == ' ' || c == '.' || c == ',' || c == '!' || c == '?' || c == '\'' || c == '-') {
			return false
		}
	}
	return true
}

// record stores a checked post as the newest, removing the author's previous
// post, then the oldest post if the board is over maxPosts.
func record(author address, msg string) {
	for i, p := range posts {
		if p.author == author {
			posts = append(posts[:i], posts[i+1:]...)
			break
		}
	}
	if len(posts) == maxPosts {
		// Shift in place rather than reslicing, so the backing array stays
		// one bounded object instead of growing past dropped posts.
		copy(posts, posts[1:])
		posts = posts[:maxPosts-1]
	}
	posts = append(posts, post{author: author, msg: msg, height: runtime.ChainHeight()})
}

// Render lists the posts newest first. Each poster's rooms cleared and renown
// are read from the hub at render time, so they stay current.
func Render(path string) string {
	var b strings.Builder
	b.WriteString("# The Tavern\n\n")
	b.WriteString("*Smoke, low beams and the smell of torch pitch. Only those who have cleared a room of the [Torchbeat](" +
		hubPage + ") dungeon may speak here. Call `Post` with up to 140 characters.*\n\n")
	if len(posts) == 0 {
		b.WriteString("No one has spoken yet.\n")
		return b.String()
	}
	for i := len(posts) - 1; i >= 0; i-- {
		p := posts[i]
		a := p.author.String()
		b.WriteString("**[" + sanitize.InlineText(displayName(p.author)) + "](" + hubPage + ":player/" + a + ")** · " +
			plural(torchbeat.RoomsCleared(p.author), "room") + " cleared · renown " +
			strconv.Itoa(torchbeat.Renown(p.author)) + " · block " + strconv.FormatInt(p.height, 10) + "\n\n" +
			sanitize.InlineText(p.msg) + "\n\n")
	}
	return b.String()
}

func plural(n int, noun string) string {
	if n != 1 {
		noun += "s"
	}
	return strconv.Itoa(n) + " " + noun
}

// displayName is a's r/sys/users name as "@name", or the shortened address.
func displayName(a address) string {
	if u := users.ResolveAddress(a); u != nil {
		return "@" + u.Name()
	}
	s := a.String()
	if len(s) <= 10 {
		return s
	}
	return s[:6] + "…" + s[len(s)-4:]
}
