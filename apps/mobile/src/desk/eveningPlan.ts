import { EVENING_USUAL, eveningOrder, type PhoneBot, type PhoneComputer, type PhoneEvening, type PhoneEveningAct, type PhoneInbox } from '@desk2/protocol';
import { partsOf } from './inboxLogic';
import type { SessionRow, Wait } from './logic';
import type { Words } from './words';

export type Night = NonNullable<PhoneEvening['night']>;

/** The silence that goes on now. The computer may not have been asked since it ended. */
export function nightOf(computer: PhoneComputer | null, now: number): Night | null {
  const night = computer?.evening?.night;
  return night && night.until * 1000 > now ? night : null;
}

/** One line of what goes on until the morning, or stands until the user answers. */
export interface PlanRow { key: string; title: string; note: string; state: 'works' | 'answer' | 'approval'; agent?: string; bot?: PhoneBot }

export function planOf(rows: SessionRow[], waiting: Wait[], bots: PhoneBot[], w: Words): PlanRow[] {
  const place = (r: SessionRow) => r.session.project?.name ?? '';
  const stands = waiting.map((x): PlanRow => {
    const row = rows.find((r) => r.session.slug === x.slug);
    return { key: x.id, title: x.title, note: row ? place(row) : '', state: x.kind === 'approval' ? 'approval' : 'answer', agent: row?.session.agent ?? '' };
  });
  return [
    ...rows.filter((r) => r.group === 'working').map((r): PlanRow => ({ key: r.session.slug, title: r.title, note: place(r), state: 'works', agent: r.session.agent })),
    ...stands,
    // A bot that waits starts again at its own hour, so it does not stand. The same as on the computer.
    ...bots.filter((b) => b.state === 'working').map((b): PlanRow => ({ key: `bot:${b.id}`, title: b.name, note: w.evening.bot, state: 'works', bot: b })),
  ];
}

/** What has gathered in the list. Null: this phone may not read it now. */
export interface Gathered { finished: number; decide: number; stopped: number }
export function gathered(inbox: PhoneInbox | null): Gathered | null {
  if (!inbox || inbox.locked) return null;
  const { waiting, finished } = partsOf(inbox);
  const stopped = waiting.filter((n) => n.kind === 'failed').length;
  return { finished: finished.length, decide: waiting.length - stopped, stopped };
}

export interface EveningDesk {
  w: Words;
  /** What the computer says now, not what it said a moment ago. */
  computer: () => Promise<PhoneComputer>;
  act: (act: PhoneEveningAct) => Promise<unknown>;
  /** How many sessions work now. */
  works: () => Promise<number>;
  explain: (e: unknown) => string;
}

/**
 * "Done for today" and "I'm back", said or written in a conversation. Null, also as the answer: these words are for the agent.
 * There is nothing to agree to here, so nothing is asked.
 */
export function sayEvening(text: string, { w, computer, act, works, explain }: EveningDesk): Promise<string | null> | null {
  const order = eveningOrder(text);
  if (!order) return null;
  const run = async (): Promise<string | null> => {
    // Without an answer of the computer the conversation itself says what is wrong.
    const now = await computer().catch(() => null);
    if (!now?.evening) return null;
    const night = nightOf(now, Date.now());
    if (order.does === 'back' && !night) return null;
    if (!now.rights.power) return w.noRight;
    if (order.does === 'refuse') return order.reason === 'duration' ? w.evening.refusedDuration : w.evening.refused;
    try {
      if (order.does === 'back') {
        await act({ act: 'end' });
        return w.evening.over;
      }
      if (order.durationMin !== undefined) {
        const mode = order.mode ?? (order.durationMin === 60 ? 'hour' : 'hours');
        await act({ act: 'start', mode, durationMin: order.durationMin });
        const end = new Date(Date.now() + order.durationMin * 60_000);
        const time = `${end.getHours()}:${String(end.getMinutes()).padStart(2, '0')}`;
        return w.evening.saidUntil(time, await works().catch(() => null));
      }
      // Said once more without an hour: the one that was chosen stays.
      const hour = order.hour ?? night?.hour ?? EVENING_USUAL;
      if (!night || order.hour !== undefined) await act({ act: 'start', hour });
      return w.evening.said(hour, await works().catch(() => null));
    } catch (e) {
      return explain(e);
    }
  };
  return run();
}
