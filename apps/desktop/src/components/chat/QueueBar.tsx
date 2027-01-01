import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Bookmark, Clock3, CornerDownRight, MessageCircleReply, Pencil, SendHorizontal, X } from "lucide-react";
import { hasCssTransition, MOTION_MS, useChatMotionActive } from "@/lib/chatMotion";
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

interface LeavingEntry {
  item: QueuedMessage;
  toChat: boolean;
}

/** Messages written while the agent works, above the composer: the owner picks what happens with each one. */
export function QueueBar({ queue, threadId, root, busy, canSteer = true, onEdit }: {
  queue: MessageQueue;
  threadId: string;
  root: string;
  busy: boolean;
  canSteer?: boolean;
  onEdit: (m: QueuedMessage) => void;
}) {
  const t = useT();
  const motionActive = useChatMotionActive(threadId);
  const items = useSyncExternalStore(queue.subscribe, () => queue.list(threadId), () => queue.list(threadId));
  const [showLater, setShowLater] = useState(false);
  const [leaving, setLeaving] = useState<LeavingEntry[]>([]);
  const listRef = useRef<HTMLUListElement>(null);
  const prevTopsRef = useRef<Map<string, number>>(new Map());
  const prevItemsRef = useRef<{ threadId: string; items: QueuedMessage[] }>({ threadId, items });
  const manualDropRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Set<number>>(new Set());
  // Remember which item ids existed on mount vs entered live so old conversations never replay entrances.
  const seenRef = useRef<{ threadId: string; seen: Set<string>; entered: Set<string> } | null>(null);
  if (!seenRef.current || seenRef.current.threadId !== threadId) {
    seenRef.current = { threadId, seen: new Set(items.map((m) => m.id)), entered: new Set() };
  } else {
    for (const m of items) {
      if (!seenRef.current.seen.has(m.id)) {
        seenRef.current.seen.add(m.id);
        if (motionActive) seenRef.current.entered.add(m.id);
      }
    }
  }

  // Smoothly animate items leaving the queue (either removed or moving up into the conversation).
  useEffect(() => {
    const prev = prevItemsRef.current;
    prevItemsRef.current = { threadId, items };
    if (prev.threadId !== threadId) {
      setLeaving([]);
      prevTopsRef.current.clear();
      manualDropRef.current.clear();
      return;
    }
    const nextIds = new Set(items.map((m) => m.id));
    const gone = prev.items.filter((m) => m.mode !== "later" && !nextIds.has(m.id));
    if (!gone.length) return;
    const canAnimate = motionActive && hasCssTransition(listRef.current);
    if (!canAnimate) {
      for (const m of gone) manualDropRef.current.delete(m.id);
      return;
    }
    const entries: LeavingEntry[] = gone.map((item) => {
      const manual = manualDropRef.current.delete(item.id);
      return { item, toChat: !manual };
    });
    setLeaving((cur) => [...cur, ...entries]);
    const goneIds = new Set(entries.map((e) => e.item.id));
    // Not cleared by the next change of the queue: then this message would never leave the screen.
    const timer = window.setTimeout(() => {
      timersRef.current.delete(timer);
      setLeaving((cur) => cur.filter((e) => !goneIds.has(e.item.id)));
    }, MOTION_MS.base);
    timersRef.current.add(timer);
  }, [items, motionActive, threadId]);
  useEffect(() => {
    const timers = timersRef.current;
    return () => { for (const timer of timers) window.clearTimeout(timer); };
  }, []);

  // Lightweight FLIP for smooth reorder / mode changes (pure transform, never touches layout).
  useLayoutEffect(() => {
    const ul = listRef.current;
    if (!ul) {
      prevTopsRef.current.clear();
      return;
    }
    const nextTops = new Map<string, number>();
    const rows = ul.querySelectorAll<HTMLElement>(":scope > li[data-qid]");
    for (const el of rows) {
      const qid = el.dataset.qid;
      if (!qid) continue;
      const top = el.getBoundingClientRect().top;
      nextTops.set(qid, top);
      const oldTop = prevTopsRef.current.get(qid);
      if (motionActive && oldTop !== undefined) {
        const dy = oldTop - top;
        if (Math.abs(dy) >= 1 && Math.abs(dy) < 400) {
          el.style.transition = "none";
          el.style.transform = `translateY(${dy}px)`;
          requestAnimationFrame(() => {
            el.style.transition = `transform var(--m-base, ${MOTION_MS.base}ms) var(--m-ease-std, cubic-bezier(0.2, 0, 0, 1))`;
            el.style.transform = "";
          });
        }
      }
    }
    prevTopsRef.current = nextTops;
  }, [items, motionActive, showLater]);

  if (!items.length && !leaving.length) return null;
  const later = items.filter((m) => m.mode === "later");
  const active = items.filter((m) => m.mode !== "later");
  const row = (m: QueuedMessage) => (
    <QueueItem
      key={m.id}
      m={m}
      root={root}
      busy={busy}
      canSteer={canSteer}
      enter={seenRef.current!.entered.has(m.id)}
      onMode={(mode) => void queue.setMode(threadId, m.id, mode)}
      onSend={() => queue.sendNow(threadId, m.id)}
      onEdit={() => {
        manualDropRef.current.add(m.id);
        void queue.release(threadId, m.id).then((free) => {
          if (free && queue.take(threadId, m.id)) onEdit(m);
          else manualDropRef.current.delete(m.id);
        });
      }}
      onRemove={() => {
        manualDropRef.current.add(m.id);
        void queue.release(threadId, m.id).then((free) => {
          if (free) queue.take(threadId, m.id);
          else manualDropRef.current.delete(m.id);
        });
      }}
    />
  );
  return (
    <section className="queue" aria-label={t("queue.title")}>
      {active.length > 0 && <div className="queue-title">{t("queue.title")} <span>{active.length}</span></div>}
      {(active.length > 0 || leaving.length > 0) && (
        <ul ref={listRef} className="queue-list">
          {active.map(row)}
          {leaving.map(({ item, toChat }) => (
            <li
              key={`leaving-${item.id}`}
              className="queue-slot is-leaving"
              data-to-chat={toChat ? "true" : undefined}
              aria-hidden="true"
              inert
            >
              <div className="queue-slot-in">
                <div className="queue-item" data-mode={item.mode} data-state={item.state}>
                  <div className="queue-head">
                    <p className="queue-text">{item.text || item.attachments.map((a) => a.path.split(/[\\/]/).pop()).join(", ")}</p>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {active.some((m) => m.mode === "now" && m.state !== "failed") && <p className="queue-note muted">{t(busy ? "queue.joins" : "queue.joinsNext")}</p>}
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

function QueueItem({ m, root, busy, canSteer, enter, onMode, onSend, onEdit, onRemove }: {
  m: QueuedMessage;
  root: string;
  busy: boolean;
  canSteer: boolean;
  enter: boolean;
  onMode: (mode: QueueMode) => void;
  onSend: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const answering = m.state === "running";
  const answered = m.state === "done";
  const modes = canSteer || m.mode === "during" ? MODES : MODES.filter((x) => x.mode !== "during");
  const sendNowHint = busy && !canSteer ? t("queue.sendNowInterruptHint") : undefined;
  return (
    <li className={enter ? "queue-item is-enter" : "queue-item"} data-qid={m.id} data-mode={m.mode} data-state={m.state}>
      <div className="queue-head">
        <p className="queue-text" title={m.text}>{m.text || m.attachments.map((a) => a.path.split(/[\\/]/).pop()).join(", ")}</p>
        {m.swarm && <span className="cx-tag">{t("queue.swarm")}</span>}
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
            {modes.map(({ mode, label, icon: Icon }) => (
              <button key={mode} type="button" aria-pressed={m.mode === mode && m.state !== "failed"} title={t(`${label}Hint`)} onClick={() => onMode(mode)}>
                <Icon size={13} aria-hidden="true" /> {t(label)}
              </button>
            ))}
          </div>
          {m.state === "sent" ? (
            <span className="muted" role="status">{t("queue.duringSent")}</span>
          ) : !answering && m.state !== "failed" ? (
            <span className="muted" role="status">{t(m.held ? "queue.held" : m.mode === "later" ? "queue.waitingLater" : "queue.waiting")}</span>
          ) : null}
          {!answering && m.state !== "sent" && <button type="button" className="queue-send" title={sendNowHint} onClick={onSend}><SendHorizontal size={13} aria-hidden="true" /> {t("queue.sendNow")}</button>}
        </div>
      )}
    </li>
  );
}
