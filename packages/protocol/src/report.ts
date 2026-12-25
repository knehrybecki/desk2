/**
 * How the computer and the phone read what a bot wrote. Nothing is guessed: cases and their weight come only
 * from the three agreed headings ("Pilne", "Ważne", "Do wiadomości"); everything else stays ordinary Markdown.
 */

import type { BotRun } from "./index";

/** One case: a list item under an agreed heading. */
export interface ReportCase {
  /** The bold start of the item, "" when there is none. */
  title: string;
  text: string;
  /** What the owner should do, after "Zrób:". */
  action: string;
  /** Inline code at the end of the item. */
  command: string;
  /** A Markdown link at the end of the item. */
  source: string;
}

export interface ReportSection {
  /** Unique within the report; "" for text that follows a list of cases without a heading of its own. */
  id: string;
  name: string;
  /** The heading and everything under it. */
  markdown: string;
}

export interface Report {
  title: string;
  /** What stands before the first heading. */
  lead: string;
  urgent: ReportCase[];
  important: ReportCase[];
  info: ReportCase[];
  sections: ReportSection[];
  minutes: number;
  count: number;
}

export interface ReportVerdict {
  /** "calm": only things to know. "report": the bot gave no groups at all. */
  kind: "urgent" | "important" | "calm" | "report";
  count: number;
}

export interface RunText {
  /** The lines Desk wrote before the answer, as they stand. */
  head: string;
  /** "agent / model / effort", "" when Desk wrote no header. */
  model: string;
  tokens: string;
  warning: string;
  /** Tools the bot wanted and nobody was there to allow. */
  denied: string;
  answer: string;
}

export type RunErrorKind = "silent" | "timeout" | "closed" | "limit" | "login" | "other";

const NO_ACTION = /^\s*\[(?:NO_ACTION|BRAK_ZMIAN)\]\s*/i;
/** Desk writes these before the answer: the chosen model with the reason, the tokens, a warning, refused tools.
 *  `split_run` in automations.rs reads the same. */
const ROUTE = /^[^\s/]+ \/ (?:(?!: )[^\n])*\/ *[^\s/:]*: [^\n]*(?:\n|$)/;
const TOKENS = /^Tokeny: ([^\n]*)(?:\n|$)/;
const DENIED = /^Brak uprawnień: ([^\n]*)(?:\n|$)/;
/** The one warning Desk writes. */
const WARNING = "wykorzystano co najmniej 80% budżetu tokenów.";

/** `status`: a run that failed or still works has no line of tokens, and only a failed one has refused tools. */
export function splitRun(summary: string, status: BotRun["status"] = "ok"): RunText {
  let rest = summary;
  const routes: string[] = [];
  for (let line = ROUTE.exec(rest); line; line = ROUTE.exec(rest)) {
    routes.push(line[0]);
    rest = rest.slice(line[0].length);
  }
  const tokens = TOKENS.exec(rest);
  if (!routes.length || (!tokens && status !== "failed" && status !== "running")) {
    return { head: "", model: "", tokens: "", warning: "", denied: "", answer: summary.trim() };
  }

  let warning = "";
  let denied = "";
  let head = routes.join("");
  if (tokens) {
    rest = rest.slice(tokens[0].length);
    head += tokens[0];
    const warned = `Uwaga: ${WARNING}`;
    if (rest === warned || rest.startsWith(`${warned}\n`)) {
      warning = WARNING;
      head += `${warned}\n`;
      rest = rest.slice(warned.length + 1);
    }
    const refused = status === "failed" ? DENIED.exec(rest) : null;
    if (refused) {
      denied = refused[1].trim();
      rest = rest.slice(refused[0].length);
    }
  } else if (status === "running") {
    rest = rest.replace(/^Wykorzystano co najmniej 80% budżetu tokenów\.(?:\n|$)/, "");
  } else if (rest.trimEnd().endsWith(`Uwaga: ${WARNING}`)) {
    warning = WARNING;
    rest = rest.trimEnd().slice(0, -`Uwaga: ${WARNING}`.length);
  }
  return {
    head: head.trim(),
    model: routes[routes.length - 1].split(": ")[0].trim(),
    tokens: tokens?.[1].trim() ?? "",
    warning,
    denied,
    answer: rest.trim(),
  };
}

/** How Desk starts the error of a run that ran out of time. */
const OUT_OF_TIME = /^(?:timed out after (\d+) minutes|przekroczono czas uruchomienia \((\d+) min\))\.?/i;

/** An error of an agent or of Desk, when it is one Desk can explain. A long text is a report, not an error,
 *  unless it starts as Desk does when the time is up: then what the agent had done follows. */
export function humanError(raw: string): { kind: RunErrorKind; minutes: number } {
  const text = raw.trim().toLowerCase();
  const of = (kind: RunErrorKind, minutes = 0) => ({ kind, minutes });
  const timeout = OUT_OF_TIME.exec(text);
  if (timeout) return of("timeout", Number(timeout[1] ?? timeout[2]));
  if (text.length > 400) return of("other");
  const silent = /no output within (\d+) seconds/.exec(text);
  if (silent) return of("silent", Math.round(Number(silent[1]) / 60));
  if (text.startsWith("interrupted: the app closed")) return of("closed");
  if (/usage limit|rate.?limit|hit your (?:weekly )?limit|limit reached|quota|too many requests|\b429\b|resource_exhausted|out of credits|weekly limit|5-hour limit/.test(text)) {
    return of("limit");
  }
  if (/not logged in|run \/login|please log ?in|\b401\b|unauthorized|invalid api key|authentication_error|not authenticated/.test(text)) {
    return of("login");
  }
  return of("other");
}

/** At most `chars` UTF-16 units and `bytes` of UTF-8, never half of a character: Rust reads no such half. */
export function clipText(text: string, chars: number, bytes = Infinity): string {
  let end = 0;
  let size = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (end + character.length > chars || size > bytes) break;
    end += character.length;
  }
  return text.slice(0, end);
}

export function slug(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const GROUPS: Record<string, "urgent" | "important" | "info"> = {
  pilne: "urgent",
  urgent: "urgent",
  wazne: "important",
  important: "important",
  "do-wiadomosci": "info",
  "for-information": "info",
};

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t#]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ITEM = /^(?:[-*+]|\d{1,3}[.)])[ \t]+/;
/** A link reference definition as CommonMark knows it: an address, and at most a quoted title. */
const REFERENCE = /^ {0,3}\[([^\]^]+)\]:[ \t]+(?:<([^>\n]+)>|([^\s<>]+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/;
/** "Zrób:" as a word of its own, bold or not. */
const ACTION = /(?<![^\s(])(?:\*\*(?:Zrób|Action):?\*\*:?|(?:Zrób|Action):)\s*/;

/** Which lines belong to a fenced block, the fences included, and the fence that nobody closed. */
function fenced(lines: string[]): { inside: boolean[]; open: string } {
  let open = "";
  const inside = lines.map((line) => {
    const [, mark, after] = FENCE.exec(line) ?? [];
    if (!open) {
      if (!mark || (mark[0] === "`" && after.includes("`"))) return false;
      open = mark;
      return true;
    }
    if (mark && mark[0] === open[0] && mark.length >= open.length && !after.trim()) open = "";
    return true;
  });
  return { inside, open };
}

interface Block {
  /** The heading line, "" for what stands before the first one. */
  heading: string;
  level: number;
  name: string;
  body: string[];
}

function blocks(lines: string[]): Block[] {
  const out: Block[] = [{ heading: "", level: 0, name: "", body: [] }];
  const { inside } = fenced(lines);
  lines.forEach((line, at) => {
    const heading = inside[at] ? null : HEADING.exec(line);
    if (heading) out.push({ heading: line, level: heading[1].length, name: heading[2].replace(/\*\*|__|`/g, "").replace(/:$/, "").trim(), body: [] });
    else out[out.length - 1].body.push(line);
  });
  return out;
}

/** The list at the start of a block, and the lines after it. */
function takeList(body: string[]): { items: string[]; rest: string[] } {
  const items: string[][] = [];
  let at = 0;
  let gap = false;
  for (; at < body.length; at++) {
    const line = body[at];
    if (!line.trim()) {
      gap = true;
      continue;
    }
    if (ITEM.test(line)) items.push([line.replace(ITEM, "")]);
    else if (items.length && (/^\s/.test(line) || !gap)) items[items.length - 1].push(line.replace(/^ {1,4}/, ""));
    else break;
    gap = false;
  }
  return { items: items.map((i) => i.join("\n").trim()), rest: body.slice(at) };
}

function toCase(item: string): ReportCase {
  // Trimmed before each look at the end: a pattern that starts with spaces would walk them again and again.
  let left = item.trimEnd();
  let source = "";
  let command = "";
  left = left.replace(/(?<!!)\[[^\]]+\]\([^)\s]+\)$/, (link) => ((source = link), "")).trimEnd();
  left = left.replace(/`([^`\n]+)`$/, (_, code: string) => ((command = code), "")).trimEnd();
  const bold = /^\*\*([\s\S]+?)\*\*\s*/.exec(left);
  if (bold) left = left.slice(bold[0].length);
  const [text, ...after] = left.split(ACTION);
  return { title: bold ? bold[1].replace(/\.$/, "") : "", text: text.trim(), action: after.join(" ").trim(), command, source };
}

export function parseReport(markdown: string): Report {
  const clean = markdown.replace(/\r\n?/g, "\n").replace(NO_ACTION, "").trim();
  const all = clean.split("\n");
  const { inside } = fenced(all);
  // Reference definitions go with every piece that is shown on its own, and into the links of the cases.
  const references: string[] = [];
  const addresses = new Map<string, string>();
  const lines = all.filter((line, at) => {
    const found = inside[at] ? null : REFERENCE.exec(line);
    if (!found) return true;
    references.push(line);
    addresses.set(found[1].toLowerCase(), found[2] ?? found[3]);
    return false;
  });
  const piece = (text: string[]) => {
    const body = text.join("\n").trim();
    if (!body || !references.length) return body;
    const { open } = fenced(text);
    return `${body}${open && `\n${open}`}\n\n${references.join("\n")}`;
  };
  const linked = (item: string) =>
    item.replace(/\[([^\]]+)\](?:\[([^\]]*)\])?(?![([])/g, (whole, label: string, ref?: string) => {
      const address = addresses.get((ref || label).toLowerCase());
      return address ? `[${label}](${address})` : whole;
    });

  const report: Report = { title: "", lead: "", urgent: [], important: [], info: [], sections: [], minutes: 1, count: 0 };
  const parts = blocks(lines);
  if (!parts[0].body.join("").trim() && parts[1]?.level === 1) {
    report.title = parts[1].name;
    parts.splice(0, 2, { heading: "", level: 0, name: "", body: parts[1].body });
  }
  report.lead = piece(parts[0].body);

  // The groups of cases have these ids in the table of contents.
  const used = new Map([["urgent", 1], ["important", 1], ["info", 1]]);
  for (const part of parts.slice(1)) {
    const group = GROUPS[slug(part.name)];
    if (group) {
      const { items, rest } = takeList(part.body);
      if (items.length) {
        report[group].push(...items.map((item) => toCase(linked(item))));
        const loose = piece(rest);
        if (loose) report.sections.push({ id: "", name: "", markdown: loose });
        continue;
      }
    }
    const base = slug(part.name) || "sekcja";
    const seen = (used.get(base) ?? 0) + 1;
    used.set(base, seen);
    report.sections.push({ id: seen > 1 ? `${base}-${seen}` : base, name: part.name, markdown: piece([part.heading, ...part.body]) });
  }

  report.minutes = Math.max(1, Math.round(clean.split(/\s+/).length / 180));
  report.count = report.urgent.length + report.important.length + report.info.length;
  return report;
}

export function reportVerdict(report: Report): ReportVerdict {
  if (report.urgent.length) return { kind: "urgent", count: report.urgent.length };
  if (report.important.length) return { kind: "important", count: report.important.length };
  return report.info.length ? { kind: "calm", count: report.info.length } : { kind: "report", count: 0 };
}

/** What "Omów" asks the bot about. `action` is the word that the report itself uses. */
export const caseText = (c: ReportCase, action = "Zrób:") => [c.title && `${c.title}.`, c.text, c.action && `${action} ${c.action}`].filter(Boolean).join(" ");

export type RunState = "running" | "skipped" | "denied" | "failed" | "quiet" | "urgent" | "important" | "calm" | "report";

export interface RunView {
  state: RunState;
  text: RunText;
  report: Report;
  /** For a failed run only. */
  error?: { kind: RunErrorKind; minutes: number };
  /** For a run that ran out of time: where it stopped, and what it had done until then. "" when not known. */
  outOfTime?: { where: string; done: string };
}

export function readRun(run: Pick<BotRun, "status" | "summary">): RunView {
  const text = splitRun(run.summary, run.status);
  const report = parseReport(text.answer);
  if (run.status === "running" || run.status === "skipped") return { state: run.status, text, report };
  if (run.status === "failed") {
    if (text.denied) return { state: "denied", text, report };
    const error = humanError(text.answer);
    if (error.kind !== "timeout") return { state: "failed", text, report, error };
    const [first, ...rest] = text.answer.split("\n");
    return { state: "failed", text, report, error, outOfTime: { where: first.replace(OUT_OF_TIME, "").trim(), done: rest.join("\n").trim() } };
  }
  return { state: NO_ACTION.test(text.answer) && !report.count ? "quiet" : reportVerdict(report).kind, text, report };
}

/** Markdown as one line of words. */
export const plainLine = (markdown: string) =>
  markdown
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The first thing a report says, for a list of runs or of bots. */
export function runLead(view: RunView): string {
  if (view.state === "running" || view.state === "skipped") return "";
  if (view.state === "failed") return view.error!.kind === "other" ? (view.text.answer.split("\n")[0] ?? "") : "";
  if (view.state === "denied") return view.text.denied;
  const { report } = view;
  const first = report.urgent[0] ?? report.important[0] ?? report.info[0];
  return plainLine(report.lead.split(/\n\s*\n/)[0] || first?.title || first?.text || report.sections[0]?.markdown || "");
}
