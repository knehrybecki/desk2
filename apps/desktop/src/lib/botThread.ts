import type { QueryClient } from "@tanstack/react-query";
import type { Bot, BotSpec, Project } from "@desk2/protocol";
import { baseName, resolveBotThreadModel, specOf } from "@/routes/automationsModel";
import { api } from "./api";
import { appendBotMemoryBullet, buildBotSystemContext, parseBotMemoryCommand } from "./botMemory";
import { applyRoutineRequest, routineNote, routineRequest, type RoutineResult } from "./botRoutines";
import type { Catalog } from "./chatChoices";
import type { Turn } from "./chatModel";
import type { ChatStore, SessionOwner } from "./chatStore";
import { keepRoom } from "./keepRoom";
import { keptTurns, reopened } from "./keptChats";

// The one conversation of each bot (`bot:<id>`), the same on the Boty screen and on the phone.

export const botThreadId = (botId: string) => `bot:${botId}`;
const storageKey = (botId: string) => `desk2.bot.chat.${botId}`;

/** What a bot's chat needs to know about this computer. */
export interface BotWorld {
  bots: readonly Bot[];
  projects: readonly Project[];
  catalog?: Catalog;
  geminiProgram?: string;
  cleanDir: string;
  home: string;
}

/** The settings of a chat from the bot's own. `workspace`: the bot's private folder. */
export function botThreadSettings(bot: BotSpec, workspace: string, { catalog, geminiProgram, projects, cleanDir, home }: BotWorld) {
  const project = projects.find((p) => p.path === bot.projectPath);
  return {
    ...resolveBotThreadModel(bot, catalog, geminiProgram),
    cwd: bot.projectPath || workspace || cleanDir || home,
    projectPath: bot.projectPath || null,
    projectName: project?.name ?? (bot.projectPath ? baseName(bot.projectPath) : ""),
    autoFailover: bot.autoFailover ?? true,
    account: bot.accountId || undefined,
    perm: bot.permissions.mode,
  };
}

function savedChat(botId: string): { sessionId: string | null; turns: Turn[]; owner?: SessionOwner } {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(botId)) || "null") as { sessionId?: unknown; turns?: unknown; owner?: SessionOwner } | null;
    return {
      sessionId: typeof raw?.sessionId === "string" && raw.sessionId ? raw.sessionId : null,
      turns: Array.isArray(raw?.turns) ? raw.turns as Turn[] : [],
      owner: typeof raw?.owner?.agent === "string" ? raw.owner : undefined,
    };
  } catch {
    return { sessionId: null, turns: [] };
  }
}

/** Puts the bot's chat in the store, where it was left. False while no folder for it is known. */
export function openBotThread(store: ChatStore, bot: Bot, botContext: string, workspace: string, world: BotWorld): boolean {
  const id = botThreadId(bot.id);
  if (store.get(id)) return true;
  const settings = { ...botThreadSettings(bot, workspace, world), id, title: bot.name, botContext };
  if (!settings.cwd) return false;
  const { sessionId, turns, owner } = savedChat(bot.id);
  if (turns.length) {
    // A limit may have moved the chat to another agent: the bot's own one cannot resume that session.
    store.seed({ ...settings, started: false, createdAt: Date.now(), tile: null, mirror: false, disabledMcp: [] }, { ...reopened(id, turns), sessionId }, owner);
  } else {
    store.create({ ...settings, sessionId: sessionId ?? undefined, mirror: false });
  }
  return true;
}

/** Keeps the bots' chats across a restart, whoever writes in them. Returns the way to stop. */
export function keepBotThreads(store: ChatStore): () => void {
  const written = new Map<string, string>();
  const save = () => {
    for (const { meta, chat } of store.getSnapshot()) {
      if (!meta.id.startsWith("bot:")) continue;
      // Streamed text changes the turns many times a second: written when a message is added or an answer ends.
      const mark = `${chat.sessionId}:${chat.turns.length}:${chat.turns[0]?.id}:${chat.busy}`;
      if (written.get(meta.id) === mark) continue;
      written.set(meta.id, mark);
      try {
        keepRoom(localStorage, storageKey(meta.id.slice(4)), JSON.stringify({ sessionId: chat.sessionId, owner: store.sessionOwner(meta.id), turns: keptTurns(chat.turns) }));
      } catch { /* no storage: the agent still has its own transcript */ }
    }
  };
  save();
  return store.subscribe(save);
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
