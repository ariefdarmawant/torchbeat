// Browser stand-in for Node's `crypto` module (vite.config.ts aliases it).
// tm2-js-client imports it only for randomFillSync, to draw wallet entropy.

export function randomFillSync<T extends ArrayBufferView>(buf: T): T {
  crypto.getRandomValues(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  return buf;
}

export default { randomFillSync };
