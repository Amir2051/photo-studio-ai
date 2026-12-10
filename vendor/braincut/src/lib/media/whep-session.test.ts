import { describe, expect, it } from 'vitest';
import { resolveWhepSessionUrl } from './whep-session';

describe('resolveWhepSessionUrl', () => {
  it('resolves a relative WHEP Location on the endpoint origin', () => {
    expect(resolveWhepSessionUrl('https://stream.example/live/whep', '../session/123')).toEqual({
      url: 'https://stream.example/session/123',
      origin: 'https://stream.example',
    });
  });

  it('rejects a cross-origin Location before a bearer token can be used', () => {
    expect(() => resolveWhepSessionUrl('https://stream.example/live/whep', 'https://attacker.example/session'))
      .toThrow(/same HTTPS origin/);
  });

  it('rejects HTTPS-to-HTTP downgrade Locations', () => {
    expect(() => resolveWhepSessionUrl('https://stream.example/live/whep', 'http://stream.example/session'))
      .toThrow(/same HTTPS origin/);
  });

  it('rejects credentials embedded in either URL', () => {
    expect(() => resolveWhepSessionUrl('https://user:pass@stream.example/live/whep', '/session'))
      .toThrow(/credential-free HTTPS/);
    expect(() => resolveWhepSessionUrl('https://stream.example/live/whep', 'https://user:pass@stream.example/session'))
      .toThrow(/same HTTPS origin/);
  });

  it('rejects non-HTTPS playback endpoints', () => {
    expect(() => resolveWhepSessionUrl('http://stream.example/live/whep', '/session'))
      .toThrow(/credential-free HTTPS/);
  });
});
