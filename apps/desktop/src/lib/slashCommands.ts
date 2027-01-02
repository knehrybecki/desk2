import type { SlashCommand } from "@desk2/protocol";
import type { Lang } from "@/i18n";
import { COMMANDS_PL } from "@/i18n/commands";

/** A line of the "/" list above the message field. */
export interface CommandRow {
  name: string;
  /** Leading trigger shown before the command; defaults to "/". */
  prefix?: "/" | "!";
  /** What can follow the name: "[nazwa]". */
  hint: string;
  text: string;
  /** Who does it, when it is not the agent itself. */
  from: "desk" | "skill" | "";
  aliases: string[];
}

/** `/name` or `/plugin:name` at the start of a message, not a path. */
export function parseCommand(text: string): { name: string; args: string } | null {
  const m = /^\/([\w:.-]+)(?:\s([\s\S]*))?$/.exec(text);
  return m && { name: m[1], args: (m[2] ?? "").trim() };
}

/** The message is so far only the beginning of a command: `/`, `/co`. */
export const typedCommand = (draft: string): string | null => /^\/([\w:.-]*)$/.exec(draft)?.[1] ?? null;

/** What Desk does in this conversation by itself, whatever the agent. */
export interface OwnCommands {
  history: boolean;
  clear: boolean;
  /** "hint": the person can say what the summary must keep. */
  compact: false | "plain" | "hint";
  rename: boolean;
  model: boolean;
  mcp?: boolean;
  shell?: boolean;
}

export function deskCommands(can: OwnCommands, tr: (text: string) => string): CommandRow[] {
  const row = (name: string, hint: string, text: string, from: CommandRow["from"], ...aliases: string[]): CommandRow =>
    ({ name, hint: hint && tr(hint), text: tr(text), from, aliases });
  return [
    ...(can.history ? [row("resume", "[szukaj]", "Otwórz historię sesji", "desk", "continue")] : []),
    ...(can.clear ? [row("clear", "", "Zacznij od pustej rozmowy", "", "new", "reset")] : []),
    ...(can.compact ? [row("compact", can.compact === "hint" ? "[wskazówki]" : "", "Streść rozmowę, żeby zwolnić kontekst", "")] : []),
    ...(can.rename ? [row("rename", "[nazwa]", "Zmień nazwę tej rozmowy", "", "name")] : []),
    ...(can.mcp ? [row("mcp", "", "Pokaż serwery MCP", "desk")] : []),
    ...(can.model ? [row("model", "", "Wybierz model i wysiłek", "desk", "effort")] : []),
    row("secret", "", "Przekaż hasło lub klucz poza historią czatu", "desk", "haslo", "klucz"),
    ...(can.shell ? [{ ...row("!", "[polecenie]", "Uruchom polecenie w powłoce (bez agenta)", "desk", "shell", "sh", "bash"), prefix: "!" as const }] : []),
  ];
}

const answersTo = (c: CommandRow, name: string) => c.name === name || c.aliases.includes(name);

export const findCommand = (rows: CommandRow[], name: string): CommandRow | undefined => rows.find((c) => answersTo(c, name));

/**
 * Desk's own commands, then the agent's own and at the end the skills, each by the alphabet. Before the agent has told
 * its commands (`agent` is null) the installed skills stand in for them.
 */
export function commandRows(own: CommandRow[], agent: SlashCommand[] | null, skills: string[], lang: Lang): CommandRow[] {
  const theirs = new Map<string, CommandRow>();
  const add = (c: CommandRow) => { if (!findCommand(own, c.name) && !theirs.has(c.name)) theirs.set(c.name, c); };
  if (agent) {
    for (const { name, aliases, text, hint, builtin } of agent) {
      const [said, after] = (builtin && lang === "pl" && COMMANDS_PL[name]) || [text];
      add({ name, aliases, text: said, hint: after ?? hint, from: builtin ? "" : "skill" });
    }
  } else {
    for (const name of skills) add({ name, aliases: [], text: "", hint: "", from: "skill" });
  }
  const last = (c: CommandRow) => Number(c.from === "skill");
  return [...own, ...[...theirs.values()].sort((a, b) => last(a) - last(b) || a.name.localeCompare(b.name))];
}

/** The commands for what is typed so far: first the names that start with it, then its aliases, then the rest. */
export function matching(rows: CommandRow[], typed: string): CommandRow[] {
  const q = typed.toLowerCase();
  if (!q) return rows;
  const rank = ({ name, aliases }: CommandRow) => {
    const n = name.toLowerCase();
    if (n.startsWith(q)) return 0;
    if (n.includes(":" + q) || aliases.some((a) => a.startsWith(q))) return 1;
    return n.includes(q) ? 2 : 3;
  };
  return rows.map((row) => ({ row, at: rank(row) })).filter((r) => r.at < 3).sort((a, b) => a.at - b.at).map((r) => r.row);
}

/** The other name the person typed, when only that one brought the command here: "/usage (cost)". */
export function typedAlias({ name, aliases }: CommandRow, typed: string): string {
  const q = typed.toLowerCase();
  return q && !name.toLowerCase().includes(q) ? aliases.find((a) => a.startsWith(q)) ?? "" : "";
}
