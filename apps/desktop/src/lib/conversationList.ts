import type { NoticeView } from "@desk2/protocol";
import { useEffect, useState } from "react";
import { phoneChat } from "@/phone/chatNotices";
import type { Thread } from "./chatStore";
import { chatNow } from "./childReports";

// The list of Rozmowy: the day a conversation belongs to, and what it is doing.

export type DayGroup = "today" | "yesterday" | "week" | "older";

/** The calendar day of the local zone as a number, so a day of 23 or 25 hours counts as one. */
const dayOf = (ms: number) => {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
};

/** `week`: the last 7 days with today, without today and yesterday. */
export function dayGroup(at: number, now: number): DayGroup {
  const days = dayOf(now) - dayOf(at);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return days < 7 ? "week" : "older";
}

export function conversationTime(at: number, now: number): string {
  const d = new Date(at);
  if (dayOf(now) - dayOf(at) <= 1) return d.toTimeString().slice(0, 5);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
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
  /** As `data-status` of a session in Sesje; "": nothing to show. */
  status: "waiting" | "working" | "error" | "finished" | "";
  unread: boolean;
}

/**
 * From the sources that the rest of Desk reads: the chat itself (as the notices and the Manager judge it) and the list
 * of notices, which holds the dots and what a tool of Desk asks. Nothing of it is kept here, so after a restart a
 * conversation is not at work.
 */
export function conversationState(id: string, thread: Thread | undefined, queued: boolean, notices: Pick<NoticeView, "rows" | "dots">): ConversationState {
  const chat = phoneChat(id);
  const rows = notices.rows.filter((r) => r.chat === chat && r.part === "waiting");
  const now = thread && chatNow(thread, queued).kind;
  const unread = notices.dots.includes(chat);
  const status = now === "asks" || rows.some((r) => r.via === "tool" && (r.kind === "approval" || r.kind === "question")) ? "waiting"
    : now === "work" ? "working"
      : now === "failed" || rows.some((r) => r.kind === "failed") ? "error"
        : unread ? "finished" : "";
  return { status, unread };
}
