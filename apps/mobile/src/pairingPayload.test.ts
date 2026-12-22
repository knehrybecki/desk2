import { describe, expect, it } from 'vitest';
import { PairingCodeError, isPairingCode, parsePairingCode } from './pairingPayload';

const enc = (o: unknown) =>
  'desk://pair/' + Buffer.from(JSON.stringify(o)).toString('base64url');

const base = { v: 1, node: 'abc123', relay: 'https://relay.example./', token: 'T0KEN' };

describe('parsePairingCode', () => {
  it('parses what the desktop encodes', () => {
    expect(parsePairingCode(enc(base))).toEqual({ ...base, addrs: [], name: null });
    expect(parsePairingCode(enc({ ...base, name: 'Studio' })).name).toBe('Studio');
  });

  it('accepts a null relay, surrounding whitespace and direct addrs', () => {
    const p = parsePairingCode(`  ${enc({ ...base, relay: null, addrs: ['127.0.0.1:1234', 5] })}\n`);
    expect(p.relay).toBeNull();
    expect(p.addrs).toEqual(['127.0.0.1:1234']);
  });

  it('handles non-ASCII text in the JSON', () => {
    expect(parsePairingCode(enc({ ...base, token: 'zażółć' })).token).toBe('zażółć');
  });

  it.each([
    ['https://example.com', 'To nie jest kod parowania Desk'],
    ['desk://pair/!!!', 'niepoprawne znaki'],
    ['desk://pair/' + Buffer.from('not json').toString('base64url'), 'uszkodzony'],
    [enc([1, 2]), 'uszkodzony'],
    [enc({ ...base, v: 2 }), 'nowszej wersji'],
    [enc({ ...base, node: '' }), 'adresu komputera'],
    [enc({ ...base, token: undefined }), 'tokenu'],
  ])('rejects %s', (input, message) => {
    expect(() => parsePairingCode(input)).toThrow(PairingCodeError);
    expect(() => parsePairingCode(input)).toThrow(message);
  });
});

describe('isPairingCode', () => {
  it('recognises the prefix only', () => {
    expect(isPairingCode(' desk://pair/xyz')).toBe(true);
    expect(isPairingCode('123456')).toBe(false);
  });
});
