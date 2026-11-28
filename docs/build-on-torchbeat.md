# Build on Torchbeat

The hub keeps a public record of who cleared what. Any realm can read it, and
any client can read it for free through `vm/qeval`. This guide lists the read
API and the events, then walks through the tavern, a realm in a different
namespace that only dungeon clearers can post to. The Daily Descent realm and
the tavern's chat feed have read APIs of their own, listed after it.

Paths below use the source tree's placeholder namespaces. On a real chain,
replace `tbdev` with the namespace the hub was deployed under (`tools/deploy.sh`
prints it).

```
hub:     gno.land/r/tbdev/torchbeat/v1
rooms:   gno.land/r/tbdev/torchbeat/rooms/<name>   (launch rooms)
         gno.land/r/<author>/<name>               (Forge rooms)
descent: gno.land/r/tbdev/torchbeat/descent       (the Daily Descent)
gen:     gno.land/p/tbdev/torchbeat/gen           (its floor generator)
tavern:  gno.land/r/tbother/tavern/v2
```

A room's ID is its realm's package path, for example
`gno.land/r/tbdev/torchbeat/rooms/cellar`.

## Predicates for other realms

Plain functions, not crossing, safe to call from your own realm. They read the
hub's state and return values, never pointers into it.

| Function | Returns |
|---|---|
| `HasCleared(addr address, roomID string) bool` | whether `addr` has cleared the room |
| `RoomsCleared(addr address) int` | how many rooms `addr` has cleared |
| `Renown(addr address) int` | unique clearers of the rooms `addr` authored, `addr` itself not counted |
| `RoomCounts(roomID string) (clears, uniques int)` | a room's total clears and unique clearers; `(0, 0)` for an unknown room |
| `Admin() string` | the hub admin's address (in `hub.gno`) |

The source is `gno/r/tbdev/torchbeat/v1/api.gno`.

## JSON reads for clients

These return JSON as a string. They never panic.

| Function | Returns |
|---|---|
| `World() string` | every room, sorted by ID: `[{"id","name","x","y","clears","hidden"}]` |
| `RoomData(roomID string) string` | `{"grid","props","objective","par","author","x","y","clears","uniques","chest"}`, or `{}` |
| `Board(roomID string) string` | the top 3 runs, best first: `[{"owner","beats","damage","route","log","height","relic"}]` |
| `PlayerData(addr string) string` | `{"renown","relics","stars","cleared","rooms":[{"id","best","damage","stars"}]}`, rooms sorted by ID |
| `Verify(roomID, log string, relic int, owner string) string` | the same checks and replay as `Reveal`, without a commit and without writing: `{"ok":true,"beats","damage","stars","route"}` or `{"ok":false,"reason","beat"}` |
| `CheckRoom(roomID, name, objective, grid, props string, cellX, cellY, chestRelic int, proofLog string) string` | `""` if `Publish` would accept the room, else its reason code |

`Verify` with `owner` set also checks that the owner holds the relic and has
reached the room; with `owner` empty it only replays. Dare links use it to check
a shared run before racing it.

From a shell:

```sh
gnokey query vm/qeval -remote https://rpc.onyx.testnets.gno.land:443 \
  -data 'gno.land/r/tbdev/torchbeat/v1.HasCleared(address("g1..."), "gno.land/r/tbdev/torchbeat/rooms/cellar")'
# data: (true bool)

gnokey query vm/qeval -remote https://rpc.onyx.testnets.gno.land:443 \
  -data 'gno.land/r/tbdev/torchbeat/v1.Board("gno.land/r/tbdev/torchbeat/rooms/cellar")'
```

From JavaScript, `web/src/chain/rpc.ts` and `web/src/chain/hub.ts` show the
same calls over the RPC's `abci_query`.

## Events

Each is emitted by the hub with `chain.Emit`. Read them from transaction results
(`gnokey` prints them on its `EVENTS:` line) or from an indexer.

| Event | Attributes | When |
|---|---|---|
| `RoomOpened` | `room`, `author`, `x`, `y` | a room is published onto the map |
| `Clear` | `room`, `player`, `beats`, `route`, `first` | a revealed run clears a room; `first` is `true` on the player's first clear of it |
| `RoomHidden` | `room`, `hidden` | the admin hides or shows a room |

`tools/e2e.sh` checks all three on a gnodev node.

## The tavern, step by step

`gno/r/tbother/tavern/v2/tavern.gno` is a short message board in a different
namespace from the hub, deployed from a second key. It shows the two things a
consumer realm usually needs: a gate on a Torchbeat record, and live stats in
its own page.

1. Import the hub (and the descent, for its records) like any package:

   ```go
   import (
   	"gno.land/r/tbdev/torchbeat/descent"
   	torchbeat "gno.land/r/tbdev/torchbeat/v1"
   )
   ```

2. Gate an action on the record. `Post` refuses anyone who has cleared neither
   a room nor a Daily Descent floor. The caller comes from `cur.Previous()`,
   never from an argument:

   ```go
   func Post(cur realm, msg string) {
   	if !validMessage(msg) {
   		panic("message")
   	}
   	caller := cur.Previous().Address()
   	if torchbeat.RoomsCleared(caller) < 1 && deepestOf(descent.Player(caller.String())) < 1 {
   		panic("explore first")
   	}
   	submit(caller, msg) // the 5-block cooldown, then the ring of 50
   }
   ```

   Validate your own input before the hub call, as above: it is cheaper to
   refuse a bad message than to read state first. `deepestOf` reads the
   `"deepest"` field that always opens the descent's `Player` JSON. The first
   tavern (`r/<ns>/tavern`, still on Onyx) gated on rooms only; packages cannot
   change, so the descent-aware gate shipped as `tavern/v2`.

3. Read stats at render time, so they stay current without your realm storing
   copies:

   ```go
   plural(torchbeat.RoomsCleared(p.author), "room") + " cleared · renown " +
   	strconv.Itoa(torchbeat.Renown(p.author))
   ```

4. Escape anything a user wrote before it reaches markdown
   (`sanitize.InlineText` from `gno.land/p/nt/markdown/sanitize/v0`).

`tools/e2e.sh` checks the result end to end: a player who cleared Cellar Door
posts and is rendered, and the deployer, who has cleared nothing, gets
`explore first`.

## Rooms build on it too

Every launch room realm uses the same predicates after it is published
(`gno/r/tbdev/torchbeat/rooms/cellar/room.gno`), and the Forge's generated
`room.gno` does the same:

- `Claim` records the room's own badge for callers for whom
  `torchbeat.HasCleared(caller, roomID)` is true.
- `Render` shows the room's lore with live counts from `torchbeat.RoomCounts`,
  and opens sealed lines of lore at 10, 50 and 100 clears.

Nothing a room realm does after `Publish` touches a player's transaction: the
hub never calls back into rooms.

## The Daily Descent

`gno.land/r/tbdev/torchbeat/descent` holds the Daily Descent: ten floors a UTC
day, drawn by `gen` from the day number, played one floor per commit-reveal.
The day always comes from block time (`time.Now()` in the realm), never from a
caller. It has no admin. The source is
`gno/r/tbdev/torchbeat/descent/descent.gno` (play), `board.gno` (boards and
records) and `api.gno` (reads).

### Reads

JSON strings for `vm/qeval`, in the hub's style. They never panic: an unknown
address, day or floor reads as empty.

| Function | Returns |
|---|---|
| `Today() string` | `{"day","floors"}`: today's UTC day number (days since 1970-01-01) and the floors a descent has (10) |
| `Board(day int) string` | the day's board, best first, one row per player (their best attempt), at most 50: `[{"owner","floors","beats","damage","height"}]`; `[]` for an unknown day |
| `Attempt(addr string) string` | the player's current or last attempt: `{"day","attempt","floor","floors","hp","relic","beats","damage","ended","pending"}`, or `null` |
| `Player(addr string) string` | `{"deepest","streak","longest","days":[{"day","floors","beats","damage","height"}]}` |
| `FloorBest(day, floor int) string` | the best clear of one floor of a day: `{"owner","beats","damage","height","log","relic","hp"}`, or `null` |

What the fields mean:

- `Board` ranks by `floors` (more first), then `beats`, `damage` and `height`
  (fewer, less, earlier first). `height` is the commit height of the clear that
  set the result. A day more than 7 days old keeps only its winner.
- In `Attempt`, `floor` is the floor to play next, `floors` the floors cleared,
  `hp` the hearts carried into `floor` (0 after a death), `relic` 0 for none, 1
  Featherboots, 2 Ironheart. `ended` is `""` while the attempt is live, else
  `"dead"` or `"cleared"`. `pending` is `null` or `{"hash","height"}`, the
  commit waiting for its reveal.
- In `Player`, `deepest` is the most floors cleared in one attempt ever.
  `streak` counts consecutive UTC days (by the attempt's day) on which an
  attempt reached floor 3, and is 0 once a whole day has passed without one;
  `longest` is the longest such run. `days` lists the best attempt of today and
  each of the 7 days before it that has one, newest first.
- `FloorBest` carries the `log` and the `relic` and `hp` the run started the
  floor with, so a client can replay it as a ghost or share it as a dare. Ties
  go to less damage, then the earlier commit.

`gen` is a plain package with no state. `gen.Layout(day, n)` draws a floor
(`Grid`, `Props`, `Objective`, `HasChest`); `gen.Make(day, n)` adds the
`Witness`, the zero-damage route the generator laid the floor around. `Make`
runs the engine many times, so call it through `vm/qeval`, not in a
transaction. `gen.ChestRelic(day)` is the day's chest relic, `gen.RoomID`
names a floor in commit preimages, and `gen.DescentMaxBeats` (240) is the
longest log a reveal replays.

```sh
gnokey query vm/qeval -remote https://rpc.onyx.testnets.gno.land:443 \
  -data 'gno.land/r/tbdev/torchbeat/descent.Board(20784)'

# the witness of floor 1 on 2026-11-26 (day 20783)
gnokey query vm/qeval -remote https://rpc.onyx.testnets.gno.land:443 \
  -data 'gno.land/p/tbdev/torchbeat/gen.Make(20783, 1).Witness'
```

`web/src/chain/descent.ts` reads the same functions from JavaScript.

### Playing it from another client

All four calls take user calls only (`cur.Previous().IsUserCall()`), so another
realm cannot play for a player.

1. `Start()` begins a new attempt on today's floors: floor 1, 3 hearts, no
   relic. It replaces the caller's previous attempt and drops its pending
   commit.
2. `Commit(hash)` for the attempt's current floor, where `hash` is the
   lowercase hex sha256 of
   `torchbeat/v1|<owner>|descent:<day>:<floor>:<attempt>|<relic>|<log>|<salt>`
   (`commit.Hash(owner, gen.RoomID("descent", day, floor, attempt), relic, log,
   salt)`), with the day, floor, attempt number and relic from `Attempt`, and
   `salt` 32 lowercase hex characters.
3. `Reveal(log, salt)` in a strictly later block and within 600 blocks. The
   realm draws the floor again, replays `log` from the attempt's hearts and
   relic, and either advances the attempt (a clear), ends it (a death), or
   refuses the run.
4. `Cancel()` drops a pending commit.

`tools/e2e.sh` does steps 1 to 3 with `gnokey` and checks every read above
afterwards.

### Events

| Event | Attributes | When |
|---|---|---|
| `DescentFloor` | `player`, `day`, `floor`, `attempt`, `beats`, `damage` | a revealed run clears a floor |
| `DescentEnd` | `player`, `day`, `attempt`, `floors`, `beats`, `damage`, `reason` | an attempt ends: `reason` is `dead`, `cleared` (all ten floors) or `restart` (a `Start` replaced a live attempt that had cleared a floor) |

`DescentEnd` is not emitted for a live attempt that cleared nothing when a
`Start` replaces it.

### Reason codes

- `Start`: `caller`.
- `Commit`: `caller`, `hash`, `no attempt`, `done` (the attempt has ended),
  `old day` (it started before today: `Start` again), `pending` (a commit is
  still revealable: reveal or `Cancel` it first).
- `Reveal`: `caller`, `salt`, `log`, `too long` (more than 240 beats), `no
  attempt`, `done`, `none`, `early`, `expired`, `mismatch`, or `run:` plus the
  engine's reason for a run that neither clears nor dies (the commit is kept).
- `Cancel`: `caller`.

### Its page

`Render("")` shows today's board, yesterday's winner and a map of today's
floor 10; `Render("player/<addr>")` shows a player's deepest descent, streak
and recent days. Both link to the game through the deploy's play URL.

## The tavern's chat feed

The tavern is the game's chat. Besides `Post` and its page, it has one read
for clients:

| Function | Returns |
|---|---|
| `Since(seq int) string` | `{"seq","posts":[{"seq","author","name","msg","height"}]}`: `seq` is the newest post's number (0 when empty), `posts` the kept posts numbered above the argument, oldest first |

The realm keeps the newest 50 posts. A client passes back the `seq` it last
saw; if more than 50 posts came since, the first post returned is numbered
above that `seq` plus one, which is how a client knows it missed some. `name`
is the author's `r/sys/users` name, or `""`. `web/src/chain/tavern.ts` polls it
every 4 seconds.

`Post` panics with `message` (empty, over 140 characters, or a character
outside letters, digits, spaces and `. , ! ? ' -`), `explore first` (the caller
has cleared no room) or `slow down` (the caller posted fewer than 5 blocks
ago). The tavern emits no events.

## Reusing the commit-reveal helper

`gno.land/p/tbdev/torchbeat/commit` is an owner-bound, block-delayed, expiring
commit-reveal package with no Torchbeat state in it. Its README
(`gno/p/tbdev/torchbeat/commit/README.md`) shows a full realm using it, and the
one rule callers must keep: no field may contain `|`.

## Reason codes

Crossing calls panic with a short code, which clients map to sentences
(`web/src/forge/publish.ts` has the Forge's wording).

- `Commit`: `caller`, `hash`, `unknown`, `hidden`.
- `Reveal` (and `Verify`'s `reason`): `caller`, `salt`, `log`, `unknown`,
  `hidden`, `none`, `early`, `expired`, `mismatch`, `relic`, `locked`, or `run:`
  plus the engine's reason. `Verify` adds `owner` for a malformed address.
- `Publish` and `CheckRoom`, in the order checked: `caller` (`Publish` only),
  `namespace`, `dup`, `name`, `objective`, the engine's map codes (`ragged`,
  `size`, `glyph`, `monsters`, `props`, `start`, `exit`, `chest`, `gates`,
  `dull`), then `cell`, `canon`, `chest`, `proof`, `par`.
