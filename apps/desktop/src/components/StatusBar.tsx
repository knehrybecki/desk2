import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { routingApi, statusSegments } from "@/lib/routing";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { useTr } from "@/dc/useTr";

function segmentRoute(id: string): Screen | null {
  if (id.startsWith("usage-")) return "konta";
  if (id === "active") return "sesje";
  if (id === "servers") return "serwery";
  if (id === "docker") return "docker";
  if (id === "update") return "opcje";
  return null;
}

function segmentTone(id: string, text: string): string | undefined {
  if (id === "coffee") return "var(--amber)";
  if (id === "update") return "var(--accent)";
  if (id.startsWith("usage-")) {
    const pcts = [...text.matchAll(/(\d+)%/g)].map(m => Number(m[1]));
    const max = pcts.length ? Math.max(...pcts) : 0;
    if (max >= 90) return "var(--rose)";
    if (max >= 70) return "var(--amber)";
  }
  return undefined;
}

/** Read-only live data, independent of the currently open route. No demo fallbacks. */
export function StatusBar({ coffee, locked }: { coffee: string; locked: boolean }) {
  const desk = useDesk();
  const tr = useTr();
  const navigate = useNavigate();
  const enabled = isTauriRuntime() && !locked && desk.layout?.statusBar !== false;
  const { data: usage = [] } = useQuery({ queryKey: ["status-usage"], queryFn: () => api.usage(["claude", "codex", "gemini", "agy"]), enabled, refetchInterval: 60_000 });
  const { data: status } = useQuery({ queryKey: ["status-runtime"], queryFn: routingApi.status, enabled, refetchInterval: 30_000 });
  const { data: servers } = useQuery({ queryKey: ["status-servers"], queryFn: api.serversLoad, enabled, refetchInterval: 60_000 });
  const { data: docker } = useQuery({ queryKey: ["status-docker"], queryFn: api.dockerSnapshot, enabled, refetchInterval: 60_000, retry: false });
  if (!enabled) return null;
  const parts = statusSegments({
    usage,
    active: desk.states.filter(s => s.state === "working").length + (status?.activeBackground ?? 0),
    coffee,
    ports: status?.ports ?? [],
    servers: servers?.hosts.length ?? 0,
    containers: docker?.groups.flatMap(g => g.containers).filter(c => c.state === "running").length ?? 0,
    downloaded: status?.downloaded ?? null,
  }, tr);
  if (!parts.length) return null;

  const left = parts.filter(p => p.id === "active" || p.id.startsWith("usage-"));
  const right = parts.filter(p => p.id !== "active" && !p.id.startsWith("usage-"));

  const renderPart = (p: { id: string; text: string; title: string }) => {
    const target = segmentRoute(p.id);
    const tone = segmentTone(p.id, p.text);
    const dotClass = p.id === "active" ? "dot dot--emerald live-dot" : p.id === "update" ? "dot dot--accent" : p.id === "coffee" ? "dot dot--amber" : "";
    const content = (
      <>
        {dotClass && <span className={dotClass} aria-hidden="true" />}
        <span style={tone ? { color: tone } : undefined}>{p.text}</span>
      </>
    );
    return target ? (
      <button key={p.id} type="button" className="sbar-btn" title={p.title} onClick={() => void navigate({ to: SCREEN_ROUTE[target] })}>
        {content}
      </button>
    ) : (
      <span key={p.id} className="sbar-item" title={p.title}>{content}</span>
    );
  };

  return (
    <footer aria-label={tr("Pasek stanu")} className="statusbar desk-statusbar">
      <div className="statusbar-group">{left.map(renderPart)}</div>
      <div className="statusbar-group">{right.map(renderPart)}</div>
    </footer>
  );
}
