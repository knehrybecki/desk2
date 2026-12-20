// Parser for the mockup templates (`.dc.html` bodies): plain HTML plus
//   <sc-if value="{{path}}">, <sc-for list="{{path}}" as="name"> and {{path}} holes.
// Kept dependency-free so it also runs in node tests.

export type DcNode =
  | { t: "text"; s: string }
  | { t: "el"; tag: string; attrs: Record<string, string>; kids: DcNode[] }
  | { t: "if"; path: string; kids: DcNode[] }
  | { t: "for"; path: string; as: string; kids: DcNode[] };

const VOID = new Set(["input", "br", "img", "hr", "meta", "link", "source", "wbr", "col"]);

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", hellip: "…", middot: "·",
  rarr: "→", larr: "←", times: "×", minus: "−", ndash: "–", mdash: "—", laquo: "«", raquo: "»",
};

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** The template between <x-dc> and </x-dc>, without the <helmet> block. */
export function templateOf(file: string): string {
  const a = file.indexOf("<x-dc>");
  const b = file.lastIndexOf("</x-dc>");
  const body = a >= 0 ? file.slice(a + 6, b >= 0 ? b : undefined) : file;
  return body.replace(/<helmet>[\s\S]*?<\/helmet>/g, "");
}

type Frame = { node: { kids: DcNode[] }; tag: string };

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}

const hole = (v: string | undefined) => (v ?? "").replace(/^\s*\{\{\s*|\s*\}\}\s*$/g, "");

export function parseTemplate(src: string): DcNode[] {
  const root: { kids: DcNode[] } = { kids: [] };
  const stack: Frame[] = [{ node: root, tag: "#root" }];
  const top = () => stack[stack.length - 1].node;
  let i = 0;
  const text = (s: string) => {
    if (s) top().kids.push({ t: "text", s });
  };
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      text(src.slice(i));
      break;
    }
    if (lt > i) text(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    // find the end of the tag, honouring quotes
    let j = lt + 1;
    let q = "";
    while (j < src.length) {
      const c = src[j];
      if (q) {
        if (c === q) q = "";
      } else if (c === '"' || c === "'") q = c;
      else if (c === ">") break;
      j++;
    }
    const raw = src.slice(lt + 1, j);
    i = j + 1;
    if (raw.startsWith("/")) {
      const name = raw.slice(1).trim().toLowerCase();
      // pop up to the matching frame (tolerates sloppy HTML)
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClose = raw.endsWith("/");
    const body = selfClose ? raw.slice(0, -1) : raw;
    const sp = body.search(/\s/);
    const tag = (sp < 0 ? body : body.slice(0, sp)).trim();
    const attrs = parseAttrs(sp < 0 ? "" : body.slice(sp));
    const lower = tag.toLowerCase();
    let node: DcNode;
    if (lower === "sc-if") node = { t: "if", path: hole(attrs.value), kids: [] };
    else if (lower === "sc-for") node = { t: "for", path: hole(attrs.list), as: attrs.as ?? "item", kids: [] };
    else {
      for (const k of Object.keys(attrs)) if (k.startsWith("hint-")) delete attrs[k];
      node = { t: "el", tag, attrs, kids: [] };
    }
    top().kids.push(node);
    if (!selfClose && !VOID.has(lower)) stack.push({ node, tag: lower });
  }
  return root.kids;
}
