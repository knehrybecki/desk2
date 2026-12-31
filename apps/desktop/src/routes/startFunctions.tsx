import { useNavigate } from "@tanstack/react-router";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { CLICK_MODEL_OPTIONS, useVoiceDefaults, VOICE_AGENT_OPTIONS, VOICE_PRESETS } from "@/lib/voiceDefaults";

export interface StartFeatureToggle {
  id: string;
  label: string;
  hint: string;
  on: boolean;
  toggle: () => void;
}

function Choice<T extends string | number>({ label, options, value, pick }: { label: string; options: { id: T; label: string; hint?: string }[]; value: string | number; pick: (id: T) => void }) {
  return (
    <div className="st-choice">
      <span className="st-dim">{label}</span>
      <div className="st-acts" role="group" aria-label={label}>
        {options.map((o) => <button key={o.id} type="button" className="st-b" aria-pressed={value === o.id} title={o.hint} onClick={() => pick(o.id)}>{o.label}</button>)}
      </div>
    </div>
  );
}

/** The switches of Desk and the default voice: shown under Start on demand. */
export function StartFunctions({ id, features, onEnableAll }: { id: string; features: StartFeatureToggle[]; onEnableAll?: () => void }) {
  const tr = useTr();
  const navigate = useNavigate();
  const go = (screen: Screen) => void navigate({ to: SCREEN_ROUTE[screen] });
  const { preset, applyPreset, voiceAgent, setVoiceAgent, clickModelIdx, setClickModelIdx } = useVoiceDefaults();
  return (
    <section id={id} className="kd-field st-functions" aria-label={tr("Funkcje i głos")}>
      <div>
        <div className="st-head">
          <h2>{tr("Funkcje Desk")}</h2>
          {onEnableAll && features.some((f) => !f.on) && <button type="button" className="st-b is-text" onClick={onEnableAll}>{tr("Włącz wszystkie")}</button>}
          <button type="button" className="st-b is-text" onClick={() => go("opcje")}>{tr("Wszystkie ustawienia")} →</button>
        </div>
        <div className="st-pairs">
          {features.map((f) => (
            <button key={f.id} type="button" className="st-row" aria-pressed={f.on} title={f.hint} onClick={f.toggle}>
              <span className="st-t st-grow st-cut">{f.label}</span>
              <small>{f.on ? tr("włączone") : tr("wyłączone")}</small>
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="st-head">
          <h2>{tr("Domyślny głos i klikanie")}</h2>
          <button type="button" className="st-b is-text" onClick={() => go("glos")}>{tr("Głos")}</button>
        </div>
        <Choice label={tr("Tryb")} options={VOICE_PRESETS.map((p) => ({ id: p.id, label: p.label, hint: p.desc }))} value={preset} pick={applyPreset} />
        <Choice label={tr("Rozmowa na żywo")} options={VOICE_AGENT_OPTIONS.map((o) => ({ id: o.id, label: o.label, hint: o.hint }))} value={voiceAgent} pick={setVoiceAgent} />
        <Choice label={tr("Klikanie ekranu")} options={CLICK_MODEL_OPTIONS.map((o) => ({ id: o.idx, label: o.label, hint: o.fullName }))} value={clickModelIdx} pick={setClickModelIdx} />
      </div>
    </section>
  );
}
