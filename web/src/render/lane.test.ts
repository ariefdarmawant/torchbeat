import { describe, expect, it } from 'vitest';
import { laneTicks, laneWarnings, type LaneWarning } from './lane';
import { loadNodeSim } from '../test/nodesim';
import { KIND, SimGame, type Snapshot } from '../game/simbridge';
import { ROOMS } from '../game/rooms';

/** The real snapshot of a launch room after playing log (one action per beat), and the room's width. */
async function snapAfter(slug: string, log: string): Promise<{ snap: Snapshot; w: number }> {
  const room = ROOMS.find((r) => r.slug === slug)!;
  const g = new SimGame(await loadNodeSim(), room, 0);
  let snap = g.initial;
  for (const c of log) snap = g.step(Number(c));
  g.free();
  return { snap, w: room.grid.indexOf('\n') };
}

const warn = async (slug: string, log: string): Promise<LaneWarning[]> => {
  const { snap, w } = await snapAfter(slug, log);
  return laneWarnings(snap, snap.beat, w);
};

describe('laneWarnings', () => {
  it('lists nothing for an idle room', async () => {
    // Cellar Door at the start: the slime is 6 tiles away, nothing else moves.
    expect(await warn('cellar', '')).toEqual([]);
  });

  it('counts spikes beside the hero down to their rise', async () => {
    // Spike Waltz: the spikes next to the start are down now, rattle next beat, rise the beat after.
    expect(await warn('waltz', '')).toEqual([{ label: 'Spikes rise', inBeats: 2 }]);
    expect(await warn('waltz', '0')).toEqual([{ label: 'Spikes rise', inBeats: 1 }]);
  });

  it('counts an aiming archer down to its shot, once for both archers', async () => {
    // Archers Gallery: the dash into row 1 puts the hero in both archers' sight; they aim for 2 beats.
    expect(await warn('gallery', '115')).toEqual([{ label: 'Archer fires', inBeats: 2 }]);
    expect(await warn('gallery', '1150')).toEqual([{ label: 'Archer fires', inBeats: 1 }]);
    // The beat after the shot the archers are cooling down: no aim line, no warning.
    expect(await warn('gallery', '11500')).toEqual([]);
  });

  it('counts a winding brute down to its strike', async () => {
    // Brutes Gate: the hero dashes in below the brute, which winds up.
    expect(await warn('gate', '005440450')).toEqual([{ label: 'Brute strikes', inBeats: 2 }]);
    expect(await warn('gate', '0054404502')).toEqual([{ label: 'Brute strikes', inBeats: 1 }]);
  });

  it('warns of a gargoyle only when its fire line reaches the hero', async () => {
    // The Crumbling Bridge: the gargoyle (phase 1, facing south from (6, 1)) fires on sim beats 3, 7, 11.
    // At the start the hero is at (1, 2), off its column: nothing, even two beats before a shot.
    expect(await warn('bridge', '00')).toEqual([]);
    expect(await warn('bridge', '000')).toEqual([]);
    // Walked to (6, 2), right under it: the next shot (sim beat 7) counts down.
    expect(await warn('bridge', '222220')).toEqual([{ label: 'Gargoyle fires', inBeats: 2 }]);
    // A beat later the slime from the east has come up beside the hero too.
    expect(await warn('bridge', '2222200')).toEqual([
      { label: 'Gargoyle fires', inBeats: 1 },
      { label: 'Slime attacks', inBeats: 2 },
    ]);
  });

  it('skips a gargoyle whose projectile slots are full', async () => {
    const { snap, w } = await snapAfter('bridge', '222220');
    const full = Array.from({ length: 8 }, () => ({ x: 0, y: 0, dx: 1, dy: 0, fire: false }));
    expect(laneWarnings({ ...snap, projs: full }, snap.beat, w)).toEqual([]);
  });

  it('counts an arrow in flight down to the hero', async () => {
    // Archers Gallery: both archers fire on sim beat 4; the arrows close in one tile a beat.
    expect(await warn('gallery', '115000')).toEqual([]); // 3 tiles away: past the horizon
    expect(await warn('gallery', '1150000')).toEqual([{ label: 'Arrow hits', inBeats: 2 }]);
    // Cooled down, the archers see the hero again and aim at once.
    expect(await warn('gallery', '11500000')).toEqual([
      { label: 'Arrow hits', inBeats: 1 },
      { label: 'Archer fires', inBeats: 2 },
    ]);
  });

  it('counts a fireball in flight down to the hero', async () => {
    // The Crumbling Bridge: the shot of sim beat 7 sits on the gargoyle's tile, the hero right below.
    expect(await warn('bridge', '22222000')).toEqual([
      { label: 'Fireball hits', inBeats: 1 },
      { label: 'Slime attacks', inBeats: 1 },
    ]);
    // The same fireball with the hero off its column: no warning.
    const { snap, w } = await snapAfter('bridge', '22222000');
    expect(laneWarnings({ ...snap, hx: 5 }, snap.beat, w)).toEqual([]);
  });

  it('lists a slime only when its next action can hit the hero (adjacent)', async () => {
    // Cellar Door along its proof: the slime acts on even beats.
    expect(await warn('cellar', '222222')).toEqual([]); // 4 tiles apart
    expect(await warn('cellar', '2222223')).toEqual([]); // diagonal: its next act is a step
    expect(await warn('cellar', '22222233')).toEqual([{ label: 'Slime attacks', inBeats: 1 }]);
    expect(await warn('cellar', '222222330')).toEqual([{ label: 'Slime attacks', inBeats: 2 }]);
  });

  it('lists nothing once the run is over', async () => {
    expect(await warn('cellar', ROOMS[0]!.proof)).toEqual([]); // won
    const { snap, w } = await snapAfter('waltz', '0');
    expect(laneWarnings({ ...snap, dead: true }, snap.beat, w)).toEqual([]);
  });

  it('orders the soonest first', async () => {
    // Archers Gallery with both archers aiming (fire in 2), plus a brute one beat from its strike.
    const { snap, w } = await snapAfter('gallery', '115');
    const brute = { ...snap.mons[0]!, k: KIND.Brute, x: 5, y: 2, facing: 0, aim: false, wind: 1 };
    expect(laneWarnings({ ...snap, mons: [...snap.mons, brute] }, snap.beat, w)).toEqual([
      { label: 'Brute strikes', inBeats: 1 },
      { label: 'Archer fires', inBeats: 2 },
    ]);
  });
});

describe('laneTicks', () => {
  it('marks the kick on every second clock beat (a quarter note of 8th-note steps), starting at the beat now', () => {
    expect(laneTicks(5, 8, []).map((t) => t.kick)).toEqual([false, true, false, true, false, true, false, true]);
    expect(laneTicks(8, 4, []).map((t) => t.kick)).toEqual([true, false, true, false]);
  });

  it('starts at beat 0 before the clock runs', () => {
    expect(laneTicks(-1, 4, []).map((t) => t.kick)).toEqual([true, false, true, false]);
  });

  it('marks the tick each warning lands on', () => {
    const t = laneTicks(9, 4, [
      { label: 'Archer fires', inBeats: 1 },
      { label: 'Spikes rise', inBeats: 2 },
    ]);
    expect(t.map((x) => x.threat)).toEqual([false, true, true, false]);
  });

  it('lights the tick of the beat now on a hit, and only that one', () => {
    expect(laneTicks(9, 4, [], true).map((x) => x.hit)).toEqual([true, false, false, false]);
    expect(laneTicks(9, 4, [], false).map((x) => x.hit)).toEqual([false, false, false, false]);
    expect(laneTicks(9, 4, []).map((x) => x.hit)).toEqual([false, false, false, false]);
  });
});
