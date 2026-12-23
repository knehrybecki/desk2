import type { PhoneAsk, PhoneChat, PhoneTurn, RemoteSession } from "@desk2/protocol";
import type { TeamMessage } from "@/lib/botTeam";
import { isQuestionTool, parseQuestions } from "@/lib/attention";
import { alwaysText, approvalText, contextPercent, describeTool, sentMessage, type AgentTurn, type ChatState, type PermissionDetails, type Turn } from "@/lib/chatModel";
import type { Thread } from "@/lib/chatStore";
import type { DotOutgoing, DotPage } from "@/lib/dotChat";
import type { QueuedMessage } from "@/lib/messageQueue";
import { threadEffort, threadModel } from "@/lib/tileChat";

// Conversations of the window as the phone reads them. The limits are those of `phone.rs`, which does the same
// for a conversation in a terminal.

const MAX_TURNS = 30;
const MAX_CHARS = 600_000;
const MAX_FILE_LINES = 200;
const MAX_LINE = 400;
const MAX_DETAIL = 160;
const MAX_ASK = 20_000;

type Tr = (text: string) => string;
type State = RemoteSession["state"];

const head = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
export const oneLine = (text: string, max: number) => head(text.replace(/\s+/g, " ").trim(), max);
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export const chatState = (chat: Pick<ChatState, "pending" | "busy">): State => (chat.pending ? "waiting" : chat.busy ? "working" : "idle");

/** The last words of the agent, for a line in a list. */
export function lastSaid(turns: readonly Turn[]): string {
  for (const turn of [...turns].reverse()) {
    if (turn.role !== "agent") continue;
    const text = [...turn.blocks].reverse().find((b) => b.kind === "text" && b.text.trim());
    if (text?.kind === "text") return oneLine(text.text, 160);
  }
  return "";
}

function addAnswer(out: PhoneTurn, turn: AgentTurn, tr: Tr) {
  out.ended = turn.endedAt ?? turn.seen ?? turn.at;
  for (const b of turn.blocks) {
    if (b.kind === "text") {
      if (b.text.trim()) out.blocks.push({ kind: "text", text: b.text });
      continue;
    }
    if (b.kind === "peer") out.blocks.push({ kind: "peer", sent: false, who: b.from, text: b.text });
    if (b.kind !== "tool") continue;
    const sent = sentMessage(b);
    if (sent) {
      out.blocks.push({ kind: "peer", sent: true, who: sent.who, text: sent.text });
      continue;
    }
    const { kind, verb, target } = describeTool(b.name, b.input, tr);
    out.blocks.push({
      kind: "step", name: verb ?? b.name, detail: oneLine(target, MAX_DETAIL),
      ...(kind === "shell" && { command: true, state: b.status === "error" ? "failed" : b.status === "running" ? "running" : "done", ...(b.ms !== undefined && { ms: b.ms }) }),
    });
    if (b.status === "error") continue;
    for (const change of b.changes ?? []) {
      const lines = change.hunks.flatMap((h) => h.lines);
      const file = out.files.find((f) => f.path === change.path);
      if (!file) out.files.push({ path: change.path, added: change.added, removed: change.removed, lines });
      else {
        file.added += change.added;
        file.removed += change.removed;
        file.lines.push(...lines);
      }
    }
  }
  if (turn.error) out.blocks.push({ kind: "text", text: turn.error });
  for (const file of out.files) file.lines = file.lines.slice(0, MAX_FILE_LINES).map((l) => head(l, MAX_LINE));
}

export function phoneTurns(turns: readonly Turn[], tr: Tr): PhoneTurn[] {
  const out: PhoneTurn[] = [];
  let open = false;
  for (const turn of turns) {
    if (turn.role === "user") {
      out.push({ user: [turn.text, ...turn.attachments.map(baseName)].filter(Boolean).join("\n"), started: turn.at, ended: turn.at, blocks: [], files: [] });
      open = true;
      continue;
    }
    if (!open) out.push({ user: "", started: turn.at, ended: turn.at, blocks: [], files: [] });
    addAnswer(out.at(-1)!, turn, tr);
    open = false;
  }
  return out;
}

/** The newest turns that fit one answer. */
function newest(turns: PhoneTurn[]): { turns: PhoneTurn[]; cut: boolean } {
  let size = 0;
  let from = turns.length;
  while (from > 0 && turns.length - from < MAX_TURNS) {
    size += JSON.stringify(turns[from - 1]).length;
    if (size > MAX_CHARS && from < turns.length) break;
    from--;
  }
  return { turns: turns.slice(from), cut: from > 0 };
}

/** The short text of a request and every field that it leaves out: a yes covers the whole input. */
export function wholeRequest(text: string, input: string): string {
  let fields: unknown;
  try {
    fields = JSON.parse(input);
  } catch {
    fields = null;
  }
  if (!fields || typeof fields !== "object") return text.includes(input) ? text : [text, input].filter(Boolean).join("\n");
  if (text.includes(input)) return text;
  const rest = Object.entries(fields).flatMap(([name, value]) => {
    const shown = typeof value === "string" ? value : JSON.stringify(value);
    return shown === text ? [] : [`${name}: ${shown}`];
  });
  return [text, ...rest].filter(Boolean).join("\n");
}

export function phoneAsk(pending: PermissionDetails | null, tr: Tr): PhoneAsk | null {
  if (!pending) return null;
  const questions = isQuestionTool(pending.tool) ? parseQuestions(pending.summary) : [];
  const short = questions.length ? null : approvalText(pending.tool, pending.summary, tr);
  const title = short ? short.title : questions[0].question;
  const text = short ? wholeRequest(short.text, pending.summary) : "";
  const cut = text.length > MAX_ASK;
  const always = short && !cut && pending.alwaysRule ? alwaysText(pending.alwaysRule, tr) : "";
  // A rule too long to read on a phone is not offered there.
  return { id: pending.id, title, text: text.slice(0, MAX_ASK), cut, ...(always && always.length <= MAX_LINE && { always }), questions: questions.map(({ details: _, ...q }) => q) };
}

/** Short and the same for the same content: tells the phone whether anything changed. */
function revOf(content: unknown): string {
  const text = JSON.stringify(content);
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = (Math.imul(b, 33) + c) | 0;
  }
  return `w:${text.length}:${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

type Full = Extract<PhoneChat, { turns: PhoneTurn[] }>;

function answer(content: Omit<Full, "rev" | "state" | "cut" | "found">, state: State, after?: string | null): PhoneChat {
  const body = { ...content, ...newest(content.turns), found: true };
  const rev = revOf([body, state]);
  return rev === after ? { rev, same: true, state } : { ...body, rev, state };
}

/** Agent of a thread by the names that the phone has: Antigravity is not Gemini. */
export const threadAgent = ({ meta }: Pick<Thread, "meta">): string =>
  meta.autoModel ? "auto" : meta.selectedModel?.program === "agy" ? "agy" : threadModel(meta).agent;

export function threadChat(thread: Thread, title: string, queued: readonly QueuedMessage[], tr: Tr, after?: string | null): PhoneChat {
  const { meta, chat } = thread;
  const model = threadModel(meta);
  return answer({
    permission: meta.perm,
    agent: threadAgent(thread),
    title: title || meta.title,
    model: meta.autoModel ? "Auto" : meta.selectedModel?.name ?? model.name,
    effort: threadEffort(meta),
    turns: phoneTurns(chat.turns, tr),
    window: true,
    pending: phoneAsk(chat.pending, tr),
    queued: queued.filter((m) => m.mode !== "now").map((m) => m.text),
    queue: queued.map((m) => ({
      id: m.id, text: m.text || m.attachments.map((a) => baseName(a.path)).join(", "), mode: m.mode,
      ...(m.state && { state: m.state }), ...(m.answer && { answer: head(m.answer, MAX_ASK) }),
    })),
    context: chat.usage && chat.usage.contextUsed !== null ? contextPercent(chat.usage) : null,
    error: chat.error,
  }, chatState(chat), after);
}

const turnOf = (user: string, at: number): PhoneTurn => ({ user, started: at, ended: at, blocks: [], files: [] });

export function teamChat(messages: readonly TeamMessage[], busy: boolean, title: string, after?: string | null): PhoneChat {
  const turns = messages.map((m): PhoneTurn => m.role === "user"
    ? turnOf(m.text, m.createdAt)
    : { ...turnOf("", m.createdAt), by: m.botName ?? "", blocks: m.text ? [{ kind: "text", text: m.text }] : [] });
  return answer({ permission: "", agent: "team", title, model: null, effort: null, turns }, busy ? "working" : "idle", after);
}

export function dotChat(page: DotPage, outgoing: readonly DotOutgoing[], waits: boolean, title: string, after?: string | null): PhoneChat {
  const turns: PhoneTurn[] = [];
  for (const m of page.messages) {
    const text = [m.text, ...(m.files ?? [])].filter(Boolean).join("\n");
    if (m.role === "user") {
      turns.push(turnOf(text, m.createdAtMs));
      continue;
    }
    if (!turns.length) turns.push(turnOf("", m.createdAtMs));
    const last = turns.at(-1)!;
    last.blocks.push({ kind: "text", text });
    last.ended = m.createdAtMs;
  }
  for (const m of outgoing) turns.push(turnOf(m.text, m.createdAtMs));
  const error = outgoing.find((m) => m.error)?.error ?? null;
  const working = waits || outgoing.some((m) => !m.error);
  return answer({ permission: "", agent: "dot", title, model: null, effort: null, turns, error }, working ? "working" : "idle", after);
}
