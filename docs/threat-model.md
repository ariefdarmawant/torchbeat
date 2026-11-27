# Threat model and honest limits

What Torchbeat's on-chain code promises, what it does not, and what nobody has
checked yet. Paths are in the source tree's placeholder namespaces
(`gno.land/p/tbdev/...`, `gno.land/r/tbdev/...`, `gno.land/r/tbother/tavern`);
`tools/deploy.sh` rewrites them to yours. The Daily Descent has its own
paragraph under [What the chain enforces](#what-the-chain-enforces) and a
section under [What it does not promise](#the-daily-descent).

## What the chain enforces

**A clear is a replay, not a claim.** The client never sends a result. It sends
the inputs: one character per beat, at most 240. `Reveal` runs them through the
same engine the client plays with (`gno.land/p/tbdev/torchbeat/sim`) and records
a clear only if that replay clears the room
(`gno/r/tbdev/torchbeat/v1/play.gno`, `Reveal` and `replay`). The client's copy
of the engine is the same `.gno` source compiled to WebAssembly. Golden vectors
with per-beat state hashes run under both `gno test` and `go test` (against the
Go copy the WebAssembly is built from), so the two cannot drift silently; the
commit-hash vectors also run under `vitest`.

**The caller is always `cur.Previous()`.** No function takes an address argument
as its caller. `Commit`, `Cancel` and `Reveal` accept user calls only
(`IsUserCall`), so another realm cannot play on a player's behalf.

**Commit, then reveal.** `Commit` stores a hash of
`torchbeat/v1|owner|room|relic|log|salt`, for a visible room only (a hidden room
cannot be revealed, so `Commit` refuses it with `hidden`). `Reveal` must land in
a strictly later block and within 600 blocks (`revealWindow` in `play.gno`). The
owner is part of the hash, so a commit copied from the mempool is useless to
anyone else.

**Rooms are data, checked once.** A room realm calls `Publish` once. The hub
checks that the caller is a realm, with no `cur.Sub` subpath, called directly
by a user, and that the room's namespace belongs to that user
(`r/sys/names.IsAuthorizedAddressForNamespace`). It then validates the name,
objective, map glyphs, size, monster settings, a quality floor (par of at least
12 beats, at least one monster or hazard), a unique canonical map and a free
cell that touches the world, and replays the author's proof
(`gno/r/tbdev/torchbeat/v1/publish.gno`). After that the hub holds a copy. No
code from a room realm runs while anyone plays, so a hostile room cannot burn a
player's gas or pad their storage. Hostile-realm cases are filetests in
`gno/r/tbdev/torchbeat/v1/filetests/`.

**Pages cannot be injected.** Everything `Render` prints comes from validated
fields and goes through `p/nt/markdown/sanitize`
(`z_inject_filetest.gno`).

**A descent floor counts only as a replay.** The Daily Descent realm
(`gno/r/tbdev/torchbeat/descent/descent.gno`) never takes a result either.
`Reveal` draws the floor again with `gen.Layout` from the attempt's day and
floor, parses it, and replays the log with `sim.RunFrom` from the hearts and
relic the attempt carries; only a replayed clear advances the attempt, and a
replayed death ends it. The day comes from block time, never from a caller. The
commit binds everything the replay depends on: the hash is
`torchbeat/v1|owner|descent:day:floor:attempt|relic|log|salt`, so a commit
cannot be revealed for another player, another day, another floor, another
attempt or another relic. `Start`, `Commit`, `Cancel` and `Reveal` take user
calls only. The realm has no admin and no function that edits a board.

**The admin can do little.** The hub owner (the deployer, set in `init`) can
hide or show a room (`SetHidden`, which emits `RoomHidden`) and hand the role to
another address (`TransferAdmin`). It also keeps the launch ring: only the admin
may publish in the 8 cells around the hub (`cellOpen` in `publish.gno`), so the
two ring cells the six launch rooms leave free, (1,-1) and (-1,-1), stay the
admin's for good. There is no minting, no editing of rooms, scores or boards,
and no way to remove a room, so the admin cannot free a cell either (see
[Cells can be squatted for good](#cells-can-be-squatted-for-good)).
`Admin()` returns the current admin's address.

## What it does not promise

### Runs are public

The author's proof sits in the room realm's source, and every revealed log is on
chain. Anyone can replay a known route. The board keeps the first finder of each
route, and stars are personal, so copying a route earns stars but not someone
else's board slot.

### Timing is never verified

The chain replays a log of actions, one per beat, and never sees when a key went
down. The on-the-beat rule (an off-beat press costs a step) is a client rule, so
a log made with a script, an editor or a search needs no rhythm at all. A
perfect log can be searched offline, as before; see "Bots can play" below.
What the rule changes is how people play, not what the chain accepts.

### Commit-reveal only covers the mempool

It stops a new route being copied between broadcast and inclusion, for the
commit-to-reveal window. Once revealed, a log is public.

### The board compares routes by position only

`RouteHash` hashes the hero's position on every beat, not the inputs
(`gno/p/tbdev/torchbeat/sim/run.gno`). Once a route is on a room's board, a
different owner's run with the same positions never enters it, even with less
damage (`rankRun` in `play.gno`).

### One board slot per owner

The board keeps the top 3 runs (`boardSize`). Each owner holds at most one slot.
A better run by the same owner replaces theirs; a worse one is ignored.

### Expired commits stay

A commit older than 600 blocks can no longer be revealed (`expired`), but it is
not deleted. It stays, with its storage deposit, until the player commits again
(one pending commit per player, so the new one replaces it) or calls `Cancel`.
A failed reveal also keeps the commit.

### Renown can be farmed

Renown counts unique clearers of the rooms you authored, the author excluded.
Throwaway accounts can farm it. Players with an `r/sys/users` name are shown by
that name and everyone else by a shortened address; there is no separate list
of named accounts.

### Bots can play

The game is fully deterministic, with no randomness and no salt chosen by an
admin. A program can search for good routes; this repo ships one
(`wasm/cmd/solve`, a breadth-first solver used to find the launch rooms' proofs).

### The namespace check fails open where `r/sys/names` is off

`IsAuthorizedAddressForNamespace` returns true for everyone while the verifier
is disabled (`examples/gno.land/r/sys/names/verifier.gno`: `if !isEnabled {
return true }`). On such a chain, the hub's own namespace check does nothing,
and only the chain's deploy rules decide who can deploy at a room's path. Onyx
enforces it: a read-only query on 2026-11-26 had `r/sys/names` refuse a foreign
address for a namespace. That is a reading of today's chain, not a promise.

### Hiding a room

A hidden room cannot be revealed or verified (`hidden`), and its page says it is
hidden. It keeps its cell and still counts for adjacency for players who
cleared it before. `World()` marks it `"hidden": true`, and the hub home lists
the hidden rooms (the first 32 by path, with a count of the rest), each linked
to its page and marked as hidden by the admin. The `RoomHidden` events are the
full record.

### Cells can be squatted for good

The map has 1,088 cells (within 16 of the hub on both axes, minus the hub), and
a room keeps its cell forever: no function removes a room, `SetHidden` only
flips a flag (`hub.gno`), and `cellOpen` refuses any cell that holds a room,
hidden or not (`publish.gno`). Anyone with a namespace (on Onyx, every address
has one) can publish rooms that pass the checks, and proofs can be found by
program (`wasm/cmd/solve`), so publishing is scriptable. The only price is
storage: about 3.1 to 3.5 GNOT of deposit per room at the launch rooms' and the
Forge's sizes (addpkg plus `Publish`, see [Storage
deposits](#storage-deposits)), plus small fees.

So a funded griefer can take the cells along the frontier, or every free cell
(on the order of 3,400 GNOT at those sizes), and decide where the world can
grow. Other authors can still build next to the griefer's rooms, and players
can pass them by replaying their public proofs, but a full map shuts out every
later author. The admin has no remedy: hiding a squatted room keeps its cell
and makes it worse, since a hidden room cannot be cleared and so blocks the way
for anyone who had not cleared it before. Freeing cells needs a hub change (a
reclaim rule, or a refundable bond per cell), which this v1 hub, being
immutable, cannot get; it would be a new hub version.

### Two devices, one account

The hub keeps one pending commit per player (`commits`, keyed by address, in
`play.gno`), and a new `Commit` replaces it. The client's lock
(`navigator.locks` in `web/src/chain/queue.ts`) only orders the tabs of one
browser. Two devices or browsers saving for the same account at the same time
can replace each other's pending commit; the other device's reveal then fails
with `none` (another room) or `mismatch` (same room). After `none` the client
commits once more; after `mismatch` it marks the save failed. Nothing false is
recorded and only fees are lost, but save from one device at a time.

### Sessions allow every hub function

The web client's session key is made in the browser, kept in `localStorage`,
and allowed `vm/exec` on the hub, the descent realm and the Tavern (those the
build has), with a 50 GNOT spend limit and a 7-day expiry
(`web/src/chain/session.ts`). Anyone who can read that browser profile can spend
up to the limit on those realms as the player until it expires.

The allow path covers every hub function, `SetHidden` and `TransferAdmin`
included. So the client reads the hub's `Admin()` before it makes a session
and refuses when the account is the admin, or when it cannot read the admin
(`createSessionWithAdena`). The admin can still save by approving each call in
Adena, or play as a guest; admin actions stay on gnokey. This guard lives in
the client only: a session the admin creates by hand (gnokey, another client)
for `vm/exec:<hub>` would carry the admin's powers. Keep the admin on a key that
never signs into a browser, and move the role there with `TransferAdmin` if
the deploy key does.

Sign-out asks Adena to revoke the key on chain (`/auth.m_revoke_session`,
signed by the player) and forgets it in the browser either way. If the player
declines or the revoke fails, the key stays valid on chain until it expires,
up to 7 days, and the client says so. Revoking through Adena is untested with
the real extension (see [Not verified](#not-verified)).

The hub path is fixed at build time. An Onyx build without `VITE_TB_HUB` has
no hub at all: it reads nothing from the chain and refuses to sign or create a
session (`requireHub` in `web/src/chain/config.ts`), so it can never be steered
to whoever registers the source tree's placeholder namespace. Only the local
gnodev preset defaults to `gno.land/r/tbdev/torchbeat/v1`.

### Unpaged reads

`PlayerData` returns every room a player has cleared in one string. The map has
at most 1,088 rooms (cells within 16 of the hub on both axes, minus the hub), so
it is bounded, but it has not been measured at that size. `World()` lists every
room the same way.

### Storage deposits

Every byte a transaction stores locks 100 ugnot (measured on gnodev: 24,128
bytes cost 2,412,800 ugnot). A clear stores progress, board, player, explorer
index and commit entries; one clear spent 1,032,400 ugnot from the session in
`npm run e2e:chain`, mostly deposit. A Forge room locks about 1.3 GNOT at addpkg
and 2.2 GNOT at `Publish` (12,943 and 22,333 bytes for the largest room built).
Rooms are never removed, so their deposits are never returned. The Daily
Descent's deposits are listed [above](#the-daily-descent). Trim storage before
any mainnet launch.

### Gas budgets

The engine is written to a 100M gas budget per replay, which is ours, not the
chain's. Onyx's block limit is 3B gas (`MaxGas`) and its gas price 1 ugnot per
1000 gas (read-only queries, 2026-11-26). The worst pinned replays are 95.16M
(16 monsters, 240 beats) and 98.12M (8 gates toggling every beat), leaving 1.9M
of headroom (`gno/p/tbdev/torchbeat/sim/filetests/`). Queries such as `Verify`
and `Render` run under the node's query ceiling of 3B gas (`DefaultQueryMaxGas`
in gno.land's `pkg/sdk/vm/keeper.go`). The worst room page costs 255.6M gas to
render (`render_gas_test.gno` probes). A descent `Reveal` is held to the same
100M: the worst measured, one adversarial 160-beat log on the heaviest-`Layout`
floor with a full board, is 73,518,602 gas for the realm's work, about 74.75M
with package loading (`z_gas_full_cap` filetests in the descent realm). That is
a measured case, not a proven bound. Gas wanted for each transaction comes from
simulating that call (a fixed limit only when simulation fails), so the fee
follows the actual log.

### The Daily Descent

These come with the descent's design and with how the
client sends runs.

**Floors are public in advance.** `gen` draws every floor from the day number
alone, and it is a public package, so anyone can draw next week's floors today
and search them for fast routes, with a program if they like
(`wasm/cmd/descent`, `wasm/cmd/solve`). The board measures who found a fast
route and played or sent it, not who saw the floor first, and it cannot tell a
route found by a tool from one found by hand. The same is true of every room.

**The day follows block time.** "Today" is the UTC day of the block's time,
which validators set within consensus limits, not anyone's wall clock. An
attempt belongs to the day it started: a floor committed before midnight can
still be revealed after it, but no new commit is taken for an old day's attempt
(`old day`). A day's board is final once the day has ended and the last reveal
window (600 blocks) has closed.

**Deposits grow with players, and pruning keeps them bounded.** Each player
pays once for a record (2,406 bytes, about 0.24 GNOT) and each day keeps one
packed board of at most 50 rows plus the ten floor bests. A day's first full
descent by a new player stores 5,553 bytes (about 0.56 GNOT); an improving
reveal about 162 bytes (the descent realm's storage filetests). A day more than
7 days old is cut down to its winner, one day per `Start`. Freeing storage
returns its deposit to the account whose transaction freed it, so whoever's
`Start` prunes an old day gets that day's refund, not the players who paid for
it.

**Play is local; only better runs are sent.** Attempts play in the browser
against the generator's WebAssembly build. Only an attempt that beats the
player's best of the day on chain is sent, and only its cleared floors: a death
or an out-of-time floor is never revealed, so the chain never learns of failed
tries. Each floor is a `Commit`, then a `Reveal` in a later block, sent by the
play key in the background (`web/src/chain/descentq.ts`). A run of day D is
sent only while the chain's day is D; after midnight its remaining floors stay
on the device.

**The play key's scope.** The session key the client makes at sign-in may call
the hub, the descent realm and the Tavern (`vm/exec` on those three paths), up
to 50 GNOT of spend over its life (fees and deposits count), and expires after
7 days (`web/src/chain/session.ts`). Anyone who can read the browser profile
can use it within those limits until it expires or is revoked. A key made
before the descent and the Tavern existed lacks their paths and cannot be
amended, so the client asks the player to sign once more.

**Two tabs, one player.** Only one tab sends a player's descent at a time: an
exclusive lock per player (Web Locks, else a lease in `localStorage` that
lapses after 60 s) makes a second tab report "busy" and send nothing. If two
tabs play at once, the better run is the one sent; the other is told why it was
not. Even without the lock, the realm refuses a duplicate `Commit` or `Reveal`
(`pending`, `none`), and every refusal shows in the signer's simulation before
broadcast, so it costs no fee. Two devices are not covered by the lock: a
`Start` on one replaces the other's chain attempt, and the other device's
sender starts again from its own run, at most three times per run.

**A run cut off may stay unsent.** The sender keeps its place in
`localStorage` and picks the run up after a reload, sign-in or reconnect. A run
whose tab closes before its end is recorded may be treated as still live in
another tab, and a run whose day the chain has left is never sent. Either way
the floors stay on the device, and the board under the Tavern shows that
device's best as "not submitted" with the reason.

## Checked on Onyx

Read-only queries against Onyx on 2026-11-26 (nothing was deployed):

- `r/sys/names` enforces namespaces: it refused a foreign address.
- `code_submission_policy` is `inert`, so an addpkg is parked until the
  approver enables it.
- `inert_submission_charge` is empty: no per-upload charge. Governance can set
  one (a flat fee kept from the uploader on every addpkg, capped at 1000 GNOT;
  `keeper.go` and `params.go` in gno.land's `pkg/sdk/vm`); none of the costs in
  this repo include one.
- Block `MaxGas` is 3B gas; the gas price is 1 ugnot per 1000 gas.

These are readings of a live testnet, which governance can change.

## Not verified

- **Onyx.** Nothing has been deployed to Onyx yet. Everything here was run on
  gnodev v1.8.0-rc.1 and gno's integration test chain. The approver's enable
  step was measured on that chain under the inert policy on 2026-11-27, on the
  build `tools/deploy.sh` uploads: sim 10.3M, commit 4.5M, gen 19.5M, hub
  34.5M, a room 22.3M, descent 26.8M, tavern 26.3M gas. A calibration against
  three real Onyx enables put Onyx about 0.4M higher. On Onyx the approver sent
  its recent enables with 1.2x the simulated gas and a fee by gas price (2
  ugnot per 1000 gas wanted), with no flat-fee cap in effect, and the largest
  recent one used 61.7M gas (1,370 enable transactions read on 2026-11-27). Its
  source defaults to a flat 100,000 ugnot fee, which would cap gas wanted at
  50M to 100M depending on the gas price; every package above fits under
  either. That is an observation of today's approver, not a promise.
- **Adena.** The sign-in and Forge publish flows were built against Adena's
  source API and tested with a local signer, not with the Adena extension and a
  real wallet. The revoke message copies the shape of the session-create one
  and was not checked against Adena's source: a revoke signed by the player's
  own key works on gnodev (`npm run e2e:chain`), but whether Adena accepts
  `/auth.m_revoke_session` is unknown. Two flows send it. Renewing a play key
  bundles the revoke of each older key the chain still holds with the create,
  in one approval. If Adena or the chain refuses that bundle for any reason
  other than a network error, the player's own "no", or a locked, busy or
  disconnected wallet, the client asks once more with the create alone, keeps
  the older keys listed in the browser without their private keys, and names
  them again at the next renewal or sign-out; until then they count toward the
  16 sessions an account may hold. Sign-out sends the revokes alone; if they
  are refused, it still forgets the key and says it stays valid until it
  expires.
- **Audio.** The sound and music files pass loudness checks; nobody has
  listened to them in the game yet.
