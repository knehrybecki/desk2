import type { Notice, NoticeView } from "@desk2/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { emptyChat, type ChatState } from "./chatModel";
import type { Thread } from "./chatStore";
import { conversationState, conversationTime, dayGroup } from "./conversationList";

// A zone with a change of the clock: 29 March 2026 has 23 hours, 25 October 2026 has 25.
beforeAll(() => void vi.stubEnv("TZ", "Europe/Warsaw"));
afterAll(() => void vi.unstubAllEnvs());

const at = (day: string, time = "12:00") => new Date(`${day}T${time}:00`).getTime();

describe("the day group of a conversation", () => {
  it("goes by the calendar day, not by 24 hours", () => {
    const now = at("2026-06-10", "00:05");
    expect(dayGroup(at("2026-06-10", "00:00"), now)).toBe("today");
    expect(dayGroup(at("2026-06-09", "23:59"), now)).toBe("yesterday");
    expect(dayGroup(at("2026-06-09", "00:00"), now)).toBe("yesterday");
    expect(dayGroup(at("2026-06-08", "23:59"), now)).toBe("week");
  });

  it("keeps today and six days before it in the last 7 days", () => {
    const now = at("2026-06-10");
    expect(dayGroup(at("2026-06-04", "00:00"), now)).toBe("week");
    expect(dayGroup(at("2026-06-03", "23:59"), now)).toBe("older");
    expect(dayGroup(at("2025-06-10"), now)).toBe("older");
  });

  it("is not moved by a change of the clock", () => {
    expect(new Date(at("2026-03-29")).getTimezoneOffset()).not.toBe(new Date(at("2026-03-28")).getTimezoneOffset());
    // Spring: only 23 hours lie between the two midnights.
    expect(dayGroup(at("2026-03-29", "00:30"), at("2026-03-30", "00:10"))).toBe("yesterday");
    expect(dayGroup(at("2026-03-28", "23:30"), at("2026-03-30", "00:10"))).toBe("week");
    // Autumn: more than 24 hours can pass within one day.
    expect(dayGroup(at("2026-10-25", "00:05"), at("2026-10-25", "23:55"))).toBe("today");
    expect(dayGroup(at("2026-10-24", "00:05"), at("2026-10-25", "23:55"))).toBe("yesterday");
    expect(dayGroup(at("2026-10-19"), at("2026-10-25"))).toBe("week");
    expect(dayGroup(at("2026-10-18"), at("2026-10-25"))).toBe("older");
  });

  it("takes a time a little ahead of the clock as today", () => {
    expect(dayGroup(at("2026-06-11", "00:01"), at("2026-06-10", "23:59"))).toBe("today");
  });
});

describe("the time beside a conversation", () => {
  it("is the hour today and yesterday, and the date before that", () => {
    const now = at("2026-06-10", "09:00");
    expect(conversationTime(at("2026-06-10", "08:05"), now)).toBe("08:05");
    expect(conversationTime(at("2026-06-09", "22:40"), now)).toBe("22:40");
    expect(conversationTime(at("2026-06-08", "22:40"), now)).toBe("08.06");
  });
});

const thread = (chat: Partial<ChatState> = {}) => ({ meta: { id: "c1" }, chat: { ...emptyChat(), ...chat } }) as unknown as Thread;
const answer = (over: object = {}) => ({ role: "agent", id: "a1", at: 1, running: false, blocks: [{ kind: "text", text: "Gotowe." }], ...over }) as unknown as ChatState["turns"][number];
const notices = (dots: string[] = [], rows: Partial<Notice>[] = []): NoticeView => ({ locked: false, dots, rows: rows as Notice[] });
const state = (t: Thread | undefined, view = notices(), queued = false) => conversationState("c1", t, queued, view);

describe("the state of a conversation", () => {
  it("says nothing of a conversation at rest", () => {
    expect(state(thread({ turns: [answer()] }))).toEqual({ status: "", unread: false });
    expect(state(undefined)).toEqual({ status: "", unread: false });
  });

  it("works in the background when its answer has ended and something of it still does", () => {
    const behind = (t: Thread, view = notices()) => conversationState("c1", t, false, view, true).status;
    expect(behind(thread({ turns: [answer()] }))).toBe("background");
    // Not a green check, also when nobody has read the answer yet.
    expect(behind(thread({ turns: [answer()] }), notices(["c1"]))).toBe("background");
    expect(behind(thread({ busy: true }))).toBe("working");
    const pending = { id: "r1", tool: "Bash", summary: "ls" } as ChatState["pending"];
    expect(behind(thread({ busy: true, pending }))).toBe("waiting");
  });

  it("wakes by itself when its answer has ended and nothing of it works", () => {
    const wakes = (t: Thread, works = false) => conversationState("c1", t, false, notices(["talk:c1"]), works, 5);
    expect(wakes(thread({ turns: [answer()] }))).toEqual({ status: "wakes", unread: true, wakesAt: 5 });
    expect(wakes(thread({ turns: [answer()] }), true).status).toBe("background");
    expect(wakes(thread({ busy: true })).status).toBe("working");
  });

  it("works while the agent works or a queued task will start", () => {
    expect(state(thread({ busy: true })).status).toBe("working");
    expect(state(thread({ turns: [answer()] }), notices(), true).status).toBe("working");
  });

  it("waits when the agent asks for a yes or an answer, though it is busy", () => {
    const pending = { id: "r1", tool: "Bash", summary: "ls" } as ChatState["pending"];
    expect(state(thread({ busy: true, pending })).status).toBe("waiting");
  });

  it("waits for a yes that a tool of Desk asks for in the list of notices", () => {
    const row = { chat: "talk:c1", part: "waiting", via: "tool", kind: "approval" } as const;
    expect(state(thread({ busy: true }), notices([], [row])).status).toBe("waiting");
    // What the chat itself asked is judged by the chat: an entry that lags behind must not stay.
    expect(state(thread({ busy: true }), notices([], [{ ...row, via: "chat" }])).status).toBe("working");
    expect(state(thread({ busy: true }), notices([], [{ ...row, chat: "talk:other" }])).status).toBe("working");
  });

  it("shows an error of the last answer with detail, also of a conversation without a tab", () => {
    expect(state(thread({ error: "zepsute" }))).toEqual({ status: "error", unread: false, now: "zepsute" });
    expect(state(thread({ turns: [answer({ error: "zepsute" })] }))).toEqual({ status: "error", unread: false, now: "zepsute" });
    expect(state(undefined, notices([], [{ chat: "talk:c1", part: "waiting", kind: "failed", text: "Brak połączenia" }]))).toEqual({ status: "error", unread: false, now: "Brak połączenia" });
  });

  it("keeps unread separate from status without setting finished", () => {
    expect(state(thread({ turns: [answer()] }), notices(["talk:c1"]))).toEqual({ status: "", unread: true });
    expect(state(undefined, notices(["talk:c1"]))).toEqual({ status: "", unread: true });
  });

  it("reports current waiting question and active tool step without churning on streaming text", () => {
    const pending = { id: "r1", tool: "Write", summary: JSON.stringify({ file_path: "rabaty.xlsx", content: "x" }) } as ChatState["pending"];
    const waitRes = state(thread({ busy: true, pending }));
    expect(waitRes.status).toBe("waiting");
    expect(waitRes.now).toContain("rabaty.xlsx");

    const toolTurn = answer({ running: true, blocks: [{ kind: "tool", id: "t1", name: "Read", input: JSON.stringify({ file_path: "src/vat.ts" }), status: "running" }] });
    expect(state(thread({ busy: true, turns: [toolTurn] }))).toEqual({ status: "working", unread: false, now: "Czyta vat.ts" });

    const streamingTurn = answer({ running: true, blocks: [{ kind: "text", text: "Słowo po słowie…" }] });
    expect(state(thread({ busy: true, turns: [streamingTurn] }))).toEqual({ status: "working", unread: false });
  });

  it("works again over an unread answer", () => {
    expect(state(thread({ busy: true }), notices(["talk:c1"]))).toEqual({ status: "working", unread: true });
  });
});
