import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import type { EveningMove, EveningStartOptions, EveningView } from "@desk2/protocol";
import { api } from "@/lib/api";
import { isTauriRuntime } from "@/lib/runtime";

const KEY = ["evening"];

export interface Evening {
  view: EveningView;
  /** `moves`: the accounts whose sessions may go on at another one this night. `options`: timed away mode and recorded reversible default decisions. */
  start: (hour: number, lid: boolean, moves?: EveningMove[], options?: EveningStartOptions) => Promise<void>;
  end: () => Promise<void>;
}

/** The silence that goes on, for what Desk does in it. Only in the window that does it. */
export function useNight(enabled: boolean): EveningView["night"] {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: KEY, queryFn: () => api.eveningView(), refetchInterval: 30_000, enabled, select: (view) => view.night });
  useChanges(qc, enabled);
  return (enabled && data) || null;
}

function useChanges(qc: QueryClient, enabled = true) {
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) return;
    const off = listen("evening://changed", () => { void qc.invalidateQueries({ queryKey: KEY }); });
    return () => void off.then((stop) => stop()).catch(() => {});
  }, [qc, enabled]);
}

/** "Done for today": Rust alone knows whether it is silent. `undefined` until it has said so. */
export function useEvening(): Evening | undefined {
  const qc = useQueryClient();
  // The battery moves by itself.
  const { data } = useQuery({ queryKey: KEY, queryFn: () => api.eveningView(), refetchInterval: 30_000 });
  useChanges(qc);
  return useMemo(() => data && {
    view: data,
    start: async (hour, lid, moves, options) => { qc.setQueryData(KEY, await api.eveningStart(hour, lid, moves, options)); },
    end: async () => { qc.setQueryData(KEY, await api.eveningEnd()); },
  }, [data, qc]);
}
