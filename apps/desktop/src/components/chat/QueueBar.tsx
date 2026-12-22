import { useState, useSyncExternalStore } from "react";
import { Bookmark, Clock3, CornerDownRight, MessageCircleReply, Pencil, SendHorizontal, X } from "lucide-react";
import type { MessageQueue, QueuedMessage, QueueMode } from "@/lib/messageQueue";
import { useT } from "@/state/prefs";
import { RichMarkdown } from "./RichMarkdown";
import "./queue.css";

const MODES: { mode: QueueMode; label: "queue.now" | "queue.during" | "queue.after" | "queue.later"; icon: typeof Clock3 }[] = [
  { mode: "now", label: "queue.now", icon: MessageCircleReply },
  { mode: "during", label: "queue.during", icon: CornerDownRight },
  { mode: "after", label: "queue.after", icon: Clock3 },
  { mode: "later", label: "queue.later", icon: Bookmark },
];

/** Messages written while the agent works, above the composer: the owner picks what happens with each one. */
export function QueueBar({ queue, threadId, root, busy, onEdit }: {
  queue: MessageQueue;
  threadId: string;
  root: string;
  busy: boolean;
  onEdit: (m: QueuedMessage) => void;
}) {
  const t = useT();
  const items = useSyncExternalStore(queue.subscribe, () => queue.list(threadId));
  const [showLater, setShowLater] = useState(false);
  if (!items.length) return null;
  const later = items.filter((m) => m.mode === "later");
  const active = items.filter((m) => m.mode !== "later");
  const row = (m: QueuedMessage) => (
    <QueueItem
      key={m.id}
      m={m}
      root={root}
      busy={busy}
      onMode={(mode) => queue.setMode(threadId, m.id, mode)}
      onSend={() => queue.sendNow(threadId, m.id)}
      onEdit={() => { if (queue.take(threadId, m.id)) onEdit(m); }}
      onRemove={() => queue.take(threadId, m.id)}
    />
  );
  return (
    <section className="queue" aria-label={t("queue.title")}>
      {active.length > 0 && <ul>{active.map(row)}</ul>}
      {active.some((m) => m.mode === "now" && m.state !== "failed") && <p className="queue-note muted">{t("queue.joins")}</p>}
      {later.length > 0 && (
        <>
          <button type="button" className="queue-later" aria-expanded={showLater} onClick={() => setShowLater((v) => !v)}>
            <Bookmark size={13} aria-hidden="true" /> {t("queue.saved", { n: later.length })}
          </button>
          {showLater && <ul>{later.map(row)}</ul>}
        </>
      )}
    </section>
  );
}

function QueueItem({ m, root, busy, onMode, onSend, onEdit, onRemove }: {
  m: QueuedMessage;
  root: string;
  busy: boolean;
  onMode: (mode: QueueMode) => void;
  onSend: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const answering = m.state === "running";
  const answered = m.state === "done";
  if (m.state === "sent") {
    return (
      <li className="queue-item" data-mode={m.mode} data-state={m.state}>
        <div className="queue-head">
          <p className="queue-text" title={m.text}>{m.text || m.attachments.map((a) => a.path.split(/[\\/]/).pop()).join(", ")}</p>
        </div>
        <p className="queue-note muted" role="status">{t("queue.duringSent")}</p>
      </li>
    );
  }
  return (
    <li className="queue-item" data-mode={m.mode} data-state={m.state}>
      <div className="queue-head">
        <p className="queue-text" title={m.text}>{m.text || m.attachments.map((a) => a.path.split(/[\\/]/).pop()).join(", ")}</p>
        {!answering && !answered && <button type="button" className="icon-btn" title={t("queue.edit")} aria-label={t("queue.edit")} onClick={onEdit}><Pencil size={13} /></button>}
        <button type="button" className="icon-btn" title={answered ? t("common.close") : t("queue.remove")} aria-label={answered ? t("common.close") : t("queue.remove")} onClick={onRemove}><X size={14} /></button>
      </div>
      {(answering || answered) && (
        <div className="queue-answer" role="status" aria-busy={answering}>
          {m.answer ? <RichMarkdown text={m.answer} root={root} /> : <span className="muted">{t("queue.answering")}</span>}
        </div>
      )}
      {m.state === "failed" && <p className="queue-error" role="alert">{t("queue.failed")}{m.error ? ` ${m.error}` : ""}</p>}
      {!answered && (
        <div className="queue-row">
          <div className="queue-modes" role="group" aria-label={t("queue.choose")}>
            {MODES.map(({ mode, label, icon: Icon }) => (
              <button key={mode} type="button" aria-pressed={m.mode === mode && m.state !== "failed"} title={t(`${label}Hint`)} onClick={() => onMode(mode)}>
                <Icon size={13} aria-hidden="true" /> {t(label)}
              </button>
            ))}
          </div>
          {m.held && <span className="muted">{t("queue.held")}</span>}
          {!busy && !answering && <button type="button" className="queue-send" onClick={onSend}><SendHorizontal size={13} aria-hidden="true" /> {t("queue.send")}</button>}
        </div>
      )}
    </li>
  );
}
