import * as Crypto from 'expo-crypto';
import server from '@desk2/protocol/push-server.json';

const TIMEOUT_MS = 15_000;

/**
 * Sends reports of AI answers to the server of Desk (`push-server/`, `/v1/report`). It sends the text that the user
 * has just seen, and a random number of this one report: when the answer of the server is lost and the user tries
 * again, the server keeps one report and not two. Nothing in it says which phone or computer it comes from.
 */
export function reporter(): (text: string) => Promise<void> {
  const id = Crypto.randomUUID();
  return async (text) => {
    if (!server.url) throw new Error('no server');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${server.url}/v1/report`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, text }), signal: abort.signal,
      });
      // A page of a hotel Wi-Fi answers 200 too: only the server itself says "OK".
      const { code } = (await res.json()) as { code?: string };
      if (!res.ok || code !== 'OK') throw new Error(code ?? `HTTP ${res.status}`);
    } finally {
      clearTimeout(timer);
    }
  };
}
