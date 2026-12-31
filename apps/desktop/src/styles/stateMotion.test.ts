// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { treeStatusMeta } from "@/routes/dc/sessions.logic";

// A clean-up of the look once took the motion of the states away (2.0.19), and nobody saw who works. The styles are real here.
// The circle of a session (`.se-state`) has its test in routes/dc/sessions.logic.test.ts.
const UI = "../../../../packages/ui/src/styles/";
const FILES = [UI + "tokens.css", UI + "desk-proto.css", UI + "motion.css", UI + "kit-work.css", "workflow.css", "desk-proto.css", "../routes/bots.css", "../components/front/front.css", "../components/bots/report.css"];
const sheets: HTMLStyleElement[] = [];
beforeAll(() => {
  for (const file of FILES) {
    const sheet = document.createElement("style");
    sheet.textContent = readFileSync(new URL(file, import.meta.url), "utf8");
    document.head.append(sheet);
    sheets.push(sheet);
  }
});
afterAll(() => sheets.forEach((s) => s.remove()));

function moves(className: string): string {
  const mark = document.createElement("span");
  mark.className = className;
  document.body.append(mark);
  const value = getComputedStyle(mark).getPropertyValue("animation");
  mark.remove();
  return value;
}

it.each([
  ["a tile, a swarm, the status bar", "dot is-work"],
  ["a sub-agent", "sa-dot-inline is-work"],
  ["a run of a bot", "br-live"],
  ["the log of a bot", "bots-insp-tab-dot is-live"],
  ["a check of the front", "fr-dot is-accent is-live"],
])("shows work with a turning circle: %s", (_, className) => {
  expect(moves(className)).toMatch(/se-spin 1\.1s.*infinite/);
});

it("tells waiting for the owner from work, and the states apart by their shapes", () => {
  expect(moves("dot is-ask")).toMatch(/stAsk.*infinite/);
  expect(moves("dot is-bad")).not.toContain("infinite");
  const shapes = ["working", "background", "waiting", "error", "queued", "finished"].map((s) => treeStatusMeta(s).icon);
  expect(new Set(shapes).size).toBe(shapes.length);
});
