import type { Artifact, ArtifactEvent, ArtifactKind, ArtifactState } from "@desk2/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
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

/** Every artifact, from the one saved last. */
export function useArtifacts(): { artifacts: Artifact[]; ready: boolean; error: string; put: (a: Artifact) => void } {
  const qc = useQueryClient();
  // A locked Desk answers nothing; what changed meanwhile is read once it is open.
  const locked = useDeskLocked();
  const put = (a: Artifact) => void qc.setQueryData<Artifact[]>(ARTIFACTS, (all) => merged(all, a));
  const { data, isSuccess, error } = useQuery({ queryKey: ARTIFACTS, enabled: !locked, queryFn: () => api.artifactList(), retry: false });
  useAppEvent(api.onArtifact, ({ saved: _, ...artifact }: ArtifactEvent) => {
    if (qc.getQueryData(ARTIFACTS)) put(artifact);
    else void qc.invalidateQueries({ queryKey: ARTIFACTS });
  });
  return { artifacts: data ?? NONE, ready: isSuccess, error: error ? String(error) : "", put };
}

// ── The window over any screen ──

let shown: string | null = null;
const listeners = new Set<() => void>();
const show = (id: string | null) => {
  shown = id;
  listeners.forEach((fn) => fn());
};
export const openArtifact = (id: string) => show(id);
export const closeArtifact = () => show(null);
export const useShownArtifact = () =>
  useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, () => shown);

const onScreen = (id: string) =>
  shown === id || [...document.querySelectorAll<HTMLElement>("[data-artifact]")].some((el) => el.dataset.artifact === id && (el.checkVisibility?.() ?? true));

/** Tells the owner about a new version, unless it is on the screen already. `wait`: a conversation shows its card with a delay. */
export function useArtifactNotice(quiet: boolean, wait = 4_000): void {
  const toast = useToast();
  const tr = useTr();
  const timers = useRef(new Map<string, number>());
  const say = useRef<(e: ArtifactEvent) => void>(() => {});
  say.current = (e) => {
    if (quiet || onScreen(e.id)) return;
    toast(fill(tr(e.kind === "mockup" ? "Makieta „{n}” czeka na Twoją ocenę." : "„{n}” jest gotowe do obejrzenia."), e.name), tr("Zobacz"), () => openArtifact(e.id));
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
};
