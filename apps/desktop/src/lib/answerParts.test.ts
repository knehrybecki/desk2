import { describe, expect, it } from "vitest";
import type { ChatEventBody, FileChange } from "@desk2/protocol";
import { answerParts, askedChange, conversationChanges, hunkRows, lasted, plural, previewRows, totals, within, workLine, type AnswerOptions, type AnswerPart, type WorkPart } from "./answerParts";
import { emptyChat, reduceEvent, type AgentTurn, type Block, type ChatState, type ToolBlock } from "./chatModel";
import { phoneTurns } from "@/phone/phoneChat";

const tr = (text: string) => text;
const parts = (blocks: Block[], more: Partial<AnswerOptions> = {}) => answerParts(blocks, { view: "normal", root: "/p", running: false, tr, ...more });
let n = 0;
const tool = (name: string, input: object | string, more: Partial<ToolBlock> = {}): ToolBlock =>
  ({ kind: "tool", id: `t${++n}`, name, input: typeof input === "string" ? input : JSON.stringify(input), status: "ok", ...more });
const say = (text: string): Block => ({ kind: "text", text });
const change = (path: string, more: Partial<FileChange> = {}): FileChange => ({ path, kind: "update", added: 1, removed: 0, hunks: [{ old: 1, new: 1, lines: [" a", "+b"] }], ...more });
const edit = (path: string, more: Partial<FileChange> = {}, block: Partial<ToolBlock> = {}) => tool("Edit", { file_path: path }, { changes: [change(path, more)], ...block });
const of = <K extends AnswerPart["kind"]>(list: AnswerPart[], kind: K) => list.filter((p): p is Extract<AnswerPart, { kind: K }> => p.kind === kind);

describe("the steps of an answer", () => {
  it("makes one line of the steps that only look, and shows by itself what the person has to see", () => {
    const out = parts([
      say("Sprawdzam."),
      tool("Read", { file_path: "/p/src/queue.ts" }), tool("Read", { file_path: "/p/src/queue.test.ts" }), tool("Grep", { pattern: "retry" }), tool("LS", { path: "/p/src" }),
      tool("mcp__crm__get_task", {}), tool("Skill", { skill: "db" }), tool("WebSearch", { query: "tauri" }), tool("WebFetch", { url: "https://www.acme.test/doc" }),
      edit("/p/src/queue.ts"),
      tool("Bash", { command: "pnpm test" }, { ms: 3_100, output: "ok" }),
      say("Gotowe."),
    ]);
    expect(out.map((p) => p.kind)).toEqual(["text", "quiet", "file", "command", "text"]);
    expect(of(out, "quiet")[0]).toMatchObject({
      line: "Przeczytał 2 pliki, przeszukał kod, przejrzał foldery, użył crm · get_task, użył skilla db, szukał w sieci, otworzył acme.test",
      running: false, failed: 0,
      steps: [{ verb: "Przeczytał", what: "src/queue.ts" }, { what: "src/queue.test.ts" }, { verb: "Szukał", what: "retry" }, { what: "src" }, {}, {}, { what: "tauri" }, {}],
    });
    expect(of(out, "file")[0]).toMatchObject({ path: "/p/src/queue.ts", preview: true, status: "ok" });
    expect(of(out, "command")[0]).toMatchObject({ command: "pnpm test", output: "ok", ms: 3_100 });
  });

  it("tells a shell command that only looks in words, and one that does more as a command", () => {
    const [line, command] = parts([tool("Bash", { command: "sed -n '1,5p' /p/a.ts && rg retry src" }), tool("Bash", { command: "rm a.ts" })]);
    expect(line).toMatchObject({ kind: "quiet", line: "Przeczytał a.ts, przeszukał kod", steps: [{ what: "a.ts" }, { what: "retry" }] });
    expect(command).toMatchObject({ kind: "command", command: "rm a.ts" });
    // Nothing found is no failure; a file that cannot be read is one.
    const failed = (command: string, output: string) => of(parts([tool("Bash", { command }, { status: "error", output })]), "quiet")[0].failed;
    expect(failed("rg nothing", "")).toBe(0);
    expect(failed("cat a.ts", "No such file")).toBe(1);
  });

  it("shows every step by itself in the full view, and thinking only when asked for", () => {
    const blocks: Block[] = [{ kind: "thinking", text: "hm", from: 0, to: 4_000 }, { kind: "thinking", text: "", from: 0, to: 300 }, tool("Read", { file_path: "/p/a.ts" }), tool("Bash", { command: "cat /p/a.ts" })];
    expect(parts(blocks).map((p) => p.kind)).toEqual(["quiet"]);
    expect(parts(blocks, { view: "thinking" })).toMatchObject([{ kind: "thinking", text: "hm", ms: 4_000, running: false }, { kind: "quiet" }]);
    expect(parts(blocks, { view: "full" }).map((p) => p.kind)).toEqual(["thinking", "quiet", "command"]);
    expect(parts([{ kind: "thinking", text: "", from: 0, to: 2_000 }], { view: "thinking", running: true })).toMatchObject([{ running: true }]);
  });

  it("says what a Manager did with its sessions and that nobody was asked", () => {
    const desk = (name: string, input: object, output: object | string, more = {}) =>
      tool(`mcp__desk__${name}`, input, { output: typeof output === "string" ? output : JSON.stringify(output), ...more });
    const [line] = of(parts([
      desk("open_session", { task: "Zrób A" }, { agent: "codex", slug: "p-codex-1", withoutAsking: true }),
      desk("open_session", { task: "Zrób B" }, { agent: "claude", slug: "p-2", withoutAsking: true }),
      desk("create_worktree", { projectPath: "/p", name: "a" }, { path: "/w/a", withoutAsking: true }),
      desk("close_session", { slug: "p-3" }, { closed: "p-3" }),
    ]), "quiet");
    expect(line.line).toBe("Otworzył podsesję bez pytania: p-codex-1, p-2, utworzył worktree bez pytania: a, zamknął podsesję: p-3");
    // Codex gives the answer of a tool as text in text. A step that failed did nothing without asking.
    const text = JSON.stringify([{ type: "text", text: JSON.stringify({ slug: "p-3", status: "queued", withoutAsking: true }) }]);
    expect(parts([desk("send_task", { slug: "p-3", task: "x" }, text)])).toMatchObject([{ line: "Dał zadanie podsesji bez pytania: p-3" }]);
    expect(parts([desk("stop_session_work", { slug: "p-3" }, { slug: "p-3", stopped: true, withoutAsking: true })])).toMatchObject([{ line: "Zatrzymał podsesję bez pytania: p-3" }]);
    expect(parts([desk("send_task", { slug: "p-3", task: "x" }, "only a session you opened", { status: "error" })])).toMatchObject([{ line: "Użył desk · send_task", failed: 1 }]);
    // The owner must not read that a swarm works while its card waits for them.
    expect(parts([desk("workflow_start", { id: "koszyk", hash: "a" }, { started: true, withoutAsking: true })])).toMatchObject([{ line: "Uruchomił rój bez pytania: koszyk" }]);
    expect(parts([desk("workflow_start", { id: "koszyk", hash: "a" }, { started: false, waitsForOwner: true })])).toMatchObject([{ line: "Zostawił rój do uruchomienia Tobie: koszyk" }]);
    expect(parts([desk("check_changed", {}, { ok: true, status: "passed", cached: false })])).toMatchObject([{ line: "Sprawdził zmienione pliki", failed: 0 }]);
    expect(parts([desk("check_changed", {}, { ok: true, status: "cached", cached: true })])).toMatchObject([{ line: "Sprawdził zmienione pliki: z pamięci", failed: 0 }]);
    expect(parts([desk("check_changed", { base: "origin/main" }, "failed", { status: "error" })])).toMatchObject([{ line: "Sprawdził zmienione pliki: origin/main", failed: 1 }]);
  });

  it("tells what was not allowed", () => {
    const asked = (state: "allowed" | "denied" | "pending"): Block => ({ kind: "permission", id: state, tool: "Bash", summary: '{"command":"rm a"}', state });
    expect(parts([asked("allowed"), asked("pending")])).toEqual([]);
    expect(parts([asked("denied")])).toMatchObject([{ kind: "quiet", line: "Nie dostał zgody", failed: 0, steps: [{ what: "rm a" }] }]);
  });

  it("puts the call of a sub-agent and its card together", () => {
    const call = tool("Agent", { description: "Testy" }, { output: "Przeszły" });
    const out = parts([call, { kind: "subagent", id: call.id, agent: "Explore", status: "done", children: [edit("/p/a.ts")] }]);
    expect(out).toMatchObject([{ kind: "agent", card: { task: "Testy", status: "done", result: "Przeszły" }, children: [{ kind: "tool" }] }]);
    expect(parts([tool("Agent", { description: "Testy" })])).toMatchObject([{ kind: "quiet", line: "Uruchomił agenta" }]);
  });

  it("keeps plans, leaves out the calls that change them, and the text that repeats an error", () => {
    expect(parts([{ kind: "plan", steps: [{ text: "A", status: "done" }] }, tool("TodoWrite", { todos: [] }), say("limit")], { noText: true }).map((p) => p.kind)).toEqual(["plan"]);
    expect(parts([{ kind: "plan", steps: [] }, say("  ")])).toEqual([]);
  });
});

describe("messages between sessions", () => {
  const event = (state: ChatState, ev: ChatEventBody) => reduceEvent(state, { chatId: "c", ...ev }, 1);
  const send = (id: string, to: string): ChatEventBody => ({ type: "tool_call", id, name: "SendMessage", input: JSON.stringify({ to, summary: "x", message: "Gotowe?" }) });

  it("shows what came and what was sent, with names instead of addresses", () => {
    let chat = event(emptyChat(), { type: "peer_message", from: "Worker A", address: "uds:/tmp/1.sock", text: "Mam wynik" });
    chat = event(chat, send("1", "uds:/tmp/1.sock"));
    chat = event(chat, { type: "tool_result", id: "1", ok: true, output: "{}" });
    chat = event(chat, send("2", "uds:/tmp/2.sock"));
    chat = event(chat, { type: "tool_result", id: "2", ok: false, output: "brak sesji" });
    chat = event(chat, send("3", "Worker B"));
    expect(chat.turns).toHaveLength(1);
    const { blocks } = chat.turns[0] as AgentTurn;
    expect(parts(blocks)).toMatchObject([
      { kind: "peer", sent: false, who: "Worker A", text: "Mam wynik" },
      { kind: "peer", sent: true, who: "Worker A", text: "Gotowe?", status: "ok", output: "" },
      { kind: "peer", sent: true, who: "", status: "error", output: "brak sesji" },
      { kind: "peer", sent: true, who: "Worker B", status: "running" },
    ]);
    expect(phoneTurns(chat.turns, tr)[0].blocks).toEqual([
      { kind: "peer", sent: false, who: "Worker A", text: "Mam wynik" },
      ...["Worker A", "", "Worker B"].map((who) => ({ kind: "peer", sent: true, who, text: "Gotowe?" })),
    ]);
  });
});

describe("changed files", () => {
  it("joins edits of one file that follow each other, and sums up an answer that changed more files", () => {
    const blocks = [edit("/p/a.ts"), edit("/p/a.ts", { removed: 2 }), edit("/p/b.ts", { kind: "add", added: 9 }), edit("/p/a.ts"), edit("/p/c.ts", {}, { status: "error", output: "denied" })];
    const out = parts(blocks);
    expect(of(out, "file").map((p) => [p.path, p.change?.added, p.change?.removed, p.output])).toEqual([
      ["/p/a.ts", 2, 2, ""], ["/p/b.ts", 9, 0, ""], ["/p/a.ts", 1, 0, ""], ["/p/c.ts", 1, 0, "denied"],
    ]);
    const { files } = of(out, "changes")[0];
    expect(files.map((f) => [f.path, f.added, f.removed])).toEqual([["/p/a.ts", 3, 2], ["/p/b.ts", 9, 0]]);
    expect(totals(files)).toEqual({ added: 12, removed: 2 });
    // While it is written there is no summary yet, and one file needs none.
    expect(of(parts(blocks, { running: true }), "changes")).toEqual([]);
    expect(of(parts([edit("/p/a.ts")]), "changes")).toEqual([]);
  });

  it("opens the first three changes, never a deleted file", () => {
    const out = parts([edit("/p/x.ts", { kind: "delete" }), ...["a", "b", "c", "d"].map((name) => edit(`/p/${name}.ts`))]);
    expect(of(out, "file").map((p) => p.preview)).toEqual([false, true, true, true, false]);
  });

  it("says in one line what a finished piece of work was about", () => {
    const line = (...blocks: Block[]) => workLine(parts(blocks, { view: "thinking" }) as WorkPart[], tr, "pl");
    const test = tool("Bash", { command: "pnpm test\n--run" });
    expect(line(tool("Read", { file_path: "/p/a.ts" }), edit("/p/a.ts"), edit("/p/b.ts"), edit("/p/a.ts"), test)).toBe("Przeczytał a.ts, zmienił 2 pliki, uruchomił pnpm test");
    expect(line(edit("/p/src/a.ts"), test, test)).toBe("Zmienił a.ts, uruchomił polecenia: 2");
    // A file that was not changed is not told as changed.
    expect(line(edit("/p/a.ts", {}, { status: "error" }))).toBe("Nie zmienił pliku");
    expect(line({ kind: "thinking", text: "hm", from: 0, to: 4_000 })).toBe("Myślał 4,0 s");
  });

  it("names the files of an edit whose lines are not known", () => {
    const out = parts([tool("apply_patch", "*** Begin Patch\n*** Update File: a.ts\n*** Add File: b.ts\n*** End Patch"), tool("Edit", "{…", { filePaths: ["/p/c.ts"] })]);
    expect(of(out, "file").map((p) => [p.path, p.change])).toEqual([["a.ts", null], ["b.ts", null], ["/p/c.ts", null]]);
  });

  it("follows a file through the conversation", () => {
    const turn = (...blocks: Block[]): AgentTurn => ({ id: "a", role: "agent", blocks, running: false, interrupted: false, at: 1, endedAt: 2, error: null });
    const files = conversationChanges([
      turn(edit("/p/new.ts", { kind: "add", added: 5 }), edit("/p/gone.ts", { kind: "add" }), edit("/p/was.ts")),
      turn(edit("/p/new.ts", { added: 2, removed: 1 }), edit("/p/gone.ts", { kind: "delete", added: 0, removed: 1 }), edit("/p/was.ts", { moved: "/p/is.ts", added: 0 })),
      turn({ kind: "subagent", id: "s", agent: "a", status: "done", children: [edit("/p/is.ts", { cut: true }), edit("/p/new.ts", {}, { status: "error" })] }),
    ]);
    expect(files.map((f) => [f.path, f.moved, f.kind, f.added, f.removed, !!f.cut])).toEqual([
      ["/p/new.ts", undefined, "add", 6, 0, false], ["/p/was.ts", "/p/is.ts", "update", 2, 0, true],
    ]);
  });
});

describe("lines of a change", () => {
  it("numbers them before and after the change", () => {
    expect(hunkRows({ old: 3, new: 3, lines: [" a", "-b", "+c", "+d", " e"] }).map((r) => [r.old, r.now, r.sign + r.text])).toEqual([
      [3, 3, " a"], [4, null, "-b"], [null, 4, "+c"], [null, 5, "+d"], [5, 6, " e"],
    ]);
  });
  it("starts a preview just before the first changed line and tells whether there is more", () => {
    const lines = [" 1", " 2", " 3", "+4", "+5", " 6"];
    expect(previewRows(change("a", { hunks: [{ old: 1, new: 1, lines }] }), 3)).toMatchObject({ rows: [{ text: "3" }, { text: "4" }, { text: "5" }], more: false });
    expect(previewRows(change("a", { hunks: [{ old: 1, new: 1, lines }] }), 2)).toMatchObject({ rows: [{ text: "3" }, { text: "4" }], more: true });
    expect(previewRows(change("a", { cut: true })).more).toBe(true);
    expect(previewRows(change("a", { hunks: [] }))).toEqual({ rows: [], more: false });
  });
});

describe("a change that waits for a consent", () => {
  const asked = (tool: string, input: object) => askedChange(tool, JSON.stringify(input))?.rows.map((row) => row.sign + row.text) ?? null;
  it("shows every line of it, and nothing at all when the request holds more than the lines say", () => {
    const edit = { file_path: "/p/a.ts", old_string: "a\nb\nc", new_string: "a\nx\ny\nc" };
    expect(asked("Edit", edit)).toEqual([" a", "-b", "+x", "+y", " c"]);
    expect(asked("Edit", { ...edit, replace_all: false })).toHaveLength(5);
    expect(asked("Write", { file_path: "/p/a.ts", content: "1\n\n2" })).toEqual(["+1", "+", "+2"]);
    // A person who agrees must know about these, and the lines do not tell.
    expect(asked("Edit", { ...edit, replace_all: true })).toBeNull();
    expect(asked("Edit", { ...edit, mode: "0777" })).toBeNull();
    expect(asked("Write", { ...edit, content: "1" })).toBeNull();
    expect(asked("Bash", edit)).toBeNull();
    expect(askedChange("Edit", "{…")).toBeNull();
    // An emptied file has no line to show: the card must open the whole request.
    expect(asked("Write", { file_path: "src/a.ts", content: "" })).toBeNull();
    expect(asked("Edit", { file_path: "src/a.ts", old_string: "a", new_string: "a" })).toBeNull();
  });
});

describe("words and numbers", () => {
  it("has the Polish forms", () => {
    const word = (count: number) => plural(count, "plik", "pliki", "plików");
    expect([1, 2, 4, 5, 12, 14, 21, 22, 25, 102, 112].map(word)).toEqual(["plik", "pliki", "pliki", "plików", "plików", "plików", "plików", "pliki", "plików", "pliki", "plików"]);
  });
  it("tells how long a step took", () => {
    expect([40, 3_120, 9_940, 45_300, 60_000, 125_000].map((ms) => lasted(ms, "pl"))).toEqual(["", "3,1 s", "9,9 s", "45 s", "1 min", "2 min 5 s"]);
    expect(lasted(3_120, "en")).toBe("3.1 s");
  });
  it("shortens only what is in the folder", () => {
    expect([within("/p/src/a.ts", "/p"), within("/p/src/a.ts", "/p/"), within("/pro/a.ts", "/p"), within("a.ts", ""), within("C:\\p\\a.ts", "C:\\p")]).toEqual(["src/a.ts", "src/a.ts", "/pro/a.ts", "a.ts", "a.ts"]);
  });
});

describe("answered questions", () => {
  it("leave in the conversation what was chosen", () => {
    const summary = JSON.stringify({ questions: [
      { question: "Czy mam opublikować stronę?", header: "Zgoda", options: ["Opublikuj", "Nie"] },
      { question: "Który układ listy?", header: "Lista", options: ["Tabela (Zalecane)", "Karty"] },
      { question: "Coś jeszcze?" },
    ] });
    const asked: Block = { kind: "permission", id: "q", tool: "AskUserQuestion", summary, state: "allowed", answeredAt: 5, answers: { "Czy mam opublikować stronę?": "Nie", "Który układ listy?": "Tabela (Zalecane)" } };
    expect(of(parts([asked]), "answers")).toEqual([expect.objectContaining({ at: 5, items: [
      { label: "Czy mam opublikować stronę", answer: "Nie" },
      { label: "Lista", answer: "Tabela" },
      { label: "Coś jeszcze", answer: "" },
    ] })]);
    expect(of(parts([{ ...asked, answers: undefined }]), "answers")).toEqual([]);
  });
});
