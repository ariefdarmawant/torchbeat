# Torchbeat

**A rhythm dungeon on gno.land with ten new floors every day.** Everyone gets
the same Daily Descent, the chain replays every counted floor with the same
engine you play in the browser, and the rooms around it are realms that players
build. Only a replayed clear counts.

![Daily Descent floor 3: the hero by a spike trap, the side panel counting beat 8 of 240 and the all-time total](docs/media/play.png)

**[Play it at torchbeat.vercel.app](https://torchbeat.vercel.app)** · **[Watch the 90 s demo](https://youtu.be/Wumw5X7sD4I)** · live on the Onyx testnet: [hub](https://onyx.testnets.gno.land/r/g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl/torchbeat/v1) · [Daily Descent](https://onyx.testnets.gno.land/r/g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl/torchbeat/descent) · [Tavern](https://onyx.testnets.gno.land/r/g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl/tavern/v2)

[Play it](#play-it) · [How it works](#how-it-works) · [Daily Descent](#daily-descent) · [Build a room](#build-a-room) · [Build on it](#build-on-it) · [Deploy](#deploy-your-own) · [Costs](#costs) · [Limits](#limits)

An entry for the gno.land Gnome Tavern hackathon, built and tested on gno
v1.8.0-rc.1, the version the Onyx testnet runs, and deployed there on
2026-11-28.

## What it is

The game opens on today's Daily Descent: ten floors drawn from the date alone,
the same for every player, new at 00:00 UTC. Clear them in one attempt with the
hearts you carry from floor to floor, and the day's board on chain ranks how
deep and how fast you went.

Around it is a world of rooms on one shared map, and it grows wherever people
build. A room opens to you once you have cleared a room next to it.

Each floor and room is a short real-time crawl on a beat. Hold a direction and the hero
glides tile to tile, spikes rise on the kick drum, archers draw their aim line
before they fire, and a dash can shove a slime into a pit. When you clear a
room, the hub realm replays your inputs beat by beat, and each room's best run
plays back as an animation drawn by the chain on the room's gno.land page.

- **Every clear is replayed on chain.** The engine's `.gno` files compile to
  WebAssembly for the browser, so the client and the hub run the same code.
- **Rooms are realms.** Anyone can paint a room in the Forge and publish it
  from their own namespace onto the map. Rooms are data: no room code runs
  while anyone plays.
- **A new descent every day, with no admin.** The descent realm draws each
  day's ten floors itself from the chain's date, so nobody uploads a map and
  nobody can change one. Its board, your streak and all-time totals all come
  from replayed floors.
- **Every floor is proven clearable.** Each floor is laid around a route the
  generator walks first. All 14,970 floors through 2030-12-31 were replayed
  with that route and clear with zero damage (see
  [Every floor can be cleared](#daily-descent)).
- **Routes can't be stolen in flight.** A clear is committed first and its
  inputs revealed in a later block, so nobody can copy a new route out of the
  mempool. On a tie, the earlier clear ranks first.
- **One signature to sign in.** After that, a session key signs every clear in
  the background, with no popups.
- **The Tavern.** The game's chat is a realm in another namespace that only
  players who cleared a room or a descent floor can post to, built on the hub's
  and the descent's public read APIs.

<p>
  <img src="docs/media/map-descent.png" alt="The map's first view: today's ten floors as small plans, marked cleared, next or locked" width="49%">
  <img src="docs/media/map-rooms.png" alt="The map's Rooms view: six launch rooms around the hub, with stars on a cleared room" width="49%">
</p>

## Play it

Open **https://torchbeat.vercel.app**. Guest play needs nothing; sign in with
[Adena](https://adena.app) on the Onyx testnet to save clears on chain.

| | Onyx package path |
|---|---|
| hub (world map, rooms, clears) | `gno.land/r/g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl/torchbeat/v1` |
| Daily Descent | `gno.land/r/g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl/torchbeat/descent` |
| Tavern | `gno.land/r/g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl/tavern/v2` |
| engine, floor generator, commit helper | `gno.land/p/g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl/torchbeat/{sim,gen,commit}` |

To run the client locally instead, you need Go (for the engine's WebAssembly
build) and Node. It needs Go (for the engine's WebAssembly build) and
Node.

```sh
bash wasm/build.sh            # compiles the engine to web/public/sim.wasm
cd web && npm ci && npm run dev
```

The game opens on today's Daily Descent: any key starts the music and floor 1.
The first time a room holds a monster or trap you have not met, a short hint
says how to get past it. Guest clears are kept in the browser; after you sign in with Adena,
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
| R | restart (death rewinds 2 seconds, then restarts by itself); in the Daily Descent, a new attempt |
| Enter | next floor or room, after a clear |
| M | the map: today's ten floors first; Tab switches to the rooms, their races and the relic and hero pickers |
| F | the Forge, the room editor |
| N | mute |

### Traps play the beat

Traps are drums in the music. Spikes near you shake a shaker before they
rise and click a hat as they rise. Gargoyles, slimes and arrows land on the
music's grid: a gargoyle clicks a rim as it glows and cracks a snare as it
fires, a slime plays a soft blip, an arrow sounds as it leaves. The
archer's aim click and the brute's toms (a low roll as it winds up, a
strike) sound as they happen. The nearest trap of each kind is the loudest,
and the torches flare and the hero bobs a pixel on every quarter note. Fewer
beats is a better score, so slipping through a gap without stopping pays
off: listen for it before you step. N mutes all of it (reduced-motion
settings turn the flare and bob off).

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
                                         | room realms        |     | r/<other>/tavern/v2  |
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
| `r/<other>/tavern/v2` | the game's chat, in another namespace: only players who cleared a room or a descent floor can post |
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
runs in the same WebAssembly build as the engine). Any key on the title card
starts it, and so does the header's "Daily descent".

The rules:

- An attempt starts on floor 1 with 3 hearts and no relic, and carries its
  hearts from floor to floor. A death ends the attempt. R starts a new one, and
  tries are unlimited: they play in your browser and cost nothing.
- Arriving at floors 4 and 8 heals 1 heart, up to your maximum.
- One floor a day has a chest. Its relic follows the day number: Featherboots
  on even days, Ironheart on odd days. Taking it sets your maximum hearts
  (Featherboots 2, Ironheart 4) and cuts any hearts above the new maximum.
  Relics from the dungeon do not carry into the descent.
- A floor allows 240 beats, about 38 seconds; the side panel counts them and
  turns red for the last 40. Past that the floor ends out of time, and so does
  the attempt.
- The day's board ranks each player's best attempt: more floors first, then
  fewer beats, then less damage, then the earlier commit.
- Your streak counts consecutive UTC days on which an attempt reached floor 3
  (two floors cleared). It drops to 0 once a whole day passes without one.
- Your record also keeps all-time totals: each day's best floors added up, and
  the days you cleared a floor. The side panel and your player page show them.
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

**What it costs.** A full ten-floor attempt is 21 transactions. On gnodev it
took 42 blocks and spent about 1.07 GNOT from the play key, deposits included,
so the 50 GNOT play key covers many of them. Gas and storage for each call are
in [docs/costs.md](docs/costs.md#daily-descent).

## Tavern chat

The Tavern (`r/<other>/tavern/v2`) is the chat panel at the top of the right
column. Anyone can read it. A player who has cleared at least one room or one
Daily Descent floor posts by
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
about 3.5 GNOT in storage deposits (see [docs/costs.md](docs/costs.md)).

## Build on it

Any realm can ask the hub `HasCleared(addr, roomID)`, `RoomsCleared(addr)`,
`Renown(addr)`, `RoomCounts(roomID)` and `Admin()`, and any client can read the
world, boards and players as JSON through `vm/qeval`. The hub emits
`RoomOpened`, `Clear` and `RoomHidden`. The descent realm answers `Today()`,
`Board(day)`, `Attempt(addr)`, `Player(addr)` and `FloorBest(day, floor)` and
emits `DescentFloor` and `DescentEnd`; the tavern answers `Since(seq)`. The
tavern (`gno/r/tbother/tavern/v2`) is a worked example from another namespace.

The read APIs, events, reason codes and a step-by-step tavern walkthrough are in
[docs/build-on-torchbeat.md](docs/build-on-torchbeat.md). The commit-reveal
helper is documented in
[gno/p/tbdev/torchbeat/commit/README.md](gno/p/tbdev/torchbeat/commit/README.md).

## Deploy your own

Packages cannot change once they are on chain. Read
[docs/deploy.md](docs/deploy.md) before you send anything: host the web client
at its final URL first (`--play-url` is baked into the hub's pages), and keep
the admin key out of browsers.

```sh
# preview: builds, lints and prints every command, sends nothing
tools/deploy.sh --dry-run --ns g1youraddress... --play-url https://your.host/torchbeat

# deploy to Onyx (the default --remote and --chain-id)
tools/deploy.sh --ns g1youraddress... --key mykey --play-url https://your.host/torchbeat
```

The script deploys all 12 packages under your namespace, waits for each one to
go live, publishes the six launch rooms and prints the settings for the web
build. A rerun skips what is already live.

## Costs

Measured on gno v1.8.0-rc.1 (gnodev and `gno test`). Onyx's gas price is 1
ugnot per 1000 gas, and storage locks 100 ugnot per byte until it is freed.

| What | Gas | GNOT |
|---|---:|---:|
| One room clear: `Commit` + `Reveal` (Cellar Door) | 7.9M + 16.3M | about 1.03, mostly deposits |
| Engine replay, worst measured room (budget 100M) | 98.1M | |
| Daily Descent `Reveal`, one floor of a full attempt | 22.7M to 36.7M | |
| A full ten-floor descent (21 transactions) | | about 1.07 |
| A Forge room at the editor's limits: addpkg + `Publish` | 26.9M + 75.7M | about 3.5 |
| Deploying everything (12 packages, six rooms) | | about 49.0 deposits + 1.5 fees |

Every figure, its source and how it was measured: [docs/costs.md](docs/costs.md).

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

On Onyx, by read-only queries on 2026-11-26:

- `r/sys/names` enforces namespaces: it refused a foreign address;
- `code_submission_policy` is `inert` and `inert_submission_charge` is empty,
  so there is no per-upload charge (governance can set one: a flat fee kept
  from the uploader on every addpkg, capped at 1000 GNOT; `keeper.go` and
  `params.go` in gno.land's `pkg/sdk/vm`);
- block `MaxGas` is 3B gas and the gas price 1 ugnot per 1000 gas.

On Onyx with a real Adena wallet (v1.22.5) on 2026-11-27, through the client's
own wallet and session code (`web/src/chain/`) against a small test realm:
signing in (one approval creates the play key), session-signed calls with no
popup, renewing the play key (the old key's revoke and the new key bundled in
one approval) and claiming a name through `r/sys/namereg/v0`. That test found
two problems, both fixed: Adena's default fee is below Onyx's minimum, so the
client now sets gas and fee itself from a simulation at the live gas price; and
Adena can report a transaction as rejected after broadcasting it, so the client
checks the chain before it trusts the wallet's answer.

Deployed on Onyx on 2026-11-28 with `tools/deploy.sh`: all 12 packages were
enabled by the approver and the six rooms published, for 50.48 GNOT in all
(deposits and fees, against the 50.5 estimated). The hub's, the descent's and
the tavern's pages render on gnoweb with the play link, and the hosted client
reads the hub, the board and the Tavern. A real Adena account then played five
descent floors from the hosted client, and all five were replayed and counted
on the day's board. The Tavern's first version gated on rooms only, so
`tavern/v2`, which also admits descent clearers, was deployed the same day
(about 4.2 GNOT).

Not checked yet:

- a Tavern post on `tavern/v2` from the hosted client with a real Adena
  account;
- the play key revoke at sign-out, and the Forge's `Publish`, with a real
  Adena wallet.

## FAQ

**How does the chain check a clear?** The client sends a hash of the run,
then the inputs in a later block. The hub replays them beat by beat with the
same deterministic engine the browser plays, and only a replayed clear counts.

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

## License

The code is MIT licensed (see [LICENSE](LICENSE)). The generated audio in
`web/public/audio` is not covered by it, and the Pixelify Sans font keeps its
own SIL Open Font License 1.1.
