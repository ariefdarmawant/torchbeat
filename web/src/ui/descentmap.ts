// What the map's "Today's descent" view shows: the day's ten floors in order,
// each marked by how far this device's best attempt today got.

export type FloorState = 'cleared' | 'current' | 'next' | 'locked';

export interface DescentMapFloor {
  n: number;
  /** The floor's grid, for its plan. */
  grid: string;
  /** The generator's name for the floor's main pattern ("brute choke"). */
  pattern: string;
  objective: 'EXIT' | 'SLAY';
  chest: boolean;
  /** This device's fewest beats on the floor today, or null. */
  best: number | null;
  state: FloorState;
}

export interface DescentMapModel {
  day: number;
  floors: DescentMapFloor[];
  /** The live attempt's floor and number, or null. */
  live: { floor: number; attempt: number } | null;
  /** Floors cleared by today's best attempt on this device. */
  bestToday: number;
}

/** Floor n's mark: the live attempt's floor is current; else cleared up to the best attempt, the floor after it next. */
export function floorState(n: number, bestCleared: number, live: number | null): FloorState {
  if (n === live) return 'current';
  if (n <= bestCleared) return 'cleared';
  return n === bestCleared + 1 ? 'next' : 'locked';
}
