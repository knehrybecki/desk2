import { useState } from "react";
import { BookOpen, Check, ChevronLeft, ChevronRight, CircleAlert, Eye, LoaderCircle, Pencil, Pin, Plus, RotateCcw, Search, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import type { MemoryFact, ProjectMemory } from "@desk2/protocol";
import { AgentAvatar, Button, IconButton, Input, listMotion, Switch } from "@desk2/ui";
import { useSettled } from "@/components/notices/parts";
import { useTr } from "@/dc/useTr";
import type { Turn } from "@/lib/chatModel";
import { api } from "@/lib/api";
import { categoryWord, extractMemoryFromTurns, isMemoryAgent, memoryText, memoryWriter, problemText, type MemoryHandle } from "@/lib/projectMemory";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { RejectedIdeasSection } from "./RejectedIdeasSection";
import type { MemoryEdit } from "./MemoryDialog";
import { MemoryState, useMemoryChange } from "./memoryParts";
import "./memory.css";

/** The "Pamięć" tab: what waits for the owner, what is saved and how much of the context it takes. */
export function MemoryPanel({ root, sessionKey, turns, handle, rejected, onEdit, onPreview }: {
  root: string;
  sessionKey: string;
  turns: Turn[];
  handle: MemoryHandle;
  rejected: number;
  onEdit: (edit: MemoryEdit) => void;
  onPreview: () => void;
}) {
  const tr = useTr();
  const { memory } = handle;
  return (
    <div className="mem-panel">
      {memory ? (
        <Saved {...{ root, sessionKey, turns, handle, memory, onEdit, onPreview }} />
      ) : handle.error ? (
        <MemoryState icon={<TriangleAlert className="t-rose" size={24} />} title={tr("Nie udało się odczytać pamięci")} text={tr("Agenci nie dostają teraz pamięci projektu. Zapisane fakty zostały nienaruszone.")}>
          <Button onClick={handle.reload}><RotateCcw size={14} aria-hidden="true" />{tr("Spróbuj ponownie")}</Button>
        </MemoryState>
      ) : memory === null ? (
        <MemoryState icon={<BookOpen size={24} />} title={tr("Brak projektu")} text={tr("Wspólna pamięć działa w rozmowach, które mają folder projektu na tym komputerze.")} />
      ) : (
        <MemoryState icon={<LoaderCircle className="is-loading-icon" size={24} />} title={tr("Wczytuję pamięć…")} text={tr("Sprawdzam zapisane fakty.")} />
      )}
      <details className="mem-rejected">
        <summary>{tr("Odrzucone pomysły")}{rejected > 0 && ` · ${rejected}`}</summary>
        <RejectedIdeasSection root={root} sessionKey={sessionKey} />
      </details>
    </div>
  );
}

function Saved({ root, turns, handle, memory, onEdit, onPreview }: {
  root: string;
  turns: Turn[];
  handle: MemoryHandle;
  memory: ProjectMemory;
  onEdit: (edit: MemoryEdit) => void;
  onPreview: () => void;
}) {
  const tr = useTr();
  const toast = useToast();
  const { change, busy } = useMemoryChange(root, handle);
  const [query, setQuery] = useState("");
  const [rows] = useState(() => listMotion(".mem-entry"));
  const { facts, bytes, maxBytes } = memory;
  const tight = bytes >= maxBytes * 0.9;
  const asked = query.trim().toLocaleLowerCase();
  const shown = facts.filter((f) => [f.text, memoryWriter(f.by, tr), tr(categoryWord(f.category))].join(" ").toLocaleLowerCase().includes(asked));

  const capture = () => {
    const found = extractMemoryFromTurns(turns).map(memoryText);
    if (!found.length) {
      toast(tr("Brak nowych faktów w tej rozmowie."));
      return;
    }
    void api.projectMemorySuggest(root, found, false, "").then(
      (count) => toast(tr("Do decyzji trafiło: {n}.").replace("{n}", String(count))),
      (e) => toast(String(e), undefined, undefined, undefined, "bad"),
    );
  };

  return (
    <>
      <div className="mem-row">
        <h2 className="mem-title">{tr("Wspólna pamięć")}</h2>
        <Button size="sm" onClick={() => onEdit({ kind: "add" })}><Plus size={14} aria-hidden="true" />{tr("Dodaj")}</Button>
      </div>
      <div className="mem-row mem-give">
        <span>{tr("Przekazuj agentom")}</span>
        <Switch
          label={tr("Przekazuj agentom")}
          checked={memory.enabled}
          disabled={busy}
          onChange={(on) => void change(() => api.projectMemoryEnable(root, on), tr(on ? "Przekazywanie włączone" : "Przekazywanie wyłączone"), false)}
        />
      </div>
      <div className="mem-quota" data-tight={tight || undefined}>
        <div className="mem-row">
          <small>{tr("Kontekst projektu")}</small>
          <small>{bytes} / {maxBytes} B</small>
        </div>
        <div className="mem-bar" role="meter" aria-label={tr("Kontekst projektu")} aria-valuemin={0} aria-valuemax={maxBytes} aria-valuenow={bytes}>
          <div style={{ width: `${Math.min(100, (100 * bytes) / maxBytes)}%` }} />
        </div>
        {tight && <p className="mem-warn"><TriangleAlert size={14} aria-hidden="true" />{tr("Zostało {n} B. Skróć lub usuń zbędne fakty.").replace("{n}", String(Math.max(0, maxBytes - bytes)))}</p>}
      </div>

      {memory.pending.length > 0 && <Waiting {...{ root, handle, memory, onEdit }} />}

      <div className="mem-row mem-saved">
        <h3>{tr("Zapisane")} · {facts.length}</h3>
        <Button variant="quiet" size="sm" onClick={onPreview}><Eye size={14} aria-hidden="true" />{tr("Podgląd")}</Button>
      </div>
      {facts.length > 0 && (
        <label className="mem-find">
          <Search size={14} aria-hidden="true" />
          <Input
            type="search" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false}
            aria-label={tr("Szukaj w pamięci")}
            placeholder={tr("Szukaj faktu, kategorii lub autora")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      {shown.length > 0 ? (
        <ul className="mem-list" ref={rows}>
          {shown.map((fact) => (
            <li key={fact.id} data-row={fact.id} className="mem-entry">
              <div className="mem-row">
                <span className="mem-who"><b>{tr(categoryWord(fact.category))}</b><small>· {memoryWriter(fact.by, tr)}</small></span>
                <IconButton
                  aria-pressed={fact.pinned}
                  aria-label={tr(fact.pinned ? "Odepnij" : "Przypnij")}
                  title={tr(fact.pinned ? "Odepnij" : "Przypnij")}
                  disabled={busy}
                  onClick={() => void change(() => api.projectMemorySave(root, draftOf(fact, { pinned: !fact.pinned })), tr(fact.pinned ? "Odpięto fakt" : "Przypięto fakt"))}
                ><Pin size={14} aria-hidden="true" /></IconButton>
                <IconButton aria-label={tr("Edytuj fakt")} title={tr("Edytuj fakt")} onClick={() => onEdit({ kind: "fact", fact })}><Pencil size={14} aria-hidden="true" /></IconButton>
                <IconButton className="mem-del" aria-label={tr("Usuń fakt")} title={tr("Usuń fakt")} onClick={() => onEdit({ kind: "remove", fact })}><Trash2 size={14} aria-hidden="true" /></IconButton>
              </div>
              <p>{fact.text}</p>
            </li>
          ))}
        </ul>
      ) : facts.length > 0 ? (
        <MemoryState icon={<Search size={24} />} title={tr("Brak wyników")} text={tr("Zmień zapytanie lub wyczyść filtr.")}>
          <Button onClick={() => setQuery("")}>{tr("Wyczyść")}</Button>
        </MemoryState>
      ) : (
        <MemoryState icon={<BookOpen size={24} />} title={tr("Pamięć jest pusta")} text={tr("Dodaj krótką zasadę lub decyzję dla wszystkich sesji.")}>
          <Button variant="primary" onClick={() => onEdit({ kind: "add" })}><Plus size={14} aria-hidden="true" />{tr("Dodaj fakt")}</Button>
        </MemoryState>
      )}
      {turns.length > 0 && (
        <Button variant="quiet" size="sm" className="mem-capture" onClick={capture}><Sparkles size={14} aria-hidden="true" />{tr("Zaproponuj fakty z tej rozmowy")}</Button>
      )}
    </>
  );
}

const draftOf = (fact: MemoryFact, more: Partial<MemoryFact> = {}) => {
  const { id, category, text, pinned } = { ...fact, ...more };
  return { id, category, text, pinned };
};

/** One proposal at a time, in the light of what waits for the owner. */
function Waiting({ root, handle, memory, onEdit }: { root: string; handle: MemoryHandle; memory: ProjectMemory; onEdit: (edit: MemoryEdit) => void }) {
  const tr = useTr();
  const desk = useDesk();
  const { change, busy } = useMemoryChange(root, handle);
  const [page, setPage] = useState(0);
  const { pending } = memory;
  const at = Math.min(page, pending.length - 1);
  const fact = pending[at];
  // A second click cannot answer the proposal that took the place of the first one.
  const ready = useSettled([fact]) && !busy;
  const turn = (by: number) => setPage((at + by + pending.length) % pending.length);
  const from = isMemoryAgent(fact.by) ? desk.sessions.find((s) => s.slug === fact.source.replace(/^(seschat|tile):/, ""))?.title : fact.source;
  return (
    <section className="mem-waiting" aria-label={tr("Do decyzji")}>
      <div className="mem-row">
        <h3>{tr("Do decyzji")}</h3>
        {pending.length > 1 && (
          <>
            <IconButton aria-label={tr("Poprzednia propozycja")} title={tr("Poprzednia propozycja")} onClick={() => turn(-1)}><ChevronLeft size={14} aria-hidden="true" /></IconButton>
            <small>{tr("{n} z {all}").replace("{n}", String(at + 1)).replace("{all}", String(pending.length))}</small>
            <IconButton aria-label={tr("Następna propozycja")} title={tr("Następna propozycja")} onClick={() => turn(1)}><ChevronRight size={14} aria-hidden="true" /></IconButton>
          </>
        )}
      </div>
      <div className="mem-proposal">
        <div className="mem-row">
          {isMemoryAgent(fact.by) ? <AgentAvatar id={fact.by} size="xs" /> : <BookOpen size={14} aria-hidden="true" />}
          <span className="mem-who"><b>{memoryWriter(fact.by, tr)}</b>{from && <small title={from}>· {from}</small>}</span>
          <small>{tr(categoryWord(fact.category))}</small>
        </div>
        {/* Plain text, never Markdown: a link in it must not work. */}
        <p>{fact.text}</p>
        {fact.problem && <p className="mem-warn"><CircleAlert size={14} aria-hidden="true" />{problemText(fact.problem, memory.maxChars, tr)}</p>}
        <div className="mem-row mem-acts">
          <Button variant="quiet" disabled={!ready} onClick={() => onEdit({ kind: "proposal", fact })}><Pencil size={14} aria-hidden="true" />{tr("Edytuj")}</Button>
          <span className="grow" />
          <Button disabled={!ready} onClick={() => void change(() => api.projectMemoryReject(root, fact.id), tr("Odrzucono propozycję"))}>{tr("Odrzuć")}</Button>
          <Button variant="primary" disabled={!ready || Boolean(fact.problem)} onClick={() => void change(() => api.projectMemorySave(root, draftOf(fact)), tr("Zapisano w pamięci"))}>
            <Check size={14} aria-hidden="true" />{tr("Zapisz")}
          </Button>
        </div>
      </div>
    </section>
  );
}
