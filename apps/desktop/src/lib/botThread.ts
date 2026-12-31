import type { QueryClient } from "@tanstack/react-query";
import type { Bot, BotSpec, ChatPermission, Project } from "@desk2/protocol";
import { baseName, resolveBotThreadModel, specOf } from "@/routes/automationsModel";
import { api } from "./api";
import { appendBotMemoryBullet, buildBotSystemContext, parseBotMemoryCommand } from "./botMemory";
import { applyRoutineRequest, routineNote, routineRequest, type RoutineResult } from "./botRoutines";
import type { Catalog } from "./chatChoices";
import {
  activeHistoryBackend,
  ChatHistoryWriter,
  clearHistoryWindow,
  corruptPathFromError,
  getHistoryWindow,
  INITIAL_DISK_WINDOW,
  LOAD_MORE_DISK_WINDOW,
  readLocalIndex,
  registerHistoryFlusher,
  registerOlderLoader,
  removeLocalIndex,
  setHistoryWindow,
  upsertLocalIndex,
  type ChatHistoryBackend,
  type ChatHistoryIndexEntry,
  type StoredConversation,
} from "./chatHistory";
import type { Turn } from "./chatModel";
import type { ChatChange, ChatStore, SessionOwner, ThreadMeta } from "./chatStore";
import { keepRoom } from "./keepRoom";
import { keptTurns, reopened } from "./keptChats";
import { asksOnly, isGenericAcp, threadModel } from "./tileChat";

// The one conversation of each bot (`bot:<id>`), the same on the Boty screen and on the phone.

export const botThreadId = (botId: string) => `bot:${botId}`;
export const BOT_STORAGE_PREFIX = "desk2.bot.chat.";
const storageKey = (botId: string) => `${BOT_STORAGE_PREFIX}${botId}`;

/** What a bot's chat needs to know about this computer. */
export interface BotWorld {
  bots: readonly Bot[];
  projects: readonly Project[];
  catalog?: Catalog;
  geminiProgram?: string;
}

/**
 * The settings of a chat from the bot's own. `workspace`: the bot's private folder. While that is not known, `cwd` is
 * empty and there is no chat yet: a bot never works in the folder of Rozmowy.
 */
export function botThreadSettings(bot: BotSpec, workspace: string, { catalog, geminiProgram, projects }: BotWorld) {
  const project = projects.find((p) => p.path === bot.projectPath);
  return {
    ...resolveBotThreadModel(bot, catalog, geminiProgram),
    cwd: bot.projectPath || workspace,
    projectPath: bot.projectPath || null,
    projectName: project?.name ?? (bot.projectPath ? baseName(bot.projectPath) : ""),
    autoFailover: bot.autoFailover ?? true,
    account: bot.accountId || undefined,
    perm: bot.permissions.mode,
  };
}

interface SavedBotChat {
  sessionId: string | null;
  turns: Turn[];
  owner?: SessionOwner;
  cwd?: string;
  carryOver?: boolean;
  moveFrom?: { from: string | undefined };
  hasDiskHistory?: boolean;
}

function savedChat(botId: string): SavedBotChat {
  let legacy: SavedBotChat | null = null;
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(botId)) || "null") as {
      sessionId?: unknown; turns?: unknown; owner?: SessionOwner; cwd?: unknown; carryOver?: unknown; moveFrom?: { from?: string };
    } | null;
    if (raw) {
      legacy = {
        sessionId: typeof raw.sessionId === "string" && raw.sessionId ? raw.sessionId : null,
        turns: Array.isArray(raw.turns) ? raw.turns as Turn[] : [],
        owner: typeof raw.owner?.agent === "string" ? raw.owner : undefined,
        cwd: typeof raw.cwd === "string" && raw.cwd ? raw.cwd : undefined,
        carryOver: raw.carryOver === true,
        moveFrom: raw.moveFrom && typeof raw.moveFrom === "object" ? { from: typeof raw.moveFrom.from === "string" ? raw.moveFrom.from : undefined } : undefined,
      };
    }
  } catch { /* ignore */ }
  try {
    const indexed = readLocalIndex(localStorage).get(botThreadId(botId));
    if (indexed) {
      return {
        sessionId: indexed.sessionId ?? legacy?.sessionId ?? null,
        turns: legacy?.turns ?? [],
        owner: indexed.owner ?? legacy?.owner,
        cwd: indexed.cwd ?? legacy?.cwd,
        carryOver: indexed.carryOver ?? legacy?.carryOver,
        moveFrom: indexed.moveFrom ?? legacy?.moveFrom,
        hasDiskHistory: indexed.turnCount > 0 || !!indexed.sessionId,
      };
    }
  } catch { /* ignore */ }
  return legacy ?? { sessionId: null, turns: [] };
}

const botHydrating = new Map<string, Promise<void>>();
const botRecovering = new Map<string, Promise<void>>();
const botRecoveredSession = new Map<string, string>();
const botLoadedFromDisk = new Set<string>();
const botDeferredWrite = new Set<string>();

/** Awaits initial disk hydration and transcript recovery for a bot chat (used by the phone bridge). */
export async function ensureBotLoaded(botId: string): Promise<void> {
  const id = botThreadId(botId);
  const pending = botHydrating.get(id);
  if (pending) await pending;
  const recovering = botRecovering.get(id);
  if (recovering) await recovering;
}

/** Triggers one-time transcript recovery for an already-open bot chat once legacy migration writes it to disk. */
export function ingestMigratedBot(
  store: ChatStore,
  entry: ChatHistoryIndexEntry,
  history: ChatHistoryBackend | null = activeHistoryBackend(),
): void {
  if (entry.kind !== "bot" || !history || !store.get(entry.id)) return;
  if (!entry.recoveredComplete && !botHydrating.has(entry.id)) {
    void recoverBotIfNeeded(store, entry.id, history, {
      owner: entry.owner,
      sessionId: entry.sessionId,
      knownRecoveredComplete: entry.recoveredComplete,
    });
  }
}

/** Deletes a bot's persisted conversation file and index entry. */
export function deleteBotHistory(botId: string, history: ChatHistoryBackend | null = activeHistoryBackend()): void {
  const id = botThreadId(botId);
  botHydrating.delete(id);
  botRecovering.delete(id);
  botRecoveredSession.delete(id);
  botLoadedFromDisk.delete(id);
  botDeferredWrite.delete(id);
  clearHistoryWindow(id);
  try {
    localStorage.removeItem(storageKey(botId));
    removeLocalIndex(localStorage, id);
  } catch { /* ignore */ }
  void history?.delete(id).catch(() => {});
}

async function loadOlderBotTurns(store: ChatStore, id: string, history: ChatHistoryBackend): Promise<number> {
  const inflight = botHydrating.get(id);
  if (inflight) await inflight;
  const prefix = getHistoryWindow(id).diskPrefix;
  const expectedClear = store.clearCount?.(id) ?? 0;
  if (prefix > 0) {
    setHistoryWindow(id, { loading: true });
    try {
      const page = await history.read(id, { limit: LOAD_MORE_DISK_WINDOW, before: prefix });
      if (!page || !store.get(id) || (store.clearCount?.(id) ?? 0) !== expectedClear) return 0;
      const older = reopened(id, page.turns).turns;
      setHistoryWindow(id, {
        diskPrefix: page.startOffset,
        hasMoreTranscript: page.hasMoreInTranscript,
        loading: false,
      });
      if (older.length) store.prependTurns?.(id, older);
      return older.length;
    } catch {
      setHistoryWindow(id, { loading: false });
      return 0;
    }
  }
  const win = getHistoryWindow(id);
  const thread = store.get(id);
  const sessionId = thread?.chat.sessionId;
  if (!win.hasMoreTranscript || !sessionId || !history.recover) return 0;
  setHistoryWindow(id, { loading: true });
  try {
    const owner = store.sessionOwner?.(id);
    const agent = owner?.program === "agy" ? "agy" : owner?.agent ?? (thread.meta.autoModel ? "auto" : threadModel(thread.meta).agent);
    const res = await history.recover({
      id,
      agent,
      account: owner?.account ?? thread.meta.account ?? null,
      cwd: thread.meta.cwd || null,
      sessionId,
      olderChunk: true,
      limit: LOAD_MORE_DISK_WINDOW,
    });
    if (!res || !store.get(id) || (store.clearCount?.(id) ?? 0) !== expectedClear) return 0;
    setHistoryWindow(id, {
      diskPrefix: res.startOffset,
      hasMoreTranscript: res.hasMoreInTranscript,
      loading: false,
    });
    if (res.prependedTurns.length) {
      const older = reopened(id, res.prependedTurns).turns;
      store.prependTurns?.(id, older);
      return older.length;
    }
    return 0;
  } catch {
    setHistoryWindow(id, { loading: false });
    return 0;
  }
}

/** What the history keeps of a bot's settings: the rest comes from the bot itself. */
const botMeta = ({ title, createdAt, cwd }: ThreadMeta): Record<string, unknown> => ({ title, createdAt, cwd });

async function handleCorruptBotRead(
  store: ChatStore,
  id: string,
  history: ChatHistoryBackend,
  corruptPath: string,
  expectedClear: number,
  pageOwner?: SessionOwner,
  pageSessionId?: string | null,
): Promise<void> {
  const cur = store.get(id);
  if (!cur || (store.clearCount?.(id) ?? 0) !== expectedClear) return;
  const sessionId = pageSessionId ?? cur.chat.sessionId ?? null;
  let noticePath = corruptPath;
  if (sessionId && history.recover) {
    const owner = pageOwner ?? store.sessionOwner?.(id);
    const agent = owner?.program === "agy" ? "agy" : owner?.agent ?? (cur.meta.autoModel ? "auto" : threadModel(cur.meta).agent);
    const res = await history.recover({
      id,
      agent,
      account: owner?.account ?? cur.meta.account ?? null,
      cwd: cur.meta.cwd || null,
      sessionId,
      olderChunk: false,
      limit: INITIAL_DISK_WINDOW,
      repairCorrupt: true,
      meta: botMeta(cur.meta),
    }).catch(() => null);
    if (!store.get(id) || (store.clearCount?.(id) ?? 0) !== expectedClear) return;
    if (res && res.foundTranscript && (res.addedTotal > 0 || res.prependedTurns.length > 0)) {
      if (res.quarantinedPath) noticePath = res.quarantinedPath;
      botRecoveredSession.set(id, sessionId);
      registerOlderLoader(id, () => loadOlderBotTurns(store, id, history));
      if (res.prependedTurns.length) {
        store.prependTurns?.(id, reopened(id, res.prependedTurns).turns);
      }
      setHistoryWindow(id, {
        diskPrefix: res.startOffset,
        hasMoreTranscript: res.hasMoreInTranscript,
        loading: false,
        corruptNotice: { recovered: true, path: noticePath },
      });
      return;
    }
  }
  setHistoryWindow(id, {
    loading: false,
    corruptNotice: { recovered: false, path: noticePath },
  });
}

function recoverBotIfNeeded(
  store: ChatStore,
  id: string,
  history: ChatHistoryBackend,
  opts?: { owner?: SessionOwner; sessionId?: string | null; knownRecoveredComplete?: boolean; knownStartOffset?: number },
): Promise<void> {
  if (!history.recover) return Promise.resolve();
  const existing = botRecovering.get(id);
  if (existing) return existing;
  const cur = store.get(id);
  if (!cur) return Promise.resolve();
  const sessionId = opts?.sessionId ?? cur.chat.sessionId ?? null;
  if (!sessionId || opts?.knownRecoveredComplete) return Promise.resolve();
  const prefix = opts?.knownStartOffset ?? getHistoryWindow(id).diskPrefix;
  if (prefix > 0 || botRecoveredSession.get(id) === sessionId) return Promise.resolve();
  const expectedClear = store.clearCount?.(id) ?? 0;
  const owner = opts?.owner ?? store.sessionOwner?.(id);
  const agent = owner?.program === "agy" ? "agy" : owner?.agent ?? (cur.meta.autoModel ? "auto" : threadModel(cur.meta).agent);
  let job: Promise<void> | undefined;
  job = (async () => {
    try {
      const res = await history.recover!({
        id,
        agent,
        account: owner?.account ?? cur.meta.account ?? null,
        cwd: cur.meta.cwd || null,
        sessionId,
        olderChunk: false,
        limit: INITIAL_DISK_WINDOW,
        meta: botMeta(cur.meta),
      }).catch(() => null);
      if (!res || !store.get(id) || (store.clearCount?.(id) ?? 0) !== expectedClear) return;
      botRecoveredSession.set(id, sessionId);
      registerOlderLoader(id, () => loadOlderBotTurns(store, id, history));
      setHistoryWindow(id, {
        diskPrefix: res.startOffset,
        hasMoreTranscript: res.hasMoreInTranscript,
        loading: false,
      });
      if (res.prependedTurns.length) {
        store.prependTurns?.(id, reopened(id, res.prependedTurns).turns);
      }
    } finally {
      if (botRecovering.get(id) === job) botRecovering.delete(id);
    }
  })();
  botRecovering.set(id, job);
  return job;
}

function hydrateBotFromDisk(store: ChatStore, id: string, history: ChatHistoryBackend): Promise<void> {
  const existing = botHydrating.get(id);
  if (existing) return existing;
  const expectedClear = store.clearCount?.(id) ?? 0;
  let job: Promise<void> | undefined;
  job = (async () => {
    try {
      const page = await history.read(id, { limit: INITIAL_DISK_WINDOW });
      if (!store.get(id) || (store.clearCount?.(id) ?? 0) !== expectedClear) return;
      botLoadedFromDisk.add(id);
      if (page) {
        if (page.corruptPath) {
          if (page.turns.length) {
            store.prependTurns?.(id, reopened(id, page.turns).turns);
          }
          await handleCorruptBotRead(store, id, history, page.corruptPath, expectedClear, page.owner, page.sessionId);
          return;
        }
        setHistoryWindow(id, {
          diskPrefix: page.startOffset,
          hasMoreTranscript: page.hasMoreInTranscript,
          loading: false,
        });
        registerOlderLoader(id, () => loadOlderBotTurns(store, id, history));
        if (page.turns.length) {
          store.prependTurns?.(id, reopened(id, page.turns).turns);
        }
        await recoverBotIfNeeded(store, id, history, {
          owner: page.owner,
          sessionId: page.sessionId,
          knownRecoveredComplete: page.recoveredComplete,
          knownStartOffset: page.startOffset,
        });
      }
    } catch (err) {
      const corruptPath = corruptPathFromError(err);
      if (corruptPath !== null && store.get(id) && (store.clearCount?.(id) ?? 0) === expectedClear) {
        botLoadedFromDisk.add(id);
        await handleCorruptBotRead(store, id, history, corruptPath, expectedClear);
      }
    } finally {
      if (botHydrating.get(id) === job) botHydrating.delete(id);
    }
  })();
  botHydrating.set(id, job);
  return job;
}

/** When a bot's settings change while its chat is not open yet, mark its saved record for silent carryover if needed. */
export function markSavedBotSwitched(
  botId: string,
  next: { cwd?: string; owner?: SessionOwner },
  history: ChatHistoryBackend | null = activeHistoryBackend(),
): void {
  try {
    const saved = savedChat(botId);
    if (!saved.turns.length && !saved.hasDiskHistory) return;
    const sameFolder = !saved.cwd || !next.cwd || saved.cwd === next.cwd;
    const sameAgent = !saved.owner || !next.owner || (
      saved.owner.agent === next.owner.agent
      && (saved.owner.program || saved.owner.agent) === (next.owner.program || next.owner.agent)
      && (saved.owner.account || `${saved.owner.agent}-default`) === (next.owner.account || `${next.owner.agent}-default`)
    );
    if (sameFolder && sameAgent) return;
    const id = botThreadId(botId);
    if (history) {
      const cwd = next.cwd ?? saved.cwd;
      void history.patchMeta(id, { sessionId: null, cwd, carryOver: true, owner: null }).then((entry) => {
        if (entry) upsertLocalIndex(localStorage, entry);
      }).catch(() => {});
      const idx = readLocalIndex(localStorage).get(id);
      if (idx) {
        upsertLocalIndex(localStorage, { ...idx, sessionId: null, cwd, carryOver: true, owner: undefined, updatedAt: Date.now() });
      }
    }
    if (localStorage.getItem(storageKey(botId))) {
      keepRoom(localStorage, storageKey(botId), JSON.stringify({
        sessionId: null,
        cwd: next.cwd ?? saved.cwd,
        carryOver: true,
        turns: saved.turns,
      }));
    }
  } catch { /* ignore storage errors */ }
}

/** Puts the bot's chat in the store, where it was left. False while no folder for it is known. */
export function openBotThread(
  store: ChatStore,
  bot: Bot,
  botContext: string,
  workspace: string,
  world: BotWorld,
  history: ChatHistoryBackend | null = activeHistoryBackend(),
): boolean {
  const id = botThreadId(bot.id);
  if (store.get(id)) return true;
  const settings = { ...botThreadSettings(bot, workspace, world), id, title: bot.name, botContext };
  if (!settings.cwd) return false;
  const { sessionId, turns, owner, cwd: savedCwd, carryOver, moveFrom, hasDiskHistory } = savedChat(bot.id);
  if (turns.length || hasDiskHistory) {
    const folderChanged = Boolean(savedCwd && settings.cwd && savedCwd !== settings.cwd);
    const seedOpts = carryOver || folderChanged || moveFrom
      ? { ...(carryOver || folderChanged ? { carryOver: true } : {}), ...(!folderChanged && moveFrom ? { moveFrom } : {}) }
      : undefined;
    // A limit may have moved the chat to another agent: the bot's own one cannot resume that session.
    store.seed(
      { ...settings, started: false, createdAt: Date.now(), tile: null, mirror: false, disabledMcp: [] },
      { ...reopened(id, turns), sessionId: folderChanged ? null : sessionId },
      folderChanged ? undefined : owner,
      seedOpts,
    );
    if (history) void hydrateBotFromDisk(store, id, history);
  } else {
    store.create({ ...settings, sessionId: sessionId ?? undefined, mirror: false });
    if (history) void hydrateBotFromDisk(store, id, history);
  }
  return true;
}

function mergeLegacyBotTurns(botId: string, liveTurns: Turn[]): Turn[] {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(botId)) || "null") as { turns?: unknown } | null;
    if (!raw || !Array.isArray(raw.turns) || !raw.turns.length) return liveTurns;
    const legacy = keptTurns(raw.turns as Turn[]);
    const liveIds = new Set(liveTurns.map((t) => t.id).filter(Boolean));
    const missing = legacy.filter((t) => !t.id || !liveIds.has(t.id));
    return missing.length ? [...missing, ...liveTurns] : liveTurns;
  } catch {
    return liveTurns;
  }
}

function buildBotRecord(store: ChatStore, meta: ThreadMeta, turns: Turn[], sessionId: string | null): StoredConversation {
  const carryOver = store.needsCarryOver(meta.id);
  const pendingMove = store.pendingMove(meta.id);
  const owner = store.sessionOwner(meta.id);
  const botId = meta.id.startsWith("bot:") ? meta.id.slice(4) : "";
  const merged = botId ? mergeLegacyBotTurns(botId, keptTurns(turns)) : keptTurns(turns);
  return {
    version: 1,
    id: meta.id,
    kind: "bot",
    meta: botMeta(meta),
    sessionId,
    usage: null,
    turns: merged,
    ...(owner && { owner }),
    ...(carryOver && { carryOver: true }),
    ...(pendingMove && { moveFrom: pendingMove }),
    cwd: meta.cwd,
    updatedAt: Date.now(),
  };
}

/** Keeps the bots' chats across a restart, whoever writes in them. Returns the way to stop. */
export function keepBotThreads(
  store: ChatStore,
  history: ChatHistoryBackend | null = activeHistoryBackend(),
): () => void {
  const written = new Map<string, string>();
  const clearSeen = new Map<string, number>();
  const writer = history ? new ChatHistoryWriter(history) : null;
  const save = () => {
    for (const { meta, chat } of store.getSnapshot()) {
      if (!meta.id.startsWith("bot:")) continue;
      const id = meta.id;
      const curClear = store.clearCount?.(id) ?? 0;
      const wasCleared = curClear !== (clearSeen.get(id) ?? 0);
      if (wasCleared) {
        clearSeen.set(id, curClear);
        writer?.cancel(id);
        botHydrating.delete(id);
        botRecovering.delete(id);
        botRecoveredSession.delete(id);
        botDeferredWrite.delete(id);
        botLoadedFromDisk.add(id);
        clearHistoryWindow(id);
        written.delete(id);
        try {
          localStorage.removeItem(storageKey(id.slice(4)));
          removeLocalIndex(localStorage, id);
        } catch { /* ignore */ }
        void history?.delete(id).catch(() => {});
      }
      const carryOver = store.needsCarryOver(id);
      const pendingMove = store.pendingMove(id);
      // Streamed text changes the turns many times a second: written when a message is added or an answer ends.
      const mark = `${chat.sessionId}:${chat.turns.length}:${chat.turns[0]?.id}:${chat.busy}:${carryOver ? 1 : 0}:${pendingMove ? `1:${pendingMove.from ?? ""}` : "0"}:${meta.cwd}`;
      if (written.get(id) === mark) continue;
      if (history) {
        if (!chat.turns.length && botHydrating.has(id)) continue;
        written.set(id, mark);
        if (!chat.turns.length && !chat.sessionId) continue;
        const record = buildBotRecord(store, meta, chat.turns, chat.sessionId);
        const prefix = getHistoryWindow(id).diskPrefix;
        const at = record.turns.at(-1)?.at ?? meta.createdAt;
        try {
          upsertLocalIndex(localStorage, {
            id,
            kind: "bot",
            meta: record.meta,
            sessionId: record.sessionId,
            usage: null,
            at,
            turnCount: prefix + record.turns.length,
            firstTurnAt: record.turns[0]?.at,
            owner: record.owner,
            carryOver: record.carryOver,
            moveFrom: record.moveFrom,
            cwd: record.cwd,
            byteSize: 0,
            updatedAt: record.updatedAt,
          });
        } catch { /* ignore */ }
        if (botHydrating.has(id)) {
          botDeferredWrite.add(id);
          void botHydrating.get(id)?.then(() => {
            if (!botDeferredWrite.delete(id)) return;
            const latest = store.get(id);
            if (!latest || !latest.chat.turns.length || store.clearCount(id) !== curClear) return;
            writer!.schedule(id, () => {
              const cur = store.get(id);
              if (!cur || !cur.chat.turns.length) return null;
              const rec = buildBotRecord(store, cur.meta, cur.chat.turns, cur.chat.sessionId);
              return { record: rec, keepPrefix: getHistoryWindow(id).diskPrefix, baseFirstTurnId: rec.turns[0]?.id };
            });
          });
          continue;
        }
        writer!.schedule(
          id,
          () => {
            const cur = store.get(id);
            if (!cur || (!cur.chat.turns.length && !cur.chat.sessionId)) return null;
            const rec = buildBotRecord(store, cur.meta, cur.chat.turns, cur.chat.sessionId);
            return { record: rec, keepPrefix: getHistoryWindow(id).diskPrefix, baseFirstTurnId: rec.turns[0]?.id };
          },
          (entry) => {
            try {
              upsertLocalIndex(localStorage, entry);
              localStorage.removeItem(storageKey(id.slice(4)));
            } catch { /* ignore */ }
          },
        );
        continue;
      }
      written.set(id, mark);
      try {
        keepRoom(localStorage, storageKey(id.slice(4)), JSON.stringify({
          sessionId: chat.sessionId,
          owner: store.sessionOwner(id),
          cwd: meta.cwd,
          ...(carryOver && { carryOver: true }),
          ...(pendingMove && { moveFrom: pendingMove }),
          turns: keptTurns(chat.turns),
        }));
      } catch { /* no storage: the agent still has its own transcript */ }
    }
  };
  save();
  const offFlusher = writer
    ? registerHistoryFlusher(async () => {
        for (const { meta, chat } of store.getSnapshot()) {
          if (!meta.id.startsWith("bot:") || !chat.busy || !chat.turns.length || botHydrating.has(meta.id)) continue;
          writer.schedule(meta.id, () => {
            const cur = store.get(meta.id);
            if (!cur || !cur.chat.turns.length) return null;
            const rec = buildBotRecord(store, cur.meta, cur.chat.turns, cur.chat.sessionId);
            return { record: rec, keepPrefix: getHistoryWindow(meta.id).diskPrefix, baseFirstTurnId: rec.turns[0]?.id };
          });
        }
        await writer.flush();
      })
    : () => {};
  const off = store.subscribe(save);
  return () => {
    offFlusher();
    writer?.dispose();
    off();
  };
}

// What a bot may do is one setting, kept with the bot. Its runs start with that, so its chat must show and use the same.

const botOfThread = (threadId: string) => /^bot(?:-team)?:(.+)$/.exec(threadId)?.[1];

/** Changes a chat. The permission chosen in the chat of a bot is saved in the bot; when that fails, the chat keeps the old one. */
export async function configureChat(store: ChatStore, qc: QueryClient, id: string, patch: ChatChange): Promise<boolean> {
  const botId = botOfThread(id);
  const before = store.get(id)?.meta.perm;
  const done = await store.configure(id, patch);
  // Together with another agent it is only what that agent can do, and nobody chose it for the bot.
  if (!done || !botId || !before || !patch.perm || Object.keys(patch).length > 1) return done;
  try {
    const bot = (await api.automationsList()).find((b) => b.id === botId);
    if (!bot) throw new Error("Tego bota już nie ma.");
    if (bot.permissions.mode !== patch.perm) {
      await api.automationsUpdate(botId, { ...specOf(bot), permissions: { ...bot.permissions, mode: patch.perm } });
      await qc.invalidateQueries({ queryKey: ["automations"] });
    }
  } catch (e) {
    await store.configure(id, { perm: before });
    throw e;
  }
  return true;
}

/** The permission that this chat must have now; none when its agent has only one. */
function botPermission(meta: ThreadMeta, bots: readonly Bot[]): ChatPermission | undefined {
  const mode = bots.find((b) => b.id === botOfThread(meta.id))?.permissions.mode;
  const { agent } = threadModel(meta);
  if (!mode || asksOnly(agent, meta.selectedModel?.program)) return undefined;
  // Such an agent has no mode that only reads: the strictest one it has.
  return mode === "read" && isGenericAcp(agent) ? "ask" : mode;
}

/** The chats of the bots follow what changed in the bots, whoever changed it and whichever screen is open. Returns the way to stop. */
export function followBots(store: ChatStore, qc: QueryClient): () => void {
  let stopped = false;
  let last = 0;
  let off: (() => void) | undefined;
  const follow = async () => {
    const turn = ++last;
    void qc.invalidateQueries({ queryKey: ["automations"] });
    if (!store.getSnapshot().some((t) => botOfThread(t.meta.id))) return;
    const bots = await api.automationsList().catch(() => null);
    if (!bots || stopped || turn !== last) return;
    for (const { meta } of store.getSnapshot()) {
      const perm = botPermission(meta, bots);
      if (perm && perm !== meta.perm) void store.configure(meta.id, { perm });
    }
  };
  void api.onAutomationsChanged(() => void follow()).then((fn) => (stopped ? fn() : (off = fn)));
  return () => { stopped = true; off?.(); };
}

/** For a chat that goes on after a restart: its bot may have got other permissions meanwhile. */
export async function withBotPermission(meta: ThreadMeta): Promise<ThreadMeta> {
  if (!botOfThread(meta.id)) return meta;
  const perm = botPermission(meta, await api.automationsList().catch(() => []));
  return perm ? { ...meta, perm } : meta;
}

export async function saveRoutines(qc: QueryClient, bot: Bot, result: RoutineResult): Promise<void> {
  if (!result.patch) return;
  await api.automationsUpdate(bot.id, { ...specOf(bot), ...result.patch });
  await qc.invalidateQueries({ queryKey: ["automations"] });
}

export async function saveBotMemory(qc: QueryClient, botId: string, memory: string): Promise<void> {
  await api.automationsSaveMemory(botId, memory);
  qc.setQueryData(["automation-memory", botId], memory);
}

/** What Desk did itself about a message: a note for the agent and words for the person. */
export interface BotMessageResult { note: string; toast: string; routines: boolean }

/** Desk manages the bot's routines and MEMORY.md natively; the agent only receives a hidden confirmation note. */
export function manageByMessage(qc: QueryClient, bot: Bot, memory: () => Promise<string>, text: string, tr: (text: string) => string): Promise<BotMessageResult> | null {
  const request = routineRequest(text);
  if (request) {
    const result = applyRoutineRequest(bot, request);
    return saveRoutines(qc, bot, result).then(() => {
      const message = { added: tr("Dodano rutynę · {label}"), changed: tr("Zmieniono rutynę · {label}"), removed: tr("Usunięto rutynę."), paused: tr("Wstrzymano rutyny bota."), which: "", talk: "" }[result.kind];
      const label = result.previous ? `${result.previous} → ${result.label}` : result.label;
      return { note: routineNote(result), toast: result.patch ? message.replace("{label}", label) : "", routines: !!result.patch };
    }).catch((e) => ({
      note: `[Desk: nie udało się zapisać rutyny (${String(e)}). Powiedz o tym właścicielowi. Nie twórz własnej pętli ani crona.]`,
      toast: String(e), routines: false,
    }));
  }
  const fact = parseBotMemoryCommand(text);
  if (!fact) return null;
  return memory().then(async (before) => {
    const { next, added } = appendBotMemoryBullet(before, fact);
    if (added) await saveBotMemory(qc, bot.id, next);
    return {
      note: `[Desk: zapisano ten fakt w trwałej pamięci bota MEMORY.md („${fact}”). Będzie dostępny w kolejnych rozmowach i rutynach. Potwierdź krótko właścicielowi.]`,
      toast: added ? tr("Zapisano w pamięci bota (MEMORY.md).") : "", routines: false,
    };
  }).catch((e) => ({ note: `[Desk: nie udało się zapisać pamięci (${String(e)}).]`, toast: String(e), routines: false }));
}

/** The chat of a bot, ready for a message although its screen was never opened. */
export async function readyBotThread(store: ChatStore, bot: Bot, world: BotWorld): Promise<string> {
  const [memory, workspace] = await Promise.all([
    api.automationsMemory(bot.id).catch(() => ""),
    bot.projectPath ? "" : api.automationsWorkspace(bot.id).catch(() => ""),
  ]);
  const botContext = buildBotSystemContext({ bot, memory, workspaceDir: bot.projectPath || workspace, teammates: world.bots });
  const id = botThreadId(bot.id);
  if (!openBotThread(store, bot, botContext, workspace, world)) throw new Error("Bot nie ma folderu do pracy.");
  await store.configure(id, { botContext, autoFailover: bot.autoFailover ?? true });
  return id;
}
