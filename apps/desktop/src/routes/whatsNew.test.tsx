// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const desk = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const nav = vi.hoisted(() => ({ go: vi.fn() }));
const updateLayout = vi.fn(async (_patch: { lastSeenVersion: string }) => {});
vi.mock("@/state/deskContext", () => ({ useDesk: () => desk.value }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => nav.go }));
vi.mock("@/lib/runtime", () => ({ isBrowserPreview: () => false }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<object>()),
  api: { changelogText: async () => (await import("../../../../CHANGELOG.md?raw")).default },
}));

let root: Root;
let host: HTMLDivElement;
const flush = () => act(async () => { await vi.dynamicImportSettled(); await new Promise((r) => setTimeout(r, 0)); });
/** A new start of Desk: the screen forgets what it knew about the last reading. */
const start = async (lastSeenVersion: string, version = "2.0.14") => {
  vi.resetModules();
  desk.value = { layout: { lastSeenVersion }, version, updateLayout };
  await show();
};
const show = async () => {
  const { setPrefs } = await import("@/state/prefs");
  setPrefs({ lang: "pl" });
  const { WhatsNewView } = await import("./whatsNew");
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><WhatsNewView /></QueryClientProvider>));
  // The texts come by dynamic imports, which a busy computer brings later than in one tick.
  await vi.waitFor(async () => { await flush(); expect(host.querySelector(".wn-panel")).not.toBeNull(); }, 5000);
  await flush();
};
const text = () => host.querySelector(".wn-panel")!.textContent;
const h1 = () => host.querySelector("h1")!.textContent;
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent)!.startsWith(name))!;
const click = async (name: string) => { await act(async () => button(name).click()); await flush(); };

// The first import of the screen brings half of Desk with it. On a busy computer that alone took longer than a test may,
// and the test that was cut off went on drawing under the next ones. So it is loaded here, with time of its own.
beforeAll(async () => {
  const { DESCRIBED, loadNotes } = await import("@/lib/whatsNew");
  await Promise.all([import("./whatsNew"), import("../../../../CHANGELOG.md?raw"), ...DESCRIBED.map((v) => loadNotes(v))]);
}, 60_000);
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("What's new", () => {
  it("mixes the best news of the versions that were not read, folds the rest and marks them read", async () => {
    await start("2.0.12");
    expect(h1()).toBe("Nowe dla Ciebie");
    expect(text()).toContain("Od ostatniego czytania doszły dwie wersje: 2.0.14 i 2.0.13.");
    const top = [...host.querySelectorAll(".wn-panel .page > .wn-list > li")];
    expect(top).toHaveLength(5);
    expect(top.slice(0, 2).map((li) => li.querySelector(".wn-version")!.textContent)).toEqual(["2.0.14", "2.0.13"]);
    expect([...host.querySelectorAll(".wn-name")].map((n) => n.textContent)).toEqual(["Pozostałe nowości", "Szybciej i lżej", "Telefon", "Poprawki"]);
    expect(host.querySelector("details[open]")).toBeNull();
    expect(host.querySelectorAll('[aria-label="nieprzeczytana"]')).toHaveLength(2);
    expect(updateLayout.mock.calls).toEqual([[{ lastSeenVersion: "2.0.14" }]]);
  });

  it("still has the news after „Pokaż” and back, but not after the next start", async () => {
    await start("2.0.13");
    expect(text()).toContain("Co zmieniło się w wersji 2.0.14.");
    expect(host.querySelector(".wn-version")).toBeNull();
    await click("Pokaż: Rano jedna strona");
    expect(nav.go).toHaveBeenCalledWith({ to: "/" });
    desk.value = { ...desk.value, layout: { lastSeenVersion: "2.0.14" } };
    await act(async () => root.render(null));
    await show();
    expect(h1()).toBe("Nowe dla Ciebie");
    await act(async () => root.render(null));
    await start("2.0.14");
    expect(h1()).toBe("Nic nowego");
    expect(updateLayout).toHaveBeenCalledTimes(1);
    await click("Ustawienia aktualizacji →");
    expect(nav.go).toHaveBeenLastCalledWith({ to: "/settings", search: { tab: "updates" } });
    await click("Zobacz pełny spis funkcji →");
    expect(nav.go).toHaveBeenLastCalledWith({ to: "/settings", search: { tab: "features", filter: "new" } });
    await click("Zobacz nowości z 2.0.14");
    expect(h1()).toBe("Desk 2.0.14");
  });

  it("opens any version, says when one has no description, and keeps the technical list one step away", async () => {
    await start("2.0.14");
    await click("2.0.10");
    expect(h1()).toBe("Desk 2.0.10");
    expect(document.activeElement).toBe(host.querySelector("h1"));
    expect(text()).toContain("Ta wersja nie ma krótkiego opisu.");
    await click("Pełna lista techniczna");
    expect(host.querySelector('.wn-technical[lang="en"] li')).toBeTruthy();
    expect(host.querySelector('[aria-current="page"]')!.textContent).toContain("2.0.10");
    await click("Wróć do opisu");
    expect(text()).toContain("Ta wersja nie ma krótkiego opisu.");
    await click("2.0.12");
    expect(text()).not.toContain("Ta wersja nie ma krótkiego opisu.");
    expect(host.querySelectorAll(".wn-item").length).toBeGreaterThan(3);
  });

  it("never shows what this Desk does not have yet, and says when the reading was not saved", async () => {
    updateLayout.mockRejectedValueOnce(new Error("disk full"));
    await start("2.0.11", "2.0.12");
    expect(text()).toContain("Co zmieniło się w wersji 2.0.12.");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("disk full");
    expect(updateLayout).toHaveBeenCalledTimes(1);
  });
});
