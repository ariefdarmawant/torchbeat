#!/usr/bin/env bash
# End-to-end check on a throwaway gnodev node: publishes the six launch rooms,
# plays and clears Cellar Door with commit-reveal as a second player, and
# exercises claims, the tavern, hiding, rendering and Verify. Then the Daily
# Descent: the second player starts an attempt, commits and reveals floor 1
# with the generator's own witness, and the board and the attempt count it.
# Needs gnodev, gnokey and jq (tools/lib/devnode.sh defaults GNOROOT and PATH). It never
# touches ~/.gnokey: every key lives in a temp home deleted on exit.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=tools/lib/devnode.sh
. "$ROOT/tools/lib/devnode.sh"

RPC_PORT="${E2E_RPC_PORT:-36657}"
RPC="127.0.0.1:$RPC_PORT"
CHAIN=dev

HUB=gno.land/r/tbdev/torchbeat/v1
ROOMS=gno.land/r/tbdev/torchbeat/rooms
TAVERN=gno.land/r/tbother/tavern/v2
DESCENT=gno.land/r/tbdev/torchbeat/descent
GEN=gno.land/p/tbdev/torchbeat/gen
OUT_DIR="$ROOT/tools/e2e-out"
SALT=00112233445566778899aabbccddeeff
GAS_WANTED=300000000
GAS_FEE=3000000ugnot

command -v gnodev >/dev/null || fail "gnodev not found (GNOROOT=$GNOROOT)"
command -v gnokey >/dev/null || fail "gnokey not found"
command -v jq >/dev/null || fail "jq not found"
if command -v shasum >/dev/null; then SHA256=(shasum -a 256); elif command -v sha256sum >/dev/null; then SHA256=(sha256sum); else fail "need shasum or sha256sum"; fi
devnode_free_port "$RPC_PORT"

# --- keys: devtest (deployer, hub owner) and p2 (a second player) ------------
devnode_keys

# --- node ---------------------------------------------------------------------
# The gno/ workspace root is detected from -C; the keybase premines both keys.
devnode_start "$ROOT/gno" "$RPC"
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
  echo "     $1 rejected: $(grep -Ei "$2" <<<"$OUT" | head -1 | cut -c1-160)"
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
query() { # query KIND DATA: prints the output, fails the script (with it) on error
  local out
  out="$(gnokey query "vm/$1" -remote "$RPC" -home "$KH" -data "$2" 2>&1)" || { echo "$out" >&2; fail "query $1 $2"; }
  printf '%s\n' "$out"
}
qeval() { query qeval "$1"; }
qrender() { query qrender "$1"; }
assert_has() { # assert_has LABEL HAYSTACK NEEDLE
  grep -qF -- "$3" <<<"$2" || { echo "$2" | head -20 >&2; fail "$1: missing '$3'"; }
}
chash() { # chash ROOM LOG RELIC OWNER
  printf '%s' "torchbeat/v1|$4|$1|$3|$2|$SALT" | "${SHA256[@]}" | cut -d' ' -f1
}
qjson() { # qjson EXPR: the JSON a read API returns as a string, unquoted
  local out; out="$(qeval "$1")"
  sed -n 's/^data: ("\(.*\)" string)$/\1/p' <<<"$out" | sed 's/\\"/"/g'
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
must_fail "republish cellar" '^Data: dup[[:space:]]*$'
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
REVEAL_GAS="$(gas)"
[ -n "$REVEAL_GAS" ] && [ "$REVEAL_GAS" -lt 100000000 ] || fail "reveal gas '$REVEAL_GAS' not below 100000000"
GAS_ROWS+=("reveal cellar|$REVEAL_GAS")
ok "reveal cellar: Clear event ok, GAS USED $(gas)"

R="$(qeval "$HUB.HasCleared(address(\"$P2_ADDR\"), \"$CELLAR\")")"; assert_has HasCleared "$R" '(true bool)'
R="$(qeval "$HUB.RoomsCleared(address(\"$P2_ADDR\"))")"; assert_has RoomsCleared "$R" '(1 int)'
R="$(qeval "$HUB.RoomCounts(\"$CELLAR\")")"
[ "$(grep -c '(1 int)' <<<"$R")" = 2 ] || { echo "$R" >&2; fail "RoomCounts want 1,1"; }
R="$(qeval "$HUB.Renown(address(\"$DEVTEST_ADDR\"))")"; assert_has "devtest Renown" "$R" '(1 int)'
ok "HasCleared true, RoomsCleared 1, RoomCounts 1,1, devtest Renown 1"

# --- 4. replaying the consumed commit ------------------------------------------
call p2 "$HUB" Reveal "$CELLAR" "$PROOF" 0 "$SALT"
must_fail "reveal again" '^Data: none[[:space:]]*$'
ok "second reveal rejected (none)"

# --- 5. badges -----------------------------------------------------------------
call p2 "$CELLAR" Claim
must_ok "p2 claim"
R="$(qeval "$CELLAR.Badges()")"; assert_has Badges "$R" '(1 int)'
call devtest "$CELLAR" Claim
must_fail "devtest claim" '^Data: not cleared[[:space:]]*$'
ok "p2 claimed the badge (Badges 1); non-clearer devtest rejected"

# --- 6. tavern -----------------------------------------------------------------
MSG="Cellar Door is cleared and the slime is dead"
call p2 "$TAVERN" Post "$MSG"
must_ok "tavern post"
R="$(qrender "$TAVERN:")"; assert_has "tavern render" "$R" "$MSG"
call devtest "$TAVERN" Post "hello from the admin"
must_fail "devtest tavern post" '^Data: explore first[[:space:]]*$'
ok "tavern: p2 posted and is rendered; devtest rejected (explore first)"

# --- 7. hide and unhide --------------------------------------------------------
call devtest "$HUB" SetHidden "$CELLAR" true
must_ok "hide"
assert_event hide RoomHidden room "$CELLAR"
assert_event hide RoomHidden hidden true
call p2 "$HUB" SetHidden "$CELLAR" true
must_fail "p2 hide" '^Data: ownable: caller is not owner[[:space:]]*$'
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

# --- 10. the Daily Descent: floor 1 of today, committed and revealed ------------
call p2 "$DESCENT" Start
must_ok "descent start"
GAS_ROWS+=("descent Start|$(gas)")
A="$(qjson "$DESCENT.Attempt(\"$P2_ADDR\")")"
DAY="$(jq -r .day <<<"$A")" N="$(jq -r .attempt <<<"$A")"
[ "$(jq -r '[.floor, .floors, .hp, .relic, .ended] | join(",")' <<<"$A")" = "1,0,3,0," ] || { echo "$A" >&2; fail "Start: want floor 1, 3 HP, no relic"; }
[ "$DAY" = "$(qjson "$DESCENT.Today()" | jq -r .day)" ] || fail "the attempt's day is not Today()"
# The witness from the chain's own generator (Make is Layout plus the route it laid first).
W="$(qeval "$GEN.Make($DAY, 1).Witness" | sed -n 's/^data: ("\([0-8]*\)" string)$/\1/p')"
[ -n "$W" ] || fail "no witness for day $DAY floor 1"
# commit.Hash(owner, gen.RoomID("descent", day, floor, attempt), relic, log, salt)
DHASH="$(chash "descent:$DAY:1:$N" "$W" 0 "$P2_ADDR")"
call p2 "$DESCENT" Commit "nothex"
must_fail "descent commit with a bad hash" '^Data: hash[[:space:]]*$'
call p2 "$DESCENT" Commit "$DHASH"
must_ok "descent commit"
GAS_ROWS+=("descent Commit|$(gas)")
sleep 3 # the reveal must land in a later block than the commit
call p2 "$DESCENT" Reveal "$W" "$SALT"
must_ok "descent reveal"
assert_event "descent reveal" DescentFloor player "$P2_ADDR"
assert_event "descent reveal" DescentFloor day "$DAY"
assert_event "descent reveal" DescentFloor floor 1
assert_event "descent reveal" DescentFloor attempt "$N"
assert_event "descent reveal" DescentFloor beats "${#W}"
assert_event "descent reveal" DescentFloor damage 0
DREVEAL_GAS="$(gas)"
[ -n "$DREVEAL_GAS" ] && [ "$DREVEAL_GAS" -lt 100000000 ] || fail "descent reveal gas '$DREVEAL_GAS' not below 100000000"
GAS_ROWS+=("descent Reveal 1|$DREVEAL_GAS")
ok "descent: day $DAY attempt $N, floor 1 cleared with the witness (${#W} beats), DescentFloor event ok, GAS USED $DREVEAL_GAS"

call p2 "$DESCENT" Reveal "$W" "$SALT"
must_fail "descent reveal again" '^Data: none[[:space:]]*$'
A="$(qjson "$DESCENT.Attempt(\"$P2_ADDR\")")"
[ "$(jq -r '[.floor, .floors, .hp, .beats, .damage, .ended, (.pending == null)] | join(",")' <<<"$A")" = "2,1,3,${#W},0,,true" ] ||
  { echo "$A" >&2; fail "Attempt after floor 1: want floor 2, 1 cleared, 3 HP, no pending commit"; }
B="$(qjson "$DESCENT.Board($DAY)")"
[ "$(jq -r 'length' <<<"$B")" = 1 ] && [ "$(jq -r '.[0] | [.owner, .floors, .beats, .damage] | join(",")' <<<"$B")" = "$P2_ADDR,1,${#W},0" ] ||
  { echo "$B" >&2; fail "Board($DAY): want p2 with 1 floor in ${#W} beats"; }
F="$(qjson "$DESCENT.FloorBest($DAY, 1)")"
[ "$(jq -r '[.owner, .log, .relic, .hp] | join(",")' <<<"$F")" = "$P2_ADDR,$W,0,3" ] || { echo "$F" >&2; fail "FloorBest($DAY, 1)"; }
P="$(qjson "$DESCENT.Player(\"$P2_ADDR\")")"
[ "$(jq -r '[.deepest, .days[0].day, .days[0].floors] | join(",")' <<<"$P")" = "1,$DAY,1" ] || { echo "$P" >&2; fail "Player() after floor 1"; }
R="$(qrender "$DESCENT:")"; assert_has "descent render" "$R" "Ten floors a day"
ok "descent: Attempt on floor 2 with 3 HP, Board, FloorBest and Player count the floor; second reveal rejected (none)"

# --- summary -------------------------------------------------------------------
echo
echo "GAS USED"
printf '%-18s %s\n' "tx" "gas"
for row in "${GAS_ROWS[@]}"; do printf '%-18s %s\n' "${row%%|*}" "${row##*|}"; done
echo
echo "E2E PASSED"
