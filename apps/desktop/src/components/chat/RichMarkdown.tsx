import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CHAT_CARD_FENCE, hasUnclosedCardFence } from "@desk2/protocol";
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import DOMPurify from "dompurify";
import { useTr } from "@/dc/useTr";
import { copyText } from "@/lib/clipboard";
import { MOTION_MS } from "@/lib/chatMotion";
import { localFile, openLink, openLocalFile } from "@/lib/links";
import { filePath, OPEN_FILE_EVENT } from "@/components/file-panel/model";
import { mayHaveSlug, rehypeSessionSlugs, SLUG_TAG } from "@/lib/sessionLinks";
import { SessionLink } from "./SessionLink";
import { ChatCard } from "./cards/ChatCard";
import { D, Icon } from "./icons";
import "katex/dist/katex.min.css";
import "./rich-chat.css";

const CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
/** Opaque origin and restrictive CSP are both required, even for sanitized HTML. */
export function htmlDocument(code: string): string {
  const clean = typeof DOMPurify.sanitize === "function" ? DOMPurify.sanitize(code, {
    WHOLE_DOCUMENT: true, USE_PROFILES: { html: true, svg: true }, FORBID_TAGS: ["meta", "base", "form"],
  }) : code.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + CSP + '"><style>body{font-family:system-ui;margin:16px;overflow-wrap:anywhere}img{max-width:100%}</style>' + clean;
}
export function safeImage(src: string): string | null {
  if (/^data:image\/(png|jpeg|webp|gif);base64,[a-z\d+/=]+$/i.test(src) && src.length < 28_000_000) return src;
  try { const u = new URL(src); return u.protocol === "https:" && !u.username && !u.password ? u.href : null; } catch { return null; }
}
function ChatImage({ src = "", alt = "" }: {src?: string; alt?: string}) {
  const tr = useTr();
  const safe = safeImage(src);
  const [shown, show] = useState(false);
  if (!safe) return <span>{alt}</span>;
  if (!shown && !safe.startsWith("data:")) return <button type="button" className="btn-ghost" onClick={() => show(true)}>{tr("Pokaż obraz:")} {alt || new URL(safe).hostname}</button>;
  return <img src={safe} alt={alt} loading="lazy" referrerPolicy="no-referrer" />;
}
function Mermaid({ code }: {code: string}) {
  const id = "diagram-" + useId().replace(/[^a-z\d]/gi, "");
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let alive = true;
    if (code.length > 64_000) return;
    void import("mermaid").then(async ({default: engine}) => {
      engine.initialize({ startOnLoad: false, securityLevel: "strict", maxTextSize: 64_000 });
      const result = await engine.render(id, code);
      if (alive) setSvg(DOMPurify.sanitize(result.svg, {USE_PROFILES: {svg: true}}));
    }).catch(() => { if (alive) setSvg(""); });
    return () => { alive = false; };
  }, [code, id]);
  return svg ? <div className="chat-diagram" dangerouslySetInnerHTML={{__html: svg}} /> : <pre aria-label="Mermaid"><code>{code}</code></pre>;
}
const plain = (children: ReactNode): string => typeof children === "string" ? children : Array.isArray(children) ? children.map(plain).join("") : children && typeof children === "object" && "props" in children ? plain((children.props as {children: ReactNode}).children) : "";
const langOf = (className?: string) => /language-([^ ]+)/.exec(className ?? "")?.[1] ?? "";
function Code({ className, children, streamingCard }: {className?: string; children?: ReactNode; streamingCard?: boolean}) {
  const tr = useTr();
  const code = plain(children).replace(/\n$/, "");
  const lang = langOf(className);
  if (lang === CHAT_CARD_FENCE) return <ChatCard raw={code} streaming={streamingCard} />;
  if (lang === "mermaid") return <Mermaid code={code} />;
  if (lang === "html" || lang === "svg") return <div className="chat-visual"><details><summary>{tr("Kod HTML")}</summary><pre><code>{code}</code></pre></details><iframe title={tr("Podgląd HTML")} sandbox="" referrerPolicy="no-referrer" srcDoc={htmlDocument(code)} /></div>;
  return <code className={className}>{children}</code>;
}
const NUMERIC_CELL_RE = /^[+\-−~$€£¥]?\d[\d\s.,:/→–—-]*\s*(?:%|ms|s|min|h|B|KB|MB|GB|zł|PLN|USD|EUR|px)?$/i;
const isNumericCell = (children: ReactNode): boolean => {
  const s = plain(children).trim();
  return s.length > 0 && NUMERIC_CELL_RE.test(s);
};
/** A block of code: its language, non-copyable line numbers and a button that copies it. */
function CodeBlock({ children }: {children?: ReactNode}) {
  const tr = useTr();
  const [copied, setCopied] = useState<"" | "done" | "failed">("");
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(""), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const lang = langOf((children as {props?: {className?: string}} | undefined)?.props?.className);
  if (lang === CHAT_CARD_FENCE) return <>{children}</>;
  if (lang === "mermaid" || lang === "html" || lang === "svg") return <div className="rich-code">{children}</div>;
  const raw = plain(children).replace(/\n$/, "");
  const lineCount = raw ? raw.split("\n").length : 1;
  const nums = Array.from({ length: lineCount }, (_, i) => i + 1).join("\n");
  const label = copied === "done" ? tr("Skopiowano") : copied ? tr("Nie udało się skopiować") : tr("Kopiuj");
  return (
    <div className="rich-code">
      <div className="rich-code-head">
        <span>{lang || tr("Kod")}</span>
        <button type="button" className="icon-btn" aria-label={label} title={label} onClick={() => void copyText(raw).then(() => setCopied("done"), () => setCopied("failed"))}>
          {copied === "failed" ? (
            <Icon d={D.close} size={13} />
          ) : (
            <span className="msg-copy" data-done={copied === "done" || undefined}>
              <Icon d={D.copy} size={13} />
              <Icon d={D.done} size={13} width={2.4} />
            </span>
          )}
        </button>
      </div>
      <div className="rich-code-body">
        <span className="rich-code-nums" aria-hidden="true">{nums}</span>
        <div className="rich-code-scroll" tabIndex={0}>{children}</div>
      </div>
    </div>
  );
}
const REMARK_BASE = [remarkGfm];
const REMARK_MATH = [remarkGfm, remarkMath];
const REHYPE_NONE: typeof REMARK_BASE = [];
const REHYPE_HL = [rehypeHighlight];
const REHYPE_KATEX = [rehypeKatex];
const REHYPE_BOTH = [rehypeKatex, rehypeHighlight];
/** The same lists with session names set apart, for a block that may name one. */
const WITH_SLUGS = new Map([REHYPE_NONE, REHYPE_HL, REHYPE_KATEX, REHYPE_BOTH].map((list) => [list, [...list, rehypeSessionSlugs]]));

const REF_DEF_RE = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]+\S/m;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const LIST_OR_QUOTE_START_RE = /^[ \t]*(?:[-*+]|\d+[.)]|>)(?:[ \t]|$)/;
const CLOSED_FENCE_RE = /(?:^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]{0,3}\1[ \t]*(?:\n|$)/;
const SKIP_STREAM_TAGS = new Set(["pre", "code", "table", "thead", "tbody", "tr", "td", "th", "svg", "math"]);

export interface StreamSplitState {
  blockIndex: number;
  /** Characters before this offset are settled plain text and never animate again. */
  settled: number;
  /** Length of the active block at the end of the current fresh tail. */
  length: number;
  /** Monotonic wave index: alternates CSS keyframe name so a single tail span fades in each wave. */
  wave: number;
  /** Timestamp (ms) when the current wave opened. */
  waveStartMs: number;
}

export const EMPTY_STREAM_STATE: StreamSplitState = { blockIndex: -1, settled: 0, length: 0, wave: 0, waveStartMs: 0 };

/** Approximate plain-text length of a Markdown block so streaming cut offsets align with HAST text nodes. */
export function streamTextLength(block: string): number {
  return block
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~)/g, "")
    .length;
}

/**
 * Splits the actively growing Markdown block into already-settled plain text (`0..settled`) and a
 * single freshly arrived tail (`settled..length`). Waves advance at most once every `MOTION_MS.fast`
 * so settled text never re-animates and peak DOM overhead stays at one helper span per chat.
 */
export function advanceStreamSplit(
  prev: StreamSplitState,
  blockIndex: number,
  blockLength: number,
  nowMs: number = typeof performance !== "undefined" ? performance.now() : Date.now(),
): StreamSplitState {
  if (blockIndex < 0 || blockLength <= 0) return EMPTY_STREAM_STATE;
  if (prev.blockIndex === -1) return { blockIndex, settled: blockLength, length: blockLength, wave: 0, waveStartMs: nowMs };
  if (blockIndex > prev.blockIndex) return { blockIndex, settled: 0, length: blockLength, wave: prev.wave + 1, waveStartMs: nowMs };
  if (blockIndex < prev.blockIndex) return { blockIndex, settled: blockLength, length: blockLength, wave: prev.wave, waveStartMs: nowMs };
  if (blockLength === prev.length) return prev;
  if (blockLength < prev.length) return { blockIndex, settled: blockLength, length: blockLength, wave: prev.wave, waveStartMs: nowMs };
  if (prev.settled < prev.length && nowMs - prev.waveStartMs < MOTION_MS.fast) {
    return { ...prev, length: blockLength };
  }
  return { blockIndex, settled: prev.length, length: blockLength, wave: prev.wave + 1, waveStartMs: nowMs };
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function hasKatexClass(node: HastNode): boolean {
  const cls = node.properties?.className;
  if (Array.isArray(cls)) return cls.some((c) => typeof c === "string" && c.includes("katex"));
  return typeof cls === "string" && cls.includes("katex");
}

/**
 * Rehype plugin that wraps only the newly arrived prose tail (after `settled`) in a single
 * `<span class="rm-fresh rm-fresh-a|b">` while leaving code, tables, math, and settled text untouched.
 * Reads live `{ settled, wave }` from `getSplit()` so `rehypePlugins` stays referentially stable.
 */
export function rehypeStreamFresh(getSplit: () => { settled: number; wave: number } | null) {
  return () => (tree: HastNode) => {
    const split = getSplit();
    if (!split) return;
    const { settled, wave } = split;
    const waveClass = wave % 2 === 0 ? "rm-fresh-a" : "rm-fresh-b";
    let pos = 0;
    const visit = (node: HastNode) => {
      if (!node.children) return;
      if (node.type === "element" && ((node.tagName && SKIP_STREAM_TAGS.has(node.tagName)) || hasKatexClass(node))) {
        return;
      }
      // Keep sibling indices stable when an inline image shares a paragraph so ChatImage never remounts on stream end.
      const hasInlineImg = node.children.some((c) => c.type === "element" && c.tagName === "img");
      const next: HastNode[] = [];
      for (const child of node.children) {
        if (child.type !== "text" || typeof child.value !== "string" || !child.value.length) {
          visit(child);
          next.push(child);
          continue;
        }
        const text = child.value;
        const start = pos;
        const end = start + text.length;
        pos = end;
        if (hasInlineImg || end <= settled) {
          next.push(child);
          continue;
        }
        if (start < settled) {
          next.push({ type: "text", value: text.slice(0, settled - start) });
          next.push({
            type: "element",
            tagName: "span",
            properties: { className: ["rm-fresh", waveClass] },
            children: [{ type: "text", value: text.slice(settled - start) }],
          });
        } else {
          next.push({
            type: "element",
            tagName: "span",
            properties: { className: ["rm-fresh", waveClass] },
            children: [{ type: "text", value: text }],
          });
        }
      }
      node.children = next;
    };
    visit(tree);
  };
}

/**
 * Splits Markdown into independent top-level blocks so completed blocks stay
 * memoized during streaming instead of re-parsing the entire response O(N²).
 * Falls back to a single block when reference link definitions are present.
 */
export function splitMarkdownBlocks(text: string): string[] {
  if (!text) return [];
  if (REF_DEF_RE.test(text)) return [text];

  const lines = text.split("\n");
  const blocks: string[] = [];
  let start = 0;
  let fenceChar = "";
  let fenceLen = 0;
  let inMath = false;

  const flush = (endExclusive: number) => {
    while (start < endExclusive && lines[start]!.trim() === "") start += 1;
    let end = endExclusive;
    while (end > start && lines[end - 1]!.trim() === "") end -= 1;
    if (end > start) blocks.push(lines.slice(start, end).join("\n"));
    start = endExclusive;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (fenceChar) {
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    if (inMath) {
      if (trimmed.endsWith("$$")) inMath = false;
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      // Backtick info strings cannot contain backticks (CommonMark §4.5).
      if (marker[0] !== "`" || !line.slice(fenceMatch.index + marker.length).includes("`")) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        continue;
      }
    }

    if (trimmed.startsWith("$$")) {
      if (!(trimmed.length > 2 && trimmed.endsWith("$$"))) inMath = true;
      continue;
    }

    if (trimmed === "") {
      // Keep loose lists / multi-paragraph list items and contiguous blockquotes together.
      let next = i + 1;
      while (next < lines.length && lines[next]!.trim() === "") next += 1;
      if (next < lines.length) {
        const nextLine = lines[next]!;
        const prevStart = lines[start] ?? "";
        const continuesList =
          LIST_OR_QUOTE_START_RE.test(prevStart) &&
          (LIST_OR_QUOTE_START_RE.test(nextLine) || /^(?: {2,}|\t)/.test(nextLine));
        if (continuesList) continue;
      }
      flush(i);
      start = next;
      i = next - 1;
    }
  }

  flush(lines.length);
  return blocks;
}

const MarkdownBlock = memo(function MarkdownBlock({
  block,
  components,
  streamSettled,
  streamWave,
}: {
  block: string;
  components: Components;
  streamSettled?: number;
  streamWave?: number;
}) {
  const hasMath = block.includes("$");
  const hasCode = block.includes("```") || block.includes("~~~");
  const highlight = hasCode && CLOSED_FENCE_RE.test(block);
  const remarkPlugins = hasMath ? REMARK_MATH : REMARK_BASE;
  const baseRehype = hasMath
    ? highlight
      ? REHYPE_BOTH
      : REHYPE_KATEX
    : highlight
      ? REHYPE_HL
      : REHYPE_NONE;
  const splitRef = useRef<{ settled: number; wave: number } | null>(null);
  splitRef.current =
    streamSettled !== undefined && streamWave !== undefined
      ? { settled: streamSettled, wave: streamWave }
      : null;
  const active = splitRef.current !== null;
  const hasSlugs = mayHaveSlug(block);
  const baseWithSlugs = hasSlugs ? (WITH_SLUGS.get(baseRehype) ?? baseRehype) : baseRehype;
  const rehypePlugins = useMemo(() => {
    if (!active) return baseWithSlugs;
    return [...baseWithSlugs, rehypeStreamFresh(() => splitRef.current)] as typeof REMARK_BASE;
  }, [baseWithSlugs, active]);

  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={keepLocalLinks}>
      {block}
    </ReactMarkdown>
  );
});

/** A bare address as its site and path: the protocol and the query say nothing to a reader. */
function shortAddress(href: string): string {
  try {
    const u = new URL(href);
    return u.hostname + u.pathname.replace(/\/$/, "");
  } catch {
    return href;
  }
}
/** The default transform empties `file:` addresses, which left such a link dead. Pictures keep the default. */
const keepLocalLinks: UrlTransform = (url, key) => (key === "href" && localFile(url) !== null ? url : defaultUrlTransform(url));
/**
 * A file of the project opens in the file panel; any other one, or with no panel to take it, outside Desk.
 * The event goes out for every file: a screen of another computer takes it, so that its path is not opened here.
 */
function openFileLink(root: string, file: string) {
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const path = base && file.replace(/\\/g, "/").startsWith(base + "/") ? filePath(root, file) : null;
  if (window.dispatchEvent(new CustomEvent(OPEN_FILE_EVENT, { detail: { root, path: path ?? file }, cancelable: true }))) openLocalFile(file);
}
export const RichMarkdown = memo(function RichMarkdown({
  text,
  root = "",
  short = false,
  streaming = false,
  live,
}: {
  text: string;
  root?: string;
  short?: boolean;
  /** True only while this text block is actively growing and motion is enabled; false leaves zero helper spans. */
  streaming?: boolean;
  /** True while the agent is actively writing this text block (shows the breathing light tail). Defaults to `streaming`. */
  live?: boolean;
}) {
  const content = useMemo(() => text.slice(0, 1_000_000), [text]);
  const blocks = useMemo(() => splitMarkdownBlocks(content), [content]);
  const streamRef = useRef<StreamSplitState>(EMPTY_STREAM_STATE);
  let streamSettled: number | undefined;
  let streamWave: number | undefined;
  if (streaming && blocks.length > 0) {
    const lastIdx = blocks.length - 1;
    streamRef.current = advanceStreamSplit(streamRef.current, lastIdx, streamTextLength(blocks[lastIdx]!));
    if (streamRef.current.settled < streamRef.current.length) {
      streamSettled = streamRef.current.settled;
      streamWave = streamRef.current.wave;
    }
  } else {
    streamRef.current = EMPTY_STREAM_STATE;
  }
  const cardUnclosed = streaming && blocks.length > 0 && hasUnclosedCardFence(blocks[blocks.length - 1]!);
  const cardUnclosedRef = useRef(false);
  cardUnclosedRef.current = cardUnclosed;
  const components = useMemo<Components>(() => ({
    code: (props) => <Code {...props} streamingCard={cardUnclosedRef.current} />,
    img: ChatImage,
    pre: CodeBlock,
    ol: ({ node: _node, start, style, children, ...rest }) => (
      <ol
        {...rest}
        start={start}
        style={start != null ? { ...style, counterReset: `rm-n ${Number(start) - 1}` } : style}
      >
        {children}
      </ol>
    ),
    li: ({ node: _node, value, style, children, ...rest }) => (
      <li
        {...rest}
        value={value}
        style={value != null ? { ...style, counterSet: `rm-n ${Number(value)}` } : style}
      >
        {children}
      </li>
    ),
    table: ({ children }) => <div className="rich-table"><table>{children}</table></div>,
    td: ({ node: _node, children, style, ...rest }) => (
      <td {...rest} style={style} data-num={isNumericCell(children) ? "true" : undefined}>
        {children}
      </td>
    ),
    // An element of its own, made by `rehypeSessionSlugs`.
    ...({ [SLUG_TAG]: ({ children }: { children?: ReactNode }) => <SessionLink slug={plain(children)} /> } as Components),
    a: ({href = "", children}) => {
      const file = localFile(href);
      if (file !== null) return <button type="button" className="chat-file-link" data-local-file title={file} onClick={() => openFileLink(root, file)}>{children}</button>;
      if (href && !/^[a-z][a-z\d+.-]*:|^\/\/|^#/i.test(href)) return <button className="chat-file-link" data-file-path={href} onClick={() => window.dispatchEvent(new CustomEvent("desk-open-project-file", {detail:{root, path:href}}))}>{children}</button>;
      // The app window opens no new windows by itself, so target="_blank" alone does nothing there.
      const bare = short && /^https?:/.test(href) && plain(children) === href;
      return <a href={/^https?:|^mailto:/.test(href) ? href : undefined} title={short ? href : undefined} target="_blank" rel="noopener noreferrer" onClick={(e) => openLink(e.nativeEvent, href)}>{bare ? shortAddress(href) : children}</a>;
    },
  }), [root, short]);
  const showLiveTail = (live ?? streaming) && !cardUnclosed;
  return (
    <div className="rich-markdown" data-live={showLiveTail ? "true" : undefined}>
      {blocks.map((block, i) => (
        <MarkdownBlock
          key={i}
          block={block}
          components={components}
          streamSettled={i === blocks.length - 1 ? streamSettled : undefined}
          streamWave={i === blocks.length - 1 ? streamWave : undefined}
        />
      ))}
    </div>
  );
});
