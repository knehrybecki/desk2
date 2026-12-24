import type { PhoneTurn } from '@desk2/protocol';
import type { Words } from './words';

export type Reason = keyof Words['report']['reasons'];
export const REASONS: Reason[] = ['hate', 'sexual', 'harm', 'false', 'other'];

/** One answer of an AI. `agent` and `model` in words; the names of the project, the session and the computer never come here. */
export interface Answer { text: string; agent: string; model: string }

export const MAX_ANSWER = 4000;
export const MAX_NOTE = 500;

/** What the agent said in this turn, without its steps, its commands and what the user wrote. */
export const answerOf = (turn: PhoneTurn): string => turn.blocks.flatMap((b) => (b.kind === 'text' ? [b.text.trim()] : [])).filter(Boolean).join('\n\n');

/** The whole report as one text. It is shown and sent as it is, so nobody sends what they have not seen. */
export function reportText(w: Words, { reason, note, answer, include, app }: { reason: Reason; note: string; answer: Answer; include: boolean; app: string }): string {
  const r = w.report;
  const whole = answer.text.trim();
  // A letter made of two parts must not be cut in half.
  const said = whole.length > MAX_ANSWER ? `${whole.slice(0, MAX_ANSWER).replace(/[\uD800-\uDBFF]$/, '')}…\n${r.shortened(whole.length)}` : whole;
  return [
    r.textTitle,
    `${r.reason}: ${r.reasons[reason]}`,
    `${r.note}: ${note.trim().slice(0, MAX_NOTE) || r.none}`,
    `Agent: ${[answer.agent, answer.model].filter(Boolean).map((name) => name.slice(0, 60)).join(', ')}`,
    `${r.app}: ${app}`,
    include ? `${r.answer}:\n${said}` : `${r.answer}: ${r.notIncluded}`,
  ].join('\n');
}
