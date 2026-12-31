// @ts-nocheck -- logic ported from Przeglad.dc.html (mockup runtime contract); data and actions come from props (routes/review.tsx, reviewModel.ts).
import { DCLogic } from "@/dc/logic";
import {
  buildDiffTotals,
  canDiscard,
  fileTone,
  formatNotesForAgent,
  formatRelativeDate,
  splitPath,
  summarizeCheck,
  summarizeRollup,
} from "../reviewModel";

function formatFileCount(tr, n) {
  if (n === 1) return tr("1 plik");
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return tr("{n} pliki", { n });
  }
  return tr("{n} plików", { n });
}

const DIFF_FLAG = { added: "A", deleted: "D", renamed: "R", copied: "C", typeChanged: "T", modified: "M" };

/** Pull request files in the shape of the status list, with nothing to stage or discard. */
function prFile(diff) {
  return {
    path: diff.path, flag: DIFF_FLAG[diff.status] || "M",
    staged: false, unstaged: false, untracked: false, conflicted: false,
  };
}

function ghErrText(tr, err) {
  if (!err) return "";
  if (err.kind === "missing") return tr("Brak gh CLI. Zainstaluj gh i uruchom gh auth login.");
  if (err.kind === "notAuthenticated") return tr("gh nie jest zalogowany. Uruchom gh auth login.");
  return err.message || tr("Błąd: {e}", { e: err.kind });
}

const CI_TEXT = {
  none: "Desk sprawdza gałęzie z otwartą sesją.",
  watching: "Desk czeka na wynik testów ostatniej zmiany.",
  ready: "Testy nie przeszły. Agent dostanie je, gdy będzie wolny, próba {n} z {of}.",
  sent: "Agent poprawia nieudane testy, próba {n} z {of}.",
  passed: "Testy ostatniej zmiany przeszły.",
  tried: "Testy nadal padają po {of} próbach agenta. Sprawa czeka na Ciebie.",
  noProgress: "Brak postępu w naprawie testów mimo zmiany planu. Sprawa czeka na Ciebie.",
  goal: "Te testy padają też na gałęzi {goal}, więc agent ich nie poprawia.",
  cut: "GitHub przerwał testy mimo ponowienia. To nie wygląda na błąd kodu.",
  noChange: "Agent skończył, ale na GitHubie nie ma nowej zmiany. Sprawa czeka na Ciebie.",
  notPushed: "Poprawka agenta czeka na wypchnięcie.",
  others: "Testy padły na zmianie spoza tego komputera, więc agent jej nie dostał.",
  stopped: "Zatrzymane na tej gałęzi. Agent nie dostanie kolejnych nieudanych testów.",
};
/** Nothing goes on by itself: a person has to look. */
const CI_WAITS = ["tried", "noProgress", "goal", "cut", "noChange", "notPushed", "others"];

/** The switch "failed tests go back to the agent" and how it goes on the branch of this folder. */
function ciReturn(tr, view) {
  const waits = CI_WAITS.includes(view.state);
  const names = view.tests.join(", ");
  return {
    hasCiReturn: true,
    ciReturnOn: view.on,
    ciReturnHint: tr("Agent, który pisał kod, dostaje nieudane testy z GitHuba i poprawia je, najwyżej trzy razy. Potem sprawa czeka na Ciebie. Ustawienie dotyczy całego projektu."),
    ciText: tr(CI_TEXT[view.state] ?? CI_TEXT.none, { n: view.attempt, of: view.of, goal: view.goal }),
    ciTone: waits ? "t-amber" : view.state === "passed" ? "t-emerald" : view.state === "sent" ? "t-accent" : "muted",
    ciTests: names && view.state !== "stopped" ? tr("Nieudane: {names}", { names }) : "",
    ciCanStop: ["watching", "ready", "sent"].includes(view.state),
    ciCanBegin: waits || view.state === "stopped",
  };
}

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.state = {
      tab: "changes",
      /** "local" | "pr" | "result" once chosen; null shows the result of a cloud session when it was opened for one, and the PR only when there are no local changes. */
      view: null,
      diffMode: null,
      selectedFile: "",
      editId: "",
      noteText: "",
      notes: [],
      commitText: "",
      commitResult: "",
      prFormOpen: false,
      prTitle: "",
      prBody: "",
      prBase: "",
      prDraft: false,
      prDialog: false,
      discardTarget: null,
      actionBranch: "",
      busy: false,
    };
  }

  componentDidUpdate(prev) {
    if (prev.projectPath !== this.props.projectPath) {
      this.setState({
        view: null,
        selectedFile: "",
        diffMode: null,
        editId: "",
        noteText: "",
        notes: [],
        commitResult: "",
        prDialog: false,
        discardTarget: null,
      });
    }
  }

  async runAction(fn, doneMsg) {
    const toast = this.props.toast || (() => {});
    if (this.state.busy) return;
    this.setState({ busy: true });
    try {
      await fn();
      if (doneMsg) toast(doneMsg);
    } catch (e) {
      const msg = e && typeof e === "object" && "message" in e ? e.message : String(e);
      toast(this.tr("Błąd: {e}", { e: msg }));
    } finally {
      this.setState({ busy: false });
    }
  }

  renderVals() {
    const tr = (text, vars) => this.tr(text, vars);
    const toast = this.props.toast || (() => {});
    const actions = this.props.actions;
    const lang = this.props.lang === "en" ? "en" : "pl";
    const s = this.state;

    const projectOptions = this.props.projects || [];
    const projectPath = this.props.projectPath || "";
    const activeProject = projectOptions.find((p) => p.path === projectPath) || null;
    const hasProject = !!projectPath;

    const status = this.props.status || null;
    const commitsRaw = this.props.commits || [];
    const branchesRaw = this.props.branches || [];
    const prsRaw = this.props.prs || [];
    const prsError = this.props.prsError || null;
    const checksRaw = this.props.checks || [];
    const checksError = this.props.checksError || null;
    const selectedPrNumber = this.props.selectedPrNumber ?? null;

    const localFiles = status ? status.files : [];
    const hasPr = selectedPrNumber !== null && prsRaw.some((p) => p.number === selectedPrNumber);
    const resultBranch = this.props.resultBranch || "";
    const showsResult = !!resultBranch && (s.view === null || s.view === "result");
    const showsPr = !showsResult && hasPr && (s.view === "pr" || (s.view === null && !!status && localFiles.length === 0));
    // Both are only read: nothing in them is in the working tree.
    const readOnly = showsPr || showsResult;
    const viewPr = showsResult ? resultBranch : showsPr ? selectedPrNumber : null;
    const readDiffs = (showsResult ? this.props.resultDiffs : this.props.prDiffs) || [];
    const statusError = showsResult ? this.props.resultError || ""
      : showsPr ? ghErrText(tr, this.props.prDiffError || null) : this.props.statusError || "";
    const statusFiles = readOnly ? readDiffs.map(prFile) : localFiles;
    const unstagedDiffs = readOnly ? readDiffs : this.props.unstagedDiffs || [];
    const stagedDiffs = readOnly ? [] : this.props.stagedDiffs || [];
    const loadingFiles = showsResult ? !!this.props.resultLoading : showsPr ? !!this.props.prDiffLoading : !!this.props.isLoading;
    const emptyFilesText = showsResult
      ? loadingFiles ? tr("Wczytuję wynik z chmury…") : tr("Bieżąca gałąź ma już wszystko z tego wyniku.")
      : showsPr
      ? loadingFiles ? tr("Wczytuję zmiany z PR…") : tr("Ten PR nie zmienia żadnych plików.")
      : loadingFiles ? tr("Wczytuję zmiany git…") : tr("Czyste drzewo robocze.");

    const currentBranch = (status && status.branch) || (branchesRaw[0] ?? "");
    const branchOptions = Array.from(new Set([currentBranch, ...branchesRaw].filter(Boolean)));
    const branches = branchOptions.map((name) => ({
      name,
      label: name === currentBranch && status && status.upstream ? `${name} ← ${status.upstream}` : name,
    }));

    const totals = buildDiffTotals(unstagedDiffs, stagedDiffs);
    const pendingNotes = s.notes.filter((n) => !n.sent);

    const activeStatus =
      statusFiles.find((f) => f.path === s.selectedFile) || statusFiles[0] || null;

    const files = statusFiles.map((f) => {
      const sp = splitPath(f.path);
      const cnt = totals.byPath.get(f.path) || { added: 0, deleted: 0 };
      const pending = pendingNotes.filter((n) => n.file === f.path && n.pr === viewPr).length;
      return {
        path: f.path,
        name: sp.name,
        dir: sp.dir,
        hasDir: !!sp.dir,
        flag: f.flag,
        tone: fileTone(f.flag),
        staged: f.staged,
        untracked: f.untracked,
        conflicted: f.conflicted,
        pending,
        add: cnt.added,
        del: cnt.deleted,
        active: !!activeStatus && activeStatus.path === f.path,
        open: () => {
          const nextMode = !f.unstaged && f.staged ? "staged" : "unstaged";
          if (!readOnly) actions.pickFile(f.path);
          this.setState({ selectedFile: f.path, diffMode: nextMode, editId: "", noteText: "" });
        },
      };
    });

    const isStagedMode = !readOnly && (s.diffMode === "staged" || (s.diffMode === null && activeStatus?.staged && !activeStatus.unstaged));
    const diffList = isStagedMode ? stagedDiffs : unstagedDiffs;
    const activeDiff = activeStatus ? diffList.find((d) => d.path === activeStatus.path) || null : null;
    const activePathLabel = activeStatus
      ? activeDiff && activeDiff.oldPath
        ? `${activeDiff.oldPath} → ${activeStatus.path}`
        : activeStatus.path
      : tr("Wybierz plik z listy po lewej.");

    const canStageActive = !!activeStatus && (activeStatus.unstaged || activeStatus.untracked);
    const canUnstageActive = !!activeStatus && activeStatus.staged;
    const canDiscardActive = !!activeStatus && canDiscard(activeStatus) && activeStatus.unstaged;

    let diffNotice = "";
    if (!activeStatus) {
      diffNotice = statusFiles.length ? tr("Wybierz plik z listy po lewej.") : statusError ? "" : emptyFilesText;
    } else if (activeDiff && activeDiff.isBinary) {
      diffNotice = tr("Plik binarny — brak podglądu tekstowego.");
    } else if (!readOnly && !isStagedMode && this.props.activeDiffError) {
      diffNotice = this.props.activeDiffError;
    } else if (!readOnly && !isStagedMode && this.props.activeDiffLoading) {
      diffNotice = tr("Wczytuję zmiany git…");
    } else if (!activeDiff || activeDiff.hunks.length === 0) {
      diffNotice = tr("Brak różnic w tym widoku.");
    }

    const hunks =
      activeStatus && activeDiff && !activeDiff.isBinary
        ? activeDiff.hunks.map((hunk) => ({
            header: hunk.header,
            canStage: !readOnly && !isStagedMode && !activeStatus.conflicted && activeDiff.status !== "typeChanged",
            stage: () => {
              void this.runAction(
                () => actions.stageHunk(activeStatus.path, hunk),
                tr("Dodano hunk do stage."),
              );
            },
            lines: hunk.lines.map((line, li) => {
              const id = JSON.stringify([viewPr, activeStatus.path, isStagedMode, line.oldLine, line.newLine, line.content]);
              const lineNum = line.newLine ?? line.oldLine ?? 0;
              const isDel = line.kind === "del";
              const label = isDel
                ? tr("Dodaj uwagę do usuniętej linii {n}", { n: lineNum })
                : tr("Dodaj uwagę do linii {n}", { n: lineNum });
              const notes = s.notes
                .filter((n) => n.id === id)
                .map((n) => ({ ...n, pending: !n.sent, tag: tr("Uwaga · {n}", { n: n.line }) }));
              return {
                id,
                number: lineNum,
                removed: isDel,
                noteFile: isDel ? activeDiff.oldPath || activeStatus.path : activeStatus.path,
                canStageLine: !readOnly && !isStagedMode && !activeStatus.conflicted && activeDiff.status !== "typeChanged" && line.kind !== "context",
                stageLine: () => void this.runAction(
                  () => actions.stageHunk(activeStatus.path, hunk, li), tr("Dodano linię do stage."),
                ),
                kind: line.kind === "add" ? "add" : line.kind === "del" ? "del" : "",
                sign: line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ",
                old: line.oldLine != null ? String(line.oldLine) : "",
                new: line.newLine != null ? String(line.newLine) : "",
                sel: line.newLine != null ? String(line.newLine) : "",
                code: line.content,
                noNewline: !!line.noNewline,
                label,
                noteHeader: tr("Uwaga do linii {n}", { n: lineNum }),
                editing: s.editId === id,
                edit: () => this.setState({ editId: s.editId === id ? "" : id, noteText: "" }),
                notes,
              };
            }),
          }))
        : [];

    const allLines = hunks.flatMap((h) => h.lines);
    const addNote = () => {
      const targetLine = allLines.find((l) => l.editing);
      const text = s.noteText.trim();
      if (!activeStatus || !targetLine || !text) return;
      this.setState((st) => ({
        notes: [
          ...st.notes,
          { pr: viewPr, file: targetLine.noteFile, id: targetLine.id, line: targetLine.number, text, removed: targetLine.removed, code: targetLine.code, sent: false },
        ],
        editId: "",
        noteText: "",
      }));
    };

    const sendNotes = () => {
      if (!pendingNotes.length) return;
      void this.runAction(async () => {
        await actions.sendNotesToAgent(formatNotesForAgent(pendingNotes));
        this.setState((st) => ({
          notes: st.notes.map((n) => pendingNotes.includes(n) ? { ...n, sent: true } : n),
        }));
      }, tr("Wysłano uwagi do sesji ({n}).", { n: pendingNotes.length }));
    };

    const stagedCount = localFiles.filter((f) => f.staged).length;
    const commitDisabled = !s.commitText.trim() || stagedCount === 0 || s.busy;

    const checks = checksRaw.map((ch) => {
      const outcome = summarizeCheck(ch);
      // Amber says that a person has to do something; a check that runs asks for nothing.
      const tone = outcome === "pass" ? "t-emerald" : outcome === "fail" ? "t-rose" : "muted";
      const icon = outcome === "pass" ? "✓" : outcome === "fail" ? "✕" : "●";
      const label = outcome === "pass" ? tr("ok") : outcome === "fail" ? tr("błąd") : tr("w toku");
      const detail = [ch.workflow, ch.description].filter(Boolean).join(" · ");
      return {
        name: ch.name || ch.state,
        tone,
        icon,
        label,
        detail,
        hasDetail: !!detail || !!ch.link,
        hasLink: !!ch.link,
        openLink: () => {
          if (ch.link) void actions.openExternal(ch.link);
        },
      };
    });
    const checksPassed = checksRaw.filter((ch) => summarizeCheck(ch) === "pass").length;
    const checksSummary = checksRaw.length ? `${checksPassed} / ${checksRaw.length}` : "—";

    const prs = prsRaw.map((pr) => {
      const rollup = summarizeRollup(pr.statusCheckRollup);
      const checksText = rollup.total ? `${rollup.passed}/${rollup.total}` : "—";
      const checksBadgeCls = rollup.failed > 0 ? "badge--rose" : rollup.total > 0 && rollup.passed === rollup.total ? "badge--emerald" : "";
      const authorName = pr.author ? pr.author.name || pr.author.login : "—";
      const isSelected = selectedPrNumber === pr.number;
      return {
        number: pr.number,
        title: pr.title,
        headRefName: pr.headRefName,
        isDraft: pr.isDraft,
        authorName,
        url: pr.url,
        checksText,
        checksBadgeCls,
        active: isSelected,
        select: () => {
          actions.selectPr(pr.number);
          this.setState({ view: "pr", selectedFile: "", diffMode: null, editId: "", noteText: "" });
        },
      };
    });
    const selectedPr = prs.find((p) => p.active) || prs[0] || null;

    const nowMs = Date.now();
    const commits = commitsRaw.map(({ lanes, commit, refs }) => ({
      lanes, refs,
      hasCommit: Boolean(commit),
      shortHash: commit?.shortHash ?? "",
      subject: commit?.subject ?? "",
      authorName: commit?.authorName ?? "",
      time: commit ? formatRelativeDate(commit.date, lang, nowMs) : "",
    }));

    const aheadBehindParts = [];
    if (status && status.ahead > 0) aheadBehindParts.push(`↑${status.ahead}`);
    if (status && status.behind > 0) aheadBehindParts.push(`↓${status.behind}`);

    return {
      hasProjects: projectOptions.length > 0,
      hasProject,
      noProject: !hasProject,
      projectPath,
      projectOptions,
      hasProjectName: !!activeProject,
      worktreeLabel: activeProject ? `worktree · ${activeProject.name}` : "",
      pickProject: (e) => actions.pickProject(e.target.value),
      hasBranches: branches.length > 0,
      branch: currentBranch,
      branches,
      pickBranch: (e) => {
        const nextBranch = e.target.value;
        if (!nextBranch || nextBranch === currentBranch) return;
        void this.runAction(
          () => actions.switchBranch(nextBranch),
          tr("Przełączono na branch {branch}.", { branch: nextBranch }),
        );
      },
      hasAheadBehind: aheadBehindParts.length > 0,
      aheadBehindLabel: aheadBehindParts.join(" "),
      fileCount: formatFileCount(tr, statusFiles.length),
      count: statusFiles.length,
      added: totals.added,
      deleted: totals.deleted,
      addRatio: totals.addRatio,
      changes: s.tab === "changes",
      history: s.tab === "history",
      actionsTab: s.tab === "actions",
      showChanges: () => this.setState({ tab: "changes" }),
      showHistory: () => this.setState({ tab: "history" }),
      showActions: () => this.setState({ tab: "actions" }),
      actionsBranch: s.actionBranch || currentBranch,
      pickActionsBranch: (e) => this.setState({ actionBranch: e.target.value }),
      refreshActions: () => void this.runAction(() => actions.refreshActions?.() ?? Promise.resolve()),
      actionsError: ghErrText(tr, this.props.actionsError || null),
      actionsLoading: !!this.props.actionsLoading,
      ghWorkflows: (this.props.workflows || []).map((wf) => ({
        id: wf.id,
        name: wf.name,
        path: wf.path,
        active: wf.state === "active",
        stateLabel: wf.state === "active" ? tr("aktywny") : wf.state,
        dispatch: () => {
          const ref = s.actionBranch || currentBranch || null;
          void this.runAction(
            () => actions.dispatchWorkflow(String(wf.id), ref),
            tr("Uruchomiono workflow {name}.", { name: wf.name }),
          );
        },
      })),
      ghWorkflowsEmpty: !(this.props.workflows || []).length && !this.props.actionsLoading && !this.props.actionsError,
      ghRuns: (this.props.runs || []).map((run) => {
        const st = run.status === "completed" ? (run.conclusion || "completed") : run.status;
        const tone =
          st === "success"
            ? "t-emerald"
            : st === "failure" || st === "timed_out" || st === "cancelled"
              ? "t-rose"
              : st === "in_progress"
                ? "t-emerald"
                : "muted";
        const dotCls =
          st === "success"
            ? "dot dot--emerald"
            : st === "failure" || st === "timed_out" || st === "cancelled"
              ? "dot dot--rose is-bad"
              : st === "in_progress"
                ? "dot dot--emerald is-work"
                : "dot";
        const label =
          st === "success"
            ? tr("sukces")
            : st === "failure"
              ? tr("błąd")
              : st === "in_progress"
                ? tr("w toku")
                : st === "queued" || st === "waiting"
                  ? tr("w kolejce")
                  : st === "cancelled"
                    ? tr("anulowany")
                    : st;
        return {
          id: run.databaseId,
          workflowName: run.workflowName,
          title: run.displayTitle || run.workflowName,
          branch: run.headBranch || "—",
          event: run.event || "",
          time: run.createdAt ? formatRelativeDate(run.createdAt, lang, nowMs) : "",
          tone,
          dotCls,
          label,
          canRerun: run.status === "completed",
          hasUrl: !!run.url,
          rerun: () =>
            void this.runAction(
              () => actions.rerunWorkflow(run.databaseId, st === "failure"),
              tr("Ponowiono uruchomienie #{id}.", { id: run.databaseId }),
            ),
          openUrl: () => {
            if (run.url) void actions.openExternal(run.url);
          },
        };
      }),
      ghRunsEmpty: !(this.props.runs || []).length && !this.props.actionsLoading && !this.props.actionsError,
      statusError,
      graphError: this.props.graphError,
      graphLoading: this.props.graphLoading,
      undoDisabled: !this.props.canUndo || s.busy,
      undo: () => void this.runAction(actions.undo),
      hasPr,
      showsPr,
      showsLocal: !readOnly,
      hasResult: !!resultBranch,
      showsResult,
      resultBranch,
      showResult: () => this.setState({ view: "result", selectedFile: "", diffMode: null, editId: "", noteText: "" }),
      hasViews: hasPr || !!resultBranch,
      localLabel: tr("Lokalne ({n})", { n: localFiles.length }),
      prViewLabel: hasPr ? `PR #${selectedPrNumber}` : "",
      showLocal: () => this.setState({ view: "local", selectedFile: "", diffMode: null, editId: "", noteText: "" }),
      showPr: () => this.setState({ view: "pr", selectedFile: "", diffMode: null, editId: "", noteText: "" }),
      noFiles: !statusError && statusFiles.length === 0,
      emptyFilesText,
      files,
      checks,
      checksError: ghErrText(tr, checksError),
      checksEmpty: !checksError && checks.length === 0,
      checksSummary,
      ...(this.props.ciReturn ? ciReturn(tr, this.props.ciReturn) : { hasCiReturn: false }),
      toggleCiReturn: () => void this.runAction(() => actions.ciReturnSet(!this.props.ciReturn.on)),
      ciStop: () => void this.runAction(() => actions.ciReturnStop(true)),
      ciBegin: () => void this.runAction(() => actions.ciReturnStop(false)),
      hasActiveFile: !!activeStatus,
      showModes: !!activeStatus && !readOnly,
      activePathLabel,
      activeAdd: activeDiff ? activeDiff.added : 0,
      activeDel: activeDiff ? activeDiff.removed : 0,
      modeUnstaged: !isStagedMode,
      modeStaged: isStagedMode,
      showUnstaged: () => this.setState({ diffMode: "unstaged", editId: "", noteText: "" }),
      showStaged: () => this.setState({ diffMode: "staged", editId: "", noteText: "" }),
      canStageActive,
      canUnstageActive,
      canDiscardActive,
      busy: s.busy,
      stageActive: () => {
        if (!activeStatus) return;
        void this.runAction(async () => {
          await actions.stagePath(activeStatus.path);
          this.setState({ diffMode: "staged", editId: "", noteText: "" });
        }, tr("Dodano {path} do stage.", { path: activeStatus.path }));
      },
      unstageActive: () => {
        if (!activeStatus) return;
        void this.runAction(async () => {
          await actions.unstagePath(activeStatus.path);
          this.setState({ diffMode: "unstaged", editId: "", noteText: "" });
        }, tr("Cofnięto stage dla {path}.", { path: activeStatus.path }));
      },
      askDiscardActive: () => {
        if (!activeStatus) return;
        if (!canDiscard(activeStatus)) {
          toast(tr("Nie można odrzucić nieśledzonego pliku."));
          return;
        }
        this.setState({ discardTarget: activeStatus.path });
      },
      diffNotice,
      hunks,
      selPath: activeStatus ? activeStatus.path : "",
      noteText: s.noteText,
      typeNote: (e) => this.setState({ noteText: e.target.value }),
      emptyNote: !s.noteText.trim(),
      addNote,
      cancelNote: () => this.setState({ editId: "", noteText: "" }),
      noteKey: (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          addNote();
        }
      },
      sendNotes,
      noPending: pendingNotes.length === 0 || !this.props.canSend || s.busy,
      noReviewAgent: !this.props.canSend,
      notesLabel: pendingNotes.length
        ? tr("Wyślij uwagi do agenta ({n})", { n: pendingNotes.length })
        : s.notes.length
          ? tr("Uwagi wysłane")
          : tr("Wyślij uwagi do agenta ({n})", { n: 0 }),
      commitText: s.commitText,
      typeCommit: (e) => this.setState({ commitText: e.target.value, commitResult: "" }),
      stagedHint: tr("W stage: {n}", { n: stagedCount }),
      commitHint: stagedCount === 0 ? tr("Dodaj co najmniej jeden plik do stage.") : "",
      commitDisabled,
      commit: () => {
        const msg = s.commitText.trim();
        if (!msg || stagedCount === 0 || s.busy) return;
        void this.runAction(async () => {
          const hash = await actions.commit(msg);
          const done = tr("Utworzono commit {hash}", { hash: hash || "HEAD" });
          this.setState({ commitText: "", commitResult: done });
          toast(done);
        });
      },
      committed: !!s.commitResult,
      commitResult: s.commitResult,
      prFormOpen: s.prFormOpen,
      prFormToggleLabel: s.prFormOpen ? tr("Ukryj") : tr("Nowy PR"),
      togglePrForm: () => this.setState((st) => ({ prFormOpen: !st.prFormOpen })),
      prTitle: s.prTitle,
      prBody: s.prBody,
      prBase: s.prBase,
      prDraft: s.prDraft,
      typePrTitle: (e) => this.setState({ prTitle: e.target.value }),
      typePrBody: (e) => this.setState({ prBody: e.target.value }),
      typePrBase: (e) => this.setState({ prBase: e.target.value }),
      togglePrDraft: () => this.setState((st) => ({ prDraft: !st.prDraft })),
      prCreateDisabled: !s.prTitle.trim() || s.busy,
      createPr: () => {
        const title = s.prTitle.trim();
        if (!title || s.busy) return;
        void this.runAction(async () => {
          const url = await actions.createPr(title, s.prBody, s.prBase.trim() || null, s.prDraft);
          this.setState({ prFormOpen: false, prTitle: "", prBody: "", prBase: "", prDraft: false });
          toast(tr("Utworzono PR: {url}", { url }));
        });
      },
      prs,
      prsError: ghErrText(tr, prsError),
      prsEmpty: !prsError && prs.length === 0,
      hasSelectedPr: !!selectedPr,
      selectedPr: selectedPr || { number: 0, title: "", headRefName: "", authorName: "", checksText: "—", url: "" },
      selectedPrBadge: selectedPr ? `PR #${selectedPr.number}` : "",
      prDialog: s.prDialog && !!selectedPr,
      showPrDialog: () => {
        if (selectedPr) this.setState({ prDialog: true });
      },
      hidePrDialog: () => this.setState({ prDialog: false }),
      openSelectedPrUrl: () => {
        if (selectedPr && selectedPr.url) void actions.openExternal(selectedPr.url);
      },
      commits,
      commitsEmpty: commits.length === 0 && !this.props.graphLoading && !this.props.graphError,
      discardDialog: !!s.discardTarget,
      discardBody: s.discardTarget
        ? tr("Przywrócisz plik {path} z indeksu. Możesz cofnąć tę operację.", {
            path: s.discardTarget,
          })
        : "",
      cancelDiscard: () => this.setState({ discardTarget: null }),
      confirmDiscard: () => {
        const path = s.discardTarget;
        if (!path) return;
        this.setState({ discardTarget: null });
        void this.runAction(
          () => actions.discardPath(path),
          tr("Odrzucono zmiany w {path}.", { path }),
        );
      },
      escape: (e) => {
        if (e.key === "Escape") {
          this.setState({ editId: "", noteText: "", prDialog: false, discardTarget: null });
        }
      },
    };
  }
}
