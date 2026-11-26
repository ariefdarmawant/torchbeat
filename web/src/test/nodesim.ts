// Test-only: runs the real sim.wasm in Node through Go's wasm_exec.js, so the
// bridge and the run controller are tested against the same engine the chain runs.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { SimApi } from '../game/simbridge';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
let api: Promise<SimApi> | null = null;

export function loadNodeSim(): Promise<SimApi> {
  api ??= (async () => {
    if (!existsSync(PUBLIC + 'sim.wasm') || !existsSync(PUBLIC + 'wasm_exec.js')) {
      throw new Error('web/public/sim.wasm is missing: run ../wasm/build.sh (npm run build does it) first');
    }
    await import(/* @vite-ignore */ pathToFileURL(PUBLIC + 'wasm_exec.js').href);
    const g = globalThis as unknown as { Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> } };
    const go = new g.Go();
    const { instance } = await WebAssembly.instantiate(readFileSync(PUBLIC + 'sim.wasm'), go.importObject);
    void go.run(instance); // never resolves: main blocks on select{}
    return globalThis as unknown as SimApi;
  })();
  return api;
}
