import type { ContextPart, ContextReport } from "@desk2/protocol";
import type { Lang } from "@/i18n";
import type { ChatUsage } from "./chatModel";

/** The parts Claude tells, in Desk's words. Two ids with one name are one row; an unknown id keeps the CLI's name. */
const NAMES: Record<string, string> = {
  messages: "Rozmowa",
  system_prompt: "Instrukcje systemowe",
  system_tools: "Narzędzia systemowe",
  system_tools_deferred: "Narzędzia systemowe",
  mcp_tools: "Narzędzia MCP",
  mcp_tools_deferred: "Narzędzia MCP",
  mcp_instructions: "Instrukcje serwerów MCP",
  skills: "Skille",
  memory_files: "Pliki pamięci i agenci",
  custom_agents: "Pliki pamięci i agenci",
  autocompact_buffer: "Zapas na streszczenie",
  free_space: "Wolne",
};
const shade = (percent: number) => `color-mix(in oklab, var(--fg) ${percent}%, var(--elevated))`;
/** The conversation is the only coloured part; the rest are greys, the largest the strongest. */
const USED = [62, 50, 40, 32, 25].map(shade);

export interface ContextRow { name: string; tokens: string; pct: string; width: string; color: string }
export interface ContextView {
  /** "65,2 tys. / 400 tys. (16%)" */
  head: string;
  rows: ContextRow[];
  /** What the agent loads only when it needs it. */
  later: { name: string; tokens: string }[];
}

/** "65,2 tys.", "1,2 mln", "830"; in English "65.2k". `even`: always with a digit after the comma, for a column. */
export function tokenCount(n: number, lang: Lang, even = false): string {
  const [size, unit] = n >= 999_950 ? [1_000_000, { pl: " mln", en: "M" }] : [1_000, { pl: " tys.", en: "k" }];
  if (n < 1_000) return String(Math.round(n));
  return (n / size).toLocaleString(lang, { minimumFractionDigits: even ? 1 : 0, maximumFractionDigits: 1 }) + unit[lang];
}

/** "0.017" from the agent as "$0,017". */
export function costText(usd: string, lang: Lang): string {
  const n = Number(usd);
  return "$" + (Number.isFinite(n) ? n.toLocaleString(lang, { minimumFractionDigits: 2, maximumFractionDigits: 3 }) : usd);
}

const percent = (share: number, lang: Lang) => {
  const say = (n: number) => n.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
  return share > 0 && share < 0.1 ? "<" + say(0.1) : say(share);
};

/** The same picture from the numbers that come with every answer: how much is used, not by what. */
export function reportOf(usage: ChatUsage): ContextReport {
  const used = usage.contextUsed ?? usage.inputTokens;
  const limit = usage.contextLimit ?? 0;
  const part = (id: string, tokens: number, kind: ContextPart["kind"]): ContextPart => ({ id, name: id, tokens, kind });
  return { used, limit, live: true, parts: [part("messages", used, "used"), part("free_space", Math.max(0, limit - used), "free")] };
}

export function contextView({ used, limit, parts }: ContextReport, tr: (text: string) => string, lang: Lang): ContextView {
  const named = (kinds: ContextPart["kind"][]) => {
    const rows = new Map<string, number>();
    for (const p of parts) {
      if (!kinds.includes(p.kind) || !p.tokens) continue;
      const name = NAMES[p.id] ?? p.name;
      rows.set(name, (rows.get(name) ?? 0) + p.tokens);
    }
    return [...rows];
  };
  const mine = (name: string) => Number(name === NAMES.messages);
  const share = (tokens: number) => (limit ? Math.min(100, (tokens / limit) * 100) : 0);
  const row = (color: string) => ([name, tokens]: [string, number]): ContextRow => ({
    name: tr(name), tokens: tokenCount(tokens, lang, true), pct: limit ? percent(share(tokens), lang) : "", width: `${share(tokens)}%`, color,
  });
  let grey = 0;
  return {
    head: tokenCount(used, lang) + (limit ? ` / ${tokenCount(limit, lang)} (${Math.round(share(used))}%)` : ""),
    rows: [
      ...named(["used"]).sort(([a, n], [b, m]) => mine(b) - mine(a) || m - n)
        .map((part) => row(mine(part[0]) ? "var(--accent)" : USED[Math.min(grey++, USED.length - 1)])(part)),
      ...named(["buffer"]).map(row(shade(16))),
      ...named(["free"]).map(row("var(--elevated-2)")),
    ],
    later: named(["deferred"]).sort(([, n], [, m]) => m - n).map(([name, tokens]) => ({ name: tr(name), tokens: tokenCount(tokens, lang, true) })),
  };
}
