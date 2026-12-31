import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { DiffFile, GraphCommit } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { usePrefs } from "@/state/prefs";
import { commitLines, commitRefs, ROW, type CommitLine } from "./commitLines";
import { DIFF_FLAG, fileTone, formatRelativeDate, splitPath } from "./reviewModel";

const PAGE = 200;
/** The most that the core gives. */
const MOST = 2000;
/** A lock file can have a hundred thousand changed lines: all of them at once would stop the window. */
const MOST_LINES = 3000;
const TONES = ["var(--accent)", "var(--emerald)", "var(--accent-2)", "var(--fg-subtle)"];

type OnFileMenu = (event: MouseEvent<HTMLElement>, file: string) => void;

const Row = memo(function Row({ row, line, width, selected, reachable, lang, onPick }: {
  row: GraphCommit; line?: CommitLine; width: number; selected: boolean; reachable: boolean; lang: "pl" | "en"; onPick: (hash: string) => void;
}) {
  const { commit } = row;
  return (
    <button type="button" role="option" className="rv-commit" data-hash={commit.hash} aria-selected={selected} tabIndex={reachable ? 0 : -1} onClick={() => onPick(commit.hash)}>
      {line ? (
        <svg width={width} height={ROW} fill="none" strokeWidth="2" aria-hidden="true">
          {line.strokes.map((s, i) => <path key={i} d={s.d} stroke={TONES[s.tone]} />)}
          <circle cx={line.x} cy={ROW / 2} r="4" fill={TONES[line.tone]} stroke="var(--canvas)" />
        </svg>
      ) : <span />}
      <span className="rv-subject">
        <span className="rv-cut" title={commit.subject}>{commit.subject}</span>
        {commitRefs(row.refs).map((ref) => <span key={ref.name} className={`badge mono rv-cut${ref.head ? " badge--accent" : ""}`} title={ref.name}>{ref.name}</span>)}
      </span>
      <span className="rv-author rv-cut muted">{commit.authorName}</span>
      <time className="muted" dateTime={commit.date}>{formatRelativeDate(commit.date, lang, Date.now())}</time>
    </button>
  );
});

/** Files in their folders, in the order git gives them. */
function byFolder(files: DiffFile[]): [string, DiffFile[]][] {
  const out = new Map<string, DiffFile[]>();
  for (const file of files) {
    const { dir } = splitPath(file.path);
    out.set(dir, [...(out.get(dir) ?? []), file]);
  }
  return [...out];
}

function FileDiff({ projectPath, hash, file }: { projectPath: string; hash: string; file: string }) {
  const tr = useTr();
  const query = useQuery({
    queryKey: ["review-commit-file", projectPath, hash, file],
    queryFn: () => api.reviewCommitDiff(projectPath, hash, file),
    // A commit never changes.
    staleTime: Infinity, gcTime: 60_000, retry: false,
  });
  const diff = query.data?.files[0];
  let left = MOST_LINES;
  const hunks = (diff?.hunks ?? []).flatMap((hunk) => {
    const lines = hunk.lines.slice(0, left);
    left -= lines.length;
    return lines.length ? [{ header: hunk.header, lines }] : [];
  });
  const cut = (diff?.hunks ?? []).reduce((n, h) => n + h.lines.length, 0) > MOST_LINES;
  const notice = query.isPending ? tr("Wczytuję zmiany git…")
    : diff?.isBinary ? tr("Plik binarny — brak podglądu tekstowego.")
    : !query.isError && !hunks.length ? tr("Brak różnic w tym widoku.") : "";
  return (
    <div className="diff surface rv-hist-diff">
      <div className="grow rv-lines">
        {query.isError && <div className="rv-err-box" role="alert">{String(query.error)}</div>}
        {notice && <div className="rv-empty-box" role="status">{notice}</div>}
        {hunks.map((hunk, h) => (
          <div key={h}>
            <div className="rv-hunk mono"><span className="rv-cut" title={hunk.header}>{hunk.header}</span></div>
            <div style={{ padding: "4px 0" }}>
              {hunk.lines.map((line, i) => (
                <pre key={i}><span className={`rv-code ${line.kind === "context" ? "" : line.kind}`}>
                  <span className="ln"><span>{line.oldLine ?? ""}</span><span>{line.newLine ?? ""}</span></span>
                  <span style={{ flex: "none", width: "2ch", userSelect: "none" }}>{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
                  <span className="rv-source">{line.content}</span>
                </span></pre>
              ))}
            </div>
          </div>
        ))}
        {cut && <div className="rv-empty-box">{tr("Pokazano pierwsze {n} linii.").replace("{n}", String(MOST_LINES))}</div>}
      </div>
    </div>
  );
}

/** Review → History: the commits, and next to them what the chosen one changed. Mockup: docs/mockups/historia-git. */
export function ReviewHistory({ projectPath, branch, onFileMenu }: { projectPath: string; branch: string; onFileMenu: OnFileMenu }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const [all, setAll] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [text, setText] = useState("");
  const [author, setAuthor] = useState("");
  const [picked, setPicked] = useState("");
  const [file, setFile] = useState("");
  /** Only in a narrow window, where the details lie on the list. */
  const [sideOpen, setSideOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const backTo = useRef("");
  const backButton = useRef<HTMLButtonElement>(null);

  const commitsQuery = useQuery({
    queryKey: ["review-commits", projectPath, all, limit],
    queryFn: () => api.reviewGraph(projectPath, limit, all),
    refetchInterval: 5_000, retry: false, placeholderData: keepPreviousData,
  });
  const commits = useMemo(() => commitsQuery.data ?? [], [commitsQuery.data]);
  const authors = useMemo(() => [...new Set(commits.map((c) => c.commit.authorName))].sort((a, b) => a.localeCompare(b, lang)), [commits, lang]);
  const lines = useMemo(() => commitLines(commits), [commits]);
  const query = text.trim().toLowerCase();
  const filtered = Boolean(query || author);
  const shown = useMemo(() => commits.map((row, i) => ({ row, line: lines.rows[i] })).filter(({ row: { commit } }) =>
    (!author || commit.authorName === author)
    && (!query || commit.subject.toLowerCase().includes(query) || commit.hash.startsWith(query))), [author, commits, lines, query]);

  const current = commits.find((c) => c.commit.hash === picked) ?? commits[0];
  const hash = current?.commit.hash ?? "";
  // Holding an arrow goes through many commits: git is asked about the one where it stops.
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(hash), asked ? 120 : 0);
    return () => clearTimeout(timer);
  }, [asked, hash]);
  const details = useQuery({
    queryKey: ["review-commit-diff", projectPath, hash],
    queryFn: () => api.reviewCommitDiff(projectPath, hash),
    enabled: Boolean(hash) && asked === hash,
    staleTime: Infinity, retry: false,
  });
  const files = details.data?.files ?? [];
  const folders = useMemo(() => byFolder(details.data?.files ?? []), [details.data]);

  const pick = useCallback((next: string) => {
    setPicked(next);
    setSideOpen(true);
  }, []);
  const focusRow = (next: string) => list.current?.querySelector<HTMLElement>(`[data-hash="${next}"]`)?.focus();
  const back = () => {
    backTo.current = hash;
    setFile("");
  };
  // WebKit gives a clicked button no focus, so Escape would never get here: the way back takes it. When the file closes
  // the list is drawn again, and the keyboard goes on from the same commit.
  useEffect(() => {
    if (file) backButton.current?.focus();
    if (file || !backTo.current) return;
    focusRow(backTo.current);
    backTo.current = "";
  }, [file]);

  const onListKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const at = shown.findIndex(({ row }) => row.commit.hash === hash);
    const next = shown[at < 0 ? 0 : at + (e.key === "ArrowDown" ? 1 : -1)]?.row.commit.hash;
    if (!next) return;
    setPicked(next);
    focusRow(next);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !(file || sideOpen)) return;
    e.stopPropagation();
    if (file) back();
    else setSideOpen(false);
  };

  const total = (key: "added" | "removed") => files.reduce((n, f) => n + f[key], 0);
  const open = files.find((f) => f.path === file);
  const reach = shown.some(({ row }) => row.commit.hash === hash) ? hash : shown[0]?.row.commit.hash;

  return (
    // A click on the lines of a file keeps the keyboard inside, not on the page behind.
    <div className="rv-hist" tabIndex={-1} style={{ outline: "none" }} onKeyDown={onKey}>
      <div className="rv-hist-main">
        {file ? (
          <>
            <div className="rv-hist-tools">
              <button ref={backButton} type="button" className="btn-ghost btn-sm" onClick={back}>{tr("← Historia")}</button>
              <span className="mono rv-cut grow" title={file} onContextMenu={(e) => onFileMenu(e, file)}>{open?.oldPath ? `${open.oldPath} → ${file}` : file}</span>
              {open && <span className="mono"><span className="t-emerald">+{open.added}</span> <span className="t-rose">-{open.removed}</span></span>}
              <button type="button" className="btn-ghost btn-sm rv-narrow" onClick={() => setSideOpen(true)}>{tr("Zmienione pliki")}</button>
            </div>
            <FileDiff projectPath={projectPath} hash={hash} file={file} />
          </>
        ) : (
          <>
            <div className="rv-hist-tools">
              <input className="field" type="search" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("Szukaj w opisie albo skrócie")} aria-label={tr("Szukaj w historii")} />
              <select className="field" value={author} onChange={(e) => setAuthor(e.target.value)} aria-label={tr("Autor")}>
                <option value="">{tr("Każdy autor")}</option>
                {authors.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <div className="seg" role="group" aria-label={tr("Które gałęzie")}>
                <button type="button" title={branch} aria-pressed={!all} onClick={() => setAll(false)}>{tr("Bieżąca gałąź")}</button>
                <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{tr("Wszystkie gałęzie")}</button>
              </div>
            </div>
            <div className="rv-commits" ref={list} role="listbox" aria-label={tr("Historia commitów")} onKeyDown={onListKey}>
              {commitsQuery.isError && <div className="rv-err-box" role="alert">{String(commitsQuery.error)}</div>}
              {commitsQuery.isPending && <div className="rv-empty-box" role="status">{tr("Wczytuję historię Git…")}</div>}
              {commitsQuery.isSuccess && !shown.length && <div className="rv-empty-box">{filtered ? tr("Nic nie pasuje we wczytanych commitach.") : tr("Brak commitów.")}</div>}
              {shown.map(({ row, line }) => (
                <Row key={row.commit.hash} row={row} line={filtered ? undefined : line} width={lines.width} selected={row.commit.hash === hash}
                  reachable={row.commit.hash === reach} lang={lang} onPick={pick} />
              ))}
              {commits.length >= limit && limit < MOST && (
                <button type="button" className="btn-ghost btn-sm rv-older" disabled={commitsQuery.isPlaceholderData} onClick={() => setLimit(Math.min(MOST, limit + PAGE))}>{tr("Wczytaj starsze")}</button>
              )}
            </div>
          </>
        )}
      </div>
      <aside className={`rv-hist-side${sideOpen ? " is-open" : ""}`} aria-label={tr("Szczegóły commita")}>
        {current && (
          <>
            <section className="stack" style={{ gap: 12 }}>
              <div className="rv-narrow" style={{ justifyContent: "flex-end" }}><button type="button" className="btn-ghost btn-sm" onClick={() => setSideOpen(false)}>{tr("Zamknij")}</button></div>
              <h2 className="rv-hist-title">{current.commit.subject}</h2>
              {details.data?.body && <p className="rv-hist-body">{details.data.body}</p>}
              <dl className="rv-hist-meta">
                <dt className="muted">{tr("Autor")}</dt><dd>{current.commit.authorName}</dd>
                <dt className="muted">{tr("Data")}</dt><dd>{new Date(current.commit.date).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" })}</dd>
                <dt className="muted">{tr("Hash")}</dt><dd className="mono" title={hash}>{current.commit.shortHash}</dd>
                {current.parents.length > 1 && <><dt className="muted">{tr("Scalenie")}</dt><dd>{tr("zmiany względem pierwszego rodzica")}</dd></>}
              </dl>
            </section>
            <section>
              <div className="between">
                <span className="overline">{tr("Zmienione pliki")}</span>
                {details.isSuccess && <span className="mono rv-count">{files.length} · <span className="t-emerald">+{total("added")}</span> <span className="t-rose">-{total("removed")}</span></span>}
              </div>
              {details.isError && <div className="rv-err-box" role="alert">{String(details.error)}</div>}
              {details.isPending && <div className="rv-empty-box rv-files-empty" role="status">{tr("Wczytuję zmiany git…")}</div>}
              {details.isSuccess && !files.length && <div className="rv-empty-box rv-files-empty">{tr("Ten commit nie zmienia plików.")}</div>}
              <div className="stack rv-files" style={{ marginTop: 8 }}>
                {folders.map(([dir, inside]) => (
                  <div key={dir}>
                    {dir && <div className="rv-hist-dir mono rv-cut" title={dir}>{dir}</div>}
                    {inside.map((f) => {
                      const flag = DIFF_FLAG[f.status];
                      return (
                        <button key={f.path} type="button" className="rv-file" aria-pressed={f.path === file} title={f.path} onContextMenu={(e) => onFileMenu(e, f.path)}
                          onClick={() => { setPicked(hash); setFile(f.path); setSideOpen(false); }}>
                          <span className={`mono ui-strong ${fileTone(flag)}`}>{flag}</span>
                          <span className="mono rv-cut">{splitPath(f.path).name}</span>
                          <span className="mono rv-count"><span className="t-emerald">+{f.added}</span> <span className="t-rose">-{f.removed}</span></span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
