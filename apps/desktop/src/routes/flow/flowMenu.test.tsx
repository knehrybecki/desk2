// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatLauncher } from "@/components/chat/ChatLauncher";
import { translate, type MessageKey } from "@/i18n";
import { api } from "@/lib/api";
import { NativeStartContent } from "../startData";
import { buildStartSnapshot, emptyStartInput } from "../startModel";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/prefs", () => ({
  useT: () => (key: MessageKey, vars?: Record<string, string | number>) => translate("pl", key, vars),
  usePrefs: () => ({ lang: "pl" }),
  getPrefs: () => ({}),
  setPrefs: vi.fn(),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const show = (node: ReactNode) =>
  act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>));
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(api, "usage").mockResolvedValue([]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("the menu says Workflow in both languages", () => {
  for (const lang of ["pl", "en"] as const) {
    expect(translate(lang, "nav.workflow")).toBe("Workflow");
    expect(translate(lang, "act.wf")).toBe("Workflow");
    expect(translate(lang, "start.runWorkflow")).toBe("Workflow");
  }
});

it("the window of a new conversation leads to Workflow", async () => {
  const onWorkflow = vi.fn();
  await show(
    <ChatLauncher path="/p/sklep" initial="claude" agents={[]} accounts={[]} onLaunch={vi.fn()} onClose={vi.fn()} onSettings={vi.fn()} onTerminal={vi.fn()} onWorkflow={onWorkflow} />,
  );
  expect(button("Zadania")).toBeUndefined();
  await act(async () => button("Workflow")!.click());
  expect(onWorkflow).toHaveBeenCalledTimes(1);
});

it("tasks on Start open in place, not on the Workflow screen", async () => {
  const input = emptyStartInput();
  input.tasks = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `t${n}`, title: `Zadanie nr ${n}`, notes: "", status: "todo", createdBy: "codex", projectPath: "/p/sklep", createdMs: 10 - n }));
  await show(<NativeStartContent onNewProject={vi.fn()} snapshot={buildStartSnapshot(input)} />);
  expect(host.textContent).toContain("Zadanie nr 4");
  expect(host.textContent).not.toContain("Zadanie nr 5");
  await act(async () => button("Pokaż wszystkie (6)")!.click());
  expect(host.textContent).toContain("Zadanie nr 6");
  expect(button("Pokaż wszystkie (6)")).toBeUndefined();
});
