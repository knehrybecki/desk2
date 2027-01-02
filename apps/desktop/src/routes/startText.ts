import type { EveningStep } from "@desk2/protocol";
import { form } from "@/lib/notices";

export type Tr = (text: string) => string;

export const fill = (text: string, vars: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (hole, name: string) => String(vars[name] ?? hole));
/** Polish has three forms: 1, 2–4, the rest. */
const count = (n: number, forms: [string, string, string]) => fill(forms[form(n)], { n });

/** "46 minut", "1 h 58 min". */
export function durationText(ms: number, tr: Tr): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min >= 60) return fill(tr("{h} h {n} min"), { h: Math.floor(min / 60), n: min % 60 });
  return count(min, [tr("{n} min"),tr("{n} minuty"), tr("{n} minut")]);
}

/** "25 minut temu". */
export function agoText(ms: number, tr: Tr): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return tr("przed chwilą");
  if (min < 60) return count(min, [tr("{n} minutę temu"), tr("{n} minuty temu"), tr("{n} minut temu")]);
  const hours = Math.round(min / 60);
  if (hours < 24) return count(hours, [tr("{n} godzinę temu"), tr("{n} godziny temu"), tr("{n} godzin temu")]);
  return count(Math.round(hours / 24), [tr("wczoraj"), tr("{n} dni temu"), tr("{n} dni temu")]);
}

const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
export const isToday = (at: number, now: number) => midnight(at) === midnight(now);
export const clock = (at: number) => { const d = new Date(at); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };

/** When a limit renews: "w piątek o 10:00". `at` in ms. */
export function whenText(at: number, now: number, tr: Tr): string {
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  const week = [tr("w niedzielę"), tr("w poniedziałek"), tr("we wtorek"), tr("w środę"), tr("w czwartek"), tr("w piątek"), tr("w sobotę")];
  const date = new Date(at);
  const day = days <= 0 ? tr("dzisiaj") : days === 1 ? tr("jutro") : days < 7 ? week[date.getDay()] : `${date.getDate()}.${String(date.getMonth() + 1).padStart(2, "0")}`;
  return fill(tr("{day} o {time}"), { day, time: clock(at) });
}

/** The one line that says what matters now. `null`: nothing waits and nothing has stopped. */
export function headline(waits: number, stopped: number, tr: Tr): string | null {
  if (waits) return count(waits, [tr("{n} sprawa czeka na Ciebie"), tr("{n} sprawy czekają na Ciebie"), tr("{n} spraw czeka na Ciebie")]);
  if (stopped) return count(stopped, [tr("{n} praca stanęła"), tr("{n} prace stanęły"), tr("{n} prac stanęło")]);
  return null;
}

/** "4 sesje pracują, 1 praca stanęła, 3 prace są skończone." */
export function summary(work: number, stopped: number, finished: number, tr: Tr): string {
  const parts = [
    work && count(work, [tr("{n} sesja pracuje"), tr("{n} sesje pracują"), tr("{n} sesji pracuje")]),
    stopped && count(stopped, [tr("{n} praca stanęła"), tr("{n} prace stanęły"), tr("{n} prac stanęło")]),
    finished && count(finished, [tr("{n} praca jest skończona"), tr("{n} prace są skończone"), tr("{n} prac jest skończonych")]),
  ].filter(Boolean);
  return parts.length ? `${parts.join(", ")}.` : tr("Nic teraz nie pracuje. Gdy agent będzie Cię potrzebował, zobaczysz to tutaj.");
}

/** "Zebrane na rano: 5 gotowych prac". */
export function collected(finished: number, tr: Tr): string {
  const what = finished ? count(finished, [tr("{n} gotowa praca"), tr("{n} gotowe prace"), tr("{n} gotowych prac")]) : tr("nic");
  return fill(tr("Zebrane na rano: {what}"), { what });
}
/** "Cisza do 7:00, 3 sesje pracują." */
export function silenceSaid(time: string, work: number, tr: Tr): string {
  const what = work ? count(work, [tr("{n} sesja pracuje"), tr("{n} sesje pracują"), tr("{n} sesji pracuje")]) : tr("żadna sesja nie pracuje");
  return fill(tr("Cisza do {time}, {what}."), { time, what });
}
export const waitTill =(n: number, tr: Tr) =>
  count(n, [tr("Bez odpowiedzi {n} sesja poczeka do rana."), tr("Bez odpowiedzi {n} sesje poczekają do rana."), tr("Bez odpowiedzi {n} sesji poczeka do rana.")]);
export const autoDecisionCount = (n: number, tr: Tr) =>
  count(n, [tr("{n} decyzja podjęta za Ciebie"), tr("{n} decyzje podjęte za Ciebie"), tr("{n} decyzji podjętych za Ciebie")]);

/** Over the questions of the window; there are at most three. */
export const questionsTitle = (n: number, tr: Tr) => [tr("Jedno pytanie przed końcem"), tr("Dwa pytania przed końcem"), tr("Trzy pytania przed końcem")][n - 1];
export const moreWait = (n: number, tr: Tr) =>
  count(n, [tr("Jeszcze {n} pytanie poczeka do rana."), tr("Jeszcze {n} pytania poczekają do rana."), tr("Jeszcze {n} pytań poczeka do rana.")]);
export const limitStops = (n: number, at: number, tr: Tr) =>
  fill(count(n, [tr("Limit zatrzyma {n} sesję około {time}."), tr("Limit zatrzyma {n} sesje około {time}."), tr("Limit zatrzyma {n} sesji około {time}.")]), { time: clock(at) });
/** "o 5:00", and a day when it is further off. */
export const renewsAt = (at: number, now: number, tr: Tr) => (at - now < 86_400_000 ? fill(tr("o {time}"), { time: clock(at) }) : whenText(at, now, tr));
/** What an account without a limit costs: "Bez zmiany konta 2 sesje staną na około 3 godziny." `ms`: null until the morning. */
export function withoutMove(n: number, ms: number | null, tr: Tr): string {
  const long = ms === null ? tr("do rana") : count(Math.max(1, Math.round(ms / 3_600_000)), [tr("na około {n} godzinę"), tr("na około {n} godziny"), tr("na około {n} godzin")]);
  return fill(count(n, [tr("Bez zmiany konta {n} sesja stanie {long}."), tr("Bez zmiany konta {n} sesje staną {long}."), tr("Bez zmiany konta {n} sesji stanie {long}.")]), { long });
}

/** "5 spraw na około 4 minuty". */
export function morningTitle(n: number, minutes: number, tr: Tr): string {
  const time = count(minutes, [tr("{n} minutę"), tr("{n} minuty"), tr("{n} minut")]);
  return fill(count(n, [tr("{n} sprawa na około {time}"), tr("{n} sprawy na około {time}"), tr("{n} spraw na około {time}")]), { time });
}
/** When Desk spoke up although it was silent, the last time for each reason. */
export function spokeUp(steps: readonly EveningStep[], tr: Tr): string[] {
  const last = (battery: boolean) => steps.findLast((s) => s.is === "said" && s.battery === battery);
  return [last(false), last(true)].flatMap((s) => (s?.is === "said" ? [s] : [])).sort((a, b) => a.at - b.at)
    .map((s) => fill(s.battery ? tr("Desk odezwał się o {time}: kończyła się bateria i Mac miał zaraz zasnąć.") : tr("Desk odezwał się o {time}: cała praca stanęła."), { time: clock(s.at * 1000) }));
}
/** How the tests that went back to an agent are now (`state` of `CiReturnView`). Empty: Desk does not know. */
export function testsNow(now: string, tr: Tr): string {
  if (now === "passed") return tr("Testy ostatniej zmiany przeszły.");
  if (now === "sent") return tr("Agent je teraz poprawia.");
  if (now === "ready") return tr("Agent dostanie kolejne, gdy będzie wolny.");
  if (now === "watching") return tr("Desk czeka na wynik testów ostatniej zmiany.");
  if (now === "stopped") return tr("Zatrzymane na tej gałęzi. Agent nie dostanie kolejnych nieudanych testów.");
  return now === "none" || !now ? "" : tr("Sprawa czeka na Ciebie.");
}

/** The name goes before the line, the way one calls a person. */
export const called = (name: string | undefined, line: string) => (name?.trim() ? `${name.trim()}, ${line}` : line[0].toUpperCase() + line.slice(1));
