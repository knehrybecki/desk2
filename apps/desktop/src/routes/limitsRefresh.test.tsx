// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelPicker } from "@/components/chat/ModelPicker";
import { api } from "@/lib/api";
import { ManagerPanel } from "./manager";
import { DESK_PLAN, managerWorkflow, parseManagerPlan } from "./managerModel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const windows = (usedPercent: number) => [{ label: "7d" as const, usedPercent, resetsAt: 1_900_000_000 }];
const account = { id: "claude-default", agent: "claude" as const, name: "Domyślne",dir: "/Users/test/.claude", builtin: true, isDefault: true };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(api, "accountsList").mockResolvedValue([account]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = async (node: ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
  await pass(10);
};

it("an open model picker reads the limits again by itself", async () => {
  const usage = vi.spyOn(api, "usage").mockResolvedValue([{ agent: "claude", windows: windows(100) }]);
  const accounts = vi.spyOn(api, "accountsUsage").mockResolvedValue([{ accountId: "claude-default", agent: "claude", windows: windows(100) }]);
  await show(<ModelPicker cwd="/project" account="" onPick={vi.fn()} onAccountChange={vi.fn()} onClose={vi.fn()} />);
  const before = [usage.mock.calls.length, accounts.mock.calls.length];
  await pass(60_000);
  expect([usage.mock.calls.length, accounts.mock.calls.length]).toEqual(before.map((n) => n + 1));
});

it("the limits of the Manager stay fresh once shown, and a failed question keeps them", async () => {
  const accounts = vi.spyOn(api, "accountsUsage").mockResolvedValue([{ accountId: "claude-default", agent: "claude", windows: windows(98) }]);
  const plan = parseManagerPlan(DESK_PLAN);
  plan.tasks = plan.tasks.map((task) => ({ ...task, agent: "claude", accountId: "" }));
  const workflow = managerWorkflow(plan, "manager-test", "/project");
  await show(<ManagerPanel projectPath="/project" workflows={[workflow as never]} accounts={[account]} selectedId="manager-test" select={vi.fn()} graph={vi.fn()} toast={vi.fn()} />);
  await pass(60_000);
  expect(accounts).not.toHaveBeenCalled();
  const button = [...host.querySelectorAll<HTMLButtonElement>(".manager-header button")].at(-1)!;
  await act(async () => button.click());
  expect(host.textContent).toContain("98%");
  accounts.mockResolvedValue([{ accountId: "claude-default", agent: "claude", windows: windows(2) }]);
  await pass(60_000);
  expect(host.textContent).toContain(" 2%");
  expect(host.textContent).not.toContain("98%");
  accounts.mockRejectedValue(new Error("locked"));
  await pass(60_000);
  expect(host.textContent).toContain(" 2%");
});
