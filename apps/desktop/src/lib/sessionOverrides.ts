import type { AgentInfo } from "@desk2/protocol";
import type { SesHelper, SessionThreadOverride } from "@/routes/sessionsModel";
import { brandAvatarId } from "./chatChoices";
import { subagentCards } from "./chatModel";
import type { Thread } from "./chatStore";
import { threadEffort, threadModel } from "./tileChat";

/** The agents of the newest answer: while it is written, and after it those still at work. */
function helpersOf(t: Thread): SesHelper[] {
  const last = t.chat.turns.findLast((turn) => turn.role === "agent");
  if (last?.role !== "agent") return [];
  return subagentCards(last.blocks)
    .filter((card) => t.chat.busy || card.status === "running")
    .map((card) => ({ id: card.id, name: card.agent, task: card.task, status: card.status }));
}

/** What the chats of the tiles say about their sessions in the list, by slug. */
export function sessionOverrides(threads: readonly Thread[], agents: readonly AgentInfo[]): Map<string, SessionThreadOverride> {
  const agyInstalled = agents.some((a) => a.installed && (a.id === "antigravity" || a.command === "agy"));
  const map = new Map<string, SessionThreadOverride>();
  for (const t of threads) {
    if (!t.meta.tile || t.meta.mirror) continue;
    const m = threadModel(t.meta);
    const prog = t.meta.selectedModel?.program ?? (m.agent === "gemini" && agyInstalled ? "agy" : undefined);
    const resolvedBrand = t.meta.autoModel && !t.meta.autoDecision
      ? "auto"
      : brandAvatarId(m.agent, prog);
    const activeName = t.chat.models.find((cm) => cm.id === t.chat.currentModel)?.name ?? t.chat.currentModel;
    const baseModelLabel = t.meta.autoModel
      ? (t.meta.autoDecision ? `Auto · ${activeName || m.name}` : "Auto")
      : (t.meta.selectedModel?.name ?? activeName ?? m.name);
    map.set(t.meta.tile, {
      brandAvatar: resolvedBrand,
      modelLabel: t.meta.managerMode ? `${baseModelLabel} · Kierownik` : baseModelLabel,
      effort: threadEffort(t.meta),
      why: t.meta.routeReason,
      title: t.meta.title || undefined,
      accountId: t.meta.account,
      busy: t.chat.busy,
      waiting: !!t.chat.pending,
      failed: !t.chat.busy && !!t.chat.error,
      manager: !!t.meta.managerMode,
      helpers: helpersOf(t),
    });
  }
  return map;
}
