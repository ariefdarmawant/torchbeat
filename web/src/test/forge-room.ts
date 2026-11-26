// Test-only: a known Forge room (Slime Cellar) with a real proof, shared by the
// export snapshot and the gno lint/test harness.
import type { ExportInput } from '../forge/export';

export const AUTHOR = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
export const HUB = 'gno.land/r/tbdev/torchbeat/v1';

/** A 9x7 corridor: start bottom left, a slime facing east, the chest, the exit top right. Proof: 19 beats, chest taken. */
export const KNOWN: ExportInput = {
  author: AUTHOR,
  name: 'Slime Cellar',
  objective: 'EXIT',
  grid: ['#########', '#......E#', '#.#######', '#C......#', '#######.#', '#@..s...#', '#########'].join('\n'),
  props: '4',
  chest: 1,
  proof: '2226221184444522226',
  lore: "The slime was here first.\nIt has opinions about doors. Don't argue.",
  sealed: ['Ten pairs of boots have crossed this floor.', 'The chest refills itself. Nobody asks how.', 'A hundred clears, and the slime finally moves out.'],
  hubPath: HUB,
};
