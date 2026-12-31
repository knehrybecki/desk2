import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component } from "./sessions.logic";
import { buildSesModel } from "../sessionsModel";
import type { Layout, Project, SessionInfo, SessionState } from "@desk2/protocol";
import { setAcpAgents } from "@/lib/tileChat";
import { focusQuietly } from "@/lib/quietFocus";
import { makeTr } from "@/i18n/tpl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import template from "./sessions.tpl.html?raw";
import { readFileSync } from "node:fs";
// Node has no frames: what waits for one runs at once.
globalThis.requestAnimationFrame = (run: FrameRequestCallback) => { run(0); return 0; };
globalThis.cancelAnimationFrame = () => {};
const styles = readFileSync(new URL("../../styles/sessions.css", import.meta.url), "utf8");

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeController(actionOverrides: Record<string, unknown> = {}, extraProps: Record<string, unknown> = {}) {
  const toast = vi.fn();
  const actions: Record<string, any> = {
    open: vi.fn(async () => {}),
    reopen: vi.fn(async () => {}),
    closeProject: vi.fn(),
    closeSession: vi.fn(),
    sleepSession: vi.fn(),
    showSessions: vi.fn(async () => {}),
    restoreClosed: vi.fn(),
    focus: vi.fn(),
    rename: vi.fn(),
    setAutostart: vi.fn(async () => {}),
    loadBranches: vi.fn(async () => ["main"]),
    switchBranch: vi.fn(async () => {}),
    setFont: vi.fn(),
    listFiles: vi.fn(async () => ["README.md", "src/index.ts"]),
    readProjectFile: vi.fn(async (_proj: string, rel: string) => ({ absPath: `/p/${rel}`, text: `content:${rel}` })),
    saveProjectFile: vi.fn(async () => {}),
    showNativeFile: vi.fn(async () => {}),
    openBrowser: vi.fn(),
    closeBrowser: vi.fn(),
    hideNativePreview: vi.fn(),
    closeNativePreview: vi.fn(),
    reveal: vi.fn(async () => {}),
    createWorktree: vi.fn(async (_p: string, branch: string) => ({ path: `/p-worktrees/session/_/${branch}`, branch })),
    openRole: vi.fn(),
    ...actionOverrides,
  };
  const props = {
    model: {
      projects: [
        {
          id: "/p/app",
          name: "app",
          hostId: "local",
          color: "#00f",
          path: "/p/app",
          branch: "main",
          branches: [],
          dirty: false,
          auto: false,
          lane: 0,
          inGrid: true,
          empty: false,
          collapsed: false,
          approvalPending: false,
          weight: 1,
          worktrees: [{ id: "/p/app", branch: "main", path: "/p/app", main: true, open: true }],
        },
      ],
      sessions: [
        {
          id: "s1",
          slug: "s1",
          projId: "/p/app",
          wtId: "/p/app",
          agent: "claude",
          name: "Claude Code",
          model: "Claude Code",
          shortModel: "Claude",
          title: "Claude",
          status: "idle",
          age: "",
          elapsed: 0,
        },
      ],
    },
    actions,
    go: vi.fn(),
    toast,
    tr: (s: string, vars?: Record<string, string | number>) =>
      vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : s,
    activeSlug: "s1",
    fontSize: 12,
    keys: {},
    isTauri: true,
    overlayOpen: false,
    ...extraProps,
  };
  const c = new Component(props) as any;
  c.renderVals();
  return { c, actions, toast };
}

function makeKeyEvent(over: Record<string, unknown>) {
  const ev = {
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    target: { tagName: "INPUT" },
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation: vi.fn(),
    ...over,
  };
  return ev;
}

describe("sessions.logic controller regressions", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      location: { hash: "" },
      matchMedia: () => ({ matches: true }),
      getSelection: () => "selected text",
    });
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      clipboard: { writeText: vi.fn(async () => {}) },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["claude", "codex"])("switches a %s tile between chat and terminal without restarting it", (agent) => {
    const { c } = makeController();
    c.state.sessions[0].agent = agent;
    const html = () => renderToStaticMarkup(renderTemplate(compile(template), c.renderVals(), (text: string) => text));
    c.renderVals().gearToChat();
    expect(html()).toContain('data-chat="s1"');
    expect(html()).not.toContain('data-xterm="s1"');
    c.renderVals().gearToTerm();
    expect(html()).toContain('data-xterm="s1"');
    expect(html()).not.toContain('data-chat="s1"');
  });

  it.each(["codex", "gemini", "agy", "antigravity"])("offers two views for the same %s tile", (agent) => {
    const { c, actions } = makeController();
    c.state.sessions[0].agent = agent;
    c.renderVals().gearToChat();
    const pane = () => c.buildPane(c.state.sessions[0], c.state.projects[0], true, [], null);
    expect(pane().chat).toBe(true);
    c.renderVals().gearToTerm();
    expect(pane().terminal).toBe(true);
    expect(actions.open).not.toHaveBeenCalled();
  });

  it.each(["claude", "codex"])("shows the chat of %s also without tmux", (agent) => {
    const { c } = makeController({}, { persistent: false });
    Object.assign(c.state.sessions[0], { agent, view: "chat" });
    const html = renderToStaticMarkup(renderTemplate(compile(template), c.renderVals(), (text: string) => text));
    expect(html).toContain('data-chat="s1"');
    expect(html).not.toContain('data-xterm="s1"');
  });

  it.each([["shell", true], ["custom", true], ["shell", false]] as const)(
    "keeps %s in the terminal when chat is unavailable (tmux %s)", (agent, persistent) => {
      for (const lang of ["pl", "en"] as const) {
        const tr = makeTr(lang);
        const { c } = makeController({}, { tr, persistent });
        Object.assign(c.state.sessions[0], { agent, view: "chat" });
        c.setState({ barMenu: true });
        const html = renderToStaticMarkup(renderTemplate(compile(template), c.renderVals(), tr));
        expect(html).toContain(lang === "pl" ? "Czat niedostępny dla tego agenta" : "Chat unavailable for this agent");
        expect(html).toContain('data-xterm="s1"');
        expect(html).not.toContain('data-chat="s1"');
      }
    },
  );

  it.each([
    ["pl", "Przywróć projekt", "Usuń z listy. Folder na dysku zostaje."],
    ["en", "Restore project", "Remove from the list. The folder stays on disk."],
  ] as const)("offers restore and removal without a main branch row in %s", (lang, restore, tip) => {
    const tr = makeTr(lang);
    const removeProject = vi.fn();
    const { c } = makeController({ removeProject }, { tr, closed: [{ kind: "project", path: "/p/app" }] });
    const project = c.props.model.projects[0];
    c.props.model = { projects: [{ ...project, empty: true }], sessions: [] };
    const vals = c.renderVals();
    const row = vals.hosts[0].projects[0];
    expect(row.nodes).toEqual([]);
    const html = renderToStaticMarkup(renderTemplate(compile(template), vals, tr));
    expect(html).toContain(restore);
    expect(html).toContain(`title="${tip}"`);
    row.remove();
    expect(removeProject).toHaveBeenCalledWith("/p/app", "app");
  });

  it.each(["sleeping", "hidden"] as const)("keeps the branch of a project with a %s session", (state) => {
    const { c } = makeController({ removeProject: vi.fn() });
    const { projects, sessions } = c.props.model;
    c.props.model = {
      projects: [{ ...projects[0], empty: true, hidden: state === "hidden" ? ["s1"] : [] }],
      sessions: state === "sleeping" ? [{ ...sessions[0], slept: true }] : [],
    };
    const row = c.renderVals().hosts[0].projects[0];
    expect(row.nodes.map((w: any) => w.branch)).toEqual(["main"]);
    expect(row.canRemove).toBe(false);
    if (state === "sleeping") expect(row.nodes[0].sessions[0].slept).toBe(true);
    else expect(row.reopenText).toBe("Pokaż projekt");
  });

  it("the time of work does not count twice the seconds since the last reading", () => {
    const { c } = makeController();
    const work = { ...c.state.sessions[0], status: "working", elapsed: 60, readAt: Date.now() - 5000 };
    c.state.tick = 100;
    c.state.sessions = [work];
    expect(JSON.stringify(c.renderVals())).toMatch(/Pracuje 1 min 0[56] s/);
  });

  it("keeps the worktree actions reachable in a project with no sessions", () => {
    const closeWorktree = vi.fn();
    const { c } = makeController({ closeWorktree, removeProject: vi.fn() });
    const project = c.props.model.projects[0];
    c.props.model = { projects: [{ ...project, empty: true, worktrees: [
      ...project.worktrees,
      { id: "/w/gone", path: "/w/gone", branch: "gone", label: "gone", missing: true },
      { id: "/w/topic", path: "/w/topic", branch: "topic" },
    ] }], sessions: [] };
    const row = c.renderVals().hosts[0].projects[0];
    expect(row.nodes.map((w: any) => w.branch)).toEqual(["gone", "topic"]);
    expect(row.nodes[0].missing).toBe(true);
    row.nodes[0].close();
    expect(closeWorktree).toHaveBeenCalledWith("/w/gone", "gone");
    expect(row.canRemove).toBe(true);
  });

  it("keeps the tree still when Desk picks another session, and scrolls to the one a person goes to", () => {
    const { c } = makeController();
    const [first] = c.props.model.sessions;
    const list = (...ids: string[]) => ({ ...c.props.model, sessions: ids.map((id) => ({ ...first, id, slug: id })) });
    const scrollIntoView = vi.fn();
    const row = { scrollIntoView, closest: () => null };
    c.rootEl = { querySelector: () => ({ querySelector: () => row, querySelectorAll: () => [] }) };
    const show = (activeSlug: string | null, model = c.props.model) => {
      scrollIntoView.mockClear();
      c.props = { ...c.props, activeSlug, model };
      c.renderVals();
      c.revealFocused();
      return scrollIntoView.mock.calls.length;
    };

    expect(show("s3", list("s1", "s2", "s3"))).toBe(1);
    // ⌘⇧Q: the focused session leaves the list before anything else says which one comes next.
    expect(show("s3", list("s1", "s2"))).toBe(0);
    expect(show("s1")).toBe(0);
    expect(show("s2")).toBe(1);
    focusQuietly("s1");
    expect(show("s1")).toBe(0);
    expect(show("s2")).toBe(1);
    expect(show("s1")).toBe(1);
  });

  it("leaves out a branch whose sessions all stand under the one that gave them work", () => {
    const { c } = makeController();
    const project = c.props.model.projects[0];
    const lead = c.props.model.sessions[0];
    const wt = (name: string, more = {}) => ({ id: `/w/${name}`, branch: `feat/${name}`, path: `/w/${name}`, main: false, open: true, ...more });
    const sess = (id: string, folder: string, parent?: string) => ({ ...lead, id, slug: id, wtId: folder, parent });
    c.props.model = {
      projects: [{ ...project, worktrees: [...project.worktrees, wt("kid"), wt("own"), wt("gone", { missing: true }), wt("empty")] }],
      sessions: [lead, sess("k", "/w/kid", "s1"), sess("o", "/w/own"), sess("o2", "/w/own", "s1"), sess("g", "/w/gone", "s1")],
    };
    const rows = c.renderVals().hosts[0].projects[0].nodes;
    expect(rows.map((w: any) => w.branch)).toEqual(["main", "feat/own", "feat/gone", "feat/empty"]);
    expect(rows[0].sessions.map((x: any) => x.id)).toEqual(["s1", "k", "o2", "g"]);
    // Its branch is still told, by the session itself.
    expect(rows[0].sessions[1].tooltip).toContain("feat/kid");
  });

  it("puts a swarm under the Manager that started it, and above the sessions once that one is closed", () => {
    const { c } = makeController();
    const projId = c.props.model.projects[0].id;
    const row = vi.fn((id: string, shortcut: string, _on: boolean, _open: () => void, depth: number) => createElement("i", { key: id }, `${id} ${shortcut} ${depth}`));
    c.props.swarms = { list: [{ id: "own", projId }, { id: "led", projId, manager: "s1" }, { id: "left", projId, manager: "gone" }], shown: null, row };
    const text = (slot: any) => renderToStaticMarkup(createElement("div", null, slot));
    const [main] = c.renderVals().hosts[0].projects[0].nodes;
    expect(text(main.swarms)).toMatch(/own \S+ 0.*left \S+ 0/);
    expect(text(main.swarms)).not.toContain("led");
    expect(text(main.sessions[0].swarms)).toMatch(/^<div><i>led \S+ 1<\/i><\/div>$/);
  });

  it("crowns the avatar of a session in Manager mode instead of calling it the lead", () => {
    const helpers = [{ id: "h", name: "x", task: "t", status: "running" }];
    for (const [lang, manager, lead] of [["pl", "Kierownik", "główna"], ["en", "Manager", "lead"]] as const) {
      const tr = makeTr(lang);
      const openHelper = vi.fn();
      const { c } = makeController({}, { tr, openHelper });
      const html = () => renderToStaticMarkup(renderTemplate(compile(template), c.renderVals(), tr));
      expect(html()).not.toContain("se-crown");
      // On as soon as the mode is, also before it has any session under it.
      c.state.sessions[0].manager = true;
      expect(html()).toContain(`class="se-crown" role="img" aria-label="${manager}" title="${manager}"`);
      c.state.sessions[0].helpers = helpers;
      expect(html()).not.toContain(`<span class="se-lead">${lead}</span>`);
      expect(html()).toContain('<button type="button" class="se-helper row"');
      c.state.sessions[0].manager = false;
      expect(html()).not.toContain("se-crown");
      expect(html()).toContain(`<span class="se-lead">${lead}</span>`);
    }
  });

  it("says under a session why its tests do not run yet", () => {
    const open = vi.fn();
    const queued = { s1: { text: "Testy czekają:", reason: "zajęte 2 z 2", time: "2 min", tip: "Testy", open } };
    const { c } = makeController({}, { queued });
    const html = () => renderToStaticMarkup(renderTemplate(compile(template), c.renderVals(), (text: string) => text));
    c.state.sessions[0].status = "working";
    expect(html()).toMatch(/pp-queue.*Testy czekają: <span class="muted">zajęte 2 z 2<\/span>/s);
    expect(html()).toContain('data-status="queued" aria-label="czeka w kolejce"');
    expect(html()).toContain("w kolejce");
    // A question of the agent matters more.
    c.state.sessions[0].status = "waiting";
    expect(html()).not.toContain("pp-queue");
  });

  it("says how long a session works everywhere it has a place for that", () => {
    const { c } = makeController();
    Object.assign(c.state.sessions[0], { status: "working", elapsed: 65 });
    const html = renderToStaticMarkup(renderTemplate(compile(template), c.renderVals(), (text: string) => text));
    // The head of the frame and the head of the tile; the styles show one of them.
    expect(html.match(/<span class="se-tick thinking">[^<]*/g)).toEqual(Array(2).fill('<span class="se-tick thinking">Pracuje 1 min 05 s'));
  });

  it("keeps the single Claude tile header visible when it contains an account label", () => {
    const { c } = makeController();
    c.state.sessions[0].accountName = "Studio test";
    const html = renderToStaticMarkup(renderTemplate(compile(template), c.renderVals(), (text: string) => text));
    expect(html).toContain('class="sess-head" data-account="true"');
    expect(html).toContain("Studio test");
    expect(styles).toContain(".sess-head:not([data-account=true]):has(.se-agents[data-many=false]){display:none}");
  });
  it("keeps the buttons of a session in the cloud in sight under long words", () => {
    const rule = (name: string) => new RegExp(`^\\.se \\.${name}\\{([^}]*)\\}`, "m").exec(styles)?.[1] ?? "";
    expect(rule("approve-bar")).toMatch(/flex:0 1 auto;min-height:0;max-height:\d+%/);
    expect(rule("se-question")).toContain("min-height:0;overflow:auto");
    expect(rule("se-decision")).toContain("flex:none");
  });
  it("routes the account label and shortcut to the selected tile, including terminal focus", () => {
    const switchAccount = vi.fn();
    const { c } = makeController({ switchAccount });
    c.state.sessions[0].accountName = "Studio test";
    const pane = c.buildPane(c.state.sessions[0], c.state.projects[0], true, [], null);
    expect(pane.showAccount).toBe(true);
    expect(pane.accountName).toBe("Studio test");
    pane.switchAccount();
    expect(switchAccount).toHaveBeenLastCalledWith("s1");
    const event = makeKeyEvent({ key: "A", metaKey: true, shiftKey: true, target: { tagName: "TEXTAREA", closest: () => ({}) } });
    c.handleKeyDown(event);
    expect(event.defaultPrevented).toBe(true);
    expect(switchAccount).toHaveBeenCalledTimes(2);
    c.props.overlayOpen = true;
    c.handleKeyDown(makeKeyEvent({ key: "A", metaKey: true, shiftKey: true }));
    expect(switchAccount).toHaveBeenCalledTimes(2);
  });

  it("opens the browser beside the session without any address, so it shows the start page and not localhost", () => {
    const { c, actions } = makeController();
    c.runShortcutAction("preview");
    expect(actions.openBrowser).toHaveBeenLastCalledWith(undefined);
    expect(c.state.mode).toBe("full");

    c.props.browserOpen = true;
    c.runShortcutAction("preview");
    expect(actions.closeBrowser).toHaveBeenCalledTimes(1);
    expect(actions.openBrowser).toHaveBeenCalledTimes(1);
  });

  it("sends a web address from the file preview to the browser and keeps relative paths as project files", async () => {
    const { c, actions } = makeController();
    c.enterPreview();
    await new Promise((r) => setTimeout(r, 0));
    const enter = (value: string) => {
      c.renderVals().typePreviewUrl({ target: { value } });
      c.renderVals().previewUrlKey(makeKeyEvent({ key: "Enter" }));
    };

    enter("private/report.md");
    expect(actions.openBrowser).not.toHaveBeenCalled();
    expect(actions.readProjectFile).toHaveBeenCalledWith("/p/app", "private/report.md");

    enter("javascript:alert(1)");
    expect(c.state.pvError).not.toBe("");
    expect(actions.openBrowser).not.toHaveBeenCalled();

    enter("https://example.com/a");
    expect(actions.openBrowser).toHaveBeenLastCalledWith("https://example.com/a");
    expect(c.state.mode).toBe("full");
  });

  it("never overwrites file B buffer with delayed save completion from file A, and keeps newer edits on A", async () => {
    const saveA = deferred<void>();
    const { c } = makeController({
      saveProjectFile: vi.fn(() => saveA.promise),
    });
    c.setState({
      mode: "preview",
      previewKind: "md",
      pvProjectPath: "/p/app",
      pvRelPath: "a.md",
      pvAbsPath: "/p/app/a.md",
      pvText: "A-old",
      pvDraft: "A-new",
      pvEdit: true,
    });

    const savePromise = c.savePreviewFile();
    // Switch to file B before A's save resolves.
    c.setState({
      pvRelPath: "b.md",
      pvAbsPath: "/p/app/b.md",
      pvText: "B-content",
      pvDraft: "",
      pvEdit: false,
    });

    saveA.resolve();
    await savePromise;

    expect(c.state.pvRelPath).toBe("b.md");
    expect(c.state.pvText).toBe("B-content");
    expect(c.state.pvEdit).toBe(false);
    expect(c.state.pvSaving).toBe(false);

    // Stay on A but type newer text while save is in flight: preserve newer draft.
    const saveA2 = deferred<void>();
    c.props.actions.saveProjectFile = vi.fn(() => saveA2.promise);
    c.setState({
      pvRelPath: "a.md",
      pvAbsPath: "/p/app/a.md",
      pvText: "A-v1",
      pvDraft: "A-v2",
      pvEdit: true,
    });
    const savePromise2 = c.savePreviewFile();
    c.setState({ pvDraft: "A-v3" });
    saveA2.resolve();
    await savePromise2;
    expect(c.state.pvText).toBe("A-v2");
    expect(c.state.pvDraft).toBe("A-v3");
    expect(c.state.pvEdit).toBe(true);
    expect(c.state.pvSaving).toBe(false);
  });

  it("re-enables alive on StrictMode mount -> unmount -> mount so async results complete", async () => {
    const wt = deferred<{ path: string; branch: string }>();
    const files = deferred<string[]>();
    const { c } = makeController({
      listFiles: vi.fn(() => files.promise),
      createWorktree: vi.fn(() => wt.promise),
    });

    c.componentDidMount();
    c.setState({ mode: "preview", previewKind: "md", wtModal: true, wtQuery: "feat/fix", wtSource: "branch" });
    const listP = c.loadPreviewFiles("/p/app", "md");
    const wtP = c.createWorktree();
    c.componentWillUnmount();
    c.componentDidMount();
    expect(c.state.wtBusy).toBe(true);
    expect(c.state.pvLoading).toBe(true);

    files.resolve(["README.md"]);
    wt.resolve({ path: "/p-worktrees/session/feat/fix", branch: "feat/fix" });
    await Promise.all([listP, wtP]);

    expect(c.state.pvLoading).toBe(false);
    expect(c.state.pvRelPath).toBe("README.md");
    expect(c.state.wtBusy).toBe(false);
  });

  it("shows README when selecting Markdown before the first listing finishes, and hides the previous picture on empty category", async () => {
    const files = deferred<string[]>();
    const { c, actions } = makeController({
      listFiles: vi.fn(() => files.promise),
    });
    c.setState({ mode: "preview", previewKind: "img" });

    const listP = c.loadPreviewFiles("/p/app", "img");
    c.selectPreviewKind("md");
    files.resolve(["README.md", "src/index.ts", "logo.png"]);
    await listP;
    await Promise.resolve();

    expect(c.state.pvRelPath).toBe("README.md");
    expect(c.state.pvText).toBe("content:README.md");

    // Show a native picture, then switch to an empty category (csv).
    c.selectPreviewKind("img");
    c.syncNativePreview();
    expect(actions.showNativeFile).toHaveBeenLastCalledWith("/p/app", "logo.png");
    actions.hideNativePreview.mockClear();

    c.selectPreviewKind("csv");
    expect(actions.hideNativePreview).toHaveBeenCalledTimes(1);
    expect(c.state.pvRelPath).toBe("");
  });

  it("exposes only implemented worktree controls and honors base branch", async () => {
    const { c, actions } = makeController();
    const vals = c.renderVals();
    expect(vals.wtHosts.map((h: { id: string }) => h.id)).toEqual(["local"]);
    expect(vals.wtSources.map((s: { label: string }) => s.label)).not.toContain("GitHub");

    c.setState({ wtModal: true, wtProj: "/p/app", wtSource: "branch", wtQuery: "feat/login", wtBase: "release" });
    await c.createWorktree();
    expect(actions.createWorktree).toHaveBeenCalledWith("/p/app", "feat/login", "release", "claude");
  });

  it("opens no session while the new worktree waits for its disk, and says so", async () => {
    const { c, actions, toast } = makeController(
      { createWorktree: vi.fn(async (_p: string, branch: string) => ({ path: "", branch, waiting: "agents" })) },
      { worktreesOnDisk: () => "/Volumes/agents/app-worktrees" },
    );
    c.setState({ wtModal: true, wtProj: "/p/app", wtSource: "branch", wtQuery: "feat/login" });
    expect(c.renderVals().wtPathPreview).toBe("/Volumes/agents/app-worktrees/session/feat/login");
    await c.createWorktree();
    expect(actions.open).not.toHaveBeenCalled();
    expect([c.state.wtBusy, c.state.wtModal]).toEqual([false, false]);
    expect(toast.mock.calls.at(-1)![0]).toContain("Czeka na dysk „agents”");
  });

  it("pairs the lens toolbar foreground with a window surface even on a dark terminal", () => {
    const bar = /\.lens-bar\{([^}]*)\}/.exec(styles)?.[1];
    expect(bar).toContain("background:var(--elevated)");
    expect(bar).toContain("color:var(--fg)");
  });

  it("fires keyboard handlers once and closes only the topmost layer on Escape", () => {
    const { c, toast } = makeController();
    c.setState({ mode: "preview", pvEdit: true, pvDraft: "unsaved draft", wtModal: true, wtQuery: "" });
    const vals = c.renderVals();

    // Simulate bubbling from wtInputKey -> root handleKeyDown on empty Cmd+Enter.
    const enterEv = makeKeyEvent({ metaKey: true, key: "Enter" });
    vals.wtInputKey(enterEv);
    c.handleKeyDown(enterEv);
    expect(toast).toHaveBeenCalledTimes(1);

    // Simulate bubbling from wtInputKey -> root handleKeyDown on Escape.
    const escEv = makeKeyEvent({ key: "Escape" });
    vals.wtInputKey(escEv);
    c.handleKeyDown(escEv);
    expect(c.state.wtModal).toBe(false);
    expect(c.state.pvEdit).toBe(true);
    expect(c.state.pvDraft).toBe("unsaved draft");
  });

  it("never emits success toasts when clipboard or autostart persistence fails", async () => {
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      clipboard: { writeText: vi.fn(async () => { throw new Error("clipboard denied"); }) },
    });
    const { c, toast } = makeController({
      setAutostart: vi.fn(async () => { throw new Error("disk full"); }),
    });
    const vals = c.renderVals();
    vals.copySelection();
    await new Promise((r) => setTimeout(r, 0));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toContain("clipboard denied");

    toast.mockClear();
    c.setState({ moreMenuId: "/p/app" });
    c.renderVals().moreToggleAuto();
    await new Promise((r) => setTimeout(r, 0));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toContain("disk full");
  });

  it("handles forwarded mac_keys shortcut actions for close and kill", () => {
    const { c, actions } = makeController();
    expect(c.runShortcutAction("kill")).toBe(true);
    // ⌘⇧Q always asks, ⌘Q puts to sleep.
    expect(actions.closeSession).toHaveBeenLastCalledWith("s1", true);
    expect(c.runShortcutAction("close")).toBe(true);
    expect(actions.sleepSession.mock.calls).toEqual([["s1"]]);
    expect(actions.closeSession).toHaveBeenCalledOnce();
  });

  it("✕ of a tile and its menu ask about the project, ✕ of a tab about its session; none closes by itself", () => {
    const { c, actions } = makeController();
    const vals = c.renderVals();
    vals.lanes[0].frames[0].close();
    expect(actions.closeProject).toHaveBeenLastCalledWith("/p/app", "app");
    vals.tabs[0].close();
    expect(actions.closeSession).toHaveBeenLastCalledWith("s1");
    c.setState({ moreMenuId: "/p/app" });
    c.renderVals().moreAskKill();
    expect(actions.closeProject).toHaveBeenCalledTimes(2);
    expect(c.state.moreMenuId).toBeNull();
    expect(actions.kill).toBeUndefined();
  });

  it("an empty project shows its hidden sessions or restores the closed ones before it offers a new one", async () => {
    const { c, actions } = makeController();
    const base = c.props.model;
    const empty = (hidden: string[]) => ({ projects: [{ ...base.projects[0], empty: true, inGrid: false, hidden }], sessions: [] });
    const tree = () => c.renderVals().hosts[0].projects[0];
    c.props = { ...c.props, model: empty(["s1", "s2"]) };
    expect(tree().reopenText).toBe("Pokaż projekt");
    tree().reopen();
    expect(actions.showSessions).toHaveBeenCalledWith(["s1", "s2"]);

    c.props = { ...c.props, model: empty([]), closed: [{ id: "one", kind: "session", path: "/p/app", name: "Sesja" }, { id: "all", kind: "project", path: "/p/app", name: "app" }] };
    expect(tree().reopenText).toBe("Przywróć projekt");
    tree().reopen();
    expect(actions.restoreClosed).toHaveBeenCalledWith("all");
    expect(c.renderVals().restoreText).toBe("Przywróć sesję Sesja");

    c.props = { ...c.props, model: empty([]), closed: [] };
    expect(tree().reopenText).toBe("Otwórz sesję");
    expect(c.renderVals().noClosed).toBe(true);
    tree().reopen();
    expect(actions.reopen).toHaveBeenCalledWith("/p/app");
  });

  it("wakes sleeping terminal sessions when clicking Open session in the list or header (L-10)", () => {
    const wakeProject = vi.fn(async () => {});
    const { c, actions } = makeController({ wakeProject });
    const base = c.props.model;
    const sleepingShell = { ...base.sessions[0], agent: "shell", slept: true };
    c.props = {
      ...c.props,
      model: {
        projects: [{ ...base.projects[0], empty: true, inGrid: false, hidden: [] }],
        sessions: [sleepingShell],
      },
    };
    const vals = c.renderVals();
    const projItem = vals.hosts[0].projects[0];
    expect(projItem.reopenText).toBe("Otwórz sesję");
    // Sidebar list "Otwórz sesję" wakes the sleeping terminal instead of only focusing the closed frame.
    projItem.reopen();
    expect(wakeProject).toHaveBeenCalledWith("/p/app");
    expect(actions.reopen).not.toHaveBeenCalled();

    // Frame header "Otwórz sesję" also calls wakeProject.
    wakeProject.mockClear();
    const frame = vals.lanes[0]?.[0];
    if (frame) {
      frame.reopen();
      expect(wakeProject).toHaveBeenCalledWith("/p/app");
    }
  });

  it("an agent without its terminal shows its chat and cannot be switched to a terminal", () => {
    const { c } = makeController({}, { persistent: true });
    const base = c.props.model;
    c.props = { ...c.props, model: { ...base, sessions: [{ ...base.sessions[0], orphan: true }] } };
    c.renderVals();
    expect(c.state.sessions[0].view).toBe("chat");
    c.setSessionView("s1", "term");
    expect(c.state.sessions[0].view).toBe("chat");
  });

  it("shows the chat of an agent from the catalog, where its delegated task went, and not the empty terminal under it", () => {
    const vibe = { id: "mistral-vibe", acp: true, acpModes: true, installed: true };
    const { c } = makeController();
    const base = c.props.model;
    c.props = { ...c.props, model: { ...base, sessions: [{ ...base.sessions[0], agent: "mistral-vibe" }] } };
    try {
      setAcpAgents([vibe]);
      c.renderVals();
      const [session] = c.state.sessions;
      expect(session.view).toBe("chat");
      expect(c.canChat(session)).toBe(true);
      setAcpAgents([{ ...vibe, acp: false }]);
      expect(c.canChat(session)).toBe(false);
    } finally {
      setAcpAgents([]);
    }
  });

  it("⌘Q and ⌘⇧Q act on the selected tab only, like the old Desk, when a tile has several", async () => {
    const { c, actions } = makeController({}, { activeSlug: "s2" });
    const base = c.props.model;
    const s2 = { ...base.sessions[0], id: "s2", slug: "s2", agent: "shell", name: "Terminal", title: "Terminal" };
    c.props = { ...c.props, model: { ...base, sessions: [...base.sessions, s2] } };
    c.renderVals();
    c.setState({ focusedSess: "s2", focusedProj: "/p/app" });

    expect(c.runShortcutAction("close")).toBe(true);
    expect(c.runShortcutAction("kill")).toBe(true);
    expect(actions.sleepSession.mock.calls).toEqual([["s2"]]);
    expect(actions.closeSession.mock.calls).toEqual([["s2", true]]);
    expect(actions.closeProject).not.toHaveBeenCalled();
    expect(c.runShortcutAction("restore")).toBe(true);
    expect(actions.restoreClosed).toHaveBeenCalledOnce();
  });

  it("a session that falls asleep gives the focus to the next awake one of its project; one opened asleep keeps it", () => {
    const { c } = makeController();
    const base = c.props.model;
    const one = base.sessions[0];
    const other = { ...one, id: "s0", slug: "s0", projId: "/p/zzz" };
    const s2 = { ...one, id: "s2", slug: "s2" };
    const show = (activeSlug: string | null, sessions: unknown[]) => {
      c.props = { ...c.props, activeSlug, model: { ...base, sessions } };
      c.renderVals();
      return c.state.focusedSess;
    };
    expect(show("s1", [other, one, s2])).toBe("s1");
    expect(show(null, [other, { ...one, slept: true }, s2])).toBe("s2");
    expect(show("s1", [other, { ...one, slept: true }, s2])).toBe("s1");
    expect(show("s1", [other, { ...one, slept: true }, { ...s2 }])).toBe("s1");
  });

  it("shows a session asked for from outside the tree in the focused pane of a split, like a click in the tree", () => {
    const { c } = makeController();
    const base = c.props.model;
    const [s2, s3] = ["s2", "s3"].map((id) => ({ ...base.sessions[0], id, slug: id }));
    c.props = { ...c.props, model: { ...base, sessions: [...base.sessions, s2, s3] } };
    c.renderVals();
    c.setState({ mode: "full", split: true, pairA: "s1", pairB: "s2", focusedSess: "s2" });
    // A link to a session in the chat changes only the active session.
    c.props = { ...c.props, activeSlug: "s3" };
    c.renderVals();
    expect([c.state.pairA, c.state.pairB, c.state.focusedSess]).toEqual(["s1", "s3", "s3"]);
    // One that is on the screen already moves nothing.
    c.props = { ...c.props, activeSlug: "s1" };
    c.renderVals();
    expect([c.state.pairA, c.state.pairB, c.state.focusedSess]).toEqual(["s1", "s3", "s1"]);
  });

  it("routes shortcuts from xterm's hidden textarea without consuming plain Escape", () => {
    const { c, actions } = makeController();
    const target = { tagName: "TEXTAREA", closest: (name: string) => name === ".xterm" ? target : null };
    c.handleKeyDown(makeKeyEvent({ key: "t", metaKey: true, target }));
    expect(actions.open).toHaveBeenLastCalledWith("/p/app", "shell");
    const escape = makeKeyEvent({ key: "Escape", target });
    c.handleKeyDown(escape);
    expect(escape.defaultPrevented).toBe(false);
  });

  it("brings back a closed session also from the field of a chat, which has the focus after closing", () => {
    const restoreClosed = vi.fn();
    const { c } = makeController({ restoreClosed });
    c.handleKeyDown(makeKeyEvent({ key: "T", metaKey: true, shiftKey: true, target: { tagName: "TEXTAREA", value: "", closest: () => null } }));
    expect(restoreClosed).toHaveBeenCalledTimes(1);
  });

  it("⌘1–9 selects the matching session even if another tab is already selected", () => {
    const { c, actions } = makeController();
    const base = c.props.model;
    const second = { ...base.sessions[0], id: "s2", slug: "s2", title: "Terminal" };
    c.props = { ...c.props, model: { ...base, sessions: [...base.sessions, second] } };
    c.renderVals();
    c.handleKeyDown(makeKeyEvent({ key: "2", code: "Digit2", metaKey: true, target: { tagName: "DIV" } }));
    expect(actions.focus).toHaveBeenLastCalledWith("s2");
    expect(c.state.activeTabByProj["/p/app"]).toBe("s2");
    c.handleKeyDown(makeKeyEvent({ key: "1", code: "Digit1", metaKey: true, target: { tagName: "DIV" } }));
    expect(actions.focus).toHaveBeenLastCalledWith("s1");
  });

  it("⌘T opens a terminal in the active worktree, or the user's home with no active tile", () => {
    const { c, actions } = makeController({}, { home: "/home/user" });
    const base = c.props.model;
    c.props = { ...c.props, model: { ...base, sessions: [{ ...base.sessions[0], wtId: "/p/worktree" }] } };
    c.renderVals();
    c.runShortcutAction("terminal");
    expect(actions.open).toHaveBeenLastCalledWith("/p/worktree", "shell");
    c.props = { ...c.props, model: { ...base, sessions: [] } };
    c.renderVals();
    c.runShortcutAction("terminal");
    expect(actions.open).toHaveBeenLastCalledWith("/home/user", "shell");
  });

  it("⌘W closes the preview back to the previously active full-screen view", () => {
    const { c } = makeController();
    c.setState({ mode: "full", split: true });
    c.enterPreview();
    expect(c.state.mode).toBe("preview");
    c.runShortcutAction("preview");
    expect(c.state.mode).toBe("full");
    expect(c.state.split).toBe(true);
  });

  it("exposes Lead and Worker buttons on normal sessions, disabled with reason when no workflow exists", () => {
    const noWf = makeController({}, { workflows: [], workflowStatus: "ready" });
    const noWfFrame = noWf.c.renderVals().lanes[0].frames[0];
    expect(noWfFrame.panes[0].worker).toBe(false);
    expect(noWfFrame.leadDisabled).toBe(true);
    expect(noWfFrame.workerDisabled).toBe(true);
    expect(noWfFrame.hasRoleReason).toBe(true);
    expect(noWfFrame.roleReason).toBe("Brak workflow dla tego projektu.");
    expect(noWfFrame.leadTitle).toBe("Brak workflow dla tego projektu.");
    expect(noWfFrame.workerTitle).toBe("Brak workflow dla tego projektu.");
    noWfFrame.openLead();
    noWfFrame.openWorker();
    expect(noWf.actions.openRole).not.toHaveBeenCalled();
    expect(noWf.toast).toHaveBeenCalledTimes(2);

    // Loading and error states also stay disabled with honest reasons.
    const loadingCtrl = makeController({}, { workflows: [], workflowStatus: "loading" });
    const loadingFrame = loadingCtrl.c.renderVals().lanes[0].frames[0];
    expect(loadingFrame.leadDisabled).toBe(true);
    expect(loadingFrame.roleReason).toBe("Sprawdzam workflow projektu…");

    const errorCtrl = makeController({}, { workflows: [], workflowStatus: "error" });
    const errorFrame = errorCtrl.c.renderVals().lanes[0].frames[0];
    expect(errorFrame.leadDisabled).toBe(true);
    expect(errorFrame.roleReason).toBe("Nie udało się wczytać workflow.");

    // Two normal projects in the board: focused project /p/app has no workflow, /p/other has one.
    const multi = makeController(
      {},
      {
        workflows: [
          {
            id: "wf-other",
            projectPath: "/p/other",
            nodes: [
              { id: "lead", role: "Lider", mode: "read-only" },
              { id: "tests", role: "Worktree", mode: "worktree" },
            ],
          },
        ],
        workflowStatus: "ready",
        model: {
          projects: [
            {
              id: "/p/app",
              name: "app",
              hostId: "local",
              color: "#00f",
              path: "/p/app",
              branch: "main",
              branches: [],
              dirty: false,
              auto: false,
              lane: 0,
              inGrid: true,
              empty: false,
              collapsed: false,
              approvalPending: false,
              weight: 1,
              worktrees: [{ id: "/p/app", branch: "main", path: "/p/app", main: true, open: true }],
            },
            {
              id: "/p/other",
              name: "other",
              hostId: "local",
              color: "#0f0",
              path: "/p/other",
              branch: "main",
              branches: [],
              dirty: false,
              auto: false,
              lane: 1,
              inGrid: true,
              empty: false,
              collapsed: false,
              approvalPending: false,
              weight: 1,
              worktrees: [{ id: "/p/other", branch: "main", path: "/p/other", main: true, open: true }],
            },
          ],
          sessions: [
            {
              id: "s1",
              slug: "s1",
              projId: "/p/app",
              wtId: "/p/app",
              agent: "claude",
              name: "Claude Code",
              model: "Claude Code",
              shortModel: "Claude",
              title: "Claude",
              status: "idle",
              age: "",
              elapsed: 0,
            },
            {
              id: "s2",
              slug: "s2",
              projId: "/p/other",
              wtId: "/p/other",
              agent: "codex",
              name: "Codex",
              model: "Codex",
              shortModel: "Codex",
              title: "Codex",
              status: "idle",
              age: "",
              elapsed: 0,
            },
          ],
        },
      },
    );
    multi.c.setState({ mode: "grid" });
    const multiVals = multi.c.renderVals();
    const appFrame = multiVals.lanes[0].frames[0];
    const otherFrame = multiVals.lanes[1].frames[0];
    expect(appFrame.leadDisabled).toBe(true);
    expect(otherFrame.leadDisabled).toBe(false);
    expect(otherFrame.workerDisabled).toBe(false);
    expect(otherFrame.hasRoleReason).toBe(false);
    expect(otherFrame.leadTitle).toBe("Otwórz węzeł lidera w Workflow");
    expect(otherFrame.workerTitle).toBe("Otwórz węzeł workera w Workflow");
    otherFrame.openLead();
    otherFrame.openWorker();
    expect(multi.actions.openRole).toHaveBeenNthCalledWith(1, "lead", "s2");
    expect(multi.actions.openRole).toHaveBeenNthCalledWith(2, "worker", "s2");
  });

  it("resolves app.vue, Main.java, and docs/readme locally via backend and never navigates over HTTP", async () => {
    const { c, actions } = makeController({
      readProjectFile: vi.fn(async (_proj: string, rel: string) => {
        if (rel === "docs/readme") throw new Error("missing file");
        return { absPath: `/p/${rel}`, text: `file:${rel}` };
      }),
    });
    c.setState({ mode: "preview", pvFiles: [], pvFilesProj: "" });

    for (const rel of ["app.vue", "Main.java", "docs/readme"]) {
      c.renderVals().typePreviewUrl({ target: { value: rel } });
      c.renderVals().previewUrlKey(makeKeyEvent({ key: "Enter" }));
      await new Promise((r) => setTimeout(r, 0));
    }

    expect(actions.openBrowser).not.toHaveBeenCalled();
    expect(actions.readProjectFile).toHaveBeenNthCalledWith(1, "/p/app", "app.vue");
    expect(actions.readProjectFile).toHaveBeenNthCalledWith(2, "/p/app", "Main.java");
    expect(actions.readProjectFile).toHaveBeenNthCalledWith(3, "/p/app", "docs/readme");
    expect(c.state.pvError).toContain("missing file");
  });

  it("toasts rename success only after save resolves and reports errors on failure", async () => {
    const ok = deferred<void>();
    const { c, toast } = makeController({
      rename: vi.fn(() => ok.promise),
    });
    c.setState({ renamingId: "/p/app", rename: "Nowa" });
    c.renderVals().renameKey(makeKeyEvent({ key: "Enter" }));
    expect(toast).not.toHaveBeenCalled();

    ok.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toBe("Zmieniono nazwę na Nowa.");

    toast.mockClear();
    const fail = deferred<void>();
    c.props.actions.rename = vi.fn(() => fail.promise);
    c.setState({ renamingId: "/p/app", rename: "Błąd" });
    c.renderVals().renameKey(makeKeyEvent({ key: "Enter" }));
    expect(toast).not.toHaveBeenCalled();

    fail.reject(new Error("save failed"));
    await new Promise((r) => setTimeout(r, 0));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toContain("save failed");
  });

  it("shows why the file list could not be read", async () => {
    const { c } = makeController({
      listFiles: vi.fn(async () => {
        throw new Error("git ls-files failed");
      }),
    });
    c.setState({ mode: "preview" });
    await c.loadPreviewFiles("/p/app", "md");
    expect(c.state.pvError).toContain("git ls-files failed");
    expect(c.state.pvLoading).toBe(false);
  });

  it("clears lastNativeKey on unmount so remount re-opens the native preview", () => {
    const { c, actions } = makeController();
    c.componentDidMount();
    c.setState({ mode: "preview", previewKind: "img", pvProjectPath: "/p/app", pvRelPath: "logo.png" });
    c.syncNativePreview();
    expect(actions.showNativeFile).toHaveBeenCalledTimes(1);
    expect(c.lastNativeKey).not.toBe("");

    c.componentWillUnmount();
    expect(c.lastNativeKey).toBe("");
    expect(actions.closeNativePreview).toHaveBeenCalledTimes(1);

    c.componentDidMount();
    c.syncNativePreview();
    expect(actions.showNativeFile).toHaveBeenCalledTimes(2);
  });

  it("clears terminal openWork when background tasks finish or the session sleeps", () => {
    const project: Project = { path: "/p/app", name: "app", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 0 };
    const session: SessionInfo = { slug: "app-claude-1", path: "/p/app", agent: "claude", instance: 0 };
    const baseLayout = { lanes: [], autostart: [], titles: {}, colors: {}, runs: {} } as unknown as Layout;
    const makeModel = (background: { id: string; name: string }[], asleep = false) => {
      const states: SessionState[] = [{ slug: session.slug, state: "idle", event: "Stop", ts: 100, message: null, sessionId: null, background }];
      const layout = asleep
        ? { ...baseLayout, slept: [{ slug: session.slug, path: session.path, agent: session.agent, instance: session.instance }] }
        : baseLayout;
      return buildSesModel({
        projects: [project],
        sessions: asleep ? [] : [session],
        hidden: [],
        states,
        branches: new Map([["/p/app", "main"]]),
        layout,
        now: 105_000,
      });
    };

    const { c } = makeController({}, { model: makeModel([{ id: "t1", name: "cargo test" }]), activeSlug: session.slug });
    c.sync();
    expect(c.state.sessions[0].openWork).toBe(true);
    expect(c.lookOf(c.state.sessions[0])).toBe("background");

    // Background task finishes: openWork must clear instead of sticking from prevS.
    c.props.model = makeModel([]);
    c.sync();
    expect(c.state.sessions[0].openWork).toBe(false);
    expect(c.lookOf(c.state.sessions[0])).toBe("idle");

    // Turn openWork back on, then put the session to sleep: openWork must also clear.
    c.props.model = makeModel([{ id: "t2", name: "pnpm build" }]);
    c.sync();
    expect(c.lookOf(c.state.sessions[0])).toBe("background");

    c.props.model = makeModel([{ id: "t2", name: "pnpm build" }], true);
    c.sync();
    expect(c.state.sessions[0].slept).toBe(true);
    expect(c.state.sessions[0].openWork).toBe(false);
    expect(c.lookOf(c.state.sessions[0])).toBe("idle");
  });

  it("restores the saved active session once it arrives after non-tmux startup restore instead of staying on a sleeping shell (N-5)", () => {
    const homeProj: Project = { path: "/Users/tester", name: "tester", lastActiveMs: 1, isGit: false, worktreeOf: null, claudeSessions: 0 };
    const sklepProj: Project = { path: "/Users/tester/sklep-test", name: "sklep-test", lastActiveMs: 2, isGit: true, worktreeOf: null, claudeSessions: 0 };
    const sleptShell = { slug: "tester-shell-0", path: homeProj.path, agent: "shell", instance: 0 };
    const restoredClaude: SessionInfo = { slug: "sklep-test-claude-1", path: sklepProj.path, agent: "claude", instance: 1 };
    const layout = { lanes: [], autostart: [], titles: {}, colors: {}, runs: {}, slept: [sleptShell] } as unknown as Layout;

    // Startup before restore_resume completes: only the sleeping shell is in the model.
    const initialModel = buildSesModel({
      projects: [homeProj, sklepProj],
      sessions: [],
      hidden: [],
      states: [],
      branches: new Map(),
      layout,
      now: 1000,
    });
    const { c } = makeController({}, { model: initialModel, activeSlug: restoredClaude.slug, startupRestoring: true });
    c.sync();
    expect(c.state.focusedSess).toBe(sleptShell.slug);
    // A project with a sleeping session alone does not say meanwhile that it is closed.
    expect(c.renderVals()).toMatchObject({ noFrames: true, bringingBack: true, lanes: [] });

    // Once restore_resume brings back the saved active session, focus must switch to it.
    c.props.model = buildSesModel({
      projects: [homeProj, sklepProj],
      sessions: [restoredClaude],
      hidden: [],
      states: [],
      branches: new Map([[sklepProj.path, "main"]]),
      layout,
      now: 2000,
    });
    c.props.startupRestoring = false;
    c.sync();
    expect(c.state.focusedSess).toBe(restoredClaude.slug);
    expect(c.state.focusedProj).toBe(sklepProj.path);
  });

  it("chooses the same session again after Desk on the other computer has started anew and brought its sessions back one by one", () => {
    const proj: Project = { path: "C:\\sklep", name: "sklep", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 0 };
    const [first, chosen] = [1, 2].map((instance): SessionInfo => ({ slug: `sklep-claude-${instance}`, path: proj.path, agent: "claude", instance }));
    const layout = { lanes: [], autostart: [], titles: {}, colors: {}, runs: {} } as unknown as Layout;
    const model = (sessions: SessionInfo[]) => buildSesModel({ projects: [proj], sessions, hidden: [], states: [], branches: new Map(), layout, now: 1000 });
    const { c } = makeController({}, { model: model([first, chosen]), activeSlug: chosen.slug, peer: { only: "" } });
    c.sync();
    for (const sessions of [[], [first], [first, chosen]]) {
      c.props.model = model(sessions);
      c.sync();
    }
    expect(c.state.focusedSess).toBe(chosen.slug);
  });
});

// 2.0.19 went out with circles that stood still, so nobody saw who was working.
it("the circle of a working session turns, and the one of work in the background turns too", () => {
  for (const status of ["working", "background"]) expect(styles).toMatch(new RegExp(`\\.se-state\\[data-status=${status}\\] svg\\{[^}]*animation:se-spin [^}]*infinite`));
  const motion = readFileSync(new URL("../../../../../packages/ui/src/styles/motion.css", import.meta.url), "utf8");
  expect(motion).toContain("@keyframes se-spin{to{transform:rotate(360deg)}}");
});
