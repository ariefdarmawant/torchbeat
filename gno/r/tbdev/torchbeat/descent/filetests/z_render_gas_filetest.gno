package main

import (
	"strings"
	"testing"
	"time"

	"gno.land/r/tbdev/torchbeat/descent"
)

// The home page on 2027-09-22 (day 21083), whose floor 10 costs the most to
// draw (gen's z_gas_layout_filetest.gno): the map is one Layout and Parse
// with no replay, far under a query's gas ceiling.
func main() {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(21083*86400+43200, 0)
	testing.SetContext(ctx)
	page := descent.Render("")
	println(strings.Contains(page, "](data:image/svg+xml;"), len(page) > 4000)
}

// Output:
// true true

// Gas:
// 60520267
