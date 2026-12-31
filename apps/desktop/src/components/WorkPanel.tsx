import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { SlidersHorizontal } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE } from "@/lib/nav";
import { LEVEL_COLOR, actionText, cardText, colorsOf, heatOf, levelOf, type ThermalStatus } from "@/lib/thermal";
import { cpuWord, fill, heatWord, kindName, memoryWord, onOpenWorkPanel, reasonText, smoothOf, timeText, workState, type Tone, type WorkStatus, type WorkTask } from "@/lib/work";
import { sessionsHere } from "@/peer/sessionsHere";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { BarPanel, CpuPanel, Ring, useOwner } from "./CpuPanel";
import { useCloudRuns } from "./cloudStatus";
import { isCloudActive, serviceInfo, type CloudRun } from "@/lib/cloud";
import { ResumeButton } from "./thermalStatus";
import { PowerButton, usePower, usePowerHint, useWork, useWorkSettings } from "./workStatus";
import "./cloud.css";
import "./cpu.css";
import "./work.css";

/** How the computer copes, in the status bar. A click opens the panel above it. */
export function WorkChip({ work, heat }: { work: WorkStatus; heat: ThermalStatus | null }) {
  const tr = useTr();
  const { layout } = useDesk();
  const power = usePower();
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<"work" | "cpu" | null>(null);
  const close = useCallback(() => setOpen(null), []);
  useEffect(() => onOpenWorkPanel(() => setOpen("work")), []);
  const { data: cloudRuns } = useCloudRuns();
  const runningCloud = (cloudRuns ?? []).filter(isCloudActive);
  const state = workState(work, heat, tr, runningCloud.length);
  const celsius = heat?.celsius ?? null;
  // Turned off, the bar says what it said before.
  const doing = !state.lead && heat ? actionText(heat, tr) : "";
  const nothing = !state.lead && celsius === null && !doing;
  const color = LEVEL_COLOR[heat?.halted ? "hot" : levelOf(celsius, colorsOf(heatOf(layout)))];
  const card = heat ? cardText(heat, colorsOf(heatOf(layout)), tr) : "";
  const text = [state.lead || tr("Płynna praca wyłączona"), state.more, celsius !== null && `${celsius}°C`, card, doing].filter(Boolean).join(" · ");
  return (
    <>
      {!nothing && (
        <button ref={chip} type="button" className="sbar-btn cpu-chip pp-chip" title={[text, ...state.lines].join("\n")} aria-label={`${tr("Stan komputera")}: ${text}`}
          aria-haspopup="dialog" aria-expanded={!!open} onClick={() => setOpen((on) => (on ? null : "work"))}>
          {state.lead && (
            <>
              <span className={`dot dot--${state.dot}`} aria-hidden="true" />
              <span>{state.lead}{state.more && <span className="pp-more"> · {state.more}</span>}</span>
            </>
          )}
          {celsius !== null && <span style={{ color }}>{celsius}°{card && ` ${card}`}</span>}
          {doing && <span>{doing}</span>}
        </button>
      )}
      {work.power !== null && (
        <button type="button" className="pp-back" aria-label={tr("Przywróć zwykłą pracę")} title={tr("Przywróć zwykłą pracę")} onClick={() => void power(false)}>{tr("Cofnij")}</button>
      )}
      {heat?.halted && <ResumeButton />}
      {open === "work" && chip.current && createPortal(<WorkPanel anchor={chip.current} last={work} heat={heat} cloudRuns={runningCloud} onClose={close} onCpu={() => setOpen("cpu")} />, document.body)}
      {open === "cpu" && chip.current && heat && createPortal(<CpuPanel anchor={chip.current} status={heat} onClose={close} />, document.body)}
    </>
  );
}

function WorkPanel({ anchor, last, heat, cloudRuns, onClose, onCpu }: { anchor: HTMLElement; last: WorkStatus; heat: ThermalStatus | null; cloudRuns: CloudRun[]; onClose: () => void; onCpu: () => void }) {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const { layout, projects, setActiveSlug, updateLayout } = useDesk();
  const openSettings = useWorkSettings();
  const owner = useOwner(onClose);
  const { data } = useWork(true, true);
  const work = data ?? last;
  const hint = usePowerHint(work);
  const { saved, mode } = smoothOf(layout);
  const state = workState(work, heat, tr, cloudRuns.length);
  const slower = work.slowed > 0;

  const word = ([text, tone]: [string, Tone]) => <span className="pp-word" style={{ color: LEVEL_COLOR[tone] }}>{tr(text)}</span>;
  const ring = (label: string, value: string, percent: number, said: [string, Tone]) => (
    <Ring label={tr(label)} value={value} arcs={[[Math.min(100, percent), LEVEL_COLOR[said[1]] ?? "var(--accent)"]]} word={word(said)} />
  );
  const memory = work.memory && Math.round((work.memory.used / work.memory.total) * 100);
  const celsius = heat?.celsius ?? null;
  const tone = levelOf(celsius, colorsOf(heatOf(layout)));
  const rows = (tasks: WorkTask[], slow: boolean) => (
    <ol>
      {tasks.map((t, i) => (
        <li key={i} className="cpu-row"><span>{tr(kindName(t.kind))}</span>{owner(t.owner)}<b>{slow && `${tr("wolniej")} · `}{timeText(t.secs)}</b></li>
      ))}
    </ol>
  );

  return (
    <BarPanel anchor={anchor} label={tr("Płynna praca")} className="pp-panel" onClose={onClose}>
      <header>
        <h2>{tr("Płynna praca")}</h2>
        <span className="cpu-cores">{tr(!work.on ? "Wyłączona" : work.queue ? mode.name : "Włączona")}</span>
        <button type="button" className="btn-quiet btn-sm cpu-settings" aria-label={tr("Ustawienia płynnej pracy")} onClick={() => { onClose(); openSettings(); }}>
          <SlidersHorizontal size={14} aria-hidden="true" />{tr("Ustawienia")} →
        </button>
      </header>
      <section className="cpu-state" data-halted={heat?.halted || undefined}>
        {state.lead && <h3 className="pp-lead"><span className={`dot dot--${state.dot}`} aria-hidden="true" />{state.lead}</h3>}
        {state.lines.map((line) => <p key={line}>{line}</p>)}
        {heat?.halted && <ResumeButton />}
      </section>
      {(work.cpu !== null || memory !== null || celsius !== null) && (
        <div className="cpu-rings">
          {work.cpu !== null && ring("Procesor", `${Math.round(work.cpu)}%`, work.cpu, cpuWord(work.cpu))}
          {memory !== null && ring("Pamięć", `${memory}%`, memory, memoryWord(memory))}
          {celsius !== null && ring("Temperatura", `${celsius}°C`, celsius, [heatWord(tone), tone])}
        </div>
      )}
      <section className="pp-act">
        {work.on
          ? <><PowerButton power={work.power} /><p>{hint}</p></>
          : <>
              <button type="button" className="btn-primary" onClick={() => void updateLayout({ smooth: { ...saved, on: true } }).catch((e) => toast(String(e)))}>{tr("Włącz płynną pracę")}</button>
              {work.queue && <p>{fill(tr("Wróci tryb {mode}."), { mode: tr(mode.name) })}</p>}
            </>}
      </section>
      {work.queue && (
        <section>
          <h3>{tr("Działa")}: {work.running.length}</h3>
          {work.running.length ? rows(work.running, slower) : <p>{tr("Teraz nie ma ciężkich zadań. Pokażą się tu, gdy agent uruchomi testy.")}</p>}
        </section>
      )}
      {cloudRuns.length > 0 && (
        <section className="ch-sec">
          <h3>{tr("W chmurze")}: {cloudRuns.length}</h3>
          <ol>
            {cloudRuns.map((run) => {
              const proj = projects.find((p) => p.path === run.projectRoot)?.name ?? run.projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? "";
              const label = [proj, run.task].filter(Boolean).join(" · ");
              return (
                <li key={run.id} className="cpu-row">
                  <span>{tr(serviceInfo(run.service).name)}</span>
                  {owner(run.slug) ?? (
                    <button
                      type="button"
                      className="cpu-owner"
                      title={label}
                      onClick={() => {
                        onClose();
                        setActiveSlug(run.slug);
                        sessionsHere();
                        void navigate({ to: SCREEN_ROUTE.sesje });
                      }}
                    >
                      {label}
                    </button>
                  )}
                  <b>{timeText(run.elapsedSecs)}</b>
                </li>
              );
            })}
          </ol>
        </section>
      )}
      {work.waiting.length > 0 && (
        <section className="pp-wait">
          <h3>{tr("Czeka")}: {work.waiting.length} <span>· {[...new Set(work.waiting.map((w) => reasonText(w.reason, tr)))].join(", ")}</span></h3>
          {rows(work.waiting, false)}
        </section>
      )}
      <footer>
        <span>
          {work.compilers && work.compilers.running > 0
            ? (work.compilers.limit ? fill(tr("Kompilatory Rusta: {n} z {limit}"), { n: work.compilers.running, limit: work.compilers.limit }) : fill(tr("Kompilatory Rusta: {n}"), { n: work.compilers.running }))
            : work.shared?.state === "on" && work.shared.reusedToday > 0
              ? fill(tr("Z gotowych wyników dziś: {n}×"), { n: work.shared.reusedToday })
              : !work.compilers ? tr("Odczyt co 2 s")
                : work.compilers.limit ? fill(tr("Kompilatory Rusta: {n} z {limit}"), { n: work.compilers.running, limit: work.compilers.limit })
                  : fill(tr("Kompilatory Rusta: {n}"), { n: work.compilers.running })}
        </span>
        {heat && <button type="button" className="pp-link" onClick={onCpu}>{tr("Szczegóły procesora")}</button>}
      </footer>
    </BarPanel>
  );
}
