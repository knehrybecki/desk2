import type { FlowQuestion, FlowRun } from "@desk2/protocol";
import { Activity, ArrowUp, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { useCommand } from "./flowData";
import { busRows, clock, fill, isOver, openQuestions, type BusRow, type BusSide } from "./flowModel";

/** Whom the next words are for: everyone, one session, or the case behind a question. */
export type BusTarget = { kind: "all" } | { kind: "role"; id: string } | { kind: "question"; id: number };

const AGENTS = ["claude", "codex", "gemini"];

function Side({ side, other }: { side: BusSide | null; other: string }) {
  if (!side) return <span className="muted">{other}</span>;
  return (
    <span className="row fl-side" style={{ color: AGENTS.includes(side.agent) ? `var(--agent-${side.agent})` : undefined }}>
      <AgentAvatar id={side.agent} size="xs" />
      {side.name}
    </span>
  );
}

function Question({ q, over, busy, onAnswer, onOwn, onOpen }: { q: FlowQuestion; over: boolean; busy: boolean; onAnswer: (text: string) => void; onOwn: () => void; onOpen: (slug: string) => void }) {
  const tr = useTr();
  if (q.answer != null) return <span className="caption t-emerald">{fill(tr("Twoja odpowiedź: {n}"), q.answer)}</span>;
  return (
    <div className="row wrap fl-answers">
      <span className="badge badge--amber">{tr("czeka na Ciebie")}</span>
      {over
        ? q.slug && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => onOpen(q.slug!)}>
              {tr("Otwórz sesję, która pytała")}
            </button>
          )
        : q.options.map((o) => (
            <button key={o} type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => onAnswer(o)}>
              {o}
            </button>
          ))}
      {!over && (
        <button type="button" className="btn-ghost btn-sm" onClick={onOwn}>
          {tr("Własna odpowiedź")}
        </button>
      )}
    </div>
  );
}

function sides(row: BusRow, tr: (text: string) => string): [string, string] {
  if (row.kind === "question") return ["Desk", tr("Ty")];
  if (row.kind === "owner") return [tr("Ty"), tr("wszyscy")];
  return ["Desk", tr("wszyscy")];
}

/** Everything the sessions, the owner and Desk have said to each other in this run. */
export function FlowBus({ run, target, setTarget, onOpen }: { run: FlowRun; target: BusTarget; setTarget: (t: BusTarget) => void; onOpen: (slug: string) => void }) {
  const tr = useTr();
  const { busy, run: perform } = useCommand();
  const [filter, setFilter] = useState<"all" | "handover" | "question">("all");
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const over = isOver(run);
  const rows = busRows(run, filter);
  const open = openQuestions(run).length;

  useEffect(() => {
    if (target.kind !== "all") input.current?.focus();
  }, [target]);

  const answer = (question: number, text: string) => perform(() => api.flowAnswer(run.id, question, text));
  const send = async () => {
    const text = draft.trim();
    if (!text || over) return;
    const sent = target.kind === "question" ? await answer(target.id, text) : await perform(() => api.flowSay(run.id, target.kind === "role" ? target.id : null, text));
    if (!sent) return;
    setDraft("");
    setTarget({ kind: "all" });
  };
  const nameOf = (id: string) => run.def.roles.find((r) => r.id === id)?.name ?? id;
  const asker = target.kind === "question" ? run.questions.find((q) => q.id === target.id)?.role : undefined;
  const hint = over
    ? tr("Ten workflow już się skończył")
    : target.kind === "role"
      ? fill(tr("Napisz do: {n}"), nameOf(target.id))
      : asker
        ? fill(tr("Odpowiedz: {n}"), nameOf(asker))
        : tr("Wtrąć się do wszystkich sesji…");
  const filters = [
    ["all", tr("Wszystko")],
    ["handover", tr("Przekazania")],
    ["question", open ? `${tr("Pytania")} · ${open}` : tr("Pytania")],
  ] as const;

  return (
    <aside className="fl-bus" aria-label={tr("Bus agentów")}>
      <header className="stack">
        <div className="between">
          <h2 className="row heading">
            <Activity size={20} color="var(--accent)" aria-hidden="true" />
            {tr("Bus agentów")}
          </h2>
          {run.state === "running" && (
            <span className="badge badge--accent mono">
              <span className="dot dot--accent live-dot" aria-hidden="true" />
              LIVE
            </span>
          )}
        </div>
        <div className="seg" role="group" aria-label={tr("Filtr wiadomości")}>
          {filters.map(([id, name]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {name}
            </button>
          ))}
        </div>
      </header>
      <div className="fl-log">
        <div role="log">
          {rows.map((m) =>
            m.kind === "round" ? (
              <div key={m.seq} className="fl-round caption subtle">
                <span>{m.text}</span>
                <time className="mono">{clock(m.at)}</time>
              </div>
            ) : (
              <article key={m.seq} className="bus-msg" data-kind={m.kind}>
                <header>
                  <span className="row fl-sides">
                    <Side side={m.from} other={sides(m, tr)[0]} />
                    {(m.to || m.kind !== "note") && (
                      <>
                        <span className="subtle" aria-hidden="true">
                          →
                        </span>
                        <Side side={m.to} other={sides(m, tr)[1]} />
                      </>
                    )}
                  </span>
                  <time className="mono subtle">{clock(m.at)}</time>
                </header>
                <p>{m.text}</p>
                {m.items.length > 0 && (
                  <ol className="fl-list">
                    {m.items.map((title, i) => (
                      <li key={i}>{title}</li>
                    ))}
                  </ol>
                )}
                {m.question && (
                  <Question
                    q={m.question}
                    over={over}
                    busy={busy}
                    onAnswer={(text) => void answer(m.question!.id, text)}
                    onOwn={() => setTarget({ kind: "question", id: m.question!.id })}
                    onOpen={onOpen}
                  />
                )}
              </article>
            ),
          )}
          {!rows.length && <p className="muted fl-none">{filter === "question" ? tr("Nikt o nic nie pyta.") : tr("Jeszcze nic tu nie ma.")}</p>}
        </div>
      </div>
      <footer>
        <div className="surface composer fl-composer">
          <input
            ref={input}
            placeholder={hint}
            aria-label={hint}
            value={draft}
            disabled={over}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void send();
              if (e.key === "Escape") setTarget({ kind: "all" });
            }}
          />
          {target.kind !== "all" && !over && (
            <button type="button" className="icon-btn" aria-label={tr("Pisz znów do wszystkich")} title={tr("Pisz znów do wszystkich")} onClick={() => setTarget({ kind: "all" })}>
              <X size={15} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="fl-send" aria-label={tr("Wyślij")} disabled={over || busy || !draft.trim()} onClick={() => void send()}>
            <ArrowUp size={17} aria-hidden="true" />
          </button>
        </div>
      </footer>
    </aside>
  );
}
