package descent

import (
	"gno.land/p/nt/avl/v0"
	"gno.land/p/tbdev/torchbeat/gen"
)

// Storage grows with players only through their one record each; per day it
// is bounded: a player's day bests live in a ring inside their record
// (updated in place), and each day keeps one board of at most boardSize rows
// plus at most gen.Floors floor bests. A day more than keepDays old is cut
// down to its winner.
const (
	boardSize = 50
	// streakFloor: a day counts toward a streak once an attempt of that day
	// reaches (stands on) this floor.
	streakFloor = 3
	// keepDays: a day more than keepDays before today keeps only its winner.
	keepDays = 7
	// ringDays is how many day bests a record holds: today and the keepDays
	// before it.
	ringDays = keepDays + 1
)

// Row is a player's best attempt of a day: a board row, and (without the
// owner) a slot of their record's ring.
type Row struct {
	Owner  address
	Floors uint8  // floors cleared (0: no result)
	Beats  uint16 // total beats over them
	Damage uint8  // total damage over them
	Height int64  // commit height of the clear that set this result
}

// better ranks by floors (more first), then beats, damage and height (fewer,
// less, earlier first).
func (r *Row) better(o *Row) bool {
	if r.Floors != o.Floors {
		return r.Floors > o.Floors
	}
	if r.Beats != o.Beats {
		return r.Beats < o.Beats
	}
	if r.Damage != o.Damage {
		return r.Damage < o.Damage
	}
	return r.Height < o.Height
}

// DayBoard is a day's top rows, best first, one per player.
type DayBoard struct {
	Day  uint32
	Rows []Row
}

// FloorRun is the best clear of one floor of a day, with what a ghost or a
// dare needs to replay it: the log and the relic and HP it started from.
type FloorRun struct {
	Owner  address
	Beats  uint16
	Damage uint8
	Height int64 // commit height
	Log    string
	Relic  uint8
	HP     int8
}

func (r *FloorRun) better(o *FloorRun) bool {
	if r.Beats != o.Beats {
		return r.Beats < o.Beats
	}
	if r.Damage != o.Damage {
		return r.Damage < o.Damage
	}
	return r.Height < o.Height
}

var (
	boards     = avl.NewTree() // dayKey -> *DayBoard
	floorBests = avl.NewTree() // dayKey:floor -> *FloorRun
	// pruneFrom: every day before it has been cut down to its winner.
	pruneFrom uint32
)

// noteResult records r as rec's result for day if it beats their best of
// that day, and enters it on the day's board.
func noteResult(rec *Record, day uint32, r Row) {
	if old, ok := ringGet(rec.Days, day); ok && !r.better(&old) {
		return
	}
	rec.Days = ringSet(rec.Days, day, &r)
	enterBoard(boardOf(day, true), r)
}

// enterBoard places r, its owner's improved best, on bd, keeping one row per
// player and at most boardSize rows. A player's best only improves, so a
// player pushed off a full board belongs on it again only once they beat its
// last row: the board stays the exact top boardSize of every player's best.
func enterBoard(bd *DayBoard, r Row) {
	rows := bd.Rows
	mine := -1
	for i := range rows {
		if rows[i].Owner == r.Owner {
			mine = i
			break
		}
	}
	if mine < 0 && len(rows) >= boardSize && !r.better(&rows[len(rows)-1]) {
		return
	}
	n := len(rows)
	if mine < 0 && n < boardSize {
		n++
	}
	nb := make([]Row, 0, n)
	placed := false
	for i := range rows {
		if i == mine {
			continue
		}
		if !placed && r.better(&rows[i]) {
			nb = append(nb, r)
			placed = true
		}
		if len(nb) == n {
			break
		}
		nb = append(nb, rows[i])
	}
	if !placed && len(nb) < n {
		nb = append(nb, r)
	}
	bd.Rows = nb
}

// noteFloor records run as floor n's best of day if it beats the current one.
func noteFloor(day uint32, n uint8, run *FloorRun) {
	k := floorKey(day, n)
	if v := floorBests.Get(k); v != nil && !run.better(v.(*FloorRun)) {
		return
	}
	floorBests.Set(k, run)
}

// noteStreak updates rec's deepest and streak after its attempt's latest
// clear.
func noteStreak(rec *Record) {
	if c := rec.cleared(); c > rec.Deepest {
		rec.Deepest = c
	}
	// Counted once per day, by the attempt's day: the clear that brings the
	// attempt onto streakFloor.
	if rec.cleared() != streakFloor-1 || rec.Streak > 0 && rec.Day <= rec.StreakDay {
		return
	}
	if rec.Streak > 0 && rec.StreakDay+1 == rec.Day {
		rec.Streak++
	} else {
		rec.Streak = 1
	}
	rec.StreakDay = rec.Day
	if rec.Streak > rec.Longest {
		rec.Longest = rec.Streak
	}
}

// liveStreak is rec's streak as of day: it lapses once a whole day passes
// without reaching streakFloor.
func liveStreak(rec *Record, day uint32) uint16 {
	if rec.Streak > 0 && rec.StreakDay+1 >= day {
		return rec.Streak
	}
	return 0
}

// prune cuts the oldest day before cutoff(today) not yet cut down to its
// winner: its board keeps one row and its floor bests go. It reports whether
// it cut a day. One day per call is bounded work (at most gen.Floors removals)
// and keeps up, since at most one day a day falls past the cutoff; days
// without a board are skipped in the same lookup.
func prune(today uint32) bool {
	c := cutoff(today)
	if pruneFrom >= c {
		return false
	}
	var bd *DayBoard
	boards.Iterate(dayKey(pruneFrom), dayKey(c), func(_ string, v any) bool {
		bd = v.(*DayBoard)
		return true
	})
	if bd == nil {
		pruneFrom = c
		return false
	}
	if len(bd.Rows) > 1 {
		bd.Rows = []Row{bd.Rows[0]} // a fresh array, so the old rows are freed
	}
	for n := uint8(1); n <= gen.Floors; n++ {
		floorBests.Remove(floorKey(bd.Day, n))
	}
	pruneFrom = bd.Day + 1
	return true
}

// cutoff is the oldest day that keeps its detail.
func cutoff(today uint32) uint32 {
	if today < keepDays {
		return 0
	}
	return today - keepDays
}

func boardOf(day uint32, create bool) *DayBoard {
	dk := dayKey(day)
	if v := boards.Get(dk); v != nil {
		return v.(*DayBoard)
	}
	if !create {
		return nil
	}
	bd := &DayBoard{Day: day}
	boards.Set(dk, bd)
	return bd
}

// The ring: Record.Days packs one slot per day of today and the keepDays
// before it, slot d % ringDays for day d, each slotLen bytes big-endian: day
// (4), floors (1), beats (2), damage (1), height (8). A slot whose day is not
// the one asked for is stale (or empty) and reads as no result.
const slotLen = 16

// ringGet returns the best of day packed in s, if s holds one.
func ringGet(s string, day uint32) (Row, bool) {
	i := int(day%ringDays) * slotLen
	if len(s) < i+slotLen || getUint(s, i, 4) != uint64(day) || s[i+4] == 0 {
		return Row{}, false
	}
	return Row{
		Floors: s[i+4],
		Beats:  uint16(getUint(s, i+5, 2)),
		Damage: s[i+7],
		Height: int64(getUint(s, i+8, 8)),
	}, true
}

// ringSet returns s with day's slot set to r (owner aside).
func ringSet(s string, day uint32, r *Row) string {
	if len(s) < ringDays*slotLen {
		s = string(make([]byte, ringDays*slotLen))
	}
	b := make([]byte, 0, slotLen)
	b = putUint(b, uint64(day), 4)
	b = append(b, r.Floors)
	b = putUint(b, uint64(r.Beats), 2)
	b = append(b, r.Damage)
	b = putUint(b, uint64(r.Height), 8)
	i := int(day%ringDays) * slotLen
	return s[:i] + string(b) + s[i+slotLen:]
}

func getUint(s string, i, n int) uint64 {
	var v uint64
	for k := 0; k < n; k++ {
		v = v<<8 | uint64(s[i+k])
	}
	return v
}

func putUint(b []byte, v uint64, n int) []byte {
	for k := n - 1; k >= 0; k-- {
		b = append(b, byte(v>>(8*uint(k))))
	}
	return b
}

// dayKey is day as 8 lowercase hex digits, so keys sort by day.
func dayKey(day uint32) string {
	return string(appendHex(make([]byte, 0, 8), uint64(day), 8))
}

// floorKey is dayKey:floor, floor as 2 hex digits.
func floorKey(day uint32, n uint8) string {
	b := appendHex(make([]byte, 0, 11), uint64(day), 8)
	b = append(b, ':')
	return string(appendHex(b, uint64(n), 2))
}

func appendHex(b []byte, v uint64, digits int) []byte {
	for i := digits - 1; i >= 0; i-- {
		b = append(b, hexDigits[(v>>(4*uint(i)))&0xf])
	}
	return b
}
