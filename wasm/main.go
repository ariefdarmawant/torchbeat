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
	b = appendJSONString(b, r.Reason)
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

// Live sessions by id. The JS side is single-threaded, so no locking.
var (
	sessions = map[int]*session{}
	nextID   = 1
)

func sessionArg(args []js.Value) *session {
	if len(args) < 1 || args[0].Type() != js.TypeNumber {
		return nil
	}
	return sessions[args[0].Int()]
}

func main() {
	// tbNew(grid, props, objective, relic) -> session id (number), or
	// "error:<code>" ("error:args", or "error:map:<parse or validate code>").
	js.Global().Set("tbNew", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		if len(args) != 4 {
			return "error:args"
		}
		s, why := newSession(args[0].String(), args[1].String(), args[2].String(), uint8(args[3].Int()))
		if why != "" {
			return "error:" + why
		}
		id := nextID
		nextID++
		sessions[id] = s
		return id
	}))
	// tbSnap(id) -> JSON snapshot of the current state without stepping. The
	// first call lists every tile; later snapshots list only changed tiles.
	js.Global().Set("tbSnap", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		s := sessionArg(args)
		if s == nil {
			return "error:id"
		}
		return s.snapshot()
	}))
	// tbStep(id, action 0-8) -> JSON snapshot after one beat, or "error:<code>".
	js.Global().Set("tbStep", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		s := sessionArg(args)
		if s == nil {
			return "error:id"
		}
		if len(args) != 2 || args[1].Type() != js.TypeNumber || args[1].Int() < 0 || args[1].Int() > 8 {
			return "error:action"
		}
		return s.step(uint8(args[1].Int()))
	}))
	// tbUndo(id) -> true when the state before the last step was restored.
	js.Global().Set("tbUndo", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		s := sessionArg(args)
		return s != nil && s.undo()
	}))
	// tbFree(id) drops a session.
	js.Global().Set("tbFree", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		if s := sessionArg(args); s != nil {
			delete(sessions, args[0].Int())
		}
		return nil
	}))
	// tbRun(grid, props, objective, relic, log) -> JSON string of the Result.
	js.Global().Set("tbRun", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		if len(args) != 5 {
			return resultJSON(sim.Result{Reason: "args"})
		}
		return run(args[0].String(), args[1].String(), args[2].String(), uint8(args[3].Int()), args[4].String())
	}))
	select {}
}
