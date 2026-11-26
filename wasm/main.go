//go:build js && wasm
// +build js,wasm

// Command main is the browser bridge: the same sim files the Gno realm runs,
// compiled to WASM and exposed to JavaScript.
package main

import (
	"strconv"
	"syscall/js"

	"torchbeat/wasm/sim"
)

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
	b = strconv.AppendQuote(b, r.Reason)
	b = append(b, '}')
	return string(b)
}

// run mirrors the realm's check: parse and validate the room, then replay the log.
// A room that fails Parse or Validate yields reason "map:<code>".
func run(grid, props, objective string, relic uint8, log string) string {
	m, why := sim.Parse(grid, props, objective)
	if why == "" {
		why = sim.Validate(&m)
	}
	if why != "" {
		return resultJSON(sim.Result{Reason: "map:" + why})
	}
	return resultJSON(sim.Run(&m, relic, log))
}

func main() {
	// tbRun(grid, props, objective, relic, log) -> JSON string of the Result.
	js.Global().Set("tbRun", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		if len(args) != 5 {
			return resultJSON(sim.Result{Reason: "args"})
		}
		return run(args[0].String(), args[1].String(), args[2].String(), uint8(args[3].Int()), args[4].String())
	}))
	select {}
}
