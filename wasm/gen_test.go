// Run ./build.sh first on a fresh checkout: it generates wasm/gen/ from the Gno
// sources, which this test imports.

package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"
	"testing"

	"torchbeat/wasm/gen"
)

// parityFile is the Gno filetest whose golden output is the Gno build's floors
// for 30 days; gno test checks the Gno side against it.
const parityFile = "../gno/p/tbdev/torchbeat/gen/filetests/z_parity_filetest.gno"

// goldenLines returns the lines of a filetest's "// Output:" block.
func goldenLines(t *testing.T, path string) []string {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []string
	in := false
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case line == "// Output:":
			in = true
		case in && strings.HasPrefix(line, "// "):
			out = append(out, strings.TrimPrefix(line, "// "))
		case in:
			in = false
		}
	}
	if err := sc.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// TestParityWithGno checks that the Go copy of gen makes the same floors,
// witnesses included, as the Gno build for the 30 days the filetest covers.
func TestParityWithGno(t *testing.T) {
	want := goldenLines(t, parityFile)
	if len(want) != 30*gen.Floors {
		t.Fatalf("%s: %d golden lines, want %d", parityFile, len(want), 30*gen.Floors)
	}
	i := 0
	for d := uint32(20783); d < 20783+30; d++ {
		for n := uint8(1); n <= gen.Floors; n++ {
			f := gen.Make(d, n)
			chest := 0
			if f.HasChest {
				chest = 1
			}
			s := f.Grid + "|" + f.Props + "|" + f.Objective + "|" + f.Witness
			h := uint32(2166136261)
			for j := 0; j < len(s); j++ {
				h = (h ^ uint32(s[j])) * 16777619
			}
			got := fmt.Sprintf("%d %d %d %d %x", d, n, f.Pattern, chest, h)
			if got != want[i] {
				t.Fatalf("day %d floor %d: Go makes %q, Gno made %q", d, n, got, want[i])
			}
			i++
		}
	}
}
