// "Done for today", timed away, and "I'm back", said or written to Desk. No model hears them, and there is nothing to agree to.
import { EVENING_USUAL, eveningOrder, type EveningMove, type EveningStartOptions, type EveningView } from "@desk2/protocol";
import { clock, silenceSaid, type Tr } from "@/routes/startText";

/** What Desk answers in one sentence; null: these words are for somebody else. */
export type EveningWords = (text: string) => Promise<string> | null;

export interface EveningDesk {
  view: EveningView;
  start: (hour: number, lid: boolean, moves?: EveningMove[], options?: EveningStartOptions) => Promise<void>;
  end: () => Promise<void>;
  /** How many sessions work now. */
  works: () => number;
  tr: Tr;
}

export function sayEvening(text: string, { view, start, end, works, tr }: EveningDesk, now = Date.now()): Promise<string> | null {
  const order = eveningOrder(text);
  const night = view.night && view.night.until * 1000 > now ? view.night : null;
  if (!order || (order.does === "back" && !night)) return null;
  const run = async () => {
    if (order.does === "back") {
      await end();
      return tr("Cisza skończona.");
    }
    if (order.does === "refuse") {
      return order.reason === "duration"
        ? tr("Wyjście czasowe może trwać 1, 2, 3 albo 4 godziny.")
        : tr("Cisza może trwać do pełnej godziny od 5:00 do 9:00.");
    }
    if (order.durationMin !== undefined) {
      const mode = order.mode ?? (order.durationMin === 60 ? "hour" : "hours");
      await start(EVENING_USUAL, view.lid, undefined, { mode, durationMin: order.durationMin });
      return silenceSaid(clock(now + order.durationMin * 60_000), works(), tr);
    }
    // Said once more without an hour: the one that was chosen stays.
    if (night && order.hour === undefined) return silenceSaid(clock(night.until * 1000), works(), tr);
    const hour = order.hour ?? EVENING_USUAL;
    await start(hour, view.lid);
    return silenceSaid(`${hour}:00`, works(), tr);
  };
  return run().catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
}

/** A conversation that hears by itself shows the words while they are still being said. */
const SETTLED_MS = 900;

/** Gives the words of the person once they stay the same, each sentence once. */
export class SettledWords {
  private last = "";
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private settled: (text: string) => void) {}

  hear(text: string): void {
    if (text === this.last) return;
    this.drop();
    this.last = text;
    this.timer = setTimeout(() => this.settled(text), SETTLED_MS);
  }

  /** The conversation is over. */
  drop(): void {
    clearTimeout(this.timer);
    this.last = "";
  }
}
