# Torchbeat

**A dungeon the gno.land community digs together.** The dungeon is one shared
world map on gno.land. Every room on it is its own realm, published from its
builder's namespace, and the map grows wherever people build. You explore by
clearing rooms: a room opens to you once you have cleared a room next to it.

Each room is a short real-time crawl on a beat. You step by pressing a key on
the beat, spikes rise on the kick drum, archers draw their aim line before they
fire, and a dash can shove a slime into a pit. You play in the browser at 60 fps. When you clear a room, the chain replays your inputs beat by
beat with the same engine, and only a replayed clear counts. Each room's best
run plays back as an animation drawn by the chain on the room's gno.land page.

Every UTC day there is also a Daily Descent: ten floors drawn from the date
alone, the same for everyone, with a board the chain keeps by replaying every
counted floor. The Tavern, a realm in another namespace, is the game's chat.

An entry for the gno.land Gnome Tavern hackathon. Built and tested on gnodev
v1.8.0-rc.1, the version the Onyx testnet runs. It is not deployed on Onyx yet
(see [What has been checked](#what-has-been-checked)).

- [Play it](#play-it)
- [How it works](#how-it-works)
- [Daily Descent](#daily-descent)
- [Tavern chat](#tavern-chat)
- [Build a room](#build-a-room)
- [Build on it](#build-on-it)
- [Deploy your own](#deploy-your-own)
- [Gas and costs](#gas-and-costs)
- [Limits](#limits)
- [FAQ](#faq)
- [Credits](#credits)

## Play it

Run the client locally. It needs Go (for the engine's WebAssembly build) and
Node.

```sh
bash wasm/build.sh            # compiles the engine to web/public/sim.wasm
cd web && npm ci && npm run dev
```

The game opens straight into Cellar Door. The first key starts the music; the
run starts with your first press on the beat, after a two-beat count-in. Guest clears are kept in the browser; after you sign in with Adena,
"Claim your N clears" submits them in order.

A build for Onyx needs `VITE_TB_HUB`, the hub it reads and signs for
(`tools/deploy.sh` prints it). Without it the client never touches the chain:
it plays the six launch rooms offline, says so in a banner, and refuses to sign
in, so it cannot be pointed at a hub nobody here controls. Only the `local`
preset (`VITE_TB_NETWORK=local`, gnodev) defaults to the source tree's
`gno.land/r/tbdev/torchbeat/v1`. When a configured hub cannot be reached, the
launch rooms also play offline until it answers.

| Key | Action |
|---|---|
| Arrows or WASD | step, on the beat |
| Shift or Space with a direction | dash 2 tiles (crosses one pit or spike tile, shoves a monster) |
| Z or `.` | wait one beat |
| R | restart (death rewinds 2 seconds, then restarts by itself); in the Daily Descent, a new attempt |
| D | on the title card: the Daily Descent (the header's button works too) |
| Enter | next room, after a clear |
| M | world map: rooms, races against the best run, sign-in, saves |
| F | the Forge, the room editor |
| N | mute |

**Pressing on the beat.** A step happens only when the key goes down on the
beat: the beat is an 8th note at 94 BPM (319 ms), and a press within 110 ms of
it counts. One stray press between beats does nothing; press
again on the beat and the hero moves. Mashing costs a step: a second press
between the same two beats makes the next beat a stumble (a wait), and the hero
shows a "miss". Holding a key does not repeat, so
every step is its own press. Press Shift or Space together with a direction in
one beat to dash. The ring at the hero's feet shows the beat, and a streak line
counts on-beat presses in a row. For Bluetooth or other delayed audio, the
Timing earlier and later buttons on the title card and the map move the window
in 10 ms steps (up to 300 ms either way) and are remembered in this browser.

**Scoring.** A room's score is the same as before: fewer beats first, then less
damage. Beats are the steps of the log, so rhythm is the score: a stumble is a
beat spent on nothing, and a clean run is a short one. The chain never sees key
timing, only the log of actions it replays.

To play against a local chain, `npm run smoke:world` (in `web/`) shows the whole
path: it starts a throwaway gnodev node, publishes the rooms, builds the client
for the `local` preset and plays a clear through to VERIFIED.

## How it works

```
  browser: web/                                    gno.land
 +-------------------------------+   Commit, Reveal    +----------------------------------+
 | play loop at 60 fps           | ------------------> | r/<ns>/torchbeat/v1   (the hub)  |
 | engine: sim compiled to WASM  |                     |   replays the log with sim.Run   |
 | session key signs silently    | <------------------ |   world map, boards, players     |
 +-------------------------------+  qeval: Verify,     |   Render: SVG map and replays    |
                                    World, Board, ...  +----------------------------------+
                                                          ^ Publish (once)     | HasCleared,
                                                          |                    | RoomCounts, ...
                                         +----------------+---+     +----------v-----------+
                                         | room realms        |     | r/<other>/tavern     |
                                         | r/<author>/<room>  |     | only clearers post   |
                                         +--------------------+     +----------------------+
```

| Package | What it is |
|---|---|
| `p/<ns>/torchbeat/sim` | the engine: pure, no imports, fixed arrays, at most 100M gas per replay |
| `p/<ns>/torchbeat/commit` | a small commit-reveal helper (owner-bound, block-delayed, expiring), reusable |
| `p/<ns>/torchbeat/gen` | the Daily Descent's floor generator: ten floors from a day number, and a witness route for each |
| `r/<ns>/torchbeat/v1` | the hub: room registry, world map, commit-reveal, rewards, boards, `Render`, read API |
| `r/<ns>/torchbeat/rooms/*` | the six launch rooms, published through the same `Publish` as anyone's |
| `r/<ns>/torchbeat/descent` | the Daily Descent: attempts, floor-by-floor commit-reveal, the day's board, streaks; no admin |
| `r/<other>/tavern` | the game's chat, in another namespace: only dungeon clearers can post |
| `web/` | Vite, TypeScript and Canvas2D client, Adena and session signing, the Forge |

**One engine, two builds.** The engine's `.gno` files are valid Go.
`wasm/build.sh` copies them to `.go` and compiles them for the browser, so the
client and the hub run the same code. Golden vectors with a state hash for every
beat run under both `gno test` and `go test`, and `Run` is fuzzed in Go.

**A clear, from key to chain.** The client plays locally, checks the run with
`Verify` through `vm/qeval` (free), then sends `Commit` (a hash of the run) and,
in a later block, `Reveal` (the inputs). The hub replays them and, if they
clear, records the clear, stars, any relic from the chest, renown for the room's
author and the room's board, and emits `Clear`. With a session account, signing
in takes one Adena signature and every clear after that is silent.

**Rooms are data.** A room realm calls the hub's `Publish` once. The hub checks
the caller and namespace, validates the room, replays the author's proof, and
stores a copy. Nothing from a room runs while anyone plays. After that the room
realm keeps living in its own transactions: its own page with lore that opens at
10, 50 and 100 clears, and a `Claim` that records its badge for players who
cleared it.

The full design is in [docs/design.md](docs/design.md).

## Daily Descent

Ten floors a UTC day. `gen` draws them from the day number alone, so every
player gets the same floors, and the browser draws them itself (the generator
runs in the same WebAssembly build as the engine). Press D on the title card,
or the header's "Daily descent", to start.

The rules:

- An attempt starts on floor 1 with 3 hearts and no relic, and carries its
  hearts from floor to floor. A death ends the attempt. R starts a new one, and
  tries are unlimited: they play in your browser and cost nothing.
- Arriving at floors 4 and 8 heals 1 heart, up to your maximum.
- One floor a day has a chest. Its relic follows the day number: Featherboots
  on even days, Ironheart on odd days. Taking it sets your maximum hearts
  (Featherboots 2, Ironheart 4) and cuts any hearts above the new maximum.
  Relics from the dungeon do not carry into the descent.
- A floor allows 160 beats. Past that the floor ends out of time, and so does
  the attempt.
- The day's board ranks each player's best attempt: more floors first, then
  fewer beats, then less damage, then the earlier commit.
- Your streak counts consecutive UTC days on which an attempt reached floor 3
  (two floors cleared). It drops to 0 once a whole day passes without one.
- The day is the chain's block time in UTC. An attempt belongs to the day it
  started; a floor committed just before midnight can still be revealed after.

**What reaches the chain.** Only an attempt that beats your best of the day on
chain is sent, and only its cleared floors: a death is never revealed. The play
key sends it in the background with no popup: `Start`, then for each floor a
`Commit` and, in a later block, a `Reveal` with the floor's inputs. The realm
draws the floor again from the attempt's day, replays the inputs from the
hearts and relic the attempt carries, and counts the floor only if that replay
clears it. While this device's best beats your row on the board but is not on
chain, the board under the Tavern shows it as "not on chain yet" while it is
being sent, and "not submitted" with the reason when it is not being sent
(signed out, a play key made before the descent existed, sending paused or
refused). The board reads the
chain when it comes into view, after each of your floors lands, and otherwise
at most every 30 seconds.

**Every floor can be cleared.** The generator lays each floor around a route it
walks first, and that route is the floor's witness. Every floor from 2026-11-26
through 2030-12-31 (14,970 floors) was replayed with its witness under all
three relic states, starting from 1 heart: each one clears with zero damage
(`cd wasm && go run ./cmd/descent -prove -from 2026-11-26 -to 2030-12-31`). So
an attempt that reaches a floor with 1 heart left can still clear it.

**What it costs.** The gas below is what a transaction used. The fee is set by
the gas a transaction asks for, gas wanted / 1000 ugnot at Onyx's price, and is
charged in full whatever it uses, as in [Deploy your own](#deploy-your-own).
Storage locks 100 ugnot per byte and is returned when that storage is freed.
Measured on gno v1.8.0-rc.1:

| What | Gas | Source |
|---|---:|---|
| `Start` | 9,336,116 | `tools/e2e.sh`, gnodev |
| `Commit` | 9,150,048 | `tools/e2e.sh`, gnodev |
| `Reveal`, floor 1 (18 beats) | 22,335,606 | `tools/e2e.sh`, gnodev |
| `Reveal`, floors 1 to 10 of one full attempt | 22.7M to 36.7M | `npm run e2e:chain`, gnodev |
| `Reveal`, worst measured: one adversarial 160-beat log on the heaviest-`Layout` floor, full 50-row board | 73,518,602 (about 74.75M with package loading) | `z_gas_full_cap` filetests in the descent realm, the reveal's share |

The gnodev figures include the transaction's own overhead (signature, package
loading); the filetest figure is the realm's work alone. The worst measured
reveal is one crafted log, not a proven upper bound. The client sets each
transaction's gas wanted from a simulation of that very call (a fixed limit
only when simulation fails), so the fee follows the actual log. A reveal stays
under the 100M budget the engine is held to: `gen` caps its floors so that the
costliest `Layout` plus `Parse` is 49,170,812 gas (day 21083, floor 10) and the
costliest realm path 57,326,314 (day 21181, floor 10), pinned by filetests in
`gno/p/tbdev/torchbeat/gen/filetests/`.

| Storage | Bytes | Deposit |
|---|---:|---:|
| your descent record, once (the first `Start`) | 2,406 | 0.24 GNOT |
| a day's first full descent by a new player, record included | 5,553 | 0.56 GNOT |
| a typical improving `Reveal` | 162 | 0.016 GNOT |

The storage figures come from the descent realm's `z_storage_*` filetests
(`gno/r/tbdev/torchbeat/descent/filetests/`). A day's board and floor bests are
packed into one object, and a day more than 7 days old is cut down to its
winner by the next `Start`, so a day's deposit stays small however many players
it has.

A full ten-floor attempt is 21 transactions. On gnodev it took 42 blocks and
spent about 1.07 GNOT from the play key, deposits included (`npm run
e2e:chain`, the day's first descent on a fresh chain). At Onyx's block time of
about 3.5 s that is roughly 2 to 2.5 minutes, an estimate from the block count,
while you keep playing. The 50 GNOT play key covers many of them.

## Tavern chat

The Tavern (`r/<other>/tavern`) is the chat panel at the top of the right
column. Anyone can read it. A player who has cleared at least one room posts by
typing and pressing Enter: up to 140 characters of letters, digits, spaces and
`. , ! ? ' -`, at most one post every 5 blocks per player. The realm keeps the
newest 50 posts. Posts are signed by the play key, so posting opens no popup.
The client asks `Since(seq)` for new posts every 4 seconds (gno.land's RPC has
no event subscription), so a post shows for everyone within a few seconds.
Messages and names are shown as plain text.

Names come from `r/sys/users`. A player without one gets "Claim your @name" in
the sign-in panel. It calls `r/sys/namereg/v0`'s `Register` through one Adena
approval (the registry only takes a direct call from your own account, so the
play key cannot do it). On Onyx, names look like `nym-<letters><3 digits>`: 5
to 13 lowercase letters, then 3 digits, with some prefixes reserved. The client
checks the format first and pays exactly the registry's current price, free by
default.

A post's gas was not measured on chain. The realm stores 40,291 bytes at
upload (`tools/deploy.test.sh --gnodev`); posts are written into a fixed ring of
50, so the chat's storage stays bounded.

## Build a room

Press F in the game to open the Forge.

1. Paint the room (7x7 up to 20x14 tiles, up to 16 monsters) and pick EXIT or
   SLAY.
2. Test-play it. Your clear becomes the room's proof, and its length is par
   (at least 12 beats).
3. Pick a free cell on the map next to an existing room. The Forge asks the
   hub's `CheckRoom` (free, through `vm/qeval`) whether it would accept the room
   there.
4. Export `room.gno` and `gnomod.toml`. The package path is under your address,
   `gno.land/r/<your address>/<room>`, and the Forge prints the two `gnokey`
   commands.
5. Run the `addpkg` command. On Onyx a new package waits until the chain's
   approver enables it; the Forge polls `vm/qpkgmeta_json` and says when it is
   live.
6. Call the room's `Publish` with its cell. The room opens on the map.

The hub refuses a room whose map is already on the world, whose cell does not
touch the map, or whose proof does not clear it. The 8 cells around the hub are
kept for the hub admin's launch rooms. A room at the Forge's largest size locks
about 3.5 GNOT in storage deposits (see [Gas and costs](#gas-and-costs)).

## Build on it

Any realm can ask the hub `HasCleared(addr, roomID)`, `RoomsCleared(addr)`,
`Renown(addr)`, `RoomCounts(roomID)` and `Admin()`, and any client can read the
world, boards and players as JSON through `vm/qeval`. The hub emits
`RoomOpened`, `Clear` and `RoomHidden`. The descent realm answers `Today()`,
`Board(day)`, `Attempt(addr)`, `Player(addr)` and `FloorBest(day, floor)` and
emits `DescentFloor` and `DescentEnd`; the tavern answers `Since(seq)`. The
tavern (`gno/r/tbother/tavern`) is a worked example from another namespace.

The read APIs, events, reason codes and a step-by-step tavern walkthrough are in
[docs/build-on-torchbeat.md](docs/build-on-torchbeat.md). The commit-reveal
helper is documented in
[gno/p/tbdev/torchbeat/commit/README.md](gno/p/tbdev/torchbeat/commit/README.md).

## Deploy your own

**Before you deploy, read this.** Packages cannot change once they are on chain.

- **Host the web client first, at its final URL.** `--play-url` is baked into
  the hub's and the descent's pages as the play link and cannot be changed
  later. Build that client with the `VITE_TB_HUB` and `VITE_TB_TAVERN` the
  script prints (a `--dry-run` prints the same ones, so you can build and host
  before sending anything).
- **Keep the admin key out of browsers.** The key that deploys the hub becomes
  its admin (`SetHidden`, `TransferAdmin`). The web client refuses to make a
  play key for the admin, but the admin should be a key that never signs into
  a browser at all. If you deploy with a key you also play with, move the role
  right after the deploy:

  ```sh
  # gas not measured for this call; 20M is generous for one small write
  gnokey maketx call -pkgpath gno.land/r/<ns>/torchbeat/v1 -func TransferAdmin \
    -args <cold address> -gas-fee 20000ugnot -gas-wanted 20000000 \
    -broadcast -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 mykey
  ```

The source uses placeholder namespaces: `tbdev` for the game and `tbother` for
the tavern. `tools/deploy.sh` deploys everything under yours with your own
gnokey key:

```sh
# preview: builds, lints and prints every command, sends nothing
tools/deploy.sh --dry-run --ns g1youraddress... --play-url https://your.host/torchbeat

# deploy to Onyx (the default --remote and --chain-id)
tools/deploy.sh --ns g1youraddress... --key mykey --play-url https://your.host/torchbeat
```

What it does:

1. Copies the 12 packages into a build directory without their test files,
   rewrites `tbdev` and `tbother` (imports, `gnomod.toml` module lines, page
   links) to `--ns` and `--tavern-ns`, sets the hub's and the descent's play
   link to `--play-url`,
   and runs `gno lint` on the result. The source tree is never changed. Tests
   stay out of the upload because they cost gas there: on gnodev the engine's
   addpkg took 132.4M gas with its tests and 53.1M without.
2. Uploads them in dependency order (sim, commit, gen, hub, the six rooms,
   descent, tavern)
   with `gnokey maketx addpkg`, and after each one polls `vm/qpkgmeta_json` every
   5 seconds until the package is live. On Onyx that wait is the approver
   enabling it.

   Gas comes from a fixed table sized for the packages even with their tests
   in them (sim 160M, commit 15M, gen 380M, hub 220M, room 40M, descent 140M,
   tavern 55M, Publish 50M). Against the test-free build on gnodev that is
   1.5x to 1.7x for the rooms, the tavern and the largest `Publish` (30.6M), 2x
   for the hub, 2.5x for commit and 3x for sim; addpkg under the inert policy
   uses less. gen (125.8M on gnodev) and descent (69.2M) were measured on
   gnodev only, so they get the factors of their kin: 3x for gen, a large pure
   package like sim, and 2x for descent, a realm like the hub. With
   `--estimate`, every
   transaction is simulated first (`-simulate only`) and sent with the
   simulated gas x1.2, rounded up to a multiple of 1000; the table is then the
   fallback when a simulation fails.
3. Calls each room's `Publish` in map order: cellar, leap, waltz, gallery, gate,
   bridge. Each cell touches one published before it.
4. Prints the settings for the web build (an Onyx build without
   `VITE_TB_HUB` stays offline), for example:

   ```
   VITE_TB_NETWORK=onyx
   VITE_TB_HUB=gno.land/r/g1youraddress.../torchbeat/v1
   VITE_TB_TAVERN=gno.land/r/g1youraddress.../tavern
   ```

   The client finds the descent beside the hub
   (`gno.land/r/<ns>/torchbeat/descent`).

The key that deploys the hub becomes its admin. gnokey asks for your key's
password itself, once per transaction (18 in all; 36 with `--estimate`, since
gnokey signs each simulation too); the script never reads key material. Fees
are gas_wanted / 1000 ugnot, rounded up (Onyx's gas price, checked
2026-11-26). If a step fails or a wait times out,
run the same command again: live packages (checked file by file against the
build) and rooms already on the map are skipped. A package that is live with
different files stops the run, since packages cannot change; pick a new `--ns`.

To put the tavern in a second namespace, as the design intends, add
`--tavern-ns <its namespace> --tavern-key <its key>`. `tools/deploy.sh --help`
lists every option.

`tools/deploy.test.sh` checks the script without sending anything (arguments,
the rewritten tree, `gno lint`, the printed commands).
`tools/deploy.test.sh --gnodev` also deploys for real to a throwaway gnodev
node, under the deployer's address with the tavern under a second key, checks
the result, and runs the deploy a second time to check that it sends nothing.

## Gas and costs

Measured locally with gno v1.8.0-rc.1: `gno test` for the engine and the pages,
gnodev for transactions.

**The engine** (filetest goldens in `gno/p/tbdev/torchbeat/sim/filetests/`,
pinned so any change fails the tests):

| Replay | Gas |
|---|---:|
| worst monster room: 16 monsters, constant fire, 240 beats | 95,163,384 |
| worst gate room: every step toggles all 8 gates | 98,122,481 |
| typical room: 6 monsters, 90 beats | 25,738,475 |

The engine's budget is 100M gas per replay. Queries such as `Verify` run under
the node's 3B query ceiling.

**Playing** (`tools/e2e.sh` and `npm run e2e:chain`):

| Transaction | Gas |
|---|---:|
| `Commit` | 7,931,842 |
| `Reveal`, Cellar Door (22 beats) | 16,300,613 |

The Daily Descent's costs are in [Daily Descent](#daily-descent).

One clear spent 1,032,400 ugnot (about 1.03 GNOT) from the session account,
mostly storage deposits. The 50 GNOT session covers about 48 clears.

**Pages** (`render_gas_test.gno` probes, `gno test -print-runtime-metrics`):

| Render | Gas |
|---|---:|
| the largest room page: 20x14, 16 monsters, its 240-beat best run animated | 255,615,077 |
| the home page with 20 rooms | 9,789,190 |
| the home page with 34 rooms, all hidden (32 listed) | 19,638,314 |

**Deploying** the test-free build `tools/deploy.sh` uploads. The gnodev column
and the storage come from `tools/deploy.test.sh --gnodev` (under a 40-character
address namespace). The inert columns come from gno's integration test chain at
v1.8.0-rc.1 with `code_submission_policy` set to `inert`, as on Onyx: there,
addpkg only parks the package, and the approver's enable runs the rest. They
were measured on 2026-11-27 on the same test-free build (`tools/deploy.sh
--dry-run`), one addpkg and one enable per package, each read from the
broadcast transaction's `GAS USED`. A calibration against three real Onyx
enables put Onyx about 0.4M above the local enable figures.

| Package | addpkg, gnodev | addpkg, inert | enable, inert | Stored |
|---|---:|---:|---:|---:|
| sim | 54,757,144 | 48,325,922 | 10,251,279 | 26,625 bytes |
| commit | 6,064,764 | 4,359,663 | 4,472,047 | 5,086 bytes |
| gen | 125,798,624 | 111,451,866 | 19,500,246 | 43,577 bytes |
| hub | 108,294,337 | 77,982,020 | 34,475,425 | 101,735 bytes |
| each room | 26.0M to 26.4M | 6,177,600 (cellar) | 22,283,024 (cellar) | 12,320 to 12,628 bytes |
| descent | 69,236,789 | 45,204,073 | 26,827,089 | 65,315 bytes |
| tavern | 33,311,531 | 9,549,834 | 26,347,998 | 40,291 bytes |

The gnodev column is from `tools/deploy.test.sh --gnodev` on 2026-11-27. For
the other five rooms only the gnodev figures are new; an earlier inert run put
their addpkg at 6.2M to 6.6M and their enable at 22.3M.

How Onyx's approver pays for an enable, as observed on 2026-11-27 from 1,370
real enable transactions: it simulates the enable and sends it with 1.2x the
simulated gas as gas wanted, and pays a fee by gas price, 2 ugnot per 1000 gas
wanted. No flat-fee cap was in effect: the fee grows with the gas, and the
largest recent enable used 61.7M gas. The only hard ceiling seen is the
block's `MaxGas` of 3B. The approver's source (gno's `contribs/gpao`) defaults
to a flat 100,000 ugnot fee instead, which would cap gas wanted at 100M at 1
ugnot per 1000 gas, or 50M at 2 per 1000; the largest enable above (the hub,
34.5M used, 41.4M wanted) fits under either. `Publish`,
cellar to bridge, used 18,014,766 to 30,657,392 gas and stored 18,747 to
22,754 bytes.

Storage locks 100 ugnot per byte (on gnodev, 26,625 bytes cost 2,662,500
ugnot). A full deploy stores 489,693 bytes, about 49.0 GNOT in deposits, plus
fees of 1.51 GNOT from the gas table (0.83 GNOT with `--estimate` on gnodev's
figures, less under the inert policy, where addpkg costs less). Of the
deposits, the tavern's key pays about 4.0 GNOT. Onyx takes no per-upload charge
today; a chain that did would add it 12 times (see
[What has been checked](#what-has-been-checked)).

**A Forge room** at the editor's limits (20x14, 16 monsters, a 240-beat proof):
addpkg 26,894,244 gas and 12,943 bytes (about 1.3 GNOT), `Publish` 75,703,191
gas and 22,333 bytes (about 2.2 GNOT).

## Limits

The short version: runs are public and the game is deterministic, so known
routes can be copied and bots can play; the chain only promises that every
counted clear really clears the room. Commit-reveal stops a new route being
copied out of the mempool, and the board keeps the first finder of each route.
Renown can be farmed with throwaway accounts. The Daily Descent's floors are
public in advance (anyone can run the generator), so its board measures who
found a fast route, not who saw the floor first. The admin can hide or show a
room, hand the role on, and publish in the launch ring, whose two free cells
stay the admin's for good; nothing else. Rooms are never removed, so a funded
player can take map cells for good (about 3.1 to 3.5 GNOT of deposit each) and
nobody, the admin included, can free them. Two devices saving for one account
at once can replace each other's pending commit. Clears and rooms lock storage
deposits.

[docs/threat-model.md](docs/threat-model.md) has the full list, including
cell squatting, expired commits, unpaged reads, sessions, the namespace check
and how descent runs are submitted.

## What has been checked

On a local gnodev v1.8.0-rc.1 node:

- `gno test ./...` in `gno/`, `go test ./...` in `wasm/` and `npm test` in
  `web/`.
- `tools/e2e.sh`: publishes the six rooms, clears Cellar Door by commit-reveal
  as a second player, claims a badge, posts to the tavern, hides and shows a
  room, renders the pages and checks `Verify`; then starts a Daily Descent
  attempt, commits and reveals floor 1 with the generator's own witness, and
  checks the `DescentFloor` event, `Attempt`, `Board`, `FloorBest` and
  `Player`.
- `tools/deploy.test.sh --gnodev`: the deploy script end to end, all 12
  packages.
- `go run ./cmd/descent -prove` in `wasm/`: every descent floor through
  2030-12-31 has a zero-damage witness under every relic.
- In `web/`: `npm run smoke` (a production build in Chrome plays Cellar Door to
  CLEAR), `npm run smoke:world` (sign-in with a dev key, claims, VERIFIED,
  races, dares, offline play), `npm run smoke:forge` (a room built, exported,
  deployed and published) and `npm run e2e:chain` (session-signed Commit and
  Reveal, a full ten-floor descent sent in the background, a Tavern post).

On Onyx, by read-only queries on 2026-11-26 (nothing deployed):

- `r/sys/names` enforces namespaces: it refused a foreign address;
- `code_submission_policy` is `inert` and `inert_submission_charge` is empty,
  so there is no per-upload charge (governance can set one: a flat fee kept
  from the uploader on every addpkg, capped at 1000 GNOT; `keeper.go` and
  `params.go` in gno.land's `pkg/sdk/vm`);
- block `MaxGas` is 3B gas and the gas price 1 ugnot per 1000 gas.

Not checked yet:

- a deploy to Onyx, including the approver enabling the packages (the enable
  gas above was measured locally, not on Onyx);
- Adena with a real wallet (sign-in, the play key revoke at sign-out, and the
  Forge's `Publish`);
- the audio, by ear.

## FAQ

**How does the chain check a clear?** A Torchbeat clear is a real-time run
that the chain replays beat by beat with the same deterministic engine the
browser plays, every room is its own realm, and all rooms share one world map.

**Is it cheat-proof?** No. It proves that each counted clear clears the room.
It cannot tell a person from a bot, and it cannot stop someone replaying a route
they have seen.

**Why are rooms data and not code?** If room code ran during play, a hostile
room could burn players' gas or fill storage on their dime. Rooms run their own
code only in their own transactions.

**Do I need a wallet to play?** No. Guest play needs nothing; a wallet only
saves clears on chain.

## Credits

- Pixel art: original, made for this game in code (a palette and sprite
  matrices) by `tools/art`, which renders `web/public/atlas.png`.
- Sound effects and music: generated with ElevenLabs for this game
  (`web/public/audio/CREDITS.txt`, `tools/audio`). UI blips come from a small
  WebAudio synth in `web/src/audio/audio.ts`.
- Font: Pixelify Sans, SIL Open Font License 1.1, through
  `@fontsource/pixelify-sans`.
- Built on gno.land's `p/nt/avl`, `p/nt/ownable`, `p/nt/markdown/sanitize`,
  `r/sys/names` and `r/sys/users`, and on `@gnolang/gno-js-client` and
  `@gnolang/tm2-js-client`.
