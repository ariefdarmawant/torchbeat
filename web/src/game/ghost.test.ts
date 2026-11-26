import { describe, expect, it } from 'vitest';
import { GhostPath, Split, raceVerdict } from './ghost';
import { ROOMS } from './rooms';
import { loadNodeSim } from '../test/nodesim';
import { descentFloor } from './simbridge';

const pos = (pts: [number, number][]) => pts.map(([x, y]) => ({ x, y }));

describe('ghost path (its own sim in WASM)', () => {
  it('replays the Cellar proof beat by beat and ends on the exit', async () => {
    const sim = await loadNodeSim();
    const cellar = ROOMS[0]!;
    const g = GhostPath.fromLog(sim, cellar, 0, cellar.proof);
    expect(g.cleared).toBe(true);
    expect(g.beats).toBe(22);
    expect(g.pos).toHaveLength(23); // spawn + one per beat
    expect(g.pos[0]).toEqual({ x: 1, y: 1 });
    expect(g.pos[22]).toEqual({ x: 8, y: 5 }); // the E tile
    // Past its end the ghost stays at the exit.
    expect(g.at(99)).toMatchObject(g.pos[22]!);
  });

  it('stops at the beat a broken log dies or ends', async () => {
    const sim = await loadNodeSim();
    const leap = ROOMS[1]!;
    const g = GhostPath.fromLog(sim, leap, 0, '222'); // walks into the pit
    expect(g.cleared).toBe(false);
    expect(g.pos.length).toBeLessThanOrEqual(4);
  });

  it('replays from the hp its run started with (a descent floor)', async () => {
    const sim = await loadNodeSim();
    const floor = descentFloor(sim, 20783, 1);
    const log = '0344841144444333344'; // clears with 1 damage from 3 HP
    expect(GhostPath.fromLog(sim, floor, 0, log).cleared).toBe(true);
    expect(GhostPath.fromLog(sim, floor, 0, log, 1).cleared).toBe(false);
  });
});

describe('split: ghost ahead or behind', () => {
  // A straight corridor walked one tile per beat.
  const line = { pos: pos([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]), beats: 4 };

  it('is 0 when level, positive when the ghost reached your tile earlier', () => {
    const s = new Split(line);
    expect(s.update(0, 0, 0)).toBe(0);
    expect(s.update(1, 1, 0)).toBe(0);
    // You waited a beat: the ghost was here at beat 1, you are at beat 2.
    expect(s.update(2, 1, 0)).toBe(1);
    expect(s.update(3, 2, 0)).toBe(1);
  });

  it('goes negative when you are ahead (a dash)', () => {
    const s = new Split(line);
    s.update(0, 0, 0);
    expect(s.update(1, 3, 0)).toBe(-2);
  });

  it('keeps the last split while you are off the ghost route', () => {
    const s = new Split(line);
    s.update(2, 1, 0);
    expect(s.update(3, 1, 5)).toBe(1);
    expect(s.current).toBe(1);
  });

  it('matches forward along a route that revisits a tile', () => {
    // Out to (2,0) and back to (0,0): the second visit to (1,0) is beat 3.
    const back = { pos: pos([[0, 0], [1, 0], [2, 0], [1, 0], [0, 0]]), beats: 4 };
    const s = new Split(back);
    s.update(1, 1, 0);
    s.update(2, 2, 0);
    expect(s.update(3, 1, 0)).toBe(0); // beat 3, not beat 1
  });

  it('resets on restart', () => {
    const s = new Split(line);
    s.update(3, 1, 0);
    s.reset();
    expect(s.current).toBeNull();
    expect(s.update(1, 1, 0)).toBe(0);
  });

  it('gives a verdict at the finish', () => {
    expect(raceVerdict(20, 22)).toEqual({ outcome: 'won', by: 2 });
    expect(raceVerdict(23, 22)).toEqual({ outcome: 'lost', by: 1 });
    expect(raceVerdict(22, 22)).toEqual({ outcome: 'tie', by: 0 });
  });
});
