// @vitest-environment happy-dom
// Options on a real router: the section a link opens, and the shortcut of the bar over the system.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { Layout } from "@desk2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { SETTING_ROWS } from "@/lib/settingsIndex";
import { SettingsView } from "./settings";

const desk = vi.hoisted(() => ({ layout: null as unknown as Layout, updateLayout: vi.fn(async (_patch: object) => {}) }));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({ ...desk, projects: [], sessions: [], hiddenSessions: [], agents: [], version: "2.0.0", isDev: true, supportDir: "/tmp", tmuxSocket: "" }),
}));
vi.mock("@/state/gestures", () => ({ useGestures: () => ({ enabled: false, setEnabled: () => {} }) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));

let root: Root;
let host: HTMLDivElement;
const platform = (name: string) => Object.defineProperty(navigator, "platform", { value: name, configurable: true });
const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

async function open(address: string) {
  const rootRoute = createRootRoute();
  const options = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsView });
  const router = createRouter({ routeTree: rootRoute.addChildren([options]), history: createMemoryHistory({ initialEntries: [address] }) });
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><RouterProvider router={router as never} /></QueryClientProvider>,
  ));
  await wait();
  return {
    go: async (search: { tab?: string; row?: string }) => {
      await act(async () => router.navigate({ to: "/settings", search } as never));
      await wait();
    },
  };
}
const section = () => host.querySelector('.opt-rail [aria-pressed="true"]')?.textContent;
const choose = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
const row = (name: string) => [...host.querySelectorAll("tr")].find((r) => r.textContent?.startsWith(name));
/** Records new keys for the function in this row, which goes on waiting for them after keys that it refused. */
const press = async (name: string, event: KeyboardEventInit) => {
  const keys = row(name)!.querySelector<HTMLButtonElement>(".opt-combo")!;
  if (keys.textContent !== "naciśnij…") await act(async () => keys.click());
  await act(async () => void keys.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...event })));
  await wait();
};
const resetButton = (name: string) => row(name)!.querySelector<HTMLButtonElement>(".icon-btn")!;
const restore = async (name: string) => {
  await act(async () => resetButton(name).click());
  await wait();
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.restoreAllMocks();
  toast.mockReset();
  desk.updateLayout.mockReset().mockResolvedValue(undefined);
  desk.layout = { ...(await api.bootstrap()).layout, keys: {} };
  platform("MacIntel");
  setPrefs({ lang: "pl" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("Options", () => {
  it("open at the section that a link names, also when they are open already", async () => {
    await open("/settings");
    expect(section()).toBe("Ogólne");
    await act(async () => root.unmount());
    root = createRoot(host);
    const { go } = await open("/settings?tab=browser");
    expect(section()).toBe("Przeglądarka i komputer");
    await choose("Agenci");
    expect(section()).toBe("Agenci");
    // The bar's "Włącz w Ustawieniach" for the second time.
    await go({ tab: "browser" });
    expect(section()).toBe("Przeglądarka i komputer");
    await go({ tab: "shortcuts" });
    expect(section()).toBe("Skróty");
    // ⌘O leaves the person where they are.
    await go({});
    expect(section()).toBe("Skróty");
  });

  it("find the browser and computer section by what is in it, in both languages", async () => {
    await open("/settings");
    const box = host.querySelector<HTMLInputElement>(".opt-search")!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const words of ["komputer", "logowania", "dostępność", "nagrywanie ekranu", "ekran na żywo", "screen recording"]) {
      await act(async () => { set.call(box, words); box.dispatchEvent(new Event("input", { bubbles: true })); });
      expect(host.querySelector(".opt-found")!.textContent, words).toContain("Przeglądarka i komputer");
    }
  });

  it("jump from the search to the setting itself, and from a link too", async () => {
    const { go } = await open("/settings");
    const box = host.querySelector<HTMLInputElement>(".opt-search")!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    // Without the Polish marks as well.
    await act(async () => { set.call(box, "wysuwa z gory"); box.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => host.querySelector<HTMLButtonElement>(".opt-hit")!.click());
    expect(section()).toBe("Wysuwane okno");
    expect(box.value).toBe("");
    expect(host.querySelector("[data-hi]")!.textContent).toContain("wysuwa Desk z góry ekranu");
    expect(document.activeElement).toBe(host.querySelector("[data-hi]"));
    await go({ tab: "general", row: "tmux" });
    expect(section()).toBe("Ogólne");
    expect(host.querySelector("[data-hi]")!.textContent).toContain("Menu tmuxa pod prawym klikiem");
  });

  it("find only settings that are really on their sections", async () => {
    const { go } = await open("/settings");
    const lost: string[] = [];
    for (const { id, tab } of SETTING_ROWS) {
      await go({ tab, row: id });
      if (!host.querySelector("[data-hi]")) lost.push(`${tab}/${id}`);
    }
    // These show only when the core sees compilers, the person at the computer or a shared disk.
    expect(lost).toEqual(["smooth/builds", "smooth/you-first", "smooth/shared-build"]);
  });

  it("new keys call the bar first and are saved then; keys that cannot do it change nothing", async () => {
    const apply = vi.spyOn(api, "freefallShortcut");
    await open("/settings?tab=shortcuts");
    expect(row("Pasek Desk")!.textContent).toContain("⌥⇧Spacja");
    apply.mockRejectedValueOnce("Skrót jest już używany w Desk");
    await press("Pasek Desk", { metaKey: true, altKey: true, key: "∆", code: "KeyJ" });
    expect(apply).toHaveBeenLastCalledWith({ freefall: "⌘⌥J" });
    expect(row("Pasek Desk")!.textContent).toContain("Skrót jest już używany w Desk");
    expect(toast).toHaveBeenCalledWith("Skrót jest już używany w Desk");
    expect(desk.updateLayout).not.toHaveBeenCalled();
    apply.mockResolvedValue(undefined);
    // With Option, a Mac types a space that does not break the line.
    await press("Pasek Desk", { altKey: true, key: "\u00a0", code: "Space" });
    expect(apply).toHaveBeenLastCalledWith({ freefall: "⌥Spacja" });
    expect(desk.updateLayout).toHaveBeenCalledWith({ keys: { freefall: "⌥Spacja" } });
  });

  it("do not take a letter away from every other application", async () => {
    const calls = [vi.spyOn(api, "freefallShortcut"), vi.spyOn(api, "dropdownApply")].map((spy) => spy.mockResolvedValue(undefined as never));
    await open("/settings?tab=shortcuts");
    for (const name of ["Pasek Desk", "Dropdown"]) {
      for (const letter of [{ key: "a", code: "KeyA" }, { key: "A", code: "KeyA", shiftKey: true }]) {
        await press(name, letter);
        expect(row(name)!.textContent).toContain("Ten skrót działa w każdej aplikacji: dodaj klawisz ⌘, Ctrl lub Alt (⌥).");
      }
    }
    calls.forEach((call) => expect(call).not.toHaveBeenCalled());
    expect(desk.updateLayout).not.toHaveBeenCalled();
    // Nobody writes with these.
    await press("Pasek Desk", { key: "F6", code: "F6" });
    expect(desk.updateLayout).toHaveBeenLastCalledWith({ keys: { freefall: "F6" } });
    await press("Dropdown", { ctrlKey: true, key: "a", code: "KeyA" });
    expect(desk.updateLayout).toHaveBeenLastCalledWith({ keys: { dropdown: "Ctrl+A" } });
  });

  it("keys that could not be saved do not call the bar either", async () => {
    const apply = vi.spyOn(api, "freefallShortcut").mockResolvedValue(undefined);
    desk.layout = { ...desk.layout, keys: { freefall: "⌘⌥J" } };
    desk.updateLayout.mockRejectedValueOnce("Dysk jest pełny");
    await open("/settings?tab=shortcuts");
    await restore("Pasek Desk");
    expect(apply.mock.calls).toEqual([[{}], [{ freefall: "⌘⌥J" }]]);
    expect(toast).toHaveBeenCalledWith("Dysk jest pełny");
  });

  it("bring the first keys back with one button, which is off while they are there", async () => {
    vi.spyOn(api, "freefallShortcut").mockResolvedValue(undefined);
    desk.layout = { ...desk.layout, keys: { freefall: "⌘⌥J", dropdown: "⌘⌥K" } };
    await open("/settings?tab=shortcuts");
    expect(resetButton("Pasek Desk")).toMatchObject({ disabled: false, title: "Przywróć Pasek Desk · ⌥⇧Spacja" });
    await restore("Pasek Desk");
    expect(desk.updateLayout).toHaveBeenCalledWith({ keys: { dropdown: "⌘⌥K" } });
    await act(async () => root.unmount());
    root = createRoot(host);
    desk.layout = { ...desk.layout, keys: {} };
    await open("/settings?tab=shortcuts");
    expect(resetButton("Pasek Desk").disabled).toBe(true);
  });

  it("say why a VPN configuration was not saved, and keep what was pasted", async () => {
    const save = vi.spyOn(api, "setPromptAiVpn").mockRejectedValueOnce("brak PrivateKey w [Interface]").mockResolvedValueOnce("vpn.example.com:51820");
    await open("/settings");
    const field = host.querySelector<HTMLTextAreaElement>('textarea[placeholder="Wklej zawartość pliku .conf"]')!;
    const said = () => host.querySelector('.opt-panel [role="alert"]')?.textContent;
    await choose("Zapisz VPN");
    expect(said()).toBe("Najpierw wklej konfigurację tunelu (.conf).");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "zwykły tekst");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await choose("Zapisz VPN");
    await wait();
    expect(said()).toBe("Nie zapisano VPN: brak PrivateKey w [Interface]. Wklej całą zawartość pliku .conf.");
    expect(field.value).toBe("zwykły tekst");
    await choose("Zapisz VPN");
    await wait();
    expect(save).toHaveBeenCalledTimes(2);
    expect(said()).toBeUndefined();
    expect(host.textContent).toContain("vpn.example.com:51820");
    expect(field.value).toBe("");
  });

  it("name the space bar in the language of Desk", async () => {
    setPrefs({ lang: "en" });
    await open("/settings?tab=shortcuts");
    expect(row("Desk bar")!.textContent).toContain("⌥⇧Space");
    expect(row("Desk bar")!.innerHTML).not.toContain("Spacja");
  });

  it("offers keys for the bar on Windows and Linux with Alt+Shift+Spacja", async () => {
    platform("Win32");
    await open("/settings?tab=shortcuts");
    expect(row("Dropdown")).toBeDefined();
    expect(row("Pasek Desk")!.textContent).toContain("Alt+Shift+Spacja");
  });

  it("offers Auto (default), ChatGPT via Codex, and platform-aware local voice with status and consent", async () => {
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue({
      choice: "auto",
      consent: "",
      effective: "local",
      reason: "waiting_consent",
      needsConsent: true,
      codexReady: true,
    });
    await open("/settings?tab=chat");
    const group = host.querySelector('[aria-label="Kto słucha i mówi"]');
    expect(group).not.toBeNull();
    const buttons = [...group!.querySelectorAll("button")];
    expect(buttons.map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["Automatycznie", "true"],
      ["ChatGPT przez Codexa", "false"],
      ["Na tym Macu (TinyASR i ZONOS3-Mini)", "false"],
    ]);
    expect(host.textContent).toContain("Dźwięk rozmowy idzie do OpenAI i zużywa limit Codexa.");
    expect(host.querySelector("[data-call-voice-status]")?.textContent).toContain("czeka na zgodę");

    // Manual pick of ChatGPT via Codex with visible OpenAI notice counts as consent.
    await act(async () => buttons[1].click());
    expect(desk.updateLayout).toHaveBeenCalledWith({ callVoice: "codex", callVoiceConsent: "allow" });

    // When consent is granted, settings show an explicit "Cofnij zgodę" button and picking local revokes consent.
    await act(async () => root.unmount());
    root = createRoot(host);
    desk.updateLayout.mockClear();
    desk.layout = { ...desk.layout, callVoice: "auto", callVoiceConsent: "allow" };
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue({
      choice: "auto",
      consent: "allow",
      effective: "codex",
      reason: "codex_active",
      needsConsent: false,
      codexReady: true,
    });
    await open("/settings?tab=chat");
    const revokeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Cofnij zgodę");
    expect(revokeBtn).toBeDefined();
    await act(async () => revokeBtn!.click());
    expect(desk.updateLayout).toHaveBeenCalledWith({ callVoice: "auto", callVoiceConsent: "" });

    desk.updateLayout.mockClear();
    const autoButtons = [...host.querySelector('[aria-label="Kto słucha i mówi"]')!.querySelectorAll("button")];
    await act(async () => autoButtons[2].click());
    expect(desk.updateLayout).toHaveBeenCalledWith({ callVoice: "local", callVoiceConsent: "" });

    // On Windows/Linux, local label omits "Mac" and non-OpenAI endpoint explains fallback in one sentence.
    await act(async () => root.unmount());
    root = createRoot(host);
    platform("Win32");
    desk.layout = { ...desk.layout, callVoice: "auto", callVoiceConsent: "" };
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue({
      choice: "auto",
      consent: "",
      effective: "local",
      reason: "custom_endpoint",
      needsConsent: false,
      codexReady: false,
    });
    await open("/settings?tab=chat");
    const winButtons = [...host.querySelector('[aria-label="Kto słucha i mówi"]')!.querySelectorAll("button")];
    expect(winButtons[2].textContent).toBe("Na tym komputerze (TinyASR i ZONOS3-Mini)");
    expect(winButtons[2].textContent).not.toContain("Mac");
    expect(host.querySelector("[data-call-voice-status]")?.textContent).toContain("spoza OpenAI");
    expect([...host.querySelectorAll("button")].find((b) => b.textContent === "Cofnij zgodę")).toBeUndefined();
  });

  it("shows one-line local call stage timings summary next to call voice settings when samples exist", async () => {
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue({
      choice: "auto",
      consent: "allow",
      effective: "codex",
      reason: "codex_active",
      needsConsent: false,
      codexReady: true,
    });
    vi.spyOn(api, "callVoiceTimings").mockResolvedValue([
      { ts: 1, route: "whisper", agent: "claude", model: "sonnet", sttMs: 400, agentMs: 1300, ttsMs: 400, totalMs: 2100 },
      { ts: 2, route: "whisper", agent: "claude", model: "sonnet", sttMs: 420, agentMs: 1280, ttsMs: 390, totalMs: 2090 },
      { ts: 1_700_000_000, route: "codex", agent: "claude", model: "sonnet", totalMs: 215, kind: "barge_in" },
    ]);
    await open("/settings?tab=chat");
    const timingsText = host.querySelector("[data-call-voice-timings]")?.textContent ?? "";
    expect(timingsText).toContain("Zwykle 2,1 s: rozpoznanie 0,4, agent 1,3, głos 0,4");
    expect(timingsText).toMatch(/Wejście w słowo \d{2}:\d{2}:\d{2}: ucichło po 215 ms/);
  });

  it("does not show the removed code checks setting in Opcje → Agenci or match 'dowód'/'proof' in options search", async () => {
    await open("/settings?tab=agents");
    expect(host.querySelector('[aria-label="Sprawdzanie kodu po pracy agenta"]')).toBeNull();
    expect(host.textContent).not.toContain("Sprawdzanie kodu po pracy agenta");

    const search = host.querySelector<HTMLInputElement>(".opt-search")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const q of ["dowód", "proof"]) {
      await act(async () => {
        setValue.call(search, q);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(host.querySelector(".opt-found")!.textContent).not.toContain("Agenci");
    }
  });

  it("opens Feature catalog from search or link, filters by newest version, and runs a safe sandbox preview", async () => {
    const { go } = await open("/settings");
    const box = host.querySelector<HTMLInputElement>(".opt-search")!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { set.call(box, "spis funkcji"); box.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(host.querySelector(".opt-found")!.textContent).toContain("Spis funkcji");

    await go({ tab: "features", filter: "new" } as never);
    expect(section()).toBe("Spis funkcji");
    expect(host.querySelector("h1")?.textContent).toBe("Spis funkcji");
    expect(host.querySelector('[data-feature="dictation-user-words"]')).not.toBeNull();

    await go({ tab: "features" } as never);
    const tryBtn = host.querySelector<HTMLButtonElement>('[data-feature="chat-secrets"] button')!;
    await act(async () => tryBtn.click());
    expect(host.querySelector(".fc-drawer")).not.toBeNull();
    expect(host.querySelector(".fc-drawer")?.textContent).toContain("Bezpieczna piaskownica");
  });
});
