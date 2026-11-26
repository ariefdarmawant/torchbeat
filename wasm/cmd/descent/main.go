// Command descent inspects and proves the Daily Descent generator (the Go copy
// of gno/p/tbdev/torchbeat/gen that build.sh makes).
//
// Run it from the wasm directory after build.sh:
//
//	go run ./cmd/descent -day 2026-11-26 -ascii           one day's floors
//	go run ./cmd/descent -prove -from 2026-11-26 -to 2030-12-31
//	go run ./cmd/descent -variety 365 -from 2026-11-26     a year of days
//	go run ./cmd/descent -beam-sample 50 -from 2026-11-26  solver vs witness
//	go run ./cmd/descent -heavy 12                         the floors whose replay costs most
//
// -prove replays every floor's witness under relics 0, 1 and 2 from 1 HP and
// checks it clears with zero damage, that the witness length and monster
// count sit inside the floor band's ranges, that no monster starts within two
// tiles of the start and no gargoyles touch, that the floor names a main
// pattern it holds and one chest per day, and that a route taking the chest
// (gen.ChestWitness) also clears under every relic. It counts every failure.
// -variety checks a span of days: consecutive days play different main-pattern
// sets, and no floor repeats (canonical hash). -beam-sample runs cmd/solve's
// beam search on a spread of floors and compares its best route with the
// witness.
package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"torchbeat/wasm/gen"
	"torchbeat/wasm/sim"
)

// bandRange is what -prove accepts for a floor band: witness length in beats
// and monster count (gargoyles included).
type bandRange struct {
	name             string
	minLen, maxLen   int
	minMons, maxMons int
}

var bandRanges = [4]bandRange{
	{"warmup 1-3", 10, 50, 0, 3},
	{"combos 4-7", 15, 80, 1, 6},
	{"hard 8-9", 20, 100, 3, 7},
	{"finale 10", 20, 120, 3, 10},
}

func bandOf(n int) int {
	switch {
	case n <= 3:
		return 0
	case n <= 7:
		return 1
	case n <= 9:
		return 2
	}
	return 3
}

func parseDay(s string) (uint32, error) {
	if d, err := strconv.ParseUint(s, 10, 32); err == nil {
		return uint32(d), nil
	}
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return 0, fmt.Errorf("day %q: want YYYY-MM-DD or a day number", s)
	}
	return gen.DayOf(t.Unix()), nil
}

func dateOf(day uint32) string {
	return time.Unix(int64(day)*86400, 0).UTC().Format("2006-01-02")
}

func mustParse(f gen.Floor) (sim.Map, error) {
	m, why := sim.Parse(f.Grid, f.Props, f.Objective)
	if why == "" {
		why = sim.Validate(&m)
	}
	if why != "" {
		return m, fmt.Errorf("map rejected: %s", why)
	}
	return m, nil
}

// check verifies one floor for -prove.
func check(day uint32, n int, f gen.Floor) error {
	m, err := mustParse(f)
	if err != nil {
		return err
	}
	for relic := uint8(0); relic <= 2; relic++ {
		r := sim.RunFrom(&m, relic, 1, f.Witness)
		if !r.Cleared || r.Damage != 0 {
			return fmt.Errorf("relic %d: witness %s at beat %d (damage %d)", relic, r.Reason, r.Beats, r.Damage)
		}
	}
	br := bandRanges[bandOf(n)]
	if l := len(f.Witness); l < br.minLen || l > br.maxLen {
		return fmt.Errorf("witness length %d outside %s range %d-%d", l, br.name, br.minLen, br.maxLen)
	}
	if k := int(m.NMons); k < br.minMons || k > br.maxMons {
		return fmt.Errorf("%d monsters outside %s range %d-%d", k, br.name, br.minMons, br.maxMons)
	}
	if (f.Objective == "SLAY") != (n == gen.Floors) {
		return fmt.Errorf("objective %s on floor %d", f.Objective, n)
	}
	if f.Pattern >= gen.NumPatterns {
		return fmt.Errorf("pattern %d: the main pattern was never placed", f.Pattern)
	}
	if f.HasChest != strings.Contains(f.Grid, "C") {
		return fmt.Errorf("HasChest %v disagrees with the grid", f.HasChest)
	}
	if err := spacing(&m); err != nil {
		return err
	}
	if f.HasChest {
		// The chest must not strand the hero: a route that opens it must
		// still clear, checked on the engine.
		w := gen.ChestWitness(day, uint8(n))
		if w == "" {
			return fmt.Errorf("no route takes the chest and clears")
		}
		for relic := uint8(0); relic <= 2; relic++ {
			r := sim.RunFrom(&m, relic, 1, w)
			if !r.Cleared || r.Damage != 0 || !r.Chest {
				return fmt.Errorf("relic %d: chest route %s, damage %d, chest %v", relic, r.Reason, r.Damage, r.Chest)
			}
		}
	}
	return nil
}

// spacing checks that no monster starts within two tiles (Chebyshev) of the
// start and no two gargoyles touch.
func spacing(m *sim.Map) error {
	cheb := func(x0, y0, x1, y1 int8) int {
		dx, dy := int(x0-x1), int(y0-y1)
		if dx < 0 {
			dx = -dx
		}
		if dy < 0 {
			dy = -dy
		}
		if dx > dy {
			return dx
		}
		return dy
	}
	for i := 0; i < int(m.NMons); i++ {
		a := m.Mons[i]
		if cheb(a.X, a.Y, m.StartX, m.StartY) <= 2 {
			return fmt.Errorf("monster at (%d,%d) within 2 of the start", a.X, a.Y)
		}
		for j := i + 1; j < int(m.NMons); j++ {
			b := m.Mons[j]
			if a.Kind == sim.KGargoyle && b.Kind == sim.KGargoyle && cheb(a.X, a.Y, b.X, b.Y) <= 1 {
				return fmt.Errorf("gargoyles touch at (%d,%d) and (%d,%d)", a.X, a.Y, b.X, b.Y)
			}
		}
	}
	return nil
}

func prove(from, to uint32) bool {
	start := time.Now()
	floors := 0
	var longest [4]int
	shortest := [4]int{999, 999, 999, 999}
	var mons [4][2]int // min, max
	var monSum, monN [4]int
	for b := range mons {
		mons[b][0] = 99
	}
	failures := 0
	fail := func(day uint32, n int, f gen.Floor, err error) {
		failures++
		if failures <= 5 {
			fmt.Printf("FAIL day %d (%s) floor %d [%s]: %v\n%s\nprops %q witness %s\n",
				day, dateOf(day), n, gen.PatternName(f.Pattern), err, f.Grid, f.Props, f.Witness)
		} else {
			fmt.Printf("FAIL day %d (%s) floor %d [%s]: %v\n", day, dateOf(day), n, gen.PatternName(f.Pattern), err)
		}
	}
	for day := from; day <= to; day++ {
		chests := 0
		for n := 1; n <= gen.Floors; n++ {
			f := gen.Make(day, uint8(n))
			floors++
			if f.HasChest {
				chests++
				if n < 4 || n > 7 {
					fail(day, n, f, fmt.Errorf("chest on floor %d", n))
				}
			}
			if err := check(day, n, f); err != nil {
				fail(day, n, f, err)
				continue
			}
			b := bandOf(n)
			if len(f.Witness) > longest[b] {
				longest[b] = len(f.Witness)
			}
			if len(f.Witness) < shortest[b] {
				shortest[b] = len(f.Witness)
			}
			k := len(f.Props)
			monSum[b] += k
			monN[b]++
			if k < mons[b][0] {
				mons[b][0] = k
			}
			if k > mons[b][1] {
				mons[b][1] = k
			}
		}
		if chests != 1 {
			failures++
			fmt.Printf("FAIL day %d (%s): %d chests, want 1\n", day, dateOf(day), chests)
		}
	}
	fmt.Printf("prove: %d floors (%d days, %s to %s) x 3 relics, failures %d, %s\n",
		floors, to-from+1, dateOf(from), dateOf(to), failures, time.Since(start).Round(time.Millisecond))
	ok := failures == 0
	for b, br := range bandRanges {
		mean := float64(monSum[b]) / float64(monN[b])
		fmt.Printf("  %-11s witness %d-%d beats, monsters %d-%d (mean %.2f)\n", br.name, shortest[b], longest[b], mons[b][0], mons[b][1], mean)
		if b > 0 && monSum[b]*monN[b-1] < monSum[b-1]*monN[b] {
			fmt.Printf("  FAIL: %s averages fewer monsters than the band before\n", br.name)
			ok = false
		}
	}
	return ok
}

func variety(from uint32, days int) bool {
	sets := map[uint32]int{}
	lineups := map[string]bool{}
	hashes := map[uint32]string{}
	var prev uint32
	ok := true
	for d := 0; d < days; d++ {
		day := from + uint32(d)
		var set uint32
		var lineup []byte
		for n := 1; n <= gen.Floors; n++ {
			f := gen.Make(day, uint8(n))
			set |= 1 << f.Pattern
			lineup = append(lineup, 'a'+f.Pattern)
			m, err := mustParse(f)
			if err != nil {
				fmt.Printf("day %d floor %d: %v\n", day, n, err)
				return false
			}
			h := sim.CanonHash(&m)
			key := fmt.Sprintf("%s floor %d", dateOf(day), n)
			if other, dup := hashes[h]; dup {
				fmt.Printf("repeated floor hash %08x: %s and %s\n", h, other, key)
				ok = false
			}
			hashes[h] = key
		}
		if d > 0 && set == prev {
			fmt.Printf("%s plays the same main-pattern set as the day before\n", dateOf(day))
			ok = false
		}
		prev = set
		sets[set]++
		lineups[string(lineup)] = true
	}
	most := 0
	for _, c := range sets {
		if c > most {
			most = c
		}
	}
	fmt.Printf("variety: %d days from %s: %d distinct main-pattern sets (most frequent on %d days), %d distinct floor lineups, %d distinct floors, consecutive days differ: %v\n",
		days, dateOf(from), len(sets), most, len(lineups), len(hashes), ok)
	return ok
}

func monsterCount(f gen.Floor) int {
	return len(f.Props)
}

func ascii(day uint32) {
	fmt.Printf("Daily Descent %s (day %d)\n\n", dateOf(day), day)
	for n := 1; n <= gen.Floors; n++ {
		f := gen.Make(day, uint8(n))
		m, err := mustParse(f)
		if err != nil {
			fmt.Printf("floor %d: %v\n", n, err)
			continue
		}
		chest := ""
		if f.HasChest {
			chest = ", chest"
		}
		fmt.Printf("floor %d: %s, %s, %dx%d, %d monsters, witness %d beats%s\n%s\nprops %q\nwitness %s\n\n",
			n, gen.PatternName(f.Pattern), f.Objective, m.W, m.H, monsterCount(f), len(f.Witness), chest,
			f.Grid, f.Props, f.Witness)
	}
}

// beamSample runs cmd/solve -beam on count floors spread over the days from
// from, comparing the solver's best zero-damage route with the witness.
func beamSample(from uint32, count, beam int) bool {
	dir, err := os.MkdirTemp("", "descent-beam")
	if err != nil {
		fmt.Println(err)
		return false
	}
	defer os.RemoveAll(dir)
	bin := filepath.Join(dir, "solve")
	if out, err := exec.Command("go", "build", "-o", bin, "./cmd/solve").CombinedOutput(); err != nil {
		fmt.Printf("build solve: %v\n%s", err, out)
		return false
	}
	flagged := 0
	var sumW, sumS, solved int
	fmt.Printf("%-12s %5s %-15s %7s %7s %s\n", "date", "floor", "pattern", "witness", "solver", "note")
	for i := 0; i < count; i++ {
		day := from + uint32(i*7/gen.Floors)
		n := 1 + (i*3)%gen.Floors
		f := gen.Make(day, uint8(n))
		path := filepath.Join(dir, fmt.Sprintf("f%d.txt", i))
		room := fmt.Sprintf("objective: %s\nprops: %s\nproof: %s\ngrid:\n%s\n", f.Objective, f.Props, f.Witness, f.Grid)
		if err := os.WriteFile(path, []byte(room), 0o644); err != nil {
			fmt.Println(err)
			return false
		}
		out, _ := exec.Command(bin, "-beam", strconv.Itoa(beam), "-maxdmg", "0", "-depth", "240", path).CombinedOutput()
		best := -1
		for _, line := range strings.Split(string(out), "\n") {
			if strings.HasPrefix(line, "log ") {
				best = len(strings.TrimSpace(strings.TrimPrefix(line, "log ")))
			}
		}
		note := ""
		solver := "none"
		if best >= 0 {
			solver = strconv.Itoa(best)
			sumW += len(f.Witness)
			sumS += best
			solved++
			if best*2 < len(f.Witness) {
				note = "FLAG: solver under half the witness"
				flagged++
			}
		} else {
			note = "beam found no flawless clear (witness still clears)"
		}
		fmt.Printf("%-12s %5d %-15s %7d %7s %s\n", dateOf(day), n, gen.PatternName(f.Pattern), len(f.Witness), solver, note)
	}
	if solved > 0 {
		fmt.Printf("beam %d: %d/%d solved, mean witness %.1f beats, mean solver %.1f beats (%.0f%%), flagged %d\n",
			beam, solved, count, float64(sumW)/float64(solved), float64(sumS)/float64(solved),
			100*float64(sumS)/float64(sumW), flagged)
	}
	return flagged == 0
}

// heavy ranks the floors from -from to -to by the engine work of replaying
// their witness (per beat: a base cost, each live monster, each projectile in
// flight), which is what a reveal's replay pays for, and prints the top ones
// with their witness. It is a quick Go-side proxy; cmd/gasrank measures every
// floor's gas in Gno, and the gas filetests pin its worst floors.
func heavy(from, to uint32, top int) {
	type rec struct {
		day     uint32
		n, work int
		f       gen.Floor
	}
	var recs []rec
	for day := from; day <= to; day++ {
		for n := 1; n <= gen.Floors; n++ {
			f := gen.Make(day, uint8(n))
			m, err := mustParse(f)
			if err != nil {
				continue
			}
			g := sim.NewGame(&m, 0)
			work := int(m.W) * int(m.H)
			for i := 0; i < len(f.Witness); i++ {
				g.Step(f.Witness[i] - '0')
				live := 0
				for j := 0; j < int(g.NMons); j++ {
					if g.Mons[j].Alive {
						live++
					}
				}
				work += 20 + 10*live + 5*int(g.NProjs)
			}
			recs = append(recs, rec{day, n, work, f})
		}
	}
	sort.Slice(recs, func(i, j int) bool { return recs[i].work > recs[j].work })
	for i := 0; i < top && i < len(recs); i++ {
		r := recs[i]
		fmt.Printf("work %d day %d (%s) floor %d %s, %d monsters, witness %s\n", r.work, r.day, dateOf(r.day), r.n,
			gen.PatternName(r.f.Pattern), len(r.f.Props), r.f.Witness)
	}
}

func main() {
	dayFlag := flag.String("day", "", "day to show (YYYY-MM-DD or day number)")
	showASCII := flag.Bool("ascii", false, "print the day's floors")
	doProve := flag.Bool("prove", false, "prove every floor from -from to -to")
	fromFlag := flag.String("from", "2026-11-26", "first day")
	toFlag := flag.String("to", "2030-12-31", "last day")
	varietyDays := flag.Int("variety", 0, "check variety over this many days from -from")
	beamN := flag.Int("beam-sample", 0, "run the beam solver on this many floors from -from")
	beamW := flag.Int("beam", 3000, "beam width for -beam-sample")
	heavyN := flag.Int("heavy", 0, "print the N floors from -from to -to whose witness replay does the most engine work")
	flag.Parse()

	from, err := parseDay(*fromFlag)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	to, err := parseDay(*toFlag)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	ok := true
	if *dayFlag != "" {
		day, err := parseDay(*dayFlag)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		if *showASCII {
			ascii(day)
		}
	}
	if *doProve {
		ok = prove(from, to) && ok
	}
	if *varietyDays > 0 {
		ok = variety(from, *varietyDays) && ok
	}
	if *beamN > 0 {
		ok = beamSample(from, *beamN, *beamW) && ok
	}
	if *heavyN > 0 {
		heavy(from, to, *heavyN)
	}
	if !ok {
		os.Exit(1)
	}
}
