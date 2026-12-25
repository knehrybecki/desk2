import type { SessionInfo } from "@desk2/protocol";
import { isConsent, isQuestionTool, parseQuestions } from "@/lib/attention";
import { approvalText, type PermissionDetails } from "@/lib/chatModel";
import type { Thread } from "@/lib/chatStore";
import { chatNow } from "@/lib/childReports";
import type { ProgramStatus } from "@/lib/programStatus";
import { threadModel } from "@/lib/tileChat";
import { wholeRequest } from "./phoneChat";

/** `owner_events::Said`: what the cards, the bell and the unlocked phones show. The push servers get none of it. */
export interface Said {
  name: string;
  project: string;
  agent: string;
  text: string;
  command?: string;
  answers?: string[];
  /** The request that an answer has to name. */
  request?: string;
  /** Not all of the request is here, so nobody may agree to it from a card. */
  cut?: boolean;
  /** Seconds of work, when it has ended. */
  took?: number;
}

/** What Rust passes on (`owner_events.rs`). */
export interface OwnerEvent { id: string; what: "approval" | "question" | "finished" | "failed"; /** The conversation as the phone knows it. */ chat: string; /** For Rust alone: work on a disk that is away has not ended. */ path?: string; said?: Said }

/** The chat asks no more; without `request` it works again. */
export interface OwnerSettled { chat: string; request?: string }

/** An answer older than this was not given just now: it came with a conversation read from the disk. */
const FRESH_MS = 60_000;
/** As long as a text of the list may be (`inbox.rs`); a longer question is read whole in the conversation. */
const TEXT = 280;
type Tr = (text: string) => string;

/** What the agent asks, as its card says it. */
function asked(pending: PermissionDetails, tr: Tr): Pick<Said, "text" | "command" | "answers" | "request" | "cut"> {
  if (isQuestionTool(pending.tool)) {
    const questions = parseQuestions(pending.summary);
    const [one] = questions;
    // A card answers one plain question; more of them, a choice of several answers and a consent need the form in the conversation.
    const ready = questions.length === 1 && !one.multi && !isConsent(one) && one.question.length <= TEXT && one.options.length <= 4;
    return { text: questions.map((q) => q.question).join(" "), answers: ready ? one.options : [], request: pending.id };
  }
  const { title, text } = approvalText(pending.tool, pending.summary, tr, pending.brake);
  // A yes covers the whole input, so the card shows the fields that the short text leaves out, such as the change in a file.
  const command = wholeRequest(text, withoutRemark(pending.summary));
  return { text: title, command, request: pending.id, cut: title.length > TEXT || !(title && (command || !pending.summary.trim())) };
}

/** The remark of the agent beside a command does nothing by itself. */
function withoutRemark(input: string): string {
  try {
    const { description, ...rest } = JSON.parse(input);
    return typeof rest.command === "string" && typeof description === "string" ? JSON.stringify(rest) : input;
  } catch {
    return input;
  }
}

/** The id of a conversation in the lists of the phone, as `conversation_of` in mcp.rs. */
export function phoneChat(threadId: string): string {
  if (threadId.startsWith("seschat:")) return threadId.slice("seschat:".length);
  return threadId.startsWith("bot:") ? threadId : `talk:${threadId}`;
}

/** The hooks tell about the terminals. A chat has none, so what happens in it is seen here. */
export function chatNotices(taskWaits: (threadId: string) => boolean = () => false, now: () => number = Date.now, { settled = () => {}, tr = (text) => text, titleOf = () => undefined }: {
  settled?: (event: OwnerSettled) => void;
  tr?: Tr;
  /** The name that the owner gave to a tile. */
  titleOf?: (slug: string) => string | undefined;
} = {}): (threads: readonly Thread[]) => OwnerEvent[] {
  let known = new Map<string, { ended: string; asked: string; worked: boolean; since: number }>();
  return (threads) => {
    const out: OwnerEvent[] = [];
    const next: typeof known = new Map();
    for (const thread of threads) {
      const { meta, chat } = thread;
      // A mirror is a view of a terminal. In the channel of the team every bot has a chat of its own.
      if (meta.mirror || meta.temporary || meta.id.startsWith("bot-team:")) continue;
      const before = known.get(meta.id);
      const state = chatNow(thread, taskWaits(meta.id));
      const name = phoneChat(meta.id);
      const at = chat.turns.at(-1)?.at ?? 0;
      const said = { name: (meta.tile && titleOf(meta.tile)) || meta.title, project: meta.projectPath ?? "", agent: threadModel(meta).agent };
      // A message sent while the agent works belongs to the same piece of work.
      const since = before?.worked ? before.since : chat.turns.findLast((t) => t.role === "user")?.at ?? 0;
      let { ended = "", asked: open = "" } = before ?? {};
      const pending = state.kind === "asks" ? chat.pending : null;
      if (open && open !== pending?.id) settled({ chat: name, request: open });
      if (state.kind === "work" && before && !before.worked) settled({ chat: name });
      if (pending && pending.id !== open) {
        out.push({ id: `chat-asks:${meta.id}:${at}:${pending.id}`, what: isQuestionTool(pending.tool) ? "question" : "approval", chat: name, said: { ...said, ...asked(pending, tr) } });
      }
      open = pending?.id ?? "";
      const last = chat.turns.findLast((t) => t.role === "agent");
      const stamp = Math.max(at, last?.role === "agent" ? last.endedAt ?? 0 : 0);
      if (state.kind === "done" || state.kind === "failed") {
        const end = `${state.kind}:${stamp}:${chat.turns.at(-1)?.id}`;
        // Without `before` it is a conversation from the disk. It counts when it was seen at work, or has just ended between two looks.
        if (before && end !== ended && (before.worked || now() - stamp < FRESH_MS)) out.push({ id: `chat-end:${meta.id}:${end}`, what: state.kind === "done" ? "finished" : "failed", chat: name, path: meta.cwd, said: { ...said, text: state.text ?? "", ...(since && stamp >= since ? { took: Math.round((stamp - since) / 1000) } : {}) } });
        ended = end;
      } else if (state.kind === "none") ended = "";
      next.set(meta.id, { ended, asked: open, worked: state.kind === "work" || state.kind === "asks", since });
    }
    // A conversation that was closed asks nobody.
    for (const [id, was] of known) if (was.asked && !next.has(id)) settled({ chat: phoneChat(id), request: was.asked });
    known = next;
    return out;
  };
}

/** Terminals of agents without hooks, when the program itself says how it stands (OSC 7501). Claude and Codex tell Rust. */
export function programNotices(): (statuses: Record<string, ProgramStatus>, sessions: readonly SessionInfo[]) => OwnerEvent[] {
  let known: Record<string, ProgramStatus> = {};
  return (statuses, sessions) => {
    const out: OwnerEvent[] = [];
    for (const [slug, now] of Object.entries(statuses)) {
      const before = known[slug]?.status;
      const agent = sessions.find((s) => s.slug === slug)?.agent;
      if (!agent || agent === "claude" || agent === "codex" || before === now.status) continue;
      const what = now.status === "waiting" ? "approval" : before !== "working" && before !== "waiting" ? null
        : now.status === "error" ? "failed" : now.status === "finished" || now.status === "idle" ? "finished" : null;
      if (what) out.push({ id: `program:${slug}:${now.status}:${now.ts}`, what, chat: slug });
    }
    known = statuses;
    return out;
  };
}
