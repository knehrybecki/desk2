import { useCallback, useMemo, useReducer, useState, type ReactNode } from "react";
import { AttentionTracker, attentionCards, buildAnswers, detailTooLong, type AttentionCard, type AttentionThread } from "@/lib/attention";
import { approvalLine, lastFailedCommand } from "@/lib/chatModel";
import { useProgramStatuses } from "@/lib/programStatus";
import { useVisibleChats } from "@/lib/visibleChats";
import { useTr } from "@/dc/useTr";
import { useChats } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { ageText } from "@/routes/sessionsModel";

/** Hidden cards stay hidden after a restart: a kept conversation still ends with the same failed command. */
const HIDDEN_KEY = "desk2.attention.hidden";
const MAX_HIDDEN = 100;
function readHidden(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** What waits for the owner (approvals, questions, failed commands, waiting terminals), oldest first. `shownSlug`: the session on screen. */
export function useAttention(shownSlug: string | null = null): { cards: AttentionCard[]; dismiss: (id: string) => void; opened: (card: AttentionCard) => void; peek: () => AttentionCard | null } {
  const { threads } = useChats();
  const { states, sessions, hiddenSessions } = useDesk();
  const programs = useProgramStatuses();
  const visible = useVisibleChats();
  const tr = useTr();
  const [tracker] = useState(() => new AttentionTracker(readHidden()));
  const [dismissals, bump] = useReducer((n: number) => n + 1, 0);
  const cards = useMemo(() => {
    const view: AttentionThread[] = threads.map((t) => ({
      id: t.meta.id,
      tile: t.meta.tile,
      title: t.meta.title,
      pending: t.chat.pending ? { id: t.chat.pending.id, tool: t.chat.pending.tool, text: approvalLine(t.chat.pending.tool, t.chat.pending.summary, tr), raw: t.chat.pending.summary } : null,
      failed: lastFailedCommand(t.chat),
    }));
    const known = [...sessions, ...hiddenSessions];
    const titleOf = (slug: string) => {
      const s = known.find((x) => x.slug === slug);
      return s ? `${s.agent} · ${s.path.split(/[\\/]/).filter(Boolean).pop() ?? s.path}` : slug;
    };
    return tracker
      .update(attentionCards({ threads: view, states, programs, titleOf }), Date.now())
      // The conversation on screen asks for itself. Only a question has its answer form nowhere but in the card.
      .filter((c) => (c.threadId ? c.kind === "question" || !visible.has(c.threadId) : c.slug !== shownSlug));
  }, [tracker, threads, states, programs, sessions, hiddenSessions, dismissals, visible, shownSlug, tr]);
  const opened = useCallback((card: AttentionCard) => {
    tracker.open(card);
    bump();
  }, [tracker]);
  const dismiss = useCallback((id: string) => {
    tracker.dismiss(id);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...readHidden(), id].slice(-MAX_HIDDEN)));
    } catch { /* hidden until restart */ }
    bump();
  }, [tracker]);
  const peek = useCallback(() => tracker.longest(), [tracker]);
  return { cards, dismiss, opened, peek };
}

/**
 * The one top-right column: the MCP approval banner first, then the attention cards, so neither covers the other.
 * `behind`: under the window the person has just opened to choose something, which it would cover.
 */
export function TopRightStack({ behind = false, children }: { behind?: boolean; children: ReactNode }) {
  return (
    <div
      style={{ position: "fixed", top: 16, right: 16, zIndex: behind ? 45 : 80, width: "min(460px, calc(100vw - 32px))", display: "flex", flexDirection: "column", gap: 8, maxHeight: "calc(100vh - 32px)", overflow: "auto", pointerEvents: "none" }}
      data-top-right-stack=""
    >
      {children}
    </div>
  );
}

function QuestionForm({ card, send }: { card: AttentionCard; send: (answers: Record<string, string>) => void }) {
  const t = useT();
  const questions = card.questions?.length ? card.questions : [{ question: card.detail || card.title, header: "", options: [], multi: false }];
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const answers = buildAnswers(questions, picks, typed);
  return (
    <form
      className="stack"
      style={{ gap: 8, marginTop: 6 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (answers) send(answers);
      }}
    >
      {questions.map((q) => (
        <fieldset key={q.question} style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="ui-strong" style={{ fontSize: 12 }}>{q.header ? `${q.header}: ` : ""}{q.question}</legend>
          <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
            {q.options.map((o) => {
              const on = (picks[q.question] ?? []).includes(o);
              return (
                <button
                  key={o}
                  type="button"
                  className={on ? "primary btn-primary btn-sm" : "btn-ghost btn-sm"}
                  aria-pressed={on}
                  onClick={() =>
                    setPicks((p) => {
                      const cur = p[q.question] ?? [];
                      return { ...p, [q.question]: q.multi ? (on ? cur.filter((x) => x !== o) : [...cur, o]) : on ? [] : [o] };
                    })
                  }
                >
                  {o}
                </button>
              );
            })}
          </div>
          <input
            className="input"
            style={{ width: "100%", marginTop: 4 }}
            aria-label={t("attn.typeAnswer")}
            placeholder={t("attn.typeAnswer")}
            value={typed[q.question] ?? ""}
            onChange={(e) => setTyped((p) => ({ ...p, [q.question]: e.target.value }))}
          />
        </fieldset>
      ))}
      <div className="row" style={{ gap: 6 }}>
        <button type="submit" className="primary btn-primary btn-sm" disabled={!answers}>{t("attn.send")}</button>
      </div>
    </form>
  );
}

/** Cards of what waits for the owner. Answering one answers the agent; Open brings up its pane. */
export function AttentionCards({
  cards,
  dismiss,
  open,
  locked,
}: {
  cards: AttentionCard[];
  dismiss: (id: string) => void;
  open: (card: AttentionCard) => void;
  locked: boolean;
}) {
  const t = useT();
  const tr = useTr();
  const { store } = useChats();
  if (locked || cards.length === 0) return null;
  const now = Date.now();
  return (
    <section aria-label={t("attn.title")} style={{ display: "flex", flexDirection: "column", gap: 8, pointerEvents: "auto" }}>
      {cards.slice(0, 5).map((c) => {
        const tooLong = c.kind === "permission" && detailTooLong(c.detail);
        return (
          <article key={c.id} className="surface" role="alert" data-kind={c.kind} style={{ padding: "10px 12px", borderRadius: 12, background: "var(--elevated)", border: "1px solid var(--amber)", boxShadow: "var(--shadow-2xl)" }}>
            <div className="between" style={{ gap: 8 }}>
              <strong className="cut">{t(`attn.${c.kind}` as "attn.waiting")}</strong>
              <span className="mono muted" style={{ fontSize: 11 }}>{ageText(now - c.since, tr)}</span>
            </div>
            <div className="muted cut" style={{ fontSize: 12 }}>{c.title}</div>
            {c.kind !== "question" && c.detail && (
              <pre className="mono" tabIndex={0} style={{ margin: "6px 0", fontSize: 11, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 120, overflow: "auto" }}>{c.detail}</pre>
            )}
            {tooLong && <div className="caption t-amber" role="note">{t("attn.truncated")}</div>}
            {c.kind === "question" && c.threadId && c.requestId && (
              <QuestionForm card={c} send={(answers) => void store.answerQuestion(c.threadId!, c.requestId!, answers)} />
            )}
            <div className="row" style={{ gap: 6, marginTop: 6 }}>
              {c.kind === "permission" && c.threadId && c.requestId && (
                <>
                  {!tooLong && <button className="primary btn-primary btn-sm" onClick={() => void store.answerPending(c.threadId!, c.requestId!, true)}>{t("attn.allow")}</button>}
                  <button className="btn-ghost btn-sm" onClick={() => void store.answerPending(c.threadId!, c.requestId!, false)}>{t("attn.deny")}</button>
                </>
              )}
              {c.slug && <button className="btn-ghost btn-sm" onClick={() => open(c)}>{t("attn.open")}</button>}
              {c.kind === "failed" && <button className="btn-ghost btn-sm" onClick={() => dismiss(c.id)}>{t("attn.dismiss")}</button>}
            </div>
          </article>
        );
      })}
    </section>
  );
}
