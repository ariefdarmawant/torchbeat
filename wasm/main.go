//go:build js && wasm
// +build js,wasm

// Command main is the browser bridge: the same sim files the Gno realm runs,
// compiled to WASM and exposed to JavaScript.
package main

import (
	"syscall/js"

	"torchbeat/wasm/gen"
	"torchbeat/wasm/sim"
)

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

// optHP reads the optional hp argument at i (see hpArg).
func optHP(args []js.Value, i int) int8 {
	if len(args) <= i || args[i].Type() != js.TypeNumber {
		return 0
	}
	return hpArg(args[i].Float())
}

func main() {
	// tbNew(grid, props, objective, relic, hp?) -> session id (number), or
	// "error:<code>" ("error:args", or "error:map:<parse or validate code>").
	// hp is the HP carried in from an earlier floor; absent or 0 starts at the
	// relic's max.
	js.Global().Set("tbNew", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		if len(args) != 4 && len(args) != 5 {
			return "error:args"
		}
		s, why := newSession(args[0].String(), args[1].String(), args[2].String(), uint8(args[3].Int()), optHP(args, 4))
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
	// tbRun(grid, props, objective, relic, log, hp?) -> JSON string of the
	// Result, replayed from hp (absent or 0: the relic's max).
	js.Global().Set("tbRun", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		if len(args) != 5 && len(args) != 6 {
			return resultJSON(sim.Result{Reason: "args"})
		}
		return run(args[0].String(), args[1].String(), args[2].String(), uint8(args[3].Int()), optHP(args, 5), args[4].String())
	}))
	// tbFloor(day, n) -> JSON {grid, props, objective, witness, pattern,
	// patternName, hasChest, chestRelic} for floor n (1..10) of a UTC day, as
	// the descent realm draws it, or "error:args", "error:day", "error:floor".
	js.Global().Set("tbFloor", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		if len(args) != 2 || args[0].Type() != js.TypeNumber || args[1].Type() != js.TypeNumber {
			return "error:args"
		}
		return floorJSON(args[0].Float(), args[1].Float())
	}))
	// tbDescentMaxBeats() -> the longest floor log the descent realm replays.
	js.Global().Set("tbDescentMaxBeats", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		return gen.DescentMaxBeats
	}))
	// tbDescentFloors() -> the number of floors in a day's descent.
	js.Global().Set("tbDescentFloors", js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		return gen.Floors
	}))
	select {}
}
