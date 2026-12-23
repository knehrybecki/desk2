import type { PhoneMockupPart } from '@desk2/protocol';

export type ReadPart = (id: string, version: number, offset: number) => Promise<PhoneMockupPart>;

/** A card in the list only shows what comes quickly; one mockup may be as large as Desk keeps (a picture of 15 MB as text). */
export const CARD_BYTES = 2_000_000;
export const PAGE_BYTES = 24_000_000;
const KEPT = 6;

export class TooLarge extends Error {}

/** The last pages, so that going back to the list does not load them again. A version never changes. */
const pages = new Map<string, string>();
const keep = (key: string, html: string) => {
  pages.delete(key);
  pages.set(key, html);
  for (const old of [...pages.keys()].slice(0, Math.max(0, pages.size - KEPT))) pages.delete(old);
};

/** One version, piece by piece. `wanted` turns false when nobody looks at it any more. */
export async function pageOf(read: ReadPart, id: string, version: number, most: number, wanted: () => boolean = () => true): Promise<string> {
  const key = `${id}:${version}`;
  const known = pages.get(key);
  if (known !== undefined) { keep(key, known); return known; }
  const parts: string[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const part: PhoneMockupPart = await read(id, version, offset);
    if (part.size > most) throw new TooLarge();
    if (part.next !== null && part.next <= offset) throw new Error('mockup');
    parts.push(part.data);
    offset = part.next;
    if (!wanted()) return '';
  }
  const html = parts.join('');
  keep(key, html);
  return html;
}

/** Only the page itself and places inside it: a link must not lead to the network or to another app. */
export const staysInside = (url: string) => url === 'about:blank' || url.startsWith('about:blank#') || url === 'about:srcdoc';

/** Nothing may be loaded, sent or opened. The frame inside takes these rules over and cannot take them off. */
const POLICY = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data:', 'media-src data: blob:',
  ...['connect', 'frame', 'child', 'worker', 'object', 'manifest'].map((what) => `${what}-src 'none'`), "form-action 'none'", "base-uri 'none'",
].join('; ');

/**
 * The page of an agent in a frame of a page of ours: it has no origin, and it can neither go anywhere nor take the
 * place of the page around it. As wide as a window on the computer, made to fit the screen of the phone; two fingers
 * bring it closer. The computer puts a script before each page that tells how wide it is (`GUARD` in page.rs).
 */
export const framed = (html: string) => `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=1280, minimum-scale=0.1, maximum-scale=6, user-scalable=yes">
<style>html,body{height:100%;margin:0}iframe{display:block;width:100%;height:100%;border:0}</style>
<script>addEventListener('message', (e) => {
  const width = Number(e.data?.deskArtifact?.[0]);
  if (e.source !== document.querySelector('iframe')?.contentWindow || !(width > 1290)) return;
  document.querySelector('meta[name=viewport]').content = 'width=' + Math.min(Math.round(width), 4000) + ', minimum-scale=0.1, maximum-scale=6, user-scalable=yes';
});</script></head><body><iframe sandbox="allow-scripts" srcdoc="${html.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe></body></html>`;

/** Runs in every frame before anything else (on Android thanks to patches/react-native-webview): calls between computers are not covered by the rules above. */
export const NO_CALLS = `for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport']) {
  try { Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false }); } catch {}
} true;`;
