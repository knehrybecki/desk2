import type { AccountUsage, AgentInfo } from "@desk2/protocol";

export interface AvailableAgentPick {
  agent: "claude" | "codex" | "gemini";
  model: string | null;
  accountId: string | null;
  label: string;
  usedPercent: number;
}

const RATE_LIMIT_RE =
  /(?:rate[\s-]?limit|usage[\s-]?limit|quota|credit|out of|resets?\s+\d|limit.*wyczerpan|429|too many requests|hit your limit)/i;

export function isRateLimitError(message: string): boolean {
  return RATE_LIMIT_RE.test(message);
}

function maxUsed(u: AccountUsage): number {
  if (!u.windows.length) return 25;
  return Math.max(...u.windows.map((w) => (Number.isFinite(w.usedPercent) ? w.usedPercent : 0)));
}

/**
 * Picks the best installed CLI agent + account with free token quota (< 95% used).
 * Respects `preferredAgent` when it still has free quota; otherwise automatically skips
 * exhausted accounts (e.g. Claude #1 at 100% -> picks Claude #2, Codex GPT-6.2-Sol, or Gemini).
 */
export function selectBestAvailableAgent(
  usage: readonly AccountUsage[],
  agents: readonly Pick<AgentInfo, "id" | "installed">[],
  excludeKeys: ReadonlySet<string> = new Set(),
  preferredAgent?: "claude" | "codex" | "gemini" | null,
): AvailableAgentPick {
  const installed = new Set(
    agents
      .filter((a) => a.installed)
      .map((a) => a.id),
  );
  const isInstalled = (id: "claude" | "codex" | "gemini") =>
    installed.size === 0 || installed.has(id);

  const candidates: AvailableAgentPick[] = [];

  for (const row of usage) {
    const ag = row.agent;
    if (ag !== "claude" && ag !== "codex" && ag !== "gemini") continue;
    if (!isInstalled(ag)) continue;
    const used = maxUsed(row);
    const key = `${ag}:${row.accountId}`;
    if (excludeKeys.has(key)) continue;
    const isCodex = ag === "codex";
    const hasWindows = row.windows.length > 0;
    const freeSuffix = hasWindows ? ` (${Math.max(0, 100 - used)}%)` : "";
    candidates.push({
      agent: ag,
      model: isCodex ? "gpt-6.2-sol" : null,
      accountId: row.accountId || null,
      label: isCodex
        ? `Codex${freeSuffix}`
        : ag === "claude"
          ? `Claude${row.accountId && row.accountId !== "claude-default" ? ` · ${row.accountId}` : ""}${freeSuffix}`
          : `Gemini${freeSuffix}`,
      usedPercent: used,
    });
  }

  // Ensure installed providers without reported usage rows are also selectable.
  const fallbacks: AvailableAgentPick[] = [
    { agent: "codex", model: "gpt-6.2-sol", accountId: null, label: "Codex", usedPercent: 20 },
    { agent: "claude", model: null, accountId: null, label: "Claude", usedPercent: 25 },
    { agent: "gemini", model: null, accountId: null, label: "Gemini", usedPercent: 30 },
  ];
  for (const fb of fallbacks) {
    const key = `${fb.agent}:${fb.accountId ?? ""}`;
    if (
      isInstalled(fb.agent) &&
      !excludeKeys.has(key) &&
      !candidates.some((c) => c.agent === fb.agent)
    ) {
      candidates.push(fb);
    }
  }

  if (candidates.length === 0) {
    return { agent: "codex", model: "gpt-6.2-sol", accountId: null, label: "Codex", usedPercent: 0 };
  }

  // Prefer accounts with free quota (< 95% used).
  const withQuota = candidates.filter((c) => c.usedPercent < 95);
  const pool = withQuota.length > 0 ? withQuota : candidates;
  if (preferredAgent) {
    const preferred = pool
      .filter((c) => c.agent === preferredAgent)
      .sort((a, b) => a.usedPercent - b.usedPercent);
    if (preferred.length > 0) return preferred[0];
  }
  pool.sort((a, b) => a.usedPercent - b.usedPercent);
  return pool[0];
}
