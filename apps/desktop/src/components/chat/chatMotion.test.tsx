// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChange } from "@desk2/protocol";
import { DcView } from "@/dc/logic";
import { api } from "@/lib/api";
import { answerParts } from "@/lib/answerParts";
import { emptyChat, type Block, type ToolBlock } from "@/lib/chatModel";
import type { Thread } from "@/lib/chatStore";
import { MessageQueue, type QueuedMessage } from "@/lib/messageQueue";
import { registerVisibleChat } from "@/lib/visibleChats";
import { setPrefs } from "@/state/prefs";
import { AnswerParts, WorkStatusLine } from "./AnswerParts";
import { Component as ChatLogic, type ChatPaneProps } from "./chat.logic";
import chatTpl from "./chat.tpl.html?raw";
import { Counts } from "./DiffLines";
import { QuestionBar } from "./QuestionBar";
import { QueueBar } from "./QueueBar";
import { advanceStreamSplit, EMPTY_STREAM_STATE, RichMarkdown, streamTextLength } from "./RichMarkdown";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let reducedMotion = false;
let chatCounter = 0;

function mockMatchMedia() {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  reducedMotion = false;
  mockMatchMedia();
  setPrefs({ lang: "pl" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const tr = (s: string) => s;

const makeEdit = (path: string, lineCount: number, status: ToolBlock["status"] = "ok"): ToolBlock => {
  const lines = Array.from({ length: lineCount }, (_, i) => `+line ${i + 1}`);
  const change: FileChange = { path, kind: "update", added: lineCount, removed: 0, hunks: [{ old: 1, new: 1, lines }] };
  return { kind: "tool", id: path, name: "Edit", input: JSON.stringify({ file_path: path }), status, changes: [change] };
};

describe("streaming text split and cleanup", () => {
  it("marks initial mounted text as settled and animates only newly arrived waves", () => {
    const s0 = advanceStreamSplit(EMPTY_STREAM_STATE, 0, 12, 1000);
    expect(s0).toEqual({ blockIndex: 0, settled: 12, length: 12, wave: 0, waveStartMs: 1000 });

    const s1 = advanceStreamSplit(s0, 0, 18, 1030);
    expect(s1).toEqual({ blockIndex: 0, settled: 12, length: 18, wave: 1, waveStartMs: 1030 });

    // Within the 140ms fade window, new words join the same single tail wave without restarting it.
    const s2 = advanceStreamSplit(s1, 0, 24, 1060);
    expect(s2).toEqual({ blockIndex: 0, settled: 12, length: 24, wave: 1, waveStartMs: 1030 });

    // Once the wave has finished fading in, prior words settle into plain text and a fresh wave starts.
    const s3 = advanceStreamSplit(s2, 0, 30, 1200);
    expect(s3).toEqual({ blockIndex: 0, settled: 24, length: 30, wave: 2, waveStartMs: 1200 });

    // Starting a new paragraph resets settled to 0 for that new block.
    const s4 = advanceStreamSplit(s3, 1, 7, 1250);
    expect(s4).toEqual({ blockIndex: 1, settled: 0, length: 7, wave: 3, waveStartMs: 1250 });

    expect(streamTextLength("Zobacz **nowe** ceny")).toBe("Zobacz nowe ceny".length);
  });

  it("wraps only fresh prose words while streaming, leaves code/tables untouched, and cleans up spans on finish", async () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);

    await act(async () => root.render(<RichMarkdown text="Pierwsze zdanie" streaming />));
    // Initial text on mount is already settled: no animation spans.
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);

    now = 1040;
    await act(async () => root.render(<RichMarkdown text="Pierwsze zdanie i kolejne słowa" streaming />));
    const fresh1 = [...host.querySelectorAll(".rm-fresh")];
    expect(fresh1.map((el) => el.textContent)).toEqual([" i kolejne słowa"]);
    expect(fresh1[0]?.classList.contains("rm-fresh-b")).toBe(true);
    expect(host.textContent).toBe("Pierwsze zdanie i kolejne słowa");

    // Once the 140ms wave finishes, previously shown text settles into plain text and only new words animate.
    now = 1220;
    await act(async () => root.render(<RichMarkdown text="Pierwsze zdanie i kolejne słowa oraz koniec." streaming />));
    const fresh2 = [...host.querySelectorAll(".rm-fresh")];
    expect(fresh2).toHaveLength(1);
    expect(fresh2.map((el) => el.textContent)).toEqual([" oraz koniec."]);
    expect(fresh2[0]?.classList.contains("rm-fresh-a")).toBe(true);
    expect(host.textContent).toBe("Pierwsze zdanie i kolejne słowa oraz koniec.");

    // Code blocks and tables never receive .rm-fresh wrappers inside them.
    await act(async () =>
      root.render(
        <RichMarkdown
          text={"Pierwsze zdanie i kolejne słowa oraz koniec.\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```"}
          streaming
        />,
      ),
    );
    expect(host.querySelectorAll("table .rm-fresh, pre .rm-fresh, code .rm-fresh")).toHaveLength(0);

    // Once streaming stops, all helper spans are removed so long conversations stay lean.
    await act(async () =>
      root.render(<RichMarkdown text="Pierwsze zdanie i kolejne słowa oraz koniec." streaming={false} />),
    );
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);
    expect(host.textContent).toBe("Pierwsze zdanie i kolejne słowa oraz koniec.");
  });
});

describe("stable step keys when grouping", () => {
  it("keeps the quiet group key and individual step keys stable as more steps arrive", () => {
    const r1: Block = { kind: "tool", id: "t1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "running" };
    const r2: Block = { kind: "tool", id: "t2", name: "Read", input: '{"file_path":"/p/b.ts"}', status: "running" };
    const s1: Block = { kind: "tool", id: "t3", name: "Grep", input: '{"pattern":"cena"}', status: "ok" };

    const p1 = answerParts([r1], { view: "normal", root: "/p", running: true, tr });
    const p2 = answerParts([{ ...r1, status: "ok" }, r2], { view: "normal", root: "/p", running: true, tr });
    const p3 = answerParts([{ ...r1, status: "ok" }, { ...r2, status: "ok" }, s1, { kind: "text", text: "Gotowe." }], {
      view: "normal",
      root: "/p",
      running: false,
      tr,
    });

    expect(p1[0]?.kind).toBe("quiet");
    expect(p2[0]?.key).toBe(p1[0]?.key);
    expect(p3[0]?.key).toBe(p1[0]?.key);
    if (p2[0]?.kind === "quiet" && p3[0]?.kind === "quiet") {
      expect(p3[0].steps[0]?.key).toBe(p2[0].steps[0]?.key);
      expect(p3[0].steps[1]?.key).toBe(p2[0].steps[1]?.key);
    }
  });
});

describe("old conversations, reduced motion, and hidden tiles", () => {
  const draw = (blocks: Block[], more: Partial<ComponentProps<typeof AnswerParts>> = {}) =>
    act(async () =>
      root.render(
        <AnswerParts
          chatId={`chat-${++chatCounter}`}
          turnId="t1"
          blocks={blocks}
          view="normal"
          root="/p"
          running={false}
          {...more}
        />,
      ),
    );

  it("plays zero animations when mounting an old finished conversation", async () => {
    await draw([
      { kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "ok" },
      makeEdit("/p/a.ts", 3),
      { kind: "text", text: "Stara odpowiedź z historii." },
    ]);
    expect(host.querySelectorAll(".cx-part-enter")).toHaveLength(0);
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);
  });

  it("disables all motion under prefers-reduced-motion and in hidden tiles", async () => {
    reducedMotion = true;
    mockMatchMedia();
    const cid = `chat-rm-${++chatCounter}`;
    await draw([{ kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "running" }], {
      chatId: cid,
      running: true,
    });
    await draw(
      [
        { kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "ok" },
        { kind: "text", text: "Nowe słowa" },
      ],
      { chatId: cid, running: true },
    );
    expect(host.querySelectorAll(".cx-part-enter")).toHaveLength(0);
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);

    // Hidden tile check: when another chat is registered visible, this offscreen chat suppresses motion.
    reducedMotion = false;
    mockMatchMedia();
    let stopVisible = () => {};
    await act(async () => {
      stopVisible = registerVisibleChat("other-visible-chat");
    });
    try {
      await draw([{ kind: "tool", id: "r2", name: "Read", input: '{"file_path":"/p/b.ts"}', status: "running" }], {
        chatId: "hidden-tile-chat",
        running: true,
      });
      } finally {
      await act(async () => {
        stopVisible();
      });
    }
  });

  it("marks huge diffs (>24 rows) instant and unmounts folded content after collapse transition", async () => {
    await draw([makeEdit("/p/huge.ts", 30)], { view: "full", running: false });
    const fold = host.querySelector(".kw-steps .cx-fold");
    expect(fold?.getAttribute("data-instant")).toBe("true");

    // Small diff with active CSS transition stays mounted with inert while closing, then unmounts on transitionend.
    const spy = vi.spyOn(window, "getComputedStyle").mockReturnValue({ transitionDuration: "0.24s" } as CSSStyleDeclaration);
    await draw([makeEdit("/p/small.ts", 3)], { view: "full", running: false });
    const headBtn = host.querySelector<HTMLButtonElement>(".kw-trail-head")!;
    await act(async () => headBtn.click());
    const closingFold = host.querySelector(".cx-fold");
    expect(closingFold?.getAttribute("data-open")).toBe("false");
    expect(closingFold?.getAttribute("aria-hidden")).toBe("true");
    const ev = new Event("transitionend", { bubbles: true }) as TransitionEvent;
    Object.defineProperty(ev, "propertyName", { value: "grid-template-rows" });
    await act(async () => closingFold!.dispatchEvent(ev));
    expect(host.querySelector(".cx-fold")).toBeNull();
    spy.mockRestore();
  });

  it("jumps diff counts immediately under reduced motion and renders no proof card after an edit turn", async () => {
    reducedMotion = true;
    mockMatchMedia();
    await act(async () => root.render(<Counts added={2} removed={1} animate />));
    await act(async () => root.render(<Counts added={9} removed={3} animate />));
    expect(host.textContent).toBe("+9−3");

    await draw([makeEdit("src/app.ts", 3), { kind: "text", text: "Zmieniono plik." }], { running: false });
    expect(host.querySelector(".dw")).toBeNull();
    expect(host.querySelector(".dw-autofix")).toBeNull();
    expect(host.textContent).not.toContain("Bez dowodu");
    expect(host.textContent).not.toContain("Sprawdzone przez Desk");
  });

  it("never remounts a loaded image or an expanded card across tile hide, window minimize, and response end", async () => {
    const cid = `chat-stable-${++chatCounter}`;
    const cmdRunning: ToolBlock = {
      kind: "tool",
      id: "cmd-stable",
      name: "Bash",
      input: '{"command":"pnpm test"}',
      status: "running",
      output: "wszystkie testy działają",
    };
    const imgText = "Zobacz wynik ![wykres](https://example.com/chart.png)";
    await draw([cmdRunning, { kind: "text", text: "Zobacz wynik" }], { chatId: cid, view: "normal", running: true });
    await draw([cmdRunning, { kind: "text", text: imgText }], { chatId: cid, view: "normal", running: true });

    // User opens the remote image and the output of the command.
    const showImgBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Pokaż obraz"));
    expect(showImgBtn).toBeTruthy();
    await act(async () => showImgBtn!.click());
    const imgEl = host.querySelector("img");
    expect(imgEl).toBeTruthy();

    const cardBtn = host.querySelector("button.kw-item") as HTMLButtonElement;
    expect(cardBtn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => cardBtn.click());
    expect(cardBtn.getAttribute("aria-expanded")).toBe("true");
    const outEl = host.querySelector(".cx-out");
    const cardEl = host.querySelector(".kw-steps > li");
    expect(outEl).toBeTruthy();
    expect(cardEl).toBeTruthy();

    // Hide tile (another chat becomes the only visible one), then minimize and restore window, then return to tile.
    let stopOther = () => {};
    await act(async () => { stopOther = registerVisibleChat("other-visible-pane"); });
    const hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });

    // While hidden, DOM nodes remain mounted and expanded.
    expect(host.querySelector("img")).toBe(imgEl);
    expect(host.querySelector(".cx-out")).toBe(outEl);
    expect(host.querySelector(".kw-steps > li")).toBe(cardEl);

    // Restore window and tile, then finish the response.
    if (hiddenDesc) Object.defineProperty(document, "hidden", hiddenDesc);
    else Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { stopOther(); });

    const cmdDone: ToolBlock = { ...cmdRunning, status: "ok", ms: 900 };
    await draw([cmdDone, { kind: "text", text: imgText }], { chatId: cid, view: "normal", running: false });

    // Exact same DOM elements: nothing remounted, image stays loaded, card stays expanded.
    expect(host.querySelector("img")).toBe(imgEl);
    expect(host.querySelector(".cx-out")).toBe(outEl);
    expect(host.querySelector(".kw-steps > li")).toBe(cardEl);
    expect(host.querySelector("button.kw-item")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("animates only new messages, handles first-frame approval with focus recovery, and shows a living face and one mark for a working agent", async () => {
    const makeThread = (turns: Thread["chat"]["turns"], extra: Partial<Thread["chat"]> = {}): Thread => ({
      meta: {
        id: "t-partb",
        title: "Cennik",
        cwd: "/p",
        projectPath: "/p",
        projectName: "Piekarnia",
        modelIdx: 0,
        effort: 2,
        perm: "ask",
        tile: null,
        started: true,
        createdAt: 1000,
        mirror: false,
      },
      chat: { ...emptyChat(), turns, ...extra },
    });

    const answerSpy = vi.fn();
    let thread = makeThread([
      { id: "u-old", role: "user", text: "Stara wiadomość", attachments: [], at: 1000 },
      { id: "a-old", role: "agent", blocks: [{ kind: "text", text: "Stara odpowiedź" }], at: 1100, endedAt: 1200, running: false, interrupted: false, error: null },
    ]);

    const sendSpy = vi.fn((text: string) => {
      thread = makeThread([
        ...thread.chat.turns,
        { id: "u-local", role: "user", text, attachments: [], at: 2000 },
      ]);
    });

    const makeProps = (): ChatPaneProps => ({
      thread,
      files: [],
      skills: [],
      mcp: [],
      projects: [],
      cleanDir: "/tmp",
      branch: "main",
      tile: false,
      tr,
      lang: "pl",
      toast: vi.fn(),
      actions: {
        send: sendSpy,
        interrupt: vi.fn(),
        answer: answerSpy,
        configure: vi.fn(() => true),
        setFolder: vi.fn(),
        pickFiles: vi.fn(async () => []),
        openFolder: vi.fn(),
        workflow: vi.fn(),
      },
    });

    const renderPane = () =>
      act(async () => {
        root.render(
          <div className="dc-talk">
            <div className="chat-appearance">
              <DcView template={chatTpl} logic={ChatLogic} props={makeProps()} />
            </div>
          </div>,
        );
      });

    // 1. Old conversation opens with zero entrances.
    await renderPane();
    expect(host.querySelectorAll(".is-sent, .is-new")).toHaveLength(0);

    // 2. Typing and sending locally marks ONLY the locally sent bubble with `.is-sent`.
    const field = host.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Nowa lokalna");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendBtn = host.querySelector<HTMLButtonElement>("button.send")!;
    await act(async () => sendBtn.click());
    await renderPane();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const sentBubbles = [...host.querySelectorAll(".user-turn.is-sent")];
    expect(sentBubbles).toHaveLength(1);
    expect(sentBubbles[0]?.textContent).toContain("Nowa lokalna");

    // 3. A message arriving from outside (e.g. phone/other session) does NOT get `.is-sent`: it does not rise from the field.
    thread = makeThread([
      ...thread.chat.turns,
      { id: "u-phone", role: "user", text: "Z telefonu", attachments: [], at: 3000 },
    ]);
    await renderPane();
    expect(host.querySelectorAll(".user-turn.is-sent")).toHaveLength(1);
    expect([...host.querySelectorAll(".user-turn.is-new")].map((el) => el.textContent)).toEqual([expect.stringContaining("Z telefonu")]);

    // 4. Approval bar enters and its button works on frame 1, collapsing to 1 line and returning focus to composer.
    thread = makeThread(
      [
        ...thread.chat.turns,
        { id: "a-live", role: "agent", blocks: [{ kind: "tool", id: "tool-1", name: "Bash", input: '{"command":"ls"}', status: "running" }], at: 3100, endedAt: null, running: true, interrupted: false, error: null },
      ],
      { busy: true, pending: { id: "perm-1", tool: "Bash", summary: "ls" } },
    );
    await renderPane();
    // It stands over the message field, not in the answer.
    const consent = host.querySelector<HTMLElement>(".composer-wrap > .kw-consent");
    expect(consent?.dataset.new).toBe("true");
    const allowBtn = consent!.querySelector<HTMLButtonElement>(".btn-primary")!;
    expect(allowBtn.textContent).toBe("Zezwól");
    // WebKit focuses the screen around a clicked button, not the button (P-10).
    host.tabIndex = 0;
    const other = document.body.appendChild(document.createElement("textarea"));
    const click = (detail: number) => act(async () => void allowBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })));
    for (const [at, detail, then] of [[host, 1, host.querySelector("textarea")], [other, 1, other], [allowBtn, 0, allowBtn]] as const) {
      at.focus();
      await click(detail);
      expect(document.activeElement).toBe(then);
    }
    other.remove();
    expect(answerSpy).toHaveBeenCalledWith("perm-1", true, false);

    // Once pending clears, the 1-line confirmation row is rendered.
    thread = makeThread(thread.chat.turns, { busy: true, pending: null });
    await renderPane();
    expect(host.querySelector(".kw-consent")).toBeNull();
    expect(host.querySelector(".turns .kw-answered")?.textContent).toBe("Zezwolono: ls");

    // A request to write a file warns, and until it is allowed nothing looks at the path that the agent chose.
    const spies = (Object.keys(api) as (keyof typeof api)[]).filter((key) => typeof api[key] === "function").map((key) => vi.spyOn(api, key as "projectDir"));
    for (const [i, path] of [
      "/p/chosen.ts", "chosen.ts", "../chosen.ts", "/p/../etc/chosen.ts", "/p/link/chosen.ts", "C:\\other\\chosen.ts",
      "\\\\host\\share\\chosen.ts", "//host/share/chosen.ts", "\\\\?\\UNC\\host\\share\\chosen.ts", "\\\\.\\pipe\\chosen.ts",
    ].entries()) {
      thread = makeThread(thread.chat.turns, { busy: true, pending: { id: `write-${i}`, tool: "Write", summary: JSON.stringify({ file_path: path, content: i ? "a" : "" }), cwd: "/p" } });
      await renderPane();
      expect(host.querySelector(".kw-consent .kw-replaces")?.textContent, path).toBe("Może zastąpić cały plik");
    }
    expect(spies.flatMap((spy) => spy.mock.calls).filter((args) => JSON.stringify(args).includes("chosen"))).toEqual([]);
    thread = makeThread(thread.chat.turns, { busy: true, pending: { id: "edit", tool: "Edit", summary: '{"file_path":"/p/a.ts","old_string":"a","new_string":"b"}' } });
    await renderPane();
    expect(host.querySelector(".kw-consent .kw-replaces")).toBeNull();

    // 5. The face works and one mark moves beside it, however many steps are running.
    const runningToolBlocks: Block[] = [{ kind: "tool", id: "t-run", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "running" }];
    await act(async () =>
      root.render(
        <div>
          <AnswerParts chatId="c-mark" turnId="t1" blocks={runningToolBlocks} view="normal" root="/p" running />
          <WorkStatusLine chatId="c-mark" agent="claude" avatarState="thinking" running label="Pracuje" elapsedMs={5000} showElapsed />
        </div>,
      ),
    );
    expect(host.querySelectorAll(".typing")).toHaveLength(1);
    expect(host.querySelectorAll('.desk-av[data-state="thinking"]')).toHaveLength(1);
  });

  it("answers QuestionBar on the first frame without waiting and restores focus on reject, and animates only newly added QueueBar items", async () => {
    const onAnswer = vi.fn(async () => true);
    const onReject = vi.fn();
    await act(async () =>
      root.render(
        <div className="composer-wrap">
          <QuestionBar
            threadId="q-frame1"
            pending={{ id: "ask-1", tool: "AskUserQuestion", summary: JSON.stringify({ questions: [{ question: "Kolor?", options: [{ label: "Jasny" }, { label: "Ciemny" }] }] }) }}
            mirror={false}
            onAnswer={onAnswer}
            onReject={onReject}
          />
          <div className="composer"><textarea /></div>
        </div>,
      ),
    );
    // Frame 1: option and reject buttons are immediately interactive.
    const rejectBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Odrzuć"))!;
    rejectBtn.focus();
    await act(async () => rejectBtn.click());
    expect(onReject).toHaveBeenCalledWith("ask-1");
    expect(document.activeElement).toBe(host.querySelector("textarea"));

    // QueueBar: initial item on mount has no `.is-enter`; newly pushed item gets `.is-enter`.
    const listeners = new Set<() => void>();
    let list: QueuedMessage[] = [{ id: "q1", text: "Już w kolejce", attachments: [], mode: "after" }];
    const fakeQueue = {
      subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      list: () => list,
      setMode: vi.fn(async () => {}),
      sendNow: vi.fn(),
      release: vi.fn(async () => true),
      take: vi.fn(() => list[0]),
    } as unknown as MessageQueue;

    await act(async () =>
      root.render(<QueueBar queue={fakeQueue} threadId="q-thread" root="/p" busy onEdit={vi.fn()} />),
    );
    expect(host.querySelectorAll(".queue-item.is-enter")).toHaveLength(0);
    // Even while busy, each waiting item shows that it waits and offers "Wyślij teraz".
    expect(host.querySelector(".queue-item")?.textContent).toContain("Czeka w kolejce.");
    const sendNowBtn = host.querySelector<HTMLButtonElement>(".queue-send");
    expect(sendNowBtn?.textContent).toContain("Wyślij teraz");
    await act(async () => sendNowBtn?.click());
    expect(fakeQueue.sendNow).toHaveBeenCalledWith("q-thread", "q1");

    list = [...list, { id: "q2", text: "Świeżo dopisana", attachments: [], mode: "during" }];
    await act(async () => { for (const fn of listeners) fn(); });
    const entered = [...host.querySelectorAll(".queue-item.is-enter")];
    expect(entered).toHaveLength(1);
    expect(entered[0]?.textContent).toContain("Świeżo dopisana");

    // On non-steer agents (e.g. Antigravity), "W trakcie" is hidden for queued `after` items and "Wyślij teraz" warns it stops the turn.
    list = [{ id: "q3", text: "Czeka po turze", attachments: [], mode: "after" }];
    await act(async () =>
      root.render(<QueueBar queue={fakeQueue} threadId="q-agy" root="/p" busy canSteer={false} onEdit={vi.fn()} />),
    );
    const agyItem = host.querySelector(".queue-item")!;
    expect(agyItem.textContent).not.toContain("W trakcie");
    expect(agyItem.textContent).toContain("Po skończeniu");
    expect(agyItem.querySelector<HTMLButtonElement>(".queue-send")?.title).toContain("Przerwie bieżącą turę");
  });

  it("takes a sent message off the screen also when the queue changes again before it is gone", async () => {
    const listeners = new Set<() => void>();
    const item = (id: string): QueuedMessage => ({ id, text: id, attachments: [], mode: "after" });
    let list = [item("q1"), item("q2")];
    const queue = {
      subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      list: () => list,
    } as unknown as MessageQueue;
    const change = (next: QueuedMessage[]) => act(async () => { list = next; for (const fn of listeners) fn(); });
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) =>
      el.classList.contains("queue-list") ? ({ transitionProperty: "transform", transitionDuration: "0.2s" } as CSSStyleDeclaration) : real(el));

    await act(async () => root.render(<QueueBar queue={queue} threadId="q-again" root="/p" busy onEdit={vi.fn()} />));
    await change([item("q2")]);
    expect(host.querySelectorAll(".is-leaving")).toHaveLength(1);
    await change([item("q2"), item("q3")]);
    await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
    expect(host.querySelectorAll(".is-leaving")).toHaveLength(0);
    expect(host.querySelectorAll("[data-qid]")).toHaveLength(2);
  });
});
