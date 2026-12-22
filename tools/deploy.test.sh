#!/usr/bin/env bash
# Checks tools/deploy.sh.
#
#   tools/deploy.test.sh           dry runs only: argument checks, the rewritten
#                                  build tree (namespaces, play URL, gnomod
#                                  modules, no test files, gno lint) and the
#                                  printed commands. Sends nothing.
#   tools/deploy.test.sh --gnodev  also deploys for real to a throwaway gnodev
#                                  node under the deployer's address namespace,
#                                  with the tavern in a second key's namespace,
#                                  checks the result, then runs again to check
#                                  that a second run sends nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=tools/lib/devnode.sh
. "$ROOT/tools/lib/devnode.sh"

LIVE=0
[ "${1:-}" = --gnodev ] && LIVE=1

DEPLOY="$ROOT/tools/deploy.sh"
NS=$DEVTEST_ADDR
TNS=g1u7y667z64x2h7vc6fmpcprgey4ck233jaww9zq
PLAY=https://play.example.test/torchbeat
ROOM_ORDER="cellar leap waltz gallery gate bridge"
pkg_order() { # the deploy order, as paths under gno.land/
  PKG_ORDER="p/$NS/torchbeat/sim p/$NS/torchbeat/commit p/$NS/torchbeat/gen r/$NS/torchbeat/v1"
  for r in $ROOM_ORDER; do PKG_ORDER="$PKG_ORDER r/$NS/torchbeat/rooms/$r"; done
  PKG_ORDER="$PKG_ORDER r/$NS/torchbeat/descent r/$TNS/tavern/v2"
}
NPKG=12   # sim, commit, gen, hub, six rooms, descent, tavern
NSEND=18  # one addpkg each, then six Publish
# The fallback gas for gen and descent (deploy.sh gas_for; measured, see there).
GEN_FALLBACK=380000000
DESCENT_FALLBACK=140000000
pkg_order

command -v gno >/dev/null || fail "gno not found (GNOROOT=$GNOROOT)"
[ -x "$DEPLOY" ] || fail "tools/deploy.sh missing or not executable"

tree_sum() { (cd "$ROOT/gno" && find . -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256); }

# A gnokey that must never run: dry runs may not touch the chain or the keybase.
mkdir -p "$TMP/bin"
TRAP_MARK="$TMP/gnokey-ran"
cat >"$TMP/bin/gnokey-forbidden" <<EOF
#!/usr/bin/env bash
echo "\$*" >>"$TRAP_MARK"
exit 1
EOF
chmod +x "$TMP/bin/gnokey-forbidden"

# --- 1. argument checks ----------------------------------------------------------
expect_refused() { # expect_refused LABEL REGEX ARG...
  local label="$1" re="$2" out; shift 2
  if out="$(GNOKEY="$TMP/bin/gnokey-forbidden" "$DEPLOY" "$@" 2>&1)"; then echo "$out" >&2; fail "$label: accepted"; fi
  grep -Eqi -- "$re" <<<"$out" || { echo "$out" >&2; fail "$label: refused, but not with /$re/"; }
}
expect_refused "no --ns" 'ns' --dry-run --play-url "$PLAY"
expect_refused "bad --ns" 'ns' --dry-run --ns 'Bad-NS' --play-url "$PLAY"
expect_refused "bad --tavern-ns" 'tavern-ns' --dry-run --ns "$NS" --tavern-ns 'a/b' --play-url "$PLAY"
expect_refused "no --play-url" 'play-url' --dry-run --ns "$NS"
expect_refused "script play url" 'play-url' --dry-run --ns "$NS" --play-url 'javascript:alert(1)'
expect_refused "quote in play url" 'play-url' --dry-run --ns "$NS" --play-url 'https://a.test/")+evil'
expect_refused "unknown flag" 'unknown' --dry-run --ns "$NS" --play-url "$PLAY" --frobnicate
expect_refused "existing build dir" 'build-dir' --dry-run --ns "$NS" --play-url "$PLAY" --build-dir "$TMP"
[ ! -e "$TRAP_MARK" ] || fail "gnokey ran during argument checks: $(cat "$TRAP_MARK")"
ok "bad arguments refused before anything runs"

# --- 2. dry run: the build tree ----------------------------------------------------
BEFORE="$(tree_sum)"
BUILD="$TMP/build"
DRY="$(GNOKEY="$TMP/bin/gnokey-forbidden" "$DEPLOY" --dry-run --ns "$NS" --tavern-ns "$TNS" --tavern-key tav \
  --key deployer --play-url "$PLAY/" --build-dir "$BUILD" 2>&1)" || { echo "$DRY" >&2; fail "dry run failed"; }
[ ! -e "$TRAP_MARK" ] || fail "dry run ran gnokey: $(cat "$TRAP_MARK")"
[ "$(tree_sum)" = "$BEFORE" ] || fail "dry run changed the source tree gno/"
ok "dry run sent nothing and left gno/ untouched"

LEFT="$(grep -rn 'tbdev\|tbother' "$BUILD" || true)"
[ -z "$LEFT" ] || { echo "$LEFT" >&2; fail "placeholder namespaces left in the build"; }
TESTS="$(find "$BUILD" -name '*_test.gno' -o -name '*_filetest.gno' -o -type d -name filetests)"
[ -z "$TESTS" ] || { echo "$TESTS" >&2; fail "test files in the build"; }
for p in $PKG_ORDER; do
  [ -f "$BUILD/$p/gnomod.toml" ] || fail "missing package dir $p"
  grep -qx "module = \"gno.land/$p\"" "$BUILD/$p/gnomod.toml" || { cat "$BUILD/$p/gnomod.toml" >&2; fail "$p: gnomod module line"; }
done
[ "$(find "$BUILD" -name gnomod.toml | wc -l | tr -d ' ')" = "$NPKG" ] || fail "want exactly $NPKG packages in the build"
grep -q "playURL = \"$PLAY\"" "$BUILD/r/$NS/torchbeat/v1/render.gno" || fail "play URL not set (trailing slash trimmed) in render.gno"
grep -Eq "^[[:space:]]*playURL[[:space:]]*=[[:space:]]*\"$PLAY\"" "$BUILD/r/$NS/torchbeat/descent/render.gno" || fail "play URL not set in the descent's render.gno"
grep -Eq "^[[:space:]]*selfPath[[:space:]]*=[[:space:]]*\"/r/$NS/torchbeat/descent\"" "$BUILD/r/$NS/torchbeat/descent/render.gno" || fail "descent page does not name its own path"
grep -Eq "^[[:space:]]*hubPath[[:space:]]*=[[:space:]]*\"/r/$NS/torchbeat/v1\"" "$BUILD/r/$NS/torchbeat/descent/render.gno" || fail "descent page does not link the deployed hub"
grep -q "\"gno.land/p/$NS/torchbeat/gen\"" "$BUILD/r/$NS/torchbeat/descent/descent.gno" || fail "descent does not import the deployed gen"
grep -q "hubPage  = \"/r/$NS/torchbeat/v1\"" "$BUILD/r/$TNS/tavern/v2/tavern.gno" || fail "tavern does not point at the deployed hub"
[ -f "$BUILD/p/$NS/torchbeat/commit/README.md" ] || fail "commit README left out"
LINT="$(cd "$BUILD" && gno lint ./... 2>&1)" || { echo "$LINT" >&2; fail "gno lint on the build"; }
ok "build: $NPKG packages (gen and descent included) under $NS and $TNS, no placeholders, no tests, gno lint clean"

# Swapped placeholder names must not chain into each other, and stray files stay behind.
SWAP="$TMP/build-swap"
# A copy of the repo's gno/ (deploy.sh finds it beside its own tools/), so the
# stray file never lands in the real source tree.
COPY="$TMP/src-copy"
mkdir -p "$COPY/tools"
cp "$DEPLOY" "$COPY/tools/deploy.sh"
cp -R "$ROOT/gno" "$COPY/gno"
touch "$COPY/gno/p/tbdev/torchbeat/sim/.DS_Store"
SW_OUT="$(GNOKEY="$TMP/bin/gnokey-forbidden" "$COPY/tools/deploy.sh" --dry-run --ns tbother --tavern-ns tbdev --play-url "$PLAY" --build-dir "$SWAP" 2>&1)" ||
  { echo "$SW_OUT" >&2; fail "dry run with swapped namespaces failed"; }
grep -qx 'module = "gno.land/r/tbother/torchbeat/v1"' "$SWAP/r/tbother/torchbeat/v1/gnomod.toml" || fail "swap: hub module"
grep -q '"gno.land/p/tbother/torchbeat/sim"' "$SWAP/r/tbother/torchbeat/v1/hub.gno" || fail "swap: hub imports sim from tbother"
grep -q 'torchbeat "gno.land/r/tbother/torchbeat/v1"' "$SWAP/r/tbdev/tavern/v2/tavern.gno" || fail "swap: tavern imports the tbother hub"
[ ! -e "$SWAP/p/tbother/torchbeat/sim/.DS_Store" ] || fail "stray file copied into the build"
ok "swapped namespaces map one to one; only .gno, gnomod.toml and README.md are copied"

# --- 2b. a package that stays absent after addpkg -------------------------------------
# A lagging RPC replica can answer "absent" for a while: deploy.sh waits the
# whole --wait window before giving up, and says a rerun resumes safely.
STUB_LOG="$TMP/stub.log"
cat >"$TMP/bin/gnokey-absent" <<STUB
#!/usr/bin/env bash
case "\$1" in
  list) echo "0. k (local) - addr: $NS pub: x, path: <nil>" ;;
  query) echo "query \$*" >>"$STUB_LOG"; echo "height: 0"; echo 'data: {"path":"x","status":"absent"}' ;;
  maketx)
    case " \$* " in
      *" -simulate only "*)
        echo "sim \$*" >>"$STUB_LOG"
        [ -z "\${STUB_SIMFAIL:-}" ] || exit 1
        echo "GAS USED:   1000001" ;;
      *) echo "maketx \$*" >>"$STUB_LOG"; echo "OK!" ;;
    esac ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$TMP/bin/gnokey-absent"
if AB_OUT="$(GNOKEY="$TMP/bin/gnokey-absent" "$DEPLOY" --estimate --ns tbtest --key k --remote 127.0.0.1:1 --chain-id dev \
  --play-url "$PLAY" --poll 1 --wait 4 --build-dir "$TMP/build-absent" 2>&1)"; then
  echo "$AB_OUT" >&2; fail "deploy succeeded with a package that never appeared"
fi
grep -q 'Run the same command again' <<<"$AB_OUT" || { echo "$AB_OUT" >&2; fail "absent: no resume advice"; }
[ "$(grep -c '^maketx' "$STUB_LOG")" = 1 ] || fail "absent: want exactly one addpkg sent"
[ "$(grep -c '^sim' "$STUB_LOG")" = 1 ] || fail "absent: want exactly one simulation before it"
# 1,000,001 simulated x1.2 = 1,200,001.2, rounded up to a multiple of 1000.
grep -q -- '-gas-fee 1201ugnot -gas-wanted 1201000 ' "$STUB_LOG" || { cat "$STUB_LOG" >&2; fail "addpkg not sized at simulated gas x1.2"; }
POLLS="$(sed -n '/^maketx/,$p' "$STUB_LOG" | grep -c 'qpkgmeta_json')"
[ "$POLLS" -ge 4 ] || { cat "$STUB_LOG" >&2; fail "absent: gave up after $POLLS polls, before the 4 s window"; }
ok "a package still absent after addpkg is polled for the whole wait, then a rerun is advised"
ok "with --estimate, gas_wanted is the simulated gas x1.2, rounded up to 1000"

# A failed simulation falls back to the table.
: >"$STUB_LOG"
if FB_OUT="$(STUB_SIMFAIL=1 GNOKEY="$TMP/bin/gnokey-absent" "$DEPLOY" --estimate --ns tbtest --key k --remote 127.0.0.1:1 --chain-id dev \
  --play-url "$PLAY" --poll 1 --wait 1 --build-dir "$TMP/build-fallback" 2>&1)"; then
  echo "$FB_OUT" >&2; fail "fallback: deploy succeeded with a package that never appeared"
fi
grep -q 'simulation failed' <<<"$FB_OUT" || { echo "$FB_OUT" >&2; fail "fallback: no notice"; }
grep -q -- '-gas-fee 160000ugnot -gas-wanted 160000000 ' "$STUB_LOG" || { cat "$STUB_LOG" >&2; fail "fallback: sim not sent at 160M"; }
ok "with --estimate, a failed simulation sends with the fallback table"

# --no-estimate is still accepted: it names the default.
NE="$(GNOKEY="$TMP/bin/gnokey-forbidden" "$DEPLOY" --dry-run --no-estimate --ns "$NS" --play-url "$PLAY" --build-dir "$TMP/build-noest" 2>&1)" ||
  { echo "$NE" >&2; fail "--no-estimate dry run failed"; }
! grep -q -- '-simulate only' <<<"$NE" || fail "--no-estimate prints simulations"
ok "--no-estimate is accepted as the default"

# --estimate: every send is simulated first.
EST="$(GNOKEY="$TMP/bin/gnokey-forbidden" "$DEPLOY" --dry-run --estimate --ns "$NS" --tavern-ns "$TNS" --tavern-key tav \
  --key deployer --play-url "$PLAY" --build-dir "$TMP/build-est" 2>&1)" || { echo "$EST" >&2; fail "--estimate dry run failed"; }

# --- 3. dry run: the printed commands ---------------------------------------------
SENDS="$(grep 'maketx' <<<"$DRY" | grep -v -- '-simulate only')"
SIMS="$(grep 'maketx' <<<"$EST" | grep -- '-simulate only')"
# By default the table is used: no simulations, one password prompt per transaction.
[ -z "$(grep -- '-simulate only' <<<"$DRY" || true)" ] || { echo "$DRY" >&2; fail "the default prints simulations"; }
[ "$(wc -l <<<"$SENDS" | tr -d ' ')" = "$NSEND" ] || { echo "$DRY" >&2; fail "want $NSEND sends"; }
ADDS="$(grep 'maketx addpkg' <<<"$SENDS" | sed -n 's/.*-pkgpath \([^ ]*\).*/\1/p' | tr '\n' ' ')"
WANT=""; for p in $PKG_ORDER; do WANT="$WANT""gno.land/$p "; done
[ "$ADDS" = "$WANT" ] || { echo "$DRY" >&2; fail "addpkg order: got '$ADDS' want '$WANT'"; }
PUBS="$(grep 'maketx call' <<<"$SENDS" | grep -- '-func Publish' | sed -n 's/.*-pkgpath \([^ ]*\).*/\1/p' | tr '\n' ' ')"
WANT=""; for r in $ROOM_ORDER; do WANT="$WANT""gno.land/r/$NS/torchbeat/rooms/$r "; done
[ "$PUBS" = "$WANT" ] || { echo "$DRY" >&2; fail "Publish order: got '$PUBS' want '$WANT'"; }
[ "$(grep -c 'qpkgmeta_json' <<<"$DRY")" -ge "$NPKG" ] || { echo "$DRY" >&2; fail "no status poll printed per package"; }
grep -q "^# \[$NPKG/$NPKG\] gno.land/r/$TNS/tavern/v2$" <<<"$DRY" || { echo "$DRY" >&2; fail "package count in the progress lines"; }
while IFS= read -r line; do
  fee="$(sed -n 's/.*-gas-fee \([0-9]*\)ugnot.*/\1/p' <<<"$line")"
  wanted="$(sed -n 's/.*-gas-wanted \([0-9]*\).*/\1/p' <<<"$line")"
  [ -n "$fee" ] && [ -n "$wanted" ] && [ "$((fee * 1000))" = "$wanted" ] || fail "fee is not gas/1000: $line"
  grep -q -- '-chainid onyx-1 ' <<<"$line" || fail "default chain id not onyx-1: $line"
  grep -q -- '-remote https://rpc.onyx.testnets.gno.land:443 ' <<<"$line" || fail "default remote not Onyx: $line"
  case "$line" in
    *"-pkgpath gno.land/r/$TNS/tavern/v2 "*) grep -q ' tav$' <<<"$line" || fail "tavern not sent with --tavern-key: $line" ;;
    *) grep -q ' deployer$' <<<"$line" || fail "not sent with --key: $line" ;;
  esac
done < <(grep 'maketx' <<<"$DRY")
# With --estimate, each send is estimated first: the same command with -simulate only and twice the fallback gas, on the line before it.
[ "$(wc -l <<<"$SIMS" | tr -d ' ')" = "$NSEND" ] || { echo "$EST" >&2; fail "--estimate: want $NSEND simulations, one per transaction"; }
prev=""
while IFS= read -r line; do
  case "$line" in
    *"-simulate only"*) prev="$line"; continue ;;
    *maketx*)
      [ -n "$prev" ] || fail "no simulation before: $line"
      pp="$(sed -n 's/.*-pkgpath \([^ ]*\).*/\1/p' <<<"$prev")"; sp="$(sed -n 's/.*-pkgpath \([^ ]*\).*/\1/p' <<<"$line")"
      [ "$pp" = "$sp" ] || fail "simulation for $pp precedes the send for $sp"
      pw="$(sed -n 's/.*-gas-wanted \([0-9]*\).*/\1/p' <<<"$prev")"; sw="$(sed -n 's/.*-gas-wanted \([0-9]*\).*/\1/p' <<<"$line")"
      [ "$pw" = "$((sw * 2))" ] || fail "simulation gas is not twice the fallback: $prev"
      prev="" ;;
  esac
done < <(grep 'maketx' <<<"$EST")
# The fallback table: at least the floors measured with tests in the package (sim 160M, commit 15M, hub 220M, rooms 40M),
# and the measured gnodev figure times the kin's factor for gen (3x), descent (2x) and the tavern (1.65x of 33.3M).
fallback() { grep -- "-pkgpath $1 " <<<"$SENDS" | head -1 | sed -n 's/.*-gas-wanted \([0-9]*\).*/\1/p'; }
[ "$(fallback "gno.land/p/$NS/torchbeat/sim")" = 160000000 ] || fail "sim fallback not 160M"
[ "$(fallback "gno.land/p/$NS/torchbeat/commit")" = 15000000 ] || fail "commit fallback not 15M"
[ "$(fallback "gno.land/r/$NS/torchbeat/v1")" = 220000000 ] || fail "hub fallback not 220M"
[ "$(fallback "gno.land/r/$NS/torchbeat/rooms/cellar")" = 40000000 ] || fail "room fallback not 40M"
[ "$(fallback "gno.land/r/$TNS/tavern/v2")" = 55000000 ] || fail "tavern fallback not 55M"
[ "$(fallback "gno.land/p/$NS/torchbeat/gen")" = "$GEN_FALLBACK" ] || fail "gen fallback not $GEN_FALLBACK"
[ "$(fallback "gno.land/r/$NS/torchbeat/descent")" = "$DESCENT_FALLBACK" ] || fail "descent fallback not $DESCENT_FALLBACK"
grep -qx "VITE_TB_HUB=gno.land/r/$NS/torchbeat/v1" <<<"$DRY" || { echo "$DRY" >&2; fail "web env VITE_TB_HUB not printed"; }
grep -qx "VITE_TB_TAVERN=gno.land/r/$TNS/tavern/v2" <<<"$DRY" || { echo "$DRY" >&2; fail "web env VITE_TB_TAVERN not printed"; }
grep -qx "VITE_TB_NETWORK=onyx" <<<"$DRY" || { echo "$DRY" >&2; fail "web env VITE_TB_NETWORK not printed"; }
ok "dry run prints $NPKG addpkg (gen after commit, descent after the rooms), 6 Publish in order, fee = gas/1000, Onyx defaults, web env"
MAIN="$("$DEPLOY" --dry-run --ns "$NS" --play-url https://example.test/tb --remote https://rpc.gno.land:443 --chain-id gnoland-1 2>&1)" || { echo "$MAIN" >&2; fail "mainnet dry run failed"; }
grep -qx "VITE_TB_NETWORK=mainnet" <<<"$MAIN" || { echo "$MAIN" >&2; fail "mainnet web env VITE_TB_NETWORK=mainnet not printed"; }
grep -q '^VITE_TB_RPC=' <<<"$MAIN" && { echo "$MAIN" >&2; fail "mainnet's own RPC printed as an override"; }
ok "a gnoland-1 dry run prints the mainnet web preset"

if [ "$LIVE" = 0 ]; then
  echo; echo "DEPLOY DRY-RUN CHECKS PASSED (run with --gnodev for the live deploy)"
  exit 0
fi

# --- 4. live: deploy to a throwaway gnodev ----------------------------------------
command -v gnodev >/dev/null || fail "gnodev not found"
command -v gnokey >/dev/null || fail "gnokey not found"
RPC_PORT="${E2E_RPC_PORT:-36658}"
RPC="127.0.0.1:$RPC_PORT"
devnode_free_port "$RPC_PORT"
devnode_keys
TNS="$P2_ADDR"
pkg_order
mkdir -p "$TMP/empty"
# Preload the examples the packages import, as a real chain has them: gnodev's
# on-demand loading reloads the node mid-deploy, which breaks account sequences.
DEPS=gno.land/p/nt/avl/v0,gno.land/p/nt/markdown/sanitize/v0,gno.land/p/nt/ownable/v0,gno.land/r/sys/names,gno.land/r/sys/users
devnode_start "$TMP/empty" "$RPC" -paths "$DEPS"
ok "gnodev up on $RPC with only the imported examples loaded"

# The throwaway password reaches gnokey through this wrapper, never through deploy.sh.
TXLOG="$TMP/tx.log"
cat >"$TMP/bin/gnokey-test" <<EOF
#!/usr/bin/env bash
if [ "\${1:-}" = maketx ]; then
  sub="\$2"; shift 2
  echo "@@TX maketx \$sub \$*" >>"$TXLOG"
  printf '%s\n' "$PW" | gnokey maketx "\$sub" -insecure-password-stdin "\$@" 2>&1 | tee -a "$TXLOG"
  exit "\${PIPESTATUS[1]}"
fi
exec gnokey "\$@"
EOF
chmod +x "$TMP/bin/gnokey-test"

deploy_live() { # deploy_live BUILD-DIR [FLAG...]
  local dir="$1"; shift
  GNOKEY="$TMP/bin/gnokey-test" "$DEPLOY" ${1+"$@"} --ns "$NS" --tavern-ns "$TNS" --key devtest --tavern-key p2 \
    --home "$KH" --remote "$RPC" --chain-id dev --play-url "$PLAY" --poll 1 --wait 60 --build-dir "$dir"
}
LIVE_OUT="$(deploy_live "$TMP/build-live" --estimate 2>&1)" || { echo "$LIVE_OUT" >&2; fail "live deploy failed"; }
echo "$LIVE_OUT" >"$TMP/live.out"

q() { gnokey query "vm/$1" -remote "$RPC" -data "$2" 2>&1; }
HUB="gno.land/r/$NS/torchbeat/v1"
for p in $PKG_ORDER; do
  grep -q '"status":"live"' <<<"$(q qpkgmeta_json "gno.land/$p")" || fail "gno.land/$p not live"
done
W="$(q qeval "$HUB.World()")"
[ "$(grep -o '\\"id\\"' <<<"$W" | wc -l | tr -d ' ')" = 6 ] || { echo "$W" >&2; fail "World() should list 6 rooms"; }
CELLAR="gno.land/r/$NS/torchbeat/rooms/cellar"
PROOF="$(sed -n 's/^proof: *//p' "$ROOT/tools/rooms/cellar.txt")"
V="$(q qeval "$HUB.Verify(\"$CELLAR\", \"$PROOF\", 0, \"\")")"
grep -qF '\"ok\":true' <<<"$V" || { echo "$V" >&2; fail "Verify of the cellar proof on the deployed hub"; }
O="$(q qeval "$HUB.owner.Owner().String()")"
grep -qF "$NS" <<<"$O" || { echo "$O" >&2; fail "hub admin is not the deployer"; }
H="$(q qrender "$HUB:")"
grep -qF "]($PLAY)" <<<"$H" || fail "hub home does not link the play URL"
T="$(q qrender "gno.land/r/$TNS/tavern/v2:")"
grep -qF "(/r/$NS/torchbeat/v1)" <<<"$T" || { echo "$T" >&2; fail "tavern page does not link the deployed hub"; }
DESCENT="gno.land/r/$NS/torchbeat/descent"
DT="$(q qeval "$DESCENT.Today()")"
grep -qF '\"floors\":10' <<<"$DT" || { echo "$DT" >&2; fail "Today() on the deployed descent"; }
DP="$(q qrender "$DESCENT:")"
grep -qF "]($PLAY)" <<<"$DP" || { echo "$DP" | head -5 >&2; fail "descent page does not link the play URL"; }
ok "live: $NPKG packages live, 6 rooms on the map, Verify ok, admin is the deployer, pages link play URL and hub, descent answers Today()"

# --- 5. a second run sends nothing ------------------------------------------------
SENT="$(grep '^@@TX ' "$TXLOG" | grep -vc -- '-simulate only')"
SIMMED="$(grep '^@@TX ' "$TXLOG" | grep -c -- '-simulate only')"
[ "$SENT" = "$NSEND" ] && [ "$SIMMED" = "$NSEND" ] || fail "first run sent $SENT transactions after $SIMMED simulations, want $NSEND and $NSEND"
# Every send's gas_wanted is its simulation's GAS USED x1.2, rounded up to 1000.
SIZING="$(awk '
  /^@@TX / { if ($0 ~ /-simulate only/) { insim = 1; next } insim = 0
             match($0, /-gas-wanted [0-9]+/); w = substr($0, RSTART + 12, RLENGTH - 12)
             want = int((used * 12 + 9999) / 10000) * 1000
             if (w != want) print "bad: wanted " w ", simulated " used " -> " want; next }
  insim && /^GAS USED:/ { used = $3 }
' "$TXLOG")"
[ -z "$SIZING" ] || { echo "$SIZING" >&2; fail "a send was not sized from its simulation"; }
AGAIN="$(deploy_live "$TMP/build-again" 2>&1)" || { echo "$AGAIN" >&2; fail "second run failed"; }
[ "$(grep -c '^@@TX ' "$TXLOG")" = $((NSEND * 2)) ] || { echo "$AGAIN" >&2; fail "second run sent or simulated transactions"; }
ok "$NSEND sends, each sized at its simulated gas x1.2; a second run skips every live package and published room"

echo
echo "GAS USED AND STORAGE (gnodev, first run)"
awk '
  function flush() { if (label != "") printf "%-80s %12s gas %8s bytes\n", label, gas, bytes }
  /^@@TX / && /-simulate only/ { flush(); label = ""; next }
  /^@@TX / {
    flush(); gas = "-"; bytes = "-"
    match($0, /-pkgpath [^ ]+/); label = substr($0, RSTART + 9, RLENGTH - 9)
    label = label ($3 == "addpkg" ? " addpkg" : " Publish")
  }
  /^GAS USED:/ { gas = $3 }
  /^STORAGE DELTA:/ { bytes = $3 }
  END { flush() }
' "$TXLOG"
echo
echo "DEPLOY CHECKS PASSED (dry run and gnodev)"
