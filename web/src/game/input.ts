// Directions as the sim numbers them. Presses are judged against the beat by
// the BeatJudge (judge.ts); the loop that feeds it lives in beatloop.ts.

/** Sim directions: N E S W are actions 1-4; a dash is the direction + 4. */
export type Dir = 1 | 2 | 3 | 4;
export const N: Dir = 1;
export const E: Dir = 2;
export const S: Dir = 3;
export const W: Dir = 4;
