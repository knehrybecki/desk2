// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrontEvent, FrontProject, FrontSnapshot, FrontView } from "@desk2/protocol";
import {
  getFrontStore,
  resetFrontStores,
  setFrontDataSource,
  type FrontDataSource,
} from "@/lib/frontSource";
import { FrontConnectedView } from "./FrontConnectedView";
import { FrontHeaderSwitcher, FrontTreeRow } from "./FrontSessionSlot";
import { FrontScreensView } from "./FrontView";
import { buildDemoScenario, createDemoShotResolver } from "./frontDemo";
import { hydrateFrontSnapshot } from "./frontState";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeProject(root: string): FrontProject {
  return {
    root,
    dir: "",
    label: "React + Vite",
    start: "pnpm dev",
    screens: 4,
    sizes: ["desktop", "phone"],
    themes: ["light", "dark"],
    languages: ["pl", "en"],
    dataModes: ["normal"],
    allowed: true,
  };
}

function makeMockSource(
  snapshots: Record<string, FrontSnapshot | null>,
  overrides: Partial<FrontDataSource> = {},
) {
  const subscribers = new Map<string, Set<(events: readonly FrontEvent[]) => void>>();
  const source: FrontDataSource = {
    async snapshot(path) {
      return snapshots[path] ?? null;
    },
    subscribe(path, onEvents) {
      let set = subscribers.get(path);
      if (!set) {
        set = new Set();
        subscribers.set(path, set);
      }
      set.add(onEvents);
      return () => {
        set?.delete(onEvents);
      };
    },
    getShotUrl(_path, shotName) {
      return `data:image/svg+xml,<svg/>#${shotName}`;
    },
    async allowAndStart() {},
    async startCheck() {},
    async stopCheck() {},
    async fixProblem() {},
    async fixAll() {},
    async keepProblem() {},
    async undoKeep() {},
    async askAgentStart() {},
    async prepareSampleData() {},
    async switchAccount() {},
    ...overrides,
  };
  const emit = (path: string, events: FrontEvent[]) => {
    const set = subscribers.get(path);
    if (!set) return;
    for (const fn of set) fn(events);
  };
  return { source, emit };
}

describe("Front Sessions integration (items 1-7)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetFrontStores();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    setFrontDataSource(null);
    resetFrontStores();
  });

  it("1. renders Sesja | Ekrany switcher with open count and ↳ Ekrany tree row ONLY for projects with a recognized front", async () => {
    const withFront = buildDemoScenario("result").snapshot;
    withFront.project.root = "/proj/web";
    const { source } = makeMockSource({
      "/proj/web": withFront,
      "/proj/cli": null,
    });
    setFrontDataSource(source);

    const onSelect = vi.fn();
    await act(async () => {
      root.render(
        <div>
          <div data-testid="with-front">
            <FrontHeaderSwitcher projectPath="/proj/web" active={false} onSelect={onSelect} />
            <FrontTreeRow projectPath="/proj/web" depth={1} active={false} onOpen={() => onSelect(true)} />
          </div>
          <div data-testid="without-front">
            <FrontHeaderSwitcher projectPath="/proj/cli" active={false} onSelect={onSelect} />
            <FrontTreeRow projectPath="/proj/cli" depth={1} active={false} onOpen={() => onSelect(true)} />
          </div>
        </div>,
      );
    });

    const webBox = host.querySelector('[data-testid="with-front"]')!;
    const cliBox = host.querySelector('[data-testid="without-front"]')!;
    expect(webBox.textContent).toMatch(/Sesja|Session/);
    expect(webBox.textContent).toMatch(/Ekrany|Screens/);
    expect(webBox.querySelector(".fr-tree-row .se-knot")).toBeTruthy();
    // Open problem count badge
    expect(webBox.querySelector(".fr-tab-cnt")?.textContent).toBe(String(withFront.problems.filter((p) => p.status === "new" || p.status === "back").length));
    // Project without front renders nothing at all
    expect(cliBox.innerHTML).toBe("");
  });

  it("2. switching to Ekrany keeps session panes mounted underneath and preserves scroll position on return", async () => {
    const snap = buildDemoScenario("result").snapshot;
    snap.project.root = "/proj/web";
    const { source } = makeMockSource({ "/proj/web": snap });
    setFrontDataSource(source);

    let mountCount = 0;
    function FakeSessionPane() {
      mountCount++;
      return (
        <div className="fake-session" style={{ height: 200, overflow: "auto" }}>
          <div style={{ height: 1000 }}>session content</div>
        </div>
      );
    }

    function Harness({ frontOpen }: { frontOpen: boolean }) {
      return (
        <div>
          <div className="frame-body" hidden={frontOpen}>
            <FakeSessionPane />
          </div>
          {frontOpen && (
            <div className="se-front-body">
              <FrontConnectedView projectPath="/proj/web" />
            </div>
          )}
        </div>
      );
    }

    await act(async () => root.render(<Harness frontOpen={false} />));
    const pane = host.querySelector<HTMLDivElement>(".fake-session")!;
    pane.scrollTop = 340;
    const initialMounts = mountCount;

    await act(async () => root.render(<Harness frontOpen={true} />));
    expect(host.querySelector(".fr-root")).not.toBeNull();
    expect(host.querySelector<HTMLDivElement>(".frame-body")?.hidden).toBe(true);
    expect(host.querySelector(".fake-session")).toBe(pane);

    await act(async () => root.render(<Harness frontOpen={false} />));
    expect(host.querySelector(".fake-session")).toBe(pane);
    expect(pane.scrollTop).toBe(340);
    expect(mountCount).toBe(initialMounts + 2); // re-rendered by parent prop change, never unmounted
  });

  it("3. streaming 300 views via applyFrontEvents does NOT re-render the rest of Sessions", async () => {
    const baseSnap: FrontSnapshot = {
      project: makeProject("/proj/perf"),
      run: {
        id: "run-1",
        scope: "all",
        changedFiles: [],
        phase: "checking",
        startedAt: 1000,
        ms: 500,
        states: 1,
        views: 300,
        checked: 0,
        changed: 0,
        problems: 0,
        skipped: [],
      },
      states: [{ id: "st-1", screen: "Home", name: "", steps: [], files: ["src/Home.tsx"] }],
      views: [],
      problems: [],
    };
    const { source, emit } = makeMockSource({ "/proj/perf": baseSnap });
    setFrontDataSource(source);

    let sessionsShellRenders = 0;
    let headerSwitcherRenders = 0;

    function HeaderCounter() {
      headerSwitcherRenders++;
      return <FrontHeaderSwitcher projectPath="/proj/perf" active={true} onSelect={() => {}} />;
    }

    function SessionsShell() {
      sessionsShellRenders++;
      return (
        <div>
          <HeaderCounter />
          <FrontConnectedView projectPath="/proj/perf" />
        </div>
      );
    }

    await act(async () => root.render(<SessionsShell />));
    const shellAfterHydrate = sessionsShellRenders;
    const headerAfterHydrate = headerSwitcherRenders;

    // Stream 300 views in 30 batches of 10
    await act(async () => {
      for (let b = 0; b < 30; b++) {
        const batch: FrontView[] = [];
        for (let i = 0; i < 10; i++) {
          const idx = b * 10 + i;
          batch.push({
            id: `v-${idx}`,
            state: "st-1",
            size: idx % 2 === 0 ? "desktop" : "phone",
            theme: "light",
            language: "pl",
            data: "normal",
            status: "ok",
            changed: false,
            shot: { name: `shot-${idx}.png`, width: 1280, height: 800 },
          });
        }
        emit("/proj/perf", [{ type: "views", run: "run-1", views: batch }]);
      }
    });

    expect(getFrontStore("/proj/perf").getSnapshot().state?.viewOrder.length).toBe(300);
    // Neither the outer Sessions shell nor the header switcher re-rendered during all 300 view events!
    expect(sessionsShellRenders).toBe(shellAfterHydrate);
    expect(headerSwitcherRenders).toBe(headerAfterHydrate);
  });

  it("4. virtualized wall with 3,000 views loads images lazily and releases them when scrolled away", async () => {
    const snap: FrontSnapshot = {
      project: makeProject("/proj/big"),
      run: {
        id: "run-big",
        scope: "all",
        changedFiles: [],
        phase: "done",
        startedAt: 1000,
        ms: 42000,
        states: 1,
        views: 3000,
        checked: 3000,
        changed: 0,
        problems: 0,
        skipped: [],
      },
      states: [{ id: "st-1", screen: "Catalog", name: "", steps: [], files: [] }],
      views: Array.from({ length: 3000 }, (_, i) => ({
        id: `v-${i}`,
        state: "st-1",
        size: "desktop" as const,
        theme: "light",
        language: "pl",
        data: "normal" as const,
        status: "ok" as const,
        changed: false,
        shot: { name: `shot-${i}.png`, width: 1280, height: 800 },
      })),
      problems: [],
    };
    const state = hydrateFrontSnapshot(snap);
    const activeShots = new Set<string>();
    const releasedShots: string[] = [];

    await act(async () => {
      root.render(
        <FrontScreensView
          state={state}
          getShotImage={(name) => {
            activeShots.add(name);
            return `data:image/svg+xml,<svg/>#${name}`;
          }}
          onReleaseShotImage={(name) => {
            activeShots.delete(name);
            releasedShots.push(name);
          }}
          lang="pl"
          tr={(s) => s}
        />,
      );
    });

    const scrollBox = host.querySelector<HTMLDivElement>(".fr-wall-scroll")!;
    const initialDomTiles = host.querySelectorAll(".fr-tile").length;
    expect(initialDomTiles).toBeGreaterThan(0);
    expect(initialDomTiles).toBeLessThan(220);
    expect(activeShots.size).toBe(initialDomTiles);

    // Scroll far down and back up
    await act(async () => {
      scrollBox.scrollTop = 4000;
      scrollBox.dispatchEvent(new Event("scroll"));
    });
    expect(releasedShots.length).toBeGreaterThan(0);
    expect(activeShots.size).toBeLessThan(220);

    await act(async () => {
      scrollBox.scrollTop = 0;
      scrollBox.dispatchEvent(new Event("scroll"));
    });
    expect(activeShots.size).toBeLessThan(220);
  });

  it("5 & 7. clicking a clean view opens full-size detail with steps & Przed|Po toggle, and Esc returns focus to the same tile", async () => {
    const snap: FrontSnapshot = {
      project: makeProject("/proj/clean"),
      run: {
        id: "run-c",
        scope: "changed",
        changedFiles: ["src/Cart.tsx"],
        phase: "done",
        startedAt: 1000,
        ms: 3000,
        states: 1,
        views: 1,
        checked: 1,
        changed: 1,
        problems: 0,
        skipped: [],
      },
      states: [
        {
          id: "st-cart",
          screen: "Koszyk",
          name: "z produktem",
          steps: [
            { act: "open", target: "/sklep" },
            { act: "click", target: "Do koszyka" },
          ],
          files: ["src/Cart.tsx"],
        },
      ],
      views: [
        {
          id: "v-clean-1",
          state: "st-cart",
          size: "desktop",
          theme: "light",
          language: "pl",
          data: "normal",
          status: "ok",
          changed: true,
          shot: { name: "after-cart.png", width: 1280, height: 800 },
          before: { name: "before-cart.png", width: 1280, height: 800 },
        },
      ],
      problems: [],
    };
    const state = hydrateFrontSnapshot(snap);

    await act(async () => {
      root.render(
        <FrontScreensView
          state={state}
          getShotImage={(name) => `data:image/svg+xml,<svg/>#${name}`}
          lang="pl"
          tr={(s) => s}
        />,
      );
    });

    const tile = host.querySelector<HTMLButtonElement>('button[data-view-id="v-clean-1"]')!;
    await act(async () => tile.click());

    // Opens FrontViewDetail (not just selecting the tile)
    expect(host.querySelector('[aria-label="Podgląd widoku"]')).not.toBeNull();
    expect(host.textContent).toContain("Otwórz /sklep");
    expect(host.textContent).toContain("Kliknij Do koszyka");
    expect(host.querySelector<HTMLImageElement>(".fr-shot-img")?.dataset.shotName).toBe("after-cart.png");

    // Toggle "Przed | Po"
    const beforeBtn = [...host.querySelectorAll<HTMLButtonElement>(".fr-seg-btn")].find((b) => b.textContent === "Przed")!;
    await act(async () => beforeBtn.click());
    expect(host.querySelector<HTMLImageElement>(".fr-shot-img")?.dataset.shotName).toBe("before-cart.png");

    // Press Esc -> returns to wall
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[aria-label="Podgląd widoku"]')).toBeNull();
    expect(host.querySelector('button[data-view-id="v-clean-1"]')).not.toBeNull();
  });

  it("6. action errors show a plain sentence next to the button and never leave the button stuck in loading state", async () => {
    const snap = buildDemoScenario("result").snapshot;
    const state = hydrateFrontSnapshot(snap);
    const onStartCheck = vi.fn().mockRejectedValue(new Error("Nie udało się uruchomić serwera projektu."));

    await act(async () => {
      root.render(
        <FrontScreensView
          state={state}
          getShotImage={createDemoShotResolver().getShotImage}
          actions={{ onStartCheck }}
          lang="pl"
          tr={(s) => s}
        />,
      );
    });

    const checkBtn = [...host.querySelectorAll<HTMLButtonElement>(".fr-hero button")].find((b) =>
      b.textContent?.includes("Sprawdź ponownie"),
    )!;
    await act(async () => checkBtn.click());

    expect(onStartCheck).toHaveBeenCalledTimes(1);
    expect(checkBtn.disabled).toBe(false);
    expect(host.querySelector(".fr-action-err")?.textContent).toContain("Nie udało się uruchomić serwera projektu.");
  });

  it("19. front.html preview is excluded from production vite rollup inputs", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const viteConfig = fs.readFileSync(path.resolve(process.cwd(), "vite.config.ts"), "utf8");
    expect(viteConfig).toContain('["index", "bar", "marks"]');
    expect(viteConfig).not.toContain('"front"');
    expect(fs.existsSync(path.resolve(process.cwd(), "front.html"))).toBe(true);
  });
});
