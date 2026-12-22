// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChange } from "@desk2/protocol";
import type { AgentTurn, Block, ToolBlock } from "@/lib/chatModel";
import { changesPane, closeChanges, nextChatView, openChanges, setChatView, toggleChanges, useChatView } from "@/lib/chatView";
import { setPrefs } from "@/state/prefs";
import { AnswerParts } from "./AnswerParts";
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
    expect(text(all(".cx-step")[0])).toBe("Przeczytał a.ts");
    await click(button("Przeczytał"));
    expect(text(host.querySelector(".cx-inner"))).toBe("Przeczytałsrc/a.ts");
    expect(text(host.querySelector(".cx-card .cx-head"))).toContain("queue.ts");
    expect(all(".cx-line").map((line) => [line.getAttribute("data-kind"), text(line)])).toEqual([[null, "10 const a = 1;"], ["del", "11−old();"], ["add", "11+fresh();"]]);
  });

  it("keeps open what the person opened while the answer grows, and closes a card when they want", async () => {
    const first = edit("/p/a.ts");
    await draw([first], { running: true });
    await click(button("a.ts"));
    expect(all(".cx-line")).toHaveLength(0);
    await draw([first, { kind: "text", text: "Gotowe." }], { running: true });
    expect(all(".cx-line")).toHaveLength(0);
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
    expect(all(".cx-bad").map((el) => text(el))).toEqual(["błąd", "błąd · 2,0 s"]);
    expect(all(".cx-out")).toHaveLength(0);
    await click(button("pnpm test"));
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
  it("names its language and copies the code as it was written", async () => {
    await act(async () => root.render(<RichMarkdown text={"```ts\nconst a = 1;\nrun(a);\n```\n\n```\nplain\n```"} />));
    expect(all(".rich-code-head").map((el) => text(el))).toEqual(["ts", "Kod"]);
    await click(button("Kopiuj"));
    expect(copy).toHaveBeenCalledWith("const a = 1;\nrun(a);");
    expect(button("Skopiowano")).toBeTruthy();
    copy.mockRejectedValueOnce(new Error("no clipboard"));
    await click(button("Kopiuj"));
    expect(button("Nie udało się skopiować")).toBeTruthy();
  });
});
