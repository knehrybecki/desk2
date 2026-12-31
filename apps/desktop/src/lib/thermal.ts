import { invoke } from "@tauri-apps/api/core";
import type { FanStep, Layout, ThermalColors, ThermalMode } from "@desk2/protocol";
import { isTauriRuntime } from "./runtime";

/** What src-tauri/src/thermal.rs reports, every 5 s. */
export interface ThermalStatus {
  celsius: number | null;
  /** The limit for slowing; 0: this mode never slows. */
  limit: number;
  fanSteps: FanStep[];
  /** The step Desk wants the fans at; null: macOS decides. */
  fanStep: number | null;
  fanMargin: number;
  slowed: boolean;
  processes: number;
  cannotSlow: string | null;
  fans: { percent: number | null; rpm: number | null; maxRpm: number | null; problem: string | null } | null;
  /** The limit of the emergency stop; 0: off. */
  emergency: number;
  halted: boolean;
  frozen: number;
  /** Programs typed in a shell that go on after a stop. */
  jobs: number;
  hottest: number | null;
  cores: number | null;
  haltedBy: "temperature" | "system" | null;
  sees: "cores" | "sensor" | "system" | "cpu" | "nothing";
  /** The classic Desk runs and is in charge. */
  standby: boolean;
  /** %, the last 10 s; null where Desk cannot tell. */
  cpuBusy?: number | null;
  gpuBusy?: number | null;
}

export interface FansInfo {
  unsupported: string | null;
  consent: "missing" | "outdated" | "installed";
  maxRpm: number | null;
}

export const thermalApi = {
  status: (): Promise<ThermalStatus | null> => (isTauriRuntime() ? invoke("thermal_status") : Promise.resolve(null)),
  resume: (): Promise<ThermalStatus> => invoke("thermal_resume"),
  fans: (): Promise<FansInfo | null> => (isTauriRuntime() ? invoke("fans_info") : Promise.resolve(null)),
  installFans: (): Promise<FansInfo> => invoke("fans_install"),
  uninstallFans: (): Promise<FansInfo> => invoke("fans_uninstall"),
};
export const THERMAL_KEY = ["thermal"];

type Tr = (text: string) => string;
export const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, name: string) => String(values[name] ?? all));

// The ranges of thermal.rs.
export const LIMITS = { min: 50, max: 100 };
export const EMERGENCY = { min: 60, max: 110, fallback: 105 };
export const COLORS = { min: 30, max: 110 };
export const FAN_MARGIN = { min: 0, max: 15 };
export const FAN_WAITS = [15, 30, 60, 120, 300];
export const FAN_LEVELS = [40, 50, 60, 70, 80, 90, 100];
export const MAX_STEPS = 4;
const COOL_MARGIN = 7;
export const RESUME_MARGIN = 5;
/** Apple's cores stay at about this under plain full load, so a lower stop ends ordinary work. */
export const CORES_HOLD = 103;
const DEFAULT_STEPS: FanStep[] = [{ celsius: 70, percent: 100 }];

export const FAN_PRESETS: { name: string; steps: FanStep[] }[] = [
  { name: "Cicho", steps: [{ celsius: 72, percent: 50 }, { celsius: 80, percent: 70 }, { celsius: 88, percent: 100 }] },
  { name: "Chłodno", steps: [{ celsius: 60, percent: 60 }, { celsius: 68, percent: 80 }, { celsius: 75, percent: 100 }] },
  { name: "Od razu pełne (70°)", steps: DEFAULT_STEPS },
];

export const MODES: { id: ThermalMode; label: string }[] = [
  { id: "off", label: "Nic" },
  { id: "slow", label: "Zwalniaj sesje" },
  { id: "together", label: "Wiatraki i zwalnianie" },
  { id: "fans", label: "Tylko wiatraki" },
];
export const usesFans = (mode: ThermalMode) => mode === "together" || mode === "fans";
export const slows = (mode: ThermalMode) => mode === "slow" || mode === "together";

/** The parts of the processor panel. The layout keeps the hidden ones, so a new part shows by itself. */
export const CPU_PARTS: { id: string; label: string }[] = [
  { id: "why", label: "Co grzeje: procesor czy karta graficzna" },
  { id: "gauges", label: "Pierścienie: temperatura, procesor, karta graficzna, obciążenie" },
  { id: "state", label: "Opis stanu: co Desk robi przy przegrzaniu" },
  { id: "history", label: "Historia użycia" },
  { id: "details", label: "Szczegóły: użytkownik, system, bezczynny" },
  { id: "load", label: "Średnie obciążenie" },
  { id: "top", label: "Top procesy i sesja, która najbardziej obciąża" },
];

/** The settings, with the defaults of layout.rs. */
export function heatOf(layout: Layout | null) {
  return {
    mode: layout?.thermalMode ?? ("slow" as ThermalMode),
    limit: layout?.thermalLimit ?? 75,
    steps: layout?.fanSteps?.length ? layout.fanSteps : DEFAULT_STEPS,
    margin: layout?.fanMargin ?? 7,
    wait: layout?.fanWait ?? 60,
    emergencyOn: layout?.emergencyOn ?? false,
    emergencyAt: layout?.emergencyAt ?? EMERGENCY.fallback,
    colors: layout?.thermalColors ?? null,
    hidden: layout?.cpuHidden ?? [],
  };
}
export type Heat = ReturnType<typeof heatOf>;

/** Without colours of the owner's own: red from the lowest limit at which Desk acts, yellow 10° before it. */
export function colorsOf(heat: Heat): ThermalColors {
  if (heat.colors) return heat.colors;
  const limits = [...(slows(heat.mode) ? [heat.limit] : []), ...(usesFans(heat.mode) ? [heat.steps[0].celsius] : [])];
  const hot = limits.length ? Math.min(...limits) : 75;
  return { warm: hot - 10, hot };
}

/** Yellow never above red: the colour just typed stays and moves the other one. */
export function withColor(colors: ThermalColors, which: keyof ThermalColors, celsius: number): ThermalColors {
  return which === "warm"
    ? { warm: celsius, hot: Math.max(celsius, colors.hot) }
    : { warm: Math.min(celsius, colors.warm), hot: celsius };
}

export type HeatLevel = "" | "warm" | "hot";
export function levelOf(celsius: number | null, { warm, hot }: ThermalColors): HeatLevel {
  if (celsius === null) return "";
  return celsius >= hot ? "hot" : celsius >= warm ? "warm" : "";
}
export const LEVEL_COLOR: Record<HeatLevel, string | undefined> = { "": undefined, warm: "var(--amber)", hot: "var(--rose)" };

export type HeatSource = "calm" | "cpu" | "gpu" | "both" | "idle" | "unknown";
/** From here on something works hard enough to heat the computer. */
const HARD = 50;
/** What heats the computer. Null: no temperature, so nothing to explain; "unknown": Desk cannot see all that may heat it. */
export function heatSource(celsius: number | null, colors: ThermalColors, cpu: number | null | undefined, gpu: number | null | undefined): HeatSource | null {
  if (celsius === null) return null;
  if (levelOf(celsius, colors) !== "hot") return "calm";
  const [byCpu, byGpu] = [(cpu ?? 0) >= HARD, (gpu ?? 0) >= HARD];
  if (byCpu && byGpu) return "both";
  if (byCpu) return "cpu";
  if (byGpu) return "gpu";
  return cpu == null || gpu == null ? "unknown" : "idle";
}

/** For the bar: the graphics card, when it is what heats. Otherwise nothing. */
export function cardText(s: ThermalStatus, colors: ThermalColors, tr: Tr): string {
  const source = heatSource(s.celsius, colors, s.cpuBusy, s.gpuBusy);
  return source === "gpu" || source === "both" ? fill(tr("karta {n}%"), { n: Math.round(s.gpuBusy!) }) : "";
}

/** Why the steps cannot be saved; null: they can. */
export function stepsProblem(steps: FanStep[]): string | null {
  if (!steps.length || steps.length > MAX_STEPS || steps.some((s) => !Number.isInteger(s.celsius) || s.celsius < LIMITS.min || s.celsius > LIMITS.max)) {
    return "Progi od 50 do 100°C, w pełnych stopniach.";
  }
  if (steps.some((s, i) => i > 0 && s.celsius <= steps[i - 1].celsius)) return "Progi muszą rosnąć z każdym stopniem.";
  if (steps.some((s, i) => i > 0 && s.percent < steps[i - 1].percent)) return "Wyższy stopień nie może kręcić wolniej.";
  return null;
}

/** One step above the last; null when there is no room for it. */
export function addStep(steps: FanStep[]): FanStep[] | null {
  const last = steps[steps.length - 1];
  if (steps.length >= MAX_STEPS || last.celsius >= LIMITS.max) return null;
  return [...steps, { celsius: Math.min(LIMITS.max, last.celsius + 6), percent: Math.min(100, last.percent + 10) }];
}

/** The short text beside the temperature: what Desk is doing about it now. */
export function actionText(s: ThermalStatus, tr: Tr): string {
  if (s.halted) return fill(tr("zatrzymane: {n}"), { n: s.frozen });
  const parts = [];
  if (s.fans?.percent != null) parts.push(fill(tr("wiatraki {n}%"), { n: s.fans.percent }));
  if (s.slowed && s.processes > 0) parts.push(fill(tr("zwalniam: {n}"), { n: s.processes }));
  return parts.join(" · ");
}

/** What Desk does about the heat, a sentence a line. */
export function stateLines(s: ThermalStatus, tr: Tr): string[] {
  const say = (text: string, values: Record<string, string | number> = {}) => fill(tr(text), values);
  if (s.standby) return [say("Działa klasyczny Desk i to on steruje wiatrakami i sesjami. Desk 2 przejmie to, gdy go zamkniesz.")];
  const lines: string[] = [];
  if (s.halted) {
    lines.push(say("Praca w sesjach jest zatrzymana awaryjnie. Zatrzymane programy: {n}. Wznowisz ją od {c}°C.", { n: s.frozen, c: s.emergency - RESUME_MARGIN }));
    if (s.haltedBy === "system") lines.push(say("Powód: macOS zgłosił krytyczną temperaturę."));
    if (s.jobs) lines.push(say("Programy wpisane ręcznie w powłoce działają dalej: {n}. Stoi to, co uruchomiły.", { n: s.jobs }));
  }
  if (s.slowed) {
    lines.push(s.cannotSlow
      ? say("Powyżej {limit}°C, ale Desk nie może tu zwolnić sesji: {why}", { limit: s.limit, why: s.cannotSlow })
      : say("Desk zwalnia programy w sesjach ({n}), aż procesor spadnie do {c}°C.", { n: s.processes, c: s.limit - COOL_MARGIN }));
  } else if (s.limit) {
    lines.push(say("Od {limit}°C Desk zwalnia programy w sesjach.", { limit: s.limit }));
  }
  const step = s.fanStep === null ? null : s.fanSteps[s.fanStep];
  if (step && s.fans?.problem) {
    lines.push(say("Desk chce wiatraków na {n}%, ale nimi nie steruje: {why}", { n: step.percent, why: s.fans.problem }));
  } else if (step && s.fans?.percent != null) {
    lines.push(say("Wiatraki: stopień {k} z {all}, {n}% (≈ {rpm} obr./min).", {
      k: s.fanStep! + 1, all: s.fanSteps.length, n: s.fans.percent, rpm: Math.round(((s.fans.maxRpm ?? 0) * s.fans.percent) / 100) || s.fans.rpm || "?",
    }));
    const up = s.fanSteps[s.fanStep! + 1];
    if (up) lines.push(say("Szybciej od {c}°C: {n}%.", { c: up.celsius, n: up.percent }));
  } else if (s.fanSteps.length) {
    lines.push(say("Od {c}°C wiatraki ruszają na {n}%.", { c: s.fanSteps[0].celsius, n: s.fanSteps[0].percent }));
  }
  if (s.emergency && !s.halted) {
    lines.push(s.hottest === null
      ? say("Od {limit}°C Desk awaryjnie zatrzyma pracę w sesjach.", { limit: s.emergency })
      : say("Od {limit}°C Desk awaryjnie zatrzyma pracę w sesjach. Najgorętszy czujnik ma {c}°C.", { limit: s.emergency, c: s.hottest }));
  }
  return lines.length ? lines : [say("Przy przegrzaniu Desk nic nie robi. Zmienisz to w Ustawieniach.")];
}

/** What to announce between two readings; null: nothing worth it. */
export function thermalNews(prev: ThermalStatus, next: ThermalStatus, tr: Tr): string | null {
  const c = next.celsius ?? "?";
  const say = (text: string, values: Record<string, string | number> = {}) => fill(tr(text), { c, ...values });
  if (next.standby !== prev.standby) return null;
  if (next.halted && !prev.halted) {
    return next.haltedBy === "system"
      ? say("macOS zgłosił krytyczną temperaturę. Desk zatrzymał pracę w sesjach.")
      : say("Procesor ma {c}°C. Desk awaryjnie zatrzymał pracę w sesjach.", { c: next.hottest ?? c });
  }
  if (prev.halted && !next.halted) return say("Sesje wznowione, praca rusza dalej.");
  const slowed = (s: ThermalStatus) => s.slowed && s.processes > 0;
  const blown = (s: ThermalStatus) => s.fans?.percent != null;
  if (slowed(next) && !slowed(prev)) return say("Procesor ma {c}°C. Desk zwalnia programy w sesjach, aż ostygnie.");
  if (blown(next) && !blown(prev)) return say("Procesor ma {c}°C. Wiatraki na {n}%.", { n: next.fans!.percent! });
  // Turned off in Options is not "cooled down".
  if (slowed(prev) && !next.slowed && next.limit) return say("Procesor ostygł ({c}°C). Sesje znowu mają pełną moc.");
  if (next.fans?.problem && next.fans.problem !== prev.fans?.problem) return say("Wiatraki nie ruszyły: {why}", { why: next.fans.problem });
  return null;
}

/** The plot of the fan chart, in its own units. */
export const CHART = { width: 560, left: 40, right: 548, from: 35, to: 100, row: 14, plot: 96 };
export const chartX = (celsius: number) =>
  CHART.left + ((Math.min(CHART.to, Math.max(CHART.from, celsius)) - CHART.from) * (CHART.right - CHART.left)) / (CHART.to - CHART.from);

export type MarkKind = "now" | "slow" | "stop";
export interface ChartMark { kind: MarkKind; text: string; x: number; labelX: number; row: number }

/** Labels of the lines across the chart: over their line, a row lower when two would touch. */
export function placeMarks(marks: { kind: MarkKind; celsius: number; text: string }[]): ChartMark[] {
  const placed: { left: number; right: number; row: number }[] = [];
  return marks.map((m) => ({ ...m, x: chartX(m.celsius) })).sort((a, b) => a.x - b.x).map(({ kind, text, x }) => {
    const half = text.length * 3.1;
    const labelX = Math.min(CHART.width - half, Math.max(half, x));
    let row = 0;
    while (placed.some((p) => p.row === row && labelX - half < p.right + 6 && p.left < labelX + half + 6)) row++;
    placed.push({ left: labelX - half, right: labelX + half, row });
    return { kind, text, x, labelX, row };
  });
}

/** The stairs of the steps. On the way down each step holds `margin` longer, except the first: below it macOS has the fans. */
export function stairs(steps: FanStep[], margin: number, y: (percent: number) => number): string {
  const first = steps[0].celsius;
  return steps.reduce((path, step, i) => {
    const next = steps[i + 1];
    return `${path} V ${y(step.percent)} H ${chartX(next ? Math.max(first, next.celsius - margin) : CHART.to)}`;
  }, `M ${chartX(first)} ${y(0)}`);
}
