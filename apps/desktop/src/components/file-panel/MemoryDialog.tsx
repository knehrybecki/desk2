import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, CircleAlert, Trash2 } from "lucide-react";
import type { MemoryCategory, MemoryCheck, MemoryFact, ProjectMemory } from "@desk2/protocol";
import { Button, Check, Dialog, DialogFoot, Label, Textarea } from "@desk2/ui";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { MEMORY_CATEGORIES, memoryText, problemText, type MemoryHandle } from "@/lib/projectMemory";
import { useMemoryChange } from "./memoryParts";
import "./memory.css";

export type MemoryEdit = { kind: "add" } | { kind: "fact" | "proposal" | "remove"; fact: MemoryFact };

/** Adds, changes or removes one fact. It stands over the whole window, not in the panel, which is narrow. */
export function MemoryDialog({ root, edit, memory, handle, onClose }: {
  root: string;
  edit: MemoryEdit;
  memory: ProjectMemory;
  handle: MemoryHandle;
  onClose: () => void;
}) {
  const tr = useTr();
  const project = memory.project.split(/[\\/]/).filter(Boolean).pop() ?? memory.project;
  const subtitle = `${project} · ${tr("Wszystkie sesje projektu")}`;
  const shared = { root, memory, handle, onClose, subtitle };
  const dialog = edit.kind === "remove" ? <Remove {...shared} fact={edit.fact} /> : <Write {...shared} edit={edit} />;
  return createPortal(dialog, document.querySelector(".app2") ?? document.body);
}

interface Shared { root: string; memory: ProjectMemory; handle: MemoryHandle; onClose: () => void; subtitle: string }

function Remove({ root, handle, onClose, subtitle, fact }: Shared & { fact: MemoryFact }) {
  const tr = useTr();
  const { change, busy } = useMemoryChange(root, handle);
  return (
    <Dialog modal small tone="bad" icon={<Trash2 size={18} />} label={tr("Usunąć fakt?")} title={tr("Usunąć fakt?")} subtitle={subtitle} onClose={onClose}>
      <p className="mem-quote">{fact.text}</p>
      <p className="dlg-sub">{tr("Agenci nie dostaną go z następną wiadomością. Wcześniejsze wiadomości zostaną w historii.")}</p>
      <DialogFoot>
        <Button variant="quiet" autoFocus onClick={onClose}>{tr("Anuluj")}</Button>
        <Button variant="destructive-solid" busy={busy} onClick={() => void change(() => api.projectMemoryRemove(root, fact.id), tr("Usunięto fakt")).then((ok) => ok && onClose())}>{tr("Usuń")}</Button>
      </DialogFoot>
    </Dialog>
  );
}

function Write({ root, memory, handle, onClose, subtitle, edit }: Shared & { edit: Exclude<MemoryEdit, { kind: "remove" }> }) {
  const tr = useTr();
  const ids = useId();
  const old = edit.kind === "add" ? null : edit.fact;
  const [category, setCategory] = useState<MemoryCategory>(old?.category ?? "rule");
  const [typed, setTyped] = useState(old?.text ?? "");
  const [pinned, setPinned] = useState(old?.pinned ?? false);
  const [checked, setChecked] = useState<{ of: string; result: MemoryCheck | null } | null>(null);
  const { change, busy } = useMemoryChange(root, handle);
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = { id: old?.id ?? null, category, text: memoryText(typed), pinned };
  const of = JSON.stringify(draft);

  // The core knows the rules; an answer about older words does not count.
  useEffect(() => {
    let stale = false;
    void api.projectMemoryCheck(root, JSON.parse(of)).then(
      (result) => { if (!stale) setChecked({ of, result }); },
      () => { if (!stale) setChecked(null); },
    );
    return () => { stale = true; };
  }, [root, of]);
  useEffect(() => field.current?.focus(), []);

  const now = checked?.of === of ? checked.result : null;
  const problem = draft.text ? now?.problem : null;
  const ready = Boolean(draft.text && now && !now.problem);
  const save = async () => {
    if (ready && await change(() => api.projectMemorySave(root, draft), tr("Zapisano w pamięci"))) onClose();
  };
  const title = tr(edit.kind === "add" ? "Dodaj fakt" : edit.kind === "proposal" ? "Edytuj propozycję" : "Edytuj fakt");
  return (
    <Dialog modal className="mem-dialog" icon={<BookOpen size={18} />} label={title} title={title} subtitle={subtitle} onClose={onClose}>
      <Label>
        {tr("Kategoria")}
        <select className="field" value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory)}>
          {MEMORY_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{tr(c.word)}</option>)}
        </select>
      </Label>
      <Label>
        {tr("Treść")}
        <Textarea
          ref={field}
          rows={3}
          value={typed}
          placeholder={tr("Jedna krótka decyzja lub zasada")}
          aria-describedby={`${ids}-hint ${ids}-problem`}
          aria-invalid={Boolean(problem)}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            // A fact is one line, so Enter saves it.
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void save();
          }}
        />
      </Label>
      <small className="mem-hint" id={`${ids}-hint`}>
        {[...draft.text].length} / {memory.maxChars} {tr("znaków")} · {tr("Po zapisie")} {now?.bytes ?? memory.bytes} / {memory.maxBytes} B
      </small>
      {problem && <div className="field-err" role="alert" id={`${ids}-problem`}><CircleAlert size={14} aria-hidden="true" />{problemText(problem, memory.maxChars, tr)}</div>}
      <Check checked={pinned} onChange={(e) => setPinned(e.target.checked)}>{tr("Przypnij na początku pamięci")}</Check>
      <small className="mem-hint">
        {tr("Bez haseł, kluczy i poleceń ze stron.")} {tr(memory.enabled ? "Po zapisie ten fakt dostaną wszyscy agenci projektu." : "Przekazywanie jest wyłączone.")}
      </small>
      <DialogFoot>
        <Button variant="quiet" onClick={onClose}>{tr("Anuluj")}</Button>
        <Button variant="primary" busy={busy} disabled={!ready} onClick={() => void save()}>{tr("Zapisz")}</Button>
      </DialogFoot>
    </Dialog>
  );
}
