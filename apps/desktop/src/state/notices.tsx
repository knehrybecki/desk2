import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { Notice, NoticeAct, NoticeView } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import type { PermissionDetails } from "@/lib/chatModel";
import { askedBy, sendAnswer, type Answer, type Answered } from "@/lib/noticeAnswer";
import { noticeFixture, noticeFixtureAct, noticeFixtureAsked } from "@/lib/noticeFixture";
import { EMPTY_VIEW, noteInbox, partsOf, SHORT_MS, withKind, withMute, type Parts } from "@/lib/notices";
import { openChat } from "@/phone/useOwnerEvents";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { usePeers } from "@/peer/peers";
import { faultOf } from "@/peer/peerApi";
import { faultText } from "@/peer/peerWords";
import { sessionsHere } from "@/peer/sessionsHere";
import { useChatsCore } from "./chats";
import { useDesk } from "./deskContext";
import { SessionGone } from "./sessionParity";

export interface Notices {
  view: NoticeView;
  parts: Parts;
  /** Cards that the owner left for another one. */
  folded: ReadonlySet<string>;
  boxOpen: boolean;
  setBoxOpen: (open: boolean) => void;
  act: (act: NoticeAct) => void;
  /** Shows the conversation; the other cards leave the corner and stay at the bell. `runId` opens one run card of a bot. */
  open: (chat: string, runId?: string) => void;
  /** Answers exactly this request; an older or a settled one does nothing. `quiet`: the caller tells why it was not sent. */
  answer: (n: Notice, how: Answer, quiet?: boolean) => Promise<Answered>;
  /** The whole request of a conversation behind a notice, as long as it waits. */
  asked: (n: Notice) => PermissionDetails | null;
  mute: (chat: string, on: boolean) => void;
  /** Pauses or resumes the auto-hide countdown of a short-answer card while hovered or focused. */
  holdShort?: (id: string, held: boolean) => void;
  /** Remaining ms before a short-answer card leaves, so its bar stays in sync across remounts. */
  shortLeft?: (id: string) => number;
}

const Context = createContext<Notices | null>(null);

/** Outside the main window (a test, a window of one session) there is no list. */
const NONE: Notices = {
  view: EMPTY_VIEW, parts: { waiting: [], finished: [], earlier: [] }, folded: new Set(), boxOpen: false,
  setBoxOpen: () => {}, act: () => {}, open: () => {}, answer: async () => "old", asked: () => null, mute: () => {}, holdShort: () => {}, shortLeft: () => SHORT_MS,
};
export const useNotices = (): Notices => useContext(Context) ?? NONE;

/** A window of one session has no cards. */
const isMain = () => isTauriRuntime() && getCurrentWebview().label === "main";

/** The list of `inbox.rs`, as long as Desk is not locked. */
function useView(locked: boolean): [NoticeView, (act: NoticeAct) => Promise<void>] {
  const [view, setView] = useState<NoticeView>(() => (isTauriRuntime() ? EMPTY_VIEW : noticeFixture()));
  useEffect(() => noteInbox(view), [view]);
  useEffect(() => {
    if (!isMain()) return;
    if (locked) return setView(EMPTY_VIEW);
    let gone = false;
    let told = false;
    const off = listen<NoticeView>("inbox://changed", ({ payload }) => {
      told = true;
      if (!gone) setView(payload);
    }, { target: "main" });
    // Asked after it listens, so nothing falls in between; what was told meanwhile is newer.
    void off.then(() => invoke<NoticeView>("inbox_view")).then((v) => { if (!gone && !told) setView(v); }).catch(() => {});
    return () => {
      gone = true;
      void off.then((fn) => fn()).catch(() => {});
    };
  }, [locked]);
  const act = useCallback(async (what: NoticeAct) => {
    if (isTauriRuntime()) await invoke("inbox_act", { what });
    else setView((v) => noticeFixtureAct(v, what));
  }, []);
  return [view, act];
}

export function NoticesProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const tr = useTr();
  const { store } = useChatsCore();
  const { locked, updateLayout, setActiveSlug, restoreSessionTiles } = useDesk();
  const [own, sendOwn] = useView(locked);
  // What waits on the other computers of the owner stands in the same list; it is settled there.
  const { notices: afar, putAway, answerNotice, seenNotice } = usePeers();
  const view = useMemo(() => (afar.length && !locked ? { ...own, rows: [...own.rows, ...afar], dots: [...own.dots, ...afar.filter((n) => n.fresh).map((n) => n.chat)] } : own), [own, afar, locked]);
  const send = useCallback(async (what: NoticeAct) => {
    if ((what.act === "seen" || what.act === "mute" || what.act === "unread") && what.chat.startsWith("peer:")) return what.act === "seen" ? seenNotice(what.chat) : undefined;
    if (what.act === "close" || what.act === "lower") {
      const there = what.ids.filter((id) => id.startsWith("peer:"));
      if (there.length) putAway(there);
      const ids = what.ids.filter((id) => !id.startsWith("peer:"));
      return ids.length ? sendOwn({ ...what, ids }) : undefined;
    }
    return sendOwn(what);
  }, [putAway, seenNotice, sendOwn]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [boxOpen, setBoxOpen] = useState(false);
  const latest = useRef(view);
  latest.current = view;

  const act = useCallback((what: NoticeAct) => void send(what).catch((e) => toast(String(e))), [send, toast]);

  const mute = useCallback((chat: string, on: boolean) => {
    void updateLayout((layout) => withMute(layout, chat, on)).catch((e) => toast(String(e)));
    if (!isTauriRuntime()) act({ act: "mute", chat, on });
  }, [act, toast, updateLayout]);

  // A phone or a notification of the computer changes what the page keeps.
  useEffect(() => {
    if (!isMain()) return;
    const off = listen<NoticeAct>("inbox://layout", ({ payload }) => {
      if (payload.act === "mute") void updateLayout((l) => withMute(l, payload.chat, payload.on)).catch(() => {});
      else if (payload.act === "phone") void updateLayout((l) => withKind(l, "phone", payload.what, payload.on)).catch(() => {});
    }, { target: "main" });
    return () => void off.then((fn) => fn()).catch(() => {});
  }, [updateLayout]);

  const open = useCallback((chat: string, runId?: string) => {
    setFolded((old) => new Set([...old].filter((id) => latest.current.rows.some((r) => r.id === id)).concat(latest.current.rows.filter((r) => r.card).map((r) => r.id))));
    setBoxOpen(false);
    act({ act: "seen", chat });
    if (latest.current.back) act({ act: "back" });
    openChat(chat, (slug) => {
      void restoreSessionTiles([slug]).catch((e) => toast(e instanceof SessionGone ? tr("Tej sesji już nie ma.") : String(e)));
      setActiveSlug(slug);
      sessionsHere();
      window.location.hash = "#/sessions";
    }, runId);
  }, [act, restoreSessionTiles, setActiveSlug, toast, tr]);

  const asked = useCallback((n: Notice) => (n.computer ? null : isTauriRuntime() ? askedBy(store, n) : noticeFixtureAsked(n)), [store]);

  const answer = useCallback(async (n: Notice, how: Answer, quiet = false): Promise<Answered> => {
    const send = async (): Promise<Answered> => {
      // The list may be a moment behind: what is not on it any more waits for nobody.
      if (!latest.current.rows.some((r) => r.id === n.id && r.part === "waiting")) return "old";
      if (n.computer) {
        try {
          await answerNotice(n, "text" in how ? { text: how.text } : { allow: !!how.allow });
          return "sent";
        } catch (e) {
          return faultOf(e).code === "stale" ? "old" : { failed: faultText(e, n.computer, tr, "consents") };
        }
      }
      if (isTauriRuntime()) return sendAnswer(n, how, store, api.mcpAnswerApproval);
      act({ act: "seen", chat: n.chat });
      return "sent";
    };
    const done = await send();
    if (done === "old") toast(tr("Ta prośba jest już nieaktualna."));
    else if (done !== "sent" && !quiet) toast(done.failed || tr("Nie udało się wysłać odpowiedzi. Spróbuj jeszcze raz."));
    return done;
  }, [act, answerNotice, store, toast, tr]);

  // An answer from a notification of the computer or from a phone. It names one request, and only that one is answered.
  useEffect(() => {
    if (!isMain()) return;
    const off = listen<{ id: string; request: string; allow: boolean | null; text: string | null }>("inbox://answer", ({ payload: { id, request, allow, text } }) => {
      const n = latest.current.rows.find((r) => r.id === id && r.request === request && r.part === "waiting");
      if (n) void answer(n, text !== null ? { text } : { allow: allow === true }).catch(() => {});
    }, { target: "main" });
    return () => void off.then((fn) => fn()).catch(() => {});
  }, [answer]);

  // A short answer leaves by itself, whether or not its card could be seen; hovering or focusing pauses both CSS and timer.
  const short = view.rows.filter((r) => r.card && r.kind === "short").map((r) => r.id).join("\n");
  const timers = useRef(new Map<string, { remaining: number; startedAt: number | null; handle: number | null; held: boolean }>());
  const startTimer = useCallback((id: string, entry: { remaining: number; startedAt: number | null; handle: number | null; held: boolean }) => {
    if (entry.held || entry.handle !== null) return;
    if (entry.remaining <= 0) {
      act({ act: "lower", ids: [id] });
      return;
    }
    entry.startedAt = Date.now();
    entry.handle = window.setTimeout(() => {
      entry.handle = null;
      entry.startedAt = null;
      entry.remaining = 0;
      act({ act: "lower", ids: [id] });
    }, entry.remaining);
  }, [act]);
  const holdShort = useCallback((id: string, held: boolean) => {
    const entry = timers.current.get(id);
    if (!entry || entry.held === held) return;
    entry.held = held;
    if (held) {
      if (entry.handle !== null) {
        window.clearTimeout(entry.handle);
        entry.handle = null;
      }
      if (entry.startedAt !== null) {
        entry.remaining = Math.max(0, entry.remaining - (Date.now() - entry.startedAt));
        entry.startedAt = null;
      }
    } else {
      startTimer(id, entry);
    }
  }, [startTimer]);
  const shortLeft = useCallback((id: string): number => {
    const entry = timers.current.get(id);
    if (!entry) return SHORT_MS;
    if (entry.held || entry.startedAt === null) return entry.remaining;
    return Math.max(0, entry.remaining - (Date.now() - entry.startedAt));
  }, []);
  useEffect(() => {
    const ids = short ? short.split("\n") : [];
    for (const [id, entry] of timers.current) {
      if (ids.includes(id)) continue;
      if (entry.handle !== null) window.clearTimeout(entry.handle);
      timers.current.delete(id);
    }
    for (const id of ids) {
      if (!timers.current.has(id)) {
        const entry = { remaining: SHORT_MS, startedAt: null as number | null, handle: null as number | null, held: false };
        timers.current.set(id, entry);
        startTimer(id, entry);
      }
    }
  }, [short, startTimer]);
  useEffect(() => () => {
    timers.current.forEach((entry) => { if (entry.handle !== null) window.clearTimeout(entry.handle); });
    timers.current.clear();
  }, []);

  useEffect(() => { if (locked) setBoxOpen(false); }, [locked]);

  const parts = useMemo(() => partsOf(view), [view]);
  const value = useMemo<Notices>(() => ({ view, parts, folded, boxOpen, setBoxOpen, act, open, answer, asked, mute, holdShort, shortLeft }), [view, parts, folded, boxOpen, act, open, answer, asked, mute, holdShort, shortLeft]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
