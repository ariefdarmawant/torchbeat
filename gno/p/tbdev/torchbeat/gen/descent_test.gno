package gen

import "testing"

func TestChestRelic(t *testing.T) {
	cases := []struct {
		day  uint32
		want uint8
	}{
		{0, 1}, {1, 2}, {20783, 2}, {20784, 1}, {4294967295, 2},
	}
	for _, c := range cases {
		if got := ChestRelic(c.day); got != c.want {
			t.Errorf("ChestRelic(%d) = %d, want %d", c.day, got, c.want)
		}
	}
}

// Every witness fits the descent's log cap, which sits under the engine's.
func TestDescentMaxBeats(t *testing.T) {
	if DescentMaxBeats != 240 {
		t.Fatalf("DescentMaxBeats = %d, want 240", DescentMaxBeats)
	}
	s := floors(t)
	for d := 0; d < testDays; d++ {
		for n := 0; n < Floors; n++ {
			if l := len(s[d][n].Witness); l > DescentMaxBeats {
				t.Errorf("day %d floor %d: witness %d beats > %d", testDay0+uint32(d), n+1, l, DescentMaxBeats)
			}
		}
	}
}
