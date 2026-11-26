# shellcheck shell=bash
# A throwaway gnodev node and keybase, shared by tools/e2e.sh and
# tools/deploy.test.sh. Source it from a bash script running with set -euo
# pipefail. It never touches the user's gnokey home: every key lives in a temp
# home deleted on exit.
#
# After sourcing: GNOROOT and PATH are defaulted, TMP is a temp dir removed on
# exit (with the node stopped), KH is the keybase, PW the throwaway password,
# and fail, ok, devnode_free_port, devnode_keys and devnode_start are defined.

export GNOROOT="${GNOROOT:-$HOME/.gno/src}"
export PATH="$PATH:$HOME/.gno/bin"

PW=e2e-throwaway
# gnodev's public default deployer mnemonic (docs/resources/gnodev.md: never use it for real funds).
DEVTEST_MNEMONIC="source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast"
DEVTEST_ADDR=g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5

TMP="$(mktemp -d)"
KH="$TMP/keys"
GNODEV_PID=""
devnode_cleanup() {
  trap - EXIT INT TERM HUP
  if [ -n "$GNODEV_PID" ] && kill -0 "$GNODEV_PID" 2>/dev/null; then
    kill "$GNODEV_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$GNODEV_PID" 2>/dev/null || break; sleep 0.25; done
    kill -0 "$GNODEV_PID" 2>/dev/null && kill -9 "$GNODEV_PID" 2>/dev/null || true
  fi
  [ -n "$GNODEV_PID" ] && { wait "$GNODEV_PID" 2>/dev/null || true; }
  rm -rf "$TMP"
}
trap devnode_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok   $*"; }

# devnode_free_port PORT: fails when something already listens on PORT.
devnode_free_port() {
  if (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; then fail "port $1 already in use (set E2E_RPC_PORT)"; fi
}

# devnode_keys: imports devtest (gnodev's premined deployer) and creates p2,
# a second key; sets P2_ADDR.
devnode_keys() {
  mkdir -p "$KH"
  printf '%s\n%s\n%s\n' "$DEVTEST_MNEMONIC" "$PW" "$PW" |
    gnokey add -home "$KH" -insecure-password-stdin -recover devtest >/dev/null 2>&1 || fail "import devtest"
  printf '%s\n%s\n' "$PW" "$PW" | gnokey add -home "$KH" -insecure-password-stdin -nobackup p2 >/dev/null 2>&1 || fail "create p2"
  P2_ADDR="$(gnokey list -home "$KH" | grep ' p2 ' | grep -o 'g1[a-z0-9]*' | head -1)"
  [ -n "$P2_ADDR" ] || fail "p2 address"
  [ "$(gnokey list -home "$KH" | grep ' devtest ' | grep -o 'g1[a-z0-9]*' | head -1)" = "$DEVTEST_ADDR" ] || fail "devtest address mismatch"
}

# devnode_start DIR RPC [GNODEV-FLAG...]: starts gnodev on RPC with DIR as the
# working directory (its workspace, if any, is loaded at startup; examples are
# loaded on demand), funds p2, and waits until the node is ready.
devnode_start() {
  local dir="$1" rpc="$2"; shift 2
  gnodev local -C "$dir" -home "$KH" -no-web -no-watch \
    -empty-blocks -empty-blocks-interval 1 \
    -node-rpc-listener "$rpc" -add-account "$P2_ADDR=10000000000ugnot" ${1+"$@"} \
    >"$TMP/gnodev.log" 2>&1 &
  GNODEV_PID=$!
  for _ in $(seq 1 120); do
    kill -0 "$GNODEV_PID" 2>/dev/null || { cat "$TMP/gnodev.log" >&2; fail "gnodev exited early"; }
    grep -q "node is ready" "$TMP/gnodev.log" && break
    sleep 0.5
  done
  grep -q "node is ready" "$TMP/gnodev.log" || { cat "$TMP/gnodev.log" >&2; fail "gnodev not ready"; }
}
