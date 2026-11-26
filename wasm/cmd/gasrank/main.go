// Command gasrank measures, in Gno, what a descent reveal pays to generate and
// check each floor: Layout+Parse (generation), and Layout+Parse plus the
// replay of the floor's witness at relic 2 (the realm path the gas filetests
// pin). It covers every floor of the range, so the pins are the true worst.
//
// Run it from the wasm directory after build.sh, with the gno toolchain on
// PATH and GNOROOT set:
//
//	go run ./cmd/gasrank -from 2026-11-26 -to 2030-12-31
//
// For each chunk of floors it writes a scratch Gno package of one unit test
// per measurement into the Gno workspace (imports resolve only there), runs
// gno test -v, reads each test's "--- GAS:" line and subtracts an empty
// test's gas, then deletes the package. Gno unit-test gas leaves out package
// loading, so it ranks floors; the filetests then pin the exact figures.
package main

import (
	"bufio"
	"bytes"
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
)

// scratchDir is the scratch package; scratchPath its import path.
const (
	scratchDir  = "../gno/p/tbdev/torchbeat/zzgasrank"
	scratchPath = "gno.land/p/tbdev/torchbeat/zzgasrank"
)

type floor struct {
	day           uint32
	n             int
	pattern       string
	witness       string
	layout, realm int64 // Layout+Parse; Layout+Parse+replay
}

func (f *floor) perBeat() float64 {
	return float64(f.realm-f.layout) / float64(len(f.witness))
}

func dayOf(s string) (uint32, error) {
	if d, err := strconv.ParseUint(s, 10, 32); err == nil {
		return uint32(d), nil
	}
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return 0, err
	}
	return gen.DayOf(t.Unix()), nil
}

func date(day uint32) string {
	return time.Unix(int64(day)*86400, 0).UTC().Format("2006-01-02")
}

// writeChunk writes the scratch package's test file for fs.
func writeChunk(fs []*floor) error {
	var b bytes.Buffer
	b.WriteString("package zzgasrank\n\nimport (\n\t\"testing\"\n\n\t\"gno.land/p/tbdev/torchbeat/gen\"\n\t\"gno.land/p/tbdev/torchbeat/sim\"\n)\n\n")
	b.WriteString("func layout(d uint32, n uint8) {\n\tf := gen.Layout(d, n)\n\tsim.Parse(f.Grid, f.Props, f.Objective)\n}\n\n")
	b.WriteString("func realmPath(d uint32, n uint8, w string) {\n\tf := gen.Layout(d, n)\n\tm, _ := sim.Parse(f.Grid, f.Props, f.Objective)\n\tsim.RunFrom(&m, 2, 1, w)\n}\n\n")
	b.WriteString("func TestBase(t *testing.T) {}\n")
	for _, f := range fs {
		fmt.Fprintf(&b, "func TestL_%d_%d(t *testing.T) { layout(%d, %d) }\n", f.day, f.n, f.day, f.n)
		fmt.Fprintf(&b, "func TestR_%d_%d(t *testing.T) { realmPath(%d, %d, %q) }\n", f.day, f.n, f.day, f.n, f.witness)
	}
	if err := os.WriteFile(filepath.Join(scratchDir, "gnomod.toml"),
		[]byte("module = \""+scratchPath+"\"\ngno = \"0.9\"\n"), 0o644); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(scratchDir, "probe_test.gno"), b.Bytes(), 0o644)
}

// runChunk runs the scratch package's tests and fills in fs's gas.
func runChunk(fs []*floor) error {
	cmd := exec.Command("gno", "test", "-v", "./p/tbdev/torchbeat/zzgasrank")
	cmd.Dir = "../gno"
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("gno test: %v\n%s", err, out)
	}
	gas := map[string]int64{}
	test := ""
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "=== RUN   ") {
			test = strings.TrimPrefix(line, "=== RUN   ")
		} else if strings.HasPrefix(line, "--- GAS:") && test != "" {
			v, err := strconv.ParseInt(strings.TrimSpace(strings.TrimPrefix(line, "--- GAS:")), 10, 64)
			if err != nil {
				return err
			}
			gas[test] = v
			test = ""
		}
	}
	base, ok := gas["TestBase"]
	if !ok {
		return fmt.Errorf("no gas for TestBase:\n%s", out)
	}
	for _, f := range fs {
		l, okL := gas[fmt.Sprintf("TestL_%d_%d", f.day, f.n)]
		r, okR := gas[fmt.Sprintf("TestR_%d_%d", f.day, f.n)]
		if !okL || !okR {
			return fmt.Errorf("day %d floor %d: no gas line", f.day, f.n)
		}
		f.layout, f.realm = l-base, r-base
	}
	return nil
}

func main() {
	fromF := flag.String("from", "2026-11-26", "first day (YYYY-MM-DD or day number)")
	toF := flag.String("to", "2030-12-31", "last day")
	top := flag.Int("top", 20, "rows per ranking")
	chunk := flag.Int("chunk", 500, "floors per gno test run")
	flag.Parse()
	from, err := dayOf(*fromF)
	if err == nil {
		var to uint32
		if to, err = dayOf(*toF); err == nil {
			err = run(from, to, *top, *chunk)
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(from, to uint32, top, chunk int) error {
	if _, err := os.Stat(scratchDir); err == nil {
		return fmt.Errorf("%s exists: remove it (a run left it behind)", scratchDir)
	}
	if err := os.Mkdir(scratchDir, 0o755); err != nil {
		return err
	}
	defer os.RemoveAll(scratchDir)
	start := time.Now()
	var all []*floor
	for day := from; day <= to; day++ {
		for n := 1; n <= gen.Floors; n++ {
			f := gen.Make(day, uint8(n))
			if f.Witness == "" {
				return fmt.Errorf("day %d floor %d has no witness", day, n)
			}
			all = append(all, &floor{day: day, n: n, pattern: gen.PatternName(f.Pattern), witness: f.Witness})
		}
	}
	for i := 0; i < len(all); i += chunk {
		j := i + chunk
		if j > len(all) {
			j = len(all)
		}
		if err := writeChunk(all[i:j]); err != nil {
			return err
		}
		if err := runChunk(all[i:j]); err != nil {
			return err
		}
		fmt.Fprintf(os.Stderr, "measured %d/%d floors\n", j, len(all))
	}
	fmt.Printf("gasrank: %d floors (%s to %s), every one measured, %s; gas per unit test, package loading excluded\n\n",
		len(all), date(from), date(to), time.Since(start).Round(time.Second))
	table := func(title string, less func(a, b *floor) bool) {
		sort.SliceStable(all, func(i, j int) bool { return less(all[i], all[j]) })
		fmt.Printf("%s\n| # | date | day | floor | pattern | beats | Layout+Parse | +replay (realm) | replay/beat |\n|---|---|---|---|---|---|---|---|---|\n", title)
		for i := 0; i < top && i < len(all); i++ {
			f := all[i]
			fmt.Printf("| %d | %s | %d | %d | %s | %d | %d | %d | %.0f |\n", i+1, date(f.day), f.day, f.n, f.pattern,
				len(f.witness), f.layout, f.realm, f.perBeat())
		}
		fmt.Println()
	}
	table("Worst realm path (Layout+Parse+witness replay):", func(a, b *floor) bool { return a.realm > b.realm })
	table("Worst Layout+Parse:", func(a, b *floor) bool { return a.layout > b.layout })
	table("Worst replay cost per beat:", func(a, b *floor) bool { return a.perBeat() > b.perBeat() })
	return nil
}
