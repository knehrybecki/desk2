/** The part of Markdown that agents write in a chat. Anything else stays plain text. */
export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'head'; level: number; text: string }
  | { kind: 'item'; mark: string; depth: number; text: string }
  | { kind: 'quote'; text: string }
  /** `lang`: as the agent named it, or nothing. */
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'table'; rows: string[][] }
  /** A picture alone in its line. */
  | { kind: 'image'; alt: string; src: string };

export interface Span { text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; link?: string }

/** A `|` after a backslash belongs to the text of its cell. */
const cells = (line: string) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

export function blocks(source: string): Block[] {
  const out: Block[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length) out.push({ kind: 'text', text: lines.join('\n') });
    lines = [];
  };
  const all = source.replace(/\r/g, '').split('\n');
  for (let i = 0; i < all.length; i += 1) {
    const line = all[i];
    const fence = /^\s*(```+|~~~+)\s*([^\s`{]*)/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++i < all.length && !all[i].trim().startsWith(fence[1])) code.push(all[i]);
      out.push({ kind: 'code', lang: fence[2], text: code.join('\n') });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(all[i + 1] ?? '')) {
      flush();
      const rows = [cells(line)];
      i += 1;
      while (/^\s*\|.*\|\s*$/.test(all[i + 1] ?? '')) rows.push(cells(all[++i]));
      out.push({ kind: 'table', rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const said = [line];
      while (/^\s*>/.test(all[i + 1] ?? '')) said.push(all[++i]);
      out.push({ kind: 'quote', text: said.map((l) => l.replace(/^\s*(>\s?)+/, '')).join('\n').trim() });
      continue;
    }
    const image = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line);
    const head = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (image) {
      flush();
      out.push({ kind: 'image', alt: image[1], src: image[2] });
    } else if (head) {
      flush();
      out.push({ kind: 'head', level: head[1].length, text: head[2].replace(/\s+#+\s*$/, '') });
    } else if (item) {
      flush();
      out.push({ kind: 'item', mark: /\d/.test(item[2]) ? item[2] : '•', depth: Math.min(3, Math.floor(item[1].length / 2)), text: item[3] });
    } else if (!line.trim() || /^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flush();
    } else if (!lines.length && /^\s{2,}/.test(line) && out[out.length - 1]?.kind === 'item') {
      (out[out.length - 1] as { text: string }).text += `\n${line.trim()}`;
    } else {
      lines.push(line);
    }
  }
  flush();
  return out;
}

/** Only the web: a path or another scheme in a message must not start an app. */
export const isWeb = (url: string) => /^https?:\/\//i.test(url);

// In this order: code, bold, struck out, a link or a picture, a bare address, italic with a star or a line (never inside of a word).
const MARKS = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|!?\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?])|(?<![\w*])\*(?![\s*])([^*\n]+)(?<!\s)\*(?![\w*])|(?<!\w)_(?![\s_])([^_\n]+)(?<!\s)_(?!\w)/g;

export function spans(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(MARKS)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    if (m[1]) out.push({ text: m[1], code: true });
    else if (m[2]) out.push(...spans(m[2]).map((s) => ({ ...s, bold: true })));
    else if (m[3]) out.push(...spans(m[3]).map((s) => ({ ...s, strike: true })));
    else if (m[4]) out.push(isWeb(m[5]) ? { text: m[4], link: m[5] } : { text: m[4], code: true });
    else if (m[6]) out.push({ text: m[6], link: m[6] });
    else out.push(...spans(m[7] ?? m[8]).map((s) => ({ ...s, italic: true })));
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** The same text without its marks: for a line in a field or in a card. */
export const plain = (text: string) => spans(text).map((s) => s.text).join('');
