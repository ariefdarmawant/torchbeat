# Gas and costs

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

The Daily Descent's costs are in [Daily Descent](#daily-descent) below.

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
[What has been checked](../README.md#what-has-been-checked)).

**A Forge room** at the editor's limits (20x14, 16 monsters, a 240-beat proof):
addpkg 26,894,244 gas and 12,943 bytes (about 1.3 GNOT), `Publish` 75,703,191
gas and 22,333 bytes (about 2.2 GNOT).

## Daily Descent

The gas below is what a transaction used. The fee is set by
the gas a transaction asks for, gas wanted / 1000 ugnot at Onyx's price, and is
charged in full whatever it uses, as in [Deploy your own](deploy.md).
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
