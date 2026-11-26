// Command solve finds the shortest clearing log for a room file with a
// breadth-first search over sim states, and replays logs as ASCII frames. Room
// authors use it to design rooms and to produce proofs (par is the proof's
// length).
//
// A room file is "key: value" lines (objective, props, proof; others are
// notes) and a "grid:" line followed by the grid rows up to the first blank
// line. See tools/rooms/*.txt.
//
// Run it from the wasm directory after build.sh:
//
//	go run ./cmd/solve [flags] ../tools/rooms/cellar.txt
//
// The search visits beat layers in order and dedupes states on the sim's
// StateHash taken with Beat reduced mod 4 (every beat-driven rule, spikes and
// monster schedules, has a period dividing 4), so a state seen on an earlier
// beat is never expanded again. Dead states are pruned and won states end the
// search after their layer, keeping the least damage. -beam caps a layer's
// size by distance to the goal when the state space is too large; with it the
// result is no longer guaranteed shortest. The 32-bit hash can in principle
// merge two distinct states; every reported log is replayed with sim.Run.
package main

import (
	"bufio"
	"errors"
	"flag"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"

	"torchbeat/wasm/sim"
)

type roomFile struct {
	Objective, Props, Grid, Proof string
}

// parseRoomFile reads the keys the solver needs from a room file.
func parseRoomFile(text string) (roomFile, error) {
	var rf roomFile
	sc := bufio.NewScanner(strings.NewReader(text))
	var rows []string
	inGrid, sawGrid := false, false
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), " \t\r")
		if inGrid {
			if line == "" {
				inGrid = false
				continue
			}
			rows = append(rows, line)
			continue
		}
		key, val, ok := cut(line, ":")
		if !ok {
			continue
		}
		val = strings.TrimSpace(val)
		switch key {
		case "grid":
			inGrid, sawGrid = true, true
		case "objective":
			rf.Objective = val
		case "props":
			rf.Props = val
		case "proof":
			rf.Proof = val
		}
	}
	if !sawGrid || len(rows) == 0 {
		return rf, errors.New("room file has no grid")
	}
	if rf.Objective == "" {
		rf.Objective = "EXIT"
	}
	rf.Grid = strings.Join(rows, "\n")
	return rf, nil
}

// cut is strings.Cut (Go 1.18+) for this go 1.17 module.
func cut(s, sep string) (string, string, bool) {
	if i := strings.Index(s, sep); i >= 0 {
		return s[:i], s[i+len(sep):], true
	}
	return s, "", false
}

type options struct {
	maxDepth  int
	needChest bool
	maxDamage int // -1: any
	beam      int // 0: exact BFS
	relic     uint8
	noDash    bool // walk only: actions 0-4
}

type solution struct {
	Log      string
	Result   sim.Result
	Explored int
	Widest   int
	Beamed   bool
}

type node struct {
	g    sim.Game
	path int32 // index into steps
}

type step struct {
	parent int32
	act    uint8
}

func key(g *sim.Game) uint32 {
	c := *g
	c.Beat &= 3
	return c.StateHash()
}

// solve returns the shortest log clearing m (least damage among the shortest)
// within opts.maxDepth beats.
func solve(m *sim.Map, opts options) (solution, bool) {
	var sol solution
	if opts.maxDepth <= 0 || opts.maxDepth > sim.MaxBeats {
		opts.maxDepth = sim.MaxBeats
	}
	steps := []step{{parent: -1}}
	seen := map[uint32]bool{}
	start := sim.NewGame(m, opts.relic)
	seen[key(&start)] = true
	layer := []node{{g: start, path: 0}}
	goal := goals(m)
	lastAct := uint8(8)
	if opts.noDash {
		lastAct = 4
	}
	for depth := 1; depth <= opts.maxDepth && len(layer) > 0; depth++ {
		var next []node
		best := -1
		bestDmg := uint8(255)
		for _, n := range layer {
			for a := uint8(0); a <= lastAct; a++ {
				g := n.g
				g.Step(a)
				if g.Dead || (opts.maxDamage >= 0 && int(g.Damage) > opts.maxDamage) {
					continue
				}
				if g.Won {
					if (!opts.needChest || g.Chest) && g.Damage < bestDmg {
						steps = append(steps, step{parent: n.path, act: a})
						best, bestDmg = len(steps)-1, g.Damage
					}
					continue
				}
				k := key(&g)
				if seen[k] {
					continue
				}
				seen[k] = true
				steps = append(steps, step{parent: n.path, act: a})
				next = append(next, node{g: g, path: int32(len(steps) - 1)})
			}
		}
		sol.Explored += len(next)
		if len(next) > sol.Widest {
			sol.Widest = len(next)
		}
		if best >= 0 {
			sol.Log = trace(steps, int32(best))
			sol.Result = sim.Run(m, opts.relic, sol.Log)
			return sol, sol.Result.Cleared
		}
		if opts.beam > 0 && len(next) > opts.beam {
			sort.SliceStable(next, func(i, j int) bool {
				return goal.cost(&next[i].g, opts.needChest) < goal.cost(&next[j].g, opts.needChest)
			})
			next = next[:opts.beam]
			sol.Beamed = true
		}
		layer = next
	}
	return sol, false
}

func trace(steps []step, i int32) string {
	var b []byte
	for ; steps[i].parent >= 0; i = steps[i].parent {
		b = append(b, '0'+steps[i].act)
	}
	for l, r := 0, len(b)-1; l < r; l, r = l+1, r-1 {
		b[l], b[r] = b[r], b[l]
	}
	return string(b)
}

type point struct{ x, y int }

type goalSet struct {
	exits []point
	chest *point
}

func goals(m *sim.Map) goalSet {
	var gs goalSet
	w := int(m.W)
	for i := 0; i < w*int(m.H); i++ {
		switch m.Tiles[i] {
		case sim.TExit:
			gs.exits = append(gs.exits, point{i % w, i / w})
		case sim.TChest:
			gs.chest = &point{i % w, i / w}
		}
	}
	return gs
}

func dist(a, b point) int {
	dx, dy := a.x-b.x, a.y-b.y
	if dx < 0 {
		dx = -dx
	}
	if dy < 0 {
		dy = -dy
	}
	return dx + dy
}

// cost is a beam-search heuristic: distance to the goal (via the chest when it
// is still needed), plus remaining foes for SLAY and damage taken.
func (gs goalSet) cost(g *sim.Game, needChest bool) int {
	h := point{int(g.HX), int(g.HY)}
	from := h
	c := 0
	if needChest && !g.Chest && gs.chest != nil {
		c = dist(h, *gs.chest)
		from = *gs.chest
	}
	near := 1 << 20
	for _, e := range gs.exits {
		if d := dist(from, e); d < near {
			near = d
		}
	}
	return c + near + 4*int(g.Foes) + 3*int(g.Damage)
}

// frame draws g: tiles, then monsters and projectiles, then the hero. Spikes
// show '^' when up and ',' when down, open gates '/', crumble marks 'm';
// archers aiming and brutes winding are upper case, arrows '*', fireballs 'o'.
func frame(g *sim.Game) string {
	w, h := int(g.M.W), int(g.M.H)
	rows := make([][]byte, h)
	for y := 0; y < h; y++ {
		rows[y] = make([]byte, w)
		for x := 0; x < w; x++ {
			t := g.Tile(y*w + x)
			switch t {
			case sim.TSpikes:
				if (int(g.Beat)+x+y)%4 < 2 {
					t = ','
				}
			case sim.TGateOpen:
				t = '/'
			case sim.TStart:
				t = '.'
			}
			rows[y][x] = t
		}
	}
	for i := 0; i < int(g.NMons); i++ {
		e := g.Mons[i]
		if !e.Alive {
			continue
		}
		c := " sabg"[e.Kind]
		if (e.Kind == sim.KArcher && e.Aim) || (e.Kind == sim.KBrute && e.Wind != 0) {
			c -= 'a' - 'A'
		}
		rows[e.Y][e.X] = c
	}
	for i := 0; i < int(g.NProjs); i++ {
		p := g.Projs[i]
		if p.X >= 0 && p.Y >= 0 && int(p.X) < w && int(p.Y) < h {
			if p.Fire {
				rows[p.Y][p.X] = 'o'
			} else {
				rows[p.Y][p.X] = '*'
			}
		}
	}
	rows[g.HY][g.HX] = '@'
	var b strings.Builder
	for _, r := range rows {
		b.Write(r)
		b.WriteByte('\n')
	}
	return b.String()
}

var evNames = []string{"move", "bump", "dash", "shove", "hit", "kill", "hurt", "fall", "chest", "gate", "crumble", "fire", "win", "die"}

func events(ev uint32) string {
	var s []string
	for i, n := range evNames {
		if ev&(1<<uint(i)) != 0 {
			s = append(s, n)
		}
	}
	return strings.Join(s, ",")
}

// play prints every beat of log on m as a frame.
func play(m *sim.Map, relic uint8, log string) {
	g := sim.NewGame(m, relic)
	fmt.Printf("beat 0 (start) hp %d\n%s\n", g.HP, frame(&g))
	for i := 0; i < len(log) && !g.Won && !g.Dead; i++ {
		g.Step(log[i] - '0')
		fmt.Printf("beat %d act %c hp %d dmg %d dashcd %d [%s]\n%s\n",
			g.Beat, log[i], g.HP, g.Damage, g.DashCD, events(g.Ev), frame(&g))
	}
}

func main() {
	depth := flag.Int("depth", 80, "maximum beats to search")
	chest := flag.Bool("chest", false, "only accept clears that open the chest")
	maxDmg := flag.Int("maxdmg", -1, "maximum damage allowed (-1 any)")
	beam := flag.Int("beam", 0, "cap each beat layer to this many states (0 exact)")
	relic := flag.Int("relic", 0, "relic the hero carries (0 none, 1, 2)")
	noDash := flag.Bool("nodash", false, "search walking routes only (no dash)")
	show := flag.Bool("show", false, "print every beat of the log as a frame")
	logFlag := flag.String("play", "", "replay this log instead of searching ('proof' for the file's proof)")
	flag.Parse()
	if flag.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: solve [flags] room.txt")
		os.Exit(2)
	}
	text, err := os.ReadFile(flag.Arg(0))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	rf, err := parseRoomFile(string(text))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	m, why := sim.Parse(rf.Grid, rf.Props, rf.Objective)
	if why == "" {
		why = sim.Validate(&m)
	}
	if why != "" {
		fmt.Fprintln(os.Stderr, "room rejected:", why)
		os.Exit(1)
	}
	fmt.Printf("room %dx%d monsters %d chest %v canon %08x\n", m.W, m.H, m.NMons, m.HasChest, sim.CanonHash(&m))

	if *logFlag != "" {
		log := *logFlag
		if log == "proof" {
			log = rf.Proof
		}
		r := sim.Run(&m, uint8(*relic), log)
		fmt.Printf("log %s\n%s\n", log, describe(r))
		if *show {
			play(&m, uint8(*relic), log)
		}
		if !r.Cleared {
			os.Exit(1)
		}
		return
	}

	sol, ok := solve(&m, options{maxDepth: *depth, needChest: *chest, maxDamage: *maxDmg, beam: *beam, relic: uint8(*relic), noDash: *noDash})
	mode := "exact"
	if sol.Beamed {
		mode = "beam " + strconv.Itoa(*beam)
	}
	fmt.Printf("search %s: explored %d states, widest layer %d\n", mode, sol.Explored, sol.Widest)
	if !ok {
		fmt.Printf("no clear within %d beats\n", *depth)
		os.Exit(1)
	}
	fmt.Printf("log %s\n%s\n", sol.Log, describe(sol.Result))
	if *show {
		play(&m, uint8(*relic), sol.Log)
	}
}

func describe(r sim.Result) string {
	return fmt.Sprintf("cleared %v reason %s beats %d damage %d kills %d chest %v",
		r.Cleared, r.Reason, r.Beats, r.Damage, r.Kills, r.Chest)
}
