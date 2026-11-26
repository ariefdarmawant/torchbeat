#!/usr/bin/env bash
# Compiles the Gno sim package as plain Go: copies sim/*.gno (no tests, no
# filetests) into wasm/sim/*.go, builds the browser bundle and copies Go's JS glue.
set -euo pipefail
cd "$(dirname "$0")"
echo "build.sh: generating wasm/sim from the Gno sources (go test ./... needs this first on a fresh checkout)"

SRC=../gno/p/tbdev/torchbeat/sim
rm -rf sim
mkdir sim
for f in "$SRC"/*.gno; do
  case "$f" in *_test.gno) continue ;; esac
  cp "$f" "sim/$(basename "${f%.gno}").go"
done

PUBLIC=../web/public
mkdir -p "$PUBLIC"
GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o "$PUBLIC/sim.wasm" .

GOROOT_DIR="$(go env GOROOT)"
for p in "$GOROOT_DIR/lib/wasm/wasm_exec.js" "$GOROOT_DIR/misc/wasm/wasm_exec.js"; do
  if [ -f "$p" ]; then
    cp "$p" "$PUBLIC/wasm_exec.js"
    exit 0
  fi
done
echo "wasm_exec.js not found under $GOROOT_DIR" >&2
exit 1
