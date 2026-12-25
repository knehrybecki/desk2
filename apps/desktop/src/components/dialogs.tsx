import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentInfo, Project, RunTarget } from "@desk2/protocol";
import { isBrowserPreview } from "@/lib/runtime";
import { api } from "@/lib/api";
import { latestChangelogVersion, parseChangelog, releasesNewerThan, saveSeenRelease } from "@/lib/changelog";
import { agentName } from "@/lib/projectView";
import type { Screen } from "@/lib/nav";
import type { MessageKey } from "@/i18n";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { Dialog } from "@/components/ui/dialog";
import { Chip } from "@/components/ui/chip";
import { Seg } from "@/components/ui/seg";
import { IconButton } from "@/components/ui/button";
import { buildRunProjectOptions, resolveRunProjectPath } from "./runTargets";

/** "Nowy projekt" dialog (mockup dlg.isNew). */
export function NewProjectDialog({
  initialName,
  agents,
  projectsDir,
  onClose,
  onCreate,
  onClone,
  onOpen,
}: {
  initialName: string;
  agents: AgentInfo[];
  projectsDir: string;
  onClose: () => void;
  onCreate: (o: { name: string; agent: string; git: boolean; auto: boolean }) => void;
  onClone: (repo: string, name: string, agent: string) => void;
  /** The folder is already there: a session in it. */
  onOpen: (path: string, agent: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState(initialName);
  const options = (agents.length ? agents : [{ id: "claude" } as AgentInfo]).slice(0, 4);
  const [agent, setAgent] = useState(options[0].id);
  const [git, setGit] = useState(true);
  const [auto, setAuto] = useState(false);
  const { data: repos = [] } = useQuery({ queryKey: ["github-repos"], queryFn: () => api.githubRepos(), staleTime: 60_000 });
  const shown = name.trim() || "nowy-projekt";
  const dir = projectsDir.replace(/\/$/, "");
  /** Chosen to clone, while its folder needs another name. */
  const [repo, setRepo] = useState<string | null>(null);
  const qc = useQueryClient();
  const folder = (of: string) => ({ queryKey: ["existing-project", projectsDir, of], queryFn: () => api.existingProject(projectsDir, of), staleTime: 0 });
  const { data: existing = null } = useQuery({ ...folder(name.trim()), enabled: !!name.trim() });
  const submit = async () => {
    // Enter may come before the answer about the last letter: then the window says it first.
    const found = await qc.fetchQuery(folder(shown)).catch(() => null);
    if (found && found !== existing) return setName(shown);
    if (found) onOpen(found, agent);
    else if (repo) onClone(repo, shown, agent);
    else onCreate({ name: shown, agent, git, auto });
  };
  const pickRepo = async (fullName: string) => {
    if (repo === fullName) return setRepo(null);
    const own = fullName.split("/").pop() ?? fullName;
    if (!(await qc.fetchQuery(folder(own)).catch(() => null))) return onClone(fullName, own, agent);
    setRepo(fullName);
    setName(own);
  };

  return (
    <Dialog onClose={onClose} label={t("np.title")}>
      <div className="between">
        <div className="subheading">{t("np.title")}</div>
        <IconButton onClick={onClose} aria-label={t("common.cancel")}>✕</IconButton>
      </div>
      <label className="lbl">
        {t("np.name")}
        <input
          className="field"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          placeholder="sklep-landing"
        />
      </label>
      <div className="mono subtle" style={{ fontSize: 11 }}>{dir}/{shown}</div>
      {existing && (
        <div role="status" style={{ fontSize: 12 }}>{repo ? t("np.existsClone", { repo: repo.split("/").pop() ?? repo }) : t("np.exists")}</div>
      )}
      <div className="stack" style={{ gap: 6 }}>
        <span className="muted" style={{ fontSize: 11 }}>{t("np.gh")}</span>
        <div className="row wrap" style={{ gap: 6 }}>
          {repos.slice(0, 3).map((r) => (
            <Chip key={r.fullName} style={repo === r.fullName ? { color: "var(--cta-fg)", background: "var(--cta-bg)" } : undefined} aria-pressed={repo === r.fullName} onClick={() => void pickRepo(r.fullName)}>{r.fullName.split("/").pop()}</Chip>
          ))}
        </div>
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <span className="muted" style={{ fontSize: 11 }}>{t("np.agent")}</span>
        <Seg
          value={agent}
          onChange={setAgent}
          options={options.map((a) => ({ id: a.id, label: agentName(a.id) }))}
        />
      </div>
      {!existing && !repo && (
        <>
          <label className="check"><input type="checkbox" checked={git} onChange={() => setGit(!git)} />git init</label>
          <label className="check"><input type="checkbox" checked={auto} onChange={() => setAuto(!auto)} />{t("np.autostart")}</label>
        </>
      )}
      <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("common.cancel")}</button>
        <button type="button" className="btn-primary" onClick={() => void submit()}>{t(existing ? "np.openExisting" : repo ? "np.clone" : "np.create")}</button>
      </div>
    </Dialog>
  );
}

const NEWS: { n: number; screen: Screen; tag: "tagNew" | "tagChange" }[] = [
  { n: 1, screen: "glos", tag: "tagNew" },
  { n: 2, screen: "glos", tag: "tagNew" },
  { n: 3, screen: "opcje", tag: "tagNew" },
  { n: 4, screen: "opcje", tag: "tagNew" },
  { n: 5, screen: "opcje", tag: "tagChange" },
  { n: 6, screen: "start", tag: "tagChange" },
];

/** "Co nowego" dialog: bundled CHANGELOG entries newer than `layout.lastSeenVersion` in Tauri. */
export function NewsDialog({ onClose, onShow }: { onClose: () => void; onShow: (s: Screen) => void }) {
  const t = useT();
  const preview = isBrowserPreview();
  const { layout, updateLayout } = useDesk();
  const [showAll, setShowAll] = useState(false);
  const [saveError, setSaveError] = useState("");
  const { data: raw = "", isLoading, error } = useQuery({
    queryKey: ["changelog-text"],
    queryFn: () => api.changelogText(),
    enabled: !preview,
    staleTime: Infinity,
  });
  const releases = useMemo(() => parseChangelog(raw), [raw]);
  const lastSeen = layout?.lastSeenVersion ?? "";
  const latest = useMemo(() => latestChangelogVersion(releases), [releases]);
  const visible = useMemo(
    () => (showAll ? releases : releasesNewerThan(releases, lastSeen)),
    [releases, lastSeen, showAll],
  );
  const handleClose = async () => {
    try {
      if (!preview) await saveSeenRelease(latest, lastSeen, (version) => updateLayout({ lastSeenVersion: version }));
      onClose();
    } catch (e) { setSaveError(String(e)); }
  };

  return (
    <Dialog onClose={handleClose} className="news-dlg" label={t("news.title")}>
      <div className="between">
        <div>
          <div className="subheading">{t("news.title")}</div>
          <div className="muted" style={{ fontSize: 12 }}>
            {preview
              ? t("news.sub")
              : lastSeen
                ? t("news.lastSeen", { version: lastSeen })
                : t("news.bundled")}
          </div>
        </div>
        <button type="button" className="btn-ghost btn-sm" onClick={handleClose}>{t("common.close")}</button>
      </div>
      {preview ? (
        <div className="stack news-list">
          {NEWS.map((n) => (
            <div key={n.n} className="news-item">
              <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                <div className="row" style={{ gap: 8 }}>
                  <b>{t(`news.${n.n}.title` as MessageKey)}</b>
                  <span className={`badge ${n.tag === "tagNew" ? "badge--accent" : ""}`}>{t(`news.${n.tag}` as MessageKey)}</span>
                </div>
                <span className="muted" style={{ fontSize: 12 }}>{t(`news.${n.n}.text` as MessageKey)}</span>
              </div>
              <button type="button" className="btn-ghost btn-sm" onClick={() => onShow(n.screen)}>{t("common.show")}</button>
            </div>
          ))}
        </div>
      ) : (
        <div className="stack news-list">
          {saveError && <div role="alert" className="t-rose">{t("news.saveError", { error: saveError })}</div>}
          {isLoading && <div className="muted" style={{ fontSize: 12 }}>{t("news.loading")}</div>}
          {error && <div role="alert" className="t-rose" style={{ fontSize: 12 }}>{t("news.error", { error: String(error) })}</div>}
          {!isLoading && !error && visible.length === 0 && (
            <div className="between wrap" style={{ gap: 8 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                {latest
                  ? t("news.caughtUp", { version: lastSeen || latest })
                  : t("news.empty")}
              </span>
              {releases.length > 0 && !showAll && (
                <button type="button" className="btn-ghost btn-sm" onClick={() => setShowAll(true)}>{t("news.history")}</button>
              )}
            </div>
          )}
          {!isLoading && !error && visible.map((rel) => (
            <div key={rel.version} className="stack" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="mono ui-strong">{rel.version}</span>
                {rel.date && <span className="mono muted" style={{ fontSize: 12 }}>{rel.date}</span>}
              </div>
              {rel.sections.map((sec) => (
                <div key={sec.title} className="news-item" style={{ alignItems: "flex-start" }}>
                  <div className="stack" style={{ gap: 4, minWidth: 0 }}>
                    <span className={`badge ${sec.title.toLowerCase() === "added" ? "badge--accent" : ""}`}>{sec.title}</span>
                    <ul className="muted" style={{ margin: 0, paddingLeft: 16, fontSize: 12, lineHeight: 1.55 }}>
                      {sec.items.map((item, idx) => <li key={idx}>{item}</li>)}
                    </ul>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

/** ⌘U "Uruchom": picks a command discovered by backend `run_targets` and starts it in a session. */
export function RunTargetsDialog({
  projects,
  initialProjectPath,
  extraPaths = [],
  onClose,
  onRun,
}: {
  projects: Project[];
  initialProjectPath: string;
  extraPaths?: string[];
  onClose: () => void;
  onRun: (projectPath: string, target: RunTarget) => void;
}) {
  const t = useT();
  const projectOptions = useMemo(
    () => buildRunProjectOptions(projects, initialProjectPath, extraPaths),
    [projects, initialProjectPath, extraPaths],
  );
  const [selectedPath, setSelectedPath] = useState(
    () => initialProjectPath || projectOptions[0]?.path || "",
  );
  const projectPath = resolveRunProjectPath(projectOptions, selectedPath);
  const { data: targets = [], isLoading, error } = useQuery({
    queryKey: ["run-targets", projectPath],
    queryFn: () => api.runTargets(projectPath),
    enabled: Boolean(projectPath),
  });

  return (
    <Dialog onClose={onClose} label={t("run.title")}>
      <div className="between">
        <div className="subheading">{t("run.title")}</div>
        <IconButton onClick={onClose} aria-label={t("common.cancel")}>✕</IconButton>
      </div>
      {projectOptions.length > 0 && (
        <label className="lbl">
          {t("run.project")}
          <select
            className="field"
            value={projectPath}
            onChange={(e) => setSelectedPath(e.target.value)}
            aria-label={t("run.project")}
          >
            {projectOptions.map((p) => (
              <option key={p.path} value={p.path} title={p.path}>{p.name}</option>
            ))}
          </select>
        </label>
      )}
      <div className="stack" style={{ gap: 4, maxHeight: 320, overflow: "auto" }}>
        {isLoading && <div className="muted" style={{ padding: "12px 4px" }}>{t("run.loading")}</div>}
        {error && <div role="alert" className="t-rose" style={{ padding: "12px 4px" }}>{t("run.failed", { e: String(error) })}</div>}
        {!isLoading && !error && targets.length === 0 && (
          <div className="muted" style={{ padding: "12px 4px" }}>{t("run.empty")}</div>
        )}
        {!isLoading && !error && targets.map((target, idx) => (
          <button
            key={`${target.source}:${target.command}`}
            type="button"
            autoFocus={idx === 0}
            className="item between"
            style={{ width: "100%", textAlign: "left", padding: "8px 10px" }}
            onClick={() => onRun(projectPath, target)}
          >
            <span className="mono">{target.command}</span>
            <span className="muted" style={{ fontSize: 11 }}>{target.source}</span>
          </button>
        ))}
      </div>
      <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </Dialog>
  );
}
