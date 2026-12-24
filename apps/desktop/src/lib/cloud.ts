import { invoke } from "@tauri-apps/api/core";
import { fill } from "./work";

/** What src-tauri/src/cloud/ keeps: consents, decision rule, cost estimates, and active cloud runs. */
export type CloudService = "claude" | "codex" | "antigravity" | "colab";
export type CloudWish = "auto" | "here" | "cloud";
export type CloudPlace = "here" | "queue" | "cloud";
export type CloudWhy =
  | "chosen"
  | "free"
  | "needsComputer"
  | "autoOff"
  | "noConsent"
  | "notMeasured"
  | "costsMore"
  | "littleLeft"
  | "cloudFull"
  | "unavailable"
  | "relief";

export interface CloudRules {
  /** Desk may pick the cloud by itself. */
  auto: boolean;
  /** % of the limit that stays free. */
  reserve: number;
  atOnce: number;
}

export interface CloudStatus extends CloudRules {
  /** Verified providers ready for live cloud runs. Empty hides cloud launch UI safely. */
  available?: CloudService[];
  /** The services each asked project allows, in the order asked. */
  projects: CloudService[][];
}

export interface CloudBudgetEstimate {
  label: string;
  used: number;
  here: number | null;
  cloud: number | null;
  resetsAt: number;
}

export interface CloudAssessment {
  project: string;
  service: CloudService;
  wish: CloudWish;
  busy: boolean;
  allowed: boolean;
  available: boolean;
  place: CloudPlace | null;
  why: CloudWhy;
  refused: boolean;
  budgets: CloudBudgetEstimate[];
}

export type CloudRunState =
  | { kind: "running" }
  | { kind: "readyToMerge"; branch: string; files: number; insertions: number; deletions: number; summary: string }
  | { kind: "merged"; branch: string }
  | { kind: "discarded"; branch: string }
  | { kind: "failed"; message: string; usedPercent: number | null; attempts: number; canRetry: boolean }
  | { kind: "limitExhausted"; resetsAt: number | null; message: string; waitingResume: boolean }
  | { kind: "movedLocal"; branch: string }
  | { kind: "cancelled" };

export type CloudRunAction = "merge" | "discard" | "retry" | "moveLocal" | "waitResume" | "close";

export interface CloudRun {
  id: string;
  slug: string;
  projectRoot: string;
  workDir: string;
  service: CloudService;
  model: string | null;
  account: string | null;
  task: string;
  baseBranch: string;
  targetBranch: string;
  why: CloudWhy;
  startedAt: number;
  elapsedSecs: number;
  attempts: number;
  usedPercent: number | null;
  state: CloudRunState;
  logs: string[];
}

export const CLOUD_KEY = ["cloud-status"];
export const CLOUD_RUNS_KEY = ["cloud-runs"];

export const cloudApi = {
  status: (paths: string[]): Promise<CloudStatus> => invoke("cloud_status", { paths }),
  rules: ({ auto, reserve, atOnce }: CloudRules): Promise<void> => invoke("cloud_rules", { auto, reserve, atOnce }),
  consent: (path: string, services: CloudService[]): Promise<void> => invoke("cloud_consent", { path, services }),
  decide: (
    path: string,
    agent: string,
    wish: CloudWish,
    needsComputer = false,
    account?: string | null,
  ): Promise<CloudAssessment> =>
    invoke("cloud_decide", { path, agent, wish, needsComputer, account: account ?? null }),
  runs: (): Promise<CloudRun[]> => invoke("cloud_runs"),
  act: (id: string, action: CloudRunAction): Promise<CloudRun> => invoke("cloud_run_action", { id, action }),
};

export const CLOUD_SERVICES: { id: CloudService; name: string; company: string }[] = [
  { id: "claude", name: "Claude", company: "Anthropic" },
  { id: "codex", name: "Codex", company: "OpenAI" },
  { id: "antigravity", name: "Antigravity", company: "Google" },
  { id: "colab", name: "Testy na Colab", company: "Google" },
];
export const RESERVE = { least: 10, most: 50, step: 5 };
export const MOST_IN_CLOUD = 8;

type Tr = (text: string) => string;

/** Safe feature gate: cloud launch UI stays hidden until at least one provider is verified and registered. */
export function isCloudAvailable(status?: Pick<CloudStatus, "available"> | null): boolean {
  return (status?.available?.length ?? 0) > 0;
}

export function serviceForAgent(agent: string): CloudService | null {
  if (agent === "claude" || agent === "codex" || agent === "colab") return agent;
  if (agent === "antigravity" || agent === "agy") return "antigravity";
  return null;
}

export function serviceInfo(service: CloudService): { name: string; company: string } {
  return CLOUD_SERVICES.find((s) => s.id === service) ?? { name: service, company: "" };
}

export function formatResetClock(resetsAt: number | null): string {
  if (!resetsAt) return "";
  const d = new Date(resetsAt * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function windowLabel(label: string, tr: Tr): string {
  if (label === "5h") return tr("limitu 5 godzin");
  if (label === "7d") return tr("limitu tygodnia");
  return label;
}

export interface CloudNoteView {
  tone: "ok" | "stop" | "warn";
  icon: "cloud" | "laptop" | "shield";
  title: string;
  detail: string;
  blocked: boolean;
  canOpenConsent: boolean;
  estimateLabel: string;
  hereText: string;
  cloudText: string;
}

/** Explanation box in the New Worktree / New Session modal, matching the accepted mockup. */
export function cloudNote(a: CloudAssessment, projectName: string, tr: Tr): CloudNoteView {
  const { name: svc, company } = serviceInfo(a.service);
  const first = a.budgets[0];
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? tr("brak pomiaru") : fill(tr("ok. {n}%"), { n: Math.round(v) }));
  const estimateLabel = first ? fill(tr("Szacowane zużycie {window}"), { window: windowLabel(first.label, tr) }) : "";
  const hereText = first ? pct(first.here) : tr("brak pomiaru");
  const cloudText = a.why === "needsComputer" ? tr("nie da się") : first ? pct(first.cloud) : tr("brak pomiaru");

  if (a.refused) {
    if (a.why === "needsComputer") {
      return {
        tone: "stop", icon: "shield", blocked: true, canOpenConsent: false,
        title: tr("Tego zadania nie da się zrobić w chmurze"),
        detail: tr("To zadanie wymaga tego Maca."),
        estimateLabel: "", hereText, cloudText,
      };
    }
    if (a.why === "noConsent") {
      return {
        tone: "stop", icon: "shield", blocked: true, canOpenConsent: true,
        title: fill(tr("{project}: brak zgody na {service}"), { project: projectName, service: svc }),
        detail: tr("Kod tego projektu nie wychodzi z tego Maca. Zgodę możesz dać tylko Ty, osobno dla projektu."),
        estimateLabel: "", hereText, cloudText,
      };
    }
    return {
      tone: "stop", icon: "shield", blocked: true, canOpenConsent: false,
      title: tr("Chmura jest teraz niedostępna"),
      detail: tr("Żaden dostawca w chmurze nie jest jeszcze gotowy."),
      estimateLabel: "", hereText, cloudText,
    };
  }

  if (a.place === "cloud") {
    const low = a.wish === "cloud" && a.budgets.some((b) => b.used >= 80);
    return {
      tone: low ? "warn" : "ok",
      icon: "cloud",
      blocked: false,
      canOpenConsent: false,
      title: a.wish === "cloud" ? tr("Twój wybór: chmura") : tr("Desk wybrał: chmura"),
      detail: a.wish === "cloud"
        ? (low && first
            ? fill(tr("{service} ma mało limitu: zużyte {used}%. Zadanie może stanąć w połowie."), { service: svc, used: Math.round(first.used) })
            : fill(tr("Kod trafi do {service} ({company}). Wynik wróci jako gałąź do scalenia."), { service: svc, company }))
        : fill(tr("Mac jest zajęty, zadanie nadaje się do chmury, a {service} ma zapas limitu."), { service: svc }),
      estimateLabel, hereText, cloudText,
    };
  }

  const queueTail = a.busy ? ` ${tr("Mac jest zajęty, więc zadanie ruszy, gdy zwolni się miejsce.")}` : "";
  const title = a.wish === "here"
    ? tr("Twój wybór: ten Mac")
    : a.busy ? tr("Desk wybrał: ten Mac, w kolejce") : tr("Desk wybrał: ten Mac");
  const detailByWhy: Record<CloudWhy, string> = {
    chosen: a.busy ? tr("Mac jest zajęty, więc zadanie ruszy, gdy zwolni się miejsce.") : tr("Kod nie wychodzi z Maca."),
    free: tr("Mac ma wolne miejsce, więc chmura nie jest potrzebna."),
    needsComputer: `${tr("To zadanie wymaga tego Maca.")}${queueTail}`,
    autoOff: `${tr("Wysyłanie do chmury jest wyłączone w Opcjach.")}${queueTail}`,
    noConsent: `${tr("Ten projekt nie ma zgody na chmurę, więc kod nie wychodzi z Maca.")}${queueTail}`,
    notMeasured: `${fill(tr("Nie wiadomo jeszcze, ile limitu zużywa {service} w chmurze."), { service: svc })}${queueTail}`,
    costsMore: `${fill(tr("{service} w chmurze zużywa wyraźnie więcej limitu niż na Macu."), { service: svc })}${queueTail}`,
    littleLeft: `${fill(tr("{service} ma mało limitu: zużyte {used}%."), { service: svc, used: Math.round(first?.used ?? 0) })}${queueTail}`,
    cloudFull: `${tr("Osiągnięto limit jednoczesnych zadań w chmurze.")}${queueTail}`,
    unavailable: `${tr("Żaden dostawca w chmurze nie jest jeszcze gotowy.")}${queueTail}`,
    relief: tr("Kod nie wychodzi z Maca."),
  };

  return {
    tone: "ok",
    icon: "laptop",
    blocked: false,
    canOpenConsent: false,
    title,
    detail: detailByWhy[a.why],
    estimateLabel, hereText, cloudText,
  };
}

export function cloudRunStatus(run: CloudRun): "working" | "finished" | "error" | "waiting" | "idle" {
  switch (run.state.kind) {
    case "running":
      return "working";
    case "readyToMerge":
      return "finished";
    case "failed":
      return "error";
    case "limitExhausted":
      return "waiting";
    default:
      return "idle";
  }
}

export function cloudTreeHint(run: CloudRun, tr: Tr): string {
  switch (run.state.kind) {
    case "readyToMerge":
      return tr("Wynik czeka na scalenie");
    case "failed":
      return tr("Chmura przerwała zadanie");
    case "limitExhausted": {
      const clock = formatResetClock(run.state.resetsAt);
      return clock ? fill(tr("Brak limitu do {time}"), { time: clock }) : tr("Brak limitu");
    }
    default:
      return "";
  }
}

export interface CloudBannerView {
  tone: "ok" | "zle" | "info" | "czeka";
  title: string;
  detail: string;
  actions: { id: CloudRunAction | "keep" | "review" | "handoff"; label: string; primary?: boolean }[];
}

export function cloudBanner(run: CloudRun, showWhy: boolean, tr: Tr): CloudBannerView | null {
  const { name: svc } = serviceInfo(run.service);
  if (run.state.kind === "running") {
    if (!showWhy) return null;
    const spent = run.usedPercent !== null
      ? fill(tr("Do tej pory ok. {n}% limitu. "), { n: Math.round(run.usedPercent) })
      : "";
    const reason = run.why === "chosen"
      ? tr("Wybrałeś chmurę dla tej sesji.")
      : fill(tr("Mac był zajęty, a {service} miał zapas limitu."), { service: svc });
    return {
      tone: "info",
      title: tr("Dlaczego w chmurze?"),
      detail: `${reason} ${spent}${tr("Przeniesienie na tego Maca zatrzyma agenta w chmurze.")}`,
      actions: [
        { id: "keep", label: tr("Zostaw w chmurze"), primary: true },
        { id: "moveLocal", label: tr("Przenieś na tego Maca") },
      ],
    };
  }
  if (run.state.kind === "readyToMerge") {
    const { files, insertions, deletions } = run.state;
    const filesWord = files === 1 ? tr("plik") : files >= 2 && files <= 4 ? tr("pliki") : tr("plików");
    return {
      tone: "ok",
      title: tr("Wynik wrócił i czeka na scalenie"),
      detail: fill(tr("{files} {filesWord}, +{ins} −{del}. W {base} nic się jeszcze nie zmieniło."), {
        files, filesWord, ins: insertions, del: deletions, base: run.baseBranch,
      }),
      actions: [
        { id: "merge", label: fill(tr("Scal do {base}"), { base: run.baseBranch }), primary: true },
        { id: "review", label: tr("Pokaż zmiany") },
        { id: "discard", label: tr("Odrzuć") },
      ],
    };
  }
  if (run.state.kind === "failed") {
    const spent = run.state.usedPercent !== null
      ? ` ${fill(tr("Zużyło to ok. {n}% limitu, kolejna próba doliczy podobnie."), { n: Math.round(run.state.usedPercent) })}`
      : "";
    return {
      tone: "zle",
      title: tr("Zadanie w chmurze się nie udało"),
      detail: `${run.state.message}.${spent}`,
      actions: [
        ...(run.state.canRetry ? [{ id: "retry" as const, label: tr("Spróbuj ponownie"), primary: true }] : []),
        { id: "moveLocal", label: tr("Zrób na tym Macu"), primary: !run.state.canRetry },
        { id: "close", label: tr("Zamknij zadanie") },
      ],
    };
  }
  if (run.state.kind === "limitExhausted") {
    const clock = formatResetClock(run.state.resetsAt);
    const other = run.service === "claude" ? "Codex" : "Claude";
    return {
      tone: "czeka",
      title: fill(tr("{service} nie ma już limitu"), { service: svc }),
      detail: (clock ? `${fill(tr("Odnowi się o {time}."), { time: clock })} ` : "")
        + tr("Mac i chmura mają wspólny limit, więc przeniesienie na Maca nie pomoże."),
      actions: [
        { id: "waitResume", label: run.state.waitingResume ? tr("Czeka na wznowienie") : tr("Poczekaj i wznów"), primary: true },
        { id: "handoff", label: fill(tr("Przekaż {other}"), { other }) },
        { id: "close", label: tr("Zamknij zadanie") },
      ],
    };
  }
  return null;
}
