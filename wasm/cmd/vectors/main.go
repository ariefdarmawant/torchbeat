// Command vectors generates the parity vectors that prove the Gno realm and the
// browser WASM build agree: it runs the sim (compiled as Go) over deterministic
// rooms and logs and writes the inputs, verdicts and per-beat state hashes to
//
//	gno/p/tbdev/torchbeat/sim/vectors_test.gno   (TestVectors, Gno)
//	web/src/chain/vectors.json                   (TestVectors in wasm/sim_test.go, web tests)
//
// Run it from the wasm directory after build.sh: go run ./cmd/vectors
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"torchbeat/wasm/sim"
)

const (
	nRuns      = 40
	minCleared = 8
)

// rng is splitmix64: deterministic, no shared state.
type rng struct{ s uint64 }

func (r *rng) next() uint64 {
	r.s += 0x9E3779B97F4A7C15
	z := r.s
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	return z ^ (z >> 31)
}

func (r *rng) intn(n int) int { return int(r.next()>>33) % n }

type resultJSON struct {
	Cleared  bool   `json:"cleared"`
	Beats    int    `json:"beats"`
	Damage   int    `json:"damage"`
	Kills    int    `json:"kills"`
	Chest    bool   `json:"chest"`
	Route    uint32 `json:"route"`
	FailBeat int    `json:"failBeat"`
	Reason   string `json:"reason"`
}

type runVector struct {
	Grid       string     `json:"grid"`
	Props      string     `json:"props"`
	Objective  string     `json:"objective"`
	Relic      int        `json:"relic"`
	Log        string     `json:"log"`
	Result     resultJSON `json:"result"`
	BeatHashes []uint32   `json:"beatHashes"`
}

type commitVector struct {
	Owner    string `json:"owner"`
	RoomID   string `json:"roomID"`
	Relic    int    `json:"relic"`
	Log      string `json:"log"`
	Salt     string `json:"salt"`
	Preimage string `json:"preimage"`
	Hash     string `json:"hash"`
}

type file struct {
	Runs    []runVector    `json:"runs"`
	Commits []commitVector `json:"commits"`
}

// genGrid builds a random room. Every tile and monster glyph can appear. The
// caller keeps it only if Parse and Validate accept it.
func genGrid(r *rng, light bool) (grid, props string) {
	w := 7 + r.intn(14)
	h := 7 + r.intn(8)
	if h > 14 {
		h = 14
	}
	t := make([][]byte, h)
	for y := range t {
		t[y] = make([]byte, w)
		for x := range t[y] {
			switch {
			case y == 0 || x == 0 || y == h-1 || x == w-1:
				t[y][x] = '#'
			default:
				t[y][x] = '.'
			}
		}
	}
	free := func() (int, int) {
		for {
			x, y := 1+r.intn(w-2), 1+r.intn(h-2)
			if t[y][x] == '.' {
				return x, y
			}
		}
	}
	put := func(c byte) {
		x, y := free()
		t[y][x] = c
	}
	sx, sy := free()
	t[sy][sx] = '@'
	put('E')
	if r.intn(2) == 0 {
		put('C')
	}
	walls := r.intn(w * h / 6)
	if light {
		walls = r.intn(w * h / 12)
	}
	for i := 0; i < walls; i++ {
		put('#')
	}
	hazards := "~^%"
	nh := 1 + r.intn(6)
	if light {
		nh = r.intn(3)
	}
	for i := 0; i < nh; i++ {
		put(hazards[r.intn(3)])
	}
	if r.intn(3) != 0 {
		for i, n := 0, 1+r.intn(3); i < n; i++ {
			put('_')
		}
		for i, n := 0, 1+r.intn(4); i < n; i++ {
			put('|')
		}
	}
	nm := r.intn(7)
	if light {
		nm = r.intn(3)
	}
	for i := 0; i < nm; i++ {
		put("sabg"[r.intn(4)])
	}
	var sb strings.Builder
	var pb strings.Builder
	for y := range t {
		if y > 0 {
			sb.WriteByte('\n')
		}
		sb.Write(t[y])
		for _, c := range t[y] {
			if c == 's' || c == 'a' || c == 'b' || c == 'g' {
				pb.WriteByte("0123456789abcdef"[r.intn(16)])
			}
		}
	}
	return sb.String(), pb.String()
}

type room struct {
	grid, props, objective string
	m                      sim.Map
}

func genRoom(r *rng, light bool, obj string) (room, bool) {
	grid, props := genGrid(r, light)
	m, why := sim.Parse(grid, props, obj)
	if why != "" || sim.Validate(&m) != "" {
		return room{}, false
	}
	return room{grid, props, obj, m}, true
}

// solve searches for a log that clears the room: a beam search over real game
// states, scored by distance to the nearest living foe (SLAY) or the exit.
func solve(rm *room, relic uint8) (string, bool) {
	m := &rm.m
	w, h := int(m.W), int(m.H)
	// Static BFS distance from the exit over non-wall tiles (gates and pits count as passable).
	dist := make([]int, w*h)
	for i := range dist {
		dist[i] = 1 << 20
	}
	var q []int
	for i := 0; i < w*h; i++ {
		if m.Tiles[i] == sim.TExit {
			dist[i] = 0
			q = append(q, i)
		}
	}
	for len(q) > 0 {
		i := q[0]
		q = q[1:]
		x, y := i%w, i/w
		for _, d := range [][2]int{{0, -1}, {1, 0}, {0, 1}, {-1, 0}} {
			nx, ny := x+d[0], y+d[1]
			if nx < 0 || ny < 0 || nx >= w || ny >= h {
				continue
			}
			j := ny*w + nx
			if m.Tiles[j] == sim.TWall || dist[j] <= dist[i]+1 {
				continue
			}
			dist[j] = dist[i] + 1
			q = append(q, j)
		}
	}
	type node struct {
		g   sim.Game
		log []byte
		sc  int
	}
	score := func(g *sim.Game) int {
		if g.Foes > 0 {
			best := 1 << 20
			for i := 0; i < int(g.NMons); i++ {
				e := &g.Mons[i]
				if !e.Alive || e.Kind == sim.KGargoyle {
					continue
				}
				d := abs(int(e.X)-int(g.HX)) + abs(int(e.Y)-int(g.HY))
				if d < best {
					best = d
				}
			}
			return int(g.Foes)*1000 + best
		}
		return dist[g.HIdx]
	}
	start := sim.NewGame(m, relic)
	beam := []node{{g: start}}
	const width, maxDepth = 400, 160
	for depth := 0; depth < maxDepth; depth++ {
		seen := map[uint32]bool{}
		var next []node
		for _, n := range beam {
			for a := uint8(0); a <= 8; a++ {
				g := n.g
				g.Step(a)
				if g.Dead {
					continue
				}
				lg := append(append([]byte(nil), n.log...), '0'+a)
				if g.Won {
					return string(lg), true
				}
				hs := g.StateHash() ^ uint32(len(lg))*2654435761
				if seen[hs] {
					continue
				}
				seen[hs] = true
				next = append(next, node{g, lg, score(&g)})
			}
		}
		if len(next) == 0 {
			return "", false
		}
		// Keep the best `width` by score (stable partial selection).
		for i := 0; i < len(next) && i < width; i++ {
			b := i
			for j := i + 1; j < len(next); j++ {
				if next[j].sc < next[b].sc {
					b = j
				}
			}
			next[i], next[b] = next[b], next[i]
		}
		if len(next) > width {
			next = next[:width]
		}
		beam = next
	}
	return "", false
}

func abs(a int) int {
	if a < 0 {
		return -a
	}
	return a
}

func randomLog(r *rng, n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte('0' + r.intn(9))
	}
	return string(b)
}

// replayHashes returns the StateHash after each executed beat, mirroring Run's
// loop (stopping after the beat that wins or kills). Logs Run rejects have none.
func replayHashes(m *sim.Map, relic uint8, log string) []uint32 {
	hs := []uint32{}
	if len(log) == 0 || len(log) > sim.MaxBeats {
		return hs
	}
	for i := 0; i < len(log); i++ {
		if log[i] < '0' || log[i] > '8' {
			return hs
		}
	}
	g := sim.NewGame(m, relic)
	for i := 0; i < len(log); i++ {
		g.Step(log[i] - '0')
		hs = append(hs, g.StateHash())
		if g.Dead || g.Won {
			break
		}
	}
	return hs
}

func toJSON(r sim.Result) resultJSON {
	return resultJSON{r.Cleared, int(r.Beats), int(r.Damage), int(r.Kills), r.Chest, r.RouteHash, int(r.FailBeat), r.Reason}
}

// kinds of log, cycled over the vectors.
var plan = []string{"cleared", "dead", "cleared", "unfinished", "trailing", "char", "long", "cleared", "dead", "empty"}

func build(rm room, relic uint8, log string) runVector {
	m := rm.m
	return runVector{
		Grid: rm.grid, Props: rm.props, Objective: rm.objective, Relic: int(relic), Log: log,
		Result:     toJSON(sim.Run(&m, relic, log)),
		BeatHashes: replayHashes(&m, relic, log),
	}
}

func makeRuns() []runVector {
	r := &rng{s: 0x70726368}
	var out []runVector
	for len(out) < nRuns {
		kind := plan[len(out)%len(plan)]
		relic := uint8(len(out) % 3)
		obj := "EXIT"
		if r.intn(3) == 0 {
			obj = "SLAY"
		}
		light := kind == "cleared" || kind == "trailing"
		rm, ok := genRoom(r, light, obj)
		if !ok {
			continue
		}
		var log string
		switch kind {
		case "cleared", "trailing":
			l, ok := solve(&rm, relic)
			if !ok {
				continue
			}
			log = l
			if kind == "trailing" {
				log += randomLog(r, 1+r.intn(4))
			}
		case "dead":
			ok := false
			for try := 0; try < 40 && !ok; try++ {
				log = randomLog(r, 20+r.intn(180))
				mm := rm.m
				ok = sim.Run(&mm, relic, log).Reason == "dead"
			}
			if !ok {
				continue
			}
		case "unfinished":
			log = randomLog(r, 4+r.intn(10))
			mm := rm.m
			if sim.Run(&mm, relic, log).Reason != "unfinished" {
				continue
			}
		case "char":
			log = randomLog(r, 8+r.intn(20))
			i := r.intn(len(log))
			log = log[:i] + string("9xZ -"[r.intn(5)]) + log[i+1:]
		case "long":
			log = randomLog(r, sim.MaxBeats+1+r.intn(5))
		case "empty":
			log = ""
		}
		out = append(out, build(rm, relic, log))
	}
	return out
}

func checkCoverage(runs []runVector) {
	var cleared int
	reasons := map[string]int{}
	tiles := map[byte]bool{}
	kinds := map[byte]bool{}
	objs := map[string]bool{}
	relics := map[int]bool{}
	for _, v := range runs {
		reasons[v.Result.Reason]++
		if v.Result.Cleared {
			cleared++
		}
		for i := 0; i < len(v.Grid); i++ {
			c := v.Grid[i]
			switch c {
			case 's', 'a', 'b', 'g':
				kinds[c] = true
			default:
				tiles[c] = true
			}
		}
		objs[v.Objective] = true
		relics[v.Relic] = true
	}
	for _, c := range []byte(".#~^%_|CE@") {
		if !tiles[c] {
			fatalf("coverage: tile %q missing", c)
		}
	}
	for _, c := range []byte("sabg") {
		if !kinds[c] {
			fatalf("coverage: monster %q missing", c)
		}
	}
	if len(objs) != 2 || len(relics) != 3 {
		fatalf("coverage: objectives %v relics %v", objs, relics)
	}
	for _, rs := range []string{"ok", "dead", "unfinished", "trailing", "char", "long", "empty"} {
		if reasons[rs] == 0 {
			fatalf("coverage: reason %q missing (%v)", rs, reasons)
		}
	}
	if cleared < minCleared {
		fatalf("coverage: only %d cleared runs", cleared)
	}
	fmt.Printf("runs=%d cleared=%d reasons=%v\n", len(runs), cleared, reasons)
}

func makeCommits(runs []runVector) []commitVector {
	r := &rng{s: 0x636f6d6d}
	owners := []string{
		"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5",
		"g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq",
		"g125t352u4pt3kkgqshm92j7wmr9u6yecavhkvzq",
	}
	rooms := []string{
		"gno.land/r/tbdev/torchbeat/rooms/cellar",
		"gno.land/r/tbdev/torchbeat/rooms/gallery",
		"gno.land/r/tbdev/torchbeat/rooms/spillway",
	}
	var cleared []runVector
	for _, v := range runs {
		if v.Result.Cleared {
			cleared = append(cleared, v)
		}
	}
	var out []commitVector
	for i := 0; i < 6; i++ {
		v := cleared[i%len(cleared)]
		var salt [16]byte
		for j := range salt {
			salt[j] = byte(r.next())
		}
		c := commitVector{
			Owner: owners[i%len(owners)], RoomID: rooms[(i/2)%len(rooms)], Relic: v.Relic, Log: v.Log,
			Salt: hex.EncodeToString(salt[:]),
		}
		c.Preimage = "torchbeat/v1|" + c.Owner + "|" + c.RoomID + "|" + strconv.Itoa(c.Relic) + "|" + c.Log + "|" + c.Salt
		sum := sha256.Sum256([]byte(c.Preimage))
		c.Hash = hex.EncodeToString(sum[:])
		out = append(out, c)
	}
	return out
}

func fatalf(f string, a ...interface{}) {
	fmt.Fprintf(os.Stderr, f+"\n", a...)
	os.Exit(1)
}

func hashList(hs []uint32) string {
	var sb strings.Builder
	sb.WriteString("[]uint32{")
	for i, h := range hs {
		if i > 0 {
			sb.WriteString(", ")
		}
		sb.WriteString(strconv.FormatUint(uint64(h), 10))
	}
	sb.WriteString("}")
	return sb.String()
}

func writeGno(path string, runs []runVector) {
	var sb strings.Builder
	sb.WriteString("// Code generated by wasm/cmd/vectors; DO NOT EDIT.\n\npackage sim\n\nimport \"testing\"\n\n")
	sb.WriteString("type vector struct {\n\tgrid, props, objective string\n\trelic                  uint8\n\tlog                    string\n\tcleared                bool\n\tbeats                  uint16\n\tdamage, kills          uint8\n\tchest                  bool\n\troute                  uint32\n\tfailBeat               uint16\n\treason                 string\n\tbeatHashes             []uint32\n}\n\n")
	sb.WriteString("var vectors = []vector{\n")
	for _, v := range runs {
		r := v.Result
		fmt.Fprintf(&sb, "\t{%q, %q, %q, %d, %q, %t, %d, %d, %d, %t, %d, %d, %q, %s},\n",
			v.Grid, v.Props, v.Objective, v.Relic, v.Log,
			r.Cleared, r.Beats, r.Damage, r.Kills, r.Chest, r.Route, r.FailBeat, r.Reason, hashList(v.BeatHashes))
	}
	sb.WriteString("}\n\n")
	sb.WriteString(`func TestVectors(t *testing.T) {
	for n, v := range vectors {
		m, why := Parse(v.grid, v.props, v.objective)
		if why != "" {
			t.Fatalf("vector %d: parse %q", n, why)
		}
		if why := Validate(&m); why != "" {
			t.Fatalf("vector %d: validate %q", n, why)
		}
		r := Run(&m, v.relic, v.log)
		if r.Cleared != v.cleared || r.Beats != v.beats || r.Damage != v.damage || r.Kills != v.kills ||
			r.Chest != v.chest || r.RouteHash != v.route || r.FailBeat != v.failBeat || r.Reason != v.reason {
			t.Fatalf("vector %d: result %v", n, r)
		}
		// Replay beat by beat, as Run does, comparing the state hash after each.
		got := 0
		if r.Reason != "empty" && r.Reason != "long" && r.Reason != "char" {
			g := NewGame(&m, v.relic)
			for i := 0; i < len(v.log); i++ {
				g.Step(v.log[i] - '0')
				if got >= len(v.beatHashes) || g.StateHash() != v.beatHashes[got] {
					t.Fatalf("vector %d: beat %d state hash differs", n, i)
				}
				got++
				if g.Dead || g.Won {
					break
				}
			}
		}
		if got != len(v.beatHashes) {
			t.Fatalf("vector %d: %d beat hashes, want %d", n, got, len(v.beatHashes))
		}
	}
}
`)
	if err := os.WriteFile(path, []byte(sb.String()), 0o644); err != nil {
		fatalf("%v", err)
	}
}

func main() {
	root := filepath.Join("..")
	runs := makeRuns()
	checkCoverage(runs)
	data, err := json.MarshalIndent(file{Runs: runs, Commits: makeCommits(runs)}, "", "  ")
	if err != nil {
		fatalf("%v", err)
	}
	jsonPath := filepath.Join(root, "web", "src", "chain", "vectors.json")
	if err := os.MkdirAll(filepath.Dir(jsonPath), 0o755); err != nil {
		fatalf("%v", err)
	}
	if err := os.WriteFile(jsonPath, append(data, '\n'), 0o644); err != nil {
		fatalf("%v", err)
	}
	writeGno(filepath.Join(root, "gno", "p", "tbdev", "torchbeat", "sim", "vectors_test.gno"), runs)
	fmt.Println("wrote", jsonPath)
}
