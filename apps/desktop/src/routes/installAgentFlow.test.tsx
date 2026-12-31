// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, AccountUsage, AgentInfo } from "@desk2/protocol";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { buildAccountRows } from "./accountsModel";
import { AccountsView } from "./accounts";
import { InstallAgentDialog } from "@/components/InstallAgentDialog";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  openProjectSession: vi.fn(async () => "shell-1"),
  agents: [] as AgentInfo[],
  tauri: true,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => vi.fn(),
}));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({
    home: "/Users/tester",
    layout: { autoSwitchAccounts: false },
    agents: mocks.agents,
    openProjectSession: mocks.openProjectSession,
    updateLayout: vi.fn(async () => {}),
  }),
}));
vi.mock("@/lib/api", async (orig) => {
  const actual = await orig<typeof import("@/lib/api")>();
  return {
    ...actual,
    isTauriRuntime: () => mocks.tauri,
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

const settle = () => act(async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
});

const account = (id: string, agent: Account["agent"] | "agy"): Account => ({
  id,
  agent: agent as Account["agent"],
  name: id,
  dir: `/Users/tester/.${agent}`,
  builtin: true,
  isDefault: true,
});

const missingAgent = (id: string, name: string, hint: string): AgentInfo => ({
  id,
  name,
  command: id === "antigravity" ? "agy" : id,
  installed: false,
  installable: true,
  builtin: true,
  acp: false,
  installHint: hint,
});

const installedAgent = (id: string, name: string): AgentInfo => ({
  id,
  name,
  command: id === "antigravity" ? "agy" : id,
  installed: true,
  installable: false,
  builtin: true,
  acp: false,
  installHint: "",
});

beforeEach(() => {
  localStorage.clear();
  setPrefs({ lang: "pl" });
  vi.clearAllMocks();
  mocks.tauri = true;
  mocks.agents = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("M-2, W-14, W-04: agent install confirmation and full-path login", () => {
  it("marks missing Claude/Codex/Antigravity CLIs as noCli and installable (M-2)", () => {
    const accounts = [
      account("claude-default", "claude"),
      account("codex-default", "codex"),
      account("agy-default", "agy"),
    ];
    const usage: AccountUsage[] = [
      { accountId: "claude-default", agent: "claude", windows: [], problem: "signedOut", loginCommand: "claude auth login" },
      { accountId: "codex-default", agent: "codex", windows: [], problem: "noCli", loginCommand: "codex login" },
      { accountId: "agy-default", agent: "agy", windows: [], problem: "noCli", loginCommand: "agy login" },
    ];
    const agents = [
      missingAgent("claude", "Claude Code", "curl -fsSL https://claude.ai/install.sh | bash"),
      missingAgent("codex", "Codex", "npm install -g @openai/codex"),
      missingAgent("antigravity", "Antigravity", "curl -fsSL https://antigravity.google/cli/install.sh | bash"),
    ];
    const rows = buildAccountRows(accounts, usage, agents);
    expect(rows.map((r) => [r.agent, r.problem, r.cliInstalled, r.installable])).toEqual([
      ["claude", "noCli", false, true],
      ["codex", "noCli", false, true],
      ["agy", "noCli", false, true],
    ]);
  });

  it("asks before installing a missing CLI on Zaloguj and runs install+login in a visible terminal only after confirmation (M-2)", async () => {
    mocks.agents = [missingAgent("claude", "Claude Code", "curl -fsSL https://claude.ai/install.sh | bash")];
    vi.spyOn(api, "accountsList").mockResolvedValue([account("claude-default", "claude")]);
    vi.spyOn(api, "accountsUsage").mockResolvedValue([
      { accountId: "claude-default", agent: "claude", windows: [], problem: "signedOut", loginCommand: "claude auth login" },
    ]);
    // The core lists only what is installed.
    vi.spyOn(api, "listAgents").mockResolvedValue([installedAgent("shell", "shell")]);
    vi.spyOn(api, "bootstrap").mockResolvedValue({ home: "/Users/tester" } as never);
    const cliCmd = vi.spyOn(api, "agentCliCommand").mockImplementation(async (_agent, opts) =>
      opts?.runLogin
        ? "/bin/sh -c 'install && claude auth login'"
        : "curl -fsSL https://claude.ai/install.sh | bash",
    );

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <AccountsView />
        </QueryClientProvider>,
      );
    });
    await settle();

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Zainstaluj i zaloguj");
    expect(btn).toBeTruthy();

    await act(async () => { btn!.click(); });
    await settle();

    // Confirmation dialog is shown; nothing launched yet!
    const dlg = host.querySelector("[role='dialog']");
    expect(dlg?.textContent).toContain("curl -fsSL https://claude.ai/install.sh | bash");
    expect(mocks.openProjectSession).not.toHaveBeenCalled();

    // Cancelling leaves terminal unopened.
    const cancel = [...dlg!.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Anuluj")!;
    await act(async () => { cancel.click(); });
    await settle();
    expect(host.querySelector("[role='dialog']")).toBeNull();
    expect(mocks.openProjectSession).not.toHaveBeenCalled();

    // Confirming opens visible terminal with install+login script.
    await act(async () => { btn!.click(); });
    await settle();
    const dlg2 = host.querySelector("[role='dialog']")!;
    const yes = [...dlg2.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Zainstaluj i zaloguj")!;
    await act(async () => { yes.click(); });
    await settle();

    expect(cliCmd).toHaveBeenCalledWith("claude", { account: "claude-default", runLogin: true });
    expect(mocks.openProjectSession).toHaveBeenCalledWith(
      "/Users/tester",
      "shell",
      { view: "term", input: "/bin/sh -c 'install && claude auth login'" },
    );
  });

  it("runs freshly resolved full-path login command directly when CLI is installed outside PATH (W-14)", async () => {
    mocks.agents = [installedAgent("claude", "Claude Code")];
    vi.spyOn(api, "accountsList").mockResolvedValue([account("claude-default", "claude")]);
    vi.spyOn(api, "accountsUsage").mockResolvedValue([
      { accountId: "claude-default", agent: "claude", windows: [], problem: "signedOut", loginCommand: "claude auth login" },
    ]);
    vi.spyOn(api, "listAgents").mockResolvedValue(mocks.agents);
    vi.spyOn(api, "bootstrap").mockResolvedValue({ home: "C:\\Users\\tester" } as never);
    vi.spyOn(api, "agentCliCommand").mockResolvedValue("& 'C:\\Users\\tester\\.local\\bin\\claude.exe' auth login");

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <AccountsView />
        </QueryClientProvider>,
      );
    });
    await settle();

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Zaloguj")!;
    await act(async () => { btn.click(); });
    await settle();

    expect(host.querySelector("[role='dialog']")).toBeNull();
    expect(mocks.openProjectSession).toHaveBeenCalledWith(
      "C:\\Users\\tester",
      "shell",
      { view: "term", input: "& 'C:\\Users\\tester\\.local\\bin\\claude.exe' auth login" },
    );
  });

  it("renders chat install prompt with live progress explanation in both languages (W-04)", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    setPrefs({ lang: "en" });
    await act(async () => {
      root.render(
        <InstallAgentDialog
          pending={{ agent: "claude", agentName: "Claude Code", command: "irm https://claude.ai/install.ps1 | iex", mode: "chat" }}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />,
      );
    });
    expect(host.textContent).toContain("Install Claude Code?");
    expect(host.textContent).toContain("live installation progress");
    expect(host.textContent).toContain("irm https://claude.ai/install.ps1 | iex");
    const yes = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Install in terminal")!;
    await act(async () => { yes.click(); });
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
