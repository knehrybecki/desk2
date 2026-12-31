import { useEffect, useRef, useState } from "react";
import { NotebookPen } from "lucide-react";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { useT } from "@/state/prefs";

const MAX_NOTE = 64_000;

export function sessionNoteKey(root: string, session: string): string {
  return "desk.session-note:" + JSON.stringify([root, session]);
}

function load(storage: Storage, key: string): string {
  try { return storage.getItem(key) ?? ""; } catch { return ""; }
}

export function SessionNote({ root, session, conversation, temporary, word }: {
  root: string;
  session: string;
  conversation?: string | null;
  temporary?: boolean;
  /** With its word, on the closed panel. */
  word?: boolean;
}) {
  const localKey = sessionNoteKey(root, session);
  const key = conversation ? sessionNoteKey(root, "conversation:" + conversation) : localKey;
  const storage = temporary ? window.sessionStorage : window.localStorage;
  return <Note storage={storage} storageKey={key} localKey={localKey} root={root} word={word} />;
}

function Note({ storage, storageKey, localKey, root, word }: {
  storage: Storage; storageKey: string; localKey: string; root: string; word?: boolean;
}) {
  const t = useT();
  const [note, setNote] = useState(() => load(storage, storageKey) || load(storage, localKey));
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const previousKey = useRef(storageKey);

  useEffect(() => {
    if (previousKey.current !== storageKey && previousKey.current !== localKey) setDraft(null);
    previousKey.current = storageKey;
    // When the agent assigns its conversation ID, move the draft thread's
    // saved note to the identity that will also be used for a resumed chat.
    if (storageKey !== localKey) {
      const first = load(storage, localKey);
      if (first) {
        try {
          if (!load(storage, storageKey)) storage.setItem(storageKey, first);
          storage.removeItem(localKey);
        } catch { setError(true); }
      }
    }
    setNote(load(storage, storageKey) || load(storage, localKey));
    const sync = (event: StorageEvent) => {
      if (event.storageArea === storage && (event.key === storageKey || event.key === null)) {
        setNote(load(storage, storageKey));
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [storage, storageKey, localKey]);

  const save = (text: string) => {
    try {
      if (text) storage.setItem(storageKey, text);
      else storage.removeItem(storageKey);
      setNote(text);
      setDraft(null);
      setError(false);
    } catch { setError(true); }
  };

  return <section className="session-note" aria-label={t("fp.sessionNote")}>
    {!note && draft === null ? <button className={word ? "fp-rk" : "icon-btn"} type="button" aria-label={t("fp.pinNote")} title={word ? t("fp.sessionNote") : t("fp.pinNote")} onClick={() => setDraft("")}>
      <NotebookPen size={16} aria-hidden="true" />
      {word && <span>{t("fp.word.note")}</span>}
    </button> : <details open>
      <summary>{t("fp.sessionNote")}</summary>
      {draft === null ? <>
        <div className="session-note-body"><RichMarkdown root={root} text={note} /></div>
        <div className="session-note-actions">
          <button type="button" onClick={() => setDraft(note)}>{t("fp.editNote")}</button>
          <button type="button" onClick={() => save("")}>{t("fp.removeNote")}</button>
        </div>
      </> : <form onSubmit={event => { event.preventDefault(); if (draft.trim()) save(draft); }}>
        <textarea autoFocus aria-label={t("fp.sessionNote")} value={draft} maxLength={MAX_NOTE} onChange={event => setDraft(event.target.value)} />
        <div className="session-note-actions">
          <button type="submit" disabled={!draft.trim()}>{t("fp.saveNote")}</button>
          <button type="button" onClick={() => setDraft(null)}>{t("common.cancel")}</button>
        </div>
      </form>}
      {error && <p className="fp-error" role="alert">{t("fp.noteError")}</p>}
    </details>}
  </section>;
}
