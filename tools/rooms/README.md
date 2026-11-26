# Launch rooms

The six launch rooms are written as `tools/rooms/<name>.txt` (grid, proof, notes)
and deployed as the realms under `gno/r/tbdev/torchbeat/rooms/`.

## Publish order

Call each room's `Publish` as the hub admin, in this order:

| # | room | cell |
|---|------|------|
| 1 | cellar  | (1, 0)  |
| 2 | leap    | (1, 1)  |
| 3 | waltz   | (0, 1)  |
| 4 | gallery | (-1, 1) |
| 5 | gate    | (-1, 0) |
| 6 | bridge  | (0, -1) |

## Why this order

`Publish` only accepts a free cell orthogonally next to the hub (0, 0) or to a
room already on the map (`cellOpen` in `gno/r/tbdev/torchbeat/v1/publish.gno`).
The nine cells around the hub are the launch ring, reserved for the hub admin,
which is why the admin publishes these six.

- cellar (1, 0), waltz (0, 1), gate (-1, 0) and bridge (0, -1) touch the hub.
- leap (1, 1) touches no hub cell, so it needs cellar (1, 0) or waltz (0, 1)
  first. Cellar comes first.
- gallery (-1, 1) touches neither the hub nor any earlier cell except waltz
  (0, 1), so waltz must precede it.

The order is also the player path: clearing needs a cleared neighbour (the hub
counts), so cellar is the entrance, leap and waltz follow, then gallery, gate
and bridge. `tools/e2e.sh` runs the whole sequence against a local gnodev node.

## Gas (gnodev, measured by `tools/e2e.sh`)

| tx | gas used |
|----|---------:|
| publish cellar  | 17,459,861 |
| publish leap    | 20,221,147 |
| publish waltz   | 22,603,418 |
| publish gallery | 22,882,328 |
| publish gate    | 24,384,440 |
| publish bridge  | 30,087,949 |
| reveal cellar (22 beats) | 16,141,569 |

Publish gas grows with the number of rooms already on the map and with the
room's size. Figures vary slightly between runs.
