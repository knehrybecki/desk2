import type { PhoneMockupPart, PhoneOutput } from '@desk2/protocol';

/** What a conversation reads from the computer only after a tap. A failure says in words what went wrong. */
export interface OnDemand {
  /** What a command wrote. */
  output: (turn: number, step: string) => Promise<PhoneOutput>;
  /** A picture from the computer as base64 of a JPEG. Missing: this Desk cannot send it, or the phone may not read files. */
  picture?: (path: string) => Promise<string>;
  /** Opens the sheet of the phone in which a picture is saved or sent on. */
  share: (jpeg: string, name: string) => Promise<void>;
}

/** As text; the computer makes a picture small enough for the phone, so more than that is a mistake. */
const MOST = 16_000_000;

/** The picture piece by piece. */
export async function pictureOf(read: (offset: number) => Promise<PhoneMockupPart>): Promise<string> {
  const parts: string[] = [];
  let size: number | null = null;
  for (let offset: number | null = 0; offset !== null;) {
    const part: PhoneMockupPart = await read(offset);
    // The agent may have written the file anew in the middle.
    if (part.size > MOST || (size !== null && part.size !== size) || (part.next !== null && part.next <= offset)) throw new Error('picture');
    size = part.size;
    parts.push(part.data);
    offset = part.next;
  }
  return parts.join('');
}

/** Where an answer says that its picture is, as a place on the disk: agents also write it the way an address is written. */
export function pathOf(src: string): string {
  const path = src.replace(/^file:\/\/(localhost)?/i, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export const asImage = (jpeg: string) => `data:image/jpeg;base64,${jpeg}`;

/** A page with only the picture, so two fingers bring it closer the way the phone does it everywhere. Nothing else can load. */
export const picturePage = (jpeg: string, color: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=8, user-scalable=yes">
<style>html,body{margin:0;background:${color}}body{min-height:100vh;display:flex;align-items:center}img{width:100%;height:auto;display:block}</style>
</head><body><img alt="" src="${asImage(/^[A-Za-z\d+/=]*$/.test(jpeg) ? jpeg : '')}"></body></html>`;

/** A name for the saved file: only what every phone takes. */
export const fileName = (name: string) => `${name.replace(/\.[a-z\d]{2,5}$/i, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 60) || 'Desk'}.jpg`;
