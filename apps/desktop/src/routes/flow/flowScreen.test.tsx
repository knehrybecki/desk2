// @vitest-environment happy-dom
import type { FlowRun, FlowView } from "@desk2/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLOW_NOW, flowRunning, flowSaved } from "@/lib/flowFixture";

const mocks = vi.hoisted(() => ({
  flows: [] as unknown[],
  runs: [] as unknown[],
  push: null as ((run: unknown) => void) | null,
  drafted: null as (() => void) | null,
  navigate: vi.fn(),
  toast: vi.fn(),
  setActiveSlug: vi.fn(),
  openProjectSession: vi.fn(async () => "sklep-claude-9"),
  sessions: [{ slug: "sklep-claude" }, { slug: "sklep-codex" }],
}));

vi.mock("@/lib/api", () => ({
  isTauriRuntime: () => false,
  api: {
    flowList: vi.fn(async () => mocks.flows),
    flowRuns: vi.fn(async () => mocks.runs),
    flowRun: vi.fn(async () => "run-2"),
    flowApply: vi.fn(async () => {}),
    flowPause: vi.fn(async () => {}),
    flowResume: vi.fn(async () => {}),
    flowStop: vi.fn(async () => {}),
    flowSay: vi.fn(async () => {}),
    flowAnswer: vi.fn(async () => {}),
    flowPeek: vi.fn(async () => "$ pnpm test koszyk.test.ts\n3 z 4 przechodzą"),
    flowEdit: vi.fn(async () => "sklep-claude"),
    flowPlan: vi.fn(async () => {}),
    flowUnplan: vi.fn(async () => {}),
    onFlowPlan: vi.fn(async () => () => {}),
    listSessions: vi.fn(async () => mocks.sessions),
    onFlowRun: vi.fn(async (cb: (run: unknown) => void) => ((mocks.push = cb), () => {})),
    onFlowDraft: vi.fn(async (cb: () => void) => ((mocks.drafted = cb), () => {})),
  },
}));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({
    projects: [{ path: "/Users/demo/projects/sklep", name: "sklep" }, { path: "/Users/demo/projects/crm", name: "crm" }],
    sessions: mocks.sessions,
    hiddenSessions: [],
    activeSlug: null,
    setActiveSlug: mocks.setActiveSlug,
    restoreSessionTiles: vi.fn(async () => {}),
    openProjectSession: mocks.openProjectSession,
  }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { DeskLockedContext } from "@/components/lockContext";
import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import { FlowScreen } from "./FlowScreen";

const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("the Workflow screen", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(FLOW_NOW);
    mocks.flows = [flowSaved()];
    mocks.runs = [flowRunning()];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  // React renders when `act` ends, so what a render starts settles in a second one.
  const step = async (work: () => void) => {
    await act(async () => work());
    await act(flush);
    await act(flush);
  };
  const show = (props: { flow?: string; project?: string } = {}) =>
    step(() => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      root.render(
        <QueryClientProvider client={qc}>
          <FlowScreen {...props} />
        </QueryClientProvider>,
      );
    });
  const click = (el: Element | null | undefined) => {
    expect(el, "no such button").toBeTruthy();
    return step(() => (el as HTMLElement).click());
  };
  const type = (el: Element | null, text: string) =>
    step(() => {
      const input = el as HTMLInputElement;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const button = (name: string, within: ParentNode = host) => [...within.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim().includes(name));
  const area = (label: string) => host.querySelector(`[aria-label="${label}"]`)!;
  const push = (run: FlowRun) => step(() => mocks.push!(run));

  it("shows who works, the round and what was handed over", async () => {
    await show();
    expect(host.querySelector("h1")!.textContent).toContain("Nocne szukanie błędów");
    expect(host.querySelector('[role="status"]')!.textContent).toBe("Na żywo, runda 3");
    const fixer = button("Naprawia", area("Schemat workflow"))!;
    expect(fixer.textContent).toContain("Na żywo");
    expect(fixer.textContent).toContain("Kursor skacze przy wklejaniu kodu");
    expect(area("Schemat workflow").textContent).toContain("następna runda");
    // The session that works is the one looked at first, with what it has on its screen.
    expect(area("Wybrana sesja").textContent).toContain("pracuje od 6 min");
    expect(area("Wybrana sesja").textContent).toContain("3 z 4 przechodzą");
    expect(area("Bus agentów").textContent).toContain("Pięć nowych błędów, od najgroźniejszego.");
    const cases = [...area("Sprawy rundy").querySelectorAll("li")].map((li) => li.textContent);
    expect(cases).toHaveLength(5);
    expect(cases[0]).toContain("Zrobiona");
    expect(cases[2]).toContain("Na żywo");
    expect(cases[4]).toContain("W kolejce");
    expect(host.textContent).toContain("desk/nocne-bledy/wspolna");
  });

  it("shows how much of the limit is gone, on the account that works now", async () => {
    const run = flowRunning();
    run.def.roles[1].relay = [{ agent: "codex", account: "firma2" }];
    run.roles.naprawia = { ...run.roles.naprawia, seat: 1, account: "codex/firma2" };
    run.accounts["codex/firma2"] = { limit: { used: 91, resetsMs: FLOW_NOW + 60_000 }, outUntilMs: 0 };
    mocks.runs = [run];
    await show();
    const meters = area("Schemat workflow").querySelectorAll('[role="meter"]');
    // Nothing is known about the others: no bar, not an empty one.
    expect(meters).toHaveLength(1);
    expect(meters[0].getAttribute("aria-valuenow")).toBe("91");
    expect(meters[0].getAttribute("aria-label")).toBe("Limit konta firma2");
    expect(button("Naprawia", area("Schemat workflow"))!.textContent).toContain("firma2, limit 91%");
    expect(button("Naprawia", area("Schemat workflow"))!.textContent).toContain("Codex");
    expect(area("Wybrana sesja").textContent).toContain("Codex, firma2");
  });

  it("an hour can be set here too, but not while it runs", async () => {
    await show();
    expect(button("O godzinie…")).toBeUndefined();
    await push({ ...flowRunning(), state: "done", endedMs: FLOW_NOW, seq: 99 });
    expect(button("O godzinie…")).toBeTruthy();
  });

  it("calls the common copy of the code by a name one can read", async () => {
    await show();
    expect(area("Wybrana sesja").textContent).toContain("wspólna kopia kodu");
    expect(area("Wybrana sesja").textContent).not.toContain("wspolna");
  });

  it("loads the workflows once Desk is unlocked", async () => {
    // Desk itself refuses while it is locked.
    let shut = true;
    const guarded = (list: unknown[]) => async () => (shut ? Promise.reject(new Error("Desk jest zablokowany")) : list);
    vi.mocked(api.flowList).mockImplementation(guarded(mocks.flows) as typeof api.flowList);
    vi.mocked(api.flowRuns).mockImplementation(guarded(mocks.runs) as typeof api.flowRuns);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const at = (locked: boolean) =>
      step(() => {
        shut = locked;
        root.render(
          <QueryClientProvider client={qc}>
            <DeskLockedContext.Provider value={locked}>
              <FlowScreen />
            </DeskLockedContext.Provider>
          </QueryClientProvider>,
        );
      });
    await at(true);
    expect(host.textContent).not.toContain("Nocne szukanie błędów");
    await at(false);
    vi.mocked(api.flowList).mockImplementation(async () => mocks.flows as never);
    vi.mocked(api.flowRuns).mockImplementation(async () => mocks.runs as never);
    expect(host.querySelector("h1")?.textContent).toContain("Nocne szukanie błędów");
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Na żywo, runda 3");
  });

  it("follows the run as it changes and ignores an older snapshot", async () => {
    await show();
    const later = flowRunning();
    await push({ ...later, seq: 60, state: "paused" });
    expect(host.querySelector('[role="status"]')!.textContent).toBe("Wstrzymany");
    await push({ ...later, seq: 50 });
    expect(host.querySelector('[role="status"]')!.textContent).toBe("Wstrzymany");
    await click(button("Wznów"));
    expect(api.flowResume).toHaveBeenCalledWith("run-1");
  });

  it("sends an answer to the case it belongs to", async () => {
    await show();
    await click(button("Pytania"));
    expect(area("Bus agentów").querySelectorAll("article")).toHaveLength(1);
    await click(button("200 MB"));
    expect(api.flowAnswer).toHaveBeenCalledWith("run-1", 1, "200 MB");

    await click(button("Własna odpowiedź"));
    const input = area("Bus agentów").querySelector("input");
    await type(input, "Weź 500 MB");
    await click(button("Wyślij"));
    expect(api.flowAnswer).toHaveBeenLastCalledWith("run-1", 1, "Weź 500 MB");
    expect(api.flowSay).not.toHaveBeenCalled();

    const run = flowRunning();
    run.questions[0].answer = "Weź 500 MB";
    await push({ ...run, seq: 61 });
    expect(area("Bus agentów").textContent).toContain("Twoja odpowiedź: Weź 500 MB");
    expect(button("200 MB")).toBeUndefined();
  });

  it("keeps the owner's words when they could not be sent", async () => {
    vi.mocked(api.flowSay).mockRejectedValueOnce("Desk jest zablokowany");
    await show();
    const input = () => area("Bus agentów").querySelector("input")!;
    await type(input(), "Najpierw koszyk");
    await click(button("Wyślij"));
    expect(mocks.toast).toHaveBeenCalledWith("Desk jest zablokowany");
    expect(input().value).toBe("Najpierw koszyk");
    await click(button("Wyślij"));
    expect(api.flowSay).toHaveBeenLastCalledWith("run-1", null, "Najpierw koszyk");
    expect(input().value).toBe("");
  });

  it("sends words meant for one session only to it", async () => {
    await show();
    await click(button("Sprawdza", area("Schemat workflow")));
    await click(button("Dopisz tej sesji"));
    await type(area("Bus agentów").querySelector("input"), "Sprawdź też telefon");
    await click(button("Wyślij"));
    expect(api.flowSay).toHaveBeenCalledWith("run-1", "sprawdza", "Sprawdź też telefon");
  });

  it("opening a session leads to Sesje", async () => {
    await show();
    await click(button("Otwórz sesję"));
    expect(mocks.setActiveSlug).toHaveBeenCalledWith("sklep-claude");
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/sessions" });
  });

  it("says so when the session is already closed", async () => {
    await show();
    await click(button("Sprawdza", area("Schemat workflow")));
    await click(button("Otwórz sesję"));
    expect(mocks.toast).toHaveBeenCalledWith("Ta sesja jest już zamknięta.");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("changing in words leads to the session that wrote it", async () => {
    mocks.flows = [{ ...flowSaved(), author: "sklep-claude" }];
    await show();
    await click(button("Zmień słowami"));
    expect(api.flowEdit).toHaveBeenCalledWith("/Users/demo/projects/sklep", "nocne-bledy");
    expect(mocks.setActiveSlug).toHaveBeenCalledWith("sklep-claude");
    // Its conversation may be in the chat or in the terminal: it stays as the owner left it.
    expect(sessionTileViews.get("sklep-claude", "claude")).toBe("chat");
  });

  it("a new session opened to change it shows the terminal, where Desk wrote to it", async () => {
    vi.mocked(api.flowEdit).mockResolvedValueOnce("sklep-codex");
    await show();
    await click(button("Zmień słowami"));
    expect(mocks.setActiveSlug).toHaveBeenCalledWith("sklep-codex");
    expect(sessionTileViews.get("sklep-codex", "codex")).toBe("term");
  });

  it("stopping asks nothing and shows the reason", async () => {
    await show();
    await click(button("Zatrzymaj"));
    expect(api.flowStop).toHaveBeenCalledWith("run-1");
    await push({ ...flowRunning(), seq: 70, state: "stopped", reason: "Zatrzymane przez Ciebie.", endedMs: FLOW_NOW });
    expect(host.textContent).toContain("Zatrzymane przez Ciebie.");
    expect(button("Zatrzymaj")).toBeUndefined();
    // Nothing listens any more: the question leads to the session instead.
    expect(button("200 MB")).toBeUndefined();
    await click(button("Uruchom jeszcze raz"));
    expect(api.flowRun).toHaveBeenCalledWith("/Users/demo/projects/sklep", "nocne-bledy", "h1");
  });

  it("a run can be stopped also when its file is gone from the project", async () => {
    mocks.flows = [];
    await show();
    expect(host.querySelector("h1")!.textContent).toContain("Nocne szukanie błędów");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("nie ma już jego pliku w projekcie");
    await click(button("Zatrzymaj"));
    expect(api.flowStop).toHaveBeenCalledWith("run-1");
  });

  it("does not say the same thing twice about a session", async () => {
    await show();
    await click(button("Sprawdza", area("Schemat workflow")));
    expect(area("Wybrana sesja").textContent!.match(/oddane wyniki: 11/g)).toHaveLength(1);
  });

  it("shows why a workflow did not start", async () => {
    mocks.runs = [];
    mocks.flows = [{ ...flowSaved(), run: null }];
    vi.mocked(api.flowRun).mockRejectedValueOnce("Agent „codex” nie jest zainstalowany na tym komputerze.");
    await show();
    expect(host.textContent).toContain("Jeszcze nie uruchomiony");
    expect(area("Zasady").textContent).toContain("Nic tam nie trafia bez Ciebie");
    await click(button("Uruchom teraz"));
    expect(mocks.toast).toHaveBeenCalledWith("Agent „codex” nie jest zainstalowany na tym komputerze.");
  });

  it("shows a newer version before it can be applied, and applies the one that was shown", async () => {
    const newer = (hash: string, task: string): FlowView => {
      const def = flowSaved().def!;
      return { ...flowSaved(), hash, def: { ...def, roles: def.roles.map((r) => (r.id === "naprawia" ? { ...r, task } : r)) }, warnings: ["W projekcie są niezapisane zmiany (2 pliki)."] };
    };
    mocks.flows = [newer("h2", "Napraw błąd i opisz go w pliku ZMIANY.md.")];
    await show();
    expect(button("Zastosuj od następnego kroku")).toBeUndefined();
    await click(button("Zobacz nową wersję"));
    await click(button("Naprawia", area("Schemat workflow")));
    expect(area("Wybrana sesja").textContent).toContain("opisz go w pliku ZMIANY.md");
    expect(area("Zasady").textContent).toContain("Koniec");
    expect(host.textContent).toContain("W projekcie są niezapisane zmiany (2 pliki).");
    // Another version arrives while this one is being read.
    mocks.flows = [newer("h3", "Skasuj wszystko.")];
    await step(() => mocks.drafted!());
    expect(area("Wybrana sesja").textContent).toContain("opisz go w pliku ZMIANY.md");
    await click(button("Zastosuj od następnego kroku"));
    expect(api.flowApply).toHaveBeenCalledWith("run-1", "h2");
    // Back to what goes on.
    expect(area("Sprawy rundy").querySelectorAll("li")).toHaveLength(5);
  });

  it("goes back to the live run once it works by the version being looked at, or another one starts", async () => {
    const saved = flowSaved();
    const live = () => area("Sprawy rundy")?.querySelectorAll("li").length === 5 && !host.textContent!.includes("Oglądasz nową wersję");
    mocks.flows = [{ ...saved, hash: "h2" }];
    await show();
    await click(button("Zobacz nową wersję"));
    expect(host.textContent).toContain("Oglądasz nową wersję");
    // Applied from its card in the conversation.
    await push({ ...flowRunning(), seq: 60, hash: "h2" });
    expect(live()).toBe(true);

    // A still newer one is open when this run is stopped and another one started.
    mocks.flows = [{ ...saved, hash: "h3" }];
    await step(() => mocks.drafted!());
    await click(button("Zobacz nową wersję"));
    expect(live()).toBe(false);
    mocks.flows = [{ ...saved, hash: "h3", run: "run-2" }];
    await push({ ...flowRunning(), seq: 62, state: "stopped" });
    await push({ ...flowRunning(), id: "run-2", startedMs: flowRunning().startedMs + 1, hash: "h2" });
    await step(() => mocks.drafted!());
    expect(live()).toBe(true);
  });

  it("says before every start what the owner should know, also the second time", async () => {
    mocks.flows = [{ ...flowSaved(), git: false, warnings: ["Projekt nie ma gita."] }];
    mocks.runs = [{ ...flowRunning(), state: "done", git: false, endedMs: FLOW_NOW }];
    await show();
    expect(button("Uruchom jeszcze raz")).toBeTruthy();
    expect(host.textContent).toContain("Projekt nie ma gita.");
    expect(area("Zasady").textContent).toContain("Sesje zmieniają pliki od razu w folderze projektu");
    expect(host.textContent).not.toContain("Nic tam nie trafia bez Ciebie");
    expect(area("Wybrana sesja").textContent).toContain("pracuje w folderze projektu");
  });

  it("shows the workflow that was asked for and lets the owner change it", async () => {
    const other: FlowView = { ...flowSaved(), id: "porzadki", run: null, author: null, def: { ...flowSaved().def!, id: "porzadki", name: "Porządki w testach" } };
    const broken: FlowView = { ...other, id: "zepsuty", def: null, error: "Pole „name” musi być tekstem." };
    mocks.flows = [flowSaved(), other, broken];
    await show({ flow: "porzadki", project: other.project });
    expect(host.querySelector("h1")!.textContent).toContain("Porządki w testach");
    await click(host.querySelector("h1 button"));
    expect([...host.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent)).toHaveLength(4);
    await click([...host.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent!.includes("zepsuty")));
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/workflow", search: { flow: "zepsuty", project: other.project } });
    await show({ flow: "zepsuty", project: other.project });
    expect(host.textContent).toContain("Pole „name” musi być tekstem.");
  });

  it("the empty screen says how to begin and offers no templates", async () => {
    mocks.flows = [];
    mocks.runs = [];
    await show();
    expect(host.textContent).toContain("Opisz w sesji projektu własnymi słowami, jak agenci mają pracować");
    expect(host.textContent).not.toMatch(/szablon|gotowe workflow|przykład/i);
    const picker = host.querySelector("select")!;
    expect([...picker.options].map((o) => o.textContent)).toEqual(["sklep", "crm"]);
    await click(button("Otwórz sesję i opisz"));
    expect(mocks.openProjectSession).toHaveBeenCalledWith("/Users/demo/projects/sklep");
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/sessions" });
  });

  it("a workflow put together just now appears by itself", async () => {
    mocks.flows = [];
    mocks.runs = [];
    await show();
    mocks.flows = [{ ...flowSaved(), run: null }];
    await step(() => mocks.drafted!());
    expect(host.querySelector("h1")!.textContent).toContain("Nocne szukanie błędów");
  });
});
