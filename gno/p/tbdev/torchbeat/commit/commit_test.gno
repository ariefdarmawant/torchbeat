package commit

import "testing"

type vector struct {
	owner, roomID string
	relic         int
	log, salt     string
	preimage      string
	hash          string
}

// Vectors computed by the Go reference in web/src/chain/vectors.json.
var vectors = []vector{
	{"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5", "gno.land/r/tbdev/torchbeat/rooms/cellar", 0, "62233733", "5efa272c16861206ee5d9ad35c3b26f0",
		"torchbeat/v1|g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5|gno.land/r/tbdev/torchbeat/rooms/cellar|0|62233733|5efa272c16861206ee5d9ad35c3b26f0",
		"fe6a84b18aaa0a156d7ad270425e3492fec6957f55c36c8b658b7e7d68ca0f9f"},
	{"g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq", "gno.land/r/tbdev/torchbeat/rooms/cellar", 2, "622332233", "dfa15b2488f3fab14bbb53ffb3f6087d",
		"torchbeat/v1|g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq|gno.land/r/tbdev/torchbeat/rooms/cellar|2|622332233|dfa15b2488f3fab14bbb53ffb3f6087d",
		"5ec1da64f5675d58a51067e7c9b1e5944c786b7d87c34732a0cb26ca89c38471"},
	{"g125t352u4pt3kkgqshm92j7wmr9u6yecavhkvzq", "gno.land/r/tbdev/torchbeat/rooms/gallery", 1, "27216227", "d07fa422c7c9b158d3431d88917dbb16",
		"torchbeat/v1|g125t352u4pt3kkgqshm92j7wmr9u6yecavhkvzq|gno.land/r/tbdev/torchbeat/rooms/gallery|1|27216227|d07fa422c7c9b158d3431d88917dbb16",
		"9203dca26de2e02585bedfe8a11a1311353eab8cb9bbc284022b9563bde7c2ea"},
	{"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5", "gno.land/r/tbdev/torchbeat/rooms/gallery", 1, "453362", "918c15a65fb982a32cbc141c694fe77d",
		"torchbeat/v1|g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5|gno.land/r/tbdev/torchbeat/rooms/gallery|1|453362|918c15a65fb982a32cbc141c694fe77d",
		"975ba410b4f9beff4f2c68f7113b90292353a16bc65d250741007dec83d2e0e5"},
	{"g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq", "gno.land/r/tbdev/torchbeat/rooms/spillway", 0, "23", "7daed13d2b5da6e2431942a340a39c73",
		"torchbeat/v1|g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq|gno.land/r/tbdev/torchbeat/rooms/spillway|0|23|7daed13d2b5da6e2431942a340a39c73",
		"8069650195d8160fc641562eb7afe39fd3caddaf72e809ac999662d0c0eeae52"},
	{"g125t352u4pt3kkgqshm92j7wmr9u6yecavhkvzq", "gno.land/r/tbdev/torchbeat/rooms/spillway", 2, "834444448", "57667d206383469dfeb611600b681732",
		"torchbeat/v1|g125t352u4pt3kkgqshm92j7wmr9u6yecavhkvzq|gno.land/r/tbdev/torchbeat/rooms/spillway|2|834444448|57667d206383469dfeb611600b681732",
		"b4dd2146835470cbbcd290d249ed3ede4c647eea4e465d3550a2f73237ba7b7f"},
}

func TestVectors(t *testing.T) {
	for i, v := range vectors {
		if got := Preimage(v.owner, v.roomID, v.relic, v.log, v.salt); got != v.preimage {
			t.Fatalf("vector %d preimage: got %q want %q", i, got, v.preimage)
		}
		if got := Hash(v.owner, v.roomID, v.relic, v.log, v.salt); got != v.hash {
			t.Fatalf("vector %d hash: got %s want %s", i, got, v.hash)
		}
	}
}

func TestHashBindsEveryField(t *testing.T) {
	v := vectors[0]
	base := Hash(v.owner, v.roomID, v.relic, v.log, v.salt)
	for name, h := range map[string]string{
		"owner": Hash("g1other", v.roomID, v.relic, v.log, v.salt),
		"room":  Hash(v.owner, "other", v.relic, v.log, v.salt),
		"relic": Hash(v.owner, v.roomID, v.relic+1, v.log, v.salt),
		"log":   Hash(v.owner, v.roomID, v.relic, v.log+"1", v.salt),
		"salt":  Hash(v.owner, v.roomID, v.relic, v.log, "00"+v.salt[2:]),
	} {
		if h == base {
			t.Fatalf("changing %s did not change the hash", name)
		}
	}
	if Hash(v.owner, v.roomID, v.relic, v.log, v.salt) != base {
		t.Fatal("hash not deterministic")
	}
}

func TestCheckReveal(t *testing.T) {
	const maxAge = 600
	e := Entry{Hash: "abc", Height: 100}
	cases := []struct {
		name   string
		e      Entry
		height int64
		got    string
		want   string
	}{
		{"none", Entry{}, 101, "abc", "none"},
		{"none beats early", Entry{}, 0, "", "none"},
		{"same block", e, 100, "abc", "early"},
		{"before commit", e, 99, "abc", "early"},
		{"first ok height", e, 101, "abc", ""},
		{"last ok height", e, 700, "abc", ""},
		{"expired", e, 701, "abc", "expired"},
		{"expired beats mismatch", e, 701, "x", "expired"},
		{"early beats mismatch", e, 100, "x", "early"},
		{"mismatch", e, 101, "x", "mismatch"},
		{"mismatch empty", e, 300, "", "mismatch"},
	}
	for _, c := range cases {
		if got := CheckReveal(c.e, c.height, maxAge, c.got); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
}
