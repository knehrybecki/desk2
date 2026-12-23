import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReviewStatusFile } from "@desk2/protocol";
import { ChevronDown, ChevronRight, ExternalLink, GitBranch, Minus, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";

type Side = "staged" | "unstaged" | "untracked";

/** The changes of one file, under its row. The query keys are those of the review screen, so both refresh together. */
function FileDiff({ root, file, side }: { root: string; file: string; side: Side }) {
  const t = useT();
  const diff = useQuery({
    queryKey: ["review-diff", root, side, file],
    queryFn: async () =>
      side === "untracked"
        ? [await api.reviewUntrackedDiff(root, file)].filter((d) => d !== null)
        : api.reviewDiff(root, side === "staged", file),
    refetchInterval: 5_000,
    retry: false,
  });
  if (diff.isPending) return <p className="fp-hint" role="status">{t("filePanel.loading")}</p>;
  if (diff.isError) return <p className="fp-error" role="alert">{String(diff.error)}</p>;
  const hunks = diff.data.flatMap((d) => d.hunks);
  if (!hunks.length) return <p className="fp-hint">{t(diff.data.some((d) => d.isBinary) ? "fp.git.binary" : "filePanel.noDiff")}</p>;
  return (
    <pre className="fp-code fp-git-diff" tabIndex={0} aria-label={file}>
      {hunks.map((hunk, i) => (
        <span key={i}>
          <span className="fp-git-hunk">{hunk.header}{"\n"}</span>
          {hunk.lines.map((line, j) => (
            <span key={j} className={line.kind === "add" ? "fp-add" : line.kind === "del" ? "fp-del" : ""}>
              {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}{line.content}{"\n"}
            </span>
          ))}
        </span>
      ))}
    </pre>
  );
}

/** Git in the side panel: what changed, the commit and the last commits. The rest is on the review screen. */
export function GitPane({ root, onReview }: { root: string; onReview: () => void }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const [openFile, setOpenFile] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const status = useQuery({
    queryKey: ["review-status", root],
    queryFn: () => api.reviewStatus(root),
    refetchInterval: 5_000,
    retry: false,
  });
  const commits = useQuery({
    queryKey: ["review-commits", root, "last"],
    queryFn: () => api.reviewListCommits(root, 10),
    refetchInterval: 5_000,
    retry: false,
  });

  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast(String(error));
    } finally {
      await Promise.all(["review-status", "review-diff", "review-commits", "review-undo"]
        .map((name) => qc.invalidateQueries({ queryKey: [name, root] })));
      setBusy(false);
    }
  };

  const files = status.data?.files ?? [];
  const staged = files.filter((f) => f.staged);
  const changed = files.filter((f) => f.unstaged || f.untracked || f.conflicted);
  const canCommit = Boolean(message.trim()) && staged.length > 0 && !busy;
  const commit = () => run(async () => {
    const hash = await api.reviewCommit(root, message.trim());
    setMessage("");
    toast(t("rv.commitDone", { hash }));
  });

  const section = (title: string, list: ReviewStatusFile[], isStaged: boolean) => list.length > 0 && (
    <section aria-label={title}>
      <h3 className="fp-git-title">{title} <span className="mono">{list.length}</span></h3>
      {list.map((f) => {
        const side: Side = isStaged ? "staged" : f.untracked ? "untracked" : "unstaged";
        const id = `${isStaged}:${f.path}`;
        const open = openFile === id;
        const cut = f.path.lastIndexOf("/") + 1;
        const action = `${t(isStaged ? "rv.unstageFile" : "rv.stageFile")}: ${f.path}`;
        return (
          <div key={id}>
            <div className="fp-git-row" data-open={open}>
              <button type="button" className="fp-git-file" aria-expanded={open} title={f.path} onClick={() => setOpenFile(open ? "" : id)}>
                {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                <span className="fp-name">{f.path.slice(cut)} <span className="muted">{f.path.slice(0, cut)}</span></span>
                <span className="fp-status">{(isStaged ? f.indexStatus : f.worktreeStatus) ?? f.flag}</span>
              </button>
              <button type="button" className="icon-btn" disabled={busy} title={action} aria-label={action}
                onClick={() => void run(() => (isStaged ? api.reviewUnstagePath(root, f.path) : api.reviewStagePath(root, f.path)))}>
                {isStaged ? <Minus size={13} /> : <Plus size={13} />}
              </button>
            </div>
            {open && <FileDiff root={root} file={f.path} side={side} />}
          </div>
        );
      })}
    </section>
  );

  return (
    <div className="fp-git">
      <div className="fp-git-head">
        <GitBranch size={13} aria-hidden="true" />
        <span className="mono fp-name" title={status.data?.branch ?? ""}>{status.data?.branch ?? "—"}</span>
        {status.data && status.data.ahead > 0 && <span className="mono muted" title={t("fp.git.ahead")}>↑{status.data.ahead}</span>}
        {status.data && status.data.behind > 0 && <span className="mono muted" title={t("fp.git.behind")}>↓{status.data.behind}</span>}
        <button type="button" className="btn-ghost btn-sm" title={t("fp.reviewLink")} onClick={onReview}>
          {t("fp.git.full")} <ExternalLink size={12} aria-hidden="true" />
        </button>
      </div>
      {status.isError ? <p className="fp-error" role="alert">{String(status.error)}</p>
        : status.isPending ? <p className="fp-hint" role="status">{t("rv.loading")}</p> : (
        <>
          <div className="fp-git-list">
            {!files.length && <p className="fp-hint">{t("fp.git.clean")}</p>}
            {section(t("rv.modeStaged"), staged, true)}
            {section(t("rv.tabChanges"), changed, false)}
            <section aria-label={t("rv.historyTitle")}>
              <h3 className="fp-git-title">{t("rv.historyTitle")}</h3>
              {commits.isError && <p className="fp-error" role="alert">{String(commits.error)}</p>}
              {commits.data?.length === 0 && <p className="fp-hint">{t("rv.historyEmpty")}</p>}
              {commits.data?.map((c) => (
                <div key={c.hash} className="fp-git-commit" title={`${c.subject}\n${c.authorName} · ${c.date}`}>
                  <span className="mono muted">{c.shortHash}</span>
                  <span className="fp-name">{c.subject}</span>
                </div>
              ))}
            </section>
          </div>
          {files.length > 0 && (
            <div className="fp-git-form">
              <textarea data-sentence-end="off" rows={2} value={message} placeholder={t("rv.commitPlaceholder")} aria-label={t("rv.commitAria")}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canCommit) {
                    e.preventDefault();
                    void commit();
                  }
                }} />
              <div className="between">
                <span className="muted">{staged.length ? t("rv.commitStagedHint", { n: staged.length }) : t("rv.commitNoStaged")}</span>
                <button type="button" className="btn-primary btn-sm" disabled={!canCommit} onClick={() => void commit()}>{t("rv.commitBtn")}</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
