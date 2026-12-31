import type { AgentInfo, Layout, SessionInfo } from "@desk2/protocol";
import type { SesHelper, SessionThreadOverride } from "@/routes/sessionsModel";
import { brandAvatarId } from "./chatChoices";
import { sessionTileViews } from "./chatUi";
import { subagentCards } from "./chatModel";
import type { Thread, ThreadMeta } from "./chatStore";
import { modelTitle, pricedModel } from "./modelPrice";
import { supportsTileChat, threadEffort, threadModel, tileChatId, tileChatOptions } from "./tileChat";

const KEPT_PREFIX = "desk2.loose.";

/** The agents of the newest answer: while it is written, and after it those still at work. */
function helpersOf(t: Thread): SesHelper[] {
  const last = t.chat.turns.findLast((turn) => turn.role === "agent");
  if (last?.role !== "agent") return [];
  return subagentCards(last.blocks)
    .filter((card) => t.chat.busy || card.status === "running")
    .map((card) => ({ id: card.id, name: card.agent, task: card.task, status: card.status }));
}

function safeStorage(): Pick<Storage, "getItem"> | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

type StoredMeta = Partial<Pick<
  ThreadMeta,
  "title" | "modelIdx" | "effort" | "selectedModel" | "autoModel" | "autoDecision" | "managerMode" | "account" | "tileAgent" | "routeReason" | "acpModel"
>>;

/** Whose mark a chat has. Antigravity runs as the agent "gemini", so the name of the agent alone is not enough. */
export function threadBrand(meta: Pick<ThreadMeta, "selectedModel" | "autoModel" | "autoDecision">, agent: string, agyInstalled: boolean): string {
  if (meta.autoModel && !meta.autoDecision) return "auto";
  return brandAvatarId(agent, meta.selectedModel?.program ?? (agent === "gemini" && agyInstalled ? "agy" : undefined));
}

export const hasAntigravity = (agents: readonly Pick<AgentInfo, "id" | "installed" | "command">[]) => agents.some((a) => a.installed && (a.id === "antigravity" || a.command === "agy"));

function overrideFromMeta(
  meta: StoredMeta,
  agyInstalled: boolean,
  live?: Thread,
): SessionThreadOverride {
  const normalized: Pick<ThreadMeta, "tileAgent" | "modelIdx" | "acpModel" | "selectedModel" | "autoModel" | "effort"> = {
    tileAgent: meta.tileAgent,
    modelIdx: meta.modelIdx ?? 0,
    acpModel: meta.acpModel,
    selectedModel: meta.selectedModel,
    autoModel: meta.autoModel,
    effort: meta.effort ?? 2,
  };
  const m = threadModel(normalized);
  const resolvedBrand = threadBrand(meta, m.agent, agyInstalled);
  const activeName = live
    ? (live.chat.models.find((cm) => cm.id === live.chat.currentModel)?.name
      ?? (live.chat.currentModel ? modelTitle(live.chat.currentModel) : undefined))
    : undefined;
  const selectedName = meta.selectedModel?.name ? modelTitle(meta.selectedModel.name) : undefined;
  const baseModelLabel = meta.autoModel
    ? (meta.autoDecision ? `Auto · ${activeName || m.name}` : "Auto")
    : (selectedName ?? activeName ?? m.name);
  const lastAgent = live ? live.chat.turns.findLast((t) => t.role === "agent") : undefined;
  const lastBlock = lastAgent?.role === "agent" ? lastAgent.blocks.at(-1) : undefined;
  return {
    brandAvatar: resolvedBrand,
    modelLabel: meta.managerMode ? `${baseModelLabel} · Kierownik` : baseModelLabel,
    priced: live ? (pricedModel(live) ?? undefined) : undefined,
    effort: threadEffort(normalized),
    why: meta.routeReason,
    title: meta.title || undefined,
    accountId: meta.account,
    ...(live ? {
      busy: live.chat.busy,
      thinking: live.chat.busy && (!lastBlock || lastBlock.kind === "thinking"),
      busySince: live.chat.busy ? lastAgent?.at : undefined,
      waiting: !!live.chat.pending,
      failed: !live.chat.busy && !!live.chat.error,
      helpers: helpersOf(live),
    } : {}),
    manager: !!meta.managerMode,
  };
}

export interface UnopenedTileContext {
  sessions: readonly { slug: string; path: string; agent: string; account?: string | null; view?: SessionInfo["view"] }[];
  layout: Layout | null;
  flows?: ReadonlyMap<string, unknown>;
  storage?: Pick<Storage, "getItem"> | null;
}

/**
 * What the chats of the tiles say about their sessions in the list, by slug.
 * When `unopened` is supplied, tile chats that have not been mounted yet after a restart still keep
 * their saved model/title (or their default chat model) instead of falling back to "Claude Code #N".
 */
export function sessionOverrides(
  threads: readonly Thread[],
  agents: readonly AgentInfo[],
  unopened?: UnopenedTileContext,
): Map<string, SessionThreadOverride> {
  const agyInstalled = hasAntigravity(agents);
  const map = new Map<string, SessionThreadOverride>();
  for (const t of threads) {
    if (!t.meta.tile || t.meta.mirror) continue;
    map.set(t.meta.tile, overrideFromMeta(t.meta, agyInstalled, t));
  }
  if (!unopened) return map;

  const storage = unopened.storage !== undefined ? unopened.storage : safeStorage();
  const agentList = [...agents];
  for (const s of unopened.sessions) {
    if (map.has(s.slug)) continue;
    let storedMeta: StoredMeta | null = null;
    try {
      const raw = storage?.getItem(KEPT_PREFIX + tileChatId(s.slug));
      if (raw) {
        const parsed = JSON.parse(raw) as { meta?: StoredMeta } | null;
        if (parsed?.meta && typeof parsed.meta === "object") storedMeta = parsed.meta;
      }
    } catch {
      /* ignore corrupt storage */
    }
    if (storedMeta) {
      map.set(s.slug, overrideFromMeta(storedMeta, agyInstalled));
      continue;
    }
    if (
      unopened.layout &&
      supportsTileChat(s.agent) &&
      s.view !== "term" &&
      sessionTileViews.peek(s.slug, s.agent, unopened.layout, unopened.flows?.has(s.slug) ?? false) === "chat"
    ) {
      const defaults = tileChatOptions({ ...s, account: s.account ?? undefined }, unopened.layout, agentList);
      map.set(s.slug, overrideFromMeta({
        modelIdx: defaults.modelIdx,
        selectedModel: defaults.selectedModel,
        account: defaults.account,
        effort: 2,
      }, agyInstalled));
    }
  }
  return map;
}
