import type { Bot, BotRun, BotTrigger } from "@desk2/protocol";
import type { Turn } from "./chatModel";
import { describeCron } from "./routineParser";

export const BOT_MEMORY_MAX_BYTES = 64 * 1024;

export interface BotMemoryItem {
  id: string;
  text: string;
  lineIndex: number;
}

export interface ParsedBotMemory {
  items: BotMemoryItem[];
  otherLines: string[];
  bytes: number;
}

const BULLET_RE = /^\s*[-*•]\s+(.+)$/;
/** The answer starts with it; before the answer Desk itself writes the chosen model and the tokens. */
const NO_ACTION_RE = /^\s*\[(?:NO_ACTION|BRAK_ZMIAN)\]/i;
const RUN_HEADER_RE = /^[^\n]* \/ [\s\S]*?\nTokeny: [^\n]*\n(?:Uwaga: [^\n]*\n)?/;

/** A run's own words, without the chosen model and the tokens that Desk writes before them. */
export const runReport = (summary: string): string => summary.replace(RUN_HEADER_RE, "").trim();

/** The chosen model and the tokens of a run, or "" when Desk wrote none. */
export const runHeader = (summary: string): string => RUN_HEADER_RE.exec(summary)?.[0].trim() ?? "";

/** `DENIED` in automations.rs: what the agent wanted to use and nobody was there to allow. */
const DENIED_RE = /^Brak uprawnień: ([^\n]+)\n?/;

/** A run whose tools were refused: which ones, and the bot's own words. Null: the run failed of something else. */
export function runDenied(run: Pick<BotRun, "status" | "summary">): { tools: string; report: string } | null {
  if (run.status !== "failed" || !RUN_HEADER_RE.test(run.summary)) return null;
  const said = run.summary.replace(RUN_HEADER_RE, "");
  const line = DENIED_RE.exec(said);
  return line && { tools: line[1], report: said.slice(line[0].length).trim() };
}

/** Checks if a routine run reported nothing requiring the owner's attention. */
export function isNoActionRun(summary: string | null | undefined): boolean {
  return Boolean(summary && NO_ACTION_RE.test(summary.replace(RUN_HEADER_RE, "")));
}

/** Measures UTF-8 byte size of a bot's MEMORY.md text. */
export function memoryByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Formats memory size like "0,4 KB / 64 KB". */
export function formatMemoryBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B / 64 KB`;
  const kb = (bytes / 1024).toFixed(1).replace(".", ",");
  return `${kb} KB / 64 KB`;
}

/** Parses MEMORY.md into structured bullet entries while preserving any freeform notes/headings. */
export function parseBotMemory(raw: string): ParsedBotMemory {
  const lines = raw ? raw.split(/\r?\n/) : [];
  const items: BotMemoryItem[] = [];
  const otherLines: string[] = [];
  lines.forEach((line, idx) => {
    const match = BULLET_RE.exec(line);
    if (match) {
      const text = match[1].trim();
      if (text) {
        items.push({ id: `m-${idx}-${text.slice(0, 20)}`, text, lineIndex: idx });
        return;
      }
    }
    if (line.trim()) otherLines.push(line);
  });
  return { items, otherLines, bytes: memoryByteLength(raw) };
}

/** Appends a single fact/preference bullet to a bot's MEMORY.md without duplicates. */
export function appendBotMemoryBullet(raw: string, fact: string): { next: string; added: boolean } {
  const clean = fact.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
  if (!clean) return { next: raw, added: false };
  const parsed = parseBotMemory(raw);
  const needle = clean.toLowerCase();
  if (parsed.items.some((i) => i.text.toLowerCase() === needle)) {
    return { next: raw, added: false };
  }
  const base = raw.trimEnd();
  const entry = `- ${clean}`;
  return { next: base ? `${base}\n${entry}\n` : `${entry}\n`, added: true };
}

/** Removes a single bullet line by its original line index from MEMORY.md. */
export function removeBotMemoryLine(raw: string, lineIndex: number): string {
  const lines = raw.split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return raw;
  lines.splice(lineIndex, 1);
  const joined = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return joined ? `${joined}\n` : "";
}

/** Detects explicit user instructions to memorize a fact/rule in Polish or English. */
export function parseBotMemoryCommand(message: string): string | null {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 800) return null;
  const match = trimmed.match(
    /^(?:(?:prosz[ęe]\s+)?(?:zapami[ęe]taj|zapisz\s+w\s+pami[ęe]ci|nie\s+zapomnij|remember(?:\s+that)?|save\s+to\s+memory|memorize))\s*(?:[:,\-–]|że|ze)?\s+(.+)$/iu,
  );
  if (!match) return null;
  const note = match[1].trim();
  return note.length >= 4 ? note.slice(0, 500) : null;
}

/** Distills key decisions/facts from recent bot turns so the user can save them to MEMORY.md in 1 click. */
export function extractBotLearnings(turns: readonly Turn[], existingRaw: string): string[] {
  const existing = new Set(parseBotMemory(existingRaw).items.map((i) => i.text.toLowerCase()));
  const out: string[] = [];
  const push = (raw: string) => {
    const clean = raw.replace(/[#`*]+/g, "").replace(/\s+/g, " ").trim();
    if (clean.length < 14 || clean.length > 260) return;
    const key = clean.toLowerCase();
    if (existing.has(key)) return;
    existing.add(key);
    out.push(clean);
  };

  for (const t of [...turns].reverse()) {
    if (out.length >= 6) break;
    if (t.role === "user") {
      const explicit = parseBotMemoryCommand(t.text);
      if (explicit) push(explicit);
    } else if (t.role === "agent") {
      const text = t.blocks
        .filter((b): b is Extract<typeof b, { kind: "text" }> => b.kind === "text")
        .map((b) => b.text)
        .join("\n");
      for (const line of text.split(/\r?\n/)) {
        if (out.length >= 6) break;
        const bullet = BULLET_RE.exec(line.trim());
        if (bullet) push(bullet[1]);
      }
    }
  }
  return out;
}

/** Extracts the task description for a specific cron routine from the bot's prompt, if written by Desk. */
export function extractRoutineTask(prompt: string, cron: string): string {
  const heading = `Rutyna (${describeCron(cron)}):`;
  const lines = prompt.split(/\r?\n/);
  for (const line of lines) {
    const idx = line.indexOf(heading);
    if (idx >= 0) {
      const task = line.slice(idx + heading.length).trim();
      if (task) return task;
    }
  }
  return "";
}

/** Parses a single 5-field cron field into a sorted list of allowed numbers. */
function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) return null;
    let from = min;
    let to = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-").map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
        from = a;
        to = b;
      } else {
        const n = Number(rangePart);
        if (!Number.isInteger(n)) return null;
        from = n;
        to = stepPart === undefined ? n : max;
      }
    }
    if (from < min || to > max || from > to) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

/** Computes the next local firing Date strictly after `nowMs` for a 5-field cron expression. */
export function nextCronDate(cron: string, nowMs = Date.now()): Date | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minutes = parseCronField(parts[0], 0, 59);
  const hours = parseCronField(parts[1], 0, 23);
  const days = parseCronField(parts[2], 1, 31);
  const months = parseCronField(parts[3], 1, 12);
  const rawWeekdays = parseCronField(parts[4], 0, 7);
  if (!minutes || !hours || !days || !months || !rawWeekdays) return null;
  const weekdays = new Set<number>(rawWeekdays);
  if (weekdays.has(7)) weekdays.add(0);
  const dayAny = parts[2].startsWith("*");
  const weekdayAny = parts[4].startsWith("*");

  const d = new Date(nowMs);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limitMs = nowMs + 366 * 24 * 60 * 60 * 1000;

  let guard = 0;
  while (d.getTime() <= limitMs && guard++ < 550_000) {
    const mon = d.getMonth() + 1;
    if (!months.has(mon)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    const domOk = days.has(d.getDate());
    const dowOk = weekdays.has(d.getDay());
    const dayMatches = !dayAny && !weekdayAny ? domOk || dowOk : domOk && dowOk;
    if (!dayMatches) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!hours.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!minutes.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d;
  }
  return null;
}

/** Human-readable countdown for the next scheduled run, e.g. "Za 12 min · 09:00". */
export function formatNextCronRun(cron: string, nowMs = Date.now()): string {
  const next = nextCronDate(cron, nowMs);
  if (!next) return "";
  const diffMin = Math.max(1, Math.round((next.getTime() - nowMs) / 60_000));
  const hh = String(next.getHours()).padStart(2, "0");
  const mm = String(next.getMinutes()).padStart(2, "0");
  if (diffMin < 60) return `Za ${diffMin} min · ${hh}:${mm}`;
  const diffH = Math.floor(diffMin / 60);
  const remMin = diffMin % 60;
  if (diffH < 24) {
    return remMin > 0 ? `Za ${diffH} godz. ${remMin} min · ${hh}:${mm}` : `Za ${diffH} godz. · ${hh}:${mm}`;
  }
  const dd = String(next.getDate()).padStart(2, "0");
  const mo = String(next.getMonth() + 1).padStart(2, "0");
  return `${dd}.${mo} · ${hh}:${mm}`;
}

/** Builds the hidden persistent identity + MEMORY.md + routine + team context injected into a bot's live chat. */
export function buildBotSystemContext(params: {
  bot: Pick<Bot, "id" | "name" | "prompt" | "triggers" | "paused" | "projectPath" | "permissions">;
  memory: string;
  workspaceDir?: string;
  teammates?: readonly Pick<Bot, "id" | "name" | "prompt">[];
}): string {
  const { bot, memory, workspaceDir, teammates = [] } = params;
  const sections: string[] = [];

  sections.push(
    `[Tożsamość bota Desk — działasz jako stały współpracownik „${bot.name}”]`,
  );

  const persona = bot.prompt.trim();
  if (persona && persona !== bot.name.trim()) {
    sections.push(`Instrukcje i rola:\n${persona}`);
  }

  if (workspaceDir) {
    sections.push(`Twój folder roboczy: ${workspaceDir}`);
  }

  const schedules = bot.triggers
    .filter((t): t is Extract<BotTrigger, { kind: "schedule" }> => t.kind === "schedule")
    .map((t) => describeCron(t.cron));
  if (schedules.length > 0) {
    sections.push(
      `Aktywne rutyny (uruchamiane przez Desk): ${schedules.join(", ")}${bot.paused ? " (wstrzymane)" : ""}. Nie twórz własnych pętli ani cronów.`,
    );
  }

  const trimmedMemory = memory.trim();
  if (trimmedMemory) {
    sections.push(`Pamięć długoterminowa (MEMORY.md — zawsze bierz pod uwagę):\n${trimmedMemory.slice(0, 6000)}`);
  }

  const peers = teammates.filter((p) => p.id !== bot.id).slice(0, 12);
  if (peers.length > 0) {
    const peerLines = peers.map((p) => {
      const firstLine = (p.prompt || "").split(/\r?\n/)[0]?.trim().slice(0, 90);
      return `- @${p.name}${firstLine && firstLine !== p.name ? `: ${firstLine}` : ""}`;
    });
    sections.push(`Inne boty w zespole właściciela:\n${peerLines.join("\n")}`);
  }

  sections.push(
    "Zasady: odpowiadaj bezpośrednio w swojej roli po polsku (chyba że właściciel pisze w innym języku). Korzystaj z własnej przeglądarki bota i pamięci MEMORY.md gdy to potrzebne. Gdy właściciel prosi, żebyś do niego zadzwonił albo chcesz z nim porozmawiać głosowo, wywołaj narzędzie MCP `call_owner` — Desk sam zadzwoni na telefon lub Maca właściciela (nie szukaj zewnętrznej bramki telefonicznej ani numeru telefonu).",
  );

  return sections.join("\n\n");
}
