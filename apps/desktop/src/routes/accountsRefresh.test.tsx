// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { AccountsView } from "./accounts";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ layout: {} }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("./ApiBotsPanel", () => ({ ApiBotsPanel: () => null }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const account = { id: "claude-default", agent: "claude" as const, name: "Domyślne", dir: "/Users/test/.claude", builtin: true, isDefault: true };

it("the refresh button asks the providers again and the screen says when it read", async () => {
  vi.spyOn(api, "accountsList").mockResolvedValue([account]);
  const usage = vi.spyOn(api, "accountsUsage").mockResolvedValue([{ accountId: account.id, agent: "claude", windows: [{ label: "5h", usedPercent: 7, resetsAt: 1_900_000_000 }], checkedAt: Math.floor(Date.now() / 1000) }]);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><AccountsView /></QueryClientProvider>));
  await act(() => vi.waitFor(() => expect(host.textContent).toMatch(/Odczyt \d\d:\d\d/)));
  expect(usage.mock.calls).toEqual([[["claude", "codex", "gemini", "agy"]]]);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Odśwież konta i limity"]')!.click());
  await act(() => vi.waitFor(() => expect(usage.mock.calls).toContainEqual([["claude", "codex", "gemini", "agy"], true])));
  await act(async () => root.unmount());
});
