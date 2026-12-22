import { expect, it } from "vitest";
import { decodeEntities, parseTemplate, type DcNode } from "@/dc/parse";
import { TRANSLATED_ATTRS } from "@/dc/render";
import { tplPl } from "./tpl.pl";

// The other screens still show Polish in the English version: add each one here together with its texts.
const templates = import.meta.glob<string>(["../components/chat/chat.tpl.html", "../routes/dc/{rozmowa,automations}.tpl.html"], { query: "?raw", import: "default", eager: true });
const known = new Set<string>(Object.values(tplPl));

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

it("has an English text for every Polish phrase of the screens", () => {
  const missing = Object.entries(templates).flatMap(([file, html]) =>
    [...new Set(phrases(parseTemplate(html)))].filter((p) => /[ąćęłńóśźż]/i.test(p) && !known.has(p)).map((p) => `${file.split("/").pop()}: ${p}`),
  );
  expect(missing).toEqual([]);
});
