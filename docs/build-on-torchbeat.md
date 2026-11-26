# Build on Torchbeat

The hub keeps a public record of who cleared what. Any realm can read it, and
any client can read it for free through `vm/qeval`. This guide lists the read
API and the events, then walks through the tavern, a realm in a different
namespace that only dungeon clearers can post to.

Paths below use the source tree's placeholder namespaces. On a real chain,
replace `tbdev` with the namespace the hub was deployed under (`tools/deploy.sh`
prints it).

```
hub:     gno.land/r/tbdev/torchbeat/v1
rooms:   gno.land/r/tbdev/torchbeat/rooms/<name>   (launch rooms)
         gno.land/r/<author>/<name>               (Forge rooms)
tavern:  gno.land/r/tbother/tavern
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

`gno/r/tbother/tavern/tavern.gno` is a short message board in a different
namespace from the hub, deployed from a second key. It shows the two things a
consumer realm usually needs: a gate on a Torchbeat record, and live stats in
its own page.

1. Import the hub like any package:

   ```go
   import torchbeat "gno.land/r/tbdev/torchbeat/v1"
   ```

2. Gate an action on the record. `Post` refuses anyone who has not cleared a
   room. The caller comes from `cur.Previous()`, never from an argument:

   ```go
   func Post(cur realm, msg string) {
   	if !validMessage(msg) {
   		panic("message")
   	}
   	caller := cur.Previous().Address()
   	if torchbeat.RoomsCleared(caller) < 1 {
   		panic("explore first")
   	}
   	record(caller, msg)
   }
   ```

   Validate your own input before the hub call, as above: it is cheaper to
   refuse a bad message than to read state first.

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
