// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, BotRun } from "@desk2/protocol";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { BotInspector, type BotInspectorProps } from "./BotInspector";

let host: HTMLDivElement;
let root: Root;
const HEAD = "claude / opus / low: Wybór ręczny\nTokeny: 1994\n";
const run = (over: Partial<BotRun>): BotRun => ({ id: "run-1", botId: "bot-1", trigger: "manual", startedMs: 1000, endedMs: 2000, status: "ok", summary: "", ...over });
const bot = (mode: Bot["permissions"]["mode"]) =>
  ({ id: "bot-1", createdMs: 0, name: "Próbny", avatar: "bot-blob-blue", prompt: "", agent: "claude", model: "", effort: "", triggers: [{ kind: "manual" }], replies: ["inApp"], permissions: { mode, allowedTools: [] } }) as unknown as Bot;
const show = (item: BotRun, mode: Bot["permissions"]["mode"] = "ask") => act(async () => root.render(
  <BotInspector {...({ bot: bot(mode), runs: [item], memory: "", workspaceDir: "", turns: [], accounts: [], tab: "activity", tr: (s: string) => s, onRunNow: vi.fn() } as unknown as BotInspectorProps)} />,
));
const head = () => host.querySelector<HTMLButtonElement>(".bots-run-head")!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("shows the report of a run formatted, and keeps the model and the tokens above the whole of it", async () => {
  await show(run({ summary: `${HEAD}Wynik: **dobrze**, plik \`a.txt\`.` }));
  expect(host.querySelector(".bots-run-summary strong")?.textContent).toBe("dobrze");
  expect(host.querySelector(".bots-run-summary")!.textContent).not.toContain("Tokeny");
  await act(async () => head().click());
  expect(host.querySelector(".bots-run-full strong")?.textContent).toBe("dobrze");
  expect(host.querySelector(".bots-run-body")!.textContent).toContain("Tokeny: 1994");
  expect(host.textContent).not.toMatch(/\*\*|`/);
});

it("says that permissions were missing instead of OK, and how to give them", async () => {
  const summary = `${HEAD}Brak uprawnień: przeglądarka\nNie udało się **sprawdzić**.`;
  await show(run({ status: "failed", summary }));
  const pill = host.querySelector<HTMLElement>(".bots-run-pill")!;
  expect([pill.textContent, pill.dataset.status]).toEqual(["Brak uprawnień", "failed"]);
  expect(host.textContent).toContain("Zabrakło uprawnień: przeglądarka.");
  expect(host.textContent).toContain("Uprawnienia → Pełny dostęp");
  await show(run({ status: "failed", summary }), "yolo");
  expect(host.textContent).toContain("Ten bot ma już pełny dostęp");
});

it("leaves an error as it is", async () => {
  await show(run({ status: "failed", summary: "exit 1: **boom**" }));
  await act(async () => head().click());
  expect(host.querySelector("pre")?.textContent).toBe("exit 1: **boom**");
  expect(host.querySelector(".bots-run-pill")!.textContent).toBe("Błąd");
});
