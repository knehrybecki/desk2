import type { PhoneBackground, PhoneBackgroundTask } from "@desk2/protocol";
import { backgroundApi, backgroundPlaces, canStop, isBehind, NOBODY, type BackgroundTask } from "@/lib/background";
import { sessionTileViews } from "@/lib/chatUi";
import { cloudApi, isCloudActive } from "@/lib/cloud";
import type { PhoneParts } from "./bridge";

// Even task.name can be the first 60 characters of a command. Take only a whole,
// simple executable name. Never fall back to a description, folder or output.
function program(command: string): string | null {
  const first = command.trim().replace(/^cd\s+[^\s;&|]+\s*&&\s*/, "").split(/\s/, 1)[0];
  return /^(?:[\w.+-]*\/)*[\w][\w.+-]{0,39}$/.test(first) ? first.slice(first.lastIndexOf("/") + 1) : null;
}

// Process row ids (p:1, p:2, …) repeat on every computer and on restart.
// Only this window can resolve a handle, and only while the same task is still open.
const stoppable = (task: BackgroundTask) => canStop(task) && task.unsure === false && task.process === task.id.startsWith("p:");
const identity = (chat: string, task: BackgroundTask) => JSON.stringify([chat, task.id, task.since, task.process, stoppable(task)]);

export class BackgroundForPhone {
  private tokens = new Map<string, string>();

  async list({ desk, store }: PhoneParts): Promise<PhoneBackground> {
    const [views, clouds] = await Promise.all([backgroundApi.view(), cloudApi.runs().catch(() => null)]);
    const { sessions, hiddenSessions, layout, restoring } = desk();
    const tiles = [...sessions, ...hiddenSessions].map((s) => ({
      ...s, view: s.orphan ? "chat" as const : sessionTileViews.peek(s.slug, s.agent, layout ?? {}),
    }));
    const places = backgroundPlaces(views, tiles, store.getSnapshot().map((t) => t.meta), clouds?.filter(isCloudActive));
    const complete = !restoring && !!clouds && views.some((v) => v.chatId === NOBODY && v.seen)
      && !places.some((p) => p.blind || p.lost.length);
    const slugs = new Set(tiles.map((s) => s.slug));
    const next = new Map<string, string>();
    const tasks: PhoneBackgroundTask[] = [];
    // Keep the original chat id. A desktop place can merge several views of one session.
    for (const { chatId, tasks: rows } of views) {
      const slug = chatId.replace(/^(seschat|tile):/, "");
      for (const task of rows) {
        const { stage } = task;
        if (!isBehind(task) || (stage !== "running" && stage !== "stopping" && stage !== "refused")) continue;
        const key = identity(chatId, task);
        const token = this.tokens.get(key) ?? crypto.randomUUID().replaceAll("-", "");
        next.set(key, token);
        tasks.push({
          token, program: program(task.command), session: slugs.has(slug) ? slug : null,
          kind: task.kind, since: task.since, stage, canStop: stoppable(task),
        });
      }
    }
    this.tokens = next;
    return { complete, tasks };
  }

  async stop(token: string) {
    for (const { chatId, tasks } of await backgroundApi.view()) {
      const task = tasks.find((t) => this.tokens.get(identity(chatId, t)) === token);
      if (!task || !isBehind(task) || !stoppable(task)) continue;
      this.tokens.delete(identity(chatId, task));
      await backgroundApi.stop(chatId, [task.id]);
      return {};
    }
    throw new Error("stale");
  }
}
