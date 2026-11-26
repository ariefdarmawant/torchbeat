// Package tavern is a short message board built on Torchbeat from another
// namespace: only players the hub records as having cleared at least one room
// may post, and every post is shown with its author's live stats read from
// the hub. It keeps the newest 50 posts.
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

// posts is a ring: the newest post sits at index head-1, and count of them
// are live.
var (
	posts [maxPosts]post
	head  int
	count int
)

// Post adds msg to the board for the caller: 1 to 140 characters of letters,
// digits, spaces and . , ! ? ' - ("message"), from a player who has cleared
// at least one Torchbeat room ("explore first").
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

// record stores a checked post, dropping the oldest once the board is full.
func record(author address, msg string) {
	posts[head] = post{author: author, msg: msg, height: runtime.ChainHeight()}
	head = (head + 1) % maxPosts
	if count < maxPosts {
		count++
	}
}

// Render lists the posts newest first. Each poster's rooms cleared and renown
// are read from the hub at render time, so they stay current.
func Render(path string) string {
	var b strings.Builder
	b.WriteString("# The Tavern\n\n")
	b.WriteString("*Smoke, low beams and the smell of torch pitch. Only those who have cleared a room of the [Torchbeat](" +
		hubPage + ") dungeon may speak here. Call `Post` with up to 140 characters.*\n\n")
	if count == 0 {
		b.WriteString("No one has spoken yet.\n")
		return b.String()
	}
	for i := 0; i < count; i++ {
		p := posts[(head-1-i+maxPosts)%maxPosts]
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
