import { useEffect } from "react";
import { useOpenSession } from "@/routes/flow/flowData";
import { ConflictBadge } from "./ConflictBadge";
import { ConflictCard } from "./ConflictCard";
import {
  conflictStore,
  ignoreConflictInTurn,
  startConflictListener,
  useSessionConflictCount,
  useSessionConflicts,
} from "./conflictStore";

/** Renders active/ignored file-conflict cards for the given session inside ChatPane. */
export function SessionConflictStack({ sessionId }: { sessionId: string }) {
  const entries = useSessionConflicts(sessionId);
  const openSession = useOpenSession();

  useEffect(() => {
    startConflictListener();
  }, []);

  if (entries.length === 0) return null;

  return (
    <div className="cf-stack">
      {entries.map((entry) => (
        <ConflictCard
          key={`${entry.notice.turnId}:${entry.notice.filePath}:${entry.notice.otherSessionId}`}
          notice={entry.notice}
          ignored={entry.ignored}
          onOpenOtherSession={(otherId) => openSession(otherId)}
          onIgnoreInTurn={(n) => void ignoreConflictInTurn(n)}
          onRestore={(n) => conflictStore.setIgnored(n, false)}
        />
      ))}
    </div>
  );
}

/** Reactive session-tree conflict badge (re-renders only itself when conflict count changes). */
export function SessionConflictBadge({ sessionId }: { sessionId: string }) {
  const count = useSessionConflictCount(sessionId);

  useEffect(() => {
    startConflictListener();
  }, []);

  return <ConflictBadge count={count} />;
}
