import { useEffect, useMemo, useState } from "react";
import { Trash2, AlertTriangle } from "lucide-react";
import { Dialog, DialogFoot } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api, isTauriRuntime } from "@/lib/api";
import {
  MAX_TINYASR_HINTS,
  computeBudgetSummary,
  emptyUserWordsStore,
  type UserWordsStore,
  type WordEntry,
} from "@/lib/dictationWords";

type FilterKind = "all" | "manual" | "learned" | "candidates";

const EXAMPLES: { word: string; heard: string; label: string }[] = [
  { word: "Makarowski", heard: "", label: "+ Makarowski" },
  { word: "Enova", heard: "enowa", label: "+ enowa → Enova" },
  { word: "Subiekt", heard: "szubiekt", label: "+ szubiekt → Subiekt" },
];

export function DictationWordsCard() {
  const tr = useTr();
  const toast = useToast();
  const [store, setStore] = useState<UserWordsStore>(emptyUserWordsStore);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [search, setSearch] = useState("");
  const [inputWord, setInputWord] = useState("");
  const [inputHeard, setInputHeard] = useState("");
  const [addError, setAddError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editWord, setEditWord] = useState("");
  const [editHeard, setEditHeard] = useState("");
  const [pendingDelete, setPendingDelete] = useState<WordEntry | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    void api
      .dictationWordsGet()
      .then((next) => {
        if (alive && next) setStore(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const budget = useMemo(() => computeBudgetSummary(store.entries), [store.entries]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return budget.sorted.filter((entry) => {
      if (filter === "manual" && entry.source !== "manual") return false;
      if (filter === "learned" && entry.source !== "learned") return false;
      if (q && !entry.word.toLowerCase().includes(q) && !entry.heard.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [budget.sorted, filter, search]);

  const toggleLearning = async (next: boolean) => {
    setStore((prev) => ({ ...prev, learnFromEdits: next }));
    try {
      const updated = await api.dictationWordsSetLearning(next);
      setStore(updated);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const word = inputWord.trim();
    const heard = inputHeard.trim();
    if (word.length < 2) {
      setAddError(tr("Wpisz poprawne słowo (co najmniej 2 znaki)."));
      return;
    }
    if (/[,;]/.test(word) || /[,;]/.test(heard)) {
      setAddError(tr("Przecinek i średnik nie są dozwolone — dodaj każde słowo osobno."));
      return;
    }
    setAddError("");
    try {
      const updated = await api.dictationWordsAdd(heard, word);
      setStore(updated);
      setInputWord("");
      setInputHeard("");
      toast(
        heard
          ? tr("Dodano: {heard} → {word}").replace("{heard}", heard).replace("{word}", word)
          : tr("Dodano słowo: {word}").replace("{word}", word),
      );
    } catch (err) {
      setAddError(String(err instanceof Error ? err.message : err));
    }
  };

  const startEdit = (entry: WordEntry) => {
    setEditingId(entry.id);
    setEditWord(entry.word);
    setEditHeard(entry.heard);
  };

  const saveEdit = async (id: string) => {
    const word = editWord.trim();
    const heard = editHeard.trim();
    if (word.length < 2) return;
    try {
      const updated = await api.dictationWordsUpdate(id, heard, word);
      setStore(updated);
      setEditingId(null);
      toast(tr("Zapisano zmianę w słowniku."));
    } catch (err) {
      toast(String(err instanceof Error ? err.message : err));
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    try {
      const updated = await api.dictationWordsDelete(target.id, target.source === "learned");
      setStore(updated);
      const label = target.heard ? `${target.heard} → ${target.word}` : target.word;
      toast(tr("Usunięto: {word}").replace("{word}", label));
    } catch (err) {
      toast(String(err instanceof Error ? err.message : err));
    }
  };

  const promoteCandidate = async (id: string, heard: string, word: string) => {
    try {
      const updated = await api.dictationWordsPromoteCandidate(id);
      setStore(updated);
      toast(tr("Dodano: {heard} → {word}").replace("{heard}", heard).replace("{word}", word));
    } catch (err) {
      toast(String(err instanceof Error ? err.message : err));
    }
  };

  const rejectCandidate = async (id: string, heard: string, word: string) => {
    try {
      const updated = await api.dictationWordsRejectCandidate(id);
      setStore(updated);
      toast(
        tr("Odrzucono i dodano na czarną listę: {heard} → {word}")
          .replace("{heard}", heard)
          .replace("{word}", word),
      );
    } catch (err) {
      toast(String(err instanceof Error ? err.message : err));
    }
  };

  const clearBlacklist = async () => {
    try {
      const updated = await api.dictationWordsClearBlacklist();
      setStore(updated);
      toast(tr("Wyczyszczono czarną listę."));
    } catch (err) {
      toast(String(err instanceof Error ? err.message : err));
    }
  };

  const rowStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    padding: "12px 20px",
  };

  const padStyle: React.CSSProperties = {
    padding: "16px 20px",
    borderTop: "1px solid var(--hairline)",
  };

  const isOver = budget.overflow > 0;
  const blockedPreview =
    store.blocked.length === 0
      ? tr("pusta")
      : store.blocked
          .slice(0, 3)
          .map((b) => (b.heard ? `${b.heard} → ${b.word}` : b.word))
          .join(", ") + (store.blocked.length > 3 ? ` +${store.blocked.length - 3}` : "");

  return (
    <div className="stack" style={{ gap: 8 }} data-setting-row="dictation-words">
      <div className="between" style={{ gap: 8 }}>
        <h2 className="section">{tr("Moje słowa")}</h2>
        <span className="opt-hint mono" style={{ fontSize: 11 }}>
          {tr("tylko lokalnie · komputer + telefon")}
        </span>
      </div>

      <div
        className="surface"
        style={{
          borderRadius: 12,
          border: "1px solid var(--hairline)",
          padding: 0,
          overflow: "hidden",
        }}
      >
        {/* Stage 2 learning switch */}
        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 500, fontSize: 13 }}>
              {tr("Ucz się z moich poprawek w polach Deska")}
            </div>
            <div className="opt-hint">
              {tr(
                "Gdy poprawisz podyktowane słowo w czacie, Desk ostrożnie je zapamięta (niepewne dopiero za drugim razem; krótkie i zwykłe słowa pomija).",
              )}
            </div>
          </div>
          <Switch
            checked={store.learnFromEdits}
            onChange={(on) => void toggleLearning(on)}
            label={tr("Ucz się z moich poprawek w polach Deska")}
          />
        </div>

        {/* Budget 64 bar */}
        <div style={{ ...padStyle, display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="between" style={{ gap: 8 }}>
            <span style={{ fontWeight: 500, fontSize: 13 }}>
              {tr("Budżet podpowiedzi TinyASR")}
            </span>
            <span className="mono" style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
              {isOver
                ? tr("64 / 64 w TinyASR · {n} poza limitem").replace("{n}", String(budget.overflow))
                : tr("{used} / 64 własnych · {desk} słów Deska")
                    .replace("{used}", String(budget.total))
                    .replace("{desk}", String(budget.deskSlots))}
            </span>
          </div>

          <div
            aria-label={tr("Wykorzystanie limitu 64 podpowiedzi")}
            style={{
              width: "100%",
              height: 8,
              borderRadius: 9999,
              background: "var(--elevated-2)",
              overflow: "hidden",
              display: "flex",
              gap: 2,
            }}
          >
            {budget.manualInBudget > 0 && (
              <div
                style={{
                  width: `${(budget.manualInBudget / MAX_TINYASR_HINTS) * 100}%`,
                  background: isOver ? "var(--amber)" : "var(--accent)",
                  height: "100%",
                }}
              />
            )}
            {budget.learnedInBudget > 0 && (
              <div
                style={{
                  width: `${(budget.learnedInBudget / MAX_TINYASR_HINTS) * 100}%`,
                  background: isOver ? "var(--amber)" : "var(--emerald)",
                  height: "100%",
                }}
              />
            )}
            {budget.deskSlots > 0 && (
              <div
                style={{
                  width: `${(budget.deskSlots / MAX_TINYASR_HINTS) * 100}%`,
                  background: "color-mix(in oklab, var(--fg) 20%, transparent)",
                  height: "100%",
                }}
              />
            )}
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 12,
              fontSize: 11,
              color: "var(--fg-muted)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <span>
              {tr("Ręczne")}: <strong>{budget.manualCount}</strong>
            </span>
            <span>
              {tr("Wyuczone")}: <strong>{budget.learnedCount}</strong>
            </span>
            <span>
              {tr("Słowa Deska")}: <strong>{budget.deskSlots}</strong>
            </span>
            {isOver && (
              <span style={{ color: "var(--amber)" }}>
                {tr("Poza limitem 64")}: <strong>{budget.overflow}</strong>
              </span>
            )}
          </div>

          {isOver && (
            <div
              role="status"
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
                padding: "10px 12px",
                borderRadius: 8,
                background: "color-mix(in oklab, var(--amber) 12%, transparent)",
                border: "1px solid color-mix(in oklab, var(--amber) 34%, transparent)",
                fontSize: 12,
              }}
            >
              <AlertTriangle
                size={16}
                aria-hidden="true"
                style={{ color: "var(--amber)", flexShrink: 0, marginTop: 2 }}
              />
              <div>
                <strong>{tr("Przekroczono limit 64 podpowiedzi TinyASR.")}</strong>{" "}
                {tr(
                  "Pierwszeństwo w modelu mają słowa ręcznie dodane oraz ostatnio używane. Pozostałe pary „usłyszane → poprawne” nadal działają automatycznie po rozpoznaniu tekstu.",
                )}
              </div>
            </div>
          )}
        </div>

        {/* Add form */}
        <div style={padStyle}>
          <form
            onSubmit={(e) => void handleAdd(e)}
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignItems: "flex-end",
            }}
          >
            <div style={{ flex: "1 1 180px", minWidth: 0 }}>
              <label
                htmlFor="dictation-word-correct"
                style={{ display: "block", fontSize: 11, color: "var(--fg-muted)", marginBottom: 4 }}
              >
                {tr("Poprawne słowo (wymagane)")}
              </label>
              <input
                id="dictation-word-correct"
                type="text"
                className="field"
                value={inputWord}
                onChange={(e) => {
                  setInputWord(e.target.value);
                  if (addError) setAddError("");
                }}
                aria-invalid={addError ? "true" : undefined}
                placeholder={tr("np. Makarowski, Enova, Subiekt")}
                style={{ width: "100%" }}
              />
            </div>
            <div style={{ flex: "1 1 180px", minWidth: 0 }}>
              <label
                htmlFor="dictation-word-heard"
                style={{ display: "block", fontSize: 11, color: "var(--fg-muted)", marginBottom: 4 }}
              >
                {tr("Gdy usłyszy (opcjonalnie)")}
              </label>
              <input
                id="dictation-word-heard"
                type="text"
                className="field"
                value={inputHeard}
                onChange={(e) => {
                  setInputHeard(e.target.value);
                  if (addError) setAddError("");
                }}
                placeholder={tr("np. enowa, makarofski")}
                style={{ width: "100%" }}
              />
            </div>
            <button type="submit" className="btn-primary">
              {tr("Dodaj słowo")}
            </button>
          </form>
          {addError && (
            <div className="field-err" role="alert" style={{ marginTop: 6 }}>
              {addError}
            </div>
          )}
        </div>

        {/* Filters + Search */}
        {(store.entries.length > 0 || store.candidates.length > 0) && (
          <div
            style={{
              ...padStyle,
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {(
                [
                  ["all", `${tr("Wszystkie")} (${budget.total})`],
                  ["manual", `${tr("Ręczne")} (${budget.manualCount})`],
                  ["learned", `${tr("Wyuczone")} (${budget.learnedCount})`],
                  ["candidates", `${tr("Oczekujące")} (${store.candidates.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="chip"
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            {filter !== "candidates" && (
              <input
                type="search"
                className="field"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tr("Szukaj słowa…")}
                aria-label={tr("Szukaj słowa…")}
                autoCorrect="off"
                spellCheck={false}
                style={{ width: 180, fontSize: 12 }}
              />
            )}
          </div>
        )}

        {/* List content */}
        {filter === "candidates" ? (
          store.candidates.length === 0 ? (
            <div style={{ ...padStyle, textAlign: "center" }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{tr("Brak oczekujących kandydatów")}</div>
              <div className="opt-hint" style={{ marginTop: 4 }}>
                {tr(
                  "Gdy poprawisz niepewne słowo pierwszy raz, pojawi się tu i poczeka na drugie potwierdzenie.",
                )}
              </div>
            </div>
          ) : (
            <div>
              {store.candidates.map((cand) => (
                <div
                  key={cand.id}
                  style={{ ...rowStyle, borderTop: "1px solid var(--hairline)", flexWrap: "wrap" }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 13 }}>
                      <span style={{ color: "var(--fg-muted)", textDecoration: "line-through" }}>
                        {cand.heard}
                      </span>
                      <span style={{ color: "var(--fg-subtle)" }}>→</span>
                      <strong>{cand.word}</strong>
                      <span
                        className="badge"
                        style={{
                          color: "var(--amber)",
                          borderColor: "color-mix(in oklab, var(--amber) 36%, transparent)",
                          background: "color-mix(in oklab, var(--amber) 12%, transparent)",
                        }}
                      >
                        {tr("Oczekuje · {n}/2").replace("{n}", String(cand.count))}
                      </span>
                    </div>
                    <div className="opt-hint" style={{ fontSize: 11 }}>
                      {tr("Wejdzie automatycznie przy drugiej takiej poprawce albo kliknij „Dodaj teraz”.")}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => void promoteCandidate(cand.id, cand.heard, cand.word)}
                    >
                      {tr("Dodaj teraz")}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ color: "var(--rose)" }}
                      onClick={() => void rejectCandidate(cand.id, cand.heard, cand.word)}
                    >
                      {tr("Odrzuć")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : store.entries.length === 0 ? (
          <div style={{ ...padStyle, textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>{tr("Nie masz jeszcze własnych słów")}</div>
            <div className="opt-hint" style={{ maxWidth: 440 }}>
              {tr(
                "Dodaj nazwiska, nazwy firm lub skróty, które dyktowanie często przekręca. Lista zostaje wyłącznie na tym komputerze i działa też dla dyktowania z telefonu.",
              )}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 6, marginTop: 4 }}>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setInputWord(ex.word);
                    setInputHeard(ex.heard);
                    setAddError("");
                  }}
                >
                  {ex.label}
                </button>
              ))}
            </div>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div style={{ ...padStyle, textAlign: "center" }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>{tr("Brak pasujących słów")}</div>
            <div className="opt-hint" style={{ marginTop: 4 }}>
              {tr("Zmień filtr albo wyczyść pole szukania.")}
            </div>
          </div>
        ) : (
          <div>
            {filteredEntries.map((entry) => {
              const rank = budget.rankById.get(entry.id) ?? 999;
              const inTiny = rank <= MAX_TINYASR_HINTS;

              if (editingId === entry.id) {
                return (
                  <div
                    key={entry.id}
                    style={{ ...rowStyle, borderTop: "1px solid var(--hairline)", flexWrap: "wrap" }}
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, flex: "1 1 240px" }}>
                      <input
                        type="text"
                        className="field"
                        value={editHeard}
                        onChange={(e) => setEditHeard(e.target.value)}
                        placeholder={tr("Gdy usłyszy (opcjonalnie)")}
                        aria-label={tr("Gdy usłyszy (opcjonalnie)")}
                        style={{ width: 160 }}
                      />
                      <span style={{ color: "var(--fg-subtle)" }}>→</span>
                      <input
                        type="text"
                        className="field"
                        value={editWord}
                        onChange={(e) => setEditWord(e.target.value)}
                        placeholder={tr("Poprawne słowo (wymagane)")}
                        aria-label={tr("Poprawne słowo (wymagane)")}
                        style={{ width: 180 }}
                      />
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => void saveEdit(entry.id)}
                      >
                        {tr("Zapisz")}
                      </button>
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={() => setEditingId(null)}
                      >
                        {tr("Anuluj")}
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={entry.id}
                  style={{
                    ...rowStyle,
                    borderTop: "1px solid var(--hairline)",
                    flexWrap: "wrap",
                    opacity: inTiny ? 1 : 0.8,
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0, flex: "1 1 260px" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 13 }}>
                      {entry.heard && (
                        <>
                          <span style={{ color: "var(--fg-muted)", textDecoration: "line-through" }}>
                            {entry.heard}
                          </span>
                          <span style={{ color: "var(--fg-subtle)" }}>→</span>
                        </>
                      )}
                      <strong>{entry.word}</strong>
                      <span className="badge">
                        {entry.source === "manual" ? tr("Ręczne") : tr("Wyuczone")}
                      </span>
                      {entry.caseFamily && <span className="badge">{tr("Rodzina odmian")}</span>}
                      <span
                        className="badge"
                        style={
                          inTiny
                            ? {
                                color: "var(--emerald)",
                                borderColor: "color-mix(in oklab, var(--emerald) 32%, transparent)",
                                background: "color-mix(in oklab, var(--emerald) 12%, transparent)",
                              }
                            : {
                                color: "var(--amber)",
                                borderColor: "color-mix(in oklab, var(--amber) 36%, transparent)",
                                background: "color-mix(in oklab, var(--amber) 12%, transparent)",
                              }
                        }
                      >
                        {inTiny
                          ? tr("W TinyASR #{n}").replace("{n}", String(rank))
                          : entry.heard
                            ? tr("Poza limitem 64 · tylko podmiana")
                            : tr("Poza limitem 64 · czeka")}
                      </span>
                    </div>
                    <div className="opt-hint" style={{ fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                      {entry.caseFamily
                        ? tr("Podnosi wielką literę także w odmianach")
                        : entry.heard
                          ? tr("Podpowiedź + podmiana po dyktowaniu")
                          : tr("Podpowiedź w modelu TinyASR")}
                      {" · "}
                      {tr("użyto {n} razy").replace("{n}", String(entry.hits))}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <button type="button" className="btn-ghost" onClick={() => startEdit(entry)}>
                      {tr("Edytuj")}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ color: "var(--rose)" }}
                      onClick={() => setPendingDelete(entry)}
                    >
                      {tr("Usuń")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Blacklist footer */}
        <div
          style={{
            ...rowStyle,
            borderTop: "1px solid var(--hairline)",
            background: "color-mix(in oklab, var(--elevated-2) 45%, transparent)",
            flexWrap: "wrap",
          }}
        >
          <div className="opt-hint" style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
            {tr("Czarna lista (usunięte lub cofnięte — nie wracają same):")}{" "}
            <strong>{store.blocked.length}</strong>{" "}
            <span className="mono">({blockedPreview})</span>
          </div>
          <button
            type="button"
            className="btn-quiet"
            disabled={store.blocked.length === 0}
            onClick={() => void clearBlacklist()}
          >
            {tr("Wyczyść czarną listę")}
          </button>
        </div>
      </div>

      {/* In-app confirmation dialog (never window.confirm) */}
      {pendingDelete && (
        <Dialog
          onClose={() => setPendingDelete(null)}
          title={tr("Usunąć słowo ze słownika?")}
          tone="bad"
          small
          icon={<Trash2 size={18} aria-hidden="true" />}
          closeLabel={tr("Zamknij")}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="opt-hint">
              {tr("Usuwasz wpis „{word}”.").replace(
                "{word}",
                pendingDelete.heard
                  ? `${pendingDelete.heard} → ${pendingDelete.word}`
                  : pendingDelete.word,
              )}
            </div>
            <ul className="dlg-will">
              <li>
                {tr(
                  "Zniknie z podpowiedzi TinyASR i z podmian po dyktowaniu (na komputerze i na telefonie).",
                )}
              </li>
              {pendingDelete.source === "learned" && (
                <li>
                  {tr(
                    "Trafi na czarną listę, więc Desk nie doda go ponownie automatycznie (zawsze możesz wpisać je ręcznie).",
                  )}
                </li>
              )}
            </ul>
          </div>
          <DialogFoot>
            <button type="button" className="btn-quiet" onClick={() => setPendingDelete(null)}>
              {tr("Anuluj")}
            </button>
            <button type="button" className="btn-danger-solid" onClick={() => void confirmDelete()}>
              {tr("Usuń")}
            </button>
          </DialogFoot>
        </Dialog>
      )}
    </div>
  );
}
