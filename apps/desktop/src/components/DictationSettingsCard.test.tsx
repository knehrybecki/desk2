// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ agents: [], updateLayout: vi.fn() }) }));

import { DictationSettingsCard } from "./DictationSettingsCard";
import {
  computeBudgetSummary,
  consumeDictatedEdit,
  rememberDictatedField,
  type WordEntry,
} from "@/lib/dictationWords";

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerHeight", 700);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([[640, "bottom"], [200, "top"]])("opens the list of engines where there is room, with the button at %i px", async (top, side) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(600, top, 230, 32));
  await act(async () => root.render(<DictationSettingsCard />));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click());
  const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(list.style.getPropertyValue(side)).toContain("100%");
  expect(list.style.getPropertyValue(side === "top" ? "bottom" : "top")).toBe("");
});

it("prioritizes manual entries over learned entries in the 64-hint TinyASR budget", () => {
  const entries: WordEntry[] = [];
  for (let i = 0; i < 40; i++) {
    entries.push({
      id: `l${i}`,
      heard: "",
      word: `Learned${i}`,
      source: "learned",
      caseFamily: false,
      hits: 50,
      lastUsedAt: 999,
      createdAt: 1,
    });
  }
  for (let i = 0; i < 30; i++) {
    entries.push({
      id: `m${i}`,
      heard: "",
      word: `Manual${i}`,
      source: "manual",
      caseFamily: false,
      hits: 1,
      lastUsedAt: 10 + i,
      createdAt: 1,
    });
  }
  const summary = computeBudgetSummary(entries);
  expect(summary.total).toBe(70);
  expect(summary.overflow).toBe(6);
  expect(summary.manualInBudget).toBe(30);
  expect(summary.learnedInBudget).toBe(34);
  expect(summary.deskSlots).toBe(0);
  expect(summary.rankById.get("m29")).toBe(1);
});

it("tracks dictated edits once and skips password fields", () => {
  const ta = document.createElement("textarea");
  ta.value = "Faktura dla makarowski.";
  rememberDictatedField(ta, "Faktura dla makarowski.");
  ta.value = "Faktura dla Makarowski.";
  expect(consumeDictatedEdit(ta)).toEqual({
    dictated: "Faktura dla makarowski.",
    edited: "Faktura dla Makarowski.",
  });
  expect(consumeDictatedEdit(ta)).toBeNull();

  const pw = document.createElement("input");
  pw.type = "password";
  pw.value = "secret1";
  rememberDictatedField(pw, "secret1");
  pw.value = "secret2";
  expect(consumeDictatedEdit(pw)).toBeNull();
});
