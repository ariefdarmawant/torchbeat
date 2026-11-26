package main

import torchbeat "gno.land/r/tbdev/torchbeat/v1"

// The read API is callable from a non-realm package without crossing.
func main() {
	println(torchbeat.Verify("gno.land/r/alice/nowhere", "2222", 0, ""))
	println(torchbeat.Verify("gno.land/r/alice/nowhere", "9", 0, ""))
	println(torchbeat.PlayerData("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"))
	println(torchbeat.Board("gno.land/r/alice/nowhere"))
	println(torchbeat.HasCleared("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5", "gno.land/r/alice/nowhere"))
	println(torchbeat.RoomsCleared("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"), torchbeat.Renown("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"))
}

// Output:
// {"ok":false,"reason":"unknown","beat":0}
// {"ok":false,"reason":"log","beat":0}
// {"renown":0,"relics":0,"stars":0,"cleared":0,"rooms":[]}
// []
// false
// 0 0
