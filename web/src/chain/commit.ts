// Commit-reveal hashing, byte-for-byte the hub's commit.Hash:
// sha256("torchbeat/v1|" + owner + "|" + roomID + "|" + relic + "|" + log + "|" + salt) as lowercase hex.
// vectors.json (shared with the Gno tests) pins it.

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function commitPreimage(owner: string, roomID: string, relic: number, log: string, salt: string): string {
  return `torchbeat/v1|${owner}|${roomID}|${relic}|${log}|${salt}`;
}

export async function commitHash(owner: string, roomID: string, relic: number, log: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(commitPreimage(owner, roomID, relic, log, salt));
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
}

/** 16 random bytes as the 32 lowercase hex chars Reveal accepts. */
export function randomSalt(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}
