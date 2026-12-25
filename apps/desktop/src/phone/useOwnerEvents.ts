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
import { storedSessionKey } from "@/state/sessionParity";
import { useTr } from "@/dc/useTr";
import { chatNotices, phoneChat, programNotices, type OwnerEvent } from "./chatNotices";

/** The window's part of `owner_events.rs`: what its chats say, what the owner has on screen, and where a click on a notification leads. */
export function useOwnerEvents({ store, queue, reports, showSession }: {
  store: ChatStore; queue: MessageQueue; reports: ChildReports; showSession: (slug: string) => void;
}) {
  const { sessions, hiddenSessions, layout } = useDesk();
  const tr = useTr();
  const all = useRef([...sessions, ...hiddenSessions]);
  const looks = useRef<() => void>(() => {});
  const words = useRef({ tr, titles: layout?.titles });
  words.current = { tr, titles: layout?.titles };

  useEffect(() => {
    if (!isTauriRuntime() || getCurrentWebview().label !== "main") return;
    // One after another: a request and the end of it must not change places on the way.
    let line = Promise.resolve();
    const say = (command: string, args: Record<string, unknown>) => {
      line = line.then(() => invoke<void>(command, args)).catch(() => {});
    };
    const tell = (events: OwnerEvent[]) => events.forEach((e) => say("owner_event", { ...e }));
    let last = "";
    const look = () => {
      const chats = [...new Set([...[...visibleChats()].map(phoneChat), ...visibleTerminals()])].sort();
      const now = { chats, leads: reports.speaking(), busy: reports.busy() };
      if (last === (last = JSON.stringify(now))) return;
      say("owner_looks", now);
    };
    looks.current = look;
    const titleOf = (slug: string) => {
      const { titles } = words.current;
      const session = all.current.find((s) => s.slug === slug);
      return titles?.[slug] ?? (session && titles?.[storedSessionKey(session)]);
    };
    const chats = chatNotices((id) => taskWaits(queue, id), Date.now, { settled: (e) => say("owner_settled", { ...e }), tr: (text) => words.current.tr(text), titleOf });
    const programs = programNotices();
    // What is on screen goes first: Rust judges the events by it.
    const onStore = () => { look(); tell(chats(store.getSnapshot())); };
    const onPrograms = () => tell(programs(programStatuses.getSnapshot(), all.current));
    onStore();
    onPrograms();
    const answered = store.onAnswered((id, request, how) => say("owner_settled", { chat: phoneChat(id), request, ...how }));
    const off = [answered, store.subscribe(onStore), queue.subscribe(onStore), programStatuses.subscribe(onPrograms), onScreenChange(look)];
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

const go = (screen: Screen, search = "") => { window.location.hash = `#${SCREEN_ROUTE[screen]}${search}`; };

/** `flow_chat` in `owner_events.rs`: the project and the workflow, one in a line. In quotes, so that no name is read as a number. */
function flowSearch(id: string): string {
  const [project, flow] = id.split("\n");
  return flow ? `?${new URLSearchParams({ flow: JSON.stringify(flow), project: JSON.stringify(project) })}` : "";
}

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
  } else if (kind === "team" || kind === "dot") go("boty");
  else if (kind === "mockup") {
    // Its panel stands beside a conversation.
    if (!([SCREEN_ROUTE.sesje, SCREEN_ROUTE.rozmowa] as string[]).includes(window.location.hash.slice(1).split("?")[0])) go("sesje");
    openArtifact(id);
  } else if (kind === "flow") go("workflow", flowSearch(id));
  // An update, a disk and Guardian are about many sessions: the list of them.
  else if (kind === "update" || kind === "disk" || kind === "guardian") go("sesje");
  else if (kind === "evening") go("start");
}
