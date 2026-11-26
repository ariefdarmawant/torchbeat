# Torchbeat

**A dungeon the gno.land community digs together.** The dungeon is one shared
world map on gno.land. Every room on it is its own realm, published from its
builder's namespace, and the map grows wherever people build. You explore by
clearing rooms: a room opens to you once you have cleared a room next to it.

Each room is a short real-time crawl on a beat. Hold a direction and the hero
glides tile to tile, spikes rise on the kick drum, archers draw their aim line
before they fire, and a dash can shove a slime into a pit. You play in the
browser at 60 fps. When you clear a room, the chain replays your inputs beat by
beat with the same engine, and only a replayed clear counts. Each room's best
run plays back as an animation drawn by the chain on the room's gno.land page.

An entry for the gno.land Gnome Tavern hackathon. Built and tested on gnodev
v1.8.0-rc.1, the version the Onyx testnet runs. It is not deployed on Onyx yet
(see [What has been checked](#what-has-been-checked)).

- [Play it](#play-it)
- [How it works](#how-it-works)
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

The game opens straight into Cellar Door. The first key starts the music and
the run. Guest clears are kept in the browser; after you sign in with Adena,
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
| Arrows or WASD | step; hold to keep gliding on the beat |
| Shift or Space | dash 2 tiles (crosses one pit or spike tile, shoves a monster) |
| Z or `.` | wait one beat |
| R | restart (death rewinds 2 seconds, then restarts by itself) |
| Enter | next room, after a clear |
| M | world map: rooms, races against the best run, sign-in, saves |
| F | the Forge, the room editor |
| N | mute |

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
| `r/<ns>/torchbeat/v1` | the hub: room registry, world map, commit-reveal, rewards, boards, `Render`, read API |
| `r/<ns>/torchbeat/rooms/*` | the six launch rooms, published through the same `Publish` as anyone's |
| `r/<other>/tavern` | a message board in another namespace that only dungeon clearers can post to |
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
`RoomOpened`, `Clear` and `RoomHidden`. The tavern (`gno/r/tbother/tavern`) is a
worked example from another namespace.

The read API, events, reason codes and a step-by-step tavern walkthrough are in
[docs/build-on-torchbeat.md](docs/build-on-torchbeat.md). The commit-reveal
helper is documented in
[gno/p/tbdev/torchbeat/commit/README.md](gno/p/tbdev/torchbeat/commit/README.md).

## Deploy your own

**Before you deploy, read this.** Packages cannot change once they are on chain.

- **Host the web client first, at its final URL.** `--play-url` is baked into
  the hub's pages as the play link and cannot be changed later. Build that
  client with the `VITE_TB_HUB` the script prints (a `--dry-run` prints the
  same one, so you can build and host before sending anything).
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

1. Copies the 10 packages into a build directory without their test files,
   rewrites `tbdev` and `tbother` (imports, `gnomod.toml` module lines, page
   links) to `--ns` and `--tavern-ns`, sets the hub's play link to `--play-url`,
   and runs `gno lint` on the result. The source tree is never changed. Tests
   stay out of the upload because they cost gas there: on gnodev the engine's
   addpkg took 132.4M gas with its tests and 53.1M without.
2. Uploads them in dependency order (sim, commit, hub, the six rooms, tavern)
   with `gnokey maketx addpkg`, and after each one polls `vm/qpkgmeta_json` every
   5 seconds until the package is live. On Onyx that wait is the approver
   enabling it.

   Gas comes from a fixed table sized for the packages even with their tests
   in them (sim 160M, commit 15M, hub 220M, room 40M, tavern 45M, Publish
   50M). Against the test-free build on gnodev that is 1.5x to 1.7x for the
   rooms, the tavern and the largest `Publish` (30.6M), 2x for the hub, 2.5x
   for commit and 3x for sim; addpkg under the inert policy uses less. With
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
   ```

The key that deploys the hub becomes its admin. gnokey asks for your key's
password itself, once per transaction (16 in all; 32 with `--estimate`, since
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
addpkg only parks the package, and the approver's enable runs the rest. A
calibration against three real Onyx enables put Onyx about 0.4M above the
local enable figures.

| Package | addpkg, gnodev | addpkg, inert | enable, inert | Stored |
|---|---:|---:|---:|---:|
| sim | 54,018,782 | 47,689,976 | 10,137,653 | 24,128 bytes |
| commit | 6,064,671 | 4,359,663 | 4,472,047 | 5,086 bytes |
| hub | 108,266,528 | 77,434,187 | 34,394,729 | 101,735 bytes |
| each room | 26.0M to 26.4M | 6.2M to 6.6M | 22.3M | 12,320 to 12,628 bytes |
| tavern | 27,311,447 | 6,077,671 | 24,959,144 | 7,608 bytes |

The inert columns for the hub and the tavern were measured before their last
changes (the hub's `Admin()` and hidden-room `Commit` check, the tavern's one
post per author); on gnodev those changes moved the hub's addpkg by +0.6M and
the tavern's by -1.2M. Every enable is well under the cap the design notes give
for Onyx's approver (about 100M). `Publish`, cellar to bridge, used 17,917,369
to 30,559,995 gas and stored 18,747 to 22,754 bytes.

Storage locks 100 ugnot per byte (on gnodev, 24,128 bytes cost 2,412,800
ugnot). A full deploy stores 345,621 bytes, about 34.6 GNOT in deposits, plus
fees of 0.98 GNOT from the gas table (0.59 GNOT with `--estimate` on gnodev's
figures, less under the inert policy, where addpkg costs less). Of the
deposits, the tavern's key pays about 0.8 GNOT. Onyx takes no per-upload charge
today; a chain that did would add it 10 times (see
[What has been checked](#what-has-been-checked)).

**A Forge room** at the editor's limits (20x14, 16 monsters, a 240-beat proof):
addpkg 26,894,244 gas and 12,943 bytes (about 1.3 GNOT), `Publish` 75,703,191
gas and 22,333 bytes (about 2.2 GNOT).

## Limits

The short version: runs are public and the game is deterministic, so known
routes can be copied and bots can play; the chain only promises that every
counted clear really clears the room. Commit-reveal stops a new route being
copied out of the mempool, and the board keeps the first finder of each route.
Renown can be farmed with throwaway accounts. The admin can hide or show a
room, hand the role on, and publish in the launch ring, whose two free cells
stay the admin's for good; nothing else. Rooms are never removed, so a funded
player can take map cells for good (about 3.1 to 3.5 GNOT of deposit each) and
nobody, the admin included, can free them. Two devices saving for one account
at once can replace each other's pending commit. Clears and rooms lock storage
deposits.

[docs/threat-model.md](docs/threat-model.md) has the full list, including
cell squatting, expired commits, unpaged reads, sessions and the namespace
check.

## What has been checked

On a local gnodev v1.8.0-rc.1 node:

- `gno test ./...` in `gno/`, `go test ./...` in `wasm/` and `npm test` in
  `web/`.
- `tools/e2e.sh`: publishes the six rooms, clears Cellar Door by commit-reveal
  as a second player, claims a badge, posts to the tavern, hides and shows a
  room, renders the pages and checks `Verify`.
- `tools/deploy.test.sh --gnodev`: the deploy script end to end.
- In `web/`: `npm run smoke` (a production build in Chrome plays Cellar Door to
  CLEAR), `npm run smoke:world` (sign-in with a dev key, claims, VERIFIED,
  races, dares, offline play), `npm run smoke:forge` (a room built, exported,
  deployed and published) and `npm run e2e:chain` (session-signed Commit and
  Reveal).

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
