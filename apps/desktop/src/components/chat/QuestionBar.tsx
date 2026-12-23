import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, MessageCircleQuestion } from "lucide-react";
import { buildAnswers, isQuestionTool, parseQuestions, type Question } from "@/lib/attention";
import type { PermissionDetails } from "@/lib/chatModel";
import { useTr } from "@/dc/useTr";
import "./questions.css";

/** As long as `questions-out` in questions.css. */
const LEAVE_MS = 180;
const stillness = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What was chosen and typed, kept while the owner looks at another conversation. Gone with the answered question. */
interface Draft { picks: Record<string, string[]>; typed: Record<string, string>; folded: boolean }
const drafts = new Map<string, Draft>();
const EMPTY: Draft = { picks: {}, typed: {}, folded: false };

interface Props {
  threadId: string;
  pending: PermissionDetails | null;
  /** The terminal that this chat mirrors takes the answer, not the chat. */
  mirror: boolean;
  /** False: the answer did not reach the agent. */
  onAnswer: (requestId: string, answers: Record<string, string>) => Promise<boolean>;
  onReject: (requestId: string) => void;
}

/** The agent's questions, right above the message field. Slides out when they come and back once they are answered. */
export function QuestionBar(props: Props) {
  const { threadId, pending } = props;
  const asked = pending && isQuestionTool(pending.tool) ? pending : null;
  const [shown, setShown] = useState(asked);
  if (asked && asked.id !== shown?.id) setShown(asked);
  const leaving = !asked && !!shown;
  useEffect(() => {
    if (!leaving) return;
    if (shown) drafts.delete(`${threadId}\n${shown.id}`);
    const timer = setTimeout(() => setShown(null), stillness() ? 0 : LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving, shown, threadId]);
  const request = asked ?? shown;
  if (!request) return null;
  return (
    <div className="questions-slot" data-leaving={leaving || undefined} inert={leaving}>
      <QuestionForm key={request.id} {...props} pending={request} />
    </div>
  );
}

function QuestionForm({ threadId, pending, mirror, onAnswer, onReject }: Props & { pending: PermissionDetails }) {
  const tr = useTr();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const key = `${threadId}\n${pending.id}`;
  const [draft, setDraft] = useState(() => drafts.get(key) ?? EMPTY);
  const [state, setState] = useState<"" | "sending" | "failed">("");
  const parsed = parseQuestions(pending.summary);
  const questions: Question[] = parsed.length ? parsed : [{ question: pending.summary, header: "", options: [], details: [], multi: false }];
  const answers = buildAnswers(questions, draft.picks, draft.typed);
  const answered = answers ? Object.keys(answers).length : 0;
  const all = questions.length;

  const change = (edit: (d: Draft) => Draft) => setDraft((d) => {
    const next = edit(d);
    drafts.set(key, next);
    return next;
  });
  const pick = (q: Question, option: string) => change((d) => {
    const now = d.picks[q.question] ?? [];
    const on = now.includes(option);
    return { ...d, picks: { ...d.picks, [q.question]: on ? now.filter((o) => o !== option) : q.multi ? [...now, option] : [option] } };
  });
  const send = async () => {
    if (!answers || state === "sending") return;
    const wrap = form.current?.closest(".composer-wrap");
    setState("sending");
    const done = await onAnswer(pending.id, answers).catch(() => false);
    setState(done ? "" : "failed");
    // The person may be writing somewhere else by now.
    const at = document.activeElement;
    if (done && (!at || at === document.body || form.current?.contains(at))) wrap?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  };
  /** Enter goes to the next question without an answer, and sends once there is none. */
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const next = questions.findIndex((q) => !answers?.[q.question]);
    if (next < 0) void send();
    else form.current?.querySelectorAll<HTMLInputElement>(".question-own")[next]?.focus();
  };

  return (
    <form ref={form} className="questions" aria-label={tr("Pytania agenta")} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <button type="button" className="questions-head" aria-expanded={!draft.folded} aria-controls={`${id}-list`} onClick={() => change((d) => ({ ...d, folded: !d.folded }))}>
        <MessageCircleQuestion size={14} aria-hidden="true" />
        <strong role="status">{all === 1 ? tr("Agent ma pytanie") : tr("Pytania agenta: {n}").replace("{n}", String(all))}</strong>
        {!mirror && <span className="muted">{tr("Odpowiedzi: {n} z {all}").replace("{n}", String(answered)).replace("{all}", String(all))}</span>}
        <span className="grow" />
        <span className="muted">{draft.folded ? tr("Rozwiń") : tr("Zwiń")}</span>
        <ChevronDown size={14} aria-hidden="true" className="questions-chev" />
      </button>
      <div id={`${id}-list`} className="questions-list" hidden={draft.folded}>
        {questions.map((q, i) => (
          <fieldset key={`${i}:${q.question}`} disabled={mirror || state === "sending"}>
            <legend>
              {(q.header || all > 1) && <span className="muted">{[all > 1 ? `${i + 1}.` : "", q.header].filter(Boolean).join(" ")}</span>}
              <span>{q.question}</span>
              {q.multi && <span className="muted">{tr("Można wybrać kilka.")}</span>}
            </legend>
            {q.options.map((o, n) => (
              <button key={o} type="button" className="question-option" aria-pressed={(draft.picks[q.question] ?? []).includes(o)} onClick={() => pick(q, o)}>
                <span>{o}</span>
                {q.details[n] && <span className="muted">{q.details[n]}</span>}
              </button>
            ))}
            {!mirror && (
              <input
                className="question-own"
                aria-label={`${tr("Własna odpowiedź")}: ${q.question}`}
                placeholder={tr("Własna odpowiedź")}
                value={draft.typed[q.question] ?? ""}
                onChange={(e) => { const text = e.target.value; change((d) => ({ ...d, typed: { ...d.typed, [q.question]: text } })); }}
                onKeyDown={onEnter}
              />
            )}
          </fieldset>
        ))}
      </div>
      {!draft.folded && (
        <div className="questions-foot">
          {mirror ? <span className="muted">{tr("Na to pytanie odpowiesz w Terminalu.")}</span> : (
            <>
              <button type="submit" className="primary btn-primary btn-sm" disabled={!answers || state === "sending"}>{tr("Wyślij odpowiedzi")}</button>
              <button type="button" className="btn-ghost btn-sm" disabled={state === "sending"} onClick={() => onReject(pending.id)}>{tr("Odrzuć")}</button>
              {state === "failed"
                ? <span className="t-rose" role="alert">{tr("Nie udało się wysłać odpowiedzi. Spróbuj jeszcze raz.")}</span>
                : answered > 0 && answered < all && <span className="muted">{tr("Pominięte pytania zostaną bez odpowiedzi.")}</span>}
            </>
          )}
        </div>
      )}
    </form>
  );
}
