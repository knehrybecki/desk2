import { useQuery } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { routingApi, statusSegments } from "@/lib/routing";
import { useDesk } from "@/state/deskContext";
import { useTr } from "@/dc/useTr";

/** Read-only live data, independent of the currently open route. No demo fallbacks. */
export function StatusBar({ coffee, locked }: { coffee: string; locked: boolean }) {
  const desk = useDesk();
  const tr = useTr();
  const enabled = isTauriRuntime() && !locked && desk.layout?.statusBar !== false;
  const { data: usage = [] } = useQuery({ queryKey: ["status-usage"], queryFn: () => api.usage(["claude", "codex", "gemini", "agy"]), enabled, refetchInterval: 60_000 });
  const { data: status } = useQuery({ queryKey: ["status-runtime"], queryFn: routingApi.status, enabled, refetchInterval: 30_000 });
  const { data: servers } = useQuery({ queryKey: ["status-servers"], queryFn: api.serversLoad, enabled, refetchInterval: 60_000 });
  const { data: docker } = useQuery({ queryKey: ["status-docker"], queryFn: api.dockerSnapshot, enabled, refetchInterval: 60_000, retry: false });
  if (!enabled) return null;
  const parts = statusSegments({ usage, active: desk.states.filter(s => s.state === "working").length + (status?.activeBackground ?? 0),
    coffee, ports: status?.ports ?? [], servers: servers?.hosts.length ?? 0,
    containers: docker?.groups.flatMap(g => g.containers).filter(c => c.state === "running").length ?? 0,
    downloaded: status?.downloaded ?? null }, tr);
  if (!parts.length) return null;
  return <footer aria-label={tr("Pasek stanu")} className="surface-2 caption muted" style={{ display: "flex", flexShrink: 0, gap: 16, padding: "5px 12px", overflowX: "auto", borderTop: "1px solid var(--hairline)", whiteSpace: "nowrap" }}>
    {parts.map(p => <span key={p.id} title={p.title}>{p.text}</span>)}
  </footer>;
}
