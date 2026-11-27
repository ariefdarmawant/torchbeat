// What each beat sounds like: the hero's sound effects, and the traps as
// percussion on the music's grid. Pure over a sink, so it is tested against
// the real sim without a DOM or an AudioContext.
//
// A step runs once its tick has already been heard, so a cue computed from it
// can only sound late. The beat-bound cues (spikes, gargoyles, slimes) and the
// arrow release are known a tick early, so each step schedules the next tick's
// at that tick's heard time; the cues that follow the hero (an archer's aim
// appearing, a brute's windup and strike) sound when they happen.

import type { Sfx } from '../audio/audio';
import { AHEAD_VOICES, arrowNext, arrowNow, nextCues, trapCues, type TrapCue } from '../audio/traps';
import type { BeatResult } from './run';
import { EV } from './simbridge';

/** The part of the audio engine a beat uses. Times are context ms; a time that has passed plays now. */
export interface SoundSink {
  readonly nowMs: number;
  play(name: Sfx): void;
  /** False when nothing could be scheduled (muted, or the context not running). */
  trapAt(cues: readonly TrapCue[], atMs: number): boolean;
  sfxAt(name: Sfx, atMs: number): boolean;
  /** Stops everything scheduled ahead that has not started. */
  cancelAhead(): void;
}

/**
 * When (context ms) clock beat `beat` is heard. Locked to the music the clock
 * runs on heard time, so it is the beat time itself; before that the clock
 * runs on performance time, so it is the context clock now plus what is left
 * until the beat.
 */
export function aheadTime(
  clock: { beatTime(n: number): number; now(): number },
  locked: boolean,
  nowMs: number,
  beat: number,
): number {
  if (locked) return clock.beatTime(beat);
  return nowMs + Math.max(0, clock.beatTime(beat) - clock.now());
}

export interface StepOpts {
  /** The step a late-grace re-play replaced (its sounds already played), else null. */
  undone: BeatResult | null;
  bumpQuiet: boolean;
  /** Room width. */
  w: number;
  /** The clock beat this step ran on. */
  beat: number;
  /** When the next clock beat is heard (aheadTime). */
  nextAt: number;
  /** The run is over after this step (won, dead, out of beats): no next tick. */
  ends: boolean;
}

export class BeatSounds {
  /** The clock beat whose beat-bound cues are scheduled ahead (NaN: none). */
  private aheadFor = NaN;
  /** The clock beat whose arrow is already scheduled (NaN: none). Apart from aheadFor: a close archer's arrow is never scheduled ahead. */
  private arrowFor = NaN;

  constructor(private readonly au: SoundSink) {}

  /** Sounds one stepped beat and schedules the next tick's beat-bound cues. */
  step(res: BeatResult, o: StepOpts): void {
    const au = this.au;
    const { undone, w } = o;
    // A late re-play only sounds what the undone step did not already sound.
    const ev = undone ? res.snap.ev & ~undone.snap.ev : res.snap.ev;
    if (ev & EV.Shove) au.play('shove');
    else if (ev & EV.Dash) au.play('dash');
    else if (ev & EV.Move) au.play('step');
    if (ev & EV.Bump && !o.bumpQuiet) au.play('bump');
    if (ev & EV.Kill) au.play('kill');
    else if (ev & EV.Hit) au.play('hit');
    if (ev & EV.Hurt) au.play('hurt');
    if (ev & EV.Fall) au.play('fall');
    if (ev & EV.Chest) au.play('chest');
    if (ev & EV.Gate) au.play('gate');
    if (ev & EV.Crumble) au.play('crumble');

    // This tick's cues: the hero-bound ones now; the beat-bound ones too if no
    // earlier step scheduled them (the first step, or after a cancel). A
    // re-play never sounds its tick's beat-bound cues again.
    const given = trapCues(res.prev, res.snap, w);
    const fresh = undone === null && this.aheadFor !== o.beat;
    let now = given.filter((c) => fresh || !AHEAD_VOICES.has(c.voice));
    if (undone) {
      const had = new Set(trapCues(undone.prev, undone.snap, w).map((c) => c.voice));
      now = now.filter((c) => !had.has(c.voice));
    }
    if (now.length > 0) au.trapAt(now, 0);
    if (undone === null && this.arrowFor !== o.beat && arrowNow(res.snap)) au.play('arrow');

    // The next tick's, on its heard time. A re-play replaces what the undone step scheduled.
    if (undone) au.cancelAhead();
    this.aheadFor = NaN;
    this.arrowFor = NaN;
    if (o.ends) return;
    // Only a tick the sink really scheduled is marked: a muted or resuming
    // engine must not make the next tick skip its own beat-bound voices.
    const next = nextCues(res.snap, w);
    const trapsOk = next.length === 0 || au.trapAt(next, o.nextAt);
    const arrowAhead = arrowNext(res.snap);
    if (arrowAhead && au.sfxAt('arrow', o.nextAt)) this.arrowFor = o.beat + 1;
    if (trapsOk) this.aheadFor = o.beat + 1;
  }

  /** Restart, room change, pause: drops the cues scheduled ahead. */
  cancel(): void {
    this.au.cancelAhead();
    this.aheadFor = NaN;
    this.arrowFor = NaN;
  }
}
