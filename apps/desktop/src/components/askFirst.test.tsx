// @vitest-environment happy-dom
// What cannot be taken back waits for a yes, and a no does nothing.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentInfo } from "@desk2/protocol";
import { ChatLauncher } from "@/components/chat/ChatLauncher";
import { api } from "@/lib/api";
import { RemoteView } from "@/routes/remote";
import { NativeRemoteView } from "@/routes/remoteNative";
import { remoteNative } from "@/routes/remoteNativeApi";
import { ServeHosts } from "@/routes/remoteServe";
import { serveApi } from "@/routes/serveApi";

const { invoke, runtime } = vi.hoisted(() => ({ invoke: vi.fn(), runtime: { tauri: true } }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<object>()), isTauriRuntime: () => runtime.tauri }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
vi.mock("@/state/prefs", async (original) => ({ ...(await original<object>()), usePrefs: () => ({ lang: "pl" }) }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ locked: true, sessions: [], openProjectSession: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

let root: Root;
let host: HTMLDivElement;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
const show = async (node: ReactNode) => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>));
  await settle();
};
const dialog = () => host.querySelector<HTMLElement>('[role="alertdialog"]');
const press = async (name: string, inside: ParentNode = host) => {
  const button = [...inside.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  if (!button) throw new Error(`no button ${name}`);
  await act(async () => button.click());
  await settle();
};
const escape = () => act(async () => void dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));

/** Asks, takes a no in both ways, and then a yes. */
async function asksFirst(open: string, yes: string, action: { mock: { calls: unknown[][] } }) {
  await press(open);
  expect(dialog()).not.toBeNull();
  expect(action.mock.calls).toEqual([]);
  await press("Anuluj", dialog()!);
  expect(dialog()).toBeNull();
  await press(open);
  await escape();
  expect(dialog()).toBeNull();
  await settle();
  expect(action.mock.calls).toEqual([]);
  await press(open);
  await press(yes, dialog()!);
  expect(dialog()).toBeNull();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  runtime.tauri = true;
  invoke.mockReset().mockResolvedValue(null);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("removes a server only after a yes, and its sessions only when that is ticked", async () => {
  vi.spyOn(serveApi, "hosts").mockResolvedValue([{ alias: "s1", user: "jan", host: "serwer", port: 22, fingerprint: "SHA256:x", version: "1" }]);
  const remove = vi.spyOn(serveApi, "remove").mockResolvedValue([]);
  await show(<ServeHosts />);
  await asksFirst("Usuń", "Tak, usuń", remove);
  expect(remove.mock.calls).toEqual([["s1", false]]);

  const kill = () => dialog()!.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  await press("Usuń");
  await act(async () => kill().click());
  await press("Anuluj", dialog()!);
  await press("Usuń");
  expect(kill().checked).toBe(false);
  await act(async () => kill().click());
  await press("Tak, usuń", dialog()!);
  expect(remove.mock.calls.slice(1)).toEqual([["s1", true]]);
});

it("disconnects a phone and forgets a host only after a yes", async () => {
  vi.spyOn(serveApi, "hosts").mockResolvedValue([]);
  vi.spyOn(api, "remoteDevices").mockResolvedValue([{ nodeId: "n1", name: "Telefon" }] as never);
  vi.spyOn(api, "serversLoad").mockResolvedValue({ hosts: [{ alias: "biuro", hostName: "10.0.0.2", port: 22 }] } as never);
  const revoke = vi.spyOn(api, "remoteRevoke").mockResolvedValue(true);
  const forget = vi.spyOn(remoteNative, "removeHost").mockResolvedValue({ hosts: [] } as never);
  await show(<NativeRemoteView />);
  await asksFirst("Odłącz", "Tak, odłącz", revoke);
  expect(revoke.mock.calls).toEqual([["n1"]]);
  await asksFirst("Usuń z listy", "Tak, usuń", forget);
  expect(forget.mock.calls).toEqual([["biuro"]]);
});

it("runs the installer of a CLI only after a yes, and a no leaves the window open", async () => {
  vi.spyOn(api, "usage").mockResolvedValue([]);
  const open = vi.spyOn(api, "openSession").mockResolvedValue("sh-1");
  const type = vi.spyOn(api, "typeIntoSession").mockResolvedValue(undefined as never);
  invoke.mockImplementation(async (command: string) => (command === "agent_cli_command" ? "npm i -g codex" : null));
  const onClose = vi.fn();
  const agents = [{ id: "codex", name: "Codex", command: "codex", installed: true, builtin: true }] as AgentInfo[];
  await show(<ChatLauncher path="/p" initial="codex" agents={agents} accounts={[]} onLaunch={vi.fn()} onClose={onClose} onSettings={vi.fn()} onTerminal={vi.fn()} onWorkflow={vi.fn()} />);
  await press("Zaktualizuj CLI");
  expect(dialog()!.textContent).toContain("npm i -g codex");
  await press("Anuluj", dialog()!);
  await asksFirst("Zaktualizuj CLI", "Uruchom", open);
  expect(open).toHaveBeenCalledOnce();
  expect(type.mock.calls).toEqual([["sh-1", "npm i -g codex"]]);
  expect(onClose).not.toHaveBeenCalled();
});

it("sets an own relay only with an address and a yes", async () => {
  runtime.tauri = false;
  const save = vi.spyOn(api, "setRemoteSettings").mockResolvedValue(undefined);
  await show(<RemoteView />);
  const toggle = async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Własny przekaźnik iroh"]')!.click());
    await settle();
  };
  await toggle();
  expect([...dialog()!.querySelectorAll("button")].find((b) => b.textContent === "Zapisz")!.disabled).toBe(true);
  await press("Anuluj", dialog()!);
  expect(dialog()).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

// In Tauri `window.confirm` gives a promise, which is always true, and the others are blocked or missing.
it("uses no dialogs of the browser anywhere", () => {
  const files = import.meta.glob<string>(["/src/**/*.{ts,tsx,html}", "!/src/**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true });
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  const calls = /\b(?:window|globalThis|self)\s*(?:\?\.|\.)\s*(?:confirm|alert|prompt)\b|(?<![\w.$]|function )(?:confirm|alert|prompt)\(/;
  expect(["if (!window.confirm(x)) return;", "confirm('x')", "globalThis.alert(1)"].every((c) => calls.test(c))).toBe(true);
  expect(Object.keys(files).length).toBeGreaterThan(200);
  expect(Object.entries(files).filter(([, text]) => calls.test(code(text))).map(([name]) => name)).toEqual([]);
});
