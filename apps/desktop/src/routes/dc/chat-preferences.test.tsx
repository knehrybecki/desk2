import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { Component as Options } from "./options.logic";
import { Component as Sessions } from "./sessions.logic";
import template from "./options.tpl.html?raw";

const agents = ["claude", "codex", "shell"].map((id) => ({ id, command: id, installed: id !== "codex", installable: false, builtin: true }));

function options(layout: Record<string, unknown> = {}) {
  const patchLayout = vi.fn(async () => {});
  const c = new Options({ tab: "chat", layout, agents, actions: { patchLayout }, tr: (s: string) => s });
  return { c, patchLayout };
}

function sessions(agent: string, layout: Record<string, unknown> = {}) {
  vi.stubGlobal("window", { location: { hash: "" } });
  const c: any = new Sessions({
    model: { projects: [], sessions: [{ id: "sample", slug: "sample", agent }] },
    layout, activeSlug: "sample", actions: {},
  });
  c.sync();
  return c;
}

afterEach(() => vi.unstubAllGlobals());

describe("chat defaults and saved options", () => {
  it("enables chat by default for installed agents with background chat support and keeps shell CLI-only", () => {
    const { c } = options();
    const v: any = c.renderVals();
    expect(v.is.chat).toBe(true);
    expect(v.chat.on).toBe(true);
    expect(v.chat.agents.map((a: any) => [a.name, a.chat, a.chatDisabled])).toEqual([
      ["Claude Code", true, false], ["shell", false, true],
    ]);
    const html = renderToStaticMarkup(renderTemplate(compile(template), v));
    expect(html).toContain("Czat i głos");
    expect(html).not.toContain("Nie zainstalowany.");
    expect(html).toContain("Dopasuj do terminala");
  });

  it("saves the master switch and per-agent choice through the layout action", async () => {
    const { c, patchLayout } = options({ launchModes: { codex: "cli" } });
    await c.renderVals().chat.toggle();
    expect(patchLayout).toHaveBeenLastCalledWith({ chatUi: false });
    await c.renderVals().chat.agents[0].asCli();
    expect(patchLayout).toHaveBeenLastCalledWith({ launchModes: { codex: "cli", claude: "cli" } });
    await c.renderVals().chat.agents[0].asChat();
    expect(patchLayout).toHaveBeenLastCalledWith({ launchModes: { codex: "cli", claude: "chat" } });
  });

  it("disables the whole agent list while chat is off, without erasing choices", async () => {
    const { c, patchLayout } = options({ chatUi: false, launchModes: { claude: "chat" } });
    const v = c.renderVals();
    expect(v.chat.agents.every((a: any) => a.chatDisabled && a.cliDisabled)).toBe(true);
    await v.chat.agents[0].asCli();
    expect(patchLayout).not.toHaveBeenCalled();
    await v.chat.toggle();
    expect(patchLayout).toHaveBeenLastCalledWith({ chatUi: true });
  });

  it("saves appearance controls and does not allow an unsupported tile chat", async () => {
    const { c, patchLayout } = options();
    await c.renderVals().chat.agents[1].asChat();
    expect(patchLayout).not.toHaveBeenCalled();
    await c.renderVals().chat.toggleMatch();
    expect(patchLayout).toHaveBeenLastCalledWith({ chatMatchTerminal: true });
    await c.renderVals().chat.contrastChange({ currentTarget: { value: "70" } });
    expect(patchLayout).toHaveBeenLastCalledWith({ chatContrast: 70 });
  });

  it("keeps the final slider value even if a previous layout save is still running", async () => {
    const { c, patchLayout } = options();
    let finish!: () => void;
    patchLayout.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = c.renderVals().chat.contrastChange({ currentTarget: { value: "70" } });
    c.renderVals().chat.contrastChange({ currentTarget: { value: "80" } });
    c.renderVals().chat.contrastChange({ currentTarget: { value: "90" } });
    expect(c.renderVals().chat.contrast).toBe(90);
    finish();
    await first;
    expect(patchLayout).toHaveBeenLastCalledWith({ chatContrast: 90 });
  });
});

describe("new and restored session view", () => {
  it.each([
    ["claude", {}, "chat"],
    ["claude", { chatUi: false }, "term"],
    ["claude", { launchModes: { claude: "cli" } }, "term"],
    ["codex", { launchModes: { codex: "chat" } }, "chat"],
    ["codex", { launchModes: { codex: "cli" } }, "term"],
    ["shell", {}, "term"],
  ])("starts %s according to its real chat capability and saved options", (agent, layout, expected) => {
    expect(sessions(agent as string, layout as Record<string, unknown>).state.sessions[0].view).toBe(expected);
  });

  it("keeps a tile's manual choice across prop updates and resets it after closing", () => {
    const c = sessions("claude");
    c.setSessionView("sample", "term");
    c.props = { ...c.props, model: { ...c.props.model }, layout: { chatUi: true } };
    c.sync();
    expect(c.state.sessions[0].view).toBe("term");
    const model = c.props.model;
    c.props = { ...c.props, model: { projects: [], sessions: [] } };
    c.sync();
    c.props = { ...c.props, model };
    c.sync();
    expect(c.state.sessions[0].view).toBe("chat");
  });

  // A tile's chat is a conversation of its own: a workflow works in the terminal, so the chat would be empty.
  it("shows a workflow's session in its terminal, unless the owner picks the chat", () => {
    const c = sessions("claude");
    expect(c.state.sessions[0].view).toBe("chat");
    const update = (workflow: boolean) => {
      c.props = { ...c.props, model: { projects: [], sessions: [{ id: "sample", slug: "sample", agent: "claude", workflow }] } };
      c.sync();
      return c.state.sessions[0].view;
    };
    // The list of runs may come after the list of sessions.
    expect(update(true)).toBe("term");
    c.setSessionView("sample", "chat");
    expect(update(true)).toBe("chat");
  });

  // Desk gives the task to the chat or to the terminal by the same settings (`startsInChat`).
  it.each([
    ["claude", {}, "chat"],
    ["codex", {}, "chat"],
    ["gemini", {}, "chat"],
    ["opencode", {}, "chat"],
    ["claude", { chatUi: false }, "term"],
    ["claude", { launchModes: { claude: "cli" } }, "term"],
    ["shell", {}, "term"],
  ])("shows a session of %s that another one gave work to like one opened by hand (%o)", (agent, layout, expected) => {
    const c = sessions(agent as string, layout as Record<string, unknown>);
    c.props = { ...c.props, model: { projects: [], sessions: [{ id: "kid", slug: "kid", agent, parent: "sample" }] } };
    c.sync();
    expect(c.state.sessions[0].view).toBe(expected);
  });

  it("keeps a manual choice when returning from Options until the tile closes", () => {
    const c = sessions("claude");
    c.setSessionView("sample", "term");
    const remounted = new Sessions({ ...c.props, tileViews: c.tileViews });
    remounted.sync();
    expect(remounted.state.sessions[0].view).toBe("term");
  });
});
