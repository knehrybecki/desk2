import { memo } from "react";

type Segment = { kind: "quote" | "text"; text: string };

/** Splits `> ...` quote lines from plain message text so quoted replies render as blockquotes. */
export function parseUserMessage(text: string): Segment[] | null {
  if (!text.includes(">")) return null;
  const lines = text.split("\n");
  if (!lines.some((line) => /^>(?: |$)/.test(line))) return null;

  const segments: Segment[] = [];
  let i = 0;
  while (i < lines.length) {
    if (/^>(?: |$)/.test(lines[i]!)) {
      const q: string[] = [];
      while (i < lines.length && /^>(?: |$)/.test(lines[i]!)) {
        q.push(lines[i]!.replace(/^> ?/, ""));
        i += 1;
      }
      segments.push({ kind: "quote", text: q.join("\n") });
      // Skip blank separator lines between a quote and the following reply text.
      while (i < lines.length && lines[i] === "") i += 1;
    } else {
      const body: string[] = [];
      while (i < lines.length && !/^>(?: |$)/.test(lines[i]!)) {
        body.push(lines[i]!);
        i += 1;
      }
      while (body.length > 0 && body[body.length - 1] === "" && i < lines.length) body.pop();
      if (body.length > 0) segments.push({ kind: "text", text: body.join("\n") });
    }
  }
  return segments;
}

/** User message text: plain text when unquoted (zero extra DOM), or blockquotes + text when quoting. */
export const UserMessageText = memo(function UserMessageText({ text }: { text: string }) {
  const segments = parseUserMessage(text);
  if (!segments) return <>{text}</>;
  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === "quote"
          ? <blockquote key={idx}>{seg.text}</blockquote>
          : <span key={idx}>{seg.text}</span>,
      )}
    </>
  );
});
