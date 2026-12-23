import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FanStep, Layout, ThermalMode } from "@desk2/protocol";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { Kbd } from "@/components/ui/kbd";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import {
  CHART, COLORS, CORES_HOLD, CPU_PARTS, EMERGENCY, FAN_LEVELS, FAN_MARGIN, FAN_PRESETS, FAN_WAITS, LEVEL_COLOR, LIMITS, MODES, RESUME_MARGIN,
  addStep, chartX, colorsOf, fill, heatOf, levelOf, placeMarks, slows, stairs, stateLines, stepsProblem, thermalApi, usesFans, withColor,
  type FansInfo, type Heat, type MarkKind,
} from "@/lib/thermal";
import { useDesk } from "@/state/deskContext";
import { ResumeButton, useThermal } from "./thermalStatus";
import "./heat.css";

/** Options → Temperatura i kawa. */
export function HeatSettings() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { layout, updateLayout } = useDesk();
  const { data: status } = useThermal();
  const fans = useQuery({ queryKey: ["fans-info"], queryFn: thermalApi.fans, retry: false });
  const [busy, setBusy] = useState(false);
  if (!layout) return null;
  const heat = heatOf(layout);
  const info = fans.data;
  const save = (patch: Partial<Layout>) => void updateLayout(patch).catch((e) => toast(String(e)));

  /** Everything that asks for the password. False: refused or failed. */
  const consent = async (ask: () => Promise<FansInfo>) => {
    setBusy(true);
    try {
      qc.setQueryData(["fans-info"], await ask());
      return true;
    } catch (e) {
      toast(fill(tr("Wiatraki: {why}"), { why: String(e) }));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const pickMode = async (thermalMode: ThermalMode) => {
    if (usesFans(thermalMode) && info?.consent !== "installed" && !(await consent(thermalApi.installFans))) return;
    save({ thermalMode });
  };
  const removeConsent = async () => {
    if (!(await consent(thermalApi.uninstallFans)) || !usesFans(heat.mode)) return;
    save({ thermalMode: heat.mode === "together" ? "slow" : "off" });
  };

  const colors = colorsOf(heat);
  const noFans = info ? info.unsupported : tr("sprawdzam wiatraki…");
  return (
    <div className="page view-fade heat">
      <h1 className="hero-title">{tr("Temperatura i kawa")}</h1>

      {status && (
        <div className="surface card heat-now" data-halted={status.halted || undefined}>
          <strong className="heat-big" style={{ color: LEVEL_COLOR[status.halted ? "hot" : levelOf(status.celsius, colors)] }}>
            {status.celsius === null ? "—" : `${status.celsius}°C`}
          </strong>
          <div>{stateLines(status, tr).map((line) => <p key={line}>{line}</p>)}</div>
          {status.halted && <ResumeButton />}
        </div>
      )}

      <section className="stack">
        <h2 className="section">{tr("Przy przegrzaniu")}</h2>
        <div className="surface card stack">
          <div className="seg heat-modes" role="group" aria-label={tr("Przy przegrzaniu")}>
            {MODES.map(({ id, label }) => {
              const why = usesFans(id) ? noFans : null;
              return (
                <button key={id} type="button" aria-pressed={heat.mode === id} disabled={busy || !!why} title={why ?? undefined} onClick={() => void pickMode(id)}>{tr(label)}</button>
              );
            })}
          </div>
          {slows(heat.mode) && (
            <>
              <Row label={tr("Próg zwalniania")}>
                <Degrees label={tr("Próg zwalniania")} value={heat.limit} {...LIMITS} onSave={(thermalLimit) => save({ thermalLimit })} />
              </Row>
              <p className="opt-hint">{tr("Testy, buildy i wszystko, co uruchamia agent, działają dalej, tylko wolniej. Powłoka, agent i edytor zachowują pełną moc. Pełna moc dla reszty wraca 7°C niżej. Innych programów (przeglądarka, Docker) Desk nie rusza.")}</p>
            </>
          )}
          {usesFans(heat.mode) && <FanSteps heat={heat} now={status?.celsius ?? null} held={status?.fans?.percent != null ? status.fanStep : null} maxRpm={info?.maxRpm ?? null} save={save} />}
          {info && !info.unsupported && (
            <div className="between wrap heat-line">
              <span className="opt-hint">
                {tr(info.consent === "installed" ? "Zgoda na sterowanie wiatrakami jest zainstalowana. Obejmuje tylko obroty 40–100% i powrót do sterowania przez macOS."
                  : info.consent === "outdated" ? "Zgoda na wiatraki pochodzi z innej wersji Desk."
                  : "Tryby z wiatrakami raz zapytają o hasło administratora.")}
              </span>
              {info.consent === "installed" && <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void removeConsent()}>{tr("Usuń zgodę")}</button>}
              {info.consent === "outdated" && <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void consent(thermalApi.installFans)}>{tr("Zaktualizuj zgodę")}</button>}
            </div>
          )}
        </div>
      </section>

      <section className="stack">
        <h2 className="section">{tr("Zatrzymanie awaryjne")}</h2>
        <div className="surface card stack">
          <Row label={tr("Zatrzymaj pracę w sesjach, gdy procesor jest za gorący")}>
            <Switch label={tr("Zatrzymaj pracę w sesjach, gdy procesor jest za gorący")} checked={heat.emergencyOn} onChange={(emergencyOn) => save({ emergencyOn })} />
          </Row>
          <Row label={tr("Próg zatrzymania")}>
            <Degrees label={tr("Próg zatrzymania")} value={heat.emergencyAt} min={EMERGENCY.min} max={EMERGENCY.max} disabled={!heat.emergencyOn} onSave={(emergencyAt) => save({ emergencyAt })} />
          </Row>
          {heat.emergencyOn && status?.sees === "cores" && heat.emergencyAt <= CORES_HOLD && (
            <p className="opt-hint t-amber">{fill(tr("Rdzenie przy zwykłym pełnym obciążeniu dochodzą do {hold}°C, więc ten próg może zatrzymać normalną pracę. Bezpieczniej ustawić {safe}°C."), { hold: CORES_HOLD, safe: EMERGENCY.fallback })}</p>
          )}
          {heat.emergencyOn && status?.sees === "nothing" && <p className="opt-hint t-amber">{tr("Desk nie odczytuje tu temperatury, więc zatrzymanie nie zadziała.")}</p>}
          <p className="opt-hint">{fill(tr("Agenci, testy i buildy zamierają we wszystkich sesjach i czatach, ale nic nie ginie. Ruszą, gdy klikniesz „Wznów” na dolnym pasku, najwcześniej {n}°C pod progiem. Zamknięcie Desk też je wznawia."), { n: RESUME_MARGIN })}</p>
        </div>
      </section>

      <section className="stack">
        <h2 className="section">{tr("Temperatura na dolnym pasku")}</h2>
        <div className="surface card stack">
          <div className="between wrap heat-line">
            <span>{tr("Kolory temperatury")}</span>
            <div className="row wrap">
              <span className="t-amber">{tr("żółty od")}</span>
              <Degrees label={tr("żółty od")} value={colors.warm} {...COLORS} onSave={(c) => save({ thermalColors: withColor(colors, "warm", c) })} />
              <span className="t-rose">{tr("czerwony od")}</span>
              <Degrees label={tr("czerwony od")} value={colors.hot} {...COLORS} onSave={(c) => save({ thermalColors: withColor(colors, "hot", c) })} />
              {heat.colors
                ? <button type="button" className="btn-ghost btn-sm" onClick={() => save({ thermalColors: null })}>{tr("Według progów")}</button>
                : <span className="opt-hint">{tr("według progów")}</span>}
            </div>
          </div>
          <p>{tr("Co widać po kliknięciu temperatury:")}</p>
          <div className="heat-parts">
            {CPU_PARTS.map(({ id, label }) => (
              <label key={id}>
                <input type="checkbox" checked={!heat.hidden.includes(id)}
                  onChange={(e) => save({ cpuHidden: e.target.checked ? heat.hidden.filter((h) => h !== id) : [...heat.hidden, id] })} />
                {tr(label)}
              </label>
            ))}
          </div>
          <p className="opt-hint">{tr("Po zatrzymaniu awaryjnym opis stanu widać zawsze. Bez top procesów Desk nie sprawdza procesów co 2 s.")}</p>
        </div>
      </section>

      <Coffee />
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="between heat-line"><span>{label}</span>{children}</div>;
}

/** A whole number, saved when the field is left or with Enter. */
function Degrees({ label, value, min, max, onSave, disabled }: { label: string; value: number; min: number; max: number; onSave: (n: number) => void; disabled?: boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = text.trim() === "" ? Number.NaN : Math.round(Number(text));
    const next = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : value;
    setText(String(next));
    if (next !== value) onSave(next);
  };
  return (
    <span className="heat-degrees">
      <input type="number" className="input" aria-label={`${label}, °C`} min={min} max={max} value={text} disabled={disabled}
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      °C
    </span>
  );
}

function FanSteps({ heat, now, held, maxRpm, save }: { heat: Heat; now: number | null; held: number | null; maxRpm: number | null; save: (patch: Partial<Layout>) => void }) {
  const tr = useTr();
  const [problem, setProblem] = useState<string | null>(null);
  // Remounts the fields, so that a refused number goes back to the saved one.
  const [round, setRound] = useState(0);
  const { steps } = heat;
  const wait = heat.wait < 60 ? `${heat.wait} s` : `${heat.wait / 60} min`;
  const change = (fanSteps: FanStep[]) => {
    const why = stepsProblem(fanSteps);
    setProblem(why);
    if (why) setRound((n) => n + 1);
    else save({ fanSteps });
  };
  const patch = (i: number, part: Partial<FanStep>) => change(steps.map((s, k) => (k === i ? { ...s, ...part } : s)));
  const more = addStep(steps);
  return (
    <div className="stack heat-fans">
      <h3>{tr("Krzywa wiatraków")}</h3>
      <FanChart heat={heat} now={now} />
      <ol key={round}>
        {steps.map((s, i) => (
          <li key={i} data-now={i === held || undefined}>
            <span>{tr("od")}</span>
            <Degrees label={fill(tr("Próg stopnia {n}"), { n: i + 1 })} value={s.celsius} {...LIMITS} onSave={(celsius) => patch(i, { celsius })} />
            <span aria-hidden="true">→</span>
            <select className="input" aria-label={fill(tr("Obroty stopnia {n}"), { n: i + 1 })} value={s.percent} onChange={(e) => patch(i, { percent: Number(e.target.value) })}>
              {FAN_LEVELS.map((p) => <option key={p} value={p}>{p}%</option>)}
            </select>
            {maxRpm && <span className="opt-hint">{fill(tr("≈ {rpm} obr./min"), { rpm: Math.round((maxRpm * s.percent) / 100) })}</span>}
            {i === held && <span className="badge badge--amber">{tr("teraz")}</span>}
            <button type="button" className="icon-btn" aria-label={fill(tr("Usuń stopień {n}"), { n: i + 1 })} disabled={steps.length === 1} onClick={() => change(steps.filter((_, k) => k !== i))}>✕</button>
          </li>
        ))}
      </ol>
      {problem && <p className="opt-hint t-rose" role="alert">{tr(problem)}</p>}
      <div className="row wrap">
        <button type="button" className="btn-ghost btn-sm" disabled={!more} onClick={() => more && change(more)}>{tr("+ Dodaj stopień")}</button>
        <span className="opt-hint">{tr("Gotowe:")}</span>
        {FAN_PRESETS.map((p) => <button key={p.name} type="button" className="btn-ghost btn-sm" onClick={() => change(p.steps)}>{tr(p.name)}</button>)}
      </div>
      <div className="row wrap">
        <span>{tr("W dół:")}</span>
        <Degrees label={tr("Zapas przed zejściem niżej")} value={heat.margin} {...FAN_MARGIN} onSave={(fanMargin) => save({ fanMargin })} />
        <span>{tr("pod progiem stopnia, nie częściej niż co")}</span>
        <select className="input" aria-label={tr("Czas przed zejściem niżej")} value={heat.wait} onChange={(e) => save({ fanWait: Number(e.target.value) })}>
          {(FAN_WAITS.includes(heat.wait) ? FAN_WAITS : [...FAN_WAITS, heat.wait].sort((a, b) => a - b)).map((w) => <option key={w} value={w}>{w < 60 ? `${w} s` : `${w / 60} min`}</option>)}
        </select>
      </div>
      <p className="opt-hint">{fill(tr("Poniżej pierwszego progu wiatrakami steruje macOS. Gdy steruje nimi inny program (Stats, Macs Fan Control), Desk ich nie rusza. Linia przerywana to droga w dół, najwyżej co {wait}."), { wait })}</p>
    </div>
  );
}

function FanChart({ heat, now }: { heat: Heat; now: number | null }) {
  const tr = useTr();
  const wanted: { kind: MarkKind; celsius: number; text: string }[] = [];
  if (now !== null) wanted.push({ kind: "now", celsius: now, text: fill(tr("teraz {c}°"), { c: now }) });
  if (slows(heat.mode)) wanted.push({ kind: "slow", celsius: heat.limit, text: fill(tr("zwalnianie {c}°"), { c: heat.limit }) });
  if (heat.emergencyOn) wanted.push({ kind: "stop", celsius: heat.emergencyAt, text: fill(tr("zatrzymanie {c}°"), { c: heat.emergencyAt }) });
  const marks = placeMarks(wanted);
  const top = 8 + Math.max(1, ...marks.map((m) => m.row + 1)) * CHART.row;
  const bottom = top + CHART.plot;
  const y = (percent: number) => bottom - (percent * CHART.plot) / 100;
  const up = stairs(heat.steps, 0, y);
  const auto = chartX(heat.steps[0].celsius) - CHART.left;
  const said = heat.steps.map((s) => `${s.celsius}°C → ${s.percent}%`).join(", ");
  return (
    <svg className="fan-chart" viewBox={`0 0 ${CHART.width} ${bottom + 20}`} role="img" aria-label={`${tr("Krzywa wiatraków")}: ${said}`}>
      <rect className="auto" x={CHART.left} y={top} width={auto} height={CHART.plot} />
      {auto > 80 && <text x={CHART.left + auto / 2} y={top + 26} textAnchor="middle">{tr("auto (macOS)")}</text>}
      {[0, 50, 100].map((p) => (
        <g key={p}><line className="grid" x1={CHART.left} x2={CHART.right} y1={y(p)} y2={y(p)} /><text x={CHART.left - 6} y={y(p) + 3} textAnchor="end">{p}%</text></g>
      ))}
      {[40, 50, 60, 70, 80, 90, 100].map((c) => <text key={c} x={chartX(c)} y={bottom + 15} textAnchor="middle">{c}°</text>)}
      <path className="area" d={`${up} V ${y(0)} Z`} />
      {heat.margin > 0 && <path className="down" d={stairs(heat.steps, heat.margin, y)} />}
      <path className="up" d={up} />
      {marks.map((m) => <line key={m.kind} className={`mark ${m.kind}`} x1={m.x} x2={m.x} y1={(m.row + 1) * CHART.row} y2={bottom} />)}
      {marks.map((m) => <text key={m.kind} className={`mark ${m.kind}`} x={m.labelX} y={(m.row + 1) * CHART.row - 3} textAnchor="middle">{m.text}</text>)}
    </svg>
  );
}

function Coffee() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["coffee"], queryFn: api.coffeeStatus });
  const revoke = () => void api.coffeeRestore().then(() => qc.invalidateQueries({ queryKey: ["coffee"] }), (e) => toast(String(e)));
  return (
    <section className="stack">
      <h2 className="section">{tr("Kawa")} <Kbd chord="⌘K" /></h2>
      <div className="surface card stack">
        <strong>{tr("Praca bez usypiania")}</strong>
        <span className="opt-hint">{tr("Naciśnij ⌘K, żeby komputer nie zasnął. Naciśnij ponownie, żeby pracował także z zamkniętą klapką.")}</span>
        <span className="opt-hint">{tr("Wyłącza się sama przy przegrzaniu albo baterii ≤15%.")}</span>
        <div className="between wrap heat-line" aria-live="polite">
          {data?.helperInstalled ? (
            <>
              <span className="opt-hint">{tr("Zgoda na tryb z klapką jest zainstalowana")} (<span className="mono">/etc/sudoers.d/desk-pmset</span>)</span>
              <button type="button" className="btn-ghost btn-sm" onClick={revoke}>{tr("Usuń zgodę")}</button>
            </>
          ) : <span className="opt-hint">{tr("Tryb z zamkniętą klapką zapyta raz o hasło administratora.")}</span>}
        </div>
      </div>
    </section>
  );
}
