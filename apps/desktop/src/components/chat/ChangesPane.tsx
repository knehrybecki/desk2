import { useEffect, useMemo, useRef, useState } from "react";
import type { FileChange } from "@desk2/protocol";
import { Seg } from "@/components/ui/seg";
import { useTr } from "@/dc/useTr";
import { changedFiles, conversationChanges, hunkRows, totals, within, type DiffRow } from "@/lib/answerParts";
import type { AgentTurn, Turn } from "@/lib/chatModel";
import { addRemark, clearRemarks, closeChanges, dropRemark, useChangesPane, type Remark } from "@/lib/chatView";
import { Counts, DiffLine, FileName } from "./DiffLines";
import { Chevron, D, Icon } from "./icons";
import "@/components/history/history.css";
import "./parts.css";

/** Lines drawn at once: the files after them open when the person asks. */
const MAX_OPEN = 1_500;
const sizeOf = (file: FileChange) => file.hunks.reduce((n, hunk) => n + hunk.lines.length, 0);
const pathOf = (file: FileChange) => file.moved ?? file.path;

function RemarkField({ onAdd, onCancel }: { onAdd: (text: string) => void; onCancel: () => void }) {
  const tr = useTr();
  const [text, setText] = useState("");
  return (
    <form className="cx-note" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onAdd(text.trim()); }}>
      <input
        autoFocus className="grow" aria-label={tr("Uwaga do linii")} placeholder={tr("Co tu zmienić?")} value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          onCancel();
        }}
      />
      <button type="submit" className="sbtn" disabled={!text.trim()}>{tr("Dodaj")}</button>
    </form>
  );
}

function File({ file, root, chatId, notes, asked, start }: { file: FileChange; root: string; chatId: string; notes: Remark[]; asked: object | null; start: boolean }) {
  const tr = useTr();
  const [open, setOpen] = useState(start);
  const [writing, write] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const path = within(pathOf(file), root);
  useEffect(() => {
    if (!asked) return;
    setOpen(true);
    card.current?.scrollIntoView({ block: "start" });
  }, [asked]);
  const line = (row: DiffRow, key: string) => {
    const at = { path, line: (row.now ?? row.old)!, old: row.now === null };
    const said = notes.filter((note) => note.line === at.line && note.old === at.old);
    return (
      <div key={key}>
        <DiffLine row={row} path={path} numbers={[row.old, row.now]}>
          <button type="button" className="cx-note-btn" aria-label={tr("Dodaj uwagę do linii")} title={tr("Dodaj uwagę")} onClick={() => write(key)}><Icon d={D.task} size={12} width={2.5} /></button>
        </DiffLine>
        {said.map((note, i) => (
          <div key={i} className="cx-note">
            <span className="grow">{note.text}</span>
            <button type="button" className="icon-btn" aria-label={tr("Usuń uwagę")} title={tr("Usuń uwagę")} onClick={() => dropRemark(chatId, note)}><Icon d={D.close} size={12} width={2} /></button>
          </div>
        ))}
        {writing === key && <RemarkField onAdd={(text) => { addRemark(chatId, { ...at, text }); write(null); }} onCancel={() => write(null)} />}
      </div>
    );
  };
  return (
    <div className="cx-card" ref={card}>
      <button type="button" className="cx-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Chevron /><FileName path={path} kind={file.kind} from={file.moved && file.path} tr={tr} /><span className="grow" /><Counts {...file} />
      </button>
      {open && (
        <div className="cx-diff">
          <div className="cx-lines">
            {file.hunks.map((hunk, h) => {
              const rows = hunkRows(hunk);
              const first = rows.find((row) => row.now !== null)?.now ?? hunk.new;
              const last = rows.findLast((row) => row.now !== null)?.now ?? first;
              return (
                <div key={h}>
                  {(file.kind !== "add" || h > 0) && <span className="cx-skip">{`@@ ${first === last ? first : `${first}–${last}`}`}</span>}
                  {rows.map((row, i) => line(row, `${h}.${i}`))}
                </div>
              );
            })}
            {file.cut && <span className="cx-skip">{tr(file.hunks.length ? "Dalszych linii Desk nie zachował." : "Linii tej zmiany Desk nie zachował.")}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The files the agent changed, beside the conversation. Remarks on their lines go to the next message. */
export function ChangesPane({ chatId, turns, root, onRemarks }: { chatId: string; turns: Turn[]; root: string; onRemarks: (text: string) => void }) {
  const tr = useTr();
  const { turnId, show, notes } = useChangesPane(chatId);
  const [scope, setScope] = useState<"answer" | "all">("answer");
  // An answer was asked for: it is what the pane shows, also when the whole conversation was chosen before.
  const [asked, setAsked] = useState({ turnId, show });
  if (asked.turnId !== turnId || asked.show !== show) {
    setAsked({ turnId, show });
    setScope("answer");
  }
  const pane = useRef<HTMLElement>(null);
  const files = useMemo(() => {
    if (scope === "all") return conversationChanges(turns);
    const answers = turns.filter((t): t is AgentTurn => t.role === "agent");
    const of = (turn: AgentTurn | undefined) => (turn ? [...changedFiles(turn.blocks).values()] : []);
    return of(answers.find((t) => t.id === turnId) ?? answers.findLast((t) => changedFiles(t.blocks).size > 0));
  }, [turns, scope, turnId]);
  const { added, removed } = totals(files);
  let drawn = 0;
  const send = () => {
    const lines = notes.map((n) => `- ${n.path}:${n.line}${n.old ? ` ${tr("(przed zmianą)")}` : ""}: ${n.text}`);
    onRemarks([tr("Uwagi do zmian:"), ...lines].join("\n"));
    clearRemarks(chatId);
    // In a narrow window the pane covers the message field.
    if (pane.current && getComputedStyle(pane.current).position === "absolute") closeChanges(chatId);
  };
  return (
    <aside
      className="cx-pane" ref={pane} aria-label={tr("Zmiany w plikach")}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        closeChanges(chatId);
      }}
    >
      <header className="cx-pane-head">
        <b>{tr("Zmiany")}</b><Counts added={added} removed={removed} /><span className="grow" />
        <Seg className="sh-tabs" label={tr("Zakres zmian")} value={scope} onChange={setScope} options={[{ id: "answer", label: tr("Ta odpowiedź") }, { id: "all", label: tr("Cała rozmowa") }]} />
        <button type="button" className="icon-btn" aria-label={tr("Zamknij zmiany")} title={tr("Zamknij")} onClick={() => closeChanges(chatId)}><Icon d={D.close} /></button>
      </header>
      <div className="cx-pane-body">
        {files.map((file) => {
          const path = pathOf(file);
          const start = drawn < MAX_OPEN;
          drawn += sizeOf(file);
          return <File key={`${scope}-${turnId}-${path}`} file={file} root={root} chatId={chatId} notes={notes.filter((n) => n.path === within(path, root))} asked={show?.path === path ? show : null} start={start} />;
        })}
        {!files.length && <div className="cx-none">{tr(scope === "all" || !conversationChanges(turns).length ? "W tej rozmowie agent nie zmienił żadnego pliku." : "Ta odpowiedź nie zmieniła żadnego pliku.")}</div>}
      </div>
      {notes.length > 0 && (
        <footer className="cx-pane-foot">
          <span className="grow">{notes.length === 1 ? tr("1 uwaga do zmian") : tr("Uwagi do zmian: {n}").replace("{n}", String(notes.length))}</span>
          <button type="button" className="btn-ghost" onClick={() => clearRemarks(chatId)}>{tr("Usuń")}</button>
          <button type="button" className="btn-primary" onClick={send}>{tr("Dodaj do wiadomości")}</button>
        </footer>
      )}
    </aside>
  );
}
