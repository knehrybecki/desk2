import { invoke } from "@tauri-apps/api/core";
import type { SessionInfo } from "@desk2/protocol";
import type { ThreadMeta } from "./chatStore";
import { threadModel } from "./tileChat";
import { fill } from "./work";

/** What src-tauri/src/chat/background.rs and shells/ know. */
export type BackgroundStage = "running" | "stopping" | "refused" | "done" | "error" | "stopped" | "owner" | "ended";
export interface BackgroundTask {
  id: string;
  name: string;
  /** Empty: a helper, or Desk did not see it start. */
  command: string;
  kind: "command" | "watch" | "helper" | "other";
  /** Unix ms. */
  since: number;
  until: number | null;
  stage: BackgroundStage;
  /** The answer waits for it: it does not work in the background, and wakes nobody up. */
  answer: boolean;
  /** Why it still works. */
  reason: string | null;
  /** The agent has read that the person stopped it. */
  told: boolean;
  /** Read from the processes, not told by the agent. */
  process: boolean;
  /** Desk cannot tell what it is or whose it is: it is only shown. `reason` is then its folder. */
  unsure: boolean;
  /** Nobody tells the agent that the person stopped it. */
  deaf: boolean;
}
export interface BackgroundView {
  chatId: string;
  tasks: BackgroundTask[];
  /** Names of commands that may still work, but Desk no longer hears of them. */
  lost: string[];
  /** Desk sees the processes of the agent, so an empty list means that nothing works. */
  seen: boolean;
}
/** Processes of which Desk cannot tell the session. The core gives this view only where it reads processes. */
export const NOBODY = "?";

export const BACKGROUND_KEY = ["background"];
export const backgroundApi = {
  view: async (): Promise<BackgroundView[]> => (await invoke<BackgroundView[] | undefined>("background_view")) ?? [],
  /** The chats whose agent must not be put to sleep. */
  busy: (): Promise<string[]> => invoke("background_busy"),
  /** The last lines, only for the screen. A task without them is missing. */
  lines: (chatId: string, ids: string[]): Promise<Record<string, string[]>> => invoke("background_lines", { chatId, ids }),
  stop: (chatId: string, ids: string[]): Promise<void> => invoke("background_stop", { chatId, ids }),
  forget: (chatId: string): Promise<void> => invoke("background_forget", { chatId }),
};

/** What will wake its agent when it ends. */
export type OpenTask = Pick<BackgroundTask, "id" | "name">;

/** By chat: what works there now. While Desk is locked the core says only in which chats, so the names are the last known. */
export function openTasks(source: Pick<typeof backgroundApi, "view" | "busy"> = backgroundApi): () => Promise<Map<string, OpenTask[]>> {
  let last = new Map<string, OpenTask[]>();
  return async () => {
    const views = await source.view().catch(() => null);
    const wakes = (task: BackgroundTask) => isOpen(task) && !task.answer && !task.process;
    last = views
      ? new Map(views.flatMap(({ chatId, tasks }) => (tasks.some(wakes) ? [[chatId, tasks.filter(wakes)]] : [])))
      : new Map((await source.busy()).map((id) => [id, last.get(id) ?? [{ id: "", name: "" }]]));
    return last;
  };
}

type Tr = (text: string) => string;

export const isOpen = (task: BackgroundTask) => task.stage === "running" || task.stage === "stopping" || task.stage === "refused";
/** What "Stop" can ask for. */
export const canStop = (task: BackgroundTask) => !task.unsure && (task.stage === "running" || task.stage === "refused");

/** A session or a conversation, and what Desk knows about its background. */
export interface BackgroundPlace {
  /** The chat in Desk; the slug of a session whose agent Desk does not follow. */
  id: string;
  slug: string | null;
  agent: string | null;
  tasks: BackgroundTask[];
  lost: string[];
  /** An agent works here and Desk does not see what it leaves in the background. */
  blind: "cloud" | "agent" | null;
  /** The session is closed, or was never known. */
  closed: boolean;
}

/** `view`: what the tile shows. The terminal behind a chat runs all the time, so the core cannot tell. */
type Tile = Pick<SessionInfo, "slug" | "agent" | "view" | "title">;
type Chat = Pick<ThreadMeta, "id" | "tile" | "mirror" | "started" | "tileAgent" | "modelIdx" | "acpModel" | "selectedModel">;

const NOT_AGENTS = new Set(["shell", "run"]);

/** Everything there is to say, the sessions first in their order. Claude in a chat tells Desk about its background; of the
 *  others Desk sees the processes, on this computer and where it can read them. */
export function backgroundPlaces(views: BackgroundView[], tiles: Tile[], chats: Chat[], clouds: { slug: string; service: string }[] = []): BackgroundPlace[] {
  const left = new Map(views.map((view) => [view.chatId, view]));
  // The process of a chat is its agent. In a terminal Desk has to find it first.
  const reads = left.has(NOBODY);
  const seen = new Set(views.filter((view) => view.seen).map((view) => view.chatId));
  const take = (ids: string[]) => {
    const found = ids.flatMap((id) => left.get(id) ?? []);
    ids.forEach((id) => left.delete(id));
    return { id: found[0]?.chatId ?? ids[0], tasks: found.flatMap((view) => view.tasks), lost: found.flatMap((view) => view.lost) };
  };
  const places: BackgroundPlace[] = [];
  const add = (place: BackgroundPlace) => { if (place.tasks.length || place.lost.length || place.blind) places.push(place); };
  const works = (chat: Chat) => !reads && !chat.mirror && chat.started && threadModel(chat).agent !== "claude";
  for (const tile of tiles) {
    const own = chats.filter((chat) => chat.tile === tile.slug);
    // Behind a chat the terminal counts once somebody has talked in it, which gives it a title.
    const terminal = !NOT_AGENTS.has(tile.agent) && !seen.has(tile.slug) && (tile.view !== "chat" || !!tile.title || own.some((chat) => chat.mirror));
    const agent = tile.view === "chat" && own[0] ? threadModel(own[0]).agent : tile.agent;
    add({ ...take([`seschat:${tile.slug}`, `tile:${tile.slug}`, tile.slug]), slug: tile.slug, agent, blind: terminal || own.some(works) ? "agent" : null, closed: false });
  }
  for (const { slug, service } of clouds) add({ id: slug, slug, agent: service, tasks: [], lost: [], blind: "cloud", closed: false });
  const known = new Set(tiles.map((tile) => tile.slug));
  for (const chat of chats) {
    if (chat.tile && known.has(chat.tile)) continue;
    add({ ...take([chat.id]), slug: null, agent: threadModel(chat).agent, blind: works(chat) ? "agent" : null, closed: false });
  }
  for (const id of [...left.keys()]) {
    const rest = take([id]);
    add({ ...rest, slug: null, agent: null, blind: null, closed: !rest.tasks.some((task) => isOpen(task) && !task.process) });
  }
  return places;
}

/** "?" and never 0 where Desk does not know. */
export function countText(places: Pick<BackgroundPlace, "tasks" | "lost" | "blind">[], tr: Tr): string {
  const known = places.reduce((n, place) => n + place.tasks.filter(isOpen).length, 0);
  const unsure = places.some((place) => place.blind || place.lost.length);
  return `${tr("W tle")}: ${known || !unsure ? known : "?"}`;
}

export const refused = (places: Pick<BackgroundPlace, "tasks">[]) => places.some((place) => place.tasks.some((task) => task.stage === "refused"));

/** "20 s", "12 min", "4 h 12 min"; `short`: "4 h". */
export function lastedText(ms: number, short = false): string {
  const secs = Math.max(1, Math.floor(ms / 1000));
  if (secs < 60) return `${secs} s`;
  const minutes = Math.floor(secs / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return short || !rest ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

export const clockText = (ms: number, lang: string) => new Date(ms).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });

export const kindText = ({ kind, answer, unsure }: Pick<BackgroundTask, "kind" | "answer" | "unsure">) =>
  unsure ? "Proces" : answer ? "Odpowiedź na to czeka" : kind === "helper" ? "Podagent" : kind === "watch" ? "Obserwuje" : kind === "command" ? "Polecenie w tle" : "Zadanie";

/** How it goes, below its name. Null: it simply works. */
export function stageText(task: BackgroundTask, tr: Tr): { text: string; bad: boolean } | null {
  switch (task.stage) {
    case "running": return task.unsure ? { text: tr("Desk nie ma pewności, co to jest, więc nie ma tu przycisku."), bad: false } : null;
    case "stopping": return { text: tr(task.process ? "Czekam, aż proces się skończy." : "Czekam, aż agent potwierdzi koniec."), bad: false };
    case "refused": return { text: `${tr("Nie udało się zatrzymać.")} ${task.reason ?? ""}`.trim(), bad: true };
    case "done": return { text: tr("Skończyło się samo"), bad: false };
    case "error": return { text: tr("Skończyło się błędem"), bad: true };
    case "stopped": return { text: tr("Zatrzymane"), bad: false };
    case "owner": return { text: `${tr("Zatrzymane przez Ciebie.")} ${tr(task.deaf ? "Powiedz o tym agentowi, bo sam się nie dowie." : task.told ? "Agent już o tym wie." : "Agent dowie się z następną wiadomością.")}`, bad: false };
    case "ended": return { text: tr("Skończyło się, wynik nieznany"), bad: false };
  }
}

/** One session in its header and in the work tree. */
export interface SessionBackground {
  text: string;
  /** For a screen reader. */
  label: string;
  tip: string;
  alert: boolean;
  open: boolean;
  toggle: (e: { currentTarget: EventTarget | null }) => void;
  /** The row under the session: only what works or was lost. */
  row: { text: string; names: string; time: string; tip: string; status: string; toggle: SessionBackground["toggle"] } | null;
}

export function sessionBackground(place: BackgroundPlace, now: number, tr: Tr, open: boolean, toggle: SessionBackground["toggle"]): SessionBackground {
  const text = countText([place], tr);
  const running = place.tasks.filter(isOpen);
  const alert = refused([place]);
  const names = [...running.map((task) => task.name), ...place.lost];
  const tip = [place.blind && tr("Desk nie widzi, co ten agent robi w tle."), ...names].filter(Boolean).join("\n");
  return {
    text, alert, open, toggle, tip,
    label: text.endsWith("?") ? tr("Desk nie wie, co działa w tle") : text,
    row: names.length === 0 ? null : {
      text, tip, toggle,
      names: alert ? tr("nie udało się zatrzymać") : names.length > 1 ? fill(tr("{name} i inne"), { name: names[0] }) : names[0],
      time: running[0] ? lastedText(now - running[0].since, true) : "",
      status: alert ? "error" : "",
    },
  };
}
