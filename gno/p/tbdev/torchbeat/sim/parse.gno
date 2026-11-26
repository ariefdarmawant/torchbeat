package sim

func hexVal(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return -1
}

// normalize converts CRLF to LF, drops one leading newline and one trailing newline.
func normalize(s string) string {
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '\r' && i+1 < len(s) && s[i+1] == '\n' {
			continue
		}
		b = append(b, s[i])
	}
	if len(b) > 0 && b[0] == '\n' {
		b = b[1:]
	}
	if len(b) > 0 && b[len(b)-1] == '\n' {
		b = b[:len(b)-1]
	}
	return string(b)
}

// Parse builds a Map from a grid, per-monster props (one hex char each, row-major
// spawn order: bits 3-2 facing, bits 1-0 phase) and an objective ("EXIT" or "SLAY").
// The second result is "" on success, otherwise a reason code.
func Parse(grid, props, objective string) (Map, string) {
	var m Map
	g := normalize(grid)

	w := 0
	for w < len(g) && g[w] != '\n' {
		w++
	}
	h := 1
	for i := 0; i < len(g); i++ {
		if g[i] == '\n' {
			h++
		}
	}
	// Row widths must all match.
	rowStart := 0
	for y := 0; y < h; y++ {
		end := rowStart
		for end < len(g) && g[end] != '\n' {
			end++
		}
		if end-rowStart != w {
			return Map{}, "ragged"
		}
		rowStart = end + 1
	}
	if w < MinW || w > MaxW || h < MinH || h > MaxH {
		return Map{}, "size"
	}
	switch objective {
	case "EXIT":
		m.Obj = ObjExit
	case "SLAY":
		m.Obj = ObjSlay
	default:
		return Map{}, "objective"
	}
	m.W = uint8(w)
	m.H = uint8(h)

	nmons := 0
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := g[y*(w+1)+x]
			if k := kindForGlyph(c); k != 0 {
				if nmons < MaxMonsters {
					m.Mons[nmons] = Mon{Kind: k, X: int8(x), Y: int8(y), HP: hpForKind(k)}
				}
				nmons++
				m.Tiles[y*w+x] = TFloor
				continue
			}
			if !isTileGlyph(c) {
				return Map{}, "glyph"
			}
			m.Tiles[y*w+x] = c
			if c == TStart {
				m.StartX, m.StartY = int8(x), int8(y)
			}
		}
	}
	if nmons > MaxMonsters {
		return Map{}, "monsters"
	}
	if len(props) != nmons {
		return Map{}, "props"
	}
	for i := 0; i < nmons; i++ {
		v := hexVal(props[i])
		if v < 0 {
			return Map{}, "props"
		}
		m.Mons[i].Facing = uint8(v>>2) & 3
		m.Mons[i].Phase = uint8(v) & 3
	}
	m.NMons = uint8(nmons)

	if reason := Validate(&m); reason != "" {
		return Map{}, reason
	}
	m.HasChest = countTile(&m, TChest) == 1
	return m, ""
}

func countTile(m *Map, t uint8) int {
	n := 0
	total := int(m.W) * int(m.H)
	for i := 0; i < total; i++ {
		if m.Tiles[i] == t {
			n++
		}
	}
	return n
}

// Validate checks caps, exactly one start, at least one exit, at most one chest and
// at least one monster or hazard tile. It returns "" or a reason code.
func Validate(m *Map) string {
	w, h := int(m.W), int(m.H)
	if w < MinW || w > MaxW || h < MinH || h > MaxH {
		return "size"
	}
	if m.NMons > MaxMonsters {
		return "monsters"
	}
	if m.Obj != ObjExit && m.Obj != ObjSlay {
		return "objective"
	}
	starts, exits, chests, hazards := 0, 0, 0, 0
	for i := 0; i < w*h; i++ {
		t := m.Tiles[i]
		if !isTileGlyph(t) {
			return "glyph"
		}
		switch t {
		case TStart:
			starts++
		case TExit:
			exits++
		case TChest:
			chests++
		}
		if isHazard(t) {
			hazards++
		}
	}
	if starts != 1 {
		return "start"
	}
	if exits < 1 {
		return "exit"
	}
	if chests > 1 {
		return "glyph"
	}
	if m.NMons == 0 && hazards == 0 {
		return "dull"
	}
	return ""
}

func fnvByte(h uint32, b uint8) uint32 {
	h ^= uint32(b)
	return h * 16777619
}

// CanonHash is FNV-1a over W, H, tiles, monsters and objective.
func CanonHash(m *Map) uint32 {
	h := uint32(2166136261)
	h = fnvByte(h, m.W)
	h = fnvByte(h, m.H)
	for i := 0; i < int(m.W)*int(m.H); i++ {
		h = fnvByte(h, m.Tiles[i])
	}
	for i := 0; i < int(m.NMons); i++ {
		mon := m.Mons[i]
		h = fnvByte(h, mon.Kind)
		h = fnvByte(h, uint8(mon.X))
		h = fnvByte(h, uint8(mon.Y))
		h = fnvByte(h, mon.Facing)
		h = fnvByte(h, mon.Phase)
	}
	return fnvByte(h, m.Obj)
}
