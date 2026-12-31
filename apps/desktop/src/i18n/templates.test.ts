import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { decodeEntities, parseTemplate, type DcNode } from "@/dc/parse";
import { TRANSLATED_ATTRS } from "@/dc/render";
import { cloudEn } from "./cloud";
import { peerEn } from "./peer";
import { screensEn } from "./screens.en";
import { tplEn } from "./tpl.en";
import { tplPl } from "./tpl.pl";

const loadRaw = (patterns: string[]) =>
  Object.fromEntries(
    globSync(patterns, { cwd: import.meta.dirname })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => !f.includes(".test."))
      .map((f) => [f, readFileSync(resolve(import.meta.dirname, f), "utf8")]),
  );

const templates = loadRaw(["../components/chat/chat.tpl.html", "../routes/dc/*.tpl.html"]);
const sources = loadRaw([
  "../components/chat/AnswerParts.tsx",
  "../components/chat/WorkThread.tsx",
  "../components/chat/ChangesPane.tsx",
  "../components/chat/DiffLines.tsx",
  "../components/chat/RichMarkdown.tsx",
  "../components/chat/chat.logic.ts",
  "../components/bots/*.tsx",
  "../routes/*.ts",
  "../routes/*.tsx",
  "../routes/dc/*.logic.ts",
  "../lib/answerParts.ts",
  "../lib/composerLight.ts",
  "../lib/chatModel.ts",
  "../lib/notices.ts",
  "../components/notices/*.tsx",
  "../state/notices.tsx",
  "../peer/*.tsx",
  "../peer/peerWords.ts",
]);
const known = new Set<string>([...Object.values(tplPl), ...Object.keys(screensEn), ...Object.keys(cloudEn), ...Object.keys(peerEn)]);
/** Not words of a language, or the same in both: they need no translation. */
const SAME = new Set([
  // Names, terms and units
  "ACP", "API_KEY", "Actions", "Alias", "Android", "· Android", "App", "Auto", "Auto · {{availableCount}}", "Beta", "Branch:", "Browser", "CLI", "CPU", "ChatGPT Dot", "ChatGPT Dot · sync",
  "ChatGPT OAuth", "Claude", "Claude Code", "Codex", "Commit", "Desk", "Desk Relay E2E", "Docker", "Dropdown", "E-mail", "Effort", "Finder", "GitHub Actions", "GitHub ↗", "HEAD", "Host",
  "Host / IP", "Info", "LAN", "Pixel 10", "ProxyJump", "RAM", "Read", "Relay E2E", "SKILL.md", "SSH", "TCP", "Session", "Stage", "Stage hunk", "Standalone", "Stop", "Tag", "Terminal", "Terminal SSH",
  "Terminal {{pane.name}}", "Transport", "Unstage", "desk", "docker compose", "docker compose · {path}", "iOS", "· iOS", "iPhone 17 Pro", "known_hosts", "known_hosts: {n}", "min", "offline",
  "ok", "servers.json", "shell", "ssh", "staged", "{{online}} online", "{wake}, …", "1 host", "git switch · {{branchMenuFrame}}", "git switch · {{frame.branch}}",
  // Keys
  "Ctrl+`", "Esc", "Tab", "⌥⌘Space",
  // Sample content of the previews, paths and commands
  "Adam", "Explain login", "M src/auth.ts", "Opus ⌄", "Opus · ~/projects/acme-web", "acme-crm", "adam@example.test", "api-prod", "auth.ts", "(src/auth.ts)", "bastion", "codex · wt/oauth-fix",
  "deploy", "localhost:5173", "nginx", "pmset disablesleep", "pnpm test auth", "src/oauth.ts", "wt/oauth-fix", "~/.claude", "~/.claude/projects", "~/.ssh/id_ed25519", "~/acme-crm",
  "/etc/sudoers.d/desk-pmset", "/login", "/srv/app", "└ Read 84 lines", "◉ Read", "✓ oauth.callback.test.ts", "✓ oauth.session.test.ts", "* main", "## main...origin/main",
  "$ git branch", "$ git diff --stat", "$ git status -sb", "$ pnpm test oauth",
"2-digit", "normal", "Cron:", "SOUL.md", "MEMORY.md", "rozmowa/CLAUDE.md", "/webhook", "src/**/*.ts", "high / max"]);

/** The phrases of a template as the renderer hands them to the translator. */
function phrases(nodes: DcNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.t === "text") out.push(decodeEntities(n.s).replace(/[ \t\r\n]+/g, " ").trim());
    else {
      if (n.t === "el") for (const [name, value] of Object.entries(n.attrs)) if (TRANSLATED_ATTRS.has(name)) out.push(decodeEntities(value));
      phrases(n.kids, out);
    }
  }
  return out;
}

/** The texts written right in the calls `tr("…")`; what a condition compares with or a key of another list is not one. */
const literals = (code: string) =>
  [...code.matchAll(/\btr\(((?:[^()"]|"(?:[^"\\]|\\.)*"|\([^()]*\))*)\)/g)].flatMap(([, args]) =>
    [...args.matchAll(/(===? |!== |Pl\[)?("(?:[^"\\]|\\.)*")/g)].flatMap(([, compared, text]) => (compared ? [] : [JSON.parse(text) as string])));

it("has an English text for every Polish phrase of the screens", () => {
  const missing = Object.entries(templates).flatMap(([file, html]) =>
    [...new Set(phrases(parseTemplate(html)))].filter((p) => /\p{L}{3}/u.test(p.replace(/\{\{.*?\}\}/g, "")) && !known.has(p) && !SAME.has(p)).map((p) => `${file.split("/").pop()}: ${p}`),
  );
  expect(missing).toEqual([]);
});

it("has an English text for every phrase in the code of the chat", () => {
  const missing = Object.entries(sources).flatMap(([file, code]) => [...new Set(literals(code))].filter((p) => p && !known.has(p) && !SAME.has(p)).map((p) => `${file.split("/").pop()}: ${p}`));
  expect(missing).toEqual([]);
});

it("keeps the placeholders of a phrase in both languages", () => {
  const holes = (text: string) => (text.match(/\{\{?[\w.]+\}?\}/g) ?? []).sort().join(" ");
  const en = tplEn as Record<string, string>;
  expect(Object.entries(tplPl as Record<string, string>).filter(([key, text]) => key in en && holes(text) !== holes(en[key])).map(([key]) => key)).toEqual([]);
  expect(Object.entries(screensEn).filter(([pl, text]) => holes(pl) !== holes(text)).map(([pl]) => pl)).toEqual([]);
  expect(Object.entries(peerEn).filter(([pl, text]) => holes(pl) !== holes(text)).map(([pl]) => pl)).toEqual([]);
  expect(Object.entries(cloudEn).filter(([pl, text]) => holes(pl) !== holes(text)).map(([pl]) => pl)).toEqual([]);
});
