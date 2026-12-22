import { expect, it } from "vitest";
import { decodeEntities, parseTemplate, type DcNode } from "@/dc/parse";
import { TRANSLATED_ATTRS } from "@/dc/render";
import { tplEn } from "./tpl.en";
import { tplPl } from "./tpl.pl";

// The other screens still show Polish in the English version: add each one here together with its texts.
const templates = import.meta.glob<string>(["../components/chat/chat.tpl.html", "../routes/dc/{rozmowa,automations}.tpl.html"], { query: "?raw", import: "default", eager: true });
const sources = import.meta.glob<string>(
  ["../components/chat/{AnswerParts,ChangesPane,DiffLines,RichMarkdown}.tsx", "../components/chat/chat.logic.ts", "../lib/{answerParts,chatModel}.ts"],
  { query: "?raw", import: "default", eager: true },
);
const known = new Set<string>(Object.values(tplPl));
/** Not words of a language: they need no translation. */
const SAME = new Set(["2-digit", "normal", "Ctrl+G", "Cron:", "SOUL.md", "MEMORY.md", "rozmowa/CLAUDE.md", "/webhook", "src/**/*.ts", "high / max"]);

/** The phrases of a template as the renderer hands them to the translator. */
function phrases(nodes: DcNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.t === "text") out.push(decodeEntities(n.s).replace(/[ \t\r\n]+/g, " ").trim());
    else {
      if (n.t === "el") for (const [name, value] of Object.entries(n.attrs)) if (TRANSLATED_ATTRS.has(name)) out.push(decodeEntities(value));
      phrases(n.kids, out);
    }
  }
  return out;
}

/** The texts written right in the calls `tr("…")`; what a condition compares with is not one. */
const literals = (code: string) =>
  [...code.matchAll(/\btr\(((?:[^()"]|"(?:[^"\\]|\\.)*"|\([^()]*\))*)\)/g)].flatMap(([, args]) =>
    [...args.matchAll(/(===? |!== )?("(?:[^"\\]|\\.)*")/g)].flatMap(([, compared, text]) => (compared ? [] : [JSON.parse(text) as string])));

it("has an English text for every Polish phrase of the screens", () => {
  const missing = Object.entries(templates).flatMap(([file, html]) =>
    [...new Set(phrases(parseTemplate(html)))].filter((p) => /\p{L}{3}/u.test(p.replace(/\{\{.*?\}\}/g, "")) && !known.has(p) && !SAME.has(p)).map((p) => `${file.split("/").pop()}: ${p}`),
  );
  expect(missing).toEqual([]);
});

it("has an English text for every phrase in the code of the chat", () => {
  const missing = Object.entries(sources).flatMap(([file, code]) => [...new Set(literals(code))].filter((p) => p && !known.has(p) && !SAME.has(p)).map((p) => `${file.split("/").pop()}: ${p}`));
  expect(missing).toEqual([]);
});

it("keeps the placeholders of a phrase in both languages", () => {
  const holes = (text: string) => (text.match(/\{\{?[\w.]+\}?\}/g) ?? []).sort().join(" ");
  const en = tplEn as Record<string, string>;
  expect(Object.entries(tplPl as Record<string, string>).filter(([key, text]) => key in en && holes(text) !== holes(en[key])).map(([key]) => key)).toEqual([]);
});
