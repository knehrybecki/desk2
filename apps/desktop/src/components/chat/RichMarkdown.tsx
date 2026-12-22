import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import DOMPurify from "dompurify";
import { openLink } from "@/lib/links";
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
  const safe = safeImage(src);
  const [shown, show] = useState(false);
  if (!safe) return <span>{alt}</span>;
  if (!shown && !safe.startsWith("data:")) return <button type="button" className="btn-ghost" onClick={() => show(true)}>Pokaż obraz: {alt || new URL(safe).hostname}</button>;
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
  return svg ? <div className="chat-diagram" dangerouslySetInnerHTML={{__html: svg}} /> : <pre aria-label="Diagram Mermaid"><code>{code}</code></pre>;
}
const plain = (children: ReactNode): string => typeof children === "string" ? children : Array.isArray(children) ? children.map(plain).join("") : children && typeof children === "object" && "props" in children ? plain((children.props as {children: ReactNode}).children) : "";
function Code({ className, children }: {className?: string; children?: ReactNode}) {
  const code = plain(children).replace(/\n$/, "");
  const lang = /language-([^ ]+)/.exec(className ?? "")?.[1];
  if (lang === "mermaid") return <Mermaid code={code} />;
  if (lang === "html" || lang === "svg") return <div className="chat-visual"><details><summary>Kod HTML</summary><pre><code>{code}</code></pre></details><iframe title="Podgląd HTML" sandbox="" referrerPolicy="no-referrer" srcDoc={htmlDocument(code)} /></div>;
  return <code className={className}>{children}</code>;
}
export function RichMarkdown({ text, root = "" }: {text: string; root?: string}) {
  const content = useMemo(() => text.slice(0, 1_000_000), [text]);
  return <div className="rich-markdown"><ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex, rehypeHighlight]}
    components={{code: Code, img: ChatImage, pre: ({children}) => <div className="rich-code">{children}</div>,
      a: ({href = "", children}) => {
        if (href && !/^[a-z][a-z\d+.-]*:|^\/\/|^#/i.test(href)) return <button className="chat-file-link" data-file-path={href} onClick={() => window.dispatchEvent(new CustomEvent("desk-open-project-file", {detail:{root, path:href}}))}>{children}</button>;
        // The app window opens no new windows by itself, so target="_blank" alone does nothing there.
        return <a href={/^https?:|^mailto:/.test(href) ? href : undefined} target="_blank" rel="noopener noreferrer" onClick={(e) => openLink(e.nativeEvent, href)}>{children}</a>;
      }}}>{content}</ReactMarkdown></div>;
}
