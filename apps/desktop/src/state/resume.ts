import { useNavigate } from "@tanstack/react-router";
import type { HistorySession } from "@desk2/protocol";
import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import { showLoose, showVoice } from "@/lib/keptChats";
import { SCREEN_ROUTE } from "@/lib/nav";
import { isVoiceConversation } from "@/lib/screenLive";
import { pastChat, resumeModel } from "@/lib/sessionHistory";
import { tileChatOptions, type TileView } from "@/lib/tileChat";
import { sessionsHere } from "@/peer/sessionsHere";
import { useChatsCore } from "./chats";
import { useDesk } from "./deskContext";

/** Goes back to a conversation from the history: where it is open already, or in a new tile. A loose one goes to Rozmowy, one held by voice to Głos. */
export function useResumeSession(): (session: HistorySession, view: TileView) => Promise<void> {
  const navigate = useNavigate();
  const { store, kept } = useChatsCore();
  const { layout, agents, sessions, hiddenSessions, openProjectSession, restoreSessionTiles, setActiveSlug } = useDesk();

  const showTile = async (slug: string, view: TileView) => {
    if (hiddenSessions.some((s) => s.slug === slug)) await restoreSessionTiles([slug]);
    else setActiveSlug(slug);
    sessionTileViews.set(slug, view);
    sessionsHere();
    await navigate({ to: SCREEN_ROUTE.sesje });
  };
  const showChat = async (id: string) => {
    const meta = store.get(id)?.meta;
    const voice = !!meta && isVoiceConversation(meta);
    (voice ? showVoice : showLoose)(id);
    await navigate({ to: voice ? SCREEN_ROUTE.glos : SCREEN_ROUTE.rozmowa });
  };

  return async (session, view) => {
    const { id, path, agent, account, title } = session;
    const thread = store.getSnapshot().find((t) => !t.meta.mirror && t.chat.sessionId === id)?.meta;
    const chat = thread ?? kept.find(id);
    if (chat && !chat.tile && kept.open(chat.id)) return showChat(chat.id);
    if (chat?.tile && [...sessions, ...hiddenSessions].some((s) => s.slug === chat.tile)) return showTile(chat.tile, "chat");
    if (session.tile) return showTile(session.tile, "term");
    // An agent this window has no chat of may hold it: Desk would refuse to open it a second time.
    const holder = await api.conversationTile(id);
    if (holder) return showTile(holder, "chat");

    const loose = path === await api.chatDir();
    if (view === "term" && !loose && !session.gone) {
      const slug = await openProjectSession(path, agent, { view, account, resume: id });
      return slug ? showTile(slug, view) : undefined;
    }
    const { turns, usage } = pastChat(await api.sessionTranscript(agent, account, id), session);
    // The transcript knows neither the name a chat had in Desk nor how hard its agent was told to think.
    const before = kept.before(id, agent);
    const manual = chat?.tile && layout?.titles?.[chat.tile];
    const name = manual || before?.title || title;
    const titleSource = manual ? "manual" as const : before?.titleSource;
    const past = { title: name, titleSource, sessionId: id, turns, usage, ...(before?.choice ?? resumeModel(session)) };
    // No tile can open in a folder that was removed. `GoneFolderBar` says so and offers the project instead.
    if (loose || session.gone) {
      const perm = layout?.permDefault === "yolo" ? "yolo" : "ask";
      const made = store.create({ cwd: path, projectPath: null, projectName: "", perm, account, ...past, ...(session.voice && { voice: true }) });
      kept.continuePast(made);
      return showChat(made);
    }
    const slug = await openProjectSession(path, agent, { view: "chat", account });
    if (!slug) return;
    // Only now: a chat whose tile is not there yet is closed.
    kept.continuePast(store.create({ ...tileChatOptions({ slug, path, agent, account }, layout, agents), ...past }));
    return showTile(slug, "chat");
  };
}
