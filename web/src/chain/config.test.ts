import { describe, expect, it } from 'vitest';
import { chainConfig } from './config';
import { launchRooms } from '../game/rooms';

describe('chainConfig', () => {
  it('defaults to Onyx and the source tree hub', () => {
    const c = chainConfig({});
    expect(c.network).toBe('onyx');
    expect(c.chainId).toBe('onyx-1');
    expect(c.hubPath).toBe('gno.land/r/tbdev/torchbeat/v1');
    expect(c.roomPrefix).toBe('gno.land/r/tbdev/torchbeat/rooms/');
  });

  it('takes the hub of a deploy under another namespace (VITE_TB_HUB)', () => {
    const hub = 'gno.land/r/g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5/torchbeat/v1';
    const c = chainConfig({ network: 'local', hub });
    expect(c.chainId).toBe('dev');
    expect(c.hubPath).toBe(hub);
    expect(c.roomPrefix).toBe('gno.land/r/g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5/torchbeat/rooms/');
  });

  it('treats an empty hub as unset', () => {
    expect(chainConfig({ hub: '' }).hubPath).toBe('gno.land/r/tbdev/torchbeat/v1');
  });

  it('refuses a hub that is not gno.land/r/<ns>/torchbeat/v1', () => {
    for (const hub of ['gno.land/r/x/other/v1', 'gno.land/p/x/torchbeat/v1', 'gno.land/r/X/torchbeat/v1', 'gno.land/r//torchbeat/v1', ' gno.land/r/x/torchbeat/v1']) {
      expect(() => chainConfig({ hub }), hub).toThrow(/hub/);
    }
  });
});

describe('launchRooms', () => {
  it('names each launch room under the given prefix, in publish order', () => {
    const rooms = launchRooms('gno.land/r/abc/torchbeat/rooms/');
    expect(rooms.map((r) => r.id)).toEqual(
      ['cellar', 'leap', 'waltz', 'gallery', 'gate', 'bridge'].map((s) => `gno.land/r/abc/torchbeat/rooms/${s}`),
    );
    expect(rooms[0]!.par).toBe(rooms[0]!.proof.length);
  });
});
