import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Notice, PeerComputer, RemoteDevice } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { isOn } from "@/lib/notices";
import { SHOW_LOOSE } from "@/lib/keptChats";
import { OPEN_PEER } from "@/phone/useOwnerEvents";
import { useDesk } from "@/state/deskContext";
import { peersApi, peerTransport, type PeerTransport } from "./peerApi";
import { lookers } from "./lookers";
import { fixtureDevices, fixturePeers } from "./peerFixture";
import { PeerLink, type PeerState } from "./peerLink";
import { isTalk } from "./peerThreads";
import { SESSIONS_HERE } from "./sessionsHere";
import { peerChatId, PeerWatch, peerRows, readPeerChat, type PeerNews } from "./peerWatch";

export type PairStep = "code" | null;
export interface Chosen {
  /** The computer whose work is on the screen; null: this one. */
  on: PeerComputer | null;
  link: PeerLink | null;
  /** `slug`: the session or the conversation to show there. */
  choose: (id: string | null, slug?: string) => void;
}
/** The choice of Sesje, which the other screens follow too, and the one of Rozmowy, which has nothing to do with it. */
export interface Peers extends Chosen {
  computers: PeerComputer[];
  /** This computer after every start of Desk; another one only for as long as the owner wants it. */
  talks: Chosen;
  /** Asked for from a notice, until the screen has shown it. */
  wanted: React.MutableRefObject<string | null>;
  forget: (id: string) => Promise<void>;
  refresh: () => Promise<unknown>;
  pairing: boolean;
  setPairing: (open: boolean) => void;
  news: ReadonlyMap<string, PeerNews>;
  notices: Notice[];
  /** Cards of the other computers that were put away here. */
  putAway: (ids: readonly string[]) => void;
  answerNotice: (n: Notice, how: { allow: boolean } | { text: string }) => Promise<void>;
  seenNotice: (chat: string) => void;
}

const NOBODY: PeerComputer[] = [];
const NOT_CHOSEN: Chosen = { on: null, link: null, choose: () => {} };
const NONE: Peers = {
  ...NOT_CHOSEN, computers: [], talks: NOT_CHOSEN, wanted: { current: null }, forget: async () => {}, refresh: async () => {}, pairing: false, setPairing: () => {},
  news: new Map(), notices: [], putAway: () => {}, answerNotice: async () => {}, seenNotice: () => {},
};
const Context = createContext<Peers | null>(null);
/** Outside the main window there are no other computers. */
export const usePeers = (): Peers => useContext(Context) ?? NONE;

const NO_STATE: PeerState = { link: "connecting", about: null, route: null, slow: false, lostAt: null, back: null, board: null, talks: null, outgoing: [], watched: [] };
const quiet = () => () => {};
export function usePeerState(link: PeerLink | null): PeerState {
  return useSyncExternalStore(link?.subscribe ?? quiet, link?.getSnapshot ?? (() => NO_STATE));
}

const CHOSEN = "desk2.peer-on";
const storage = () => { try { return localStorage; } catch { return null; } };
const QUERY = ["peers"];
const isMain = () => isTauriRuntime() && getCurrentWebview().label === "main";

/** Everything paired with this computer. The core tells of every change, so nothing asks again and again. */
export function useDevicesHere(): RemoteDevice[] {
  const { data } = useQuery({ queryKey: ["remote-devices"], queryFn: api.remoteDevices, enabled: isTauriRuntime(), staleTime: 60_000 });
  return data ?? (isTauriRuntime() ? NO_DEVICES : fixtureDevices());
}
const NO_DEVICES: RemoteDevice[] = [];

/** Keeps that list also while no screen shows it: `phone/peerHost.ts` tells a computer from it what it may do. */
function KeepDevices() {
  const qc = useQueryClient();
  useDevicesHere();
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const off = listen<RemoteDevice[]>("remote://status", (e) => qc.setQueryData(["remote-devices"], e.payload));
    const acted = listen<{ node: string; busy: boolean }>("remote://acted", (e) => lookers.acted(e.payload.node, e.payload.busy), { target: "main" });
    for (const one of [off, acted]) one.catch(() => {});
    return () => { for (const one of [off, acted]) void one.then((fn) => fn()).catch(() => {}); };
  }, [qc]);
  return null;
}

export function PeersProvider({ children }: { children: ReactNode }) {
  const { locked, layout } = useDesk();
  const qc = useQueryClient();
  const [sample] = useState(() => (isTauriRuntime() ? null : fixturePeers()));
  const transport: PeerTransport = sample?.transport ?? peerTransport;
  const { data } = useQuery({ queryKey: QUERY, queryFn: peersApi.list, enabled: isMain(), staleTime: Infinity });
  const computers = data ?? sample?.computers ?? NOBODY;
  const [chosen, setChosen] = useState<string | null>(() => sample?.on ?? (isMain() ? storage()?.getItem(CHOSEN) ?? null : null));
  const [talksChosen, setTalksChosen] = useState<string | null>(sample?.talksOn ?? null);
  const [pairing, setPairing] = useState(false);
  const wanted = useRef<string | null>(null);
  const on = computers.find((c) => c.id === chosen) ?? null;
  const talksOn = computers.find((c) => c.id === talksChosen) ?? null;

  const id = on?.id ?? null;
  const talksId = talksOn?.id ?? null;
  // One link to a computer, also when Sesje and Rozmowy are both there: the other side sees one visitor, and a message
  // on its way goes only once.
  const held = useRef<PeerLink[]>([]);
  const links = useMemo(() => {
    const ids = [...new Set([id, talksId])].filter((x) => x !== null);
    return (held.current = ids.map((one) => held.current.find((l) => l.id === one) ?? new PeerLink(one, transport, isTauriRuntime() ? storage() : null)));
  }, [id, talksId, transport]);
  const link = links.find((l) => l.id === id) ?? null;
  const talksLink = links.find((l) => l.id === talksId) ?? null;
  // Nothing is asked of the chosen computer while the lock covers its work or nobody sees the window.
  const [seen, setSeen] = useState(() => !document.hidden);
  useEffect(() => {
    const look = () => setSeen(!document.hidden);
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  // One that stays goes on without a break when the other choice changes.
  const going = useRef<PeerLink[]>([]);
  useEffect(() => {
    const next = locked || !seen ? [] : links;
    for (const l of going.current) if (!next.includes(l)) l.stop();
    for (const l of next) l.start();
    going.current = next;
  }, [links, locked, seen]);
  useEffect(() => () => { for (const l of going.current) l.stop(); }, []);

  const watch = useMemo(() => new PeerWatch(transport), [transport]);
  const ids = locked ? "" : computers.map((c) => c.id).join("\n");
  useEffect(() => { watch.follow(ids ? ids.split("\n") : []); }, [watch, ids]);
  useEffect(() => () => watch.follow([]), [watch]);
  const news = useSyncExternalStore(watch.subscribe, watch.getSnapshot);

  const [put, setPut] = useState<ReadonlySet<string>>(new Set());
  const putAway = useCallback((away: readonly string[]) => setPut((old) => new Set([...old, ...away])), []);
  const names = useMemo(() => new Map(computers.map((c) => [c.id, c.name])), [computers]);
  // What is on the screen asks there; a card of it would only stand in the way.
  const { watched, about, link: stands } = usePeerState(link);
  const { watched: talksWatched, about: talksAbout, link: talksStand } = usePeerState(talksLink);
  const notices = useMemo(() => {
    const open = new Set([...watched.map((slug) => peerChatId(id ?? "", slug)), ...talksWatched.map((slug) => peerChatId(talksId ?? "", slug))]);
    return peerRows(names, news, put).map((n) => (open.has(n.chat) ? { ...n, card: false } : n));
  }, [names, news, put, watched, id, talksWatched, talksId]);
  // What waits there is also told by the system, once, when nobody looks at Desk.
  const told = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!isMain()) return;
    const waits = notices.filter((n) => n.part === "waiting" && n.fresh);
    const before = told.current;
    told.current = new Set([...(before ?? []), ...waits.map((n) => n.id)]);
    if (!before || document.hasFocus()) return;
    for (const n of waits) if (!before.has(n.id) && layout && isOn(layout, "mac", n.kind)) void invoke("peers_tell", { chat: n.chat, title: n.name, place: n.computer ?? "", body: n.text }).catch(() => {});
  }, [notices, layout]);

  const choose = useCallback((next: string | null, slug?: string) => {
    if (slug) wanted.current = slug;
    setChosen(next);
    if (isTauriRuntime()) {
      if (next) storage()?.setItem(CHOSEN, next);
      else storage()?.removeItem(CHOSEN);
    }
    if (next) watch.nudge(next);
  }, [watch]);
  const chooseTalks = useCallback((next: string | null, slug?: string) => {
    if (slug) wanted.current = slug;
    setTalksChosen(next);
    if (next) watch.nudge(next);
  }, [watch]);
  // A click on a card or on a notification of the system.
  useEffect(() => {
    const open = (e: Event) => {
      const at = readPeerChat((e as CustomEvent<string>).detail);
      if (!at) return;
      const talk = isTalk(at.slug);
      (talk ? chooseTalks : choose)(at.computer, at.slug);
      window.location.hash = talk ? "#/rozmowa" : "#/sessions";
    };
    window.addEventListener(OPEN_PEER, open);
    return () => window.removeEventListener(OPEN_PEER, open);
  }, [choose, chooseTalks]);
  // A conversation or a session of this computer was asked for, by a notice or by what has just made it: the screen that
  // shows it turns back to this computer, and the other one stays where it is.
  useEffect(() => {
    const talksHere = () => chooseTalks(null);
    const here = () => choose(null);
    window.addEventListener(SHOW_LOOSE, talksHere);
    window.addEventListener(SESSIONS_HERE, here);
    return () => { window.removeEventListener(SHOW_LOOSE, talksHere); window.removeEventListener(SESSIONS_HERE, here); };
  }, [choose, chooseTalks]);
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: QUERY }), [qc]);
  const forget = useCallback(async (gone: string) => {
    if (isTauriRuntime()) await peersApi.forget(gone);
    for (const set of [setChosen, setTalksChosen]) set((now) => (now === gone ? null : now));
    if (storage()?.getItem(CHOSEN) === gone) storage()?.removeItem(CHOSEN);
    await refresh();
  }, [refresh]);

  const answerNotice = useCallback(async (n: Notice, how: { allow: boolean } | { text: string }) => {
    const at = readPeerChat(n.chat);
    if (!at) return;
    await transport.ask(at.computer, { kind: "noticeAnswer", id: n.id.slice(`peer:${at.computer}:`.length), ...how });
  }, [transport]);
  const seenNotice = useCallback((chat: string) => {
    const at = readPeerChat(chat);
    if (at) void transport.ask(at.computer, { kind: "noticeSeen", chat: at.slug }).catch(() => {});
  }, [transport]);

  // How it stands there may have changed its name or version.
  useEffect(() => { if ((about || stands === "old") && isTauriRuntime()) void refresh(); }, [about, stands, refresh]);
  useEffect(() => { if ((talksAbout || talksStand === "old") && isTauriRuntime()) void refresh(); }, [talksAbout, talksStand, refresh]);

  const talks = useMemo<Chosen>(() => ({ on: talksOn, link: talksLink, choose: chooseTalks }), [talksOn, talksLink, chooseTalks]);
  const value = useMemo<Peers>(() => ({ computers, on, link, choose, talks, wanted, forget, refresh, pairing, setPairing, news, notices, putAway, answerNotice, seenNotice }),
    [computers, on, link, choose, talks, forget, refresh, pairing, news, notices, putAway, answerNotice, seenNotice]);
  return <Context.Provider value={value}><KeepDevices />{children}</Context.Provider>;
}
