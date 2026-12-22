/**
 * The pairing code the desktop shows as a QR code (`PairingPayload` in
 * apps/desktop/src-tauri/src/remote.rs): `desk://pair/` + base64url (no padding)
 * of `{"v":1,"node":"<node id>","relay":"<url>"|null,"token":"<code>"}`.
 * `addrs` (direct `ip:port` list) is an optional extra for LAN/dev use.
 */
export interface PairingPayload {
  v: number;
  node: string;
  relay: string | null;
  token: string;
  addrs: string[];
  /** The computer's name, to ask about before connecting. Older Desks leave it out. */
  name: string | null;
}

export const PAIRING_PREFIX = 'desk://pair/';

export class PairingCodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairingCodeError';
  }
}

export function isPairingCode(s: string): boolean {
  return s.trim().startsWith(PAIRING_PREFIX);
}

function decodeBase64Url(input: string): string {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) throw new PairingCodeError('Kod parowania ma niepoprawne znaki');
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new PairingCodeError('Kod parowania jest uszkodzony');
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new PairingCodeError('Kod parowania jest uszkodzony');
  }
}

export function parsePairingCode(raw: string): PairingPayload {
  const code = raw.trim();
  if (!code.startsWith(PAIRING_PREFIX)) throw new PairingCodeError('To nie jest kod parowania Desk');
  let json: unknown;
  try {
    json = JSON.parse(decodeBase64Url(code.slice(PAIRING_PREFIX.length)));
  } catch (e) {
    if (e instanceof PairingCodeError) throw e;
    throw new PairingCodeError('Kod parowania jest uszkodzony');
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new PairingCodeError('Kod parowania jest uszkodzony');
  const o = json as Record<string, unknown>;
  if (o.v !== 1) throw new PairingCodeError('Ten kod parowania pochodzi z nowszej wersji Desk');
  if (typeof o.node !== 'string' || o.node.length === 0) throw new PairingCodeError('W kodzie brakuje adresu komputera');
  if (typeof o.token !== 'string' || o.token.length === 0) throw new PairingCodeError('W kodzie brakuje tokenu');
  const relay = typeof o.relay === 'string' && o.relay.length > 0 ? o.relay : null;
  const addrs = Array.isArray(o.addrs) ? o.addrs.filter((a): a is string => typeof a === 'string') : [];
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, 60) || null : null;
  return { v: 1, node: o.node, relay, token: o.token, addrs, name };
}
