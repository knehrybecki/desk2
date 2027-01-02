// Client layer and pure domain model for "Pokaż raz, Desk powtórzy" (screen/replay/*.rs).
// Types match the Rust serde layout 1:1; all 10 Tauri commands and 2 events degrade cleanly in web preview/tests.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { comboSignature, eventKey, OPTION_KEYS, parseCombo, resolveCombo, type KeyEventLike, type KeyMap } from "./keys";
import { isAltGrChord, isMac } from "./platform";
import { collidesWithQuickCommand, matchReplayVoice, normalizeReplayVoice } from "./quickCommands";
import { isTauriRuntime } from "./runtime";

export { collidesWithQuickCommand, matchReplayVoice, normalizeReplayVoice };

export const REPLAY_VERSION = 1;
export const REPLAY_MOST_STEPS = 200;
export const REPLAY_MOST_TEXT = 2000;
/** Consent buttons become active only after 700 ms (matches `CONSENT_WAIT` in `replay/mod.rs`). */
export const REPLAY_CONSENT_WAIT_MS = 700;

export const REPLAY_STATE_EVENT = "replay://state";
export const REPLAY_PLAY_EVENT = "replay://play";

// ---------------------------------------------------------------------------
// 1:1 Rust serde types (`screen/replay/{mod,play,record,target}.rs`, `judge.rs`)
// ---------------------------------------------------------------------------

/** `target::Site` (`#[serde(rename_all = "lowercase")]`). */
export type ReplaySite = "unknown" | "nowhere" | { at: string };

/** `target::Target`. */
export interface ReplayTarget {
  app: string;
  site?: ReplaySite;
  window: string;
  modal?: boolean;
  role: string;
  names: string[];
  id?: string;
  web?: boolean;
  secret?: boolean;
  path?: string[];
  near?: string[];
}

/** `replay::ReplayOriginKind` (`#[serde(rename_all = "lowercase")]`). */
export type ReplayOriginKind = "manual" | "agent";

/** `replay::ReplayOrigin` (`#[serde(rename_all = "camelCase")]`). */
export interface ReplayOrigin {
  kind: ReplayOriginKind;
  agent?: string;
  createdAt?: number;
  site?: string;
}

/** `replay::ReplayEngine` (`#[serde(rename_all = "lowercase")]`). */
export type ReplayEngine = "desktop" | "browser";

/** `replay::VerifyExpect` (`#[serde(tag = "kind", rename_all = "camelCase")]`). */
export type ReplayVerifyExpect =
  | { kind: "text"; text: string }
  | { kind: "urlPath"; path: string }
  | { kind: "download"; ext?: string };

/** `replay::Act` (`#[serde(tag = "do", rename_all = "lowercase")]`). */
export type ReplayAct =
  | { do: "open"; app: string }
  | { do: "navigate"; url: string; site: ReplaySite; reuseTab?: boolean }
  | { do: "press"; target: ReplayTarget; to?: number; quiet?: boolean }
  | { do: "type"; target: ReplayTarget; text: string; ask?: boolean; replace?: boolean }
  | { do: "select"; target: ReplayTarget; value: string; ask?: boolean; options?: string[] }
  | { do: "keys"; target: ReplayTarget; combo: string; quiet?: boolean }
  | { do: "yourself"; target: ReplayTarget }
  | { do: "verify"; site: ReplaySite; expect: ReplayVerifyExpect };

/** `replay::Step` (`label` + `#[serde(flatten)] act`). */
export type ReplayStep = ReplayAct & {
  label?: string;
};

/** `replay::Recording`. */
export interface Replay {
  version: number;
  id: string;
  name: string;
  origin?: ReplayOrigin;
  engine?: ReplayEngine;
  keys?: string;
  voice?: string;
  steps: ReplayStep[];
}

/** `trace::CleanedItem`. */
export interface CleanedTraceItem {
  action: string;
  reason: string;
  detail: string;
}

/** `trace::DraftStepMeta`. */
export interface DraftStepMeta {
  stepIndex: number;
  variableReason?: string;
  redacted?: boolean;
  secretMasked?: boolean;
  options?: string[];
}

/** `trace::AgentReplayDraft`. */
export interface AgentReplayDraft {
  suggestedName: string;
  site: string;
  agent?: string;
  steps: ReplayStep[];
  stepMeta: DraftStepMeta[];
  cleaned: CleanedTraceItem[];
  skippedReads: number;
  hasVerify: boolean;
}

/** `browser::BrowserControlHint`. */
export interface BrowserControlHint {
  role: string;
  name: string;
  id?: string;
  disabled?: boolean;
  near?: string[];
}

/** `browser::BrowserControlsSnapshot`. */
export interface BrowserControlsSnapshot {
  url: string;
  title: string;
  controls: BrowserControlHint[];
}

/** `replay::ReplayList`. */
export interface ReplayList {
  recordings: Replay[];
  broken: string[];
}

/** Compact summary derived from a saved `Replay`. */
export interface ReplaySummary {
  id: string;
  name: string;
  stepCount: number;
  keys?: string;
  voice?: string;
  hasAsk: boolean;
  hasSecret: boolean;
  hasRisk: boolean;
}

/** `record::StopReason` (`#[serde(rename_all = "camelCase")]`). */
export type ReplayStopReason =
  | "finished"
  | "cancelled"
  | "escape"
  | "deskLocked"
  | "screenLocked"
  | "idleTimeout";

/** `record::RecordedStep` (`#[serde(rename_all = "camelCase")]`). */
export interface RecordedStep {
  index: number;
  step?: ReplayStep;
  needsTarget: boolean;
  note?: string;
  hasImage: boolean;
}

/** `record::RecordDraft` (`#[serde(rename_all = "camelCase")]`). */
export interface RecordDraft {
  steps: RecordedStep[];
  stoppedReason?: ReplayStopReason;
  lastNotice?: string;
}

/** `record::RecordStatus` (`#[serde(rename_all = "camelCase")]`). */
export interface RecordState {
  active: boolean;
  stepCount: number;
  steps: RecordedStep[];
  lastNotice?: string;
  stoppedReason?: ReplayStopReason;
}

/** `judge::Kind` (`#[serde(rename_all = "lowercase")]`). */
export type ReplayRiskKind = "send" | "publish" | "buy" | "delete" | "other" | "unnamed";

/** `play::Why` (`#[serde(tag = "why", rename_all = "lowercase")]`). */
export type ReplayStopWhy =
  | { why: "app" }
  | { why: "missing" }
  | { why: "several" }
  | { why: "disabled" }
  | { why: "unread" }
  | { why: "site" }
  | { why: "window"; text: string }
  | { why: "filled" }
  | { why: "unsure" }
  | { why: "noconfirmation"; expected: string }
  | { why: "problem"; text: string };

/** `play::Turn` (`#[serde(tag = "turn", rename_all = "lowercase")]`). */
export type ReplayTurn =
  | { turn: "next" }
  | { turn: "done" }
  | { turn: "ask"; kind: ReplayRiskKind; label: string; window: string }
  | { turn: "yourself" }
  | ({ turn: "stop" } & ReplayStopWhy);

/** `replay::PlayStatus` (`#[serde(rename_all = "camelCase")]`). */
export interface PlayStatus {
  id: string;
  at: number;
  total: number;
  turn: ReplayTurn;
}

/** Local UI metadata for displaying last run outcome alongside recordings. */
export interface ReplayRunMeta {
  lastAt: number;
  ok: boolean;
  failedStep?: number;
  why?: ReplayStopWhy["why"] | "user";
}

export type Tr = (text: string) => string;

// ---------------------------------------------------------------------------
// Safe Tauri IPC client + web preview / test fallback
// ---------------------------------------------------------------------------

function listenCurrentWebview<T>(event: string, cb: (payload: T) => void): Promise<() => void> {
  let target: string | undefined;
  try {
    target = getCurrentWebview().label;
  } catch {
    target = undefined;
  }
  return listen<T>(event, (ev) => cb(ev.payload), target ? { target } : undefined);
}

const previewRecordings = new Map<string, Replay>();
let previewRecordState: RecordState = { active: false, stepCount: 0, steps: [] };
const previewStateListeners = new Set<(state: RecordState) => void>();
const previewPlayListeners = new Set<(status: PlayStatus) => void>();

function emitPreviewRecordState(next: RecordState) {
  previewRecordState = next;
  for (const cb of previewStateListeners) cb(next);
}

/** Resets web-preview state (intended for tests). */
export function resetReplayPreview(initial: Replay[] = []): void {
  previewRecordings.clear();
  for (const item of initial) previewRecordings.set(item.id, structuredClone(item));
  previewRecordState = { active: false, stepCount: 0, steps: [] };
}

export const replayApi = {
  list: async (): Promise<ReplayList> => {
    if (isTauriRuntime()) return invoke<ReplayList>("replay_list");
    const recordings = [...previewRecordings.values()]
      .map((r) => structuredClone(r))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
    return { recordings, broken: [] };
  },

  get: async (id: string): Promise<Replay> => {
    if (isTauriRuntime()) return invoke<Replay>("replay_get", { id });
    const found = previewRecordings.get(id);
    if (!found) throw new Error(`Nie znaleziono powtórki: ${id}`);
    return structuredClone(found);
  },

  save: async (recording: Replay): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke<void>("replay_save", { recording });
      return;
    }
    const err = validateRecordingForSave(recording);
    if (err) throw new Error(err);
    previewRecordings.set(recording.id, structuredClone(recording));
  },

  delete: async (id: string): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke<void>("replay_delete", { id });
      return;
    }
    previewRecordings.delete(id);
  },

  recordStart: async (): Promise<RecordState> => {
    if (isTauriRuntime()) return invoke<RecordState>("replay_record_start");
    const next: RecordState = {
      active: true,
      stepCount: 0,
      steps: [],
      lastNotice: "Tryb podglądu: nagrywanie w innych programach działa w aplikacji Desk na komputerze.",
    };
    emitPreviewRecordState(next);
    return next;
  },

  recordStop: async (cancel = false): Promise<RecordDraft> => {
    if (isTauriRuntime()) return invoke<RecordDraft>("replay_record_stop", { cancel });
    const draft: RecordDraft = {
      steps: cancel ? [] : previewRecordState.steps,
      stoppedReason: cancel ? "cancelled" : "finished",
    };
    emitPreviewRecordState({ active: false, stepCount: 0, steps: [], stoppedReason: draft.stoppedReason });
    return draft;
  },

  recordState: async (): Promise<RecordState> => {
    if (isTauriRuntime()) return invoke<RecordState>("replay_record_state");
    return structuredClone(previewRecordState);
  },

  playStart: async (id: string, given?: Record<number, string>): Promise<PlayStatus> => {
    if (isTauriRuntime()) {
      return invoke<PlayStatus>("replay_play_start", { id, given: given && Object.keys(given).length ? given : null });
    }
    const rec = previewRecordings.get(id);
    if (!rec) throw new Error(`Nie znaleziono powtórki: ${id}`);
    const status: PlayStatus = { id, at: rec.steps.length, total: rec.steps.length, turn: { turn: "done" } };
    for (const cb of previewPlayListeners) cb(status);
    return status;
  },

  playContinue: async (opts: { agree?: boolean; didIt?: boolean } = {}): Promise<PlayStatus> => {
    if (isTauriRuntime()) {
      return invoke<PlayStatus>("replay_play_continue", {
        agree: opts.agree ?? null,
        didIt: opts.didIt ?? null,
      });
    }
    throw new Error("Brak wstrzymanej powtórki.");
  },

  playStop: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke<void>("replay_play_stop");
      return;
    }
  },

  agentDraft: async (chatId: string): Promise<AgentReplayDraft | null> => {
    if (isTauriRuntime()) {
      return invoke<AgentReplayDraft | null>("replay_agent_draft", { chatId });
    }
    return null;
  },

  browserControls: async (site?: string): Promise<BrowserControlsSnapshot> => {
    if (isTauriRuntime()) {
      return invoke<BrowserControlsSnapshot>("replay_browser_controls", { site: site ?? null });
    }
    return { url: "", title: "", controls: [] };
  },

  openBrowserTab: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke<void>("replay_open_browser_tab");
      return;
    }
  },

  onRecordState: async (cb: (state: RecordState) => void): Promise<() => void> => {
    if (isTauriRuntime()) return listenCurrentWebview<RecordState>(REPLAY_STATE_EVENT, cb);
    previewStateListeners.add(cb);
    return () => {
      previewStateListeners.delete(cb);
    };
  },

  onPlayStatus: async (cb: (status: PlayStatus) => void): Promise<() => void> => {
    if (isTauriRuntime()) return listenCurrentWebview<PlayStatus>(REPLAY_PLAY_EVENT, cb);
    previewPlayListeners.add(cb);
    return () => {
      previewPlayListeners.delete(cb);
    };
  },
};

// ---------------------------------------------------------------------------
// Risk preview (mirrors `screen/quick/judge.rs` — purely informational; Rust enforces at runtime)
// ---------------------------------------------------------------------------

const FOLDED_PL: Record<string, string> = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z" };

function normText(raw: string): string {
  return raw
    .toLocaleLowerCase("pl")
    .replace(/[ąćęłńóśźż]/gu, (c) => FOLDED_PL[c] ?? c)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const RISK_STARTS: [ReplayRiskKind, string[]][] = [
  ["send", ["wysl", "wysyl", "przeslij", "przesyl", "udostep", "zglos", "send", "share", "submit", "tweet"]],
  ["publish", ["opublik", "publik", "publish"]],
  [
    "buy",
    [
      "kup", "zaplac", "zaplat", "oplac", "plac", "zamow", "zamaw", "przelej", "przelew", "subskryb", "buy", "pay", "purchas",
      "checkout", "order", "subscri", "transfer", "donat",
    ],
  ],
  [
    "delete",
    [
      "usun", "usuw", "skasuj", "skasow", "kasuj", "kasow", "wyczysc", "oprozni", "odrzuc", "zresetuj", "zresetow",
      "resetuj", "resetow", "wymaz", "delet", "remov", "eras", "discard", "trash", "clear", "empty", "reset",
      "zastap", "nadpisz", "replac", "overwrit",
    ],
  ],
  [
    "other",
    [
      "instal", "zainstal", "odinstal", "uninstal", "aktualiz", "zaktualiz", "uaktualn", "updat", "upgrad", "zezw", "pozwol",
      "akcept", "zaakcept", "zatwierdz", "potwierdz", "zgadzam", "zgod", "zgadz", "autoryz", "upowazn", "allow", "accept",
      "approv", "agree", "grant", "authori", "confirm", "consent", "permit", "wyloguj",
    ],
  ],
];

const RISK_WORDS: [ReplayRiskKind, string][] = [
  ["publish", "post"],
  ["delete", "nie zapisuj"],
  ["delete", "don t save"],
  ["delete", "bez zapisywania"],
  ["delete", "do kosza"],
  ["other", "sign out"],
  ["other", "log out"],
  ["other", "push"],
  ["other", "wypchnij"],
  ["other", "wypchnac"],
  ["other", "wypychaj"],
  ["other", "deploy"],
  ["other", "wdroz"],
  ["other", "wdrozyc"],
  ["other", "wdrazaj"],
  ["other", "merge"],
  ["other", "scal"],
  ["other", "scalic"],
  ["other", "scalaj"],
  ["other", "release"],
];

const VIEW_NOUNS = new Set([
  "zamowienia", "przelewy", "usuniete", "wyslane", "aktualizacje",
  "orders", "transfers", "deleted", "sent", "updates",
]);

const NAV_ROLES = new Set(["AXTab", "AXMenuItem", "AXRow", "AXCell"]);

function wordsRisk(text: string): ReplayRiskKind | null {
  const normalized = normText(text);
  if (!normalized) return null;
  const spaced = ` ${normalized} `.replace(" release notes ", " ");
  for (const [kind, words] of RISK_WORDS) {
    if (spaced.includes(` ${words} `)) return kind;
  }
  for (const word of normalized.split(" ")) {
    for (const [kind, starts] of RISK_STARTS) {
      if (starts.some((start) => word.startsWith(start))) return kind;
    }
  }
  return null;
}

/** Informational preview of whether `step` will trigger the safety brake at playback time. */
export function stepRiskKind(step: ReplayStep): ReplayRiskKind | null {
  if (step.do !== "press") return null;
  const { target } = step;
  const names = target.names.map((n) => n.trim()).filter(Boolean);
  if (names.length === 0) return "unnamed";
  const isNav = NAV_ROLES.has(target.role);
  for (const name of names) {
    if (isNav && VIEW_NOUNS.has(normText(name))) continue;
    const hit = wordsRisk(name);
    if (hit) return hit;
  }
  return null;
}

export function isStepRisky(step: ReplayStep): boolean {
  return stepRiskKind(step) !== null;
}

// ---------------------------------------------------------------------------
// Summaries, validation, IDs, reordering & Stage 4 target replacement
// ---------------------------------------------------------------------------

export function summarizeReplay(replay: Replay): ReplaySummary {
  return {
    id: replay.id,
    name: replay.name,
    stepCount: replay.steps.length,
    keys: replay.keys,
    voice: replay.voice,
    hasAsk: replay.steps.some((s) => (s.do === "type" || s.do === "select") && Boolean(s.ask)),
    hasSecret: replay.steps.some((s) => s.do === "yourself"),
    hasRisk: replay.steps.some((s) => isStepRisky(s)),
  };
}

/** Matches `store::is_id` in Rust (`[a-z0-9-]`, 1..=64). */
export function isValidReplayId(id: string): boolean {
  return id.length > 0 && id.length <= 64 && /^[a-z0-9-]+$/.test(id);
}

/** Matches `replay::typable` in Rust (no control chars, <= 2000 chars). */
export function isTypableText(text: string): boolean {
  if ([...text].length > REPLAY_MOST_TEXT) return false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

export function validateRecordingForSave(recording: Replay): string | null {
  if (recording.version !== REPLAY_VERSION) return "Invalid recording: version";
  if (!isValidReplayId(recording.id)) return "Invalid recording: id";
  if (recording.steps.length === 0 || recording.steps.length > REPLAY_MOST_STEPS) return "Invalid recording: number of steps";
  for (const step of recording.steps) {
    if (step.do === "open" && !step.app.trim()) return "Invalid recording: application";
    if (step.do === "navigate" && (!step.url.trim() || step.site === "unknown" || step.site === "nowhere")) return "Invalid recording: page";
    if (step.do === "type" && !isTypableText(step.text)) return "Invalid recording: text";
    if (step.do === "select" && !isTypableText(step.value)) return "Invalid recording: text";
    if ((step.do === "press" || step.do === "type" || step.do === "select" || step.do === "keys") && step.target.secret) return "Invalid recording: password";
    if (step.do === "yourself" && !step.target.secret) return "Invalid recording: password";
    if (step.do === "verify") {
      if (step.site === "unknown" || step.site === "nowhere") return "Invalid recording: page";
      if (step.expect.kind === "text" && !step.expect.text.trim()) return "Invalid recording: verify";
      if (step.expect.kind === "urlPath" && !step.expect.path.trim()) return "Invalid recording: verify";
    }
  }
  return null;
}

/** Generates a valid, unique `store::is_id` slug from a Polish/English recording name. */
export function makeReplayId(name: string, existingIds: Iterable<string> = []): string {
  const taken = new Set(existingIds);
  const slug = normText(name)
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 56) || "powtorka";
  if (!taken.has(slug)) return slug;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${slug.slice(0, 64 - String(n).length - 1)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${slug.slice(0, 48)}-${Date.now().toString(36)}`;
}

export function moveStep(steps: readonly ReplayStep[], from: number, to: number): ReplayStep[] {
  if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length) {
    return [...steps];
  }
  const next = [...steps];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Extracts saveable `ReplayStep`s from a finished `RecordDraft` and counts steps that lacked a clear target. */
export function draftToSteps(draft: RecordDraft): { steps: ReplayStep[]; skippedCount: number } {
  const steps: ReplayStep[] = [];
  let skippedCount = 0;
  for (const item of draft.steps) {
    if (item.step) steps.push(item.step);
    else skippedCount += 1;
  }
  return { steps, skippedCount };
}

/** Stage 4 helper ("Pokaż nowy przycisk" / "Wskaż na stronie"): updates target name and clears custom label so risk & copy re-evaluate cleanly. */
export function replaceStepTargetName(step: ReplayStep, nextName: string): ReplayStep {
  const cleaned = nextName.trim();
  if (!cleaned || (step.do !== "press" && step.do !== "type" && step.do !== "select")) return step;
  const { label: _dropped, ...rest } = step;
  return {
    ...rest,
    target: {
      ...step.target,
      names: [cleaned],
      // Clear stale control identifier when replacing with a renamed button so target lookup relies on the new name.
      id: "",
    },
  };
}

/** Read-only browser actions that do not produce a repeatable flow by themselves. */
const BROWSER_READ_ONLY_ACTIONS = new Set(["snapshot", "find", "read", "scroll", "wait", "tabs", "screenshot"]);

/** True when a completed agent turn executed at least one successful mutating step in Desk's browser. */
export function hasSuccessfulBrowserWork(
  blocks: readonly { kind: string; name?: string; input?: string; status?: string }[],
): boolean {
  let mutating = 0;
  for (const b of blocks) {
    if (b.kind !== "tool" || b.name !== "mcp__desk__browser") continue;
    if (b.status === "error" || b.status === "running") continue;
    let action = "";
    try {
      const parsed = JSON.parse(b.input ?? "{}") as { action?: unknown };
      if (typeof parsed.action === "string") action = parsed.action.toLowerCase();
    } catch {
      const m = /"action"\s*:\s*"([a-z]+)"/i.exec(b.input ?? "");
      if (m) action = m[1].toLowerCase();
    }
    if (action && !BROWSER_READ_ONLY_ACTIONS.has(action)) {
      mutating += 1;
    }
  }
  return mutating > 0;
}

// ---------------------------------------------------------------------------
// Shortcut & voice command validation (docs/badania/pokaz-raz-desk-powtorzy.md)
// ---------------------------------------------------------------------------

const SYSTEM_RESERVED_KEYS = new Set(["c", "v", "x", "a", "z", "s", "q", "w", "p", "f", "t", "n"]);

/** Formats a pressed DOM KeyboardEvent into a canonical shortcut string, or null for bare modifier presses. */
export function formatShortcutFromKeyEvent(e: KeyEventLike, mac: boolean = isMac()): string | null {
  const rawKey = e.key ?? "";
  if (rawKey === "Meta" || rawKey === "Control" || rawKey === "Alt" || rawKey === "Shift" || rawKey === "Tab" || rawKey === "Escape") {
    return null;
  }
  let keyLabel = "";
  if (e.code && /^Key([A-Z])$/.test(e.code)) keyLabel = e.code.slice(3);
  else if (e.code && /^Digit(\d)$/.test(e.code)) keyLabel = e.code.slice(5);
  else if (/^F([1-9]|1[0-2])$/i.test(rawKey)) keyLabel = rawKey.toUpperCase();
  else if (rawKey === " ") keyLabel = "Spacja";
  else if (rawKey.length === 1 && /^[a-z0-9]$/i.test(rawKey)) keyLabel = rawKey.toUpperCase();
  else return null;

  if (mac) {
    const mods = `${e.ctrlKey ? "⌃" : ""}${e.altKey ? "⌥" : ""}${e.shiftKey ? "⇧" : ""}${e.metaKey ? "⌘" : ""}`;
    return `${mods}${keyLabel}`;
  }
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(keyLabel);
  return parts.join("+");
}

/** Translates macOS `⌃` control glyph into `Ctrl+` so `keys.ts` `parseCombo`/`comboSignature` parse it cleanly. */
function normalizeComboForParser(combo: string): string {
  return combo.trim().replaceAll("⌃", "Ctrl+");
}

/** True when a KeyboardEvent matches a replay's saved shortcut string. */
export function matchesReplayShortcut(e: KeyEventLike, combo: string | undefined, mac: boolean = isMac()): boolean {
  if (!combo) return false;
  const parsed = parseCombo(normalizeComboForParser(combo), mac);
  if (!parsed) return false;
  const altGr = !mac && isAltGrChord(e);
  return (
    Boolean(e.metaKey) === parsed.meta &&
    (altGr || Boolean(e.ctrlKey)) === parsed.ctrl &&
    (altGr || Boolean(e.altKey)) === parsed.alt &&
    Boolean(e.shiftKey) === parsed.shift &&
    eventKey(altGr ? { key: e.key, code: e.code, altKey: true } : e) === parsed.key
  );
}

/** Validates a replay shortcut against typing safety, system keys, Desk's own shortcuts, and other replays. */
export function validateReplayShortcut(
  combo: string,
  currentId: string,
  allReplays: readonly Replay[],
  deskKeys: KeyMap | undefined,
  mac: boolean,
  tr: Tr,
): string | null {
  const trimmed = combo.trim();
  if (!trimmed) return null;
  const normalized = normalizeComboForParser(trimmed);
  const parsed = parseCombo(normalized, mac);
  if (!parsed) return tr("Nieprawidłowy skrót klawiszowy.");

  const hasNonShiftMod = parsed.meta || parsed.ctrl || parsed.alt;
  const isFnKey = /^f([1-9]|1[0-2])$/.test(parsed.key);
  if (!hasNonShiftMod && !isFnKey) {
    return tr("Dodaj ⌃, ⌥ albo ⌘, żeby skrót nie przeszkadzał w pisaniu.");
  }

  const sig = comboSignature(normalized, mac);
  if (!sig) return tr("Nieprawidłowy skrót klawiszowy.");

  // Check collisions with Desk's own shortcuts first so the user sees the exact action name.
  for (const [id, label] of OPTION_KEYS) {
    const deskCombo = resolveCombo(id, deskKeys, mac);
    if (deskCombo && comboSignature(normalizeComboForParser(deskCombo), mac) === sig) {
      return tr("{keys} jest już zajęty przez: {name}.").replace("{keys}", trimmed).replace("{name}", tr(label));
    }
  }

  // Check collisions with other saved replays.
  const other = allReplays.find(
    (r) => r.id !== currentId && r.keys && comboSignature(normalizeComboForParser(r.keys), mac) === sig,
  );
  if (other) {
    return tr("{keys} uruchamia już „{name}”.").replace("{keys}", trimmed).replace("{name}", other.name);
  }

  const modCount = Number(parsed.meta) + Number(parsed.ctrl) + Number(parsed.alt) + Number(parsed.shift);
  if (modCount === 1 && (parsed.meta || parsed.ctrl) && SYSTEM_RESERVED_KEYS.has(parsed.key)) {
    return tr("{keys} ma już swoje znaczenie w programach.").replace("{keys}", trimmed);
  }
  return null;
}

/** Validates a replay voice phrase: >= 2 words, no collision with quickCommands.ts, no duplicates. */
export function validateReplayVoice(
  raw: string,
  currentId: string,
  allReplays: readonly Replay[],
  tr: Tr,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = normalizeReplayVoice(trimmed);
  if (!normalized) return tr("Podaj co najmniej dwa słowa, żeby Desk się nie pomylił.");

  if (collidesWithQuickCommand(normalized)) {
    return tr("Tak zaczyna się szybkie polecenie Deska. Zacznij inaczej, na przykład od „zrób”.");
  }

  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length < 2) {
    return tr("Podaj co najmniej dwa słowa, żeby Desk się nie pomylił.");
  }

  const other = allReplays.find((r) => r.id !== currentId && r.voice && normalizeReplayVoice(r.voice) === normalized);
  if (other) {
    return tr("To samo mówisz już do „{name}”.").replace("{name}", other.name);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Human-readable formatting for steps, counts, risk questions & stop reasons
// ---------------------------------------------------------------------------

/** Turns a bundle identifier (`com.apple.Safari`) or Windows exe (`notepad.exe`) into a clean display name. */
export function appDisplayName(app: string): string {
  const trimmed = app.trim().replace(/\.exe$/i, "");
  if (!trimmed) return "";
  if (!trimmed.includes(".")) return trimmed;
  const tail = trimmed.split(".").pop() ?? trimmed;
  return tail ? tail.charAt(0).toUpperCase() + tail.slice(1) : trimmed;
}

export function stepRoleLabel(role: string, tr: Tr): string {
  switch (role) {
    case "AXButton":
      return tr("przycisk");
    case "AXMenuItem":
      return tr("pozycja menu");
    case "AXTextField":
    case "AXTextArea":
    case "AXComboBox":
      return tr("pole");
    case "AXSecureTextField":
      return tr("pole hasła");
    case "AXCheckBox":
      return tr("pole wyboru");
    case "AXRadioButton":
      return tr("opcja");
    case "AXTab":
      return tr("zakładka");
    case "AXPopUpButton":
    case "AXMenuButton":
      return tr("lista wyboru");
    case "AXSwitch":
      return tr("przełącznik");
    case "AXLink":
      return tr("link");
    default:
      return tr("element");
  }
}

export function stepPrimaryName(step: ReplayStep, tr: Tr): string {
  if (step.do === "open") return appDisplayName(step.app);
  if (step.do === "navigate") {
    try {
      const u = new URL(step.url);
      return u.hostname.replace(/^www\./, "") + (u.pathname === "/" ? "" : u.pathname);
    } catch {
      return step.url;
    }
  }
  if (step.do === "verify") {
    if (step.expect.kind === "text") return step.expect.text;
    if (step.expect.kind === "urlPath") return step.expect.path;
    return step.expect.ext ? `.${step.expect.ext}` : tr("pobrany plik");
  }
  if (step.do === "keys") return step.combo;
  return step.target.names[0] || tr("element bez nazwy");
}

export function stepTitle(step: ReplayStep, tr: Tr): string {
  if (step.label?.trim()) return step.label.trim();
  switch (step.do) {
    case "open":
      return tr("Otwórz program {app}").replace("{app}", appDisplayName(step.app));
    case "navigate":
      return tr("Otwórz stronę {url}").replace("{url}", stepPrimaryName(step, tr));
    case "press":
      return tr("Kliknij „{name}”").replace("{name}", stepPrimaryName(step, tr));
    case "type":
      return step.ask
        ? tr("Wpisz w polu „{name}” to, co podasz przed startem").replace("{name}", stepPrimaryName(step, tr))
        : tr("Wpisz „{text}” w polu „{name}”")
            .replace("{text}", step.text)
            .replace("{name}", stepPrimaryName(step, tr));
    case "select":
      return step.ask
        ? tr("Wybierz z listy „{name}” przed startem").replace("{name}", stepPrimaryName(step, tr))
        : tr("Wybierz „{value}” z listy „{name}”")
            .replace("{value}", step.value)
            .replace("{name}", stepPrimaryName(step, tr));
    case "keys":
      return tr("Naciśnij {combo}").replace("{combo}", step.combo);
    case "yourself":
      return tr("{name}: wpisujesz Ty").replace("{name}", stepPrimaryName(step, tr));
    case "verify":
      return tr("Sprawdź potwierdzenie na stronie");
  }
}

export function stepSubtitle(step: ReplayStep, tr: Tr): string {
  switch (step.do) {
    case "open":
      return tr("Gdy jest zamknięty, Desk go uruchomi");
    case "navigate":
      return step.reuseTab
        ? tr("Użyje otwartej karty tej strony lub otworzy nową")
        : tr("Nowa karta w przeglądarce właściciela");
    case "yourself":
      return tr("Desk nie zapisał, co tu było");
    case "type":
      if (step.ask) {
        return step.text
          ? tr("Ostatnio: {value}").replace("{value}", step.text)
          : tr("Bez podpowiedzi");
      }
      return step.target.window
        ? tr("Okno {win}").replace("{win}", step.target.window)
        : tr("W programie, który jest na wierzchu");
    case "select":
      if (step.ask) {
        return step.value
          ? tr("Domyślnie: {value}").replace("{value}", step.value)
          : tr("Bez podpowiedzi");
      }
      return step.target.window
        ? tr("Okno {win}").replace("{win}", step.target.window)
        : tr("Lista na stronie");
    case "verify":
      if (step.expect.kind === "text") {
        return tr("Oczekiwany tekst: „{text}” · brak potwierdzenia zatrzymuje bez ponawiania").replace("{text}", step.expect.text);
      }
      if (step.expect.kind === "urlPath") {
        return tr("Oczekiwany adres: {path} · brak potwierdzenia zatrzymuje bez ponawiania").replace("{path}", step.expect.path);
      }
      return tr("Oczekiwane pobranie pliku · brak potwierdzenia zatrzymuje bez ponawiania");
    case "press":
    case "keys":
      return step.target.window
        ? tr("Okno {win}").replace("{win}", step.target.window)
        : tr("W programie, który jest na wierzchu");
  }
}

export function stepTargetSummary(step: ReplayStep, tr: Tr): string {
  if (step.do === "open" || step.do === "navigate" || step.do === "verify") return "";
  const { target } = step;
  const role = stepRoleLabel(target.role, tr);
  const capRole = role.charAt(0).toUpperCase() + role.slice(1);
  const name = target.names[0] || tr("bez nazwy");
  const win = target.window || appDisplayName(target.app);
  const near = target.near?.length ? tr(", obok: {near}").replace("{near}", target.near.join(", ")) : "";
  const site = target.site && typeof target.site === "object" && "at" in target.site
    ? tr(" ({site})").replace("{site}", target.site.at)
    : "";
  return tr("{role} „{name}” w oknie „{win}”{near}{site}. Miejsce na ekranie się nie liczy.")
    .replace("{role}", capRole)
    .replace("{name}", name)
    .replace("{win}", win)
    .replace("{near}", near)
    .replace("{site}", site);
}

export function stepCropLabel(step: ReplayStep): string {
  switch (step.do) {
    case "open":
      return (appDisplayName(step.app)[0] ?? "A").toUpperCase();
    case "navigate":
      return "WWW";
    case "verify":
      return "✓";
    case "keys":
      return step.combo;
    case "yourself":
      return "";
    case "press":
    case "type":
    case "select":
      return step.target.names[0] || step.target.role.replace(/^AX/, "");
  }
}

export function formatStepCount(n: number, tr: Tr): string {
  if (n === 1) return tr("1 krok");
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 > 1 && mod10 < 5 && (mod100 < 12 || mod100 > 14)) {
    return tr("{n} kroki").replace("{n}", String(n));
  }
  return tr("{n} kroków").replace("{n}", String(n));
}

export function stopWhyCopy(why: ReplayStopWhy, step: ReplayStep | undefined, tr: Tr): { title: string; detail: string; canRepick: boolean; canOpenTab?: boolean } {
  const name = step ? stepPrimaryName(step, tr) : "";
  switch (why.why) {
    case "missing":
      return {
        title: tr("Nie znaleziono celu"),
        detail: name
          ? tr("Nie ma tu „{name}”. Nic nie kliknięto.").replace("{name}", name)
          : tr("Nie ma tu zapisanego elementu. Nic nie kliknięto."),
        canRepick: step?.do === "press" || step?.do === "type" || step?.do === "select",
      };
    case "several":
      return {
        title: tr("Znaleziono kilka pasujących celów"),
        detail: tr("Desk nie zgaduje, który z nich wybrać. Nic nie kliknięto."),
        canRepick: step?.do === "press" || step?.do === "type" || step?.do === "select",
      };
    case "window":
      return {
        title: tr("Program pokazał nieznane okno"),
        detail: why.text
          ? tr("Okno mówi: „{text}”. Odpowiedz w nim i uruchom powtórkę ponownie.").replace("{text}", why.text)
          : tr("Program pokazał okno, którego nie było przy nagraniu. Odpowiedz w nim i spróbuj ponownie."),
        canRepick: false,
      };
    case "disabled":
      return {
        title: tr("Element jest nieaktywny"),
        detail: tr("Zapisany przycisk albo pole jest obecnie wyłączone."),
        canRepick: false,
      };
    case "unread":
      return {
        title: tr("Nie udało się odczytać całego okna"),
        detail: tr("Desk nie naciska niczego, gdy nie widzi wszystkich elementów okna."),
        canRepick: false,
      };
    case "site":
      return {
        title: tr("Otwarta jest inna strona"),
        detail: tr("W przeglądarce stoi inny adres niż przy nagraniu. Nic nie kliknięto."),
        canRepick: false,
      };
    case "app":
      return {
        title: tr("Program nie pojawił się na wierzchu"),
        detail: tr("Nie udało się przełączyć na zapisany program."),
        canRepick: false,
      };
    case "filled":
      return {
        title: tr("W polu jest już inny tekst"),
        detail: tr("Desk nie nadpisuje Twojego tekstu, gdy pole było puste przy nagraniu."),
        canRepick: false,
      };
    case "unsure":
      return {
        title: tr("Nie widać skutku tego kroku"),
        detail: tr("Krok został wykonany raz i nie został ponowiony, żeby nie wysłać niczego dwa razy."),
        canRepick: false,
      };
    case "noconfirmation":
      return {
        title: tr("Brak potwierdzenia na stronie"),
        detail: why.expected
          ? tr("Strona nie pokazała oczekiwanego potwierdzenia („{expected}”). Powtórka została zatrzymana i nie kliknie drugi raz, żeby uniknąć duplikatu.").replace("{expected}", why.expected)
          : tr("Strona nie pokazała potwierdzenia po wysłaniu. Powtórka została zatrzymana i nie kliknie drugi raz, żeby uniknąć duplikatu."),
        canRepick: false,
        canOpenTab: true,
      };
    case "problem":
      return {
        title: tr("Program zgłosił błąd"),
        detail: why.text || tr("Po wykonaniu kroku program pokazał komunikat o błędzie."),
        canRepick: false,
      };
  }
}

export function riskActionCopy(kind: ReplayRiskKind, label: string, tr: Tr): { title: string; summary: string } {
  const title = label
    ? tr("Kliknąć „{name}”?").replace("{name}", label)
    : tr("Kliknąć przycisk bez nazwy?");
  const summaryMap: Record<ReplayRiskKind, string> = {
    send: tr("Wyśle wiadomość lub dane"),
    publish: tr("Opublikuje wpis dla innych"),
    buy: tr("Zakup lub płatność"),
    delete: tr("Usunie lub zastąpi dane"),
    other: tr("Wymaga jednorazowej zgody"),
    unnamed: tr("Program nie podaje nazwy tego przycisku"),
  };
  return { title, summary: summaryMap[kind] };
}

// ---------------------------------------------------------------------------
// Local run metadata (last run timestamp & outcome)
// ---------------------------------------------------------------------------

const META_KEY = "desk2.replay.meta.v1";

export function readReplayRunMeta(): Record<string, ReplayRunMeta> {
  try {
    const raw = globalThis.localStorage?.getItem(META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, ReplayRunMeta>) : {};
  } catch {
    return {};
  }
}

export function saveReplayRunMeta(id: string, meta: ReplayRunMeta): Record<string, ReplayRunMeta> {
  const all = { ...readReplayRunMeta(), [id]: meta };
  try {
    globalThis.localStorage?.setItem(META_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota or restricted-context failures.
  }
  return all;
}

export function deleteReplayRunMeta(id: string): Record<string, ReplayRunMeta> {
  const all = { ...readReplayRunMeta() };
  delete all[id];
  try {
    globalThis.localStorage?.setItem(META_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage errors.
  }
  return all;
}

export function formatLastRun(meta: ReplayRunMeta | undefined, tr: Tr, now = Date.now()): { text: string; isRose: boolean } {
  if (!meta) return { text: tr("jeszcze nie uruchomiona"), isRose: false };
  const diffMs = Math.max(0, now - meta.lastAt);
  let when: string;
  if (diffMs < 90_000) {
    when = tr("przed chwilą");
  } else {
    const d = new Date(meta.lastAt);
    const today = new Date(now);
    const hhmm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
    if (d.toDateString() === today.toDateString()) {
      when = tr("dziś {time}").replace("{time}", hhmm);
    } else {
      when = d.toLocaleDateString();
    }
  }
  if (meta.ok) {
    return { text: tr("{when}, udana").replace("{when}", when), isRose: false };
  }
  const stepNum = (meta.failedStep ?? 0) + 1;
  if (meta.why && meta.why !== "user") {
    return {
      text: tr("{when}, zatrzymana na kroku {n}").replace("{when}", when).replace("{n}", String(stepNum)),
      isRose: true,
    };
  }
  return {
    text: tr("{when}, przerwana na kroku {n}").replace("{when}", when).replace("{n}", String(stepNum)),
    isRose: false,
  };
}
