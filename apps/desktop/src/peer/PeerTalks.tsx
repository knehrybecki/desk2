import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { PeerBoard, PeerComputer } from "@desk2/protocol";
import { Monitor, MonitorOff, RefreshCw } from "lucide-react";
import "@/components/file-panel/panel.css";
import "@/components/notices/notices.css";
import { useSideList } from "@/components/SideListToggle";
import { useToast } from "@/components/ui/toast";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { toggleChanges, useChangesPane } from "@/lib/chatView";
import { keepDraft, readDraft } from "@/lib/composerDrafts";
import { useToday } from "@/lib/conversationList";
import { TRANSCRIPT_ROW } from "@/lib/keptChats";
import { withTimes } from "@/lib/talkRows";
import { Component, type RozmowaProps, type RzCard, type RzConversation, type RzSaved } from "@/routes/dc/rozmowa.logic";
import template from "@/routes/dc/rozmowa.tpl.html?raw";
import { DeskContext } from "@/state/deskContext";
import { PeerChatPane } from "./PeerChatPane";
import { cardsOf, closeCard, moveDraft, showCard, subscribeCards, takeDraft } from "./peerCards";
import { usePeerDesk } from "./peerDesk";
import { ClosedPanel, HostHead, State, TalkHere } from "./PeerParts";
import type { PeerLink } from "./peerLink";
import { usePeers, usePeerState, type Peers } from "./peers";
import { isTalk } from "./peerThreads";
import { faultText, fill } from "./peerWords";

type Talks = NonNullable<ReturnType<PeerLink["getSnapshot"]>["talks"]>;
interface Props { computer: PeerComputer; link: PeerLink }

const PREFIX = "talk:";
/** The screen knows a conversation by its own id, the other computer by the slug. */
const slugOf = (id: string) => PREFIX + id;
const idOf = (slug: string) => slug.slice(PREFIX.length);
const NO_SAVED: RzSaved[] = [];

/** Rozmowy of another computer: the same screen and chat as here, and only actions that go there. */
export function PeerTalks({ computer, link }: Props) {
  const tr = useTr();
  const { board, talks, link: stands } = usePeerState(link);
  useEffect(() => {
    link.list(true);
    return () => { link.list(false); link.watch([]); };
  }, [link]);
  if (board && talks) return <TalksScreen computer={computer} link={link} board={board} talks={talks} />;
  const lost = stands === "lost";
  return (
    <State icon={lost ? <MonitorOff size={28} aria-hidden="true" /> : <Monitor size={28} aria-hidden="true" />} title={fill(tr(lost ? "Brak połączenia z {name}" : "Wczytuję rozmowy z {name}"), { name: computer.name })}
      acts={<>{lost && <button type="button" className="btn-primary" onClick={() => link.retry()}><RefreshCw size={14} aria-hidden="true" /> {tr("Spróbuj ponownie")}</button>}<TalkHere /></>} />
  );
}

/** An answer that is on the screen is read, and the dot goes on both computers. */
function useSeen(link: PeerLink, slug: string, unread: boolean) {
  useEffect(() => {
    if (!unread) return;
    const look = () => { if (document.hasFocus()) void link.ask({ kind: "noticeSeen", chat: slug }).catch(() => {}); };
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [link, slug, unread]);
}

/** A conversation asked for from a notice or from the system. */
function useWanted(computer: string, wanted: Peers["wanted"]) {
  useEffect(() => {
    const slug = wanted.current;
    if (!slug || !isTalk(slug)) return;
    wanted.current = null;
    showCard(computer, slug);
  });
}

function TalksScreen({ computer, link, board, talks }: Props & { board: PeerBoard; talks: Talks }) {
  const tr = useTr();
  const toast = useToast();
  const { wanted } = usePeers();
  const online = usePeerState(link).link === "on";
  const { name } = computer;
  const only = fill(tr("Na razie tylko na {name}"), { name });
  const { layout, desk } = usePeerDesk(link, board, only, null, useCallback(() => {}, []));
  const cards = useSyncExternalStore(subscribeCards, () => cardsOf(computer.id));
  const list = useSideList();
  const today = useToday();
  const [host, setHost] = useState<HTMLElement | null>(null);
  const { active } = cards;
  const chatId = link.threads.idOf(active);
  const changesOpen = useChangesPane(chatId).open;

  useEffect(() => { link.watch(active ? [active] : []); }, [link, active]);
  useWanted(computer.id, wanted);
  const bySlug = useMemo(() => new Map(talks.rows.map((r) => [r.slug, r])), [talks.rows]);
  useSeen(link, active, online && !!bySlug.get(active)?.unread);

  const rows = useMemo(() => {
    const now = Date.now();
    return talks.rows.map((r): RzConversation => ({ ...withTimes(r, now), id: idOf(r.slug), sessionId: null, open: cards.ids.includes(r.slug), temporary: false }));
    // `today`: after midnight the same conversations fall into other days.
  }, [talks.rows, cards.ids, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => cards.ids.map((slug): RzCard => {
    const r = bySlug.get(slug);
    return {
      meta: { id: idOf(slug), title: r?.title ?? "", modelIdx: 0, projectPath: r?.projectName || null, createdAt: r?.at ?? 0 },
      chat: { sessionId: null, busy: r?.status === "working", error: r?.status === "error", pending: r?.status === "waiting" },
      agent: r?.agent ?? "claude", ...(r?.liveCommand && { liveCommand: r.liveCommand }),
    };
  }), [cards.ids, bySlug]);

  const fail = (e: unknown) => toast(faultText(e, name, tr));
  const making = useRef(false);
  const newChat = async (draft: ReturnType<typeof takeDraft> = null) => {
    if (making.current) return;
    making.current = true;
    try {
      const slug = await link.newTalk();
      if (draft) {
        link.choose(draft.attachments);
        keepDraft(link.threads.idOf(slug), draft);
      }
      showCard(computer.id, slug, true);
    } catch (e) {
      // What was written waits for the next try, there or here.
      if (draft) moveDraft(draft);
      fail(e);
    } finally { making.current = false; }
  };
  // Chosen under the message field of another computer: that message goes on here.
  useEffect(() => {
    if (!online) return;
    const draft = takeDraft();
    if (!draft) return;
    const now = bySlug.get(active);
    const empty = !!now && !now.title && !now.preview;
    if (empty && !draft.text && !draft.attachments.length) return;
    void newChat(draft).then(() => { if (empty) close(active); });
  }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  const none = () => { toast(only); };
  const close = (slug: string) => {
    closeCard(computer.id, slug);
    const draft = readDraft(link.threads.idOf(slug));
    const kept = link.threads.get(slug);
    // Nothing was written in it. The other computer looks once more before it lets it go.
    if (kept && !kept.thread.chat.turns.length && !draft.text && !draft.attachments.length) void link.talk(slug, { act: "discard" }).catch(() => {});
  };
  const actions: RozmowaProps["actions"] = {
    newChat: () => {
      if (!online) return toast(fill(tr("Brak połączenia z {name}."), { name }));
      list.picked();
      void newChat();
    },
    open: (id) => {
      list.picked();
      if (!id.startsWith(TRANSCRIPT_ROW)) return showCard(computer.id, slugOf(id));
      // It goes on in a chat, which has a slug of its own.
      void link.talk<{ slug: string }>(slugOf(id), { act: "open" }).then(({ slug }) => showCard(computer.id, slug)).catch(fail);
    },
    pick: (id) => showCard(computer.id, slugOf(id)),
    closeTab: (id) => close(slugOf(id)),
    remove: (id) => {
      const slug = slugOf(id);
      void link.talk(slug, { act: "remove" }).then(() => {
        closeCard(computer.id, slug);
        toast(tr("Usunięto rozmowę"), tr("Cofnij"), () => void link.talk(slug, { act: "restore" }).catch(fail));
      }).catch(fail);
    },
    // They work only on the computer with the conversations; the screen shows them disabled.
    newTempChat: none, keepTemp: none, openHandoff: none, save: none, openSaved: none, renameSaved: none, removeSaved: none, pinActive: none, resumeInTile: none, isPinned: false, canResume: false,
  };

  // The list has hundreds of rows: it is drawn anew only when something in it changed. What it calls is of the last render.
  const latest = useRef({ actions, toast, hide: list.hide, open: list.open });
  latest.current = { actions, toast, hide: list.hide, open: list.open };
  const { show, drawer } = list;
  const view = useMemo(() => {
    const now = () => latest.current.actions;
    return (
      <DcView
        template={template}
        logic={Component}
        props={{
          threads: shown, activeId: active && idOf(active), rows, saved: NO_SAVED, keys: layout.keys, tr, changesOpen,
          hostHead: <HostHead talks count={rows.length} />,
          peer: { only, cut: talks.cut ? fill(tr("Starsze rozmowy zobaczysz na {name}. Nie zmieściło się: {n}."), { name, n: talks.cut }) : "" },
          actions: {
            ...now(), newChat: () => now().newChat(), open: (id) => now().open(id), pick: (id) => now().pick(id), closeTab: (id) => now().closeTab(id), remove: (id) => now().remove(id),
          },
          list: { show, drawer, hide: () => latest.current.hide(), open: () => latest.current.open() },
          toast: (text: string) => latest.current.toast(text), toggleChanges: () => toggleChanges(chatId),
        } satisfies RozmowaProps}
        tr={tr}
      />
    );
  }, [shown, active, rows, talks.cut, layout.keys, tr, changesOpen, only, name, show, drawer, chatId]);

  // The chat goes into the `.chat-host` that the template leaves for it, as in Rozmowy of this computer.
  useEffect(() => {
    const root = document.querySelector(".dc-talk");
    if (!root) return;
    const find = () => setHost(root.querySelector<HTMLElement>("[data-chat-host=main]"));
    find();
    const mo = new MutationObserver(find);
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [active]);

  return (
    <DeskContext.Provider value={desk}>
      <div className="file-panel-layout"><div className="file-panel-main">{view}</div><ClosedPanel only={only} /></div>
      {host && active && createPortal(<PeerChatPane key={active} link={link} computer={computer} slug={active} layout={layout} focusInput={!desk.paletteOpen && !desk.locked} onClose={() => closeCard(computer.id, active)} />, host)}
    </DeskContext.Provider>
  );
}
