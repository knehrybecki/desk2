import { invoke } from "@tauri-apps/api/core";
import type { Layout, Smooth } from "@desk2/protocol";
import { fill, stateLines, type ThermalStatus } from "./thermal";

export { fill };

/** What src-tauri/src/heavy keeps: the queue of builds and test suites. */
export type WorkKind = "build" | "test";
export interface WorkTask { kind: WorkKind; /** The tile or the chat. */ owner: string; secs: number }
export type WorkReason = { why: "full"; used: number; limit: number } | { why: "project" | "power" | "hot" | "memory" };
export interface WorkWaiting extends WorkTask { reason: WorkReason }
export interface SharedWorkStatus {
  /** "on", "off" or "disk" (chosen external worktree disk is unplugged). */
  state: "on" | "off" | "disk";
  limitGb: number;
  reusedToday: number;
}
/** The space it takes. Asked only by the open Options: Desk may have to look at every file of every build. */
export interface SharedUsage {
  /** Null until it is counted. */
  usedBytes: number | null;
  templates: number;
  counting: boolean;
}
export interface WorkStatus {
  on: boolean;
  /** Commands can wait on this computer (not on Windows). */
  queue: boolean;
  /** Null: no Rust here, or its queue is not for Desk to set. */
  compilers: { running: number; limit: number } | null;
  running: WorkTask[];
  waiting: WorkWaiting[];
  /** The kinds of which a new task would have to wait now; exact only with `fresh`. */
  full: WorkKind[];
  /** Seconds until "I need the power" ends. */
  power: number | null;
  /** Processes slowed now. */
  slowed: number;
  /** They are slowed because the person works at an overloaded computer. */
  you: boolean;
  /** Fewer may run than the limit says: the computer is overloaded. */
  lowered: boolean;
  /** Desk can tell here that a person is at the computer. */
  seesPerson: boolean;
  /** %, null where Desk cannot tell. */
  cpu: number | null;
  /** Bytes. */
  memory: { used: number; total: number } | null;
  /** Shared Rust target cloning (APFS CoW on macOS); null without Rust or outside macOS. */
  shared: SharedWorkStatus | null;
}

export const WORK_KEY = ["work-status"];
export const workApi = {
  /** `fresh`: also what runs right now. */
  status: (fresh: boolean): Promise<WorkStatus> => invoke("work_status", { fresh }),
  power: (on: boolean): Promise<void> => invoke("work_power", { on }),
  sharedUsage: (): Promise<SharedUsage> => invoke("work_shared_usage"),
  /** Clears Desk's saved target templates (never touches worktree targets). Returns freed bytes. */
  clearShared: (): Promise<number> => invoke("work_shared_clear"),
};

type Tr = (text: string) => string;

export type WorkMode = Smooth["mode"];
export const WORK_MODES: { id: WorkMode; name: string; hint: string; limit: number }[] = [
  { id: "gentle", name: "Płynny", hint: "Pierwszeństwo masz Ty. Ciężkie zadania idą po jednym.", limit: 1 },
  { id: "balanced", name: "Zrównoważony", hint: "Kilka zadań naraz, a komputer dalej szybko reaguje. Domyślny.", limit: 2 },
  { id: "full", name: "Pełna moc", hint: "Jak najwięcej naraz, na przykład na noc. Komputer może reagować wolniej.", limit: 4 },
];
export const MOST_AT_ONCE = 8;
export const SHARED_LIMIT_MIN = 20;
export const SHARED_LIMIT_MAX = 100;
export const SHARED_LIMIT_STEP = 20;
export const SHARED_LIMIT_DEFAULT = 40;

/** Format bytes as GB for the shared compilation card ("0", "0.4", "12"). */
export function formatGb(bytes: number): string {
  if (bytes <= 0) return "0";
  const gb = bytes / 1_000_000_000;
  return gb < 1 ? gb.toFixed(1) : String(Math.round(gb));
}

/** The settings, with the defaults of heavy/mod.rs. */
export function smoothOf(layout: Layout | null) {
  const saved: Smooth = {
    on: true,
    mode: "balanced",
    builds: null,
    tests: null,
    memoryGuard: true,
    youFirst: true,
    sharedBuild: true,
    sharedLimitGb: SHARED_LIMIT_DEFAULT,
    lightRust: true,
    ...layout?.smooth,
  };
  const mode = WORK_MODES.find((m) => m.id === saved.mode) ?? WORK_MODES[1];
  const sharedBuild = saved.sharedBuild ?? true;
  const sharedLimitGb = Math.min(SHARED_LIMIT_MAX, Math.max(SHARED_LIMIT_MIN, saved.sharedLimitGb ?? SHARED_LIMIT_DEFAULT));
  return { saved, mode, builds: saved.builds ?? mode.limit, tests: saved.tests ?? mode.limit, sharedBuild, sharedLimitGb, own: saved.builds !== null || saved.tests !== null };
}

/** The limit as it is kept: null while it is the one of the mode. */
export function withLimit(saved: Smooth, which: "builds" | "tests", n: number): Smooth {
  const mode = WORK_MODES.find((m) => m.id === saved.mode) ?? WORK_MODES[1];
  const limit = Math.min(MOST_AT_ONCE, Math.max(1, Math.round(n)));
  return { ...saved, [which]: limit === mode.limit ? null : limit };
}

export const kindName = (kind: WorkKind) => (kind === "test" ? "Testy" : "Kompilacja");

export function reasonText(reason: WorkReason, tr: Tr): string {
  if (reason.why === "full") return fill(tr("zajęte {used} z {limit}"), { used: reason.used, limit: reason.limit });
  if (reason.why === "project") return tr("testy tego projektu już trwają");
  return tr(reason.why === "power" ? "moc dla Ciebie" : reason.why === "memory" ? "mało pamięci" : "za gorąco");
}

export const timeText = (secs: number) => (secs < 60 ? `${Math.max(1, secs)} s` : `${Math.round(secs / 60)} min`);

const BUSY = 80;

export interface WorkState {
  /** Empty: turned off, the bar keeps the temperature alone. */
  lead: string;
  more?: string;
  dot?: "emerald" | "accent" | "amber" | "rose";
  lines: string[];
}

/** One sentence for everything Desk does about the load: the bar, the panel and Options say the same. */
export function workState(work: WorkStatus, heat: ThermalStatus | null, tr: Tr, inCloud = 0): WorkState {
  if (heat?.halted) return { lead: tr("Praca zatrzymana"), dot: "rose", lines: stateLines(heat, tr) };
  if (!work.on) return { lead: "", lines: [tr("Zadania ruszają bez kolejki. Straż temperatury działa dalej, jak dotąd.")] };
  if (heat?.standby) return { lead: "", lines: stateLines(heat, tr) };
  if (work.power !== null) {
    return {
      lead: tr("Moc dla Ciebie"), more: fill(tr("jeszcze {time}"), { time: timeText(work.power) }), dot: "accent",
      lines: [tr(work.queue ? "Nowe ciężkie zadania czekają, trwające idą wolniej." : "Zadania w sesjach idą wolniej.")],
    };
  }
  if (heat?.slowed && !heat.cannotSlow) return { lead: tr("Desk zwalnia zadania"), more: tr("za gorąco"), dot: "amber", lines: stateLines(heat, tr).slice(0, 1) };
  if (work.memory && work.waiting.some((w) => w.reason.why === "memory")) {
    const gb = (bytes: number) => Math.round(bytes / 2 ** 30);
    const { used, total } = work.memory;
    return {
      lead: tr("Desk zwalnia zadania"), more: tr("mało pamięci"), dot: "amber",
      lines: [fill(tr("Zostało {free} GB wolnej pamięci z {total} GB. Nowe ciężkie zadania poczekają, aż się zwolni."), { free: gb(total - used), total: gb(total) })],
    };
  }
  const lowered = work.lowered ? [tr("Komputer jest przeciążony, więc Desk wpuszcza teraz mniej zadań naraz.")] : [];
  if (work.you) {
    return {
      lead: tr("Desk zwalnia zadania"), more: tr("najpierw Ty"), dot: "accent",
      lines: [tr("Pracujesz przy komputerze, a procesor ma za dużo pracy. Zadania przyspieszą, gdy odejdziesz albo zrobi się luźniej."), ...lowered],
    };
  }
  const cloudMore = inCloud > 0 ? fill(tr("w chmurze {n}"), { n: inCloud }) : undefined;
  const n = work.waiting.length;
  if (n) {
    return {
      lead: tr("Dużo pracy"), more: fill(tr(n === 1 ? "czeka {n}" : "czekają {n}"), { n }), dot: "accent",
      lines: [tr("Miejsca na ciężkie zadania są zajęte. Następne ruszą same, po kolei."), ...lowered],
    };
  }
  if ((work.cpu ?? 0) >= BUSY) {
    return {
      lead: tr("Dużo pracy"),
      more: cloudMore,
      dot: "accent",
      lines: [tr(inCloud > 0 ? "Miejsca na Macu są zajęte. Zadania, które mogą, idą do chmury." : "Procesor jest mocno zajęty, ale nic nie czeka.")],
    };
  }
  return { lead: tr("Płynnie"), more: cloudMore, dot: "emerald", lines: [tr("Wszystko działa od razu. Nic nie czeka.")] };
}

export type Tone = "" | "warm" | "hot";
export function cpuWord(percent: number): [word: string, tone: Tone] {
  return percent >= BUSY ? ["mocno zajęty", "warm"] : percent >= 50 ? ["zajęty", ""] : ["spokojny", ""];
}
export function memoryWord(percent: number): [word: string, tone: Tone] {
  return percent >= 90 ? ["kończy się", "hot"] : percent >= 50 ? ["wystarcza", ""] : ["dużo wolnej", ""];
}
export const heatWord = (tone: Tone) => (tone === "hot" ? "za gorąco" : tone === "warm" ? "ciepło" : "w normie");

/** Opens the panel of the status bar from elsewhere. False: the bar is off. */
const OPEN = "desk-open-work-panel";
export const openWorkPanel = () => !window.dispatchEvent(new CustomEvent(OPEN, { cancelable: true }));
export function onOpenWorkPanel(open: () => void) {
  const listen = (e: Event) => {
    e.preventDefault();
    open();
  };
  window.addEventListener(OPEN, listen);
  return () => window.removeEventListener(OPEN, listen);
}
