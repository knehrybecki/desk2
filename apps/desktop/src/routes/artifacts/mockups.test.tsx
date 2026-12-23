// @vitest-environment happy-dom
import type { Artifact, ArtifactEvent } from "@desk2/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskLockedContext } from "@/components/lockContext";
import { ARTIFACT_NOW, artifactOf, artifactVersion } from "@/lib/artifactFixture";

const mocks = vi.hoisted(() => ({ all: [] as unknown[], changed: new Set<(e: unknown) => void>(), go: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/api", () => ({
  isTauriRuntime: () => true,
  api: {
    artifactList: vi.fn(async () => mocks.all),
    artifactDecide: vi.fn(),
    artifactRestore: vi.fn(),
    onArtifact: vi.fn(async (cb: (e: unknown) => void) => (mocks.changed.add(cb), () => void mocks.changed.delete(cb))),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string, scheme: string) => `${scheme}://localhost/${path}`, invoke: vi.fn() }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: "pl" }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.go }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { closeArtifact, useShowing } from "./artifactData";
import { MockupsView } from "./MockupsView";
import { fewWait, whenSaved } from "./mockupList";

const RUNNING = "desk2.artifact.running";

describe("the words of the list", () => {
  it("counts in Polish", () => {
    expect([1, 2, 4, 5, 11, 12, 14, 21, 22, 24, 25, 112].filter(fewWait)).toEqual([2, 4, 22, 24]);
  });

  it("says the day the way people do", () => {
    const at = (day: number, hour: number, year = 2026) => whenSaved(new Date(year, 11, day, hour, 5).getTime(), "pl", (t) => t, ARTIFACT_NOW);
    expect([at(22, 0), at(21, 23), at(20, 11)]).toEqual(["dziś, 00:05", "wczoraj, 23:05", "20 grudnia, 11:05"]);
    expect(at(20, 11, 2025)).toContain("2025");
  });
});

describe("the screen Makiety", () => {
  let host: HTMLDivElement;
  let root: Root;
  const flush = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const step = async (work: () => void) => {
    await act(async () => work());
    await act(flush);
  };
  const Shown = () => <output>{useShowing().shown?.id}</output>;
  const show = (locked = false) =>
    step(() =>
      root.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <DeskLockedContext.Provider value={locked}>
            <MockupsView />
            <Shown />
          </DeskLockedContext.Provider>
        </QueryClientProvider>,
      ),
    );
  const names = () => [...host.querySelectorAll(".mk-card .section")].map((el) => el.textContent);
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(name))!;
  const click = (name: string) => step(() => button(name).click());
  const choose = (label: string, name: string) =>
    step(() => {
      const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
      select.value = [...select.options].find((o) => o.textContent === name)!.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const status = () => host.querySelector('[role="status"]')!.textContent;
  const say = (a: Artifact) => step(() => mocks.changed.forEach((fn) => fn({ ...a, saved: true } satisfies ArtifactEvent)));

  const make = (id: string, name: string, more: Partial<Artifact> = {}, verdict?: "accepted" | "changes", note = "") =>
    artifactOf([artifactVersion(1, { decision: verdict ? { verdict, note, atMs: ARTIFACT_NOW } : null })], { id, name, ...more });
  const basket = make("koszyk", "Koszyk");
  const list = make("lista", "Lista", {}, "changes", "Większy tekst");
  const panel = make("panel", "Panel", { project: "/p/crm", projectName: "crm" }, "accepted");
  const plan = make("plan", "Plan", { kind: "document", format: "markdown", state: null });

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private seen: (all: { isIntersecting: boolean }[]) => void) {}
        observe() {
          this.seen([{ isIntersecting: true }]);
        }
        disconnect() {}
      },
    );
    vi.clearAllMocks();
    localStorage.clear();
    mocks.changed.clear();
    mocks.all = [basket, list, panel];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => {
      closeArtifact();
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
  });

  it("shows every mockup with its state, version, agent and the owner's note, and says how many wait", async () => {
    await show();
    expect(names()).toEqual(["Koszyk", "Lista", "Panel"]);
    expect(status()).toBe("1 czeka na Twoją ocenę");
    expect(host.querySelectorAll(".mk-card")[1].textContent).toContain("Do poprawy");
    expect(host.querySelector(".mk-said")!.textContent).toBe("Większy tekst");
    expect(host.querySelector(".mk-meta")!.textContent).toContain("sklep · wersja 1 · ");
    // Nothing else is there to choose from.
    expect(host.querySelector('select[aria-label="Rodzaj"]')).toBeNull();
  });

  it("filters by state and project, and remembers it on the way back", async () => {
    await show();
    await click("Do poprawy");
    expect(names()).toEqual(["Lista"]);
    await choose("Projekt", "crm");
    expect(host.textContent).toContain("Żadna makieta nie pasuje do tych filtrów.");
    // The counts are of the chosen project; the line under the title of all of them.
    expect(button("Zaakceptowane").textContent).toBe("Zaakceptowane1");
    expect(status()).toBe("1 czeka na Twoją ocenę");
    await step(() => root.render(null));
    await show();
    expect(button("Do poprawy").getAttribute("aria-pressed")).toBe("true");
    await click("Wszystkie");
    expect(names()).toEqual(["Panel"]);
    await choose("Projekt", "Wszystkie projekty");
    expect(names()).toHaveLength(3);
  });

  it("finds documents and other artifacts, which have no state", async () => {
    mocks.all = [basket, plan];
    await show();
    expect(names()).toEqual(["Koszyk"]);
    await choose("Rodzaj", "Dokumenty");
    expect(names()).toEqual(["Plan"]);
    expect(host.querySelector('[role="group"][aria-label="Stan"]')).toBeNull();
    await click("Plan");
    expect(host.querySelector("output")!.textContent).toBe("plan");
    await choose("Rodzaj", "Makiety");
  });

  it("says how to get the first mockup, and shows it when it comes", async () => {
    mocks.all = [];
    await show();
    expect(host.textContent).toContain("Nie ma jeszcze żadnej makiety");
    expect(host.querySelector(".mk-filters")).toBeNull();
    await say(basket);
    expect(names()).toEqual(["Koszyk"]);
  });

  it("shows nothing while Desk is locked", async () => {
    await show(true);
    expect(host.querySelector(".mk")).toBeNull();
  });

  it("the pictures start two at a time, shut in, and one that took Desk down stays without scripts", async () => {
    localStorage.setItem(RUNNING, "lista/1");
    await show();
    const frames = () => [...host.querySelectorAll<HTMLIFrameElement>(".art-thumb iframe")].map((f) => [f.getAttribute("src"), f.getAttribute("sandbox")]);
    expect(frames()).toEqual([
      ["deskartifact://localhost/koszyk/1/thumb", "allow-scripts"],
      ["deskartifact://localhost/lista/1/still", ""],
      ["deskartifact://localhost/panel/1/thumb", "allow-scripts"],
    ]);
    expect(localStorage.getItem(RUNNING)).toBe("lista/1\nkoszyk/1\npanel/1");
    // Left before they have loaded: that is no crash.
    await step(() => root.render(null));
    expect(localStorage.getItem(RUNNING)).toBe("lista/1");
    mocks.all = [basket, make("a", "A"), make("b", "B")];
    await show();
    expect(frames()).toHaveLength(2);
    const done = (id: string) => step(() => host.querySelector<HTMLIFrameElement>(`iframe[src*="/${id}/"]`)!.dispatchEvent(new Event("load")));
    await done("koszyk");
    await act(async () => void (await new Promise((r) => setTimeout(r, 350))));
    expect(frames()).toHaveLength(3);
  });
});
