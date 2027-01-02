// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { routeNativeDrop } from "@/lib/dropPath";
import { setPrefs } from "@/state/prefs";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import type { SlashCommand } from "@desk2/protocol";
import { emptyChat, type Block } from "@/lib/chatModel";
import type { ThreadMeta } from "@/lib/chatStore";
import { Component, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";

function screen(mirror = true, patch: Partial<ThreadMeta> = {}) {
  const tr = makeTr("pl");
  const actions: ChatPaneProps["actions"] = { send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn() };
  const toast = vi.fn();
  const logic = new Component({ thread: { meta: { id: "tile:p-claude-0", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: "p-claude-0", mirror, ...patch }, chat: emptyChat() }, files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: true, actions, tr, lang: "pl", toast });
  const view =() => logic.renderVals() as { models: { id: string; on: boolean; use: () => Promise<void> }[]; efforts: { on: boolean }[]; model: string; effortName: string; canConfigure: boolean };
  const html = () => renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), view(), tr)));
  return { logic, view, html, actions, toast };
}

it("shows a conversation whose settings were lost instead of taking the whole screen down", () => {
  const lost = { title: undefined, modelIdx: undefined, effort: undefined, perm: undefined, cwd: undefined, projectPath: undefined, projectName: undefined, createdAt: undefined };
  const s = screen(false, lost as unknown as Partial<ThreadMeta>);
  s.logic.props.thread.chat.turns = [
    { role: "user", id: "u1", text: "Popraw src/a.ts", attachments: [], at: 1 },
    { role: "agent", id: "a1", blocks: [{ kind: "text", text: "Zmieniłem `src/a.ts`." }, { kind: "tool", id: "t1", name: "Edit", input: JSON.stringify({ file_path: "/p/src/a.ts" }), output: "ok" } as unknown as Block], running: false, interrupted: false, at: 2, endedAt: 3, error: null },
  ];
  expect(s.html()).toContain("Popraw src/a.ts");
  expect((s.view() as unknown as { branchHeader: string }).branchHeader).toBe("git switch · empty");
});

it("the model button marks a pricier model, also for a screen reader", () => {
  setPrefs({ lang: "pl" });
  const on = (id: string, name: string) => screen(false, { selectedModel: { agent: "claude", id, name, efforts: ["high"], effort: "high" } }).html();
  const fable = on("claude-fable-5-2", "Fable 5.2");
  expect(fable).toMatch(/class="model-pick-name">Fable 5\.2<\/span><span class="price-mark"[^>]*wyjście 40 USD/);
  expect(fable).toMatch(/aria-label="Model Fable 5\.2, wysiłek [^"]*, droższy"/);
  const opus = on("claude-opus-5-6", "Opus 5.6");
  expect(opus).toContain("Opus 5.6");
  expect(opus).not.toMatch(/price-mark|droższy/);
});

it("keeps what was written when nothing can be sent from here, and says why (M-38)", () => {
  const s = screen(false);
  const draft = () => (s.logic.state as unknown as { drafts: Record<string, string> }).drafts["tile:p-claude-0"];
  const send = () => (s.logic.renderVals() as unknown as { send: () => void }).send();
  s.logic.setState({ drafts: { "tile:p-claude-0": "Popraw jeszcze test" } } as never);
  s.logic.props.blocked = "Folderu tej rozmowy już nie ma.";
  send();
  expect(s.toast).toHaveBeenCalledWith("Folderu tej rozmowy już nie ma.");
  expect(s.actions.send).not.toHaveBeenCalled();
  expect(draft()).toBe("Popraw jeszcze test");
  s.logic.props.blocked = "";
  send();
  expect(s.actions.send).toHaveBeenCalledWith("Popraw jeszcze test", []);
});

describe("cards of what happened beside the conversation", () => {
  const user = (at: number, text: string) => ({ role: "user" as const, id: String(at), text, attachments: [], at });
  const event = (at: number, text: string) => ({ at, id: `run-${at}`, card: createElement("b", null, text) });

  it("stand where they fall in time", () => {
    const s = screen(false);
    s.logic.props.thread.chat.turns = [user(10, "pierwsza"), user(30, "druga")];
    s.logic.props.events = [event(5, "karta A"), event(20, "karta B"), event(40, "karta C")];
    const html = s.html();
    const order = ["karta A", "pierwsza", "karta B", "druga", "karta C"].map((text) => html.indexOf(text));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("show in a conversation that has no message yet", () => {
    const s = screen(false);
    s.logic.props.events = [event(5, "karta A")];
    expect(s.html()).toContain("karta A");
    expect((s.view() as unknown as { empty: boolean }).empty).toBe(false);
  });

  it("brings a requested old run card into the conversation and keeps its place in time", () => {
    const s = screen(false);
    s.logic.props.thread.chat.turns = Array.from({ length: 40 }, (_, i) => user((i + 1) * 10, `wiadomość ${i + 1}`));
    s.logic.props.events = [event(5, "stara karta"), event(155, "nowa karta")];
    s.logic.props.focusRun = { id: "run-5" };
    const vals = s.logic.renderVals() as unknown as { turns: { event?: boolean; at: number; card?: ReactNode }[] };
    const cards = vals.turns.filter((turn) => turn.event);
    expect(cards.map((turn) => turn.at)).toEqual([5, 155]);
    expect(vals.turns.findIndex((turn) => turn.at === 5)).toBeLessThan(vals.turns.findIndex((turn) => turn.at === 10));
    expect(s.html()).toContain("stara karta");
    expect(s.html()).toContain("nowa karta");
  });

  it("keeps a requested visible run card once and keeps the rest of the visible window", () => {
    const s = screen(false);
    s.logic.props.thread.chat.turns = Array.from({ length: 40 }, (_, i) => user((i + 1) * 10, `wiadomość ${i + 1}`));
    s.logic.props.events = [event(5, "stara karta"), event(355, "świeża karta")];
    s.logic.props.focusRun = { id: "run-355" };
    s.logic.setState({ visibleLimit: 30 }); // what is on the screen a few frames after it opens
    const vals = s.logic.renderVals() as unknown as { turns: { event?: boolean; user?: boolean; at: number }[] };
    const cards = vals.turns.filter((turn) => turn.event);
    expect(cards.map((turn) => turn.at)).toEqual([355]);
    expect(vals.turns.filter((turn) => turn.user).length).toBeGreaterThan(10);
    expect(vals.turns.findIndex((turn) => turn.at === 350)).toBeLessThan(vals.turns.findIndex((turn) => turn.at === 355));
    expect(vals.turns.findIndex((turn) => turn.at === 355)).toBeLessThan(vals.turns.findIndex((turn) => turn.at === 360));
  });
});

describe("sending while dictating", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  type Vals = { working: boolean; showSend: boolean; disabled: boolean; send: () => void };
  function dictating(partialDraft = "", busy = false) {
    const s = screen(false);
    s.actions.enqueue = vi.fn();
    s.actions.queue = {} as never;
    s.logic.props.thread.chat.busy = busy;
    const dictation = { stop: vi.fn(async () => {}), dispose: vi.fn(async () => {}) };
    const inner = s.logic as unknown as { dictation: typeof dictation; heard(text: string): void };
    inner.dictation = dictation;
    s.logic.setState({ listening: true, partialDraft });
    return { ...s, dictation, heard: (text: string) => inner.heard(text), vals: () => s.logic.renderVals() as unknown as Vals };
  }

  it("the round button sends also while the agent works, and nothing there stops the agent", () => {
    const s = dictating("", true);
    expect(s.vals()).toMatchObject({ working: false, showSend: true, disabled: false });
    s.vals().send();
    expect(s.dictation.stop).toHaveBeenCalledOnce();
    s.heard("Popraw testy.");
    expect(s.actions.enqueue).toHaveBeenCalledWith("Popraw testy.", []);
    expect(s.actions.interrupt).not.toHaveBeenCalled();
  });

  it("waits for the last words, once", () => {
    const s = dictating("Popraw");
    s.vals().send();
    expect(s.actions.send).not.toHaveBeenCalled();
    s.heard("Popraw testy.");
    vi.advanceTimersByTime(10_000);
    expect(vi.mocked(s.actions.send).mock.calls).toEqual([["Popraw testy.", []]]);
  });

  it("sends what is on the screen when nothing more comes, and nothing when nothing was said", () => {
    const some = dictating("Popraw testy");
    some.vals().send();
    vi.advanceTimersByTime(2_000);
    expect(vi.mocked(some.actions.send).mock.calls).toEqual([["Popraw testy", []]]);
    const none = dictating();
    none.vals().send();
    vi.advanceTimersByTime(10_000);
    expect(none.actions.send).not.toHaveBeenCalled();
  });
});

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

  it("attaches Finder paths to the chat under the pointer without a DOM FileList", async () => {
    const c = composer("native-drop");
    const talk = document.createElement("div");
    talk.className = "cx-talk";
    const field = talk.appendChild(document.createElement("textarea"));
    const { fieldRef } = c.logic.renderVals() as unknown as { fieldRef: (el: HTMLTextAreaElement | null) => void };
    const hit = vi.spyOn(document, "elementFromPoint").mockReturnValue(field);
    try {
      fieldRef(field);
      routeNativeDrop({ x: 41, y: 82 }, ["/tmp/test file.txt"]);
      expect(hit).toHaveBeenCalledWith(41, 82);
      await vi.waitFor(() => expect(c.attachFiles).toHaveBeenCalledWith([], "drop", ["/tmp/test file.txt"]));
    } finally {
      fieldRef(null);
      hit.mockRestore();
    }
  });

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
    for (const text of ["/resumes", "napisz /resume", "/Users/adam/plik.txt", "/resume\nale to jest treść"]) c.send(text);
    expect(c.actions.send).toHaveBeenCalledTimes(4);
    expect(c.openHistory).not.toHaveBeenCalled();
  });
});

describe("the \"/\" list", () => {
  const CLAUDE: SlashCommand[] = [
    { name: "compact", aliases: [], text: "Free up context", hint: "<instructions>", builtin: true },
    { name: "code-review", aliases: ["review"], text: "Review the diff", hint: "", builtin: true },
    { name: "init", aliases: [], text: "Set up the project", hint: "", builtin: true },
    { name: "acme:invoice", aliases: [], text: "Writes an invoice", hint: "[numer]", builtin: false },
  ];
  type Vals = { draft: string; showModels: boolean; commandMenu: { props: { rows: { name: string }[]; at: number; note: string } } | null; typeDraft: (e: unknown) => void; composerKey: (e: unknown) => void };
  let n = 0;
  function composer(patch: Partial<ThreadMeta> = {}, loadCommands: (() => Promise<SlashCommand[]>) | undefined = async () => CLAUDE, mirror = false) {
    const s = screen(mirror, { id: `cmds-${++n}`, ...patch });
    const own = { openHistory: vi.fn(), clear: vi.fn(() => true), rename: vi.fn(), enqueue: vi.fn(), queue: {} as never, loadCommands };
    Object.assign(s.logic.props.actions, own);
    const vals = () => s.logic.renderVals() as unknown as Vals;
    const type = (value: string) => vals().typeDraft({ target: { value } });
    const key = (name: string) => {
      const e = { key: name, preventDefault: vi.fn() };
      vals().composerKey(e);
      return e.preventDefault.mock.calls.length > 0;
    };
    const names = () => vals().commandMenu?.props.rows.map((r) => r.name) ?? [];
    const chosen = () => names()[vals().commandMenu!.props.at];
    const enter = (text: string) => { type(text); key("Enter"); };
    return { ...s, own, vals, type, key, names, chosen, enter, chat: s.logic.props.thread.chat };
  }
  const loaded = async (c: ReturnType<typeof composer>) => {
    c.type("/");
    await vi.waitFor(() => expect(c.names()).toContain("init"));
    c.type("");
  };

  it("shows Desk's commands at once and Claude's as soon as it tells them", async () => {
    const c = composer();
    c.type("/");
    expect(c.names()).toEqual(["resume", "clear", "compact", "rename", "mcp", "model", "secret"]);
    expect(c.vals().commandMenu!.props.note).toBe("Wczytuję polecenia…");
    await vi.waitFor(() => expect(c.names()).toEqual(["resume", "clear", "compact", "rename", "mcp", "model", "secret", "code-review", "init", "acme:invoice"]));
    expect(c.vals().commandMenu!.props.note).toBe("");
    c.type("/re");
    // "clear" answers to "reset", "code-review" to "review", and "secret" contains "re".
    expect(c.names()).toEqual(["resume", "rename", "clear", "code-review", "secret"]);
    for (const text of ["/re x", "napisz /re", "/Users/adam", ""]) {
      c.type(text);
      expect(c.names(), text).toEqual([]);
    }
  });

  it("moves with the arrows and writes the chosen command out", async () => {
    const c = composer();
    await loaded(c);
    c.type("/c");
    expect(c.names()).toEqual(["clear", "compact", "code-review", "resume", "mcp", "secret", "acme:invoice"]);
    expect(c.key("ArrowDown")).toBe(true);
    expect(c.chosen()).toBe("compact");
    c.key("ArrowUp");
    c.key("ArrowUp");
    expect(c.chosen()).toBe("acme:invoice");
    c.key("Tab");
    expect(c.vals().draft).toBe("/acme:invoice ");
    expect(c.names()).toEqual([]);
    expect(c.key("ArrowDown")).toBe(false);
    // The beginning of a name and Enter only write the command: nothing is lost by a mistake.
    c.enter("/c");
    expect(c.vals().draft).toBe("/clear ");
    expect(c.own.clear).not.toHaveBeenCalled();
    expect(c.actions.send).not.toHaveBeenCalled();
  });

  it("keeps Escape inside + when WebKit leaves focus on the fullscreen session", () => {
    const c = composer();
    const session = document.body.appendChild(document.createElement("div"));
    session.tabIndex = 0;
    const chat = session.appendChild(document.createElement("div"));
    chat.className = "chat-appearance";
    const field = chat.appendChild(document.createElement("textarea"));
    const plus = chat.appendChild(document.createElement("button"));
    const { fieldRef, plusMenu } = c.logic.renderVals() as unknown as {
      fieldRef: (el: HTMLTextAreaElement | null) => void; plusMenu: (e: MouseEvent) => void;
    };
    fieldRef(field);
    c.logic.componentDidMount();
    const exitFull = vi.fn();
    session.addEventListener("keydown", exitFull);
    try {
      session.focus();
      plus.addEventListener("click", plusMenu);
      plus.click();
      expect(c.logic.state.menu).toBe("plus");
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(c.logic.state.menu).toBe("");
      expect(exitFull).not.toHaveBeenCalled();
    } finally {
      c.logic.componentWillUnmount();
      session.remove();
    }
  });

  it("closes only the list of models when a click in it left the focus on the fullscreen session", () => {
    const c = composer();
    const session = document.body.appendChild(document.createElement("div"));
    session.tabIndex = 0;
    const chat = session.appendChild(document.createElement("div"));
    chat.className = "chat-appearance";
    (c.logic.renderVals() as unknown as { fieldRef: (el: HTMLTextAreaElement) => void }).fieldRef(chat.appendChild(document.createElement("textarea")));
    c.logic.componentDidMount();
    const exitFull = vi.fn();
    session.addEventListener("keydown", exitFull);
    const escape = () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    try {
      c.enter("/model");
      expect(c.vals()).toMatchObject({ showModels: true });
      session.focus();
      escape();
      expect(c.vals()).toMatchObject({ showModels: false });
      expect(exitFull).not.toHaveBeenCalled();
      escape();
      expect(exitFull).toHaveBeenCalledTimes(1);
    } finally {
      c.logic.componentWillUnmount();
      session.remove();
    }
  });

  it("closes on Escape, which goes no further while a list is open", () => {
    const c = composer();
    c.logic.componentDidMount();
    const beyond = vi.fn();
    window.addEventListener("keydown", beyond);
    const escape = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    c.type("/");
    escape();
    expect(c.vals()).toMatchObject({ commandMenu: null, draft: "/" });
    expect(beyond).not.toHaveBeenCalled();
    escape();
    expect(beyond).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", beyond);
    c.logic.componentWillUnmount();
  });

  it("offers files and skills inside a message, but not for a path", () => {
    const c = composer();
    const offered = (text: string) => {
      c.type(text);
      return (c.vals() as unknown as { showPlus: boolean }).showPlus;
    };
    for (const text of ["zrób /rev", "@", "popraw @src/kolejka.ts"]) expect(offered(text), text).toBe(true);
    for (const text of ["zobacz /Users/adam", "1/2", "a@b.pl", ""]) expect(offered(text), text).toBe(false);
  });

  it("opens the history and the choice of a model at once", () => {
    const c = composer();
    c.enter("/res");
    expect(c.own.openHistory).toHaveBeenCalledWith("");
    c.enter("/mod");
    expect(c.vals()).toMatchObject({ draft: "", showModels: true });
    c.enter("/effort");
    expect(c.vals()).toMatchObject({ draft: "", showModels: true });
    expect(c.actions.send).not.toHaveBeenCalled();
  });

  it("does Desk's own commands here and says why when it cannot", () => {
    const c = composer();
    c.enter("/clear");
    expect(c.own.clear).toHaveBeenCalledTimes(1);
    expect(c.vals().draft).toBe("");
    c.own.clear.mockReturnValue(false);
    c.enter("/new");
    expect(c.toast).toHaveBeenLastCalledWith("Poczekaj, aż agent skończy odpowiedź");
    expect(c.vals().draft).toBe("/new");
    c.enter("/rename  Koszyk i dostawa ");
    expect(c.own.rename).toHaveBeenCalledWith("Koszyk i dostawa");
    c.enter("/rename");
    expect(c.vals().draft).toBe("/rename ");
    expect(c.toast).toHaveBeenLastCalledWith("Dopisz nazwę po poleceniu /rename.");
    expect(c.actions.send).not.toHaveBeenCalled();
  });

  it("condenses only a conversation that exists, after the answer that is being written", () => {
    const c = composer();
    c.enter("/compact");
    expect(c.toast).toHaveBeenLastCalledWith("Nie ma jeszcze rozmowy do skondensowania.");
    c.chat.sessionId = "sess-1";
    c.enter("/compact zostaw plan");
    expect(c.actions.send).toHaveBeenLastCalledWith("/compact zostaw plan", []);
    c.chat.busy = true;
    c.enter("/compact");
    expect(c.own.enqueue).toHaveBeenLastCalledWith("/compact", []);
  });

  it("keeps a mistyped command in the field instead of sending it to the model", async () => {
    const c = composer();
    await loaded(c);
    c.enter("/inti");
    expect(c.toast).toHaveBeenLastCalledWith("Desk nie zna polecenia „/inti”.");
    expect(c.vals().draft).toBe("/inti");
    expect(c.actions.send).not.toHaveBeenCalled();
    c.enter("/init");
    c.enter("/review");
    c.enter("/inti i coś jeszcze");
    expect(vi.mocked(c.actions.send).mock.calls.map(([text]) => text)).toEqual(["/init", "/review", "/inti i coś jeszcze"]);
  });

  it("waits for Claude's list before it judges a command, and sends it when there is no list", async () => {
    let tell!: (commands: SlashCommand[]) => void;
    const c = composer({}, () => new Promise((resolve) => (tell = resolve)));
    c.enter("/init");
    expect(c.actions.send).not.toHaveBeenCalled();
    tell(CLAUDE);
    await vi.waitFor(() => expect(c.actions.send).toHaveBeenCalledWith("/init", []));

    const changed = composer({}, () => new Promise((resolve) => (tell = resolve)));
    changed.enter("/init");
    changed.type("/init nie teraz");
    tell(CLAUDE);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed.actions.send).not.toHaveBeenCalled();

    const broken = composer({}, async () => { throw new Error("no CLI"); });
    broken.enter("/cokolwiek");
    await vi.waitFor(() => expect(broken.actions.send).toHaveBeenCalledWith("/cokolwiek", []));
    expect(broken.vals().commandMenu).toBeNull();
  });

  it("knows what the agent of the conversation can do", async () => {
    const list = vi.fn(async () => CLAUDE);
    const codex = composer({ modelIdx: 2 }, list);
    codex.type("/");
    expect(codex.names()).toEqual(["resume", "clear", "compact", "rename", "mcp", "model", "secret"]);
    codex.enter("/init");
    expect(codex.toast).toHaveBeenLastCalledWith("Desk nie zna polecenia „/init”.");

    const read = composer({ perm: "read" }, list);
    read.type("/");
    expect(read.names()).toEqual(["resume", "clear", "rename", "mcp", "model", "secret"]);
    expect(read.vals().commandMenu!.props.note).toBe("W trybie „Tylko odczyt” Claude nie ma innych poleceń.");
    read.enter("/compact");
    expect(read.toast).toHaveBeenLastCalledWith("W „Tylko odczyt” Claude nie ma polecenia „/compact”.");

    const auto = composer({ autoModel: true }, list);
    auto.type("/");
    expect(auto.names()).toEqual(["resume", "clear", "rename", "mcp", "model", "secret"]);
    expect(list).not.toHaveBeenCalled();
    for (const c of [codex, read, auto]) expect(c.actions.send).not.toHaveBeenCalled();
  });

  it("leaves the commands of a mirrored terminal to the terminal", () => {
    const c = composer({}, undefined, true);
    for (const text of ["/clear", "/compact", "/config"]) c.enter(text);
    expect(vi.mocked(c.actions.send).mock.calls.map(([text]) => text)).toEqual(["/clear", "/compact", "/config"]);
    expect(c.own.clear).not.toHaveBeenCalled();
    c.enter("/resume");
    expect(c.own.openHistory).toHaveBeenCalled();
  });
});

describe("the Auto choice of the model menu", () => {
  it.each([[false, true], [true, false]])("switches Auto from %s to %s", (before, after) => {
    const s = screen(false, { autoModel: before });
    s.logic.setState({ menu: "model" });
    const { picker } = s.logic.renderVals() as unknown as { picker: { props: { onPick: (m: null) => void } } };
    picker.props.onPick(null);
    expect(s.actions.configure).toHaveBeenLastCalledWith({ autoModel: after });
  });
});

describe("a condensed conversation", () => {
  // The parts of an answer read the language themselves.
  beforeAll(() => setPrefs({ lang: "pl" }));
  const html = (blocks: Block[], running = false) => {
    const s = screen(false);
    s.logic.props.thread.chat.turns = [{ id: "a1", role: "agent", blocks, running, interrupted: false, at: 1, endedAt: 2, error: null }];
    return s.html();
  };
  it("tells what happened to it instead of an empty answer", () => {
    expect(html([{ kind: "compaction", state: "running" }], true)).toContain("Kondensuję rozmowę…");
    expect(html([{ kind: "compaction", state: "running" }], true)).not.toContain("class=\"thinking\"");
    expect(html([{ kind: "compaction", state: "done", before: 31_900, after: 10_400 }])).toMatch(/Rozmowa skondensowana.*31,9 tys\. → 10,4 tys\./);
    expect(html([{ kind: "compaction", state: "done" }])).toContain("Rozmowa skondensowana<");
    expect(html([{ kind: "compaction", state: "failed" }])).toContain("Nie udało się skondensować rozmowy.");
  });
  it("says in the owner's language that there is too little to condense", () => {
    const out = html([{ kind: "compaction", state: "failed" }, { kind: "text", text: "Not enough messages to compact." }]);
    expect(out).toContain("Rozmowa jest jeszcze za krótka, żeby ją skondensować.");
    expect(out).not.toContain("Not enough messages");
  });
});

describe("an answer that ended in an error", () => {
  beforeAll(() => setPrefs({ lang: "pl" }));
  const html = (error: string) => {
    const s = screen(false);
    s.logic.props.thread.chat.turns = [{ id: "a1", role: "agent", blocks: [], running: false, interrupted: false, at: 1, endedAt: 2, error }];
    return s.html();
  };

  it("says in words what it knows of it, and keeps the raw words under it", () => {
    const out = html("-32603: The model produced no output within 720 seconds");
    expect(out).toContain("Model nie odpowiedział w 12 min. Wyślij wiadomość jeszcze raz albo wybierz inny model.");
    expect(out).toContain("-32603");
  });

  it("leaves one it does not know as it is", () => {
    const out = html("ssh: permission denied");
    expect(out).toContain("ssh: permission denied");
    expect(out).not.toContain("Wyślij wiadomość");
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
    expect(screen(true, { mirrorModel: "sonnet", mirrorEffort: "max" }).view().model).toBe("Sonnet 5.6");
  });
  it("says when a change is not possible here, and when it waits for the agent", async () => {
    const s = screen();
    vi.mocked(s.actions.configure).mockReturnValue(false);
    await s.view().models[1].use();
    expect(s.toast).toHaveBeenLastCalledWith("Tej zmiany nie da się zrobić w tej rozmowie.");
    vi.mocked(s.actions.configure).mockReturnValue(true);
    s.actions.changeApplies = () => "turn";
    await s.view().models[1].use();
    expect(s.toast).toHaveBeenLastCalledWith("Zapisane. Zadziała, gdy agent skończy to, co robi teraz.");
  });
  it("says that a new effort counts from the next message, and a new model from the next step", async () => {
    const s = screen(false);
    vi.mocked(s.actions.configure).mockReturnValue(true);
    s.actions.changeApplies = () => "message";
    await (s.view().efforts[0] as unknown as { pick: () => Promise<void> }).pick();
    expect(s.toast).toHaveBeenLastCalledWith("Zapisane. Nowy wysiłek zadziała od następnej wiadomości.");
    s.actions.changeApplies = () => "step";
    await s.view().models[1].use();
    expect(s.toast).toHaveBeenLastCalledWith("Zapisane. Nowy model zadziała od następnego kroku.");
    s.actions.changeApplies = () => "stepAndMessage";
    await s.view().models[1].use();
    expect(s.toast).toHaveBeenLastCalledWith("Zapisane. Nowy model zadziała od następnego kroku, a wysiłek od następnej wiadomości.");
  });
  it("leaves headless model, effort and permission controls unchanged", () => {
    const s = screen(false, { modelIdx: 2 });
    expect(s.view().model).toBe("GPT-6.3-Astra");
    expect(s.view().canConfigure).toBe(true);
    expect(s.view().models).toHaveLength(7);
    expect(s.view().effortName).toBe("Wysoki");
  });
  it("names the effort of a chosen model in words, not with its raw level", () => {
    const s = screen(false, { selectedModel: { agent: "claude", id: "sonnet", name: "Sonnet 5.6", efforts: ["low", "medium", "high", "max"], effort: "high" } });
    expect(s.view().effortName).toBe("Wysoki");
  });
  it("shows live native status text inside the inline composer bar when present", () => {
    const tr = makeTr("pl");
    const actions: ChatPaneProps["actions"] = {
      send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true),
      setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(),
      startLiveCall: vi.fn(), liveActive: true, liveState: "listening",
      liveText: "Słucham, mów teraz",
    };
    const logic = new Component({
      thread: { meta: { id: "c1", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: false, createdAt: 0, tile: null, mirror: false }, chat: emptyChat() },
      files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: false, actions, tr, lang: "pl", toast: vi.fn(),
    });
    const vals = logic.renderVals() as { liveStatusLabel: string };
    expect(vals.liveStatusLabel).toBe("Słucham, mów teraz");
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
      actions, tr, lang: "pl", toast: vi.fn(),
    });
    const vals = logic.renderVals() as { turns: { agentTurn: boolean; agent?: string; model?: string; hasText?: boolean; showMetaActions?: boolean }[] };
    const agentTurns = vals.turns.filter((t) => t.agentTurn);
    expect(agentTurns[0]).toMatchObject({ agent: "claude", model: "Opus 5.6", hasText: false, showMetaActions: true });
    expect(agentTurns[1]).toMatchObject({ agent: "codex", model: "GPT-6.3-Astra", hasText: true, showMetaActions: true });
  });

  it("produces no proof card or automatic front summary under an answer that edited files", () => {
    const edit = { kind: "tool" as const, id: "t1", name: "Edit", input: "{}", status: "ok" as const,
      changes: [{ path: "/p/a.ts", kind: "update" as const, added: 1, removed: 0, hunks: [] }] };
    const s = screen(false);
    Object.assign(s.logic.props.thread.meta, { projectPath: "/p", cwd: "/p" });
    s.logic.props.thread.chat.turns = [{ id: "a1", role: "agent", blocks: [edit, { kind: "text", text: "Gotowe" }], running: false, interrupted: false, error: null, at: 1, endedAt: 2 }] as never;
    const vals = s.logic.renderVals() as { turns: Record<string, unknown>[] };
    expect(vals.turns[0]).not.toHaveProperty("hasProofCard");
    expect(vals.turns[0]).not.toHaveProperty("proofCard");
    expect(vals.turns[0]).not.toHaveProperty("hasFrontAutoFix");
    expect(vals.turns[0]).not.toHaveProperty("frontAutoFix");
  });

  it("changes account in-place on headless tile chats (without restarting session) and for multi-account Codex, and explains when auto-switch is off", async () => {
    const tr = makeTr("pl");
    const configure = vi.fn(() => true);
    const switchSessionAccount = vi.fn();
    const actions: ChatPaneProps["actions"] = {
      send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure, switchSessionAccount,
      setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(),
    };
    const chat = emptyChat();
    chat.error = "You've hit your 5-hour limit · resets 4:10pm (Europe/Warsaw)";
    chat.turns = [
      { id: "u1", role: "user", text: "Zbuduj scenę 3D", attachments: [], at: 1000 },
      {
        id: "a1", role: "agent",
        blocks: [{ kind: "text", text: "You've hit your 5-hour limit · resets 4:10pm (Europe/Warsaw)" }],
        running: false, interrupted: false, at: 1001, endedAt: 1002,
        error: "You've hit your 5-hour limit · resets 4:10pm (Europe/Warsaw)",
        agent: "claude", model: "Opus 5.6",
      },
    ];
    const logic = new Component({
      thread: {
        meta: {
          id: "seschat:biuro-3d-opus", title: "biuro-3d-opus", modelIdx: 0, effort: 2, perm: "yolo",
          cwd: "/p", projectPath: "/p", projectName: "p", started: false, createdAt: 0,
          tile: "biuro-3d-opus", mirror: false, account: "claude-default",
          selectedModel: { agent: "claude", id: "opus", name: "Opus 5.6", efforts: ["low", "high"], effort: "high" },
        },
        chat,
      },
      accounts: [
        { id: "claude-default", agent: "claude", name: "Domyślne", dir: "/.claude", builtin: true, isDefault: true },
        { id: "claude-firma2", agent: "claude", name: "Firma 2", dir: "/.claude-firma2", builtin: false, isDefault: false },
      ],
      autoSwitchAccounts: false,
      files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: true,
      actions, tr, lang: "pl", toast: vi.fn(),
    });
    // Open model menu so picker element is created.
    logic.state.menu = "model";
    const vals = logic.renderVals() as {
      picker: { props: { onAccountChange?: (id: string) => void } };
      turns: { agentTurn?: boolean; errorText?: string }[];
    };
    const agentTurn = vals.turns.find((t) => t.agentTurn)!;
    expect(agentTurn.errorText).toContain("Automatyczne przełączanie jest wyłączone");
    expect(agentTurn.errorText).toContain("Konta i limity");

    // Clicking a Claude profile pill in a headless tile chat calls configure({ account }) directly without switchSessionAccount.
    vals.picker.props.onAccountChange!("claude-firma2");
    await Promise.resolve();
    expect(configure).toHaveBeenCalledWith({ account: "claude-firma2" });
    expect(switchSessionAccount).not.toHaveBeenCalled();

    // Codex with 2 accounts: shows profile badge and calls configure({ account }) directly.
    configure.mockClear();
    const codexLogic = new Component({
      thread: {
        meta: {
          id: "c-codex", title: "Codex", modelIdx: 2, effort: 2, perm: "yolo",
          cwd: "/p", projectPath: "/p", projectName: "p", started: false, createdAt: 0,
          tile: null, mirror: false, account: "codex-firma2",
          selectedModel: { agent: "codex", id: "gpt-5.4", name: "GPT-5.4", efforts: ["medium"], effort: "medium" },
        },
        chat: emptyChat(),
      },
      accounts: [
        { id: "codex-default", agent: "codex", name: "Prywatne", dir: "/.codex", builtin: true, isDefault: true },
        { id: "codex-firma2", agent: "codex", name: "Codex Firma", dir: "/.codex-firma2", builtin: false, isDefault: false },
      ],
      files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: false,
      actions, tr, lang: "pl", toast: vi.fn(),
    });
    codexLogic.state.menu = "model";
    const codexVals = codexLogic.renderVals() as {
      hasProfileBadge: boolean;
      profileBadge: string;
      picker: { props: { onAccountChange?: (id: string) => void } };
    };
    expect(codexVals.hasProfileBadge).toBe(true);
    expect(codexVals.profileBadge).toBe("Codex Firma");
    codexVals.picker.props.onAccountChange!("codex-default");
    await Promise.resolve();
    expect(configure).toHaveBeenCalledWith({ account: "codex-default" });
  });
});

it.each(["/mcp", "/mcp reconnect demo", "/mcp enable demo", "/mcp disable demo"])("handles %s locally during a Claude turn", (command) => {
  const s = screen(false, { tileAgent: "claude" });
  s.logic.props.thread.chat.busy = true;
  s.actions.enqueue = vi.fn();
  const id = s.logic.props.thread.meta.id;
  s.logic.setState({ drafts: { [id]: command } });
  const { send, showSend } = s.logic.renderVals() as { send: () => void; showSend: boolean };
  expect(showSend).toBe(true);
  send();
  expect(s.actions.send).not.toHaveBeenCalled();
  expect(s.actions.enqueue).not.toHaveBeenCalled();
  expect(s.actions.interrupt).not.toHaveBeenCalled();
  expect(s.html()).toContain('aria-label="Serwery MCP"');
});

describe("the button of a swarm", () => {
  type SwarmVals = { hasSwarmToggle: boolean; swarmActive: boolean; toggleSwarm: () => void; typeDraft: (e: { target: { value: string } }) => void; send: () => void };
  const label = "Rój · Desk pokaże podział pracy, zanim cokolwiek ruszy";
  function setup(id: string, patch: Partial<ThreadMeta> = {}, mirror = false) {
    const s = screen(mirror, { id, ...patch });
    s.actions.enqueue = vi.fn();
    s.actions.runShell = vi.fn(async () => {});
    s.logic.props.swarms = true;
    const vals = () => s.logic.renderVals() as unknown as SwarmVals;
    const send = (value: string) => { vals().typeDraft({ target: { value } }); vals().send(); };
    return { ...s, vals, send };
  }

  it("goes with one message and turns itself off", () => {
    const s = setup("roj-1");
    expect(s.html()).not.toContain(label);
    s.vals().toggleSwarm();
    expect(s.html()).toContain(label);
    expect(s.html()).toMatch(/aria-pressed="true"[^>]*aria-label="Rój"/);
    s.send("Zrób dwa ekrany");
    expect(s.actions.send).toHaveBeenLastCalledWith("Zrób dwa ekrany", [], true);
    expect(s.vals().swarmActive).toBe(false);
    s.send("dalej");
    expect(s.actions.send).toHaveBeenLastCalledWith("dalej", []);
    s.logic.props.thread.chat.busy = true;
    s.logic.props.actions.queue = { list: () => [], subscribe: () => () => {} } as never;
    s.vals().toggleSwarm();
    s.send("w trakcie");
    expect(s.actions.enqueue).toHaveBeenLastCalledWith("w trakcie", [], true);
  });

  it("waits through a command of the shell or the agent, which cannot carry it", () => {
    const s = setup("roj-2");
    s.vals().toggleSwarm();
    s.vals().typeDraft({ target: { value: "!ls" } });
    expect(s.html()).not.toContain(label);
    s.vals().send();
    expect(s.actions.runShell).toHaveBeenCalledWith("ls");
    expect(s.vals().swarmActive).toBe(true);
    s.logic.props.skills = ["przeglad"];
    s.send("/przeglad kasy");
    expect(s.actions.send).toHaveBeenLastCalledWith("/przeglad kasy", []);
    expect(s.toast).toHaveBeenCalledWith("„/przeglad” poszło bez roju. Rój czeka na następną wiadomość.");
    expect(s.vals().swarmActive).toBe(true);
  });

  it("stays with its own conversation, also when the owner comes back to it", () => {
    setup("roj-3").vals().toggleSwarm();
    expect(setup("roj-4").vals().swarmActive).toBe(false);
    expect(setup("roj-3").vals().swarmActive).toBe(true);
  });

  it("is only where the agent has the tools for it", () => {
    const has = (patch: Partial<ThreadMeta>, mirror = false) => setup("roj-5", patch, mirror).vals().hasSwarmToggle;
    const by = (agent: string) => ({ selectedModel: { agent, id: "m", name: "M", efforts: [], effort: null } }) as Partial<ThreadMeta>;
    expect([has({}), has(by("codex")), has(by("gemini"))]).toEqual([true, true, true]);
    expect([has({ perm: "read" }), has({ projectPath: null }), has(by("opencode")), has({}, true)]).toEqual([false, false, false, false]);
    expect(screen(false).logic.renderVals()).toMatchObject({ hasSwarmToggle: false });
  });
});

describe("owner shell commands (!)", () => {
  type ShellVals = {
    shellMode: boolean;
    showSend: boolean;
    disabled: boolean;
    sendLabel: string;
    promptHint: string;
    typeDraft: (e: { target: { value: string } }) => void;
    send: () => void;
  };

  function setup(busy = false) {
    const s = screen(false);
    s.actions.runShell = vi.fn(async () => {});
    s.actions.stopShell = vi.fn(async () => {});
    s.actions.enqueue = vi.fn();
    s.logic.props.thread.chat.busy = busy;
    const vals = () => s.logic.renderVals() as unknown as ShellVals;
    const type = (value: string) => vals().typeDraft({ target: { value } });
    return { ...s, vals, type };
  }

  it("shows shell mode on !, runs locally even while agent works, and clears mode when ! is removed", () => {
    const s = setup(true);
    expect(s.vals().promptHint).toContain("!");
    s.type("!git status");
    expect(s.vals()).toMatchObject({ shellMode: true, showSend: true, disabled: false });
    expect(s.html()).toContain('data-shell="true"');
    expect(s.html()).toContain("Polecenie powłoki");

    s.vals().send();
    expect(s.actions.runShell).toHaveBeenCalledWith("git status");
    expect(s.actions.send).not.toHaveBeenCalled();
    expect(s.actions.enqueue).not.toHaveBeenCalled();
    expect(s.vals().shellMode).toBe(false);

    s.type("!");
    expect(s.vals().shellMode).toBe(true);
    expect(s.vals().disabled).toBe(true);
    s.vals().send();
    expect(s.actions.runShell).toHaveBeenCalledTimes(1);
    expect(s.actions.send).not.toHaveBeenCalled();

    s.type("");
    expect(s.vals().shellMode).toBe(false);
  });

  it("sends escaped \\! and leading-space ! as normal messages without running shell", () => {
    const s = setup(false);
    s.type("\\!echo hi");
    expect(s.vals().shellMode).toBe(false);
    s.vals().send();
    expect(s.actions.runShell).not.toHaveBeenCalled();
    expect(s.actions.send).toHaveBeenCalledWith("!echo hi", []);

    s.type(" !echo hi");
    expect(s.vals().shellMode).toBe(false);
    s.vals().send();
    expect(s.actions.runShell).not.toHaveBeenCalled();
    expect(s.actions.send).toHaveBeenLastCalledWith("!echo hi", []);
  });

  it("never runs shell from unconfirmed voice dictation or quoted text starting with !", () => {
    const s = setup(false);
    const inner = s.logic as unknown as { heard(text: string): void };
    inner.heard("!rm -rf /");
    expect(s.vals().shellMode).toBe(false);
    s.vals().send();
    expect(s.actions.runShell).not.toHaveBeenCalled();
    expect(s.actions.send).toHaveBeenCalledWith("!rm -rf /", []);

    // Quoting a message starting with ! prefixes "> " and never triggers shell mode.
    s.logic.props.thread.chat.turns = [{ id: "u1", role: "user", text: "!whoami", attachments: [], at: 1 }];
    const turns = (s.logic.renderVals() as unknown as { turns: { quote?: () => void }[] }).turns;
    turns[0].quote!();
    expect(s.vals().shellMode).toBe(false);
    s.vals().send();
    expect(s.actions.runShell).not.toHaveBeenCalled();
    expect(s.actions.send).toHaveBeenLastCalledWith("> !whoami", []);
  });

  it("lists ! in the / menu and inserts ! without submitting", () => {
    const s = setup(false);
    s.type("/");
    const html = s.html();
    expect(html).toContain("Uruchom polecenie w powłoce");
    const inner = s.logic as unknown as { pickCommand(row: { name: string; prefix?: "/" | "!"; from: "desk" | "skill" | ""; hint: string; text: string; aliases: string[] }): void };
    inner.pickCommand({ name: "!", prefix: "!", from: "desk", hint: "[polecenie]", text: "", aliases: ["shell"] });
    expect(s.vals().shellMode).toBe(true);
    expect(s.actions.runShell).not.toHaveBeenCalled();
  });
});

describe("composer while agent is busy", () => {
  it("sends right away on Enter and offers a labeled When done choice", () => {
    const s = screen(false);
    s.logic.props.thread.meta.id = "busy-composer-test";
    const enqueue = vi.fn();
    s.actions.enqueue = enqueue;
    s.actions.queue = { subscribe: () => () => {}, list: () => [] } as never;
    s.logic.props.thread.chat.busy = true;

    const vals = () => s.logic.renderVals() as unknown as {
      showSendAfter: boolean;
      sendAfterText: string;
      sendLabel: string;
      promptHint: string;
      typeDraft: (e: { target: { value: string } }) => void;
      send: () => void;
      sendAfter: () => void;
    };
    expect(vals().promptHint).toContain("od razu");
    expect(vals().showSendAfter).toBe(false);

    vals().typeDraft({ target: { value: "Zmień kolor" } });
    expect(vals().showSendAfter).toBe(true);
    expect(vals().sendAfterText).toBe("Po skończeniu");
    expect(vals().sendLabel).toBe("Wyślij od razu (Enter)");
    vals().send();
    expect(enqueue).toHaveBeenLastCalledWith("Zmień kolor", []);

    vals().typeDraft({ target: { value: "Nowe zadanie" } });
    vals().sendAfter();
    expect(enqueue).toHaveBeenLastCalledWith("Nowe zadanie", [], undefined, "after");
  });

  it("shows clear queue UI on busy Antigravity instead of send-now and keeps manual Stop", () => {
    const s = screen(false, {
      id: "busy-agy-composer-test",
      selectedModel: { agent: "gemini", program: "agy", id: "gemini-neon", name: "Gemini Neon", efforts: ["high"], effort: "high" },
    });
    const enqueue = vi.fn();
    s.actions.enqueue = enqueue;
    s.actions.queue = { subscribe: () => () => {}, list: () => [] } as never;
    s.logic.props.thread.chat.busy = true;

    const vals = () => s.logic.renderVals() as unknown as {
      working: boolean;
      showSendAfter: boolean;
      showSend: boolean;
      sendQueues: boolean;
      sendClass: string;
      sendQueueText: string;
      sendLabel: string;
      promptHint: string;
      typeDraft: (e: { target: { value: string } }) => void;
      send: () => void;
      stop: () => void;
    };
    expect(vals().promptHint).toBe("Dopisz coś — Enter doda do kolejki");
    expect(vals().showSendAfter).toBe(false);
    expect(vals().working).toBe(true);

    vals().typeDraft({ target: { value: "Popraw też testy" } });
    expect(vals().showSendAfter).toBe(false);
    expect(vals().showSend).toBe(true);
    expect(vals().sendQueues).toBe(true);
    expect(vals().sendClass).toBe("btn-round send has-text");
    expect(vals().sendQueueText).toBe("Do kolejki");
    expect(vals().sendLabel).toBe("Dodaj do kolejki (Enter)");
    expect(s.html()).toContain("Do kolejki");

    vals().send();
    expect(enqueue).toHaveBeenLastCalledWith("Popraw też testy", []);
    expect(s.actions.interrupt).not.toHaveBeenCalled();

    // Conscious manual Stop still interrupts.
    vals().stop();
    expect(s.actions.interrupt).toHaveBeenCalledTimes(1);
  });
});
