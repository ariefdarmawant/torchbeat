import { describe, expect, it } from 'vitest';
import { beatSounds, cueTime, type SoundSink } from './sounds';
import { Run, type BeatResult } from './run';
import { ROOMS } from './rooms';
import { Clock, type TimeSource } from './clock';
import { EV } from './simbridge';
import type { Taken } from './input';
import type { Sfx } from '../audio/audio';
import type { TrapCue } from '../audio/traps';
import { loadNodeSim } from '../test/nodesim';

const room = (slug: string) => ROOMS.find((r) => r.slug === slug)!;
const width = (slug: string) => room(slug).grid.indexOf('\n');
const press = (action: number): Taken => ({ action, source: 'press' });
const held = (action: number): Taken => ({ action, source: 'held' });

/** Records what beatSounds asks the audio engine for. */
class Sink implements SoundSink {
  plays: Sfx[] = [];
  traps: { cues: TrapCue[]; atMs: number }[] = [];
  play(name: Sfx): void {
    this.plays.push(name);
  }
  trapAt(cues: readonly TrapCue[], atMs: number): void {
    this.traps.push({ cues: [...cues], atMs });
  }
  reset(): void {
    this.plays = [];
    this.traps = [];
  }
}

/**
 * The glide build's hero sounds (main.ts sounds() at 69b8ba8), without the two
 * it hands to the trap voices: the gargoyle's fireball and the spike rattle.
 */
function glideHero(res: BeatResult, undone: BeatResult | null, bumpQuiet: boolean): Sfx[] {
  const out: Sfx[] = [];
  const ev = undone ? res.snap.ev & ~undone.snap.ev : res.snap.ev;
  if (ev & EV.Shove) out.push('shove');
  else if (ev & EV.Dash) out.push('dash');
  else if (ev & EV.Move) out.push('step');
  if (ev & EV.Bump && !bumpQuiet) out.push('bump');
  if (ev & EV.Kill) out.push('kill');
  else if (ev & EV.Hit) out.push('hit');
  if (ev & EV.Hurt) out.push('hurt');
  if (ev & EV.Fall) out.push('fall');
  if (ev & EV.Chest) out.push('chest');
  if (ev & EV.Gate) out.push('gate');
  if (ev & EV.Crumble) out.push('crumble');
  if (ev & EV.Fire) {
    const snap = res.snap;
    const fresh = snap.projs.filter((p) => snap.mons.some((m) => m.alive && m.x === p.x && m.y === p.y));
    if (fresh.some((p) => !p.fire)) out.push('arrow');
  }
  return out;
}

describe('beatSounds', () => {
  it('hero sounds and arrow release unchanged', async () => {
    const sim = await loadNodeSim();
    let arrows = 0;
    for (const r of ROOMS) {
      const run = new Run(sim, r, 0);
      for (const ch of r.proof) {
        const res = run.beat(press(Number(ch)))!;
        const sink = new Sink();
        beatSounds(sink, res, null, false, width(r.slug), 0);
        expect(sink.plays, `${r.slug} beat ${res.snap.beat}`).toEqual(glideHero(res, null, false));
        expect(sink.plays).not.toContain('fireball');
        expect(sink.plays).not.toContain('spike_rattle');
        if (sink.plays.includes('arrow')) arrows++;
        // A quiet bump stays quiet.
        if (res.snap.ev & EV.Bump) {
          const quiet = new Sink();
          beatSounds(quiet, res, null, true, width(r.slug), 0);
          expect(quiet.plays).not.toContain('bump');
        }
      }
      run.free();
    }
    expect(arrows).toBeGreaterThan(0); // the gallery's archers release
  });

  it('sends the trap cues to the trap voices at the given time', async () => {
    const run = new Run(await loadNodeSim(), room('waltz'), 0);
    const sink = new Sink();
    beatSounds(sink, run.beat(press(1))!, null, false, width('waltz'), 1234.5);
    expect(sink.traps).toHaveLength(1);
    expect(sink.traps[0]!.atMs).toBe(1234.5);
    expect(sink.traps[0]!.cues.map((c) => c.voice).sort()).toEqual(['hat', 'shaker']);
    run.free();
  });

  it('late grace does not repeat trap cues', async () => {
    const sim = await loadNodeSim();
    const w = width('waltz');
    // Spike Waltz: a wait, then a late left re-plays that beat. Both versions
    // give the shaker and the hat; the re-play must not sound them again, but
    // the hero's step (new on the re-play) still plays.
    const run = new Run(sim, room('waltz'), 0);
    const sink = new Sink();
    run.beat(press(1));
    const wait = run.beat(press(0))!;
    beatSounds(sink, wait, null, false, w, 100);
    expect(sink.traps.flatMap((t) => t.cues.map((c) => c.voice)).sort()).toEqual(['hat', 'shaker']);
    sink.reset();
    const late = run.late(press(4))!;
    expect(late.late).toBe(true);
    beatSounds(sink, late, wait, false, w, 100);
    expect(sink.traps.flatMap((t) => t.cues)).toEqual([]);
    expect(sink.plays).toContain('step');
    run.free();

    // Archers Gallery: a wait out of sight, then a late dash into the archers'
    // row. The wait gave no click; the re-play does, once.
    const g = new Run(sim, room('gallery'), 0);
    const gw = width('gallery');
    g.beat(press(1));
    g.beat(press(1));
    const gWait = g.beat(press(0))!;
    sink.reset();
    beatSounds(sink, gWait, null, false, gw, 200);
    expect(sink.traps.flatMap((t) => t.cues.map((c) => c.voice))).not.toContain('click');
    sink.reset();
    const gLate = g.late(press(5))!;
    beatSounds(sink, gLate, gWait, false, gw, 200);
    expect(sink.traps.flatMap((t) => t.cues.map((c) => c.voice))).toEqual(['click']);
    g.free();
  });

  it('catch-up beats schedule at their own times', async () => {
    const run = new Run(await loadNodeSim(), room('waltz'), 0);
    const w = width('waltz');
    let now = 0;
    const src: TimeSource = { now: () => now };
    const clock = new Clock(60000 / 94 / 4, src);
    clock.start();
    expect(clock.poll()).toEqual([0]);
    // Locked to the music: beat 1 is heard at 5000 ms.
    clock.lockTo(src, 5000, 1);
    now = 5000;
    expect(clock.poll()).toEqual([1]);
    // A long frame: two beats fall due at once.
    now = 5000 + 2 * clock.period + 1;
    const due = clock.poll();
    expect(due).toEqual([2, 3]);
    const sink = new Sink();
    run.beat(press(1)); // start the run
    for (const [i, b] of (due as number[]).entries()) {
      const res = run.beat(i === 0 ? press(4) : held(4))!;
      beatSounds(sink, res, null, false, w, cueTime(clock, true, b));
    }
    expect(sink.traps).toHaveLength(2);
    const [a, b] = sink.traps.map((t) => t.atMs) as [number, number];
    expect(a).toBeCloseTo(clock.beatTime(2));
    expect(b - a).toBeCloseTo(clock.period);
    run.free();
  });

  it('before the music lock, cues play now', () => {
    const clock = new Clock(160, { now: () => 1e6 });
    clock.start();
    expect(cueTime(clock, false, 3)).toBe(0);
    expect(cueTime(clock, true, 3)).toBe(clock.beatTime(3));
  });
});
