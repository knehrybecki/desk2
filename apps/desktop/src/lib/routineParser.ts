export interface ParsedRoutine {
  cron: string;
  label: string;
  task: string;
}

/** The task alone: without "dodaj rutynę", "proszę" and the punctuation left around the interval. */
export function cleanTask(raw: string): string {
  return raw
    .replace(/^[\s,.:;\-–—]+/, "")
    .replace(/^(?:(?:dodaj|ustaw|zr[oó]b|stw[oó]rz|utw[oó]rz|w[lł][aą]cz|add|create|set\s+up)\s+)?(?:(?:mi|now[aąeę]|a|new)\s+)*(?:rutyn\p{L}*|routine)(?:[\s,.:;\-–—]+|$)/iu, "")
    .replace(/^(?:żebyś|zeby|abyś|abys|proszę|prosze|i)\s+/i, "")
    .replace(/^(?:prosz[ęe]|please|teraz)?[\s.!?]*$/i, "")
    .trim();
}

interface FoundInterval {
  cron: string;
  label: string;
  /** The words of the message that name the interval. */
  found: string;
}

/**
 * Parses natural-language recurring routine requests in Polish or English, e.g.:
 * - "co 15 minut sprawdzaj czy coś doszło do tensorfold"
 * - "co godzinę rób podsumowanie newsów"
 * - "codziennie o 8:30 sprawdź nowe PR"
 * - "w dni robocze o 9:00 zrób audyt"
 * - "every 15 minutes check tensorfold"
 */
export function parseRoutineFromMessage(message: string): ParsedRoutine | null {
  const text = message.trim();
  if (!text || text.length > 1000) return null;
  const hit = findInterval(text);
  return hit && { cron: hit.cron, label: hit.label, task: cleanTask(text.replace(hit.found, " ")) || text };
}

/** The first interval a message names. */
export function findInterval(text: string): FoundInterval | null {
  // Every minute (PL & EN)
  const everyMinute = text.match(/(?:^|\s)(?:co\s+minut[ęe]|every\s+minute)(?=\s|$|[,.:;!?])/i);
  if (everyMinute) return { cron: "* * * * *", label: "Co minutę", found: everyMinute[0] };

  // Every N minutes (PL & EN)
  const everyMin =
    text.match(/(?:^|\s)(?:co|every)\s+(\d{1,2})\s*(?:min(?:ut(?:es?|[yę])?|s)?|m)(?=\s|$|[,.:;!?])/i);
  if (everyMin) {
    const n = Number(everyMin[1]);
    if (n >= 1 && n <= 59) {
      return { cron: n === 1 ? "* * * * *" : `*/${n} * * * *`, label: n === 1 ? "Co minutę" : `Co ${n} min`, found: everyMin[0] };
    }
  }

  // Every N hours (PL & EN)
  const everyNHours =
    text.match(/\b(?:co|every)\s+(\d{1,2})\s*(?:godzin[yę]?|godz\.?|hours?|hrs?|h)\b/i);
  if (everyNHours) {
    const n = Number(everyNHours[1]);
    if (n >= 1 && n <= 23) {
      return { cron: n === 1 ? "0 * * * *" : `0 */${n} * * *`, label: n === 1 ? "Co godzinę" : `Co ${n} godz.`, found: everyNHours[0] };
    }
  }

  // Every hour (PL & EN)
  const everyHour = text.match(/(?:^|\s)(?:co\s+godzin[ęe]|co\s+godz\.?|every\s+hour|hourly)(?=\s|$|[,.:;!?])/i);
  if (everyHour) return { cron: "0 * * * *", label: "Co godzinę", found: everyHour[0] };

  // Weekdays at HH:MM (PL & EN)
  const weekdaysAt = text.match(
    /\b(?:(?:w\s+)?dni\s+robocze|weekdays?)\s+(?:o|at)?\s*(\d{1,2})(?::(\d{2}))?\b/i,
  );
  if (weekdaysAt) {
    const hh = Number(weekdaysAt[1]);
    const mm = weekdaysAt[2] ? Number(weekdaysAt[2]) : 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return { cron: `${mm} ${hh} * * 1-5`, label: `Dni robocze ${hh}:${String(mm).padStart(2, "0")}`, found: weekdaysAt[0] };
    }
  }

  // Daily at HH:MM (PL & EN)
  const dailyAt = text.match(
    /\b(?:codziennie|każdego\s+dnia|kazdego\s+dnia|daily|every\s+day)\s+(?:o|at)?\s*(\d{1,2})(?::(\d{2}))?\b/i,
  );
  if (dailyAt) {
    const hh = Number(dailyAt[1]);
    const mm = dailyAt[2] ? Number(dailyAt[2]) : 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return { cron: `${mm} ${hh} * * *`, label: `Codziennie ${hh}:${String(mm).padStart(2, "0")}`, found: dailyAt[0] };
    }
  }

  // Plain "codziennie" / "daily" without time -> 9:00
  const dailyPlain = text.match(/\b(?:codziennie|daily|every\s+day)\b/i);
  return dailyPlain && { cron: "0 9 * * *", label: "Codziennie 9:00", found: dailyPlain[0] };
}

/** Human-friendly Polish summary of a 5-field cron expression. */
export function describeCron(cron: string): string {
  const c = cron.trim();
  if (c === "* * * * *") return "Co minutę";
  const mStep = /^\*\/(\d+) \* \* \* \*$/.exec(c);
  if (mStep) return `Co ${mStep[1]} min`;
  if (c === "0 * * * *") return "Co godzinę";
  const hStep = /^0 \*\/(\d+) \* \* \*$/.exec(c);
  if (hStep) return `Co ${hStep[1]} godz.`;
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(c);
  if (daily) return `Codziennie ${daily[2]}:${daily[1].padStart(2, "0")}`;
  const weekdays = /^(\d{1,2}) (\d{1,2}) \* \* 1-5$/.exec(c);
  if (weekdays) return `Dni robocze ${weekdays[2]}:${weekdays[1].padStart(2, "0")}`;
  return c;
}
