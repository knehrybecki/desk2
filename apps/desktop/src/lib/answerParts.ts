import type { FileChange, Hunk } from "@desk2/protocol";
import { parseQuestions, questionLabel, recommended } from "./attention";
import { browserStep } from "./browserSteps";
import {
  describeTool, editedPaths, sentMessage, subagentCards,
  type Block, type CompactionBlock, type PlanBlock, type SubagentCard, type ToolBlock, type ToolKind, type ToolStatus, type Turn,
} from "./chatModel";
import { pictureStep, type MadePicture } from "./madePicture";
import { commandLooks } from "./shellCommand";

/** An answer as the chat draws it: its parts in the order in which they happened. */

/** How much of the agent's work is shown. */
export type ChatView = "normal" | "thinking" | "full";
type Tr = (text: string) => string;

/** A step that changes nothing the person has to see: many of them make one line. */
export interface QuietStep {
  key: string;
  kind: Exclude<ToolKind, "shell" | "edit" | "plan"> | "git" | "denied" | "session";
  verb: string;
  what: string;
  status: ToolStatus;
  /** What the agent asked and what it got. */
  input: string;
  output: string;
  /** The site of a step in the browser. */
  site?: string;
}

export type AnswerPart = { key: string } & (
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string; ms: number; running: boolean }
  | { kind: "quiet"; line: string; steps: QuietStep[]; running: boolean; failed: number }
  /** `change` is null when nothing is known but the name. `preview`: its first lines are open from the start. */
  | { kind: "file"; path: string; change: FileChange | null; status: ToolStatus; output: string; preview: boolean }
  | { kind: "command"; command: string; status: ToolStatus; output: string; ms: number }
  | { kind: "plan"; steps: PlanBlock["steps"] }
  | { kind: "agent"; card: SubagentCard; children: Block[]; from?: number; to?: number }
  | { kind: "compaction"; block: CompactionBlock }
  /** A message between two sessions. `who`: the other one; empty when its name is not known. */
  | { kind: "peer"; sent: boolean; who: string; text: string; status: ToolStatus; output: string }
  | { kind: "changes"; files: FileChange[] }
  /** `picture` is null while it is drawn (`drawing`) and when there is none, which `said` explains. */
  | { kind: "picture"; shape: string; drawing: boolean; picture: MadePicture | null; said: string }
  /** What the owner answered to the agent's questions; an empty answer: none was given. */
  | { kind: "answers"; at: number; items: { label: string; answer: string }[] }
);

/** Files of an answer that show their first lines. */
const PREVIEWS = 3;

const fill = (text: string, vars: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, key: string) => String(vars[key] ?? all));
/** 1 plik, 2 pliki, 5 plików, 22 pliki. */
export const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The path as it is in the folder of the conversation. */
export function within(path: string, root: string | null | undefined): string {
  const folder = (root ?? "").replace(/[\\/]+$/, "");
  return folder && (path.startsWith(folder + "/") || path.startsWith(folder + "\\")) ? path.slice(folder.length + 1) : path;
}

function site(url: string): string {
  try {
    return /^https?:/.test(url) ? new URL(url).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

/** What a session did with those it leads, by a tool of Desk, and whether the owner was asked; null for other tools. */
function sessionStep(b: ToolBlock, tr: Tr): { verb: string; what: string } | null {
  const tool = /^mcp__desk__(\w+)$/.exec(b.name)?.[1];
  const said = (key: string, text: string) => new RegExp(`${key}\\\\?":\\s*\\\\?"([^"\\\\]+)`).exec(text)?.[1] ?? "";
  const output = b.output ?? "";
  if (tool === "workflow_start" && /needsHash\\?":\s*true/.test(output)) return null;
  const steps: Record<string, () => string[]> = {
    open_session: () => [/"task"\s*:/.test(b.input) ? tr("Otworzył podsesję") : tr("Otworzył sesję"), said("slug", output) || said("agent", b.input)],
    create_worktree: () => [tr("Utworzył worktree"), said("name", b.input)],
    send_task: () => [tr("Dał zadanie podsesji"), said("slug", b.input)],
    stop_session_work: () => [tr("Zatrzymał podsesję"), said("slug", b.input)],
    set_session_model: () => [tr("Zmienił model podsesji"), said("slug", b.input)],
    close_session: () => [tr("Zamknął podsesję"), said("slug", b.input)],
    workflow_start: () => [/started\\?":\s*true/.test(output) ? tr("Uruchomił rój") : tr("Zostawił rój do uruchomienia Tobie"), said("id", b.input)],
  };
  // A step that failed or still runs did none of it.
  const step = b.status === "ok" && tool ? steps[tool]?.() : undefined;
  if (!step) return null;
  const unasked = /withoutAsking\\?":\s*true/.test(output);
  return { verb: unasked ? `${step[0]} ${tr("bez pytania")}` : step[0], what: step[1] };
}

/** The quiet steps of one call; null when it is shown by itself. A shell command can look at several things. */
function quietSteps(b: ToolBlock, key: string, view: ChatView, root: string, tr: Tr): QuietStep[] | null {
  const info = describeTool(b.name, b.input, tr);
  const step = (kind: QuietStep["kind"], verb: string, what: string, more: Partial<QuietStep> = {}): QuietStep =>
    ({ key, kind, verb, what, status: b.status, input: b.input, output: b.output ?? "", ...more });
  switch (info.kind) {
    case "edit": case "plan":
      return null;
    case "shell": {
      const looks = view === "full" ? null : commandLooks(info.target);
      if (!looks) return null;
      // `rg` that finds nothing ends like a failure.
      const status = b.status === "error" && !b.output?.trim() && looks.every((look) => look.kind === "search") ? "ok" : b.status;
      const verbs = { read: tr("Przeczytał"), search: tr("Szukał"), list: tr("Przejrzał"), git: tr("Sprawdził") };
      return looks.map((look, i) => step(look.kind, verbs[look.kind], within(look.target, root), { key: `${key}.${i}`, status }));
    }
    case "read":
      return [step("read", tr("Przeczytał"), info.path ? within(info.path, root) : info.target)];
    case "search":
      return [step("search", tr("Szukał"), info.target)];
    case "list":
      return [step("list", tr("Przejrzał"), within(info.target, root))];
    case "web":
      return [site(info.target) ? step("web", tr("Otworzył"), info.target, { site: site(info.target) }) : step("web", tr("Szukał w sieci"), info.target)];
    case "browser":
      return [step("browser", info.verb ?? "", info.target, { site: browserStep(b.input).site })];
    case "mcp": {
      if (b.name === "mcp__desk__check_changed") {
        const cached = /"cached\\?":\s*true|"status\\?":\s*"cached"/.test(b.output ?? "");
        const base = /"base\\?":\s*"([^"\\]+)"/.exec(b.input)?.[1] ?? "";
        return [step("session", tr("Sprawdził zmienione pliki"), cached ? tr("z pamięci") : base)];
      }
      const own = sessionStep(b, tr);
      return [own ? step("session", own.verb, own.what) : step("mcp", tr("Użył"), info.target)];
    }
    case "skill":
      return [step("skill", tr("Użył skilla"), info.target)];
    case "task":
      return [step("task", tr("Uruchomił agenta"), info.target)];
    default:
      return [step("other", tr("Użył"), [b.name, info.target].filter(Boolean).join(" · "))];
  }
}

/** "Przeczytał 3 pliki, przeszukał kod": what a row of quiet steps was about. */
export function quietLine(steps: QuietStep[], tr: Tr): string {
  const of = (kind: QuietStep["kind"]) => [...new Set(steps.filter((s) => s.kind === kind).map((s) => s.what).filter(Boolean))];
  const names = (list: string[], max = 2) => list.slice(0, max).join(", ") + (list.length > max ? ` +${list.length - max}` : "");
  const phrase = (kind: QuietStep["kind"]): string[] => {
    const all = of(kind);
    switch (kind) {
      case "read":
        return [all.length > 1
          ? fill(tr("przeczytał {n} {w}"), { n: all.length, w: plural(all.length, tr("plik"), tr("pliki"), tr("plików")) })
          : fill(tr("przeczytał {what}"), { what: baseName(all[0] ?? "") || tr("plik") })];
      case "search": return [tr("przeszukał kod")];
      case "list": return [tr("przejrzał foldery")];
      case "git": return [tr("sprawdził repozytorium")];
      case "web": {
        const sites = [...new Set(steps.flatMap((s) => (s.kind === "web" && s.site ? [s.site] : [])))];
        return [
          ...(steps.some((s) => s.kind === "web" && !s.site) ? [tr("szukał w sieci")] : []),
          ...(sites.length ? [fill(tr("otworzył {what}"), { what: names(sites) })] : []),
        ];
      }
      case "browser": {
        const sites = [...new Set(steps.flatMap((s) => (s.kind === "browser" && s.site ? [s.site] : [])))];
        return [sites.length ? fill(tr("użył przeglądarki: {what}"), { what: names(sites) }) : tr("użył przeglądarki")];
      }
      case "skill": return [fill(all.length > 1 ? tr("użył skilli {what}") : tr("użył skilla {what}"), { what: names(all) })];
      case "task": return [tr("uruchomił agenta")];
      case "session": {
        const own = steps.filter((s) => s.kind === "session");
        return [...new Set(own.map((s) => s.verb))].map((verb) => {
          const which = names([...new Set(own.filter((s) => s.verb === verb).map((s) => s.what).filter(Boolean))]);
          return verb.charAt(0).toLowerCase() + verb.slice(1) + (which && `: ${which}`);
        });
      }
      case "denied": return [tr("nie dostał zgody")];
      default: return [fill(tr("użył {what}"), { what: names(all) })];
    }
  };
  return upper([...new Set(steps.map((s) => s.kind))].flatMap(phrase).join(", "));
}

export type WorkPart = Extract<AnswerPart, { kind: "thinking" | "quiet" | "file" | "command" | "agent" }>;

/** "Przeczytał 3 pliki, zmienił 2 pliki, uruchomił polecenie": what a whole thread of work was about, once it is done. */
export function workLine(parts: WorkPart[], tr: Tr, lang: string): string {
  const all = <K extends WorkPart["kind"]>(kind: K) => parts.filter((p): p is Extract<WorkPart, { kind: K }> => p.kind === kind);
  const quiet = all("quiet").flatMap((p) => p.steps);
  const files = [...new Set(all("file").filter((p) => p.status !== "error").map((p) => p.path))];
  const commands = all("command");
  const helpers = all("agent").length;
  const first = commands[0]?.command.trim().split("\n")[0] ?? "";
  const said = [
    quiet.length ? quietLine(quiet, tr) : "",
    files.length === 1 ? fill(tr("zmienił {what}"), { what: baseName(files[0]) })
      : files.length ? fill(tr("zmienił {n} {w}"), { n: files.length, w: plural(files.length, tr("plik"), tr("pliki"), tr("plików")) }) : "",
    commands.length === 1 ? fill(tr("uruchomił {what}"), { what: first.length > 80 ? `${first.slice(0, 80)}…` : first })
      : commands.length ? fill(tr("uruchomił polecenia: {n}"), { n: commands.length }) : "",
    helpers === 1 ? tr("wezwał pomocnika") : helpers ? fill(tr("wezwał pomocników: {n}"), { n: helpers }) : "",
  ].filter(Boolean);
  if (said.length) return upper(said.join(", "));
  // An edit that failed is all there was.
  if (all("file").length) return tr("Nie zmienił pliku");
  const ms = all("thinking").reduce((n, p) => n + p.ms, 0);
  return ms >= 1000 ? fill(tr("Myślał {t}"), { t: lasted(ms, lang) }) : tr("Myślał");
}

/** Two changes of one file, one after the other, as one; null when nothing is left of it. */
function joined(a: FileChange, b: FileChange): FileChange | null {
  const moved = b.moved ?? a.moved;
  const cut = a.cut || b.cut;
  const rest = { path: a.path, ...(moved && { moved }), ...(cut && { cut }), hunks: [...a.hunks, ...b.hunks] };
  if (a.kind === "add") {
    // Its own lines were replaced: they are not lines that the file has lost.
    return b.kind === "delete" ? null : { ...rest, kind: "add", added: Math.max(0, a.added + b.added - b.removed), removed: 0 };
  }
  return { ...rest, kind: b.kind === "delete" ? "delete" : "update", added: a.added + b.added, removed: a.removed + b.removed };
}

/** Every file that the steps changed, sub-agents included, each once, in the order of the first change. */
export function changedFiles(blocks: Block[], files = new Map<string, FileChange>()): Map<string, FileChange> {
  for (const b of blocks) {
    if (b.kind === "subagent") changedFiles(b.children, files);
    if (b.kind !== "tool" || b.status !== "ok") continue;
    for (const change of b.changes ?? []) {
      const before = files.get(change.path);
      const now = before ? joined(before, change) : change;
      const path = now?.moved ?? change.path;
      if (path !== change.path || !now) files.delete(change.path);
      if (now) files.set(path, now);
    }
  }
  return files;
}

/** The files changed in the whole conversation. */
export function conversationChanges(turns: Turn[]): FileChange[] {
  const files = new Map<string, FileChange>();
  for (const turn of turns) if (turn.role === "agent") changedFiles(turn.blocks, files);
  return [...files.values()];
}

export const totals = (files: FileChange[]) => ({ added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) });

export interface AnswerOptions {
  view: ChatView;
  /** The folder of the conversation: paths in it are shown short. */
  root: string;
  /** The agent is still writing this answer. */
  running: boolean;
  tr: Tr;
  /** The text repeats what is shown another way, for example as an error. */
  noText?: boolean;
  /** The steps of a sub-agent: its files are in the summary of the whole answer. */
  nested?: boolean;
}

export function answerParts(blocks: Block[], { view, root, running, tr, noText, nested }: AnswerOptions): AnswerPart[] {
  const parts: AnswerPart[] = [];
  const cards = subagentCards(blocks);
  const withCard = new Set(blocks.flatMap((b) => (b.kind === "subagent" ? [b.id] : [])));
  let quiet: QuietStep[] = [];
  let previews = 0;
  /** What comes now is shown by itself: the quiet steps before it are a line above it. */
  const show = (part: AnswerPart | null) => {
    if (quiet.length) {
      const steps = quiet;
      parts.push({
        key: `${view}-${steps[0].key}`, kind: "quiet", line: quietLine(steps, tr), steps,
        running: steps.some((s) => s.status === "running"), failed: steps.filter((s) => s.status === "error" && s.kind !== "denied").length,
      });
      quiet = [];
    }
    if (part) parts.push({ ...part, key: `${view}-${part.key}` });
  };
  const add = (steps: QuietStep[]) => {
    // Every step by itself in the full view.
    if (view === "full") show(null);
    quiet.push(...steps);
  };
  const file = (path: string, change: FileChange | null, b: ToolBlock, key: string) => {
    const last = quiet.length ? undefined : parts.at(-1);
    if (last?.kind === "file" && last.path === path && last.status !== "error" && b.status !== "error" && last.change && change) {
      const change2 = joined(last.change, change);
      if (change2) {
        parts[parts.length - 1] = { ...last, path: change2.moved ?? path, change: change2, status: b.status };
        return;
      }
    }
    const preview = b.status !== "error" && !!change?.hunks.length && change.kind !== "delete" && (view === "full" || (!nested && previews++ < PREVIEWS));
    show({ key, kind: "file", path: change?.moved ?? path, change, status: b.status, output: b.status === "error" ? b.output ?? "" : "", preview });
  };

  blocks.forEach((b, i) => {
    const key = String(i);
    switch (b.kind) {
      case "text":
        if (b.text.trim() && !noText) show({ key, kind: "text", text: b.text });
        return;
      case "thinking": {
        const ms = b.from !== undefined && b.to !== undefined ? b.to - b.from : 0;
        if (view !== "normal" && (b.text.trim() || ms >= 1000)) show({ key, kind: "thinking", text: b.text.trim(), ms, running: running && i === blocks.length - 1 });
        return;
      }
      case "plan":
        if (b.steps.length) show({ key, kind: "plan", steps: b.steps });
        return;
      case "compaction":
        show({ key, kind: "compaction", block: b });
        return;
      case "peer":
        show({ key, kind: "peer", sent: false, who: b.from, text: b.text, status: "ok", output: "" });
        return;
      case "subagent":
        show({ key, kind: "agent", card: cards.find((card) => card.id === b.id)!, children: b.children, from: b.from, to: b.to });
        return;
      case "permission": {
        const said = b.answers;
        if (said) {
          const items = parseQuestions(b.summary).map((q) => ({ label: questionLabel(q), answer: recommended(said[q.question] ?? "").name }));
          if (items.length) show({ key, kind: "answers", at: b.answeredAt ?? 0, items });
        }
        if (b.state !== "denied") return;
        const asked = describeTool(b.tool, b.summary, tr);
        add([{ key, kind: "denied", verb: tr("Nie dostał zgody"), what: asked.target || b.tool, status: "error", input: b.summary, output: "" }]);
        return;
      }
      case "tool": {
        if (withCard.has(b.id)) return;
        const sent = sentMessage(b);
        if (sent) return show({ key, kind: "peer", sent: true, who: sent.who, text: sent.text, status: b.status, output: b.status === "error" ? b.output ?? "" : "" });
        const picture = pictureStep(b);
        if (picture) {
          const { shape, made, failed } = picture;
          if (made.length) return made.forEach((one, n) => show({ key: n ? `${key}.${n}` : key, kind: "picture", shape, drawing: false, picture: one, said: "" }));
          // An agent that was stopped never tells how the step ended.
          const drawing = b.status === "running" && running;
          return show({ key, kind: "picture", shape, drawing, picture: null, said: drawing ? "" : failed || tr("Przerwano rysowanie obrazka.") });
        }
        const steps = quietSteps(b, key, view, root, tr);
        if (steps) return add(steps);
        const info = describeTool(b.name, b.input, tr);
        if (info.kind === "shell") return show({ key, kind: "command", command: info.target || b.name, status: b.status, output: b.output ?? "", ms: b.ms ?? 0 });
        if (info.kind !== "edit") return;
        if (b.changes?.length) b.changes.forEach((change, n) => file(change.path, change, b, `${key}.${n}`));
        else for (const [n, path] of (b.filePaths?.length ? b.filePaths : editedPaths(b.input)).entries()) file(path, null, b, `${key}.${n}`);
      }
    }
  });
  show(null);
  const files = nested || running ? [] : [...changedFiles(blocks).values()];
  // One file has its card right there.
  if (files.length > 1) parts.push({ key: "changes", kind: "changes", files });
  return parts;
}

export interface DiffRow {
  /** Number of the line before and after the change. */
  old: number | null;
  now: number | null;
  sign: " " | "+" | "-";
  text: string;
}

export function hunkRows({ old, new: now, lines }: Hunk): DiffRow[] {
  let a = old;
  let b = now;
  return lines.map((line) => {
    const sign = line[0] === "+" || line[0] === "-" ? line[0] : " ";
    return { sign, text: line.slice(1), old: sign === "+" ? null : a++, now: sign === "-" ? null : b++ };
  });
}

/** The first lines of a change, for its card, and whether there is more to see. */
export function previewRows(change: FileChange, max = 8): { rows: DiffRow[]; more: boolean } {
  const rows = change.hunks.length ? hunkRows(change.hunks[0]) : [];
  const from = Math.max(0, rows.findIndex((row) => row.sign !== " ") - 1);
  const left = rows.slice(from + max);
  return { rows: rows.slice(from, from + max), more: !!change.cut || change.hunks.length > 1 || left.some((row) => row.sign !== " ") };
}

/** Such a request gives a file from its first line to the last: what is in it now would be gone. */
export const writesWholeFile = (tool: string) => tool === "Write";

/**
 * Every line that a request would change in a file, for the card that asks; null when the request holds anything else, so
 * that nothing is ever left out of what the person sees. Null also when no line would show it, as when a file is emptied.
 */
export function askedChange(tool: string, summary: string): { path: string; rows: DiffRow[] } | null {
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(summary) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { file_path: path, old_string: was, new_string: now, content, ...rest } = input ?? {};
  if (typeof path !== "string" || !path) return null;
  const only = Object.entries(rest).every(([key, value]) => key === "replace_all" && value === false);
  const lines = (text: string, sign: DiffRow["sign"]) => (text === "" ? [] : text.split("\n").map((line): DiffRow => ({ old: null, now: null, sign, text: line })));
  if (!only) return null;
  if (tool === "Write" && typeof content === "string" && was === undefined && now === undefined) return content === "" ? null : { path, rows: lines(content, "+") };
  if (tool !== "Edit" || typeof was !== "string" || typeof now !== "string" || content !== undefined) return null;
  if (was === now) return null;
  const [a, b] = [lines(was, "-"), lines(now, "+")];
  let head = 0;
  while (head < a.length && head < b.length && a[head].text === b[head].text) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail].text === b[b.length - 1 - tail].text) tail++;
  const same = (rows: DiffRow[]) => rows.map((row): DiffRow => ({ ...row, sign: " " }));
  return { path, rows: [...same(a.slice(0, head)), ...a.slice(head, a.length - tail), ...b.slice(head, b.length - tail), ...same(a.slice(a.length - tail))] };
}

/** "3,1 s", "45 s", "2 min 5 s"; nothing for a moment. */
export function lasted(ms: number, lang: string): string {
  if (ms < 100) return "";
  if (ms < 9_950) return `${(ms / 1000).toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : [`${Math.floor(s / 60)} min`, s % 60 ? `${s % 60} s` : ""].filter(Boolean).join(" ");
}
