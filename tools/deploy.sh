#!/usr/bin/env bash
# Deploys Torchbeat under your own namespace: the engine, the commit helper, the
# Daily Descent's floor generator, the hub, the six launch rooms, the Daily
# Descent realm and the tavern, then puts the rooms on the map.
#
# The source tree uses placeholder namespaces (tbdev for the game, tbother for
# the tavern). This script copies the packages into a build directory without
# their test files, rewrites the namespaces and the play links (the hub's and
# the descent's pages), lints the result, uploads each package with gnokey,
# waits until the chain has enabled it, and calls each room's Publish in map
# order. The source tree is never
# modified. Run it again after a failure or a timeout: live packages and rooms
# already on the map are skipped.
#
# Before you run it: host the web client at its final URL and pass that URL
# as --play-url. The hub's and the descent's play links are baked in and
# packages cannot change.
# Build that client with the VITE_TB_HUB and VITE_TB_TAVERN a --dry-run
# prints (the same ones the real run prints at the end). The key that
# deploys the hub becomes its admin: use one that never signs into a browser,
# or hand the role to such a key with TransferAdmin right after the deploy.
#
# gnokey asks for your key's password itself, once per transaction (18 in all;
# 36 with --estimate, which simulates each one first); this script never
# reads, stores or prints key material.
#
# Usage: tools/deploy.sh --ns NAMESPACE --play-url URL [options]   (--help lists them)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
GNOKEY="${GNOKEY:-gnokey}" # the gnokey binary to use

ONYX_REMOTE=https://rpc.onyx.testnets.gno.land:443
ONYX_CHAIN=onyx-1

# Source package dirs under gno/, in deploy order (each imports only earlier ones).
ROOM_SLUGS="cellar leap waltz gallery gate bridge" # also the Publish order: each cell touches an earlier one
SRC_PKGS="p/tbdev/torchbeat/sim p/tbdev/torchbeat/commit p/tbdev/torchbeat/gen r/tbdev/torchbeat/v1"
for r in $ROOM_SLUGS; do SRC_PKGS="$SRC_PKGS r/tbdev/torchbeat/rooms/$r"; done
SRC_PKGS="$SRC_PKGS r/tbdev/torchbeat/descent r/tbother/tavern/v2"
NPKG=$(wc -w <<<"$SRC_PKGS" | tr -d ' ')

# gas_wanted per transaction; the fee is gas_wanted/1000 ugnot (Onyx's minimum
# gas price; Gno charges the whole fee). The table covers the packages even
# with their test files in them (measured on gno's test chain under the inert
# and plain code submission policies). Against what the test-free build used
# on gnodev that is 1.5x to 1.7x for the rooms, the tavern and the largest
# Publish (30.6M), 2x for the hub, 2.5x for commit and 3x for sim; under the
# inert policy addpkg uses less, so the margin is wider. gen and descent were
# measured on gnodev only (test-free: gen 125.8M, descent 69.2M, from
# tools/deploy.test.sh --gnodev) and get the factors of their kin: 3x for gen,
# a large pure package like sim, and 2x for descent, a realm like the hub.
# With --estimate, each transaction is first simulated (gnokey maketx ...
# -simulate only) and sent with the simulated gas x1.2, rounded up to a
# multiple of 1000; the table is then the fallback when a simulation fails.
gas_for() {
  case "$1" in
    */torchbeat/sim) echo 160000000 ;;
    */torchbeat/commit) echo 15000000 ;;
    */torchbeat/gen) echo 380000000 ;;
    */torchbeat/v1) echo 220000000 ;;
    */torchbeat/rooms/*) echo 40000000 ;;
    */torchbeat/descent) echo 140000000 ;;
    */tavern/v2) echo 55000000 ;;
    publish) echo 50000000 ;;
    *) echo "deploy: no gas figure for $1" >&2; exit 1 ;;
  esac
}

usage() {
  cat <<EOF
Usage: tools/deploy.sh --ns NAMESPACE --play-url URL [options]

Required:
  --ns NS            namespace for the game: your g1 address, or a name you registered
  --play-url URL     where the web client is hosted (http or https, no query or fragment);
                     the hub's and the descent's pages link to it; packages cannot change once uploaded

Options:
  --tavern-ns NS     namespace for the tavern (default: --ns)
  --key NAME         gnokey key that deploys the game and becomes hub admin (default: mykey)
  --tavern-key NAME  gnokey key that deploys the tavern (default: --key)
  --remote URL       RPC endpoint (default: $ONYX_REMOTE)
  --chain-id ID      chain ID (default: $ONYX_CHAIN)
  --home DIR         gnokey home (default: gnokey's own)
  --build-dir DIR    where the rewritten packages go; must not exist (default: a new temp dir)
  --poll SECS        seconds between package status checks (default: 5)
  --wait SECS        how long to wait for each package to go live (default: 1800)
  --estimate         simulate each transaction first and send it with the simulated
                     gas x1.2 instead of the gas table (two password prompts each)
  --no-estimate      the default: send with the gas table (accepted, does nothing)
  --dry-run          build and lint, then print every command instead of sending it
  -h, --help         this text

Environment: GNOKEY (the gnokey binary, default gnokey).
EOF
}

die() { echo "deploy: $*" >&2; exit 1; }

NS="" TNS="" PLAY="" KEY=mykey TKEY="" REMOTE="$ONYX_REMOTE" CHAIN="$ONYX_CHAIN" KHOME="" BUILD="" POLL=5 WAIT=1800 DRY=0 ESTIMATE=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --dry-run) DRY=1; shift; continue ;;
    --estimate) ESTIMATE=1; shift; continue ;;
    --no-estimate) ESTIMATE=0; shift; continue ;;
    --ns | --tavern-ns | --play-url | --key | --tavern-key | --remote | --chain-id | --home | --build-dir | --poll | --wait)
      [ $# -ge 2 ] || die "$1 needs a value" ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
  case "$1" in
    --ns) NS="$2" ;;
    --tavern-ns) TNS="$2" ;;
    --play-url) PLAY="$2" ;;
    --key) KEY="$2" ;;
    --tavern-key) TKEY="$2" ;;
    --remote) REMOTE="$2" ;;
    --chain-id) CHAIN="$2" ;;
    --home) KHOME="$2" ;;
    --build-dir) BUILD="$2" ;;
    --poll) POLL="$2" ;;
    --wait) WAIT="$2" ;;
  esac
  shift 2
done

# --- checks: everything below is validated before it reaches a file or a command ---
valid_ns() { [[ "$1" =~ ^[a-z][a-z0-9_]{0,63}$ ]]; }
[ -n "$NS" ] || { usage >&2; die "--ns is required"; }
valid_ns "$NS" || die "--ns must be lowercase letters, digits and _ (a g1 address or a registered name), not '$NS'"
TNS="${TNS:-$NS}"
valid_ns "$TNS" || die "--tavern-ns must be lowercase letters, digits and _, not '$TNS'"
[ -n "$PLAY" ] || { usage >&2; die "--play-url is required"; }
while [ "${PLAY%/}" != "$PLAY" ]; do PLAY="${PLAY%/}"; done
# Goes into a Go string literal and markdown links, and gets "/#/dare/..." appended.
[[ "$PLAY" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]] ||
  die "--play-url must be http(s)://host[:port][/path] with no query, fragment, quotes or spaces, not '$PLAY'"
TKEY="${TKEY:-$KEY}"
for k in "$KEY" "$TKEY"; do [[ "$k" =~ ^[A-Za-z0-9._-]+$ ]] || die "bad key name '$k'"; done
[[ "$CHAIN" =~ ^[A-Za-z0-9._-]+$ ]] || die "bad --chain-id '$CHAIN'"
[[ "$REMOTE" =~ ^[A-Za-z0-9.:/_-]+$ ]] || die "bad --remote '$REMOTE'"
[[ "$POLL" =~ ^[1-9][0-9]*$ ]] || die "--poll must be a positive number of seconds"
[[ "$WAIT" =~ ^[1-9][0-9]*$ ]] || die "--wait must be a positive number of seconds"
if [ -n "$BUILD" ]; then
  [ ! -e "$BUILD" ] || die "--build-dir $BUILD already exists; pick a new path"
  mkdir -p "$BUILD"
else
  BUILD="$(mktemp -d "${TMPDIR:-/tmp}/torchbeat-deploy.XXXXXX")"
fi
BUILD="$(cd "$BUILD" && pwd)"
HOME_ARGS=()
[ -n "$KHOME" ] && HOME_ARGS=(-home "$KHOME")

dest_of() { # source dir under gno/ -> dir in the build (also the package path under gno.land/)
  case "$1" in
    p/tbdev/*) echo "p/$NS/${1#p/tbdev/}" ;;
    r/tbdev/*) echo "r/$NS/${1#r/tbdev/}" ;;
    r/tbother/*) echo "r/$TNS/${1#r/tbother/}" ;;
    *) die "no namespace rule for $1" ;;
  esac
}
key_of() { case "$1" in r/tbother/*) echo "$TKEY" ;; *) echo "$KEY" ;; esac; }

HUB="gno.land/r/$NS/torchbeat/v1"

# --- 1. build: copy without tests, rewrite namespaces and the play link -----------
# Placeholders go to marker tokens first, so a namespace named like the other
# placeholder (--ns tbother) is never rewritten twice.
rewrite() { # rewrite FILE: placeholder namespaces -> the deploy's
  grep -q '@@TB_' "$1" && die "$1 already holds a @@TB_ marker"
  sed -e 's#/p/tbdev/#/p/@@TB_NS@@/#g' -e 's#/r/tbdev/#/r/@@TB_NS@@/#g' -e 's#/r/tbother/#/r/@@TB_TNS@@/#g' \
    -e "s#@@TB_NS@@#$NS#g" -e "s#@@TB_TNS@@#$TNS#g" "$1" >"$1.tmp"
  mv "$1.tmp" "$1"
}
cp "$ROOT/gno/gnowork.toml" "$BUILD/"
for src in $SRC_PKGS; do
  dst="$BUILD/$(dest_of "$src")"
  mkdir -p "$dst"
  # What the chain needs, top level only: filetests/ stays behind with the *_test.gno files.
  find "$ROOT/gno/$src" -maxdepth 1 -type f \( -name '*.gno' -o -name gnomod.toml -o -name README.md \) \
    ! -name '*_test.gno' ! -name '*_filetest.gno' -exec cp {} "$dst/" \;
  for f in "$dst"/*; do rewrite "$f"; done
done
# The hub's and the descent's pages link to the client: one playURL constant each.
for RENDER in "$BUILD/r/$NS/torchbeat/v1/render.gno" "$BUILD/r/$NS/torchbeat/descent/render.gno"; do
  [ "$(grep -c '^[[:space:]]*playURL[[:space:]]*=[[:space:]]*"' "$RENDER")" = 1 ] || die "$RENDER: expected one playURL constant"
  sed "s|^\([[:space:]]*playURL[[:space:]]*=[[:space:]]*\)\"[^\"]*\"|\1\"$PLAY\"|" "$RENDER" >"$RENDER.tmp" && mv "$RENDER.tmp" "$RENDER"
  grep -Eq "^[[:space:]]*playURL[[:space:]]*=[[:space:]]*\"$PLAY\"" "$RENDER" || die "$RENDER: play URL not set"
done
# A placeholder name left anywhere is a reference the rewrite missed, unless
# the deploy itself uses that name as a namespace.
LEFTOVER=""
for w in tbdev tbother; do
  [ "$NS" = "$w" ] || [ "$TNS" = "$w" ] || LEFTOVER="${LEFTOVER:+$LEFTOVER|}$w"
done
if [ -n "$LEFTOVER" ] && LEFT="$(grep -rlE "$LEFTOVER" "$BUILD")"; then die "placeholder namespaces left in: $LEFT"; fi
echo "# build: $BUILD"

if command -v gno >/dev/null; then
  (cd "$BUILD" && gno lint ./...) || die "gno lint failed on the build"
  echo "# gno lint: clean"
else
  echo "# gno not found: skipping gno lint" >&2
fi

# --- helpers -------------------------------------------------------------------------
show() { # prints a command as a copyable shell line
  local out="" a
  for a in "$@"; do out="$out $(printf '%q' "$a")"; done
  echo "${out# }"
}

# pkg_status PATH: sets ST (live, inert or absent) and REASON; returns 1 and sets QERR if the query failed.
pkg_status() {
  local out
  out="$("$GNOKEY" query vm/qpkgmeta_json -remote "$REMOTE" -data "$1" 2>&1)" || { QERR="$out"; return 1; }
  ST="$(sed -n 's/.*"status":"\([a-z]*\)".*/\1/p' <<<"$out" | head -1)"
  REASON="$(sed -n 's/.*"reason":"\([^"]*\)".*/\1/p' <<<"$out" | head -1)"
  [ -n "$ST" ] || { QERR="$out"; return 1; }
}

# wait_live PATH: polls until PATH is live, or dies at the end of the --wait
# window or on a submission that can never be enabled. "absent" right after a
# successful addpkg is waited out too: a lagging RPC replica can report it.
wait_live() {
  local start=$SECONDS msg last=""
  while :; do
    if pkg_status "$1"; then
      case "$ST" in
        live) echo "  live"; return 0 ;;
        inert)
          msg="uploaded, not enabled yet${REASON:+: $REASON}"
          case "$REASON" in *"can never be enabled"*) die "$1: $REASON" ;; esac ;;
        *) msg="not visible on $REMOTE yet (the node may be behind, or the upload was rejected)" ;;
      esac
    else
      msg="status query failed: $(tail -1 <<<"$QERR")"
    fi
    [ "$msg" = "$last" ] || echo "  $msg"
    last="$msg"
    [ $((SECONDS - start)) -lt "$WAIT" ] ||
      die "$1 is still not live after ${WAIT}s ($msg). Run the same command again: it resumes safely, skipping live and uploaded packages."
    sleep "$POLL"
  done
}

# same_source DIR PATH: whether the live package at PATH holds the built files in DIR.
# The chain appends an [addpkg] section to gnomod.toml, so only its module line is compared.
same_source() {
  local f name out live
  for f in "$1"/*; do
    name="$(basename "$f")"
    out="$("$GNOKEY" query vm/qfile -remote "$REMOTE" -data "$2/$name" 2>&1)" || return 1
    live="$(sed -e '1d' -e '2s/^data: //' <<<"$out")"
    if [ "$name" = gnomod.toml ]; then
      [ "$(grep -m1 '^module' <<<"$live")" = "$(grep -m1 '^module' "$f")" ] || return 1
    else
      [ "$live" = "$(cat "$f")" ] || return 1
    fi
  done
}

# on_map ID: 0 if the hub lists room ID, 1 if not; dies if the hub cannot be read.
on_map() {
  local out
  out="$("$GNOKEY" query vm/qeval -remote "$REMOTE" -data "$HUB.RoomData(\"$1\")" 2>&1)" || die "cannot read $HUB: $out"
  if grep -qF '("{}" string)' <<<"$out"; then return 1; fi
  grep -qF '\"grid\"' <<<"$out" || die "unexpected RoomData answer for $1: $out"
}

key_addr() { # key_addr NAME: the key's address from the keybase listing (public data only)
  "$GNOKEY" list ${HOME_ARGS[@]+"${HOME_ARGS[@]}"} 2>/dev/null |
    sed -n "s/^[0-9][0-9]*\. ${1//./\\.} ([^)]*) - addr: \(g1[a-z0-9]*\) .*/\1/p" | head -1
}

# tx_cmd WANTED KEY BASE...: sets CMD to the gnokey command BASE with gas, fee, network and key.
tx_cmd() {
  local w="$1" k="$2"; shift 2
  CMD=("$@" -gas-fee "$((w / 1000))ugnot" -gas-wanted "$w" -broadcast -chainid "$CHAIN" -remote "$REMOTE" "$k")
}

# sim_cmd FALLBACK KEY BASE...: sets SIM to BASE as a simulation with twice the fallback gas.
sim_cmd() {
  local w=$(($1 * 2)) k="$2"; shift 2
  SIM=("$@" -gas-fee "$((w / 1000))ugnot" -gas-wanted "$w" -simulate only -chainid "$CHAIN" -remote "$REMOTE" "$k")
}

# sized FALLBACK KEY BASE...: prints the gas_wanted to send BASE with: its
# simulated gas x1.2 rounded up to 1000, or FALLBACK when the simulation fails.
# gnokey's password prompt and errors reach the terminal on stderr.
sized() {
  local fb="$1" out used
  [ "$ESTIMATE" = 1 ] || { echo "$fb"; return; }
  sim_cmd "$@"
  out="$("${SIM[@]}")" || out=""
  used="$(sed -n 's/^GAS USED: *\([0-9][0-9]*\).*/\1/p' <<<"$out" | head -1)"
  if [ -z "$used" ] || [ "$used" = 0 ]; then
    echo "  simulation failed; sending with the fallback gas_wanted $fb" >&2
    echo "$fb"
    return
  fi
  local thousands=$(((used * 12 + 9999) / 10000)) # ceil(used x 1.2 / 1000)
  echo $((thousands * 1000))
}

# dry_show FALLBACK KEY BASE...: prints the simulation and the send as they would run.
dry_show() {
  local fb="$1" k="$2"; shift 2
  if [ "$ESTIMATE" = 1 ]; then
    sim_cmd "$fb" "$k" "$@"
    echo "# estimate, then send with gas_wanted = simulated gas x1.2 (shown: the fallback):"
    show "${SIM[@]}"
  fi
  tx_cmd "$fb" "$k" "$@"
  show "${CMD[@]}"
}

# --- 2. preflight (real runs only) --------------------------------------------------
if [ "$DRY" = 0 ]; then
  command -v "$GNOKEY" >/dev/null || die "gnokey not found"
  for pair in "$KEY:$NS" "$TKEY:$TNS"; do
    k="${pair%%:*}" ns="${pair#*:}"
    a="$(key_addr "$k")"
    [ -n "$a" ] || die "no key named '$k' in the gnokey keybase${KHOME:+ at $KHOME}"
    case "$ns" in g1*) [ "$ns" = "$a" ] || die "namespace $ns is an address, but key '$k' is $a: it cannot deploy there" ;; esac
  done
  pkg_status "gno.land/$(dest_of p/tbdev/torchbeat/sim)" || die "cannot reach $REMOTE: $(tail -1 <<<"$QERR")"
fi

# --- 3. upload each package and wait until it is live ------------------------------------
i=0
for src in $SRC_PKGS; do
  i=$((i + 1))
  rel="$(dest_of "$src")" path="gno.land/$(dest_of "$src")"
  fb="$(gas_for "$path")" k="$(key_of "$src")"
  base=("$GNOKEY" maketx addpkg ${HOME_ARGS[@]+"${HOME_ARGS[@]}"} -pkgpath "$path" -pkgdir "$BUILD/$rel")
  echo "# [$i/$NPKG] $path"
  if [ "$DRY" = 1 ]; then
    dry_show "$fb" "$k" "${base[@]}"
    echo "# then, every ${POLL}s until \"status\":\"live\":"
    show "$GNOKEY" query vm/qpkgmeta_json -remote "$REMOTE" -data "$path"
    continue
  fi
  pkg_status "$path" || die "cannot read the status of $path: $(tail -1 <<<"$QERR")"
  case "$ST" in
    live)
      same_source "$BUILD/$rel" "$path" ||
        die "$path is already live with different files. Packages cannot change: deploy under a new --ns."
      echo "  already live with these files, skipping" ;;
    inert)
      echo "  already uploaded, waiting for it to be enabled"
      wait_live "$path" ;;
    *)
      tx_cmd "$(sized "$fb" "$k" "${base[@]}")" "$k" "${base[@]}"
      "${CMD[@]}" || die "addpkg $path failed"
      wait_live "$path" ;;
  esac
done

# --- 4. put the rooms on the map, in order ------------------------------------------------
i=0
for slug in $ROOM_SLUGS; do
  i=$((i + 1))
  path="gno.land/r/$NS/torchbeat/rooms/$slug"
  fb="$(gas_for publish)"
  base=("$GNOKEY" maketx call ${HOME_ARGS[@]+"${HOME_ARGS[@]}"} -pkgpath "$path" -func Publish)
  echo "# [publish $i/6] $slug"
  if [ "$DRY" = 1 ]; then dry_show "$fb" "$KEY" "${base[@]}"; continue; fi
  if on_map "$path"; then echo "  already on the map, skipping"; continue; fi
  tx_cmd "$(sized "$fb" "$KEY" "${base[@]}")" "$KEY" "${base[@]}"
  "${CMD[@]}" || die "Publish $slug failed"
  on_map "$path" || die "Publish $slug was sent but the hub does not list the room"
  echo "  on the map"
done

# --- 5. what the web client needs -------------------------------------------------------
echo
if [ "$DRY" = 1 ]; then echo "# dry run: nothing was sent"; else echo "# deployed"; fi
echo "# hub:     $HUB"
echo "# descent: gno.land/r/$NS/torchbeat/descent (the client finds it beside the hub)"
echo "# tavern:  gno.land/r/$TNS/tavern/v2"
echo "# Build the web client (web/.env.local or the shell) with:"
case "$CHAIN" in
  "$ONYX_CHAIN") preset=onyx preset_rpc="$ONYX_REMOTE" ;;
  dev) preset=local preset_rpc=http://127.0.0.1:26657 ;;
  gnoland-1) preset=mainnet preset_rpc=https://rpc.gno.land:443 ;;
  *) preset="" preset_rpc="" ;;
esac
if [ -n "$preset" ]; then
  echo "VITE_TB_NETWORK=$preset"
  rpc="$REMOTE"
  case "$rpc" in http://* | https://*) ;; *) rpc="http://$rpc" ;; esac
  [ "$rpc" = "$preset_rpc" ] || echo "VITE_TB_RPC=$rpc"
else
  echo "# chain $CHAIN has no web preset: the client knows onyx-1 (onyx), gnoland-1 (mainnet) and dev (local) only" >&2
fi
echo "VITE_TB_HUB=$HUB"
echo "VITE_TB_TAVERN=gno.land/r/$TNS/tavern/v2"
