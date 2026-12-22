// @vitest-environment happy-dom
import type { Artifact, ArtifactEvent } from "@desk2/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component, type ChatPaneProps } from "@/components/chat/chat.logic";
import template from "@/components/chat/chat.tpl.html?raw";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { ARTIFACT_NOW, artifactOf, artifactVersion } from "@/lib/artifactFixture";
import { emptyChat, type Block, type Turn } from "@/lib/chatModel";

const mocks = vi.hoisted(() => ({ all: [] as unknown[], changed: new Set<(e: unknown) => void>(), toast: vi.fn(), tauri: true }));
vi.mock("@/lib/api", () => ({
  isTauriRuntime: () => mocks.tauri,
  api: {
    artifactList: vi.fn(async () => mocks.all),
    artifactDecide: vi.fn(),
    artifactRestore: vi.fn(),
    onArtifact: vi.fn(async (cb: (e: unknown) => void) => (mocks.changed.add(cb), () => void mocks.changed.delete(cb))),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string, scheme: string) => `${scheme}://localhost/${path}`, invoke: vi.fn() }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ hiddenSessions: [] }) }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: "pl" }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { api } from "@/lib/api";
import { ArtifactCard } from "./ArtifactCard";
import { ArtifactViewer } from "./ArtifactViewer";
import { closeArtifact, openArtifact, useArtifactNotice } from "./artifactData";
import { artifactsIn, artifactsOf } from "./found";

const ID = "koszyk-na-telefonie-1a2b3c";
const answer = (more: Record<string, unknown> = {}) => JSON.stringify({ artifact: ID, card: true, format: "html", kind: "mockup", name: "Koszyk", new: true, next: "Karta jest już pokazana.", state: "review", version: 1, ...more });
const call = (id: string, more: Partial<Extract<Block, { kind: "tool" }>> = {}): Block => ({ kind: "tool", id, name: "mcp__desk__save_artifact", input: "{}", status: "ok", output: answer(), ...more });
const turn = (id: string, blocks: Block[], at = 1): Turn => ({ id, role: "agent", blocks, running: false, interrupted: false, at, endedAt: at + 1, error: null });

describe("artifacts in a conversation", () => {
  const found = (...blocks: Block[]) => artifactsIn(blocks).map((a) => `${a.id} ${a.version}`);

  it("saving and going back make a card, reading and a repeated save do not", () => {
    expect(found(call("1"), call("2", { name: "restore_artifact", output: answer({ version: 3 }) }))).toEqual([`${ID} 1`, `${ID} 3`]);
    expect(found({ kind: "subagent", id: "s", agent: "Explore", status: "done", children: [call("1")] })).toHaveLength(1);
    expect(found(call("1", { output: answer({ new: false }) }))).toEqual([]);
    expect(found(call("1", { name: "mcp__desk__read_artifact" }), call("2", { name: "Bash" }), { kind: "text", text: answer() })).toEqual([]);
    expect(found(call("1", { status: "error" }), call("2", { status: "running", output: undefined }), call("3", { output: "Podaj nazwę." }))).toEqual([]);
  });

  it("is found inside a script, the way Codex calls tools", () => {
    const script = { name: "exec", input: "const r = await tools.mcp__desk__save_artifact({name, content});\ntext(r.content[0].text)" };
    const said = (text: string) => JSON.stringify([{ type: "input_text", text: "Script completed" }, { type: "input_text", text }]);
    expect(found(call("1", { ...script, output: said(answer()) }))).toEqual([`${ID} 1`]);
    expect(found(call("1", { ...script, output: said(JSON.stringify({ content: [{ type: "text", text: answer() }] })) }))).toEqual([`${ID} 1`]);
    expect(found(call("1", { ...script, input: "tools.exec_command({cmd:'ls'})", output: said(answer()) }))).toEqual([]);
  });

  it("is found where the agent only calls it a command, the way Antigravity does", () => {
    const input = (tool: string) => JSON.stringify({ Arguments: { content: '<p title="save_artifact">' }, ServerName: "desk", ToolName: tool, title: `MCP Tool ${tool}` });
    expect(found(call("1", { name: "Bash", input: input("save_artifact") }))).toEqual([`${ID} 1`]);
    expect(found(call("1", { name: "Bash", input: '{"title":"MCP Tool save_artifact"}' }))).toEqual([`${ID} 1`]);
    expect(found(call("1", { name: "Bash", input: input("read_artifact") }))).toEqual([]);
    expect(found(call("1", { name: "Bash", input: '{"command":"cat save_artifact.json"}' }))).toEqual([]);
  });

  it("a file belongs to the turn it was written in, of its own terminal", () => {
    const file = (tile: string | null, at: number) => artifactOf([artifactVersion(1, { atMs: at, author: { agent: "pi", session: tile ?? "", tile, via: "file" } })]);
    const turns: Turn[] = [turn("a", [], 100), { id: "u", role: "user", text: "x", attachments: [], at: 200 } as Turn, turn("b", [], 210)];
    expect(artifactsOf(turns, "sklep-pi-1", [file("sklep-pi-1", 150)])).toEqual([[{ id: ID, version: 1 }], [], []]);
    expect(artifactsOf(turns, "sklep-pi-1", [file("sklep-pi-1", 900)])[2]).toHaveLength(1);
    for (const other of [file("sklep-pi-2", 150), file(null, 150), file("sklep-pi-1", 50), artifactOf([artifactVersion(1, { atMs: 150 })])])
      expect(artifactsOf(turns, "sklep-pi-1", [other]).flat()).toEqual([]);
    expect(artifactsOf(turns, null, [file(null, 150)]).flat()).toEqual([]);
  });

  it("only the newest version in the conversation is a card", () => {
    const tr = (text: string) => text;
    const actions: ChatPaneProps["actions"] = { send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn() };
    const logic = new Component({
      thread: { meta: { id: "c", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: null, mirror: false }, chat: { ...emptyChat(), turns: [turn("t1", [call("1")]), turn("t2", [call("2", { output: answer({ version: 2 }) })])] } },
      files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: false, actions, tr, lang: "pl", toast: vi.fn(), artifactCard: (id) => createElement("b", null, `KARTA ${id}`),
    });
    const out = renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), logic.renderVals(), tr)));
    expect(out.match(/KARTA/g)).toHaveLength(1);
    expect(out.indexOf("Wcześniejsza wersja")).toBeLessThan(out.indexOf("KARTA"));
  });
});

describe("on the screen", () => {
  let host: HTMLDivElement;
  let root: Root;
  const flush = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const step = async (work: () => void) => {
    await act(async () => work());
    await act(flush);
  };
  const show = (node: ReactNode) => step(() => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>));
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(name));
  const click = (name: string) => step(() => button(name)!.click());
  const frame = () => host.querySelector<HTMLIFrameElement>(".art-page iframe")!;
  const say = (a: Artifact, saved = true) => step(() => mocks.changed.forEach((fn) => fn({ ...a, saved } satisfies ArtifactEvent)));
  const type = (value: string) =>
    step(() => {
      const field = host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

  const one = artifactOf([artifactVersion(1)]);
  const two = artifactOf([artifactVersion(1), artifactVersion(2, { note: "Większy przycisk" })]);
  const decided = (verdict: "accepted" | "changes", note = "") => artifactOf([artifactVersion(1), artifactVersion(2, { decision: { verdict, note, atMs: ARTIFACT_NOW } })]);

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    localStorage.clear();
    mocks.changed.clear();
    mocks.all = [two];
    mocks.tauri = true;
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
  });

  it("the card shows what the artifact is now and opens it", async () => {
    await show(<><ArtifactCard id={ID} /><ArtifactViewer locked={false} /></>);
    expect(host.textContent).toContain("Koszyk na telefonie");
    expect(host.textContent).toContain("Do oceny");
    const thumb = host.querySelector<HTMLIFrameElement>(".art-thumb iframe")!;
    expect([thumb.getAttribute("src"), thumb.getAttribute("sandbox")]).toEqual([`deskartifact://localhost/${ID}/2/still`, ""]);
    await say(decided("changes", "Za mały tekst"), false);
    expect(host.textContent).toContain("Za mały tekst");
    await click("Otwórz");
    expect(host.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it("a page gets scripts and nothing else, and never the origin of Desk", async () => {
    await show(<ArtifactViewer locked={false} />);
    await step(() => openArtifact(ID));
    expect([frame().getAttribute("src"), frame().getAttribute("sandbox")]).toEqual([`deskartifact://localhost/${ID}/2/live`, "allow-scripts"]);
  });

  it("says when an artifact is gone", async () => {
    mocks.all = [];
    await show(<ArtifactCard id={ID} />);
    expect(host.textContent).toContain("Tego artefaktu nie ma już w Desku.");
  });

  it("the decision is about the version on the screen, also when a newer one comes", async () => {
    mocks.all = [one];
    vi.mocked(api.artifactDecide).mockRejectedValueOnce("W międzyczasie powstała nowsza wersja.");
    await show(<ArtifactViewer locked={false} />);
    await step(() => openArtifact(ID));
    await click("Akceptuję");
    expect(api.artifactDecide).toHaveBeenCalledWith(ID, 1, "accepted", "");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("nowsza wersja");
    await say(two);
    expect(frame().getAttribute("src")).toContain("/1/live");
    expect(button("Akceptuję")).toBeUndefined();
    await click("Pokaż najnowszą");
    expect(frame().getAttribute("src")).toContain("/2/live");
    vi.mocked(api.artifactDecide).mockResolvedValueOnce(decided("accepted"));
    await click("Akceptuję");
    expect(api.artifactDecide).toHaveBeenLastCalledWith(ID, 2, "accepted", "");
    expect(host.textContent).toContain("Zaakceptowana");
    expect(button("Akceptuję")).toBeUndefined();
  });

  it("a correction needs words, and can be taken back", async () => {
    vi.mocked(api.artifactDecide).mockResolvedValueOnce(decided("changes", "Większy tekst")).mockResolvedValueOnce(two);
    await show(<ArtifactViewer locked={false} />);
    await step(() => openArtifact(ID));
    await click("Do poprawy");
    expect(button("Zapisz uwagę")!.disabled).toBe(true);
    await type("  Większy tekst ");
    await click("Zapisz uwagę");
    expect(api.artifactDecide).toHaveBeenCalledWith(ID, 2, "changes", "Większy tekst");
    expect(host.querySelector(".art-said")!.textContent).toBe("Większy tekst");
    await click("Cofnij decyzję");
    expect(api.artifactDecide).toHaveBeenLastCalledWith(ID, 2, null, "");
    expect(host.querySelector(".art-said")).toBeNull();
  });

  it("goes back to an older version, which becomes the newest", async () => {
    vi.mocked(api.artifactRestore).mockResolvedValueOnce(artifactOf([...two.versions, artifactVersion(3, { restoredFrom: 1 })]));
    await show(<ArtifactViewer locked={false} />);
    await step(() => openArtifact(ID));
    await step(() => {
      const select = host.querySelector("select")!;
      select.value = "1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(frame().getAttribute("src")).toContain("/1/live");
    await click("Przywróć tę wersję");
    expect(api.artifactRestore).toHaveBeenCalledWith(ID, 1);
    expect(frame().getAttribute("src")).toContain("/3/live");
    expect(button("Akceptuję")).toBeTruthy();
  });

  it("a document is only looked at", async () => {
    mocks.all = [artifactOf([artifactVersion(1)], { kind: "document", format: "markdown" })];
    await show(<ArtifactViewer locked={false} />);
    await step(() => openArtifact(ID));
    expect(button("Akceptuję")).toBeUndefined();
    expect(frame()).toBeTruthy();
  });

  it("a page that took Desk down opens without its scripts", async () => {
    localStorage.setItem("desk2.artifact.running", `${ID}/2`);
    await show(<ArtifactViewer locked={false} />);
    await step(() => openArtifact(ID));
    expect([frame().getAttribute("src"), frame().getAttribute("sandbox")]).toEqual([`deskartifact://localhost/${ID}/2/still`, ""]);
    await click("Uruchom skrypty");
    expect(frame().getAttribute("src")).toContain("/live");
    expect(localStorage.getItem("desk2.artifact.running")).toBe(`${ID}/2`);
    await step(() => closeArtifact());
    expect(localStorage.getItem("desk2.artifact.running")).toBeNull();
  });

  it("nothing is shown while Desk is locked", async () => {
    await show(<ArtifactViewer locked />);
    await step(() => openArtifact(ID));
    expect(host.querySelector("iframe")).toBeNull();
  });

  describe("the notice", () => {
    const Notice = ({ quiet = false }: { quiet?: boolean }) => (useArtifactNotice(quiet, 10), null);
    const later = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));

    it("comes once for a new version that is nowhere to be seen, and opens it", async () => {
      await show(<Notice />);
      await step(() => [one, two].forEach((a) => mocks.changed.forEach((fn) => fn({ ...a, saved: true }))));
      await later();
      expect(mocks.toast).toHaveBeenCalledTimes(1);
      expect(mocks.toast.mock.calls[0].slice(0, 2)).toEqual(["Makieta „Koszyk na telefonie” czeka na Twoją ocenę.", "Zobacz"]);
      await show(<ArtifactViewer locked={false} />);
      await step(() => mocks.toast.mock.calls[0][2]());
      expect(frame()).toBeTruthy();
    });

    it("does not come for a decision, next to the card, or when Desk is locked", async () => {
      await show(<Notice />);
      await say(two, false);
      await later();
      await show(<Notice quiet />);
      await say(two);
      await later();
      await show(<><ArtifactCard id={ID} /><Notice /></>);
      await say(two);
      await later();
      expect(mocks.toast).not.toHaveBeenCalled();
    });
  });
});
