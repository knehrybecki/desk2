import type { Bot } from "@desk2/protocol";
import { formatBotModelBadge } from "@/routes/automationsModel";
import { api } from "./api";
import { buildBotSystemContext } from "./botMemory";
import { buildTeamTurnPrompt, loadTeamMessages, resolveMentionedBots, saveTeamMessages, type TeamMessage } from "./botTeam";
import { botThreadSettings, type BotWorld } from "./botThread";
import type { ChatStore } from "./chatStore";

interface PendingReply { messageId: string; threadId: string; beforeCount: number }

/** Who answers: the mentioned bots, else those picked by hand, else the first three. */
export function teamTargets(text: string, bots: readonly Bot[], picked: readonly string[] = []): Bot[] {
  const mentioned = resolveMentionedBots(text, bots).targets;
  if (mentioned.length) return mentioned;
  const chosen = bots.filter((b) => picked.includes(b.id));
  return chosen.length ? chosen : bots.slice(0, 3);
}

/** The channel where one message goes to several bots. One for the whole app: its screen and the phone show the same. */
export class TeamChannel {
  private messages: TeamMessage[] = loadTeamMessages();
  private pending: PendingReply[] = [];
  private launching = false;
  private listeners = new Set<() => void>();

  constructor(private store: ChatStore) {}

  /** Starts following the bots' answers. Returns the way to stop. */
  connect(): () => void {
    return this.store.subscribe(this.onStore);
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  list = (): TeamMessage[] => this.messages;
  busy = (): boolean => this.launching || this.pending.length > 0;

  clear() {
    if (!this.busy()) this.set([]);
  }

  /** False while the bots still answer the last message. */
  async send(text: string, targets: readonly Bot[], world: BotWorld): Promise<boolean> {
    if (!text.trim() || !targets.length || this.busy()) return false;
    this.launching = true;
    const now = Date.now();
    const history = this.messages;
    const answers: TeamMessage[] = targets.map((bot, i) => ({
      id: `tm-b-${now}-${i}-${bot.id}`, role: "bot", botId: bot.id, botName: bot.name, botAvatar: bot.avatar || "bot-blob-yellow",
      modelBadge: formatBotModelBadge(bot, world.catalog, world.geminiProgram), text: "", createdAt: now + i + 1, status: "running",
    }));
    this.set([...history, { id: `tm-u-${now}`, role: "user", text: text.trim(), createdAt: now, status: "done" }, ...answers]);
    const launched = await Promise.all(targets.map(async (bot, i): Promise<PendingReply[]> => {
      try {
        const threadId = await this.thread(bot, world);
        const beforeCount = this.store.get(threadId)?.chat.turns.length ?? 0;
        const others = targets.filter((b) => b.id !== bot.id).map((b) => b.name);
        void this.store.send(threadId, buildTeamTurnPrompt({ bot, history, userText: text.trim(), otherTargetNames: others }));
        return [{ messageId: answers[i].id, threadId, beforeCount }];
      } catch (e) {
        this.set(this.messages.map((m) => (m.id === answers[i].id ? { ...m, status: "error", text: String(e), error: String(e) } : m)));
        return [];
      }
    }));
    this.pending = launched.flat();
    this.launching = false;
    this.onStore();
    this.publish();
    return true;
  }

  /** The message that this bot answers now. */
  replyOf = (threadId: string): string | null => this.pending.find((p) => p.threadId === threadId)?.messageId ?? null;

  /** The bot goes on with its answer after an update. */
  goOn(threadId: string, messageId: string) {
    if (!this.messages.some((m) => m.id === messageId)) return;
    this.pending = [...this.pending, { messageId, threadId, beforeCount: this.store.get(threadId)?.chat.turns.length ?? 0 }];
    this.set(this.messages.map((m) => (m.id === messageId ? { ...m, status: "running" } : m)));
  }

  interrupt() {
    for (const { threadId } of this.pending) void this.store.interrupt(threadId);
  }

  private async thread(bot: Bot, world: BotWorld): Promise<string> {
    const id = `bot-team:${bot.id}`;
    const [memory, workspace] = await Promise.all([
      api.automationsMemory(bot.id).catch(() => ""),
      api.automationsWorkspace(bot.id).catch(() => ""),
    ]);
    const { projectPath, projectName, ...settings } = botThreadSettings(bot, workspace, world);
    const botContext = buildBotSystemContext({ bot, memory, workspaceDir: settings.cwd, teammates: world.bots });
    if (this.store.get(id)) await this.store.configure(id, { ...settings, botContext });
    else this.store.create({ ...settings, id, title: `${bot.name} (Zespół)`, projectPath, projectName, botContext, mirror: false });
    return id;
  }

  /** Live text and the end of each answer, from the bots' own threads. */
  private onStore = () => {
    if (!this.pending.length) return;
    const done = new Set<string>();
    let changed = false;
    const next = this.messages.map((m): TeamMessage => {
      const job = this.pending.find((p) => p.messageId === m.id);
      if (!job) return m;
      const chat = this.store.get(job.threadId)?.chat;
      const turn = chat?.turns.slice(job.beforeCount).findLast((t) => t.role === "agent");
      const text = turn?.role === "agent" ? turn.blocks.map((b) => (b.kind === "text" ? b.text : "")).join("") : "";
      // A bot removed in the middle of its answer has no thread any more.
      const error = (turn?.role === "agent" && turn.error) || chat?.error || undefined;
      const finished = !chat || (!chat.busy && (!!turn || !!error));
      if (finished) done.add(m.id);
      const status = finished ? (error && !text ? "error" : "done") : "running";
      const shown = text || error || m.text;
      if (shown === m.text && status === m.status && error === m.error) return m;
      changed = true;
      return { ...m, text: shown, status, error };
    });
    this.pending = this.pending.filter((p) => !done.has(p.messageId));
    if (changed) this.set(next);
    else if (done.size) this.publish();
  };

  private set(messages: TeamMessage[]) {
    this.messages = messages;
    saveTeamMessages(messages);
    this.publish();
  }

  private publish() {
    this.listeners.forEach((l) => l());
  }
}
