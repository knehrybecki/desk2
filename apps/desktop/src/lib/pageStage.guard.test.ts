import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const files = (dir: URL, kind: RegExp): URL[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory() ? files(new URL(`${f.name}/`, dir), kind) : kind.test(f.name) ? [new URL(f.name, dir)] : []);
const holding = (dir: string, kind: RegExp, text: RegExp) =>
  files(new URL(dir, import.meta.url), kind).filter((f) => text.test(readFileSync(f, "utf8").split(/#\[cfg\(test\)\]\s*mod /)[0]));
const names = (list: URL[]) => list.map((f) => f.pathname.split("/").pop()).sort();

it("only pageStage.ts says where a native page stands", () => {
  expect(names(holding("../", /(?<!\.test)\.tsx?$/, /"native_place"/))).toEqual(["pageStage.ts"]);
});

it("every native page asks stage.rs where to stand", () => {
  // Another file here is a new native page. Give it a `Surface` and a `stand`, or it can cover the cards of Desk.
  const pages = holding("../../src-tauri/src/", /\.rs$/, /\.add_child\(/);
  expect(names(pages)).toEqual(["file_panel_preview.rs", "native_browser.rs", "preview.rs"]);
  for (const f of pages) expect(readFileSync(f, "utf8"), f.pathname).toMatch(/fn stand\(/);
});
