import { useMemo } from "react";
import type { Account, AgentInfo, Layout, PeerBoard } from "@desk2/protocol";
import { useQuery } from "@tanstack/react-query";
import { useDesk, type DeskContextValue } from "@/state/deskContext";
import type { PeerLink } from "./peerLink";
import { usePeerState } from "./peers";

const BLANK: Layout = {
  version: 1, lanes: [], autostart: [], extraFolders: [], notifications: false, colors: {}, agents: [], projectsDir: null, runs: {}, cards: {}, autoLayout: true, widths: [], heights: {},
  sizes: {}, modes: {}, tabs: {}, theme: "", browser: "", fontSize: 12, minimized: [], titles: {}, saved: {}, dropdown: false, dropdownHeight: 0, dropdownAutohide: false, dropdownHotkey: "",
  dropdownAnimation: 0, keys: {}, tmuxMenu: false, winPlace: false, dropPath: false,
} as unknown as Layout;

/** What the screens inside find where Desk has its own sessions: the ones of the other computer. Nothing of it can be changed here. */
export function usePeerDesk(link: PeerLink, board: PeerBoard, only: string, active: string | null, setActive: (slug: string | null) => void) {
  const own = useDesk();
  const online = usePeerState(link).link === "on";
  const layout = useMemo<Layout>(() => ({ ...BLANK, ...board.layout, keys: own.layout?.keys ?? {}, fontSize: own.layout?.fontSize || 12, chatContrast: own.layout?.chatContrast, chatMatchTerminal: own.layout?.chatMatchTerminal }),
    [board.layout, own.layout?.keys, own.layout?.fontSize, own.layout?.chatContrast, own.layout?.chatMatchTerminal]);
  const { data: there } = useQuery({ queryKey: ["peer", link.id, "about"], queryFn: () => link.catalog(), enabled: online, staleTime: 5 * 60_000, retry: false });
  const accounts = useMemo(() => (there?.accounts ?? []).map((a) => ({ ...a, dir: "" })) as Account[], [there]);
  // Whatever inside asks for the sessions of Desk gets the ones that are on the screen.
  const desk = useMemo<DeskContextValue>(() => {
    const refuse = () => Promise.reject(only);
    return {
      ...own, home: board.home, layout, projects: board.projects, sessions: board.sessions, hiddenSessions: board.hidden, states: board.states, agents: board.agents as AgentInfo[], accounts,
      branches: new Map(board.branches), dirtyCounts: new Map(board.dirty), missingFolders: new Map(board.missing), activeSlug: active, setActiveSlug: setActive, startupRestoring: !!board.restoring,
      switchAccount: refuse, moveAccount: refuse, openProjectSession: refuse, restoreSessionTiles: refuse, hideSessions: refuse, killSession: refuse, updateLayout: refuse,
    };
  }, [own, board, layout, accounts, active, setActive, only]);
  return { layout, accounts, desk };
}
