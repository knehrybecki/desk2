import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Folder, Play } from "lucide-react";
import type { AgentInfo, Project, RunTarget } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { agentName } from "@/lib/projectView";
import { useT } from "@/state/prefs";
import { Dialog, DialogFoot } from "@/components/ui/dialog";
import { Chip } from "@/components/ui/chip";
import { Seg } from "@/components/ui/seg";
import { ButtonSpinner } from "@/components/ui/button";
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
  onPickFolder,
}: {
  initialName: string;
  agents: AgentInfo[];
  projectsDir: string;
  onClose: () => void;
  onCreate: (o: { name: string; agent: string; git: boolean; auto: boolean }) => void | string | null | Promise<void | string | null>;
  onClone: (repo: string, name: string, agent: string) => void | string | null | Promise<void | string | null>;
  /** The folder is already there: a session in it. */
  onOpen: (path: string, agent: string) => void;
  /** Optional override for choosing an existing folder (defaults to Tauri directory dialog). */
  onPickFolder?: () => Promise<string | null>;
}) {
  const t = useT();
  const [name, setName] = useState(initialName);
  const options = (agents.length ? agents : [{ id: "claude" } as AgentInfo]).slice(0, 4);
  const [agent, setAgent] = useState(options[0].id);
  const [git, setGit] = useState(true);
  const [auto, setAuto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: repos = [] } = useQuery({ queryKey: ["github-repos"], queryFn: () => api.githubRepos(), staleTime: 60_000 });
  const hasSlash = /[/\\]/.test(name);
  const shown = name.trim() || "nowy-projekt";
  const dir = projectsDir.replace(/[\\/]+$/, "");
  /** Chosen to clone, while its folder needs another name. */
  const [repo, setRepo] = useState<string | null>(null);
  const qc = useQueryClient();
  const folder = (of: string) => ({ queryKey: ["existing-project", projectsDir, of], queryFn: () => api.existingProject(projectsDir, of), staleTime: 0 });
  const { data: existing = null } = useQuery({ ...folder(name.trim()), enabled: !!name.trim() && !hasSlash });
  const submit = async () => {
    if (busy || hasSlash) return;
    setError(null);
    // Enter may come before the answer about the last letter: then the window says it first.
    const found = await qc.fetchQuery(folder(shown)).catch(() => null);
    if (found && found !== existing) return setName(shown);
    if (found) {
      onOpen(found, agent);
      return;
    }
    setBusy(true);
    try {
      const res = repo
        ? await onClone(repo, shown, agent)
        : await onCreate({ name: shown, agent, git, auto });
      if (typeof res === "string" && res) setError(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const chooseExistingFolder = async () => {
    if (busy) return;
    setError(null);
    try {
      const picked = onPickFolder
        ? await onPickFolder()
        : isTauriRuntime()
          ? await import("@tauri-apps/plugin-dialog").then(({ open }) =>
              open({ directory: true, multiple: false, defaultPath: projectsDir || undefined, title: t("np.pickFolder") }),
            )
          : null;
      if (typeof picked === "string" && picked.trim()) {
        onOpen(picked, agent);
      }
    } catch (e) {
      setError(String(e));
    }
  };
  const pickRepo = async (fullName: string) => {
    if (repo === fullName) return setRepo(null);
    const own = fullName.split("/").pop() ?? fullName;
    if (!(await qc.fetchQuery(folder(own)).catch(() => null))) return onClone(fullName, own, agent);
    setRepo(fullName);
    setName(own);
  };

  return (
    <Dialog
      onClose={onClose}
      label={t("np.title")}
      title={t("np.title")}
      tone="plain"
      icon={<Folder size={18} strokeWidth={1.8} aria-hidden="true" />}
      closeLabel={t("common.cancel")}
    >
      <label className="lbl">
        {t("np.name")}
        <input
          className="field"
          autoFocus
          autoCorrect="off"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          aria-invalid={hasSlash ? "true" : undefined}
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          placeholder="sklep-landing"
        />
      </label>
      {!hasSlash && <div className="mono subtle" style={{ fontSize: 11 }}>{dir}/{shown}</div>}
      {hasSlash && (
        <div role="alert" className="field-err">
          <AlertTriangle size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>{t("np.noSlash")}</span>
        </div>
      )}
      {!hasSlash && existing && (
        <div role="status" style={{ fontSize: 12 }}>{repo ? t("np.existsClone", { repo: repo.split("/").pop() ?? repo }) : t("np.exists")}</div>
      )}
      {(onPickFolder || isTauriRuntime()) && (
        <div>
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => void chooseExistingFolder()}>
            <Folder size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("np.pickFolder")}
          </button>
        </div>
      )}
      <div className="stack" style={{ gap: 6 }}>
        <span className="muted" style={{ fontSize: 11 }}>{t("np.gh")}</span>
        <div className="row wrap" style={{ gap: 6 }}>
          {repos.slice(0, 3).map((r) => (
            <Chip key={r.fullName} aria-pressed={repo === r.fullName} onClick={() => void pickRepo(r.fullName)}>{r.fullName.split("/").pop()}</Chip>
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
        <div className="dlg-two">
          <label className="check"><input type="checkbox" checked={git} onChange={() => { setGit(!git); setError(null); }} />git init</label>
          <label className="check"><input type="checkbox" checked={auto} onChange={() => setAuto(!auto)} />{t("np.autostart")}</label>
        </div>
      )}
      {error && (
        <div role="alert" className="field-err">
          <AlertTriangle size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
      <DialogFoot>
        <button type="button" className="btn-quiet" onClick={onClose}>{t("common.cancel")}</button>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || hasSlash}
          data-busy={busy ? "true" : undefined}
          onClick={() => void submit()}
        >
          {busy && <ButtonSpinner />}
          {t(busy ? (repo ? "np.cloning" : "np.creating") : existing ? "np.openExisting" : repo ? "np.clone" : "np.create")}
        </button>
      </DialogFoot>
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
    <Dialog
      onClose={onClose}
      label={t("run.title")}
      title={t("run.title")}
      tone="plain"
      icon={<Play size={18} strokeWidth={1.8} aria-hidden="true" />}
      closeLabel={t("common.cancel")}
    >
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
      <DialogFoot>
        <button type="button" className="btn-quiet" onClick={onClose}>{t("common.cancel")}</button>
      </DialogFoot>
    </Dialog>
  );
}
