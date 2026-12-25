// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("cards of what happened beside the conversation", () => {
  const user = (at: number, text: string) => ({ role: "user" as const, id: String(at), text, attachments: [], at });
  const event = (at: number, text: string) => ({ at, card: createElement("b", null, text) });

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
    expect(c.names()).toEqual(["resume", "clear", "compact", "rename", "model"]);
    expect(c.vals().commandMenu!.props.note).toBe("Wczytuję polecenia…");
    await vi.waitFor(() => expect(c.names()).toEqual(["resume", "clear", "compact", "rename", "model", "code-review", "init", "acme:invoice"]));
    expect(c.vals().commandMenu!.props.note).toBe("");
    c.type("/re");
    // "clear" answers to "reset" and "code-review" to "review".
    expect(c.names()).toEqual(["resume", "rename", "clear", "code-review"]);
    for (const text of ["/re x", "napisz /re", "/Users/adam", ""]) {
      c.type(text);
      expect(c.names(), text).toEqual([]);
    }
  });

  it("moves with the arrows and writes the chosen command out", async () => {
    const c = composer();
    await loaded(c);
    c.type("/c");
    expect(c.names()).toEqual(["clear", "compact", "code-review", "resume", "acme:invoice"]);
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
    expect(codex.names()).toEqual(["resume", "clear", "compact", "rename", "model"]);
    codex.enter("/init");
    expect(codex.toast).toHaveBeenLastCalledWith("Desk nie zna polecenia „/init”.");

    const read = composer({ perm: "read" }, list);
    read.type("/");
    expect(read.names()).toEqual(["resume", "clear", "rename", "model"]);
    expect(read.vals().commandMenu!.props.note).toBe("W trybie „Tylko odczyt” Claude nie ma innych poleceń.");
    read.enter("/compact");
    expect(read.toast).toHaveBeenLastCalledWith("W „Tylko odczyt” Claude nie ma polecenia „/compact”.");

    const auto = composer({ autoModel: true }, list);
    auto.type("/");
    expect(auto.names()).toEqual(["resume", "clear", "rename", "model"]);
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
    expect(html([{ kind: "compaction", state: "done", before: 31_900, after: 10_400 }])).toContain("Rozmowa skondensowana: 31,9 tys. → 10,4 tys. tokenów");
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
});
