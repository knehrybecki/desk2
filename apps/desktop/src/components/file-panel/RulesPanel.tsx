import { useState } from "react";
import { Check, Clock, FileLock2, Info, LockKeyhole, Plus, ShieldAlert, ShieldCheck, Terminal, Trash2, TriangleAlert, X } from "lucide-react";
import { parseRuleDraft, type ProjectRulesView, type RuleKind } from "../../lib/projectRules";
import "./rules.css";

interface RulesPanelProps {
  view: ProjectRulesView | null;
  error?: string | null;
  locked?: boolean;
  onSave: (draft: { name: string; kind: RuleKind; patterns: string[]; exceptions: string[] }) => Promise<void>;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onApprove: (id: string) => Promise<void>;
  onReject: (id: string) => Promise<void>;
}

export function RulesPanel({ view, error, locked, onSave, onToggle, onRemove, onApprove, onReject }: RulesPanelProps) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = parseRuleDraft(draft);
  const rules = view?.rules ?? [];
  const pending = view?.pending ?? [];

  async function handleAdd() {
    if (locked || busy || parsed.empty || parsed.error || !parsed.kind || !parsed.patterns) return;
    setBusy(true);
    try {
      await onSave({
        name: draft.trim(),
        kind: parsed.kind,
        patterns: parsed.patterns,
        exceptions: parsed.exceptions ?? [],
      });
      setDraft("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pr-panel">
      {error && (
        <div className="pr-err" role="alert">
          <TriangleAlert size={14} aria-hidden />
          <span>{error}</span>
        </div>
      )}

      {pending.length > 0 && (
        <section className="pr-sec">
          <div className="pr-sec-head">
            <span className="pr-sec-title">
              <Clock size={14} aria-hidden /> Czeka na Twoje zatwierdzenie
            </span>
            <span className="pr-pill is-amber">{pending.length}</span>
          </div>
          {pending.slice(0, 1).map((p) => (
            <div key={p.id} className="pr-prop">
              <div className="pr-prop-meta">
                <span>{p.by}</span>
                <span className="pr-pill is-amber">Propozycja</span>
              </div>
              <div className="pr-prop-name">{p.name}</div>
              <div className="pr-code">
                <div>{p.kind === "command" ? "Polecenie" : "Ścieżki"}: {p.patterns.join(", ")}</div>
                {p.exceptions.length > 0 && <div>Wyjątki: {p.exceptions.join(", ")}</div>}
              </div>
              {p.reason && <div className="pr-note">{p.reason}</div>}
              <div className="pr-actions">
                <button className="btn btn-primary" disabled={locked || busy} onClick={() => void onApprove(p.id)}>
                  <Check size={14} aria-hidden /> Zatwierdź zakaz
                </button>
                <button className="btn btn-quiet" disabled={locked || busy} onClick={() => void onReject(p.id)}>
                  <X size={14} aria-hidden /> Odrzuć
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="pr-sec">
        <div className="pr-sec-head">
          <span className="pr-sec-title">
            <Plus size={14} aria-hidden /> Dodaj zakaz słowami
          </span>
          <span className="pr-note">
            <LockKeyhole size={12} aria-hidden /> Tylko w danych Deska
          </span>
        </div>
        <div className="pr-card">
          <input
            className="field"
            type="text"
            value={draft}
            disabled={locked}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Np. migracji nikt nie rusza albo nikt nie robi force push"
          />
          {parsed.error ? (
            <div className="pr-err" role="alert">
              <TriangleAlert size={14} aria-hidden />
              <span>{parsed.error}</span>
            </div>
          ) : !parsed.empty && parsed.kind ? (
            <div className="pr-code">
              <div>Rodzaj: <strong>{parsed.kind === "command" ? "Polecenie" : "Zmiana pliku"}</strong></div>
              <div>Wzorzec: {parsed.patterns?.join(", ")}</div>
              {parsed.exceptions && parsed.exceptions.length > 0 && <div>Wyjątki: {parsed.exceptions.join(", ")}</div>}
            </div>
          ) : null}
          <div className="pr-actions" style={{ justifyContent: "flex-end" }}>
            <button className="btn btn-primary" disabled={locked || busy || parsed.empty || Boolean(parsed.error)} onClick={() => void handleAdd()}>
              <Plus size={14} aria-hidden /> Zatwierdź i dodaj
            </button>
          </div>
        </div>
      </section>

      <section className="pr-sec">
        <div className="pr-sec-head">
          <span className="pr-sec-title">
            <ShieldCheck size={14} aria-hidden /> Aktywne zakazy projektu
          </span>
          <span className="pr-pill">
            {rules.filter((r) => r.enabled).length} / {rules.length}
          </span>
        </div>
        {rules.length === 0 ? (
          <div className="pr-empty">
            <div className="pr-empty-title">Brak własnych zakazów</div>
            <div className="pr-note">Standardowy hamulec Deska nadal działa. Tutaj dodasz reguły własne tego projektu.</div>
          </div>
        ) : (
          <div className="pr-list">
            {rules.map((r) => (
              <div key={r.id} className={`pr-card${r.enabled ? "" : " is-off"}`}>
                <div className="pr-rule-top">
                  <div className="pr-rule-name">
                    {r.kind === "command" ? <Terminal size={14} aria-hidden /> : <FileLock2 size={14} aria-hidden />}
                    <span>{r.name}</span>
                  </div>
                  <div className="pr-actions">
                    <button
                      className="btn btn-quiet icon-btn"
                      disabled={locked}
                      title={r.enabled ? "Wyłącz regułę" : "Włącz regułę"}
                      onClick={() => void onToggle(r.id, !r.enabled)}
                    >
                      {r.enabled ? <ShieldCheck size={14} aria-hidden /> : <ShieldAlert size={14} aria-hidden />}
                    </button>
                    <button
                      className="btn btn-quiet icon-btn pr-danger"
                      disabled={locked}
                      title="Usuń regułę"
                      onClick={() => void onRemove(r.id)}
                    >
                      <Trash2 size={14} aria-hidden />
                    </button>
                  </div>
                </div>
                <div className="pr-code">
                  {r.patterns.join(", ")}
                  {r.exceptions.length > 0 ? ` · wyjątki: ${r.exceptions.join(", ")}` : ""}
                </div>
                <div className="pr-note">
                  {r.kind === "command" ? "Polecenie · tylko przed krokiem" : "Zmiana pliku · przed krokiem i po turze"}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="pr-sec">
        <div className="pr-sec-head">
          <span className="pr-sec-title">
            <Info size={14} aria-hidden /> Jak działają u każdego agenta
          </span>
        </div>
        <div className="pr-card">
          <div className="pr-cov-row">
            <span>Claude</span>
            <span className="pr-pill is-emerald">Przed krokiem · wszędzie</span>
          </div>
          <div className="pr-cov-row">
            <span>Codex, OpenCode, Mistral Vibe</span>
            <span className="pr-pill is-emerald">Przed krokiem · w czacie</span>
          </div>
          <div className="pr-cov-row">
            <span>Antigravity</span>
            <span className="pr-pill is-amber">Po turze · ostrzeżenie</span>
          </div>
          <div className="pr-note">Agenci bez hooków nie mogą być zatrzymani przed krokiem. Desk sprawdza ich zmiany po turze i niczego sam nie cofa.</div>
        </div>
      </section>
    </div>
  );
}
