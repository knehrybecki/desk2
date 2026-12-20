import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { translate, type MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import type { AgentInfo, DiffHunk } from "@desk2/protocol";
import { findAgentSessionForProject, parseGhError, wrapBracketedPaste } from "./reviewModel";
import { Component } from "./dc/review.logic";
import template from "./dc/review.tpl.html?raw";

const REVIEW_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("rv.") || k.startsWith("common.")) REVIEW_KEY_OF.set(v, k);
}

/** Przegląd zmian i git (Przeglad.dc.html) backed by review.rs and git_* Tauri commands. */
export function ReviewView() {
  const qc = useQueryClient();
  const toast = useToast();
  const { lang } = usePrefs();
  const { projects, sessions, agents, layout, activeSlug } = useDesk();

  const tr = useCallback(
    (text: string): string => {
      if (lang === "pl") return text;
      const key = REVIEW_KEY_OF.get(text);
      return key ? translate(lang, key) : text;
    },
    [lang],
  );

  const gitProjects = useMemo(() => projects.filter((p) => p.isGit), [projects]);
  const [pickedPath, setPickedPath] = useState<string>("");
  const [selectedPrNumber, setSelectedPrNumber] = useState<number | null>(null);

  const activeSessionProject = useMemo(() => {
    const active = sessions.find((s) => s.slug === activeSlug);
    return active && gitProjects.some((p) => p.path === active.path) ? active.path : "";
  }, [sessions, activeSlug, gitProjects]);

  const projectPath = useMemo(() => {
    if (pickedPath && gitProjects.some((p) => p.path === pickedPath)) return pickedPath;
    if (activeSessionProject) return activeSessionProject;
    return gitProjects[0]?.path ?? "";
  }, [pickedPath, gitProjects, activeSessionProject]);

  useEffect(() => {
    setSelectedPrNumber(null);
  }, [projectPath]);

  const enabled = Boolean(projectPath);

  const statusQuery = useQuery({
    queryKey: ["review-status", projectPath],
    queryFn: () => api.reviewStatus(projectPath),
    enabled,
    refetchInterval: 5_000,
    retry: false,
  });

  const unstagedDiffQuery = useQuery({
    queryKey: ["review-diff", projectPath, "unstaged"],
    queryFn: () => api.reviewDiff(projectPath, false, null),
    enabled,
    refetchInterval: 5_000,
    retry: false,
  });

  const stagedDiffQuery = useQuery({
    queryKey: ["review-diff", projectPath, "staged"],
    queryFn: () => api.reviewDiff(projectPath, true, null),
    enabled,
    refetchInterval: 5_000,
    retry: false,
  });

  const commitsQuery = useQuery({
    queryKey: ["review-commits", projectPath],
    queryFn: () => api.reviewListCommits(projectPath, 40),
    enabled,
    retry: false,
  });

  const branchesQuery = useQuery({
    queryKey: ["review-branches", projectPath],
    queryFn: () => api.gitBranches(projectPath),
    enabled,
    retry: false,
  });

  const prsQuery = useQuery({
    queryKey: ["review-prs", projectPath],
    queryFn: () => api.reviewListPrs(projectPath),
    enabled,
    refetchInterval: 30_000,
    retry: false,
  });

  const activePrNumber = useMemo(() => {
    if (selectedPrNumber !== null) return selectedPrNumber;
    const branch = statusQuery.data?.branch;
    const matching = branch ? prsQuery.data?.find((p) => p.headRefName === branch) : undefined;
    return matching?.number ?? prsQuery.data?.[0]?.number ?? null;
  }, [selectedPrNumber, statusQuery.data?.branch, prsQuery.data]);

  const checksQuery = useQuery({
    queryKey: ["review-checks", projectPath, activePrNumber],
    queryFn: () => api.reviewPrChecks(projectPath, activePrNumber),
    enabled: enabled && !prsQuery.isError,
    refetchInterval: 30_000,
    retry: false,
  });

  const knownAgents = useMemo<Pick<AgentInfo, "id" | "command">[]>(
    () => [...agents, ...(layout?.agents ?? [])],
    [agents, layout?.agents],
  );

  const hasProjectSession = useMemo(
    () => Boolean(projectPath) && sessions.some((s) => s.path === projectPath),
    [projectPath, sessions],
  );

  const refreshGit = useCallback(
    () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["review-status", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-diff", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-commits", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-branches", projectPath] }),
      ]),
    [qc, projectPath],
  );

  const refreshPrs = useCallback(
    () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["review-prs", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-checks", projectPath] }),
      ]),
    [qc, projectPath],
  );

  const actions = useMemo(
    () => ({
      pickProject: (path: string) => setPickedPath(path),
      switchBranch: async (branch: string) => {
        await api.gitSwitch(projectPath, branch);
        await refreshGit();
        await refreshPrs();
      },
      stagePath: async (file: string) => {
        await api.reviewStagePath(projectPath, file);
        await refreshGit();
      },
      unstagePath: async (file: string) => {
        await api.reviewUnstagePath(projectPath, file);
        await refreshGit();
      },
      stageHunk: async (file: string, hunk: DiffHunk) => {
        await api.reviewStageHunk(projectPath, file, hunk);
        await refreshGit();
      },
      discardPath: async (file: string) => {
        await api.reviewDiscardPath(projectPath, file);
        await refreshGit();
      },
      commit: async (message: string) => {
        const hash = await api.reviewCommit(projectPath, message);
        await refreshGit();
        return hash;
      },
      createPr: async (title: string, body: string, base: string | null, draft: boolean) => {
        const url = await api.reviewCreatePr(projectPath, title, body, base, draft);
        await refreshPrs();
        return url;
      },
      selectPr: (prNumber: number) => setSelectedPrNumber(prNumber),
      openExternal: (url: string) => api.openExternal(url).catch(() => {}),
      sendNotesToAgent: async (text: string): Promise<boolean> => {
        const target = findAgentSessionForProject(sessions, projectPath, activeSlug, knownAgents);
        if (!target) {
          if (hasProjectSession) toast(tr("Brak sesji agenta w tym projekcie"));
          return false;
        }
        await api.typeIntoSession(target.slug, wrapBracketedPaste(text));
        return true;
      },
    }),
    [activeSlug, hasProjectSession, knownAgents, projectPath, refreshGit, refreshPrs, sessions, toast, tr],
  );

  const prsError = useMemo(() => (prsQuery.isError ? parseGhError(prsQuery.error) : null), [prsQuery.isError, prsQuery.error]);
  const checksError = useMemo(
    () => (checksQuery.isError ? parseGhError(checksQuery.error) : prsError),
    [checksQuery.isError, checksQuery.error, prsError],
  );

  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        projects: gitProjects,
        projectPath,
        status: statusQuery.data ?? null,
        statusError: statusQuery.isError ? String(statusQuery.error) : "",
        isLoading: statusQuery.isLoading,
        unstagedDiffs: unstagedDiffQuery.data ?? [],
        stagedDiffs: stagedDiffQuery.data ?? [],
        commits: commitsQuery.data ?? [],
        branches: branchesQuery.data ?? [],
        prs: prsQuery.data ?? [],
        prsError,
        checks: checksQuery.data ?? [],
        checksError,
        selectedPrNumber: activePrNumber,
        hasProjectSession,
        actions,
        toast,
        tr,
        lang,
      }}
      tr={tr}
    />
  );
}
