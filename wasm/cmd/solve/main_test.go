package main

import (
	"strings"
	"testing"

	"torchbeat/wasm/sim"
)

const corridor = `objective: EXIT
props:
grid:
#########
#@.....E#
#.......#
#.......#
#.......#
#^......#
#########

solution: walk east
`

func TestParseRoomFile(t *testing.T) {
	rf, err := parseRoomFile(corridor)
	if err != nil {
		t.Fatal(err)
	}
	if rf.Objective != "EXIT" || rf.Props != "" {
		t.Fatalf("header: %+v", rf)
	}
	if strings.Count(rf.Grid, "\n") != 6 || !strings.HasPrefix(rf.Grid, "#########\n#@") {
		t.Fatalf("grid: %q", rf.Grid)
	}
	if _, err := parseRoomFile("props: 0\n"); err == nil {
		t.Fatal("missing grid accepted")
	}
}

func TestSolveFindsShortest(t *testing.T) {
	rf, err := parseRoomFile(corridor)
	if err != nil {
		t.Fatal(err)
	}
	m, why := sim.Parse(rf.Grid, rf.Props, rf.Objective)
	if why != "" {
		t.Fatal(why)
	}
	sol, ok := solve(&m, options{maxDepth: 40})
	if !ok {
		t.Fatal("no solution")
	}
	// Six tiles east: one dash (two tiles) and four steps.
	if len(sol.Log) != 5 || sol.Result.Beats != 5 || !sol.Result.Cleared {
		t.Fatalf("got %q %+v", sol.Log, sol.Result)
	}
	if strings.Count(sol.Log, "6") != 1 || strings.Count(sol.Log, "2") != 4 {
		t.Fatalf("log %q", sol.Log)
	}
}

func TestSolveChestAndUnsolvable(t *testing.T) {
	grid := "#########\n#@.....E#\n#.......#\n#...C...#\n#.......#\n#^......#\n#########"
	m, _ := sim.Parse(grid, "", "EXIT")
	sol, ok := solve(&m, options{maxDepth: 40, needChest: true})
	if !ok || !sol.Result.Chest {
		t.Fatalf("chest route: %v %+v", ok, sol.Result)
	}
	walled := "#########\n#@..#..E#\n#...#...#\n#...#...#\n#...#...#\n#^..#...#\n#########"
	m2, _ := sim.Parse(walled, "", "EXIT")
	if _, ok := solve(&m2, options{maxDepth: 30}); ok {
		t.Fatal("walled room solved")
	}
}

func TestSolveNoDash(t *testing.T) {
	rf, _ := parseRoomFile(corridor)
	m, _ := sim.Parse(rf.Grid, rf.Props, rf.Objective)
	sol, ok := solve(&m, options{maxDepth: 40, noDash: true})
	if !ok || sol.Log != "222222" {
		t.Fatalf("no-dash route: %v %q", ok, sol.Log)
	}
}
