import type { NoticeView } from "@desk2/protocol";
import { wakesIn, workingIn, type BackgroundView } from "./background";
import type { Thread } from "./chatStore";
import { conversationState, conversationTime, dayGroup, dayKey, liveClockTime, type ConversationState } from "./conversationList";
import { looseRows, type KeptRecord, type LooseRow } from "./keptChats";
import type { LiveHistoryEntry } from "./screenLive";
import { threadBrand } from "./sessionOverrides";
import { threadModel } from "./tileChat";

export type TalkRow = LooseRow & ConversationState;

/**
 * The list of Rozmowy with what goes on in each conversation. This window draws it, and another computer gets the same
 * one (`phone/peerHost.ts`).
 */
export function talkRows({ threads, records, transcripts, queued, notices, background, agyInstalled, live, tr }: {
  threads: Thread[];
  records: KeptRecord[];
  transcripts: Parameters<typeof looseRows>[2];
  /** It goes on by itself with a task that waits in the queue. */
  queued: (id: string) => boolean;
  notices: Pick<NoticeView, "rows" | "dots">;
  background: BackgroundView[];
  agyInstalled: boolean;
  /** What „Ekran na żywo” noted about its own conversations. */
  live: readonly LiveHistoryEntry[];
  tr: (text: string) => string;
}): TalkRow[] {
  const byId = new Map(threads.map((t) => [t.meta.id, t]));
  const works = workingIn(background);
  const wakes = wakesIn(background);
  return looseRows(threads, records, transcripts).map((r) => {
    const thread = byId.get(r.id);
    const agent = thread ? threadBrand(thread.meta, threadModel(thread.meta).agent, agyInstalled) : r.agent;
    const hit = r.screenLive && !r.liveCommand && r.liveActions === undefined
      ? live.find((e) => Math.abs(e.startedAt + e.durationMs - r.at) < 10_000 || Math.abs(e.startedAt - r.at) < 10_000) : undefined;
    return {
      ...r,
      ...(hit && { ...(hit.title ? { liveCommand: hit.title } : {}), liveDurationMs: hit.durationMs, liveActions: hit.actions }),
      ...(agent ? { agent } : {}),
      ...conversationState(r.id, thread, queued(r.id), notices, works.has(r.id), wakes[r.id], tr),
    };
  });
}

/** The day and the hour, by the clock of the computer that shows the list. */
export const withTimes = <T extends { at: number }>(row: T, now: number) => ({
  ...row, time: conversationTime(row.at, now), clockTime: liveClockTime(row.at), dayKey: dayKey(row.at), group: dayGroup(row.at, now),
});
