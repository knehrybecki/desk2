// @vitest-environment happy-dom
import type { Artifact, ArtifactEvent } from "@desk2/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskLockedContext } from "@/components/lockContext";
import { ARTIFACT_NOW, artifactOf, artifactVersion } from "@/lib/artifactFixture";

const mocks = vi.hoisted(() => ({ all: [] as unknown[], changed: new Set<(e: unknown) => void>(), go: vi.fn(), toast: vi.fn(), desk: { projects: [] as unknown[], sessions: [] as unknown[], activeSlug: null as string | null } }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => mocks.desk }));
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

import { api } from "@/lib/api";
import { closeArtifact, useMockupsWaiting, useShowing } from "./artifactData";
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
  const Shown = () => <output data-waiting={useMockupsWaiting(false)}>{useShowing().shown?.id}</output>;
  const project = (name: string) => step(() => [...host.querySelectorAll<HTMLElement>(".mk-projects button")].find((b) => b.textContent!.startsWith(name))!.click());
  const projects = () => [...host.querySelectorAll<HTMLElement>(".mk-projects button")].map((b) => `${b.getAttribute("aria-pressed") === "true" ? "*" : ""}${b.textContent}`);
  /** The chosen session works in this folder. */
  const workIn = (path: string | null) => {
    mocks.desk = { projects: [{ path: "/w/crm-poprawki", name: "crm-poprawki", worktreeOf: "/p/crm" }], sessions: path ? [{ slug: "s", path }] : [], activeSlug: path && "s" };
  };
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
        constructor(private seen: (all: { target: Element; isIntersecting: boolean }[]) => void) {}
        observe(el: Element) {
          this.seen([{ target: el, isIntersecting: true }]);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.clearAllMocks();
    localStorage.clear();
    mocks.changed.clear();
    mocks.all = [basket, list, panel];
    workIn(null);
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

  it("shows every mockup of the project with its state, version, agent and the owner's note, and says how many wait", async () => {
    await show();
    expect(names()).toEqual(["Koszyk", "Lista"]);
    expect(status()).toBe("1 czeka na Twoją ocenę");
    expect(host.querySelectorAll(".mk-card")[1].textContent).toContain("Do poprawy");
    expect(host.querySelector(".mk-said")!.textContent).toBe("Większy tekst");
    expect(host.querySelector(".mk-meta")!.textContent).toContain("sklep · wersja 1 · ");
    // Nothing else is there to choose from.
    expect(host.querySelector('select[aria-label="Rodzaj"]')).toBeNull();
  });

  it("filters by state, and remembers it on the way back", async () => {
    await show();
    await click("Do poprawy");
    expect(names()).toEqual(["Lista"]);
    await step(() => root.render(null));
    await show();
    expect(button("Do poprawy").getAttribute("aria-pressed")).toBe("true");
    // In another project the state could hide what waits.
    await project("crm");
    expect(names()).toEqual(["Panel"]);
    await project("sklep");
    expect(names()).toHaveLength(2);
  });

  it("opens the project of the chosen session, also from a worktree, and then the one chosen here", async () => {
    workIn("/w/crm-poprawki");
    await show();
    expect(projects()).toEqual(["*crm", "sklepDo oceny: 1"]);
    expect([names(), host.querySelectorAll("iframe").length]).toEqual([["Panel"], 1]);
    // What waits in a project out of sight is counted here and on the left bar, and one click leads to it.
    expect(status()).toBe("1 czeka na Twoją ocenę · w innych projektach: 1");
    expect(host.querySelector("output")!.dataset.waiting).toBe("1");
    await click("w innych projektach");
    expect(host.querySelector(".mk-one")!.getAttribute("aria-label")).toBe("Koszyk");
    await step(() => host.querySelector<HTMLElement>('[aria-label="Wróć do wszystkich makiet"]')!.click());
    await step(() => root.render(null));
    await show();
    expect(names()).toEqual(["Koszyk", "Lista"]);
    // A session of another project is chosen, and then one of a project without mockups.
    await step(() => root.render(null));
    workIn("/p/sklep-bez-makiet");
    await show();
    expect(names()).toEqual(["Koszyk", "Lista"]);
    await project("crm");
    await step(() => root.render(null));
    workIn((basket as Artifact).project);
    await show();
    expect(names()).toEqual(["Koszyk", "Lista"]);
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

  describe("the canvas", () => {
    const board = (id: string) => host.querySelector<HTMLElement>(`[data-frame="${id}"]`)!;
    const canvas = () => host.querySelector<HTMLElement>(".mk-canvas")!;
    const page = () => host.querySelector<HTMLIFrameElement>(".mk-live iframe");
    const point = (el: Element, type: string, x = 0, y = 0, more: object = {}) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, ...more }));
    const tap = (el: Element) => step(() => (point(el, "pointerdown"), point(el, "pointerup")));
    const key = (name: string, more: KeyboardEventInit = {}, on: EventTarget = canvas()) => step(() => on.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more })));
    const percent = () => host.querySelector(".mk-percent")!.textContent;
    const mod = { metaKey: true, ctrlKey: true };
    const twice = artifactOf([artifactVersion(1), artifactVersion(2, { note: "Większy przycisk" })], { id: "koszyk", name: "Koszyk" });

    beforeEach(async () => {
      mocks.all = [twice, list, panel];
      await show();
      await step(() => host.querySelector<HTMLElement>('.mk-card[data-artifact="koszyk"]')!.click());
    });
    afterEach(async () => {
      const close = host.querySelector<HTMLElement>('[aria-label="Wróć do wszystkich makiet"]');
      if (close) await step(() => close.click());
    });

    it("has the mockups of the project, and each click on a card chooses one", async () => {
      expect([...host.querySelectorAll<HTMLElement>("[data-frame]")].map((el) => el.dataset.frame).sort()).toEqual(["koszyk", "lista"]);
      expect(board("koszyk").dataset.selected).toBe("true");
      expect(host.querySelector('.mk-card[aria-current="true"]')!.getAttribute("data-artifact")).toBe("koszyk");
      await tap(board("lista"));
      expect(host.querySelector(".mk-one")!.getAttribute("aria-label")).toBe("Lista");
      await tap(canvas());
      expect(host.querySelector('[data-selected="true"]')).toBeNull();
    });

    it("the second click goes inside, and only then the page runs and can be used", async () => {
      await tap(board("lista"));
      expect(page()).toBeNull();
      expect([board("lista").querySelector(".mk-shield") !== null, board("lista").querySelector(".mk-paper")!.hasAttribute("inert")]).toEqual([true, true]);
      await tap(board("lista"));
      expect([page()!.getAttribute("src"), page()!.getAttribute("sandbox")]).toEqual(["deskartifact://localhost/lista/1/live", "allow-scripts"]);
      expect([board("lista").querySelector(".mk-shield"), board("lista").querySelector(".mk-paper")!.hasAttribute("inert")]).toEqual([null, false]);
      expect(board("koszyk").querySelector(".mk-shield")).toBeTruthy();
      // Escape in Desk goes out; the page keeps what was done in it.
      const was = page();
      await key("Escape");
      expect(board("lista").dataset.inside).toBe("false");
      expect([page() === was, board("lista").querySelector(".mk-shield") !== null]).toEqual([true, true]);
      await key("Enter");
      expect(board("lista").dataset.inside).toBe("true");
      await tap(canvas());
      expect([board("lista").dataset.inside, board("lista").dataset.selected]).toEqual(["false", "true"]);
    });

    it("listens to Escape only from the page the owner is in", async () => {
      await tap(board("koszyk"));
      const say = (source: unknown, data: unknown) => step(() => window.dispatchEvent(new MessageEvent("message", { source: source as Window, data })));
      const own = {};
      Object.defineProperty(page()!, "contentWindow", { value: own });
      await say({}, { deskArtifact: "leave" });
      await say(own, { deskArtifact: [1600, 1000] });
      expect(board("koszyk").dataset.inside).toBe("true");
      // A frame that the page made is a part of it.
      await say({ parent: own }, { deskArtifact: "leave" });
      expect(board("koszyk").dataset.inside).toBe("false");
    });

    it("a dragged frame stays where it was put, also next time", async () => {
      const [x, z] = [parseFloat(board("lista").style.left), parseFloat(percent()!) / 100];
      await step(() => (point(board("lista"), "pointerdown", 10, 10), point(canvas(), "pointermove", 60, 10), point(canvas(), "pointerup", 60, 10)));
      expect(parseFloat(board("lista").style.left)).toBeCloseTo(x + 50 / z);
      // It was a move, not a click.
      expect(board("koszyk").dataset.selected).toBe("true");
      await step(() => root.render(null));
      await show();
      expect(parseFloat(board("lista").style.left)).toBeCloseTo(x + 50 / z);
    });

    it("the background, the space bar and two fingers move the canvas", async () => {
      const world = () => host.querySelector<HTMLElement>(".mk-world")!.style.transform;
      const at = () => world().match(/translate\((-?[\d.]+)px, (-?[\d.]+)px/)!.slice(1).map(Number);
      const drag = (el: Element) => step(() => (point(el, "pointerdown"), point(canvas(), "pointermove", 30, 20), point(canvas(), "pointerup", 30, 20)));
      const [x, y] = at();
      await drag(canvas());
      expect(at()).toEqual([x + 30, y + 20]);
      const left = board("lista").style.left;
      await key(" ", { code: "Space" });
      await drag(board("lista"));
      await step(() => window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space" })));
      expect([at(), board("lista").style.left]).toEqual([[x + 60, y + 40], left]);
      await step(() => canvas().dispatchEvent(new WheelEvent("wheel", { deltaX: 10, deltaY: 5, bubbles: true, cancelable: true })));
      expect(at()).toEqual([x + 50, y + 35]);
    });

    it("zooms with the keys, the buttons, ⌘ with scrolling and a pinch", async () => {
      await key("0", mod);
      expect(percent()).toBe("100%");
      await key("=", mod, document.body);
      expect(percent()).toBe("125%");
      await key("-", mod);
      await step(() => host.querySelector<HTMLElement>('[aria-label="Pomniejsz"]')!.click());
      expect(percent()).toBe("75%");
      // happy-dom leaves the held keys out of a wheel event.
      const wheel = Object.defineProperty(new WheelEvent("wheel", { deltaY: -10, bubbles: true, cancelable: true }), "metaKey", { value: true });
      await step(() => canvas().dispatchEvent(wheel));
      expect([percent(), wheel.defaultPrevented]).toEqual(["83%", true]);
      await key("0", mod);
      const pinch = (type: string, scale: number) => step(() => canvas().dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: 5, clientY: 5 })));
      await pinch("gesturestart", 1);
      await pinch("gesturechange", 1.5);
      await pinch("gestureend", 1.5);
      expect(percent()).toBe("150%");
      // WebKit goes on from the scale of a pinch inside a page.
      await pinch("gesturestart", 2);
      await pinch("gesturechange", 1);
      await pinch("gestureend", 1);
      expect(percent()).toBe("75%");
      // Or says 0 all through, when the pinch inside was the first one since the start.
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) await pinch(type, 0);
      expect(percent()).toBe("75%");
    });

    it("the versions and the review work from the canvas", async () => {
      await step(() => host.querySelectorAll<HTMLElement>(".mk-versions button")[1].click());
      expect(button("Akceptuję")).toBeUndefined();
      await click("Pokaż najnowszą");
      expect(host.textContent).toContain("Większy przycisk");
      vi.mocked(api.artifactDecide).mockResolvedValueOnce({ ...twice, state: "accepted" } as Artifact);
      await click("Akceptuję");
      expect(api.artifactDecide).toHaveBeenCalledWith("koszyk", 2, "accepted", "");
    });

    it("a newer version does not replace the one the owner looks at", async () => {
      await say(artifactOf([...twice.versions, artifactVersion(3)], { id: "koszyk", name: "Koszyk" }));
      expect(host.textContent).toContain("Najnowsza jest wersja {n}.".replace("{n}", "3"));
      expect(button("Akceptuję")).toBeUndefined();
    });

    it("goes to the panel beside the conversation that saved it, and to the big window", async () => {
      await step(() => host.querySelector<HTMLElement>('[aria-label="Otwórz w dużym oknie"]')!.click());
      expect(host.querySelector("output")!.textContent).toBe("koszyk");
      await step(() => host.querySelector<HTMLElement>('[aria-label="Otwórz w panelu obok rozmowy"]')!.click());
      expect(mocks.go).toHaveBeenCalledWith({ to: "/sessions" });
    });

    it("a page that took Desk down waits for the owner inside", async () => {
      await step(() => root.render(null));
      localStorage.setItem(RUNNING, "lista/1");
      await show();
      await tap(board("lista"));
      await tap(board("lista"));
      expect([page()!.getAttribute("src"), page()!.getAttribute("sandbox")]).toEqual(["deskartifact://localhost/lista/1/still", ""]);
      await step(() => host.querySelector<HTMLElement>(".mk-held button")!.click());
      expect(page()!.getAttribute("src")).toContain("/live");
    });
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
    ]);
    expect(localStorage.getItem(RUNNING)).toBe("lista/1\nkoszyk/1");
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
    // A script can hang long after the page has loaded, so it stays noted; quitting Desk clears that.
    expect(localStorage.getItem(RUNNING)).toBe("lista/1\nkoszyk/1\na/1\nb/1");
    window.dispatchEvent(new Event("desk-goodbye"));
    expect(localStorage.getItem(RUNNING)).toBe("lista/1");
  });

  it("after a crash the owner lets all the pictures run again at once", async () => {
    await show();
    expect(host.querySelector(".mk-held-all")).toBeNull();
    await step(() => root.render(null));
    localStorage.setItem(RUNNING, "koszyk/1\nlista/1\npanel/1");
    await show();
    const running = () => host.querySelectorAll('.art-thumb iframe[sandbox="allow-scripts"]').length;
    expect([running(), host.querySelector(".mk-held-all")!.textContent]).toEqual([0, expect.stringContaining("część może być pusta")]);
    await click("Uruchom skrypty");
    expect([running(), host.querySelector(".mk-held-all")]).toEqual([2, null]);
  });
});
