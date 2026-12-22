import { describe, expect, it } from 'vitest';
import { chainConfig, requireHub } from './config';
import { launchRooms } from '../game/rooms';

describe('chainConfig', () => {
  it('defaults to Onyx with no hub: nothing to read or sign for until VITE_TB_HUB is set', () => {
    for (const c of [chainConfig({}), chainConfig({ network: 'onyx' }), chainConfig({ network: 'onyx', hub: '' })]) {
      expect(c.network).toBe('onyx');
      expect(c.chainId).toBe('onyx-1');
      expect(c.hubPath).toBeNull();
      expect(() => requireHub(c)).toThrow(/VITE_TB_HUB/);
      // The embedded launch rooms still need IDs to be played offline; nothing is read from them.
      expect(c.roomPrefix).toBe('gno.land/r/tbdev/torchbeat/rooms/');
    }
  });

  it('keeps the source tree hub as the default only for the local preset', () => {
    const c = chainConfig({ network: 'local' });
    expect(c.hubPath).toBe('gno.land/r/tbdev/torchbeat/v1');
    expect(requireHub(c)).toBe('gno.land/r/tbdev/torchbeat/v1');
    expect(c.roomPrefix).toBe('gno.land/r/tbdev/torchbeat/rooms/');
  });

  it('takes the hub on Onyx from VITE_TB_HUB', () => {
    const hub = 'gno.land/r/g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5/torchbeat/v1';
    const c = chainConfig({ network: 'onyx', hub });
    expect(requireHub(c)).toBe(hub);
    expect(c.roomPrefix).toBe('gno.land/r/g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5/torchbeat/rooms/');
  });

  it('takes the hub of a deploy under another namespace (VITE_TB_HUB)', () => {
    const hub = 'gno.land/r/g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5/torchbeat/v1';
    const c = chainConfig({ network: 'local', hub });
    expect(c.chainId).toBe('dev');
    expect(c.hubPath).toBe(hub);
    expect(c.roomPrefix).toBe('gno.land/r/g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5/torchbeat/rooms/');
  });

  it('treats an empty hub as unset', () => {
    expect(chainConfig({ network: 'local', hub: '' }).hubPath).toBe('gno.land/r/tbdev/torchbeat/v1');
  });

  it('refuses a hub that is not gno.land/r/<ns>/torchbeat/v1', () => {
    for (const hub of ['gno.land/r/x/other/v1', 'gno.land/p/x/torchbeat/v1', 'gno.land/r/X/torchbeat/v1', 'gno.land/r//torchbeat/v1', ' gno.land/r/x/torchbeat/v1']) {
      expect(() => chainConfig({ hub }), hub).toThrow(/hub/);
    }
  });
});

describe('the mainnet preset', () => {
  it('points at gnoland-1 with no hub until VITE_TB_HUB is set, and has no faucet', () => {
    const c = chainConfig({ network: 'mainnet' });
    expect(c.network).toBe('mainnet');
    expect(c.chainId).toBe('gnoland-1');
    expect(c.rpcUrl).toBe('https://rpc.gno.land:443');
    expect(c.gnowebUrl).toBe('https://gno.land');
    expect(c.hubPath).toBeNull();
    expect(c.tavernPath).toBeNull();
    expect(c.faucetUrl).toBeNull();
  });

  it('takes the hub and tavern from the build like Onyx', () => {
    const ns = 'g1tesdl67tx9xv8856gmtsh8mrj26kfjky8jwgcl';
    const c = chainConfig({ network: 'mainnet', hub: `gno.land/r/${ns}/torchbeat/v1`, tavern: `gno.land/r/${ns}/tavern/v2` });
    expect(c.descentPath).toBe(`gno.land/r/${ns}/torchbeat/descent`);
    expect(c.roomPrefix).toBe(`gno.land/r/${ns}/torchbeat/rooms/`);
    expect(c.tavernPath).toBe(`gno.land/r/${ns}/tavern/v2`);
  });

  it('keeps the faucet on the test networks only', () => {
    expect(chainConfig({ network: 'onyx' }).faucetUrl).toBe('https://faucet.gno.land');
  });

  it('refuses an unknown preset', () => {
    expect(() => chainConfig({ network: 'gnoland1' })).toThrow(/local, onyx or mainnet/);
  });
});

describe('descent and tavern paths', () => {
  it('puts the descent beside the hub and the tavern at its local default on the local preset', () => {
    const c = chainConfig({ network: 'local' });
    expect(c.descentPath).toBe('gno.land/r/tbdev/torchbeat/descent');
    expect(c.tavernPath).toBe('gno.land/r/tbother/tavern/v2');
  });

  it('has neither on Onyx without a hub or VITE_TB_TAVERN', () => {
    const c = chainConfig({ network: 'onyx' });
    expect(c.descentPath).toBeNull();
    expect(c.tavernPath).toBeNull();
  });

  it('derives the descent from VITE_TB_HUB (v1 replaced by descent) and takes the tavern from VITE_TB_TAVERN', () => {
    const ns = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
    const c = chainConfig({ network: 'onyx', hub: `gno.land/r/${ns}/torchbeat/v1`, tavern: `gno.land/r/${ns}/tavern` });
    expect(c.descentPath).toBe(`gno.land/r/${ns}/torchbeat/descent`);
    expect(c.tavernPath).toBe(`gno.land/r/${ns}/tavern`);
    // A hub alone gives the descent but no tavern on Onyx.
    expect(chainConfig({ network: 'onyx', hub: `gno.land/r/${ns}/torchbeat/v1` }).tavernPath).toBeNull();
  });

  it('lets VITE_TB_TAVERN replace the local default, treating empty as unset', () => {
    expect(chainConfig({ network: 'local', tavern: 'gno.land/r/abc/tavern' }).tavernPath).toBe('gno.land/r/abc/tavern');
    expect(chainConfig({ network: 'local', tavern: '' }).tavernPath).toBe('gno.land/r/tbother/tavern/v2');
  });

  it('refuses a tavern that is not a realm path', () => {
    for (const tavern of ['gno.land/p/abc/tavern', 'tavern', 'gno.land/r/ABC/tavern', ' gno.land/r/abc/tavern', 'gno.land/r/abc']) {
      expect(() => chainConfig({ network: 'local', tavern }), tavern).toThrow(/tavern/);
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
