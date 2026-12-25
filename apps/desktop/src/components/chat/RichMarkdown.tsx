import { memo, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import DOMPurify from "dompurify";
import { useTr } from "@/dc/useTr";
import { copyText } from "@/lib/clipboard";
import { openLink } from "@/lib/links";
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
function Code({ className, children }: {className?: string; children?: ReactNode}) {
  const tr = useTr();
  const code = plain(children).replace(/\n$/, "");
  const lang = langOf(className);
  if (lang === "mermaid") return <Mermaid code={code} />;
  if (lang === "html" || lang === "svg") return <div className="chat-visual"><details><summary>{tr("Kod HTML")}</summary><pre><code>{code}</code></pre></details><iframe title={tr("Podgląd HTML")} sandbox="" referrerPolicy="no-referrer" srcDoc={htmlDocument(code)} /></div>;
  return <code className={className}>{children}</code>;
}
/** A block of code: its language and a button that copies it. */
function CodeBlock({ children }: {children?: ReactNode}) {
  const tr = useTr();
  const [copied, setCopied] = useState<"" | "done" | "failed">("");
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(""), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const lang = langOf((children as {props?: {className?: string}} | undefined)?.props?.className);
  if (lang === "mermaid" || lang === "html" || lang === "svg") return <div className="rich-code">{children}</div>;
  const label = copied === "done" ? tr("Skopiowano") : copied ? tr("Nie udało się skopiować") : tr("Kopiuj");
  return (
    <div className="rich-code">
      <div className="rich-code-head">
        <span>{lang || tr("Kod")}</span>
        <button type="button" className="icon-btn" aria-label={label} title={label} onClick={() => void copyText(plain(children).replace(/\n$/, "")).then(() => setCopied("done"), () => setCopied("failed"))}>
          <Icon d={copied === "done" ? D.done : copied ? D.close : D.copy} size={13} />
        </button>
      </div>
      {children}
    </div>
  );
}
const REMARK = [remarkGfm, remarkMath];
const REHYPE = [rehypeKatex, rehypeHighlight];
/** A bare address as its site and path: the protocol and the query say nothing to a reader. */
function shortAddress(href: string): string {
  try {
    const u = new URL(href);
    return u.hostname + u.pathname.replace(/\/$/, "");
  } catch {
    return href;
  }
}
export const RichMarkdown = memo(function RichMarkdown({ text, root = "", short = false }: {text: string; root?: string; short?: boolean}) {
  const content = useMemo(() => text.slice(0, 1_000_000), [text]);
  const components = useMemo<Components>(() => ({
    code: Code, img: ChatImage, pre: CodeBlock,
    a: ({href = "", children}) => {
      if (href && !/^[a-z][a-z\d+.-]*:|^\/\/|^#/i.test(href)) return <button className="chat-file-link" data-file-path={href} onClick={() => window.dispatchEvent(new CustomEvent("desk-open-project-file", {detail:{root, path:href}}))}>{children}</button>;
      // The app window opens no new windows by itself, so target="_blank" alone does nothing there.
      const bare = short && /^https?:/.test(href) && plain(children) === href;
      return <a href={/^https?:|^mailto:/.test(href) ? href : undefined} title={short ? href : undefined} target="_blank" rel="noopener noreferrer" onClick={(e) => openLink(e.nativeEvent, href)}>{bare ? shortAddress(href) : children}</a>;
    },
  }), [root, short]);
  return <div className="rich-markdown"><ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} components={components}>{content}</ReactMarkdown></div>;
});
