import { describe, expect, it } from 'vitest';
import vectors from './vectors.json';
import { commitHash, commitPreimage, randomSalt } from './commit';

describe('commitHash', () => {
  it('has the six shared vectors', () => {
    expect(vectors.commits).toHaveLength(6);
  });

  for (const v of vectors.commits) {
    it(`matches the vector for ${v.roomID.split('/').pop()} relic ${v.relic}`, async () => {
      expect(commitPreimage(v.owner, v.roomID, v.relic, v.log, v.salt)).toBe(v.preimage);
      expect(await commitHash(v.owner, v.roomID, v.relic, v.log, v.salt)).toBe(v.hash);
    });
  }
});

describe('randomSalt', () => {
  it('is 32 lowercase hex chars and differs between calls', () => {
    const a = randomSalt();
    const b = randomSalt();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });
});
