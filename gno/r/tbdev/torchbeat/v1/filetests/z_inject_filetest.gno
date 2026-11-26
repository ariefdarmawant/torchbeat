// PKGPATH: gno.land/r/tbdev/rooms/cellar
package cellar

import torchbeat "gno.land/r/tbdev/torchbeat/v1"

const grid = `###############
#@...........E#
#.............#
#.............#
#.............#
#^............#
###############`

func publish(name, objective, g string, r realm) any {
	return revive(func() {
		torchbeat.Publish(cross(r), name, objective, g, "", 1, 0, 0, "222222222222")
	})
}

// A room realm called by a user tries to put markup into the hub's pages.
// Names allow only [A-Za-z0-9 -]: every attempt is refused "name" by both
// Publish and CheckRoom. A plain name passes and stops at the launch ring.
// The objective and the grid are closed sets too.
func main(cur realm) {
	for i, name := range []string{
		`<img src=x onerror=alert(1)>`,
		`[click](javascript:alert(1))`,
		`![x](data:image/svg+xml,x)`,
		"**Bold** _em_",
		"Cellar | x |",
		"`code` room",
		"Cellar\n# Owned",
		"Cellar&amp;",
		"Cellаr", // Cyrillic a
		"Cellar\x00",
	} {
		println(i, publish(name, "EXIT", grid, cur), torchbeat.CheckRoom("gno.land/r/tbdev/rooms/cellar", name, "EXIT", grid, "", 1, 0, 0, "222222222222"))
	}
	println("objective:", publish("Cellar", "EXIT<b>", grid, cur))
	println("grid:", publish("Cellar", "EXIT", grid[:20]+"<"+grid[21:], cur))
	println("plain:", publish("Cellar-2 b", "EXIT", grid, cur))
}

// Output:
// 0 name name
// 1 name name
// 2 name name
// 3 name name
// 4 name name
// 5 name name
// 6 name name
// 7 name name
// 8 name name
// 9 name name
// objective: objective
// grid: glyph
// plain: cell
