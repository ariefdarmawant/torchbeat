# Deploy your own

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
   VITE_TB_TAVERN=gno.land/r/g1youraddress.../tavern/v2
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

To deploy to gno.land mainnet instead, add `--remote https://rpc.gno.land:443
--chain-id gnoland-1`. Mainnet has the same prices as Onyx (1 ugnot per 1000
gas, 100 ugnot per stored byte) and no faucet, so the key needs real GNOT
(about 55 for the whole deploy). New packages are enabled by GPAS, the
automatic package check (https://gpas.gno.land), usually within minutes; a
package marked "not enough gnot for storage" there needs more GNOT on the
deploying key. Mainnet runs gno v1.9.0, which refuses a package that names a
parameter or variable after a builtin (`len`, `cur`, ...): lint with a v1.9.0
`gno` before you upload. Build the web client with `VITE_TB_NETWORK=mainnet`.

To put the tavern in a second namespace, as the design intends, add
`--tavern-ns <its namespace> --tavern-key <its key>`. `tools/deploy.sh --help`
lists every option.

`tools/deploy.test.sh` checks the script without sending anything (arguments,
the rewritten tree, `gno lint`, the printed commands).
`tools/deploy.test.sh --gnodev` also deploys for real to a throwaway gnodev
node, under the deployer's address with the tavern under a second key, checks
the result, and runs the deploy a second time to check that it sends nothing.
