import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import type { EveningView } from "@desk2/protocol";
import { api } from "@/lib/api";
import { isTauriRuntime } from "@/lib/runtime";

const KEY = ["evening"];

export interface Evening {
  view: EveningView;
  start: (hour: number, lid: boolean) => Promise<void>;
  end: () => Promise<void>;
}

/** "Done for today": Rust alone knows whether it is silent. `undefined` until it has said so. */
export function useEvening(): Evening | undefined {
  const qc = useQueryClient();
  // The battery moves by itself.
  const { data } = useQuery({ queryKey: KEY, queryFn: () => api.eveningView(), refetchInterval: 30_000 });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const off = listen("evening://changed", () => { void qc.invalidateQueries({ queryKey: KEY }); });
    return () => void off.then((stop) => stop()).catch(() => {});
  }, [qc]);
  return useMemo(() => data && {
    view: data,
    start: async (hour, lid) => { qc.setQueryData(KEY, await api.eveningStart(hour, lid)); },
    end: async () => { qc.setQueryData(KEY, await api.eveningEnd()); },
  }, [data, qc]);
}
