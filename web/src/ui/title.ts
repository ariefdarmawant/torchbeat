// The title card's first key. The Daily Descent is the front door: any play
// key starts today's attempt. M, F and N keep their own jobs, and a room
// chosen by a dare link or ?room= plays that room instead (D still descends).

/** What the first key on the title card does: start the descent, or start the loaded room. */
export function titleKey(code: string, descentFirst: boolean): 'descent' | 'start' {
  if (code === 'KeyD') return 'descent';
  if (code === 'KeyM' || code === 'KeyF' || code === 'KeyN') return 'start';
  return descentFirst ? 'descent' : 'start';
}
