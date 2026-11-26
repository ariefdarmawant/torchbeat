package main

// Live play sessions for the browser: a Game stepped one beat at a time, with
// a JSON snapshot after every step and one level of undo (the client's late
// input grace re-plays the last beat). No build tag, so plain `go test` covers it.

import (
	"strconv"

	"torchbeat/wasm/sim"
)

// session is one live game. It lives on the heap so g.M can point at m.
type session struct {
	m sim.Map
	g sim.Game
	// sent holds the runtime tiles as of the last snapshot, so a snapshot lists
	// only tiles that changed since. All zero before the first snapshot, which
	// therefore lists every tile.
	sent [sim.MaxTiles]uint8
	// prev and prevSent are the state before the last step, for undo.
	prev     sim.Game
	prevSent [sim.MaxTiles]uint8
	canUndo  bool
	buf      []byte
}

// newSession parses and validates a room and starts a game on it. The second
// result is "" or "map:<code>", matching tbRun's reasons.
func newSession(grid, props, objective string, relic uint8, hp int8) (*session, string) {
	m, why := sim.Parse(grid, props, objective)
	if why == "" {
		why = sim.Validate(&m)
	}
	if why != "" {
		return nil, "map:" + why
	}
	s := &session{m: m}
	s.g = sim.NewGameFrom(&s.m, relic, hp)
	return s, ""
}

// step plays one beat (action 0-8) and returns its snapshot.
func (s *session) step(a uint8) string {
	s.prev, s.prevSent, s.canUndo = s.g, s.sent, true
	s.g.Step(a)
	return s.snapshot()
}

// undo restores the state before the last step, including the tile baseline,
// so the next snapshot diffs against what the client had then. Only one step
// can be undone.
func (s *session) undo() bool {
	if !s.canUndo {
		return false
	}
	s.g, s.sent, s.canUndo = s.prev, s.prevSent, false
	return true
}

// snapshot renders the current state as JSON, with tiles holding only the
// [index, value] pairs whose runtime value differs from the previous snapshot.
func (s *session) snapshot() string {
	g := &s.g
	b := s.buf[:0]
	b = append(b, `{"beat":`...)
	b = strconv.AppendUint(b, uint64(g.Beat), 10)
	b = appendInt(b, `,"hx":`, int(g.HX))
	b = appendInt(b, `,"hy":`, int(g.HY))
	b = appendInt(b, `,"hp":`, int(g.HP))
	b = appendInt(b, `,"maxHp":`, int(g.MaxHP))
	b = appendInt(b, `,"inv":`, int(g.Inv))
	b = appendInt(b, `,"dashCd":`, int(g.DashCD))
	b = appendInt(b, `,"dashMax":`, int(g.DashMax))
	b = appendBool(b, `,"won":`, g.Won)
	b = appendBool(b, `,"dead":`, g.Dead)
	b = appendInt(b, `,"ev":`, int(g.Ev))
	b = appendInt(b, `,"damage":`, int(g.Damage))
	b = appendInt(b, `,"kills":`, int(g.Kills))
	b = appendBool(b, `,"chest":`, g.Chest)
	b = append(b, `,"mons":[`...)
	for i := 0; i < int(g.NMons); i++ {
		e := &g.Mons[i]
		if i > 0 {
			b = append(b, ',')
		}
		b = appendInt(b, `{"k":`, int(e.Kind))
		b = appendInt(b, `,"x":`, int(e.X))
		b = appendInt(b, `,"y":`, int(e.Y))
		b = appendInt(b, `,"hp":`, int(e.HP))
		b = appendBool(b, `,"alive":`, e.Alive)
		b = appendInt(b, `,"facing":`, int(e.Facing))
		b = appendInt(b, `,"phase":`, int(e.Phase))
		b = appendInt(b, `,"wind":`, int(e.Wind))
		b = appendBool(b, `,"aim":`, e.Aim)
		b = appendInt(b, `,"cd":`, int(e.CD))
		b = append(b, '}')
	}
	b = append(b, `],"projs":[`...)
	for i := 0; i < int(g.NProjs); i++ {
		p := &g.Projs[i]
		if i > 0 {
			b = append(b, ',')
		}
		b = appendInt(b, `{"x":`, int(p.X))
		b = appendInt(b, `,"y":`, int(p.Y))
		b = appendInt(b, `,"dx":`, int(p.DX))
		b = appendInt(b, `,"dy":`, int(p.DY))
		b = appendBool(b, `,"fire":`, p.Fire)
		b = append(b, '}')
	}
	b = append(b, `],"tiles":[`...)
	first := true
	for i, n := 0, int(s.m.W)*int(s.m.H); i < n; i++ {
		v := g.Tile(i)
		if v == s.sent[i] {
			continue
		}
		s.sent[i] = v
		if !first {
			b = append(b, ',')
		}
		first = false
		b = append(b, '[')
		b = strconv.AppendInt(b, int64(i), 10)
		b = append(b, ',')
		b = strconv.AppendUint(b, uint64(v), 10)
		b = append(b, ']')
	}
	b = append(b, "]}"...)
	s.buf = b
	return string(b)
}

func appendInt(b []byte, key string, v int) []byte {
	b = append(b, key...)
	return strconv.AppendInt(b, int64(v), 10)
}

func appendBool(b []byte, key string, v bool) []byte {
	b = append(b, key...)
	return strconv.AppendBool(b, v)
}

// appendJSONString appends s as a JSON string literal. strconv.Quote is not JSON
// (it emits \x and \U escapes); this escapes only what JSON requires plus DEL
// and '<' '>' '&' (safe to embed in HTML), and passes other UTF-8 through.
func appendJSONString(b []byte, s string) []byte {
	const hex = "0123456789abcdef"
	b = append(b, '"')
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '"' || c == '\\':
			b = append(b, '\\', c)
		case c == '\n':
			b = append(b, '\\', 'n')
		case c == '\r':
			b = append(b, '\\', 'r')
		case c == '\t':
			b = append(b, '\\', 't')
		case c < 0x20 || c == 0x7f || c == '<' || c == '>' || c == '&':
			b = append(b, '\\', 'u', '0', '0', hex[c>>4], hex[c&0xF])
		default:
			b = append(b, c)
		}
	}
	return append(b, '"')
}
