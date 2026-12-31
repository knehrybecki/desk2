import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { api, isTauriRuntime } from "@/lib/api";
import { routingApi, statusSegments, type StatusSegment } from "@/lib/routing";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { WakeChip } from "@/state/wake";
import { useTr } from "@/dc/useTr";
import { AgentAvatar } from "./AgentAvatar";
import { CpuChip } from "./CpuPanel";
import { useThermal, useThermalNews } from "./thermalStatus";
import { WorkChip } from "./WorkPanel";
import { BackgroundChip } from "./BackgroundPanel";
import { useWork } from "./workStatus";

function segmentRoute(id: string): Screen | null {
  if (id.startsWith("usage-")) return "konta";
  if (id === "coffee") return "opcje";
  if (id === "active") return "sesje";
  if (id === "ports" || id === "servers") return "serwery";
  if (id === "docker") return "docker";
  if (id === "update") return "opcje";
  return null;
}

function segmentTone(p: StatusSegment): string | undefined {
  if (p.id === "coffee") return "var(--amber)";
  if (p.id === "update") return "var(--accent)";
  if (typeof p.maxPercent === "number") {
    if (p.maxPercent >= 90) return "var(--rose)";
    if (p.maxPercent >= 70) return "var(--amber)";
  }
  return undefined;
}

function avatarForAgent(agent: string): string {
  if (agent === "agy") return "gemini";
  return agent;
}

/** The sessions say `antigravity` or `gemini` for the program that the limits call `agy`. */
const limitAgent = (agent: string) => (agent === "antigravity" || agent === "gemini" ? "agy" : agent);

/** Read-only live data, independent of the currently open route. No demo fallbacks. */
export function StatusBar({ coffee, locked }: { coffee: string; locked: boolean }) {
  const desk = useDesk();
  const tr = useTr();
  const navigate = useNavigate();
  const awake = isTauriRuntime() && !locked;
  const enabled = awake && desk.layout?.statusBar !== false;
  const freshRef = useRef(false);
  const usageQuery = useQuery({
    queryKey: ["status-usage"],
    queryFn: () => {
      const fresh = freshRef.current;
      freshRef.current = false;
      return api.usage(["claude", "codex", "agy", "cursor", "opencode"], fresh);
    },
    enabled,
    refetchInterval: 60_000,
  });
  const usage = usageQuery.data ?? [];
  const { data: status } = useQuery({ queryKey: ["status-runtime"], queryFn: routingApi.status, enabled, refetchInterval: 30_000 });
  const { data: servers } = useQuery({ queryKey: ["status-servers"], queryFn: api.serversLoad, enabled, refetchInterval: 60_000 });
  const { data: docker } = useQuery({ queryKey: ["status-docker"], queryFn: () => api.dockerSnapshot(), enabled, refetchInterval: 60_000, retry: false });
  const { data: thermal } = useThermal(awake);
  useThermalNews(awake ? thermal : null);
  const { data: work } = useWork(enabled);
  // Also with the bar turned off: after an emergency stop this is where the work resumes.
  if (!enabled && !(awake && thermal?.halted)) return null;
  const parts = statusSegments({
    usage,
    active: desk.states.filter(s => s.state === "working").length + (status?.activeBackground ?? 0),
    coffee,
    ports: status?.ports ?? [],
    servers: servers?.hosts.length ?? 0,
    containers: docker?.groups.flatMap(g => g.containers).filter(c => c.state === "running").length ?? 0,
    downloaded: status?.downloaded ?? null,
  }, tr);
  const heat = work ? <WorkChip work={work} heat={thermal ?? null} /> : thermal && (thermal.celsius !== null || thermal.halted) ? <CpuChip status={thermal} /> : null;

  const working = new Set(desk.states.filter(s => s.state === "working").map(s => s.slug));
  const atWork = new Set(desk.sessions.filter(s => working.has(s.slug)).map(s => limitAgent(s.agent)));
  const usageParts = parts.filter(p => p.id.startsWith("usage-"));
  const rightParts = parts.filter(p => !p.id.startsWith("usage-"));

  const renderPart = (p: StatusSegment) => {
    const target = segmentRoute(p.id);
    const tone = segmentTone(p);
    const dotClass = p.id === "active" ? "dot dot--emerald is-work" : p.id === "update" ? "dot dot--accent" : p.id === "coffee" ? "dot dot--amber" : "";
    const content = (
      <>
        {p.agent && <AgentAvatar id={avatarForAgent(p.agent)} size="xs" live={atWork.has(p.agent)} />}
        {p.agent && atWork.has(p.agent) && <span className="sr-only">{tr("pracuje")}</span>}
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
      <div className="statusbar-group">
        {usageParts.length > 0 && (
          <>
            <span className="sbar-label">{tr("Zużyte")}</span>
            {usageParts.map(renderPart)}
            <button
              type="button"
              className="sbar-btn sbar-refresh"
              aria-label={tr("Odśwież limity")}
              title={tr("Odśwież limity")}
              disabled={usageQuery.isFetching}
              onClick={() => {
                freshRef.current = true;
                void usageQuery.refetch();
              }}
            >
              <RefreshCw size={11} className={usageQuery.isFetching ? "is-loading-icon" : undefined} aria-hidden="true" />
            </button>
          </>
        )}
        {heat}
      </div>
      <div className="statusbar-group"><WakeChip />{rightParts.filter((p) => p.id === "active").map(renderPart)}<BackgroundChip />{rightParts.filter((p) => p.id !== "active").map(renderPart)}</div>
    </footer>
  );
}
