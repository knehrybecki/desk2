// @vitest-environment happy-dom
import type { FlowPlan } from "@desk2/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component, type ChatPaneProps } from "@/components/chat/chat.logic";
import template from "@/components/chat/chat.tpl.html?raw";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { FLOW_NOW, flowRunning, flowSaved } from "@/lib/flowFixture";
import { emptyChat, type Block, type Turn } from "@/lib/chatModel";

const mocks = vi.hoisted(() => ({
  flows: [] as unknown[],
  runs: [] as unknown[],
  drafted: null as ((e: unknown) => void) | null,
  planned: null as (() => void) | null,
  navigate: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  isTauriRuntime: () => false,
  api: {
    flowList: vi.fn(async () => mocks.flows),
    flowRuns: vi.fn(async () => mocks.runs),
    flowRun: vi.fn(async () => "run-2"),
    flowApply: vi.fn(async () => {}),
    flowPlan: vi.fn(async () => {}),
    flowUnplan: vi.fn(async () => {}),
    onFlowPlan: vi.fn(async (cb: () => void) => ((mocks.planned = cb), () => {})),
    onFlowRun: vi.fn(async () => () => {}),
    onFlowDraft: vi.fn(async (cb: (e: unknown) => void) => ((mocks.drafted = cb), () => {})),
  },
}));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ hiddenSessions: [] }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { api } from "@/lib/api";
import { draftsIn } from "./drafts";
import { FlowCard } from "./FlowCard";
import { useDraftNotice } from "./flowData";

const PROJECT = flowSaved().project;
const answer = (id = "nocne-bledy", project = PROJECT) => JSON.stringify({ card: true, hash: "h1", id, next: "Karta jest już pokazana.", project, settings: { start: ["szuka"] }, warnings: [] });
const call = (id: string, more: Partial<Extract<Block, { kind: "tool" }>> = {}): Block => ({ kind: "tool", id, name: "mcp__desk__workflow_draft", input: "{}", status: "ok", output: answer(), ...more });

describe("drafts in a conversation", () => {
  const ids = (...blocks: Block[]) => draftsIn(blocks, "/zapas").map((d) => `${d.project}|${d.id}`);

  it("a draft call becomes a card", () => {
    expect(ids(call("1"))).toEqual([`${PROJECT}|nocne-bledy`]);
    expect(ids(call("1", { name: "workflow_draft" }))).toHaveLength(1);
    // Also when a sub-agent of the session put it together.
    expect(ids({ kind: "subagent", id: "s", agent: "Explore", status: "done", children: [call("1")] })).toHaveLength(1);
    expect(ids(call("1", { name: "Bash", output: answer() }), { kind: "text", text: answer() })).toEqual([]);
  });

  it("is found inside a script, the way Codex calls tools", () => {
    const script = { name: "exec", input: "const r = await tools.mcp__desk__workflow_draft({definition});\ntext(r.content[0].text)" };
    const said = (text: string) => JSON.stringify([{ type: "input_text", text: "Script completed\nOutput:\n" }, { type: "input_text", text }]);
    expect(ids(call("1", { ...script, output: said(answer()) }))).toEqual([`${PROJECT}|nocne-bledy`]);
    // The whole result printed as JSON: quotes escaped once more.
    expect(ids(call("1", { ...script, output: said(JSON.stringify({ content: [{ type: "text", text: answer() }] })) }))).toEqual([`${PROJECT}|nocne-bledy`]);
    expect(ids(call("1", { ...script, output: said("ok") }))).toEqual([]);
    expect(ids(call("1", { ...script, input: "tools.exec_command({cmd:'ls'})", output: said(answer()) }))).toEqual([]);
  });

  it("a failed draft shows no card", () => {
    expect(ids(call("1", { status: "error", output: "Sesja „szuka” nie ma zadania (task)." }))).toEqual([]);
    expect(ids(call("1", { status: "running", output: undefined }))).toEqual([]);
    expect(ids(call("1", { output: "Sesja „szuka” nie ma zadania (task)." }))).toEqual([]);
  });

  it("falls back to the project of the conversation", () => {
    expect(ids(call("1", { output: '{"card":true,"id":"nocne-bledy","warnings":["' }))).toEqual(["/zapas|nocne-bledy"]);
  });
});

describe("cards in the conversation", () => {
  const turn = (id: string, blocks: Block[]): Turn => ({ id, role: "agent", blocks, running: false, interrupted: false, at: 1, endedAt: 2, error: null });
  const html = (turns: Turn[]) => {
    const tr = (text: string) => text;
    const actions: ChatPaneProps["actions"] = { send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn() };
    const flowCard = (d: { project: string; id: string }): ReactNode => createElement("b", null, `KARTA ${d.id}`);
    const logic = new Component({
      thread: { meta: { id: "c", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: null, mirror: false }, chat: { ...emptyChat(), turns } },
      files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: false, actions, tr, lang: "pl", toast: vi.fn(), flowCard,
    });
    return renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), logic.renderVals(), tr)));
  };

  it("only the newest version is full", () => {
    const out = html([turn("t1", [call("1"), call("2", { output: answer("porzadki") })]), turn("t2", [call("3"), call("4")])]);
    expect(out.match(/KARTA nocne-bledy/g)).toHaveLength(1);
    expect(out.match(/KARTA porzadki/g)).toHaveLength(1);
    expect(out.match(/Wcześniejsza wersja/g)).toHaveLength(2);
    expect(out.lastIndexOf("Wcześniejsza wersja")).toBeLessThan(out.indexOf("KARTA nocne-bledy"));
  });

  it("the same id in another project is another workflow", () => {
    const out = html([turn("t1", [call("1"), call("2", { output: answer("nocne-bledy", "/inny") })])]);
    expect(out.match(/KARTA nocne-bledy/g)).toHaveLength(2);
  });
});

describe("the card", () => {
  let host: HTMLDivElement;
  let root: Root;
  const flush = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const step = async (work: () => void) => {
    await act(async () => work());
    await act(flush);
    await act(flush);
  };
  const show = (node: ReactNode) => step(() => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>));
  const card = () => show(<FlowCard project={PROJECT} id="nocne-bledy" />);
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(name));
  const click = (name: string) => step(() => button(name)!.click());

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(FLOW_NOW);
    mocks.flows = [{ ...flowSaved(), run: null }];
    mocks.runs = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("shows everything the owner agrees to", async () => {
    mocks.flows = [{ ...flowSaved(), run: null, warnings: ["W projekcie są niezapisane zmiany (2 pliki)."] }];
    await card();
    for (const said of [
      "Nocne szukanie błędów",
      "nie przeszło",
      "O 6:00 albo po 2 rundach bez nowych spraw",
      "Koniec po dwóch pustych rundach dodałem sam",
      "W projekcie są niezapisane zmiany (2 pliki).",
      // The whole task of every session, and which of them may change files.
      "Przejrzyj koszyk i testy, spisz błędy od najgroźniejszego.",
      "Napraw podany błąd i dopisz do niego test.",
      "zmienia pliki",
    ])
      expect(host.textContent).toContain(said);
  });

  it("run sends the hash that was shown", async () => {
    await card();
    await click("Uruchom teraz");
    expect(api.flowRun).toHaveBeenCalledWith(PROJECT, "nocne-bledy", "h1");
  });

  const plan = (more: Partial<FlowPlan> = {}): FlowPlan => ({ at: "23:00", daily: false, nextMs: new Date(2026, 11, 23, 23).getTime(), stale: false, why: null, ...more });
  const field = (type: string) => host.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;

  it("lets the owner pick the hour it starts at", async () => {
    await card();
    expect(field("time")).toBeNull();
    await click("O godzinie…");
    await step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field("time"), "22:30");
      field("time").dispatchEvent(new Event("input", { bubbles: true }));
    });
    await step(() => field("checkbox").click());
    await click("Ustaw");
    expect(api.flowPlan).toHaveBeenCalledWith(PROJECT, "nocne-bledy", "h1", "22:30", true);
    expect(api.flowRun).not.toHaveBeenCalled();
    expect(field("time")).toBeNull();
  });

  it("offers the hour the owner asked for in the conversation", async () => {
    const def = flowSaved().def!;
    mocks.flows = [{ ...flowSaved(), run: null, def: { ...def, startAt: { at: "23:00", daily: false } } }];
    await card();
    await click("Uruchom dziś o 23:00");
    expect(api.flowPlan).toHaveBeenCalledWith(PROJECT, "nocne-bledy", "h1", "23:00", false);
    mocks.flows = [{ ...flowSaved(), run: null, def: { ...def, startAt: { at: "02:00", daily: true } } }];
    await step(() => mocks.drafted!({}));
    await click("O godzinie…");
    expect([field("time").value, field("checkbox").checked]).toEqual(["02:00", true]);
    await click("Anuluj");
    await click("Uruchamiaj codziennie o 2:00");
    expect(api.flowPlan).toHaveBeenLastCalledWith(PROJECT, "nocne-bledy", "h1", "02:00", true);
  });

  it("shows the hour that is set, and what went wrong with it", async () => {
    mocks.flows = [{ ...flowSaved(), run: null, plan: plan() }];
    await card();
    expect(host.textContent).toContain("Ruszy sam dziś o 23:00");
    expect(button("O godzinie…")).toBeUndefined();
    await click("Anuluj start");
    expect(api.flowUnplan).toHaveBeenCalledWith(PROJECT, "nocne-bledy");

    mocks.flows = [{ ...flowSaved(), run: null, plan: plan({ daily: true }) }];
    await step(() => mocks.planned!());
    expect(host.textContent).toContain("Rusza sam codziennie o 23:00");

    // The consent was for another version.
    mocks.flows = [{ ...flowSaved(), run: null, hash: "h2", plan: plan({ stale: true }) }];
    await step(() => mocks.planned!());
    expect(host.textContent).toContain("Workflow zmienił się od czasu ustawienia godziny. Sam nie ruszy, dopóki jej nie potwierdzisz.");
    await click("Potwierdź 23:00");
    expect(api.flowPlan).toHaveBeenCalledWith(PROJECT, "nocne-bledy", "h2", "23:00", false);

    const why = "Nie ruszył o 23:00, bo Mac spał albo Desk był zamknięty.";
    mocks.flows = [{ ...flowSaved(), run: null, plan: plan({ nextMs: null, why }) }];
    await step(() => mocks.planned!());
    expect(host.textContent).toContain(why);
    expect(host.textContent).not.toContain("Ruszy sam");
    // The missed hour is over; another one can be set.
    expect(button("O godzinie…")).toBeTruthy();
  });

  it("names who takes over from whom", async () => {
    const def = flowSaved().def!;
    def.roles[0].relay = [{ agent: "claude", account: "firma2" }];
    mocks.flows = [{ ...flowSaved(), run: null, def }];
    await card();
    expect(host.querySelector(".fl-tasks")!.textContent).toContain("przy limicie: firma2");
  });

  it("a refusal is shown on the card", async () => {
    vi.mocked(api.flowRun).mockRejectedValueOnce("Workflow zmienił się od czasu pokazania karty. Sprawdź nową wersję i kliknij jeszcze raz.");
    await card();
    // Somebody changed the file by hand: the card comes back with what is there now.
    mocks.flows = [{ ...flowSaved(), run: null, hash: "h2" }];
    await click("Uruchom teraz");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("Workflow zmienił się od czasu pokazania karty.");
    expect(mocks.toast).not.toHaveBeenCalled();
    await click("Uruchom teraz");
    expect(api.flowRun).toHaveBeenLastCalledWith(PROJECT, "nocne-bledy", "h2");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("leads to the live screen while it runs, and offers a change from the next step on", async () => {
    mocks.runs = [flowRunning()];
    await card();
    expect(button("Uruchom teraz")).toBeUndefined();
    expect(button("Zastosuj")).toBeUndefined();
    await click("Zobacz na żywo");
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/workflow", search: { flow: "nocne-bledy", project: PROJECT } });

    mocks.flows = [{ ...flowSaved(), hash: "h2" }];
    await step(() => mocks.drafted!({}));
    await click("Zastosuj od następnego kroku");
    expect(api.flowApply).toHaveBeenCalledWith("run-1", "h2");
  });

  it("says so when the file is gone or broken", async () => {
    mocks.flows = [];
    await card();
    expect(host.textContent).toContain("Tego workflow nie ma już w projekcie.");
    mocks.flows = [{ ...flowSaved(), def: null, error: "Pole „name” musi być tekstem." }];
    await step(() => mocks.drafted!({}));
    expect(host.textContent).toContain("Pole „name” musi być tekstem.");
    expect(button("Uruchom teraz")).toBeUndefined();
  });

  describe("the notice", () => {
    const event = { project: PROJECT, id: "nocne-bledy", name: "Nocne szukanie błędów", author: "sklep-codex" };
    const Notice = ({ quiet = false }: { quiet?: boolean }) => (useDraftNotice(quiet, 10), null);
    const wait = async () => {
      mocks.drafted!(event);
      mocks.drafted!(event);
      await act(async () => void (await new Promise((r) => setTimeout(r, 40))));
    };

    it("comes when the card is nowhere to be seen, and leads to the workflow", async () => {
      await show(<Notice />);
      await wait();
      expect(mocks.toast).toHaveBeenCalledTimes(1);
      const [text, label, go] = mocks.toast.mock.calls[0];
      expect([text, label]).toEqual(["Workflow „Nocne szukanie błędów” czeka na Twoje sprawdzenie.", "Zobacz"]);
      go();
      expect(mocks.navigate).toHaveBeenCalledWith({ to: "/workflow", search: { flow: "nocne-bledy", project: PROJECT } });
    });

    it("does not come when the card is on the screen or the owner is not to be disturbed", async () => {
      await show(<><FlowCard project={PROJECT} id="nocne-bledy" /><Notice /></>);
      await wait();
      await show(<Notice quiet />);
      await wait();
      expect(mocks.toast).not.toHaveBeenCalled();
    });
  });
});
