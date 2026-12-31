import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { useCloudRuns } from "@/components/cloudStatus";
import { useChats } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import type { MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import type { DiffHunk } from "@desk2/protocol";
import { findAgentSessionForProject, parseGhError, repoUndoShortcut } from "./reviewModel";
import { FilePathMenu, type FileMenuAt } from "@/components/FilePathMenu";
import { Component } from "./dc/review.logic";
import { ReviewHistory } from "./reviewHistory";
import { useKeyTr } from "@/dc/useTr";
import template from "./dc/review.tpl.html?raw";

const REVIEW_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("rv.") || k.startsWith("common.")) REVIEW_KEY_OF.set(v, k);
}

/** Przegląd zmian i git (Przeglad.dc.html) backed by review.rs and git_* Tauri commands. */
export function ReviewView({ tile, thread, cloud }: { tile?: string; thread?: string; cloud?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { lang } = usePrefs();
  const { projects, sessions, hiddenSessions, agents, layout, activeSlug, locked, paletteOpen, runOpen, newProjectOpen } = useDesk();
  const { store, threads } = useChats();
  const cloudRun = useCloudRuns(Boolean(cloud) && !locked).data?.find((run) => run.id === cloud);
  const resultBranch = cloudRun?.state.kind === "readyToMerge" ? cloudRun.state.branch : "";
  const explicit = Boolean(tile || thread || cloud);
  const targetSession = cloud ? undefined : [...sessions, ...hiddenSessions].find((s) => s.slug === (tile ?? activeSlug));
  const targetThread = threads.find((t) => thread
    ? t.meta.id === thread && !t.meta.tile
    : t.meta.tile === targetSession?.slug && Boolean(targetSession));
  const targetPath = cloud ? cloudRun?.workDir : thread ? targetThread?.meta.cwd : targetSession?.path;

  const tr = useKeyTr(REVIEW_KEY_OF);

  const gitProjects = projects.filter((p) => p.isGit);
  const scopedProjects = explicit && targetPath
    ? [{ path: targetPath, name: projects.find((p) => p.path === targetPath)?.name ?? targetPath.split(/[\\/]/).pop() ?? targetPath }]
    : explicit ? [] : gitProjects;
  const [pickedPath, setPickedPath] = useState("");
  const [selectedFile, setSelectedFile] = useState("");
  const [selectedPrNumber, setSelectedPrNumber] = useState<number | null>(null);
  const projectPath = explicit ? targetPath ?? ""
    : gitProjects.find((p) => p.path === pickedPath)?.path
      ?? gitProjects.find((p) => p.path === targetPath)?.path
      ?? gitProjects[0]?.path ?? "";

  useEffect(() => {
    setSelectedFile("");
    setSelectedPrNumber(null);
  }, [projectPath]);

  const [fileMenu, setFileMenu] = useState<FileMenuAt | null>(null);
  const openFileMenu = useCallback((event: MouseEvent<HTMLElement>, file: string) => {
    event.preventDefault();
    // From the keyboard the event may have no place of its own.
    const box = event.currentTarget.getBoundingClientRect();
    const placed = event.clientX > 0 || event.clientY > 0;
    setFileMenu({ root: projectPath, file, x: placed ? event.clientX : box.left + 16, y: placed ? event.clientY : box.bottom });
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

  const activeFile = statusQuery.data?.files.find((f) => f.path === selectedFile) ?? statusQuery.data?.files[0];
  const newFileDiff = useQuery({
    queryKey: ["review-diff", projectPath, "untracked", activeFile?.path],
    queryFn: () => api.reviewUntrackedDiff(projectPath, activeFile!.path),
    enabled: enabled && Boolean(activeFile?.untracked),
    refetchInterval: 5_000,
    retry: false,
  });
  const undoQuery = useQuery({
    queryKey: ["review-undo", projectPath],
    queryFn: () => api.reviewUndo(projectPath, false),
    enabled: enabled && !locked,
    refetchInterval: 5_000,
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
    enabled: enabled && activePrNumber !== null,
    refetchInterval: 30_000,
    retry: false,
  });

  // Desk's own notes on this computer: GitHub is not asked here.
  const ciReturnQuery = useQuery({
    queryKey: ["ci-return", projectPath],
    queryFn: () => api.ciReturnView(projectPath),
    enabled: enabled && !locked,
    refetchInterval: 5_000,
    retry: false,
  });

  const prDiffQuery = useQuery({
    queryKey: ["review-pr-diff", projectPath, activePrNumber],
    queryFn: () => api.reviewPrDiff(projectPath, activePrNumber!),
    enabled: enabled && activePrNumber !== null,
    refetchInterval: 60_000,
    retry: false,
  });

  const resultQuery = useQuery({
    queryKey: ["review-diff", projectPath, "branch", resultBranch],
    queryFn: () => api.reviewBranchDiff(projectPath, resultBranch),
    enabled: enabled && Boolean(resultBranch),
    refetchInterval: 5_000,
    retry: false,
  });

  const workflowsQuery = useQuery({
    queryKey: ["review-workflows", projectPath],
    queryFn: () => api.reviewListWorkflows(projectPath),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });

  const runsQuery = useQuery({
    queryKey: ["review-runs", projectPath],
    queryFn: () => api.reviewListRuns(projectPath, 20),
    enabled,
    refetchInterval: 15_000,
    retry: false,
  });

  const reviewAgent = findAgentSessionForProject(
    targetSession ? [targetSession] : [], projectPath, targetSession?.slug ?? null, [...agents, ...(layout?.agents ?? [])],
  );
  const canSend = !locked && targetPath === projectPath && Boolean(
    thread ? targetThread?.meta.started
      : reviewAgent,
  );

  const refreshGit = useCallback(
    () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["review-status", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-diff", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-commits", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-branches", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-undo", projectPath] }),
      ]),
    [qc, projectPath],
  );

  const refreshPrs = useCallback(
    () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["review-prs", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-checks", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-pr-diff", projectPath] }),
      ]),
    [qc, projectPath],
  );

  const refreshActions = useCallback(
    () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["review-workflows", projectPath] }),
        qc.invalidateQueries({ queryKey: ["review-runs", projectPath] }),
      ]),
    [qc, projectPath],
  );

  const undo = useCallback(async () => {
    if (await api.reviewUndo(projectPath, true)) {
      await refreshGit();
      toast(tr("Cofnięto operację Git."));
    }
  }, [projectPath, refreshGit, toast, tr]);

  useEffect(() => {
    if (!undoQuery.data || locked || paletteOpen || runOpen || newProjectOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (!repoUndoShortcut(event) || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void undo().catch((error) => toast(String(error)));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [locked, newProjectOpen, paletteOpen, runOpen, toast, undo, undoQuery.data]);

  const actions = useMemo(
    () => ({
      pickProject: setPickedPath,
      pickFile: setSelectedFile,
      fileMenu: openFileMenu,
      undo,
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
      stageHunk: async (file: string, hunk: DiffHunk, line?: number) => {
        await api.reviewStageHunk(projectPath, file, hunk, line);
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
      dispatchWorkflow: async (workflow: string, refName: string | null) => {
        await api.reviewDispatchWorkflow(projectPath, workflow, refName);
        await refreshActions();
      },
      rerunWorkflow: async (runId: number, failedOnly = false) => {
        await api.reviewRerunWorkflow(projectPath, runId, failedOnly);
        await refreshActions();
      },
      refreshActions,
      ciReturnSet: async (on: boolean) => {
        await api.ciReturnSet(projectPath, on);
        await qc.invalidateQueries({ queryKey: ["ci-return"] });
      },
      ciReturnStop: async (stop: boolean) => {
        await api.ciReturnStop(projectPath, stop);
        await qc.invalidateQueries({ queryKey: ["ci-return"] });
      },
      sendNotesToAgent: async (text: string) => {
        if (!canSend || !isTauriRuntime()) throw new Error(tr("Brak aktywnego agenta w tej sesji."));
        const prompt = tr("Popraw poniższe uwagi z przeglądu zmian.") + "\n\n" + text;
        try {
          if (targetThread && !targetThread.meta.mirror) {
            await store.send(targetThread.meta.id, prompt, [], true);
          } else if (reviewAgent) {
            await api.mirrorSend(`tile:${reviewAgent.slug}`, prompt, [], projectPath);
          }
        } catch (error) {
          if (["review_chat_unavailable", "mirror_busy", "mirror-unavailable"].some((code) => String(error).includes(code))) {
            throw new Error(tr("Agent jest niedostępny lub jeszcze odpowiada."));
          }
          throw error;
        }
      },
    }),
    [canSend, openFileMenu, projectPath, qc, refreshActions, refreshGit, refreshPrs, reviewAgent, store, targetThread, tr, undo],
  );

  const prsError = useMemo(() => (prsQuery.isError ? parseGhError(prsQuery.error) : null), [prsQuery.isError, prsQuery.error]);
  const checksError = useMemo(
    () => (checksQuery.isError ? parseGhError(checksQuery.error) : null),
    [checksQuery.isError, checksQuery.error],
  );
  const prDiffError = useMemo(
    () => (prDiffQuery.isError ? parseGhError(prDiffQuery.error) : null),
    [prDiffQuery.isError, prDiffQuery.error],
  );
  const actionsError = useMemo(
    () => (workflowsQuery.isError ? parseGhError(workflowsQuery.error) : runsQuery.isError ? parseGhError(runsQuery.error) : null),
    [workflowsQuery.isError, workflowsQuery.error, runsQuery.isError, runsQuery.error],
  );

  return (
    <>
    <DcView
      key={JSON.stringify([projectPath, cloud ?? thread ?? targetSession?.slug])}
      template={template}
      logic={Component}
      props={{
        projects: scopedProjects,
        projectPath,
        status: statusQuery.data ?? null,
        statusError: statusQuery.isError ? String(statusQuery.error) : "",
        isLoading: statusQuery.isLoading,
        unstagedDiffs: [...(unstagedDiffQuery.data ?? []), ...(activeFile?.untracked && newFileDiff.data ? [newFileDiff.data] : [])],
        activeDiffError: activeFile?.untracked && newFileDiff.isError ? String(newFileDiff.error) : "",
        activeDiffLoading: activeFile?.untracked && newFileDiff.isFetching && !newFileDiff.data,
        stagedDiffs: stagedDiffQuery.data ?? [],
        branches: branchesQuery.data ?? [],
        prs: prsQuery.data ?? [],
        prsError,
        checks: checksQuery.data ?? [],
        checksError,
        ciReturn: ciReturnQuery.data ?? null,
        prDiffs: prDiffQuery.data ?? [],
        resultBranch,
        resultDiffs: resultQuery.data ?? [],
        resultError: resultQuery.isError ? String(resultQuery.error) : "",
        resultLoading: resultQuery.isFetching && !resultQuery.data,
        prDiffError,
        prDiffLoading: prDiffQuery.isFetching && !prDiffQuery.data,
        workflows: workflowsQuery.data ?? [],
        runs: runsQuery.data ?? [],
        actionsError,
        actionsLoading: workflowsQuery.isPending || runsQuery.isPending,
        selectedPrNumber: activePrNumber,
        canSend,
        canUndo: undoQuery.data ?? false,
        historyView: <ReviewHistory projectPath={projectPath} branch={statusQuery.data?.branch ?? ""} onFileMenu={openFileMenu} />,
        actions,
        toast,
        tr,
        lang,
      }}
      tr={tr}
    />
    {fileMenu && <FilePathMenu at={fileMenu} onClose={() => setFileMenu(null)} />}
    </>
  );
}
