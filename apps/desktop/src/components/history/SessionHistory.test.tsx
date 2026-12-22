// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistorySession, Project } from "@desk2/protocol";
import { api } from "@/lib/api";
import { closeHistory, openHistory } from "@/lib/sessionHistory";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({
  resume: vi.fn(),
  toast: vi.fn(),
  desk: { layout: {} as Record<string, unknown>, projects: [] as unknown[], paletteOpen: false },
  threads: [] as unknown[],
}));
vi.mock("@/state/deskContext", () => ({ useDesk: () => fake.desk }));
vi.mock("@/state/chats", () => ({ useChats: () => ({ threads: fake.threads }) }));
vi.mock("@/state/resume", () => ({ useResumeSession: () => fake.resume }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));

import { SessionHistory } from "./SessionHistory";

const project = (path: string, worktreeOf: string | null = null): Project => ({ path, name: path.split("/").pop()!, lastActiveMs: 0, isGit: true, worktreeOf, claudeSessions: 0 });
const session = (id: string, path: string, more: Partial<HistorySession> = {}): HistorySession => ({
  id, agent: "claude", account: "claude-default", path, title: `Sesja ${id}`, last: { mine: false, text: `Koniec ${id}` },
  model: "claude-opus-5-6", branch: "main", messages: null, modifiedMs: Date.now() - 5 * 60_000, tile: null, ...more,
});
const LOOSE = "/support/rozmowa";
const rows = [
  session("a", "/p/crm"),
  session("b", "/p/crm-wt", { agent: "codex", model: "gpt-6.3-astra", last: { mine: true, text: "Dopisz test" } }),
  session("c", LOOSE, { branch: null }),
  session("d", "/p/shop", { tile: "shop-claude-1" }),
];

let root: Root;
let host: HTMLDivElement;
let before: HTMLButtonElement;
let locked = false;
const draw = () => act(async () => root.render(<QueryClientProvider client={client}><SessionHistory locked={locked} /></QueryClientProvider>));
let client: QueryClient;
const panel = () => host.querySelector<HTMLElement>("[role='dialog']");
const field = () => panel()!.querySelector("input")!;
const options = () => [...panel()!.querySelectorAll<HTMLElement>("[role='option']")];
const titles = () => options().map((o) => o.querySelector(".sh-title > .sh-cut")!.textContent);
const picked = () => options().filter((o) => o.getAttribute("aria-selected") === "true").map((o) => o.querySelector(".sh-title > .sh-cut")!.textContent);
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const open = async (path = "", search = "") => {
  await act(async () => openHistory(path, search));
  await vi.waitFor(async () => {
    await settle();
    expect(panel()!.textContent).toContain("Sesje:");
    expect(client.isFetching()).toBe(0);
  });
};
const key = (init: KeyboardEventInit, target: Element = field()) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text);
  field().dispatchEvent(new Event("input", { bubbles: true }));
});
const click = (el: Element, init: MouseEventInit = {}) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })));
const tab = (name: string) => [...panel()!.querySelectorAll<HTMLButtonElement>(".sh-tabs button")].find((b) => b.textContent === name)!;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  vi.spyOn(api, "chatDir").mockResolvedValue(LOOSE);
  vi.spyOn(api, "sessionHistory").mockImplementation(async (count) => rows.map((s, i) => ({ ...s, messages: count ? i + 1 : null })));
  Element.prototype.scrollIntoView = vi.fn();
  fake.desk = { layout: {}, projects: [project("/p/crm"), project("/p/crm-wt", "/p/crm"), project("/p/shop")], paletteOpen: false };
  fake.threads = [];
  fake.resume.mockResolvedValue(undefined);
  locked = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  before = document.createElement("button");
  host = document.createElement("div");
  document.body.append(before, host);
  root = createRoot(host);
  await draw();
});
afterEach(async () => {
  await act(async () => closeHistory());
  await act(async () => root.unmount());
  host.remove();
  before.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("the history of sessions", () => {
  it("shows the conversations of the project the person is in, then the others", async () => {
    await open("/p/crm");
    expect(titles()).toEqual(["Sesja a", "Sesja b"]);
    expect(tab("Projekt").getAttribute("aria-pressed")).toBe("true");
    expect([...panel()!.querySelectorAll(".sh-group")].map((g) => g.textContent)).toEqual(["crm1", "crm / crm-wt1"]);
    await click(tab("Ten folder"));
    expect(titles()).toEqual(["Sesja a"]);
    await click(tab("Wszystkie"));
    expect(titles()).toEqual(["Sesja a", "Sesja b", "Sesja c", "Sesja d"]);
    expect(panel()!.querySelectorAll(".sh-group")[2].textContent).toBe("Rozmowy1");
    expect(panel()!.textContent).toContain("Sesje: 4");
  });

  it("tells who said what last, how long the conversation is and where it was held", async () => {
    await open("/p/crm");
    // The list does not wait for the numbers of messages.
    await vi.waitFor(async () => {
      await settle();
      expect(panel()!.textContent).toContain("1 wiadomość");
    });
    const [first, second] = options().map((o) => o.textContent);
    expect(first).toBe("Sesja aClaude Code: Koniec aClaude Code1 wiadomość5 min temuOpus 5.6main");
    expect(second).toContain("Ty: Dopisz test");
    expect(second).toContain("2 wiadomości");
  });

  it("shows all of them outside a project, without the choice of scope", async () => {
    await open();
    expect(options()).toHaveLength(4);
    expect(panel()!.querySelector(".sh-tabs")).toBeNull();
  });

  it("starts from all when the project has none that match", async () => {
    await open("/p/crm", "shop");
    expect(field().value).toBe("shop");
    expect(titles()).toEqual(["Sesja d"]);
    expect(tab("Wszystkie").getAttribute("aria-pressed")).toBe("true");
    await type("nic takiego");
    expect(panel()!.textContent).toContain("Nic nie pasuje");
    await key({ key: "Enter" });
    expect(fake.resume).not.toHaveBeenCalled();
  });

  it("goes through the list and back to a conversation with the keyboard alone", async () => {
    before.focus();
    await open("/p/crm");
    expect(document.activeElement).toBe(field());
    expect(picked()).toEqual(["Sesja a"]);
    await key({ key: "ArrowDown" });
    expect(picked()).toEqual(["Sesja b"]);
    expect(field().getAttribute("aria-activedescendant")).toBe(options()[1].id);
    await key({ key: "ArrowDown" });
    expect(picked()).toEqual(["Sesja b"]);
    await key({ key: "Enter" });
    expect(fake.resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "b" }), "chat");
    expect(panel()).toBeNull();
    expect(document.activeElement).not.toBe(before);
  });

  it("opens the other view with ⌘, and says so", async () => {
    await open("/p/crm");
    expect(panel()!.querySelector(".sh-foot")!.textContent).toBe("↑↓wybór⏎otwórz w czacie⌘⏎otwórz w terminaluSesje: 2");
    await key({ key: "Enter", metaKey: true });
    expect(fake.resume).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), "term");

    fake.desk.layout = { launchModes: { claude: "cli" } };
    await open("/p/crm");
    await click(options()[0]);
    expect(fake.resume).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), "term");
    await open("/p/crm");
    await click(options()[0], { metaKey: true });
    expect(fake.resume).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), "chat");
  });

  it("has one way to an open conversation and to a loose one", async () => {
    fake.threads = [{ meta: { mirror: false }, chat: { sessionId: "a" } }, { meta: { mirror: true }, chat: { sessionId: "b" } }];
    await open();
    expect(options().map((o) => !!o.querySelector(".sh-live"))).toEqual([true, false, false, true]);
    expect(panel()!.querySelector(".sh-foot")!.textContent).toBe("↑↓wybór⏎przejdź do niejSesje: 4");
    await key({ key: "ArrowDown" });
    await key({ key: "ArrowDown" });
    expect(panel()!.querySelector(".sh-foot")!.textContent).toBe("↑↓wybór⏎otwórzSesje: 4");
    await key({ key: "Enter", metaKey: true });
    expect(fake.resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "c" }), "chat");
  });

  it("stays open and says why a conversation cannot be opened", async () => {
    let fail = (_: Error) => {};
    fake.resume.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    await open("/p/crm");
    await click(options()[1]);
    expect(options()[1].textContent).toContain("Wznawiam rozmowę…");
    await click(options()[0]);
    expect(fake.resume).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error("brak pliku")));
    expect(fake.toast).toHaveBeenCalledWith("Nie udało się: brak pliku");
    expect(options()[1].textContent).not.toContain("Wznawiam");
    await click(options()[0]);
    expect(fake.resume).toHaveBeenCalledTimes(2);
  });

  it("gives the cursor back when it closes without a choice", async () => {
    for (const close of [
      () => key({ key: "Escape" }),
      () => click(host.querySelector(".scrim")!),
      () => click(panel()!.querySelector("[aria-label='Zamknij']")!),
      async () => { fake.desk = { ...fake.desk, paletteOpen: true }; await draw(); },
    ]) {
      before.focus();
      await open("/p/crm");
      expect(document.activeElement).toBe(field());
      await close();
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(before);
    }
  });

  it("never shows over the lock", async () => {
    locked = true;
    await draw();
    await act(async () => openHistory("/p/crm"));
    expect(panel()).toBeNull();
  });

  it("says when the history cannot be read", async () => {
    vi.mocked(api.sessionHistory).mockRejectedValue("brak dostępu");
    await open("/p/crm");
    expect(panel()!.querySelector(".sh-none")!.textContent).toBe("Nie udało się wczytać historii: brak dostępu");
  });
});
