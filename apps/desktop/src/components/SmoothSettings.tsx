import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { Smooth } from "@desk2/protocol";
import { IconCheck } from "@/components/icons";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE } from "@/lib/nav";
import { heatOf, slows } from "@/lib/thermal";
import { MOST_AT_ONCE, WORK_MODES, fill, smoothOf, withLimit, workState } from "@/lib/work";
import { useDesk } from "@/state/deskContext";
import { useThermal } from "./thermalStatus";
import { PowerButton, usePowerHint, useWork } from "./workStatus";
import "./work.css";

/** Options → Płynna praca. */
export function SmoothSettings() {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const { layout, updateLayout } = useDesk();
  const { data: work } = useWork();
  const { data: thermal } = useThermal();
  const hint = usePowerHint(work ?? { power: null, queue: true });
  if (!layout) return null;
  const { saved, mode, builds, tests, own } = smoothOf(layout);
  const heat = heatOf(layout);
  const off = !saved.on;
  const queue = work?.queue ?? true;
  const save = (smooth: Smooth) => void updateLayout({ smooth }).catch((e) => toast(String(e)));

  const row = (name: string, what: string, control: ReactNode, always = false) => (
    <div className="between pp-line" data-on={always || undefined}>
      <div className="grow"><span>{tr(name)}</span><span className="opt-hint">{what}</span></div>
      {control}
    </div>
  );
  const stepper = (name: string, which: "builds" | "tests", n: number) => (
    <div className="opt-stepper" role="group" aria-label={tr(name)}>
      <button type="button" className="icon-btn" aria-label={`${tr(name)}: ${tr("mniej")}`} disabled={off || n <= 1} onClick={() => save(withLimit(saved, which, n - 1))}>−</button>
      <input readOnly aria-label={tr(name)} value={n} disabled={off} />
      <button type="button" className="icon-btn" aria-label={`${tr(name)}: ${tr("więcej")}`} disabled={off || n >= MOST_AT_ONCE} onClick={() => save(withLimit(saved, which, n + 1))}>+</button>
    </div>
  );

  return (
    <div className="page view-fade pp-page">
      <h1 className="hero-title">{tr("Płynna praca")}</h1>
      <div className="surface card stack">
        <div className="between pp-line">
          <div className="grow">
            <span className="section">{tr("Desk pilnuje, żeby komputer działał płynnie")}</span>
            {work && workState({ ...work, on: saved.on }, thermal ?? null, tr).lines.map((line) => <span key={line} className="opt-hint">{line}</span>)}
          </div>
          <Switch label={tr("Płynna praca")} checked={saved.on} onChange={(on) => save({ ...saved, on })} />
        </div>
        {!off && work && <div className="row wrap"><PowerButton power={work.power} small /><span className="opt-hint">{hint}</span></div>}
      </div>

      {queue && (
        <section className="stack">
          <h2 className="section">{tr("Tryb")}</h2>
          <div className="pp-modes" role="group" aria-label={tr("Tryb")}>
            {WORK_MODES.map((m) => (
              <button key={m.id} type="button" className="opt-choice" aria-pressed={mode.id === m.id} disabled={off} onClick={() => save({ ...saved, mode: m.id, builds: null, tests: null, youFirst: m.id !== "full" })}>
                <span className="between"><span className="section">{tr(m.name)}</span><span className="opt-mark" aria-hidden="true">{mode.id === m.id && <IconCheck width={10} height={10} />}</span></span>
                <span className="opt-hint">{tr(m.hint)}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="stack">
        <div className="between wrap">
          <h2 className="section">{tr("Szczegóły")}</h2>
          {queue && own && !off && <button type="button" className="btn-ghost btn-sm" onClick={() => save({ ...saved, builds: null, tests: null })}>{fill(tr("Limity jak w trybie {mode}"), { mode: tr(mode.name) })}</button>}
        </div>
        <div className="surface opt-list pp-list" data-off={off}>
          {queue && work?.compilers && row("Kompilacje naraz", tr("Zmiana działa od razu, bez restartu. Trwające kompilacje zostają, następne czekają na miejsce."), stepper("Kompilacje naraz", "builds", builds))}
          {queue && row("Testy naraz", tr(work && !work.compilers ? "Limit kompilacji pojawi się tu sam, gdy na komputerze będzie Rust." : "Pełne zestawy testów z sesji Deska. Zmiana też działa od razu."), stepper("Testy naraz", "tests", tests))}
          {queue && row("Straż pamięci", tr("Gdy zostaje mało wolnej pamięci, nowe ciężkie zadania czekają."),
            <Switch label={tr("Straż pamięci")} checked={saved.memoryGuard} disabled={off} onChange={(memoryGuard) => save({ ...saved, memoryGuard })} />)}
          {work?.seesPerson && row("Najpierw Ty", tr("Gdy piszesz albo klikasz, a komputer jest przeciążony, zadania w sesjach idą wolniej. Pełna moc wraca, gdy odejdziesz od komputera."),
            <Switch label={tr("Najpierw Ty")} checked={saved.youFirst} disabled={off} onChange={(youFirst) => save({ ...saved, youFirst })} />)}
          {row("Za gorąco", slows(heat.mode)
            ? fill(tr("Od {limit}°C Desk zwalnia programy w sesjach. Progi i wiatraki zostają tam, gdzie dotąd."), { limit: heat.limit })
            : tr("Desk nie zwalnia sesji przy przegrzaniu. Zmienisz to w ustawieniach temperatury."),
          <button type="button" className="btn-ghost btn-sm" onClick={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "coffee" } as never })}>{tr("Ustawienia temperatury")}</button>, true)}
        </div>
        <p className="opt-hint">
          {work?.cpu != null && queue && `${tr("Gdy komputer jest przeciążony, Desk sam wpuszcza mniej zadań. W trybie Pełna moc tego nie robi.")} `}
          {tr("Desk zwalnia tylko to, co działa w jego sesjach. Przeglądarki i innych programów nie rusza.")}
          {queue && work?.compilers && ` ${tr("Kolejka kompilacji obejmuje cały komputer, także pracę poza Deskiem.")}`}
          {queue && ` ${tr("Przed startem czekają polecenia Claude. Codex i inni agenci zaczynają od razu, a ich kompilacje pilnuje kolejka.")}`}
        </p>
      </section>
    </div>
  );
}
