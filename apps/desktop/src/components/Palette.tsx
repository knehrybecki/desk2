import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { AgentInfo, Project, SessionInfo, SessionState } from "@desk2/protocol";
import { fmtHint, fmtKey } from "@/lib/platform";
import { agentName, projectColor, projectStatus, type ProjectStatus } from "@/lib/projectView";
import { useT } from "@/state/prefs";

export interface PaletteAction {
  id: string;
  label: string;
  key: string;
  run: () => void;
  /** More words that find it. With them it is on the list only once something is typed. */
  words?: string;
}

interface PaletteProps {
  projects: Project[];
  /** Projects removed from the list: found only by typing their name; opening one brings it back. */
  hiddenProjects?: Project[];
  sessions: SessionInfo[];
  states: SessionState[];
  /** The sessions whose chat has something in the background. */
  works?: ReadonlySet<string>;
  colors: Record<string, number>;
  projectColors?: Record<string, string>;
  autostart: string[];
  agents: AgentInfo[];
  actions: PaletteAction[];
  locked?: boolean;
  onOpenProject: (path: string, agentId: string, label: string) => void;
  onToggleAuto: (project: Project) => void;
  onKill: (project: Project) => void;
  onNewProject: (name: string) => void;
  onClose: () => void;
}

const STATE_COLOR: Record<ProjectStatus, string> = {
  working: "var(--emerald)",
  background: "var(--emerald)",
  waiting: "var(--amber)",
  idle: "var(--accent)",
  none: "var(--fg-subtle)",
};

/** Pure guard used by Palette keyboard handling so locked screens never invoke callbacks. */
export function shouldHandlePaletteKey(locked: boolean): boolean {
  return !locked;
}

/** ⌘P command palette (mockup `.palette`): projects, then actions. */
export function Palette(props: PaletteProps) {
  const t = useT();
  const { projects, sessions, states, colors, autostart, agents, actions } = props;
  const [query, setQuery] = useState("");
  const [agentIdx, setAgentIdx] = useState(0);
  /** The row that the keys act on: the projects first, then the actions. */
  const [picked, setPicked] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!props.locked) inputRef.current?.focus();
  }, [props.locked]);

  // Tab cycles the agents that can start now; the catalog has many that are not installed.
  const startable = agents.filter((a) => a.installed);
  const agentList = startable.length ? startable : [{ id: "claude", installed: true } as AgentInfo];
  const agent = agentList[agentIdx % agentList.length];
  const q = query.trim().toLowerCase();

  const removed = props.hiddenProjects;
  const shownProjects = useMemo(
    () => (q ? [...projects, ...(removed ?? [])].filter((p) => p.name.toLowerCase().includes(q)).slice(0, 30) : projects.slice(0, 6)),
    [projects, removed, q],
  );
  const isRemoved = (p: Project) => Boolean(removed?.includes(p));
  const shownActions = useMemo(() => actions.filter((a) => (q ? `${a.label} ${a.words ?? ""}`.toLowerCase().includes(q) : a.words === undefined)), [actions, q]);

  const count = shownProjects.length + shownActions.length;
  // The list may get shorter while it is open.
  const selected = Math.min(picked, Math.max(0, count - 1));
  const project: Project | undefined = shownProjects[selected];
  const move = (by: number) => {
    if (!count) return;
    const next = (selected + by + count) % count;
    setPicked(next);
    listRef.current?.querySelector(`#pal-row-${next}`)?.scrollIntoView?.({ block: "nearest" });
  };
  const row = (i: number) => ({ id: `pal-row-${i}`, role: "option", "aria-selected": i === selected, onMouseMove: () => setPicked(i) });

  const open = (p: Project) => {
    if (props.locked) return;
    props.onOpenProject(p.path, agent.id, agentName(agent.id));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!shouldHandlePaletteKey(Boolean(props.locked))) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      setAgentIdx((i) => (i + 1) % agentList.length);
    } else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Escape") {
      props.onClose();
    } else if (e.key === "Enter") {
      if (e.metaKey && project) {
        if (!isRemoved(project)) props.onToggleAuto(project);
      }
      else if (project) open(project);
      else if (count) shownActions[selected - shownProjects.length].run();
      else props.onNewProject(query);
    } else if (e.key === "Backspace" && e.metaKey && project) {
      e.preventDefault();
      props.onKill(project);
    }
  };

  const stText: Record<ProjectStatus, string> = {
    working: t("pal.working"),
    background: t("pal.background"),
    waiting: t("pal.waiting"),
    idle: t("pal.idle"),
    none: t("pal.none"),
  };

  return (
    <div className="scrim" onClick={props.onClose}>
      <div className="palette" onClick={(e) => e.stopPropagation()}>
        <div style={{ padding: 12, borderBottom: "1px solid var(--hairline)", display: "flex", gap: 10, alignItems: "center" }}>
          <Search size={16} strokeWidth={1.75} className="muted" style={{ flex: "none" }} aria-hidden="true" />
          <input
            ref={inputRef}
            autoCorrect="off"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPicked(0);
              listRef.current?.scrollTo?.({ top: 0 });
            }}
            onKeyDown={onKeyDown}
            placeholder={t("pal.placeholder")}
            aria-label={t("pal.placeholder")}
            role="combobox"
            aria-expanded
            aria-controls="pal-rows"
            aria-activedescendant={count ? `pal-row-${selected}` : undefined}
            style={{ flex: 1 }}
          />
          <button type="button" className="badge badge--claude" onClick={() => setAgentIdx((i) => (i + 1) % agentList.length)} title="Tab">
            {t("pal.agent")}: {agentName(agent.id)} ⇥
          </button>
        </div>
        <div ref={listRef} id="pal-rows" role="listbox" aria-label={t("pal.placeholder")} style={{ padding: 8, display: "flex", flexDirection: "column", gap: 2, maxHeight: "min(430px, calc(100vh - 210px))", overflow: "auto" }}>
          {shownProjects.length > 0 && (
            <div className="overline" style={{ padding: "6px 10px" }}>{t("pal.projects")}</div>
          )}
          {shownProjects.map((p, i) => {
            const status = projectStatus(p.path, sessions, states, props.works);
            const auto = autostart.includes(p.path);
            return (
              <div key={p.path} {...row(i)} className="item" style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 10px" }}>
                <button
                  type="button"
                  onClick={() => open(p)}
                  style={{ flex: 1, display: "flex", alignItems: "center", gap: 10, textAlign: "left", minWidth: 0 }}
                >
                  <span className="proj-dot" style={{ background: projectColor(p, colors, props.projectColors) }} />
                  <span className="pal-name">{p.name}</span>
                  <span className="pal-path mono subtle">{p.path}</span>
                </button>
                <span className="mono" style={{ flex: "none", whiteSpace: "nowrap", fontSize: 11, color: STATE_COLOR[status] }}>{isRemoved(p) ? t("pal.removed") : stText[status]}</span>
                {!isRemoved(p) && <button
                  type="button"
                  className="icon-btn"
                  aria-pressed={auto}
                  onClick={() => props.onToggleAuto(p)}
                  title={`${t("pal.autostart")} (${fmtKey("⌘↵")})`}
                  aria-label={t("pal.autostart")}
                  style={{ color: auto ? "var(--amber)" : "var(--fg-subtle)" }}
                >
                  ★
                </button>}
                {status !== "none" && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => props.onKill(p)}
                    title={`${t("pal.kill")} (${fmtKey("⌘⌫")})`}
                    aria-label={t("pal.kill")}
                  >
                    ✕
                  </button>
                )}
              </div>
            );
          })}
          {shownActions.length > 0 && (
            <div className="overline" style={{ padding: "10px 10px 6px" }}>{t("pal.actions")}</div>
          )}
          {shownActions.map((a, i) => (
            <button key={a.id} {...row(shownProjects.length + i)} type="button" className="item" onClick={a.run}>
              <span>{a.label}</span>
              <span className="kbd">{a.key ? fmtKey(a.key) : "·"}</span>
            </button>
          ))}
          {shownProjects.length === 0 && shownActions.length === 0 && (
            <div className="muted" style={{ padding: "16px 10px" }}>{t("pal.empty")}</div>
          )}
        </div>
        <div className="mono subtle" style={{ padding: "8px 12px", borderTop: "1px solid var(--hairline)", fontSize: 11 }}>
          {fmtHint(t("pal.hint"))}
        </div>
      </div>
    </div>
  );
}
