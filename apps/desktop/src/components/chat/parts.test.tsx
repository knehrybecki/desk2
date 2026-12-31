// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChange } from "@desk2/protocol";
import type { AgentTurn, Block, ToolBlock } from "@/lib/chatModel";
import { changesPane, closeChanges, nextChatView, openChanges, setChatView, toggleChanges, useChatView } from "@/lib/chatView";
import { setPrefs } from "@/state/prefs";
import { AnswerParts, OwnerShellCard } from "./AnswerParts";
import { ChangesPane } from "./ChangesPane";
import { RichMarkdown } from "./RichMarkdown";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const copy = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@/lib/clipboard", () => ({ copyText: copy }));

let host: HTMLDivElement;
let root: Root;
let chatId = "";
let n = 0;
beforeEach(() => {
  setPrefs({ lang: "pl" });
  chatId = `c${++n}`;
  Element.prototype.scrollIntoView = vi.fn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setChatView("normal");
});

const change = (path: string, more: Partial<FileChange> = {}): FileChange =>
  ({ path, kind: "update", added: 1, removed: 1, hunks: [{ old: 10, new: 10, lines: [" const a = 1;", "-old();", "+fresh();"] }], ...more });
const edit = (path: string, more: Partial<FileChange> = {}, block: Partial<ToolBlock> = {}): ToolBlock =>
  ({ kind: "tool", id: path, name: "Edit", input: JSON.stringify({ file_path: path }), status: "ok", changes: [change(path, more)], ...block });
const turn = (id: string, ...blocks: Block[]): AgentTurn => ({ id, role: "agent", blocks, running: false, interrupted: false, at: 1, endedAt: 2, error: null });

const text = (el: Element | null = host) => el?.textContent ?? "";
const all = (selector: string) => [...host.querySelectorAll(selector)];
const button = (name: string) => all("button").find((b) => b.getAttribute("aria-label") === name || text(b).includes(name)) as HTMLButtonElement;
const click = (el: Element) => act(async () => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));

describe("an answer", () => {
  const draw = (blocks: Block[], more: Partial<ComponentProps<typeof AnswerParts>> = {}) =>
    act(async () => root.render(<AnswerParts chatId={chatId} turnId="a1" blocks={blocks} view="normal" root="/p" running={false} {...more} />));

  it("shows a change with its lines, and what is behind a line of steps only when asked", async () => {
    await draw([{ kind: "tool", id: "r", name: "Read", input: '{"file_path":"/p/src/a.ts"}', status: "ok" }, edit("/p/src/queue.ts")]);
    expect(all(".kw-trail-head").map((el) => text(el))).toEqual(["Przeczytał a.ts, zmienił queue.ts"]);
    // Folded, only the changed lines stay.
    const lines = [[null, "10 const a = 1;"], ["del", "11−old();"], ["add", "11+fresh();"]];
    const seen = () => all(".cx-line").map((line) => [line.getAttribute("data-kind"), text(line)]);
    expect(all(".kw-steps > li")).toHaveLength(1);
    expect(seen()).toEqual(lines);
    await click(button("Przeczytał"));
    expect(all(".kw-said").map((el) => text(el))).toEqual(["Przeczytał a.ts", "Zmienił 1 plik"]);
    expect(all(".kw-chip").map((el) => text(el))[0]).toBe("src/a.ts");
    expect(seen()).toEqual(lines);
    // Closed by hand, nothing is left under the line.
    await click(all(".kw-trail-head")[0]);
    expect(seen()).toEqual([]);
  });

  it("has helpers on the thread, which stay in sight when it folds", async () => {
    const read: Block = { kind: "tool", id: "r", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "ok" };
    const call = (status: ToolBlock["status"]): Block => ({ kind: "tool", id: "t", name: "Task", input: '{"description":"Testy filtra"}', status, output: "**Trzy** testy\nreszta" });
    const helper = (more: object): Block => ({ kind: "subagent", id: "t", agent: "Codex", status: "running", children: [], from: 1_000, ...more });
    await draw([read, call("running"), helper({})], { running: true });
    expect(all(".kw-trail").map((el) => text(el.querySelector(".kw-title")))).toEqual(["Pracuje pomocnik"]);
    expect(all(".kw-steps > li")).toHaveLength(2);
    await draw([read, call("ok"), helper({ status: "done", to: 42_000 }), { kind: "text", text: "Gotowe." }]);
    expect(text(host.querySelector(".kw-title"))).toBe("Przeczytał a.ts, wezwał pomocnika");
    expect(all(".kw-steps > li").map((el) => text(el))).toEqual(["Codex Testy filtraTrzy testygotowe0:41"]);
    await click(host.querySelector(".kw-branch .kw-row")!);
    expect(text(document.querySelector("dialog"))).toContain("Trzy testy");
  });

  it("folds the steps when the work is done, but never what the person has opened", async () => {
    const steps = () => all(".kw-trail").map((el) => el.querySelectorAll(".kw-steps > li").length);
    const said = (text: string): Block => ({ kind: "text", text });
    const [first, second] = ["a", "b"].map((id): ToolBlock => ({ kind: "tool", id, name: "Bash", input: `{"command":"make ${id}"}`, status: "ok", output: `out ${id}` }));
    // While it works the steps are seen, and between two of them the agent thinks.
    await draw([first], { running: true, who: "Claude", since: Date.now() });
    expect(text(host.querySelector(".kw-title"))).toBe("Claude pracuje");
    expect(all(".kw-said").map((el) => text(el))).toEqual(["Uruchomił polecenie", "Myśli… · w toku"]);
    await draw([first, said("Teraz drugi."), second], { running: true });
    expect(steps()).toEqual([0, 2]);
    await click(button("make b"));
    expect(all(".cx-out").map((el) => text(el))).toEqual(["out b"]);
    await draw([first, said("Teraz drugi."), second, said("Gotowe.")]);
    expect(steps()).toEqual([0, 1]);
    expect(all(".cx-out").map((el) => text(el))).toEqual(["out b"]);
  });

  it("stands while the owner has to answer, and does not go on with a step of a stopped answer", async () => {
    const run: ToolBlock = { kind: "tool", id: "b", name: "Bash", input: '{"command":"pnpm test"}', status: "running" };
    await draw([run], { running: true, waits: true });
    expect(text(host.querySelector(".kw-title"))).toBe("Czeka na Ciebie");
    expect(all(".kw-trail[data-live]")).toHaveLength(0);
    await draw([run]);
    expect(all('[data-live], [data-state="run"]')).toHaveLength(0);
  });

  it("opens the pane at the file that was clicked in the summary", async () => {
    await draw([edit("/p/a.ts"), edit("/p/b.ts", { kind: "add", removed: 0 })]);
    const summary = all(".cx-card").at(-1)!;
    expect(text(summary)).toContain("Zmieniono 2 pliki+2−1");
    await click(summary.querySelectorAll(".cx-sum-row")[1]);
    expect(changesPane(chatId)).toMatchObject({ open: true, turnId: "a1", show: { path: "/p/b.ts" } });
  });

  it("tells of a step that failed, with its output behind it", async () => {
    await draw([edit("/p/a.ts", {}, { status: "error", output: "File has not been read yet" }), { kind: "tool", id: "b", name: "Bash", input: '{"command":"pnpm test"}', status: "error", output: "1 failed", ms: 2_000 }]);
    // Seen on the closed line already.
    expect(text(host.querySelector(".kw-trail-head .kw-bad"))).toBe("błędy: 2");
    await click(button("błędy"));
    expect(all(".kw-steps > li").map((el) => [el.getAttribute("data-state"), text(el.querySelector(".kw-said")), text(el.querySelector(".kw-took"))])).toEqual([
      ["bad", "Nie zmienił pliku · błąd", ""], ["bad", "Uruchomił polecenie · błąd", "2,0 s"],
    ]);
    expect(all(".cx-out")).toHaveLength(0);
    await click(all(".kw-item").at(-1)!);
    expect(text(host.querySelector(".cx-out"))).toBe("1 failed");
  });
});

describe("the changes beside a chat", () => {
  const onRemarks = vi.fn();
  const turns = [turn("a1", edit("/p/old.ts")), turn("a2", edit("/p/src/a.ts"), edit("/p/b.ts", { cut: true, hunks: [] })), turn("a3", { kind: "text", text: "Nic." })];
  const draw = () => act(async () => root.render(<ChangesPane chatId={chatId} turns={turns} root="/p" onRemarks={onRemarks} />));
  const names = () => all(".cx-card .cx-name").map((el) => text(el));
  const write = async (value: string) => {
    const input = host.querySelector<HTMLInputElement>(".cx-note input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  };

  it("shows the last answer that changed something, the one asked for, or the whole conversation", async () => {
    openChanges(chatId);
    await draw();
    expect(names()).toEqual(["a.ts", "b.ts"]);
    expect(text()).toContain("Linii tej zmiany Desk nie zachował.");
    await click(button("Cała rozmowa"));
    expect(names()).toEqual(["old.ts", "a.ts", "b.ts"]);
    await act(async () => openChanges(chatId, "a1", "/p/old.ts"));
    expect(names()).toEqual(["old.ts"]);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    await act(async () => openChanges(chatId, "a3"));
    expect(names()).toEqual([]);
    expect(text()).toContain("Ta odpowiedź nie zmieniła żadnego pliku.");
  });

  it("collects remarks on the lines into the next message", async () => {
    openChanges(chatId);
    await draw();
    await click(all(".cx-note-btn")[2]);
    await write("Dodaj limit");
    await click(all(".cx-note-btn")[1]);
    await write("Zostaw to");
    expect(text(host.querySelector("footer"))).toContain("Uwagi do zmian: 2");
    await click(button("Dodaj do wiadomości"));
    expect(onRemarks).toHaveBeenCalledWith("Uwagi do zmian:\n- src/a.ts:11: Dodaj limit\n- src/a.ts:11 (przed zmianą): Zostaw to");
    expect(changesPane(chatId)).toMatchObject({ open: true, notes: [] });

    await click(all(".cx-note-btn")[2]);
    await write("Jednak nie");
    await click(button("Usuń uwagę"));
    expect(host.querySelector("footer")).toBeNull();
  });

  it("closes with Escape, and the open field of a remark first", async () => {
    openChanges(chatId);
    await draw();
    const escape = (el: Element) => act(async () => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await click(all(".cx-note-btn")[0]);
    await escape(host.querySelector(".cx-note input")!);
    expect(host.querySelector(".cx-note")).toBeNull();
    expect(changesPane(chatId).open).toBe(true);
    await escape(host.querySelector("aside")!);
    expect(changesPane(chatId).open).toBe(false);
  });
});

describe("how much is shown", () => {
  it("is the same in every chat and kept, while the pane belongs to one chat", async () => {
    const seen: string[] = [];
    const Probe = () => <>{seen.push(useChatView())}</>;
    await act(async () => root.render(<Probe />));
    for (let i = 0; i < 3; i++) await act(async () => nextChatView());
    expect(seen).toEqual(["normal", "thinking", "full", "normal"]);
    await act(async () => setChatView("full"));
    expect(localStorage.getItem("desk2.chat.view")).toBe("full");

    toggleChanges(chatId);
    expect([changesPane(chatId).open, changesPane("other").open]).toEqual([true, false]);
    toggleChanges(chatId);
    expect(changesPane(chatId).open).toBe(false);
    closeChanges("other");
  });
});

describe("a block of code", () => {
  it("names its language, numbers lines without putting them on the clipboard, and copies the code as written", async () => {
    await act(async () => root.render(<RichMarkdown text={"```ts\nconst a = 1;\nrun(a);\n```\n\n```\nplain\n```"} />));
    expect(all(".rich-code-head").map((el) => text(el))).toEqual(["ts", "Kod"]);
    expect(all(".rich-code-nums").map((el) => el.textContent)).toEqual(["1\n2", "1"]);
    await click(button("Kopiuj"));
    expect(copy).toHaveBeenCalledWith("const a = 1;\nrun(a);");
    expect(button("Skopiowano")).toBeTruthy();
    copy.mockRejectedValueOnce(new Error("no clipboard"));
    await click(button("Kopiuj"));
    expect(button("Nie udało się skopiować")).toBeTruthy();
  });

  it("does not crash when a streaming fence grows into html or mermaid", async () => {
    await act(async () => root.render(<RichMarkdown text={"```ht\n<b>hi</b>"} streaming />));
    await act(async () => root.render(<RichMarkdown text={"```html\n<b>hi</b>\n```"} streaming={false} />));
    expect(host.querySelector(".chat-visual")).toBeTruthy();

    await act(async () => root.render(<RichMarkdown text={"```mer\ngraph TD\nA-->B"} streaming />));
    await act(async () => root.render(<RichMarkdown text={"```mermaid\ngraph TD\nA-->B\n```"} streaming={false} />));
    expect(host.querySelector(".rich-code")).toBeTruthy();
  });
});

describe("owner shell command card", () => {
  it("streams live output with a Stop button while running and shows exit code or stopped when done", async () => {
    const onStop = vi.fn();
    await act(async () =>
      root.render(
        <OwnerShellCard
          chatId={chatId}
          turn={{ id: "sh-1", role: "shell", command: "git status", cwd: "/p", status: "running", output: "M src/a.ts", exitCode: null, at: 1, endedAt: null }}
          onStop={onStop}
        />,
      ),
    );
    expect(text(host.querySelector(".cx-card"))).toContain("git status");
    expect(text(host.querySelector(".cx-out"))).toBe("M src/a.ts");
    await click(button("Zatrzymaj"));
    expect(onStop).toHaveBeenCalledOnce();

    await act(async () =>
      root.render(
        <OwnerShellCard
          chatId={chatId}
          turn={{ id: "sh-1", role: "shell", command: "git status", cwd: "/p", status: "ok", output: "M src/a.ts", exitCode: 0, at: 1, endedAt: 1500, ms: 1500 }}
        />,
      ),
    );
    expect(text(host.querySelector(".cx-ok"))).toContain("kod 0");
    expect(host.querySelector("button.cx-head-act")).toBeNull();

    await act(async () =>
      root.render(
        <OwnerShellCard
          chatId={chatId}
          turn={{ id: "sh-2", role: "shell", command: "sleep 60", cwd: "/p", status: "error", output: "", exitCode: null, stopped: true, at: 1, endedAt: 2000, ms: 2000 }}
        />,
      ),
    );
    expect(text(host.querySelector(".cx-bad"))).toContain("zatrzymano");
  });
});
