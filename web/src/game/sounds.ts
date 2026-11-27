// What one beat sounds like: the hero's sound effects, the arrow release, and
// the trap voices on the music's grid. Pure over a sink, so it is tested
// against the real sim without a DOM or an AudioContext.

import type { Sfx } from '../audio/audio';
import { trapCues, type TrapCue } from '../audio/traps';
import type { BeatResult } from './run';
import { EV } from './simbridge';

/** The part of the audio engine a beat uses. */
export interface SoundSink {
  play(name: Sfx): void;
  trapAt(cues: readonly TrapCue[], atMs: number): void;
}

/**
 * Heard time (ms) to sound beat `beat`'s trap voices at: its grid time once the
 * clock is locked to the music (the clock then runs on heard time), else 0,
 * which trapAt plays at once.
 */
export function cueTime(clock: { beatTime(n: number): number }, locked: boolean, beat: number): number {
  return locked ? clock.beatTime(beat) : 0;
}

/**
 * Sounds one stepped beat. undone: the beat a late-grace re-play replaced,
 * whose sounds already played; the re-play only adds what it did not give.
 * w is the room width; atMs the beat's heard time (cueTime).
 */
export function beatSounds(au: SoundSink, res: BeatResult, undone: BeatResult | null, bumpQuiet: boolean, w: number, atMs: number): void {
  const ev = undone ? res.snap.ev & ~undone.snap.ev : res.snap.ev;
  if (ev & EV.Shove) au.play('shove');
  else if (ev & EV.Dash) au.play('dash');
  else if (ev & EV.Move) au.play('step');
  if (ev & EV.Bump && !bumpQuiet) au.play('bump');
  if (ev & EV.Kill) au.play('kill');
  else if (ev & EV.Hit) au.play('hit');
  if (ev & EV.Hurt) au.play('hurt');
  if (ev & EV.Fall) au.play('fall');
  if (ev & EV.Chest) au.play('chest');
  if (ev & EV.Gate) au.play('gate');
  if (ev & EV.Crumble) au.play('crumble');
  if (ev & EV.Fire) {
    // An arrow just loosed sits on its archer's tile. (A gargoyle's fireball is the snare.)
    const snap = res.snap;
    const fresh = snap.projs.filter((p) => snap.mons.some((m) => m.alive && m.x === p.x && m.y === p.y));
    if (fresh.some((p) => !p.fire)) au.play('arrow');
  }

  let cues = trapCues(res.prev, res.snap, w);
  if (undone) {
    const given = new Set(trapCues(undone.prev, undone.snap, w).map((c) => c.voice));
    cues = cues.filter((c) => !given.has(c.voice));
  }
  if (cues.length > 0) au.trapAt(cues, atMs);
}
