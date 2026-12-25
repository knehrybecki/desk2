/** The words for a run of a bot. What a run amounts to (`readRun`) is in the protocol: the phone reads it the same way. */
import { clipText, type BotRun, type RunErrorKind, type RunView } from "@desk2/protocol";
import { plural } from "@/lib/answerParts";
import { fmtRunTime } from "@/routes/automationsModel";

export { plainLine, readRun, runLead, type RunState, type RunView } from "@desk2/protocol";

type Tr = (text: string) => string;

const SKIP_TITLES: Record<string, string> = {
  "daily run limit reached": "Pominięty: wyczerpany dzienny limit",
  "already running": "Pominięty: poprzedni przebieg jeszcze trwał",
  paused: "Pominięty: bot był wstrzymany",
};

export const ERRORS: Record<RunErrorKind, { title: string; what: string; advice: string }> = {
  silent: {
    title: "Raport nie powstał: model nie odpowiedział",
    what: "Desk czekał {n} minut na odpowiedź modelu i przerwał przebieg.",
    advice: "uruchom ponownie. Jeśli to się powtórzy, wybierz botowi inny model albo dodaj zapasowy.",
  },
  timeout: {
    title: "Raport nie powstał: przebieg trwał za długo",
    what: "Desk przerywa przebieg po {n} minutach.",
    advice: "daj botowi mniejsze zadanie albo szybszy model.",
  },
  closed: { title: "Raport nie powstał: Desk został zamknięty", what: "Desk został zamknięty w trakcie.", advice: "uruchom ponownie." },
  limit: {
    title: "Raport nie powstał: wyczerpany limit konta",
    what: "Konto, na którym pracuje bot, nie przyjmuje teraz więcej zapytań.",
    advice: "poczekaj na odnowienie limitu albo wybierz botowi inne konto lub model.",
  },
  login: {
    title: "Raport nie powstał: konto nie jest zalogowane",
    what: "Program agenta nie mógł się zalogować.",
    advice: "zaloguj konto w Ustawieniach i uruchom ponownie.",
  },
  other: { title: "Przebieg się nie udał", what: "", advice: "uruchom ponownie. Jeśli to się powtórzy, sprawdź szczegóły poniżej." },
};

/** Why the run started late, and what Desk warns about. */
export function runNotes(run: BotRun, view: RunView, now: number, tr: Tr): string[] {
  const late = run.late && (run.late.asleep ? tr("Miało ruszyć: {time}. Mac wtedy spał.") : tr("Miało ruszyć: {time}. Desk był wtedy wyłączony."))
    .replace("{time}", fmtRunTime(run.late.dueMs, now, tr));
  return [late, view.text.warning].filter((note): note is string => !!note);
}

/** Of a failed run: what happened and what the owner can do. */
export function runTrouble(view: RunView, tr: Tr): { what: string; advice: string } {
  const { kind, minutes } = view.error!;
  const what = kind === "other" ? clipText(view.text.answer.split("\n")[0], 200) : tr(ERRORS[kind].what).replace("{n}", String(minutes));
  // Where it stopped comes in the language of Desk already.
  return { what: [what, view.outOfTime?.where].filter(Boolean).join(" "), advice: tr(ERRORS[kind].advice) };
}

export function runTitle(run: BotRun, view: RunView, now: number, tr: Tr): string {
  const count = (list: unknown[], one: string, few: string, many: string) => `${list.length} ${plural(list.length, tr(one), tr(few), tr(many))}`;
  switch (view.state) {
    case "running": {
      const minutes = Math.floor((now - run.startedMs) / 60_000);
      return minutes > 0 ? tr("Pracuje od {n} min").replace("{n}", String(minutes)) : tr("Pracuje");
    }
    case "skipped": return tr(SKIP_TITLES[run.summary] ?? "Pominięty");
    case "denied": return tr("Zabrakło uprawnień, raport jest niepełny");
    case "failed": return tr(ERRORS[view.error!.kind].title);
    case "quiet": return tr("Nic nowego");
    case "urgent": return count(view.report.urgent, "sprawa pilna", "sprawy pilne", "spraw pilnych");
    case "important": return count(view.report.important, "ważna sprawa", "ważne sprawy", "ważnych spraw");
    case "calm": return tr("Nic pilnego");
    case "report": return view.report.title || tr("Raport");
  }
}
