/** The part of Markdown that agents write in a chat. Anything else stays plain text. */
export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'head'; text: string }
  | { kind: 'item'; mark: string; depth: number; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'table'; rows: string[][] };

export interface Span { text: string; bold?: boolean; code?: boolean; link?: string }

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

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
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++i < all.length && !all[i].trim().startsWith(fence[1])) code.push(all[i]);
      out.push({ kind: 'code', text: code.join('\n') });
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
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (head) {
      flush();
      out.push({ kind: 'head', text: head[1] });
    } else if (item) {
      flush();
      out.push({ kind: 'item', mark: /\d/.test(item[2]) ? item[2] : '•', depth: Math.min(3, Math.floor(item[1].length / 2)), text: item[3] });
    } else if (!line.trim() || /^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flush();
    } else if (!lines.length && /^\s{2,}/.test(line) && out[out.length - 1]?.kind === 'item') {
      (out[out.length - 1] as { text: string }).text += `\n${line.trim()}`;
    } else {
      lines.push(line.replace(/^>\s?/, ''));
    }
  }
  flush();
  return out;
}

export function spans(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?])/g)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    if (m[1]) out.push({ text: m[1], code: true });
    else if (m[2]) out.push({ text: m[2], bold: true });
    // Only the web: a path or another scheme in a message must not start an app.
    else if (m[3]) out.push(/^https?:\/\//i.test(m[4]) ? { text: m[3], link: m[4] } : { text: m[3], code: true });
    else out.push({ text: m[5], link: m[5] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
