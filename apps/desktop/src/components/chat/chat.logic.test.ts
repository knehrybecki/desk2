// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import { emptyChat } from "@/lib/chatModel";
import type { ThreadMeta } from "@/lib/chatStore";
import { Component, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";

function screen(mirror = true, patch: Partial<ThreadMeta> = {}) {
  const tr = makeTr("pl");
  const actions: ChatPaneProps["actions"] = { send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn() };
  const toast = vi.fn();
  const logic = new Component({ thread: { meta: { id: "tile:p-claude-0", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: "p-claude-0", mirror, ...patch }, chat: emptyChat() }, files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: true, actions, tr, toast });
  const view = () => logic.renderVals() as { models: { id: string; on: boolean; use: () => Promise<void> }[]; efforts: { on: boolean }[]; model: string; effortName: string; canConfigure: boolean };
  const html = () => renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), view(), tr)));
  return { logic, view, html, actions, toast };
}

describe("attachments in the composer", () => {
  const file = new File(["x"], "image.png", { type: "image/png" });
  const image = (path: string) => ({ path, external: true, image: "aGVq" });
  type Vals = {
    draft: string;
    attachments: { path: string; mark: string; remove: () => void }[];
    paste: (e: unknown) => void;
    drop: (e: unknown) => void;
    dragOver: (e: unknown) => void;
    dropping: boolean;
    send: () => void;
  };
  function composer(id: string) {
    const s = screen(false, { id });
    let n = 0;
    const attachFiles = vi.fn(async (files: File[]) => files.map(() => image(`/p/${++n}.png`)));
    s.logic.props.actions.attachFiles = attachFiles;
    const paste = (files: File[], text = "") => {
      const e = { preventDefault: vi.fn(), clipboardData: { files, getData: () => text } };
      vals().paste(e);
      return e.preventDefault;
    };
    const vals = () => s.logic.renderVals() as unknown as Vals;
    return { ...s, attachFiles, paste, vals };
  }

  it("takes a pasted image, marks it in the text and sends it", async () => {
    const c = composer("att-1");
    expect(c.paste([file])).toHaveBeenCalled();
    await vi.waitFor(() => expect(c.vals().attachments).toHaveLength(1));
    expect(c.vals().draft).toBe("[Obraz #1] ");
    c.vals().send();
    expect(c.actions.send).toHaveBeenCalledWith("[Obraz #1]", [image("/p/1.png")]);
    expect(c.vals().attachments).toHaveLength(0);
  });
  it("lets the browser paste text", () => {
    const c = composer("att-2");
    expect(c.paste([], "tekst")).not.toHaveBeenCalled();
    expect(c.attachFiles).not.toHaveBeenCalled();
  });
  it("waits with sending until the image is read", async () => {
    const c = composer("att-3");
    c.paste([file]);
    expect(c.html()).toContain("Wczytuję plik");
    c.vals().send();
    expect(c.actions.send).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(c.actions.send).toHaveBeenCalledWith("[Obraz #1]", [image("/p/1.png")]));
    expect(c.html()).not.toContain("Wczytuję plik");
  });
  it("numbers the marks again when an image is removed", async () => {
    const c = composer("att-4");
    c.paste([file, file]);
    await vi.waitFor(() => expect(c.vals().attachments.map((a) => a.mark)).toEqual(["#1", "#2"]));
    c.vals().attachments[0].remove();
    expect(c.vals().draft).toBe("[Obraz #1] ");
    expect(c.vals().attachments).toMatchObject([{ path: "/p/2.png", mark: "#1" }]);
  });
  it("takes dropped files but not a dragged tile", async () => {
    const c = composer("att-5");
    const drag = (types: string[]) => ({ preventDefault: vi.fn(), dataTransfer: { types, files: [file], dropEffect: "" } });
    const tile = drag(["text/plain"]);
    c.vals().dragOver(tile);
    c.vals().drop(tile);
    expect(tile.preventDefault).not.toHaveBeenCalled();
    c.vals().dragOver(drag(["Files"]));
    expect(c.vals().dropping).toBe(true);
    c.vals().drop(drag(["Files"]));
    expect(c.vals().dropping).toBe(false);
    await vi.waitFor(() => expect(c.vals().attachments).toHaveLength(1));
    expect(c.attachFiles).toHaveBeenCalledWith([file], "drop");
  });
  it("keeps the unsent message when the owner looks at another conversation", async () => {
    const c = composer("att-6");
    c.paste([file]);
    await vi.waitFor(() => expect(c.vals().attachments).toHaveLength(1));
    const back = composer("att-6");
    expect(back.vals()).toMatchObject({ draft: "[Obraz #1] ", attachments: [{ path: "/p/1.png" }] });
    expect(composer("att-7").vals()).toMatchObject({ draft: "", attachments: [] });
    back.vals().send();
    expect(composer("att-6").vals()).toMatchObject({ draft: "", attachments: [] });
  });
});

describe("/resume", () => {
  const composer = (id: string, busy = false) => {
    const s = screen(false, { id });
    const openHistory = vi.fn();
    Object.assign(s.logic.props.actions, { openHistory, enqueue: vi.fn(), queue: {} });
    s.logic.props.thread.chat.busy = busy;
    const send = (text: string) => {
      s.logic.setState({ drafts: { [id]: text } });
      (s.logic as unknown as { submit: () => void }).submit();
      return s.logic.state.drafts[id];
    };
    return { ...s, openHistory, send };
  };

  it("opens the history of sessions instead of sending, also while the agent works", () => {
    const c = composer("resume-1", true);
    expect(c.send("/resume")).toBe("");
    expect(c.openHistory).toHaveBeenLastCalledWith("");
    c.send(" /resume  filtr zamówień ");
    expect(c.openHistory).toHaveBeenLastCalledWith("filtr zamówień");
    expect(c.actions.send).not.toHaveBeenCalled();
    expect(c.logic.props.actions.enqueue).not.toHaveBeenCalled();
  });

  it("sends everything else", () => {
    const c = composer("resume-2");
    for (const text of ["/resumes", "napisz /resume", "/compact", "/resume\nale to jest treść"]) c.send(text);
    expect(c.actions.send).toHaveBeenCalledTimes(4);
    expect(c.openHistory).not.toHaveBeenCalled();
  });
});

describe("Claude terminal model picker", () => {
  it("shows the regular composer controls for a mirror, but never permissions or Codex", () => {
    const s = screen();
    expect(s.html()).toContain("class=\"model-pick\"");
    expect(s.html()).not.toContain("aria-label=\"Uprawnienia:");
    expect(s.view().models.map((m: { id: string }) => m.id)).toEqual(["opus", "sonnet"]);
    expect(s.view().models.every((m: { on: boolean }) => !m.on)).toBe(true);
    expect(s.view().efforts.every((e: { on: boolean }) => !e.on)).toBe(true);
    expect(s.view().model).toBe("Model z terminala");
    expect(s.view().effortName).toBe("Wysiłek z terminala");
  });
  it("uses terminal evidence, including values not offered by the catalog, without guessing", () => {
    const s = screen(true, { mirrorModel: "claude-opus-4-6", mirrorEffort: "xhigh" });
    expect(s.view().model).toBe("claude-opus-4-6");
    expect(s.view().effortName).toBe("Bardzo wysoki");
    expect(s.view().efforts.every((e: { on: boolean }) => !e.on)).toBe(true);
    expect(screen(true, { mirrorModel: "sonnet", mirrorEffort: "max" }).view().model).toBe("Sonnet 5.5");
  });
  it("uses the existing refusal toast on a busy turn", async () => {
    const s = screen();
    vi.mocked(s.actions.configure).mockReturnValue(false);
    await s.view().models[1].use();
    expect(s.toast).toHaveBeenCalledWith("Poczekaj, aż agent skończy odpowiedź");
  });
  it("leaves headless model, effort and permission controls unchanged", () => {
    const s = screen(false, { modelIdx: 2 });
    expect(s.view().model).toBe("GPT-6.3-Astra");
    expect(s.view().canConfigure).toBe(true);
    expect(s.view().models).toHaveLength(7);
    expect(s.view().effortName).toBe("Wysoki");
  });
  it("shows live native status text inside the inline composer bar when present", () => {
    const tr = makeTr("pl");
    const actions: ChatPaneProps["actions"] = {
      send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true),
      setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(),
      startLiveCall: vi.fn(), liveActive: true, liveState: "listening",
      liveText: "Słucham po polsku — mów teraz (Antigravity Live)",
    };
    const logic = new Component({
      thread: { meta: { id: "c1", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: false, createdAt: 0, tile: null, mirror: false }, chat: emptyChat() },
      files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: false, actions, tr, toast: vi.fn(),
    });
    const vals = logic.renderVals() as { liveStatusLabel: string };
    expect(vals.liveStatusLabel).toBe("Słucham po polsku — mów teraz (Antigravity Live)");
    const html = renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), logic.renderVals(), tr)));
    expect(html).not.toContain("live-inline-orb");
    expect(html).toContain('data-live-state="listening"');
  });
  it("preserves each turn's own agent & model badge even after switching models", () => {
    const tr = makeTr("pl");
    const actions: ChatPaneProps["actions"] = {
      send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true),
      setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(),
    };
    const chat = emptyChat();
    chat.turns = [
      { id: "u1", role: "user", text: "siema", attachments: [], at: 1000 },
      {
        id: "a1", role: "agent",
        blocks: [{ kind: "text", text: "You've hit your weekly limit" }],
        running: false, interrupted: false, at: 1001, endedAt: 5001,
        error: "You've hit your weekly limit",
        agent: "claude", model: "Opus 5.6",
      },
      { id: "u2", role: "user", text: "teraz codex", attachments: [], at: 6000 },
      {
        id: "a2", role: "agent",
        blocks: [{ kind: "text", text: "Cześć z Codexa!" }],
        running: false, interrupted: false, at: 6001, endedAt: 7001,
        error: null,
        agent: "codex", model: "GPT-6.3-Astra",
      },
    ];
    // Current thread picker switched to Gemini — old turns MUST keep Claude & Codex!
    const logic = new Component({
      thread: {
        meta: {
          id: "c2", title: "Test", modelIdx: 0, effort: 2, perm: "ask",
          cwd: "/p", projectPath: "/p", projectName: "p", started: false, createdAt: 0,
          tile: null, mirror: false,
          selectedModel: { agent: "gemini", program: "agy", id: "gemini-neon", name: "Gemini Neon", efforts: [], effort: null },
        },
        chat,
      },
      files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: false, agyInstalled: true,
      actions, tr, toast: vi.fn(),
    });
    const vals = logic.renderVals() as { turns: { agentTurn: boolean; agent?: string; model?: string; hasText?: boolean; showMetaActions?: boolean }[] };
    const agentTurns = vals.turns.filter((t) => t.agentTurn);
    expect(agentTurns[0]).toMatchObject({ agent: "claude", model: "Opus 5.6", hasText: false, showMetaActions: true });
    expect(agentTurns[1]).toMatchObject({ agent: "codex", model: "GPT-6.3-Astra", hasText: true, showMetaActions: true });
  });
});
