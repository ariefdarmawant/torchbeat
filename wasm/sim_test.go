// Run ./build.sh first on a fresh checkout: it generates wasm/sim/ from the Gno
// sources, which this package imports.

package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"strconv"
	"testing"

	"torchbeat/wasm/sim"
)

type vecResult struct {
	Cleared  bool   `json:"cleared"`
	Beats    uint16 `json:"beats"`
	Damage   uint8  `json:"damage"`
	Kills    uint8  `json:"kills"`
	Chest    bool   `json:"chest"`
	Route    uint32 `json:"route"`
	FailBeat uint16 `json:"failBeat"`
	Reason   string `json:"reason"`
}

type vecRun struct {
	Grid       string    `json:"grid"`
	Props      string    `json:"props"`
	Objective  string    `json:"objective"`
	Relic      uint8     `json:"relic"`
	Log        string    `json:"log"`
	Result     vecResult `json:"result"`
	BeatHashes []uint32  `json:"beatHashes"`
}

type vecCommit struct {
	Owner    string `json:"owner"`
	RoomID   string `json:"roomID"`
	Relic    int    `json:"relic"`
	Log      string `json:"log"`
	Salt     string `json:"salt"`
	Preimage string `json:"preimage"`
	Hash     string `json:"hash"`
}

type vecFile struct {
	Runs    []vecRun    `json:"runs"`
	Commits []vecCommit `json:"commits"`
}

func loadVectors(t testing.TB) vecFile {
	t.Helper()
	data, err := os.ReadFile("../web/src/chain/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var f vecFile
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestVectors(t *testing.T) {
	f := loadVectors(t)
	if len(f.Runs) != 40 {
		t.Fatalf("want 40 run vectors, got %d", len(f.Runs))
	}
	cleared := 0
	for n, v := range f.Runs {
		m, why := sim.Parse(v.Grid, v.Props, v.Objective)
		if why != "" {
			t.Fatalf("vector %d: parse %q", n, why)
		}
		if why := sim.Validate(&m); why != "" {
			t.Fatalf("vector %d: validate %q", n, why)
		}
		r := sim.Run(&m, v.Relic, v.Log)
		got := vecResult{r.Cleared, r.Beats, r.Damage, r.Kills, r.Chest, r.RouteHash, r.FailBeat, r.Reason}
		if got != v.Result {
			t.Fatalf("vector %d: result %+v, want %+v", n, got, v.Result)
		}
		if r.Cleared {
			cleared++
		}
		var hashes []uint32
		if r.Reason != "empty" && r.Reason != "long" && r.Reason != "char" {
			g := sim.NewGame(&m, v.Relic)
			for i := 0; i < len(v.Log); i++ {
				g.Step(v.Log[i] - '0')
				hashes = append(hashes, g.StateHash())
				if g.Dead || g.Won {
					break
				}
			}
		}
		if len(hashes) != len(v.BeatHashes) {
			t.Fatalf("vector %d: %d beat hashes, want %d", n, len(hashes), len(v.BeatHashes))
		}
		for i := range hashes {
			if hashes[i] != v.BeatHashes[i] {
				t.Fatalf("vector %d: beat %d state hash %d, want %d", n, i, hashes[i], v.BeatHashes[i])
			}
		}
	}
	if cleared < 8 {
		t.Fatalf("only %d cleared vectors", cleared)
	}
}

func TestCommitVectors(t *testing.T) {
	f := loadVectors(t)
	if len(f.Commits) != 6 {
		t.Fatalf("want 6 commit vectors, got %d", len(f.Commits))
	}
	for n, c := range f.Commits {
		if len(c.Salt) != 32 {
			t.Fatalf("commit %d: salt length %d", n, len(c.Salt))
		}
		pre := "torchbeat/v1|" + c.Owner + "|" + c.RoomID + "|" + strconv.Itoa(c.Relic) + "|" + c.Log + "|" + c.Salt
		if pre != c.Preimage {
			t.Fatalf("commit %d: preimage %q, want %q", n, c.Preimage, pre)
		}
		sum := sha256.Sum256([]byte(pre))
		if hex.EncodeToString(sum[:]) != c.Hash {
			t.Fatalf("commit %d: hash mismatch", n)
		}
	}
}

// fuzzRNG is a small deterministic generator so one fuzz seed expands into a
// whole random Map.
type fuzzRNG struct{ s uint64 }

func (r *fuzzRNG) next() uint64 {
	r.s += 0x9E3779B97F4A7C15
	z := r.s
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	return z ^ (z >> 31)
}

func (r *fuzzRNG) intn(n int) int { return int(r.next()>>33) % n }

// randomMap builds a Map struct directly, bypassing Parse. Most maps are
// plausible (one start, one exit, monsters on distinct floor tiles) so Validate
// accepts them; a few fields are corrupted so it also sees broken ones.
func randomMap(r *fuzzRNG) sim.Map {
	var m sim.Map
	m.W = uint8(sim.MinW + r.intn(sim.MaxW-sim.MinW+1))
	m.H = uint8(sim.MinH + r.intn(sim.MaxH-sim.MinH+1))
	w, h := int(m.W), int(m.H)
	tiles := []uint8{sim.TFloor, sim.TFloor, sim.TFloor, sim.TFloor, sim.TFloor, sim.TFloor, sim.TWall, sim.TWall,
		sim.TPit, sim.TSpikes, sim.TCrumble}
	for i := 0; i < w*h; i++ {
		m.Tiles[i] = tiles[r.intn(len(tiles))]
	}
	sx, sy := r.intn(w), r.intn(h)
	m.StartX, m.StartY = int8(sx), int8(sy)
	m.Tiles[sy*w+sx] = sim.TStart
	ex := (sx + 1 + r.intn(w-1)) % w
	m.Tiles[sy*w+ex] = sim.TExit
	special := func(c uint8, n int) {
		for ; n > 0; n-- {
			i := r.intn(w * h)
			if t := m.Tiles[i]; t != sim.TStart && t != sim.TExit {
				m.Tiles[i] = c
			}
		}
	}
	special(sim.TPlate, r.intn(sim.MaxPlates+1))
	special(sim.TGate, r.intn(sim.MaxGates+1))
	special(sim.TChest, r.intn(2))
	m.NMons = uint8(r.intn(sim.MaxMonsters + 1))
	for i := 0; i < int(m.NMons); i++ {
		for {
			x, y := r.intn(w), r.intn(h)
			if t := m.Tiles[y*w+x]; t != sim.TFloor {
				if t != sim.TStart && t != sim.TExit && r.intn(6) == 0 {
					m.Tiles[y*w+x] = sim.TFloor
				} else {
					continue
				}
			}
			taken := false
			for j := 0; j < i; j++ {
				taken = taken || (m.Mons[j].X == int8(x) && m.Mons[j].Y == int8(y))
			}
			if taken {
				continue
			}
			k := uint8(1 + r.intn(4))
			hp := int8(1)
			if k == sim.KBrute {
				hp = 2
			} else if k == sim.KGargoyle {
				hp = 0
			}
			m.Mons[i] = sim.Mon{Kind: k, X: int8(x), Y: int8(y), HP: hp, Facing: uint8(r.intn(4)), Phase: uint8(r.intn(4))}
			break
		}
	}
	m.Obj = uint8(r.intn(2))
	m.HasChest = r.intn(2) == 0
	switch r.intn(12) {
	case 0:
		m.NMons = uint8(r.intn(24))
	case 1:
		m.Mons[r.intn(sim.MaxMonsters)].HP = int8(r.intn(5))
	case 2:
		m.Tiles[r.intn(w*h)] = 'x'
	case 3:
		m.Obj = uint8(r.intn(256))
	}
	return m
}

func digitLog(r *fuzzRNG, n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte('0' + r.intn(9))
	}
	return string(b)
}

// FuzzRun checks that Run never panics on any map Parse or Validate accepts,
// whether the map came from text or was built field by field.
func FuzzRun(f *testing.F) {
	f.Add("#######\n#@...E#\n#.s...#\n#.....#\n#..^..#\n#.....#\n#######", "0", "EXIT", uint8(0), "2222", int64(1))
	f.Add("#######\n#@.a.E#\n#.....#\n#..b..#\n#.....#\n#g....#\n#######", "045", "SLAY", uint8(1), "6666666", int64(2))
	f.Add("#######\n#@_.|E#\n#.....#\n#.~...#\n#.%...#\n#C....#\n#######", "", "EXIT", uint8(2), "2222222244", int64(3))
	f.Fuzz(func(t *testing.T, grid, props, objective string, relic uint8, log string, seed int64) {
		r := &fuzzRNG{s: uint64(seed)}
		logs := []string{log, digitLog(r, 1+r.intn(sim.MaxBeats)), digitLog(r, sim.MaxBeats)}

		if m, why := sim.Parse(grid, props, objective); why == "" {
			if v := sim.Validate(&m); v != "" {
				t.Fatalf("Parse accepted a map Validate rejects (%q)", v)
			}
			for _, l := range logs {
				mm := m
				sim.Run(&mm, relic, l)
			}
		}

		m := randomMap(r)
		if sim.Validate(&m) == "" {
			for _, l := range logs {
				mm := m
				sim.Run(&mm, relic, l)
			}
		}
	})
}
