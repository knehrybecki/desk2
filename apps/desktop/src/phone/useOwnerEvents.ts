import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isTauriRuntime } from "@/lib/api";
import type { ChatStore } from "@/lib/chatStore";
import { taskWaits, type ChildReports } from "@/lib/childReports";
import { showLoose } from "@/lib/keptChats";
import type { MessageQueue } from "@/lib/messageQueue";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { programStatuses } from "@/lib/programStatus";
import { showBot } from "@/lib/showBot";
import { onScreenChange, visibleChats, visibleTerminals } from "@/lib/visibleChats";
import { openArtifact } from "@/routes/artifacts/artifactData";
import { useDesk } from "@/state/deskContext";
import { chatNotices, phoneChat, programNotices, type OwnerEvent } from "./chatNotices";

/** The window's part of `owner_events.rs`: what its chats say, what the owner has on screen, and where a click on a notification leads. */
export function useOwnerEvents({ store, queue, reports, showSession }: {
  store: ChatStore; queue: MessageQueue; reports: ChildReports; showSession: (slug: string) => void;
}) {
  const { sessions, hiddenSessions } = useDesk();
  const all = useRef([...sessions, ...hiddenSessions]);
  const looks = useRef<() => void>(() => {});

  useEffect(() => {
    if (!isTauriRuntime() || getCurrentWebview().label !== "main") return;
    const tell = (events: OwnerEvent[]) => {
      for (const e of events) void invoke("owner_event", { ...e }).catch(() => {});
    };
    let last = "";
    const look = () => {
      const chats = [...new Set([...[...visibleChats()].map(phoneChat), ...visibleTerminals()])].sort();
      const now = { chats, leads: reports.speaking() };
      if (last === (last = JSON.stringify(now))) return;
      void invoke("owner_looks", now).catch(() => {});
    };
    looks.current = look;
    const chats = chatNotices((id) => taskWaits(queue, id));
    const programs = programNotices();
    // What is on screen goes first: Rust judges the events by it.
    const onStore = () => { look(); tell(chats(store.getSnapshot())); };
    const onPrograms = () => tell(programs(programStatuses.getSnapshot(), all.current));
    onStore();
    onPrograms();
    const off = [store.subscribe(onStore), queue.subscribe(onStore), programStatuses.subscribe(onPrograms), onScreenChange(look)];
    return () => {
      looks.current = () => {};
      off.forEach((fn) => fn());
    };
  }, [store, queue, reports]);

  useEffect(() => {
    all.current = [...sessions, ...hiddenSessions];
    looks.current();
  }, [sessions, hiddenSessions]);

  const open = useRef(showSession);
  open.current = showSession;
  useEffect(() => {
    if (!isTauriRuntime() || getCurrentWebview().label !== "main") return;
    let off: (() => void) | undefined;
    let dead = false;
    void listen<string>("owner://open", ({ payload }) => openChat(payload, open.current), { target: "main" }).then((fn) => (dead ? fn() : (off = fn)));
    return () => {
      dead = true;
      off?.();
    };
  }, []);
}

const go = (screen: Screen) => { window.location.hash = `#${SCREEN_ROUTE[screen]}`; };

/** `chat` as in the events of `owner_events.rs`. */
export function openChat(chat: string, showSession: (slug: string) => void) {
  const [, kind, id] = /^([a-z]+):(.*)$/s.exec(chat) ?? [];
  if (kind === undefined) showSession(chat);
  else if (kind === "talk") {
    showLoose(id);
    go("rozmowa");
  } else if (kind === "bot") {
    showBot(id);
    go("boty");
  } else if (kind === "mockup") {
    // Its panel stands beside a conversation.
    if (!([SCREEN_ROUTE.sesje, SCREEN_ROUTE.rozmowa] as string[]).includes(window.location.hash.slice(1).split("?")[0])) go("sesje");
    openArtifact(id);
  } else if (kind === "flow") go("workflow");
}
