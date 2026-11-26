#!/usr/bin/env bash
# End-to-end check on a throwaway gnodev node: publishes the six launch rooms,
# plays and clears Cellar Door with commit-reveal as a second player, and
# exercises claims, the tavern, hiding, rendering and Verify.
# Needs gnodev and gnokey (GNOROOT and PATH are defaulted below). It never
# touches ~/.gnokey: every key lives in a temp home deleted on exit.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export GNOROOT="${GNOROOT:-$HOME/.gno/src}"
export PATH="$PATH:$HOME/.gno/bin"

RPC_PORT="${E2E_RPC_PORT:-36657}"
RPC="127.0.0.1:$RPC_PORT"
CHAIN=dev
PW=e2e-throwaway
# gnodev's public default deployer mnemonic (docs/resources/gnodev.md: never use it for real funds).
DEVTEST_MNEMONIC="source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast"
DEVTEST_ADDR=g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5

HUB=gno.land/r/tbdev/torchbeat/v1
ROOMS=gno.land/r/tbdev/torchbeat/rooms
TAVERN=gno.land/r/tbother/tavern
OUT_DIR="$ROOT/tools/e2e-out"
SALT=00112233445566778899aabbccddeeff
GAS_WANTED=300000000
GAS_FEE=3000000ugnot

TMP="$(mktemp -d)"
GNODEV_PID=""
cleanup() {
  if [ -n "$GNODEV_PID" ]; then kill "$GNODEV_PID" 2>/dev/null || true; wait "$GNODEV_PID" 2>/dev/null || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok   $*"; }

command -v gnodev >/dev/null || fail "gnodev not found (GNOROOT=$GNOROOT)"
command -v gnokey >/dev/null || fail "gnokey not found"
if (echo > "/dev/tcp/127.0.0.1/$RPC_PORT") 2>/dev/null; then fail "port $RPC_PORT already in use (set E2E_RPC_PORT)"; fi

# --- keys: devtest (deployer, hub owner) and p2 (a second player) ------------
KH="$TMP/keys"; mkdir -p "$KH"
printf '%s\n%s\n%s\n' "$DEVTEST_MNEMONIC" "$PW" "$PW" |
  gnokey add -home "$KH" -insecure-password-stdin -recover devtest >/dev/null 2>&1 || fail "import devtest"
printf '%s\n%s\n' "$PW" "$PW" | gnokey add -home "$KH" -insecure-password-stdin -nobackup p2 >/dev/null 2>&1 || fail "create p2"
P2_ADDR="$(gnokey list -home "$KH" | grep ' p2 ' | grep -o 'g1[a-z0-9]*' | head -1)"
[ -n "$P2_ADDR" ] || fail "p2 address"
[ "$(gnokey list -home "$KH" | grep ' devtest ' | grep -o 'g1[a-z0-9]*' | head -1)" = "$DEVTEST_ADDR" ] || fail "devtest address mismatch"

# --- node ---------------------------------------------------------------------
# The gno/ workspace root is detected from -C; the keybase premines both keys.
gnodev local -C "$ROOT/gno" -home "$KH" -no-web -no-watch \
  -empty-blocks -empty-blocks-interval 1 \
  -node-rpc-listener "$RPC" -add-account "$P2_ADDR=10000000000ugnot" \
  >"$TMP/gnodev.log" 2>&1 &
GNODEV_PID=$!
for _ in $(seq 1 120); do
  kill -0 "$GNODEV_PID" 2>/dev/null || { cat "$TMP/gnodev.log" >&2; fail "gnodev exited early"; }
  grep -q "node is ready" "$TMP/gnodev.log" && break
  sleep 0.5
done
grep -q "node is ready" "$TMP/gnodev.log" || { cat "$TMP/gnodev.log" >&2; fail "gnodev not ready"; }
ok "gnodev up on $RPC"

# --- helpers ------------------------------------------------------------------
# call KEY PKG FUNC [ARG...]  sets OUT (combined output) and RC.
call() {
  local key="$1" pkg="$2" fn="$3"; shift 3
  local args=()
  for a in "$@"; do args+=(-args "$a"); done
  set +e
  OUT="$(printf '%s\n' "$PW" | gnokey maketx call -home "$KH" -insecure-password-stdin \
    -remote "$RPC" -chainid "$CHAIN" -pkgpath "$pkg" -func "$fn" \
    -gas-fee "$GAS_FEE" -gas-wanted "$GAS_WANTED" -broadcast ${args[@]+"${args[@]}"} "$key" 2>&1)"
  RC=$?
  set -e
}
must_ok() { # must_ok LABEL: last call succeeded
  { [ "$RC" -eq 0 ] && grep -q '^OK!' <<<"$OUT"; } || { echo "$OUT" >&2; fail "$1: tx failed"; }
}
must_fail() { # must_fail LABEL REASON-REGEX
  if [ "$RC" -eq 0 ] && grep -q '^OK!' <<<"$OUT"; then echo "$OUT" >&2; fail "$1: expected failure but tx succeeded"; fi
  grep -Eqi "$2" <<<"$OUT" || { echo "$OUT" >&2; fail "$1: failed, but not with /$2/"; }
}
gas() { sed -n 's/^GAS USED: *//p' <<<"$OUT" | head -1; }
event_attr() { # event_attr TYPE KEY: attribute value from the tx EVENTS line
  sed -n 's/^EVENTS: *//p' <<<"$OUT" | jq -r --arg t "$1" --arg k "$2" \
    '[.[] | select(.type==$t) | .attrs[] | select(.key==$k) | .value][0] // empty'
}
assert_event() { # assert_event LABEL TYPE KEY EXPECTED
  local got; got="$(event_attr "$2" "$3")"
  [ "$got" = "$4" ] || { echo "$OUT" >&2; fail "$1: event $2.$3 = '$got', want '$4'"; }
}
qeval() { gnokey query vm/qeval -remote "$RPC" -home "$KH" -data "$1" 2>&1; }
qrender() { gnokey query vm/qrender -remote "$RPC" -home "$KH" -data "$1" 2>&1; }
assert_has() { # assert_has LABEL HAYSTACK NEEDLE
  grep -qF -- "$3" <<<"$2" || { echo "$2" | head -20 >&2; fail "$1: missing '$3'"; }
}
chash() { # chash ROOM LOG RELIC OWNER
  printf '%s' "torchbeat/v1|$4|$1|$3|$2|$SALT" | shasum -a 256 | cut -d' ' -f1
}

declare -a GAS_ROWS
# --- 1. publish the six rooms in adjacency order -------------------------------
# name:x:y
EXPECT="cellar:1:0 leap:1:1 waltz:0:1 gallery:-1:1 gate:-1:0 bridge:0:-1"
for spec in $EXPECT; do
  IFS=: read -r name x y <<<"$spec"
  call devtest "$ROOMS/$name" Publish
  must_ok "publish $name"
  assert_event "publish $name" RoomOpened room "$ROOMS/$name"
  assert_event "publish $name" RoomOpened author "$DEVTEST_ADDR"
  assert_event "publish $name" RoomOpened x "$x"
  assert_event "publish $name" RoomOpened y "$y"
  GAS_ROWS+=("publish $name|$(gas)")
  ok "publish $name at ($x,$y)"
done
WORLD="$(qeval "$HUB.World()")"
[ "$(grep -o '\\"id\\"' <<<"$WORLD" | wc -l | tr -d ' ')" = 6 ] || { echo "$WORLD" >&2; fail "World() should list 6 rooms"; }
ok "World() lists 6 rooms"

# --- 2. duplicate publish ------------------------------------------------------
call devtest "$ROOMS/cellar" Publish
must_fail "republish cellar" 'dup'
ok "second publish of cellar rejected (dup)"

# --- 3. player 2 clears cellar by commit-reveal --------------------------------
CELLAR="$ROOMS/cellar"
PROOF="$(sed -n 's/^proof: *//p' "$ROOT/tools/rooms/cellar.txt")"
[ -n "$PROOF" ] || fail "cellar proof not found"
HASH="$(chash "$CELLAR" "$PROOF" 0 "$P2_ADDR")"
call p2 "$HUB" Commit "$CELLAR" "$HASH"
must_ok "commit"
sleep 3 # the reveal must land in a later block than the commit
call p2 "$HUB" Reveal "$CELLAR" "$PROOF" 0 "$SALT"
must_ok "reveal"
assert_event reveal Clear room "$CELLAR"
assert_event reveal Clear player "$P2_ADDR"
assert_event reveal Clear beats "${#PROOF}"
assert_event reveal Clear first true
REVEAL_OUT="$OUT"
GAS_ROWS+=("reveal cellar|$(gas)")
ok "reveal cellar: Clear event ok, GAS USED $(gas)"

R="$(qeval "$HUB.HasCleared(address(\"$P2_ADDR\"), \"$CELLAR\")")"; assert_has HasCleared "$R" '(true bool)'
R="$(qeval "$HUB.RoomsCleared(address(\"$P2_ADDR\"))")"; assert_has RoomsCleared "$R" '(1 int)'
R="$(qeval "$HUB.RoomCounts(\"$CELLAR\")")"
[ "$(grep -c '(1 int)' <<<"$R")" = 2 ] || { echo "$R" >&2; fail "RoomCounts want 1,1"; }
R="$(qeval "$HUB.Renown(address(\"$DEVTEST_ADDR\"))")"; assert_has "devtest Renown" "$R" '(1 int)'
ok "HasCleared true, RoomsCleared 1, RoomCounts 1,1, devtest Renown 1"

# --- 4. replaying the consumed commit ------------------------------------------
call p2 "$HUB" Reveal "$CELLAR" "$PROOF" 0 "$SALT"
must_fail "reveal again" 'none'
ok "second reveal rejected (none)"

# --- 5. badges -----------------------------------------------------------------
call p2 "$CELLAR" Claim
must_ok "p2 claim"
R="$(qeval "$CELLAR.Badges()")"; assert_has Badges "$R" '(1 int)'
call devtest "$CELLAR" Claim
must_fail "devtest claim" 'not cleared'
ok "p2 claimed the badge (Badges 1); non-clearer devtest rejected"

# --- 6. tavern -----------------------------------------------------------------
MSG="Cellar Door is cleared and the slime is dead"
call p2 "$TAVERN" Post "$MSG"
must_ok "tavern post"
R="$(qrender "$TAVERN:")"; assert_has "tavern render" "$R" "$MSG"
call devtest "$TAVERN" Post "hello from the admin"
must_fail "devtest tavern post" 'explore first'
ok "tavern: p2 posted and is rendered; devtest rejected (explore first)"

# --- 7. hide and unhide --------------------------------------------------------
call devtest "$HUB" SetHidden "$CELLAR" true
must_ok "hide"
assert_event hide RoomHidden room "$CELLAR"
assert_event hide RoomHidden hidden true
call p2 "$HUB" SetHidden "$CELLAR" true
must_fail "p2 hide" 'unauthorized|owner|not'
call devtest "$HUB" SetHidden "$CELLAR" false
must_ok "unhide"
assert_event unhide RoomHidden hidden false
ok "SetHidden: admin hides and unhides with events; p2 rejected"

# --- 8. render -----------------------------------------------------------------
mkdir -p "$OUT_DIR"
qrender "$HUB:" >"$OUT_DIR/home.md"
qrender "$HUB:room/$CELLAR" >"$OUT_DIR/room-cellar.md"
qrender "$CELLAR:" >"$OUT_DIR/cellar-realm.md"
# The home lists only the 5 newest rooms, so Cellar Door (published first) is not on it.
for f in home room-cellar; do
  grep -qF 'data:image/svg+xml' "$OUT_DIR/$f.md" || fail "$f.md has no data:image/svg+xml"
done
grep -qF 'The Leap' "$OUT_DIR/home.md" || fail "home.md has no room name"
grep -qF 'Cellar Door' "$OUT_DIR/room-cellar.md" || fail "room-cellar.md has no room name"
grep -qF 'Cellar Door' "$OUT_DIR/cellar-realm.md" || fail "cellar realm page has no room name"
ok "hub home and cellar room page render with svg and name (saved in tools/e2e-out)"

# --- 9. Verify -----------------------------------------------------------------
R="$(qeval "$HUB.Verify(\"$CELLAR\", \"$PROOF\", 0, \"$P2_ADDR\")")"; assert_has "Verify good" "$R" '\"ok\":true'
BAD="${PROOF:0:5}${PROOF:6}"
R="$(qeval "$HUB.Verify(\"$CELLAR\", \"$BAD\", 0, \"$P2_ADDR\")")"
assert_has "Verify corrupted" "$R" '\"ok\":false'; assert_has "Verify corrupted reason" "$R" '\"reason\":'
ok "Verify: proof ok:true, corrupted log ok:false with reason"

# --- summary -------------------------------------------------------------------
echo
echo "GAS USED"
printf '%-18s %s\n' "tx" "gas"
for row in "${GAS_ROWS[@]}"; do printf '%-18s %s\n' "${row%%|*}" "${row##*|}"; done
echo
echo "E2E PASSED"
