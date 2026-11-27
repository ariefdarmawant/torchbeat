import { describe, expect, it } from 'vitest';
import { titleKey } from './title';

describe('titleKey', () => {
  it('starts the Daily Descent on any play key', () => {
    for (const code of ['ArrowUp', 'KeyW', 'Space', 'ShiftLeft', 'KeyZ', 'Enter', 'KeyD']) expect(titleKey(code, true)).toBe('descent');
  });

  it('leaves the map, the Forge and mute to their own keys', () => {
    for (const code of ['KeyM', 'KeyF', 'KeyN']) expect(titleKey(code, true)).toBe('start');
  });

  it('plays the loaded room when a dare or ?room= chose it, except D', () => {
    expect(titleKey('ArrowUp', false)).toBe('start');
    expect(titleKey('KeyD', false)).toBe('descent');
  });
});
