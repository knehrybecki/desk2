import type { FlowRun, FlowView } from "@desk2/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { newer } from "./flowModel";

const FLOWS = ["flows"] as const;
const RUNS = ["flow-runs"] as const;

/** Every workflow and its runs, kept up to date by what the app says about them. */
export function useFlows(): { flows: FlowView[]; runs: FlowRun[]; ready: boolean; error: string } {
  const qc = useQueryClient();
  const flows = useQuery({ queryKey: FLOWS, queryFn: () => api.flowList(), retry: false });
  const runs = useQuery({
    queryKey: RUNS,
    // An event may have come while the list was on its way.
    queryFn: async () => (await api.flowRuns()).reduce((all, run) => newer(all, run), qc.getQueryData<FlowRun[]>(RUNS) ?? []),
    retry: false,
  });
  useEffect(() => {
    let gone = false;
    const off: (() => void)[] = [];
    const keep = (stop: () => void) => (gone ? stop() : void off.push(stop));
    void api
      .onFlowRun((run) => {
        const isNew = !qc.getQueryData<FlowRun[]>(RUNS)?.some((r) => r.id === run.id);
        qc.setQueryData<FlowRun[]>(RUNS, (all) => newer(all, run));
        if (isNew) void qc.invalidateQueries({ queryKey: FLOWS });
      })
      .then(keep);
    void api.onFlowDraft(() => void qc.invalidateQueries({ queryKey: FLOWS })).then(keep);
    return () => {
      gone = true;
      off.forEach((stop) => stop());
    };
  }, [qc]);
  const error = flows.error ?? runs.error;
  return { flows: flows.data ?? [], runs: runs.data ?? [], ready: flows.isSuccess && runs.isSuccess, error: error ? String(error) : "" };
}

/** Shows a session on the Sessions screen. */
export function useOpenSession(): (slug: string | null | undefined) => Promise<void> {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const tr = useTr();
  const { hiddenSessions, restoreSessionTiles, setActiveSlug } = useDesk();
  return useCallback(
    async (slug) => {
      const all = await qc.fetchQuery({ queryKey: ["sessions"], queryFn: () => api.listSessions(), staleTime: 0 });
      if (!slug || !all.some((s) => s.slug === slug)) {
        toast(tr("Ta sesja jest już zamknięta."));
        return;
      }
      if (hiddenSessions.some((s) => s.slug === slug)) await restoreSessionTiles([slug]);
      else setActiveSlug(slug);
      void navigate({ to: SCREEN_ROUTE.sesje });
    },
    [hiddenSessions, navigate, qc, restoreSessionTiles, setActiveSlug, toast, tr],
  );
}

/** One command at a time; what went wrong is shown. Resolves to whether it worked. */
export function useCommand(): { busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean> } {
  const toast = useToast();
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
        toast(e instanceof Error ? e.message : String(e));
        return false;
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [toast],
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
