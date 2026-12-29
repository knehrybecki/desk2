import type { Artifact, ArtifactEvent, ArtifactKind, ArtifactState } from "@desk2/protocol";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useAppEvent } from "@/routes/flow/flowData";
import { fill } from "@/routes/flow/flowModel";

const ARTIFACTS = ["artifacts"] as const;
const NONE: Artifact[] = [];

/** The newer of what is known and what has just come: more versions, or a later decision. */
function merged(all: Artifact[] | undefined, next: Artifact): Artifact[] {
  const rest = (all ?? []).filter((a) => a.id !== next.id);
  const old = all?.find((a) => a.id === next.id);
  return [old && old.version > next.version ? old : next, ...rest].sort((a, b) => b.updatedMs - a.updatedMs);
}

const put = (qc: QueryClient, a: Artifact) => void qc.setQueryData<Artifact[]>(ARTIFACTS, (all) => merged(all, a));

/** One ear for all who show artifacts: a conversation has many cards, and each change is put in the list once. */
const ears = new WeakMap<QueryClient, { users: number; off: () => void }>();
function useArtifactNews() {
  const qc = useQueryClient();
  useEffect(() => {
    let ear = ears.get(qc);
    if (!ear) {
      const stop = api.onArtifact(({ saved: _, ...artifact }: ArtifactEvent) => {
        if (qc.getQueryData(ARTIFACTS)) put(qc, artifact);
        else void qc.invalidateQueries({ queryKey: ARTIFACTS });
      });
      ears.set(qc, (ear = { users: 0, off: () => void stop.then((off) => off()) }));
    }
    const mine = ear;
    mine.users += 1;
    return () => {
      mine.users -= 1;
      if (mine.users) return;
      ears.delete(qc);
      mine.off();
    };
  }, [qc]);
}

/** What `pick` takes from the list; whoever asks is drawn anew only when that changes. `pick` has to stay the same function. */
function usePicked<T>(pick: (all: Artifact[]) => T, lockedHere?: boolean) {
  // A locked Desk answers nothing; what changed meanwhile is read once it is open.
  const lockedAbove = useDeskLocked();
  const locked = lockedHere ?? lockedAbove;
  useArtifactNews();
  const { data, isSuccess, error } = useQuery({ queryKey: ARTIFACTS, enabled: !locked, queryFn: () => api.artifactList(), retry: false, select: pick });
  return { data, ready: isSuccess, error: error ? String(error) : "" };
}

const everything = (all: Artifact[]) => all;
/** Every artifact, from the one saved last. */
export function useArtifacts(): { artifacts: Artifact[]; ready: boolean; error: string; put: (a: Artifact) => void } {
  const qc = useQueryClient();
  const { data, ...rest } = usePicked(everything);
  return { artifacts: data ?? NONE, ...rest, put: (a) => put(qc, a) };
}

export function useArtifact(id: string) {
  const { data, ...rest } = usePicked(useCallback((all: Artifact[]) => all.find((a) => a.id === id) ?? null, [id]));
  return { artifact: data ?? undefined, ...rest };
}

const waitingIn = (all: Artifact[]) => all.filter((a) => a.state === "review").length;
/** How many mockups of all projects wait for the owner. `locked`: the Shell stands above the lock context. */
export const useMockupsWaiting = (locked: boolean): number => usePicked(waitingIn, locked).data ?? 0;

/** What a conversation needs of the list: the artifacts its session saved as files, and the newest version of any of them. */
export function useSessionArtifacts(tile: string | null) {
  const qc = useQueryClient();
  const { data } = usePicked(useCallback((all: Artifact[]) => (tile ? all.filter((a) => a.versions.some((v) => v.author.via === "file" && v.author.tile === tile)) : NONE), [tile]));
  const newestOf = useCallback(
    async (id: string) => (await qc.ensureQueryData({ queryKey: ARTIFACTS, queryFn: () => api.artifactList(), retry: false })).find((a) => a.id === id)?.version,
    [qc],
  );
  return { artifacts: data ?? NONE, newestOf };
}

// ── Where an artifact is shown: in the panel beside the conversation, or in the window over any screen ──

export type Place = "panel" | "window";
interface Shown {
  id: string;
  place: Place;
  /** The version to begin with; without it the newest. */
  version?: number;
}
interface Showing {
  shown: Shown | null;
  /** A screen with the panel is on now. */
  beside: boolean;
  /** Where the owner opened one last. */
  chosen: Place;
}

const PLACE = "desk2.artifact.place";
const remembered = (): Place => {
  try {
    return localStorage.getItem(PLACE) === "window" ? "window" : "panel";
  } catch {
    return "panel";
  }
};

let showing: Showing = { shown: null, beside: false, chosen: remembered() };
let hosts = 0;
const listeners = new Set<() => void>();
const set = (patch: Partial<Showing>) => {
  showing = { ...showing, ...patch };
  listeners.forEach((fn) => fn());
};
/** Where one opens without being told: a screen without the panel has only the window. */
const usual = ({ beside, chosen }: Showing): Place => (beside ? chosen : "window");
const other = (place: Place): Place => (place === "panel" ? "window" : "panel");

/** With `place` the owner chose it, and Desk remembers that. */
export function openArtifact(id: string, place?: Place, version?: number): void {
  if (place) {
    try {
      localStorage.setItem(PLACE, place);
    } catch {
      /* The choice lasts until the restart. */
    }
  }
  set({ shown: { id, place: place ?? usual(showing), version }, chosen: place ?? showing.chosen });
}
/** Another one in the same place. */
export const switchArtifact = (id: string) => showing.shown && set({ shown: { id, place: showing.shown.place } });
export const closeArtifact = () => showing.shown && set({ shown: null });
/** The browser beside the conversation takes the place of the panel. */
export const closeArtifactPanel = () => showing.shown?.place === "panel" && closeArtifact();

/** Called by a screen that shows the panel. */
export function registerArtifactPanel(): () => void {
  hosts += 1;
  set({ beside: true });
  return () => {
    hosts -= 1;
    set({ beside: hosts > 0 });
  };
}

export const useShowing = () =>
  useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, () => showing);
export const useShownArtifact = (place: Place): Shown | null => {
  const { shown } = useShowing();
  return shown?.place === place ? shown : null;
};
/** The place that a plain click does not use, for the second button. */
export const otherPlace = (state: Showing): Place => other(usual(state));

export const PLACE_NAME: Record<Place, string> = { panel: "W panelu", window: "W dużym oknie" };

const onScreen = (id: string) =>
  (showing.shown?.id === id && (showing.shown.place === "window" || showing.beside)) ||
  [...document.querySelectorAll<HTMLElement>("[data-artifact]")].some((el) => el.dataset.artifact === id && (el.checkVisibility?.() ?? true));

/** The panel is only beside a conversation: go to the one that saved it, or to Rozmowy. */
export function useGoBeside(): (artifact: Artifact) => void {
  const navigate = useNavigate();
  return ({ versions }) => {
    const { tile } = versions[versions.length - 1].author;
    try {
      if (tile) sessionStorage.setItem("desk.focusSlug", tile);
    } catch {
      /* The screen opens on the session that was active. */
    }
    void navigate({ to: SCREEN_ROUTE[tile ? "sesje" : "rozmowa"] });
  };
}

/** Tells the owner about a new version, unless it is on the screen already. `wait`: a conversation shows its card with a delay. */
export function useArtifactNotice(quiet: boolean, wait = 4_000): void {
  const toast = useToast();
  const tr = useTr();
  const goBeside = useGoBeside();
  const timers = useRef(new Map<string, number>());
  const say = useRef<(e: ArtifactEvent) => void>(() => {});
  say.current = (e) => {
    if (quiet || onScreen(e.id)) return;
    const place = otherPlace(showing);
    toast([e.projectName, fill(tr(e.kind === "mockup" ? "Makieta „{n}” czeka na Twoją ocenę." : "„{n}” jest gotowe do obejrzenia."), e.name)].filter(Boolean).join(" · "), tr("Zobacz"), () => openArtifact(e.id), {
      label: tr(PLACE_NAME[place]),
      run: () => {
        openArtifact(e.id, place);
        if (place === "panel" && !showing.beside) goBeside(e);
      },
    });
  };
  useAppEvent(api.onArtifact, (e: ArtifactEvent) => {
    // Corrections come one after another: one notice is enough. A decision made in the meantime needs none.
    window.clearTimeout(timers.current.get(e.id));
    if (e.saved) timers.current.set(e.id, window.setTimeout(() => say.current(e), wait));
  });
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((id) => window.clearTimeout(id));
  }, []);
}

export const KIND_NAME: Record<ArtifactKind, string> = { mockup: "Makieta", document: "Dokument", other: "Inne" };
/** The badge and the dot of a state, and its name. */
export const STATE_LOOK: Record<ArtifactState, [badge: string, dot: string, name: string]> = {
  review: ["badge--amber", "dot--amber", "Do oceny"],
  accepted: ["badge--emerald", "dot--emerald", "Zaakceptowana"],
  changes: ["badge--rose", "dot--rose", "Do poprawy"],
  // Nobody waits for anything here: the plain grey ones.
  cancelled: ["", "", "Anulowana"],
};
