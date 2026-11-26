package main

// The Daily Descent side of the bridge: floors drawn by the same gen package
// the descent realm runs, and replays from a carried hp. No build tag, so
// plain `go test` covers it.

import (
	"math"
	"strconv"

	"torchbeat/wasm/gen"
	"torchbeat/wasm/sim"
)

// floorJSON renders gen.Make(day, n) for tbFloor, plus the day's chest relic
// and the pattern's name. day must be an integer in uint32 range and n an
// integer in 1..gen.Floors, else "error:day" or "error:floor" (JS hands every
// number over as a float64, so both are checked before any conversion).
func floorJSON(day, n float64) string {
	if !isInt(day) || day < 0 || day > math.MaxUint32 {
		return "error:day"
	}
	if !isInt(n) || n < 1 || n > gen.Floors {
		return "error:floor"
	}
	d := uint32(day)
	f := gen.Make(d, uint8(n))
	b := make([]byte, 0, 2048)
	b = append(b, `{"grid":`...)
	b = appendJSONString(b, f.Grid)
	b = append(b, `,"props":`...)
	b = appendJSONString(b, f.Props)
	b = append(b, `,"objective":`...)
	b = appendJSONString(b, f.Objective)
	b = append(b, `,"witness":`...)
	b = appendJSONString(b, f.Witness)
	b = appendInt(b, `,"pattern":`, int(f.Pattern))
	b = append(b, `,"patternName":`...)
	b = appendJSONString(b, gen.PatternName(f.Pattern))
	b = appendBool(b, `,"hasChest":`, f.HasChest)
	b = appendInt(b, `,"chestRelic":`, int(gen.ChestRelic(d)))
	b = append(b, '}')
	return string(b)
}

// hpArg reads an optional hp argument: an integer in 1..127 as given, anything
// else 0, which sim.NewGameFrom and sim.RunFrom read as the relic's max HP.
func hpArg(v float64) int8 {
	if !isInt(v) || v < 1 || v > math.MaxInt8 {
		return 0
	}
	return int8(v)
}

func isInt(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v == math.Trunc(v)
}

// run mirrors the realms' check: parse and validate the room, then replay the
// log from hp (0: the relic's max). A room that fails Parse or Validate yields
// reason "map:<code>".
func run(grid, props, objective string, relic uint8, hp int8, log string) string {
	m, why := sim.Parse(grid, props, objective)
	if why == "" {
		why = sim.Validate(&m)
	}
	if why != "" {
		return resultJSON(sim.Result{Reason: "map:" + why})
	}
	return resultJSON(sim.RunFrom(&m, relic, hp, log))
}

// resultJSON renders a sim.Result by hand (encoding/json would add ~0.5MB).
func resultJSON(r sim.Result) string {
	b := make([]byte, 0, 160)
	b = append(b, `{"cleared":`...)
	b = strconv.AppendBool(b, r.Cleared)
	b = append(b, `,"beats":`...)
	b = strconv.AppendUint(b, uint64(r.Beats), 10)
	b = append(b, `,"damage":`...)
	b = strconv.AppendUint(b, uint64(r.Damage), 10)
	b = append(b, `,"kills":`...)
	b = strconv.AppendUint(b, uint64(r.Kills), 10)
	b = append(b, `,"chest":`...)
	b = strconv.AppendBool(b, r.Chest)
	b = append(b, `,"route":`...)
	b = strconv.AppendUint(b, uint64(r.RouteHash), 10)
	b = append(b, `,"failBeat":`...)
	b = strconv.AppendUint(b, uint64(r.FailBeat), 10)
	b = append(b, `,"reason":`...)
	b = appendJSONString(b, r.Reason)
	b = append(b, '}')
	return string(b)
}
