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

/** As wide as a window on the computer, made to fit the screen of the phone; two fingers bring it closer. */
export const WHOLE_PAGE = `(() => {
  const page = document.documentElement;
  const fit = (width) => {
    for (const old of document.querySelectorAll('meta[name="viewport" i]')) old.remove();
    const meta = document.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=' + width + ', minimum-scale=0.1, maximum-scale=6, user-scalable=yes';
    document.head.append(meta);
  };
  fit(1280);
  setTimeout(() => { if (page.scrollWidth > 1290) fit(Math.min(page.scrollWidth, 4000)); }, 300);
})(); true;`;
