import type { FlowDraftEvent, FlowRun, FlowView } from "@desk2/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { fill, flowKey, newer } from "./flowModel";

const FLOWS = ["flows"] as const;
const RUNS = ["flow-runs"] as const;

/** Listens to the app for as long as the component is there. */
export function useAppEvent<T>(on: (handler: (e: T) => void) => Promise<() => void>, handler: (e: T) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    let gone = false;
    let off: (() => void) | null = null;
    void on((e) => latest.current(e)).then((stop) => (gone ? stop() : void (off = stop)));
    return () => {
      gone = true;
      off?.();
    };
  }, [on]);
}

/** Every run, kept up to date by what the app says about it. */
export function useFlowRuns() {
  const qc = useQueryClient();
  useAppEvent(api.onFlowRun, (run) => {
    const isNew = !qc.getQueryData<FlowRun[]>(RUNS)?.some((r) => r.id === run.id);
    qc.setQueryData<FlowRun[]>(RUNS, (all) => newer(all, run));
    if (isNew) void qc.invalidateQueries({ queryKey: FLOWS });
  });
  // A locked Desk answers nothing; what changed meanwhile is read once it is open.
  const locked = useDeskLocked();
  return useQuery({
    queryKey: RUNS,
    enabled: !locked,
    // An event may have come while the list was on its way.
    queryFn: async () => (await api.flowRuns()).reduce((all, run) => newer(all, run), qc.getQueryData<FlowRun[]>(RUNS) ?? []),
    retry: false,
  });
}

/** Every workflow and its runs. */
export function useFlows(): { flows: FlowView[]; runs: FlowRun[]; ready: boolean; error: string } {
  const qc = useQueryClient();
  const locked = useDeskLocked();
  const flows = useQuery({ queryKey: FLOWS, enabled: !locked, queryFn: () => api.flowList(), retry: false });
  const runs = useFlowRuns();
  useAppEvent(api.onFlowDraft, () => void qc.invalidateQueries({ queryKey: FLOWS }));
  useAppEvent<void>(api.onFlowPlan, () => void qc.invalidateQueries({ queryKey: FLOWS }));
  const error = flows.error ?? runs.error;
  return { flows: flows.data ?? [], runs: runs.data ?? [], ready: flows.isSuccess && runs.isSuccess, error: error ? String(error) : "" };
}

/** Shows a session on the Sessions screen, in its terminal when asked to. */
export function useOpenSession(): (slug: string | null | undefined, view?: "term") => Promise<void> {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const tr = useTr();
  const { hiddenSessions, restoreSessionTiles, setActiveSlug } = useDesk();
  return useCallback(
    async (slug, view) => {
      const all = await qc.fetchQuery({ queryKey: ["sessions"], queryFn: () => api.listSessions(), staleTime: 0 });
      if (!slug || !all.some((s) => s.slug === slug)) {
        toast(tr("Ta sesja jest już zamknięta."));
        return;
      }
      if (view) sessionTileViews.set(slug, view);
      if (hiddenSessions.some((s) => s.slug === slug)) await restoreSessionTiles([slug]);
      else setActiveSlug(slug);
      void navigate({ to: SCREEN_ROUTE.sesje });
    },
    [hiddenSessions, navigate, qc, restoreSessionTiles, setActiveSlug, toast, tr],
  );
}

const cardShown = (key: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-flow]")].some((el) => el.dataset.flow === key && (el.checkVisibility?.() ?? true));

/** Tells the owner about a new workflow, unless it is on the screen already. `wait`: a conversation shows its card with a delay. */
export function useDraftNotice(quiet: boolean, wait = 4_000): void {
  const navigate = useNavigate();
  const toast = useToast();
  const tr = useTr();
  const say = useRef<(e: FlowDraftEvent) => void>(() => {});
  say.current = (e) => {
    if (quiet || cardShown(flowKey(e))) return;
    toast(fill(tr("Workflow „{n}” czeka na Twoje sprawdzenie."), e.name), tr("Zobacz"), () => void navigate({ to: SCREEN_ROUTE.workflow, search: { flow: e.id, project: e.project } }));
  };
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    const timers = new Map<string, number>();
    void api
      .onFlowDraft((e) => {
        // Corrections come one after another: one notice is enough.
        window.clearTimeout(timers.get(flowKey(e)));
        timers.set(flowKey(e), window.setTimeout(() => say.current(e), wait));
      })
      .then((stop) => (gone ? stop() : void (off = stop)));
    return () => {
      gone = true;
      off?.();
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [wait]);
}

/** One command at a time; what went wrong is shown, in a toast or by `fail`. Resolves to whether it worked. */
export function useCommand(fail?: (text: string) => void): { busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean> } {
  const toast = useToast();
  const qc = useQueryClient();
  const show = useRef(fail ?? toast);
  show.current = fail ?? toast;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const run = useCallback(
    async (work: () => Promise<unknown>) => {
      if (pending.current) return false;
      pending.current = true;
      setBusy(true);
      try {
        await work();
        return true;
      } catch (e) {
        show.current(e instanceof Error ? e.message : String(e));
        // It may have been refused because the file is not what the owner sees.
        void qc.invalidateQueries({ queryKey: FLOWS });
        return false;
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [qc],
  );
  return { busy, run };
}

/** The time, moving on every half a minute. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
