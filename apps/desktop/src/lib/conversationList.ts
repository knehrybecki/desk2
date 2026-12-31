import type { NoticeView } from "@desk2/protocol";
import { useEffect, useState } from "react";
import { phoneChat } from "@/phone/chatNotices";
import { isQuestionTool, parseQuestions } from "./attention";
import { askTitle, approvalText, type AgentTurn, type PermissionDetails } from "./chatModel";
import type { Thread } from "./chatStore";
import { chatNow } from "./childReports";
import { workStep } from "./composerLight";

// The list of Rozmowy: the day a conversation belongs to, and what it is doing.

export { conversationTime, dayGroup, type DayGroup } from "@desk2/protocol";

/** Local calendar day key (`YYYY-MM-DD`) used to group same-day "Ekran na żywo" conversations. */
export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local `HH:MM` clock time for a conversation inside a same-day "Ekran na żywo" group. */
export function liveClockTime(at: number): string {
  return new Date(at).toTimeString().slice(0, 5);
}

/** The day it is now. Looked at twice a minute, so it moves on after midnight, also when the Mac slept over it. */
export function useToday(): string {
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    const timer = setInterval(() => setDay(new Date().toDateString()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return day;
}

export interface ConversationState {
  /** As `data-status` of a session in Sesje; "": nothing to show (unread uses its own dot, never "finished"). */
  status: "waiting" | "working" | "background" | "wakes" | "error" | "";
  unread: boolean;
  /** What the agent is doing, asking, or failed on right now (shown on the second line). */
  now?: string;
  /** With "wakes": when, Unix ms. */
  wakesAt?: number;
}

type Tr = (text: string) => string;

const firstLine = (text: string | undefined): string => {
  if (!text) return "";
  const line = text.split("\n").find((l) => l.trim())?.replace(/\s+/g, " ").trim() ?? "";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
};

function waitingDetail(ask: PermissionDetails, tr: Tr): string {
  if (isQuestionTool(ask.tool)) {
    const [q] = parseQuestions(ask.summary);
    if (q?.question) return firstLine(q.question);
  }
  const summary = [askTitle(ask, tr), firstLine(approvalText(ask.tool, ask.summary, tr, ask.brake).text)].filter(Boolean).join(" ");
  return firstLine(summary || ask.summary || ask.tool);
}

/** Current active step from a running agent turn; returns "" for plain streaming text so token deltas do not re-render the list. */
function workingDetail(thread: Thread | undefined, tr: Tr): string {
  if (!thread) return "";
  const turn = thread.chat.turns.findLast((t): t is AgentTurn => t.role === "agent");
  if (!turn?.running) return "";
  const { blocks } = turn;
  const hasActiveTool = blocks.some((b) => b.kind === "tool" && b.status === "running");
  const hasActiveSubagent = blocks.some((b) => b.kind === "subagent" && b.status === "running");
  const last = blocks.at(-1);
  const hasCompaction = last?.kind === "compaction" && last.state === "running";
  if (!hasActiveTool && !hasActiveSubagent && !hasCompaction) return "";
  return firstLine(workStep(blocks, tr));
}

/**
 * From the sources that the rest of Desk reads: the chat itself (as the notices and the Manager judge it) and the list
 * of notices, which holds the dots and what a tool of Desk asks. Nothing of it is kept here, so after a restart a
 * conversation is not at work.
 */
export function conversationState(
  id: string,
  thread: Thread | undefined,
  queued: boolean,
  notices: Pick<NoticeView, "rows" | "dots">,
  works = false,
  wakesAt?: number,
  tr: Tr = (t) => t,
): ConversationState {
  const chat = phoneChat(id);
  const rows = notices.rows.filter((r) => r.chat === chat && r.part === "waiting");
  const toolWait = rows.find((r) => r.via === "tool" && (r.kind === "approval" || r.kind === "question"));
  const failedRow = rows.find((r) => r.kind === "failed");
  const nowInfo = thread && chatNow(thread, queued);
  const kind = nowInfo?.kind;
  const unread = notices.dots.includes(chat);
  const status: ConversationState["status"] = kind === "asks" || toolWait ? "waiting"
    : kind === "work" ? "working"
      : kind === "failed" || failedRow ? "error"
        : works ? "background" : wakesAt ? "wakes" : "";

  let now = "";
  if (status === "waiting") {
    now = thread?.chat.pending
      ? waitingDetail(thread.chat.pending, tr)
      : firstLine(toolWait?.text ?? rows.find((r) => r.kind === "approval" || r.kind === "question")?.text);
  } else if (status === "working") {
    now = workingDetail(thread, tr);
  } else if (status === "error") {
    now = firstLine(nowInfo?.kind === "failed" ? nowInfo.text : failedRow?.text);
  }

  return {
    status,
    unread,
    ...(now ? { now } : {}),
    ...(status === "wakes" ? { wakesAt } : {}),
  };
}
