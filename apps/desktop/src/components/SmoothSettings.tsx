import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Smooth } from "@desk2/protocol";
import { IconCheck } from "@/components/icons";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE } from "@/lib/nav";
import { isMac } from "@/lib/platform";
import { heatOf, slows } from "@/lib/thermal";
import { MOST_AT_ONCE, SHARED_LIMIT_MAX, SHARED_LIMIT_MIN, SHARED_LIMIT_STEP, WORK_MODES, WORK_KEY, fill, formatGb, smoothOf, withLimit, workApi, workState } from "@/lib/work";
import { useDesk } from "@/state/deskContext";
import { CloudSettings } from "./CloudSettings";
import { useThermal } from "./thermalStatus";
import { PowerButton, usePowerHint, useWork } from "./workStatus";
import "./work.css";

/** Options → Płynna praca. */
export function SmoothSettings() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { layout, updateLayout } = useDesk();
  const { data: work } = useWork();
  const { data: thermal } = useThermal();
  const [clearing, setClearing] = useState(false);
  const { data: size } = useQuery({
    queryKey: [...WORK_KEY, "shared-usage"], queryFn: workApi.sharedUsage, enabled: !!work?.shared && work.shared.state !== "disk",
    refetchInterval: ({ state }) => (state.data?.counting ? 1_500 : 10_000), retry: false,
  });
  const hint = usePowerHint(work ?? { power: null, queue: true });
  if (!layout) return null;
  const { saved, mode, builds, tests, sharedBuild, sharedLimitGb, own } = smoothOf(layout);
  const heat = heatOf(layout);
  const off = !saved.on;
  const queue = work?.queue ?? true;
  const shared = work?.shared ?? null;
  const save = (smooth: Smooth) => void updateLayout({ smooth }).catch((e) => toast(String(e)));
  const clearShared = async () => {
    setClearing(true);
    try {
      const freed = await workApi.clearShared();
      await qc.invalidateQueries({ queryKey: WORK_KEY });
      toast(fill(tr("Zwolniono {gb} GB. Następne nowe kopie projektu skompilują się od nowa."), { gb: formatGb(freed) }));
    } catch (e) {
      toast(String(e));
    } finally {
      setClearing(false);
    }
  };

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
    <div className="page pp-page">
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
          {queue && row("Testy naraz", tr(work && !work.compilers ? "Limit kompilacji pojawi się tu sam, gdy na komputerze będzie Rust." : "Pełne zestawy testów z sesji Deska — najwyżej jeden naraz na projekt (pojedyncze pliki nie czekają). Steruje też limitem pracowników Vitest."), stepper("Testy naraz", "tests", tests))}
          {queue && row("Straż pamięci", tr("Gdy zostaje mało wolnej pamięci, nowe ciężkie zadania czekają."),
            <Switch label={tr("Straż pamięci")} checked={saved.memoryGuard} disabled={off} onChange={(memoryGuard) => save({ ...saved, memoryGuard })} />)}
          {work?.seesPerson && row("Najpierw Ty", tr("Gdy piszesz albo klikasz, a komputer jest przeciążony, zadania w sesjach idą wolniej. Pełna moc wraca, gdy odejdziesz od komputera."),
            <Switch label={tr("Najpierw Ty")} checked={saved.youFirst} disabled={off} onChange={(youFirst) => save({ ...saved, youFirst })} />)}
          {isMac() && row("Podsesje bez analizy Rusta", tr("Claude w podsesjach, roju i workflow nie uruchamia rust-analyzer, który zajmuje ok. 5 GB pamięci na sesję i kompiluje. Twoje własne sesje się nie zmieniają. Działa od następnego startu podsesji."),
            <Switch label={tr("Podsesje bez analizy Rusta")} checked={!off && !!saved.lightRust} disabled={off} onChange={(lightRust) => save({ ...saved, lightRust })} />)}
          {row("Za gorąco", slows(heat.mode)
            ? fill(tr("Od {limit}°C Desk zwalnia programy w sesjach. Progi i wiatraki zostają tam, gdzie dotąd."), { limit: heat.limit })
            : tr("Desk nie zwalnia sesji przy przegrzaniu. Zmienisz to w ustawieniach temperatury."),
          <button type="button" className="btn-ghost btn-sm" onClick={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "coffee" } as never })}>{tr("Ustawienia temperatury")} →</button>, true)}
        </div>
        <p className="opt-hint">
          {work?.cpu != null && queue && `${tr("Gdy komputer jest przeciążony, Desk sam wpuszcza mniej zadań. W trybie Pełna moc tego nie robi.")} `}
          {tr("Desk zwalnia tylko to, co działa w jego sesjach. Przeglądarki i innych programów nie rusza.")}
          {queue && ` ${tr("Kompilacje i testy w sesjach działają z niższym priorytetem, a domyślny limit kompilatorów Rusta to ok. 1/4 rdzeni. Własne limity i tryb Pełna moc mają pierwszeństwo.")}`}
          {queue && work?.compilers && ` ${tr("Kolejka kompilacji obejmuje cały komputer, także pracę poza Deskiem.")}`}
          {queue && ` ${tr("Przed startem czekają pełne testy i kompilacje wszystkich agentów w sesjach Deska (Claude, Codex, Antigravity, OpenCode, Vibe). Zwykłe terminale bez agenta nie czekają.")}`}
        </p>
      </section>

      {shared && (
        <section className="stack">
          <h2 className="section">{tr("Wspólna kompilacja")}</h2>
          <div className="surface opt-list pp-list" data-off={off}>
            {row(
              "Korzystaj z gotowych wyników",
              shared.state === "disk"
                ? tr("Dysk ze wspólnymi wynikami nie jest podłączony. Sesje kompilują osobno i wrócą do wspólnych wyników same.")
                : off || !sharedBuild
                  ? tr("Każda sesja kompiluje osobno, jak dotąd.")
                  : tr("Nowe kopie projektu biorą gotowe zależności Rusta z wcześniejszych kompilacji (APFS), zamiast budować wszystko od zera."),
              <Switch label={tr("Wspólna kompilacja")} checked={!off && sharedBuild} disabled={off} onChange={(next) => save({ ...saved, sharedBuild: next })} />,
            )}
            {shared.state !== "disk" && (() => {
              const used = size?.usedBytes ?? null;
              const usedGb = formatGb(used ?? 0);
              const pct = Math.min(100, Math.round(((used ?? 0) / (sharedLimitGb * 1_000_000_000)) * 100));
              const stepLimit = (delta: number) => save({ ...saved, sharedLimitGb: Math.min(SHARED_LIMIT_MAX, Math.max(SHARED_LIMIT_MIN, sharedLimitGb + delta)) });
              return (
                <div className="between pp-line">
                  <div className="grow">
                    <span>{used === null ? tr("Liczę zajęte miejsce…") : fill(tr("Zajęte: {used} z {limit} GB"), { used: usedGb, limit: sharedLimitGb })}</span>
                    <div className="pp-bar" role="img" aria-label={used === null ? tr("Liczę zajęte miejsce…") : fill(tr("Zajęte {used} z {limit} GB"), { used: usedGb, limit: sharedLimitGb })}>
                      <i style={{ width: `${pct}%` }} />
                    </div>
                    <span className="opt-hint">{tr("Po dojściu do limitu Desk usuwa najdawniej używane wzorce. Pliki na APFS współdzielą bloki na dysku.")}</span>
                  </div>
                  <div className="row pp-ctl">
                    <div className="opt-stepper" role="group" aria-label={tr("Limit miejsca w GB")}>
                      <button type="button" className="icon-btn" aria-label={tr("Mniejszy limit")} disabled={off || sharedLimitGb <= SHARED_LIMIT_MIN} onClick={() => stepLimit(-SHARED_LIMIT_STEP)}>−</button>
                      <input readOnly aria-label={tr("Limit miejsca")} value={`${sharedLimitGb} GB`} disabled={off} />
                      <button type="button" className="icon-btn" aria-label={tr("Więcej miejsca")} disabled={off || sharedLimitGb >= SHARED_LIMIT_MAX} onClick={() => stepLimit(SHARED_LIMIT_STEP)}>+</button>
                    </div>
                    <button type="button" className="btn-ghost btn-sm" disabled={clearing || used === 0} onClick={() => void clearShared()}>{tr("Wyczyść")}</button>
                  </div>
                </div>
              );
            })()}
            {!off && sharedBuild && shared.state === "on" && (
              <div className="between pp-line">
                <div className="grow">
                  <span>
                    {shared.reusedToday > 0
                      ? fill(tr(shared.reusedToday === 1 ? "Dziś użyto gotowych zależności {n} raz" : "Dziś użyto gotowych zależności {n} razy"), { n: shared.reusedToday })
                      : !size || size.usedBytes === null
                        ? tr("Sprawdzam gotowe wzorce…")
                      : size.templates > 0
                        ? fill(tr("Gotowe wzorce: {n}"), { n: size.templates })
                        : tr("Czeka na pierwszą kompilację w projekcie Rusta.")}
                  </span>
                  <span className="opt-hint">{tr("Kompilacje działają tak samo, gdy Desk jest zamknięty albo usunięty.")}</span>
                </div>
              </div>
            )}
          </div>
          <p className="opt-hint">{tr("Na Macu Desk odkłada kompilacje Rusta w worktree do ukrytego folderu pomijanego przez Spotlight (wliczonego w ten limit), a dysk przeznaczony w całości dla Deska oznacza przed indeksowaniem.")}</p>
        </section>
      )}
      <CloudSettings />
    </div>
  );
}
