import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PickedAttachment } from "./chatStore";
import { rememberPreview } from "./attachments";

export interface CaptureSource {
  id: string;
  kind: "window" | "display";
  name: string;
  detail: string;
  windowId?: number;
  displayIndex?: number;
}

export interface MicSource {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface NarrationPermissions {
  supported: boolean;
  accessibility: boolean;
  screenRecording: boolean;
  inputMonitoring: boolean;
  reason?: string | null;
  platform?: string | null;
  session?: string | null;
}

export interface NarrationSources {
  sources: CaptureSource[];
  microphones: MicSource[];
  permissions: NarrationPermissions;
  waylandMode: boolean;
  canCaptureScreen: boolean;
  canCaptureClicks: boolean;
  micDenied: boolean;
  sttReady: boolean;
  sttError?: string | null;
  defaultMaxFrames: number;
  minMaxFrames: number;
  hardMaxFrames: number;
  retentionDays: number;
}

export interface NarrationLiveStatus {
  active: boolean;
  sessionId: string;
  sourceLabel: string;
  elapsedMs: number;
  frameCount: number;
  capturedCount: number;
  maxFrames: number;
  clickCount: number;
  clicksEnabled: boolean;
  waylandMode: boolean;
  notice?: string | null;
  stoppedReason?: string | null;
}

export type FrameTrigger = "start" | "click" | "change" | "end";

export interface NarrationFrame {
  id: string;
  path: string;
  timestampMs: number;
  trigger: FrameTrigger;
  actionLabel: string;
  app?: string | null;
  clickX?: number | null;
  clickY?: number | null;
  previewDataUrl: string;
  imageBase64: string;
}

export interface NarrationStep {
  index: number;
  timestampMs: number;
  label: string;
  app?: string | null;
  protected: boolean;
}

export interface NarrationDraft {
  sessionId: string;
  sourceLabel: string;
  durationMs: number;
  clicksEnabled: boolean;
  waylandMode: boolean;
  maxFrames: number;
  totalCaptured: number;
  droppedCount: number;
  overflowed: boolean;
  frames: NarrationFrame[];
  steps: NarrationStep[];
  stoppedReason?: string | null;
}

export function hasTauriBridge(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function formatNarrationClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export async function fetchNarrationSources(): Promise<NarrationSources> {
  if (!hasTauriBridge()) {
    return {
      sources: [
        { id: "display:0", kind: "display", name: "Cały ekran — Monitor główny", detail: "1440×900", displayIndex: 0 },
      ],
      microphones: [{ id: "default", name: "Mikrofon domyślny", isDefault: true }],
      permissions: {
        supported: true,
        accessibility: true,
        screenRecording: true,
        inputMonitoring: true,
        reason: null,
        platform: "macos",
      },
      waylandMode: false,
      canCaptureScreen: true,
      canCaptureClicks: true,
      micDenied: false,
      sttReady: true,
      sttError: null,
      defaultMaxFrames: 8,
      minMaxFrames: 4,
      hardMaxFrames: 10,
      retentionDays: 7,
    };
  }
  return invoke<NarrationSources>("narration_sources");
}

export async function startNarration(opts: {
  sourceId: string;
  sourceLabel: string;
  micId?: string;
  maxFrames?: number;
}): Promise<NarrationLiveStatus> {
  if (!hasTauriBridge()) {
    return {
      active: true,
      sessionId: "preview-session",
      sourceLabel: opts.sourceLabel,
      elapsedMs: 0,
      frameCount: 1,
      capturedCount: 1,
      maxFrames: opts.maxFrames ?? 8,
      clickCount: 0,
      clicksEnabled: true,
      waylandMode: false,
      notice: null,
      stoppedReason: null,
    };
  }
  return invoke<NarrationLiveStatus>("narration_start", {
    sourceId: opts.sourceId,
    sourceLabel: opts.sourceLabel,
    micId: opts.micId || null,
    maxFrames: opts.maxFrames ?? 8,
  });
}

export async function stopNarration(cancel = false): Promise<NarrationDraft> {
  if (!hasTauriBridge()) {
    return {
      sessionId: "preview-session",
      sourceLabel: "Cały ekran",
      durationMs: 0,
      clicksEnabled: true,
      waylandMode: false,
      maxFrames: 8,
      totalCaptured: 0,
      droppedCount: 0,
      overflowed: false,
      frames: [],
      steps: [],
      stoppedReason: cancel ? "cancelled" : "finished",
    };
  }
  return invoke<NarrationDraft>("narration_stop", { cancel });
}

export async function dropNarrationFrame(sessionId: string, frameId: string): Promise<void> {
  if (!hasTauriBridge() || !sessionId || !frameId) return;
  await invoke("narration_drop_frame", { sessionId, frameId });
}

export async function discardNarration(sessionId: string): Promise<void> {
  if (!hasTauriBridge() || !sessionId) return;
  await invoke("narration_discard", { sessionId });
}

export async function openNarrationScreenSettings(): Promise<void> {
  if (!hasTauriBridge()) return;
  await invoke("narration_open_screen_settings");
}

export async function openNarrationMicSettings(): Promise<void> {
  if (!hasTauriBridge()) return;
  await invoke("voice_open_mic_settings", { sound: false });
}

export function listenNarrationEvents(handlers: {
  onState: (status: NarrationLiveStatus) => void;
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onLevel?: (level: number) => void;
  onVoiceError?: (message: string) => void;
}): () => void {
  if (!hasTauriBridge()) return () => {};
  let alive = true;
  const unsubs: (() => void)[] = [];
  const bind = <T,>(event: string, fn: (payload: T) => void) => {
    void listen<T>(event, (ev) => {
      if (alive) fn(ev.payload);
    })
      .then((off) => {
        if (alive) unsubs.push(off);
        else off();
      })
      .catch(() => {});
  };

  bind<NarrationLiveStatus>("narration://state", handlers.onState);
  bind<{ text?: string; owner?: string | null }>("voice://partial", (p) => {
    if (p?.owner === "narration" && typeof p.text === "string") handlers.onPartial(p.text);
  });
  bind<{ text?: string; owner?: string | null }>("voice://final", (p) => {
    if (p?.owner === "narration" && typeof p.text === "string" && p.text.trim()) handlers.onFinal(p.text);
  });
  if (handlers.onLevel) {
    const onLevel = handlers.onLevel;
    bind<{ level?: number; owner?: string | null }>("voice://level", (p) => {
      if (p?.owner === "narration" && typeof p.level === "number") onLevel(p.level);
    });
  }
  if (handlers.onVoiceError) {
    const onVoiceError = handlers.onVoiceError;
    bind<{ message?: string; owner?: string | null }>("voice://error", (p) => {
      if (p?.owner === "narration" && p.message) onVoiceError(p.message);
    });
  }

  return () => {
    alive = false;
    for (const off of unsubs) off();
  };
}

export interface BuildNarrationPackageInput {
  transcript: string;
  frames: NarrationFrame[];
  steps: NarrationStep[];
  sourceLabel: string;
  durationMs: number;
  waylandMode: boolean;
  tr?: (text: string, vars?: Record<string, string | number>) => string;
}

const defaultTr = (text: string, vars?: Record<string, string | number>) =>
  vars ? text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`)) : text;

/**
 * Formats the spoken transcript, step list and selected frames into a standard
 * chat message + `PickedAttachment[]` ready for every image-capable agent.
 */
export function buildNarrationPackage(input: BuildNarrationPackageInput): {
  text: string;
  attachments: PickedAttachment[];
} {
  const tr = input.tr ?? defaultTr;
  const clock = formatNarrationClock(input.durationMs);
  const header = input.waylandMode
    ? tr("[Nagranie ekranu i głos · {clock} · {source} · Wayland: bez kliknięć]", {
        clock,
        source: input.sourceLabel || tr("Cały ekran"),
      })
    : tr("[Nagranie ekranu i głos · {clock} · {source}]", {
        clock,
        source: input.sourceLabel || tr("Cały ekran"),
      });

  const parts: string[] = [header];
  const spoken = input.transcript.trim();
  if (spoken) {
    parts.push(`${tr("Wypowiedź:")}\n${spoken}`);
  }

  const imageWord = tr("Obraz");
  const attachments: PickedAttachment[] = [];
  if (input.frames.length > 0) {
    const lines = input.frames.map((frame, i) => {
      const idx = i + 1;
      rememberPreview(frame.path, frame.previewDataUrl);
      attachments.push({
        path: frame.path,
        external: true,
        image: frame.imageBase64,
      });
      const appTag = frame.app ? ` (${frame.app})` : "";
      return `${idx}. [${formatNarrationClock(frame.timestampMs)}] ${frame.actionLabel}${appTag} → [${imageWord} #${idx}]`;
    });
    parts.push(`${tr("Chwile na ekranie ({n}):", { n: input.frames.length })}\n${lines.join("\n")}`);
  } else if (input.steps.length > 0) {
    const lines = input.steps.map((step, i) => {
      const appTag = step.app ? ` (${step.app})` : "";
      return `${i + 1}. [${formatNarrationClock(step.timestampMs)}] ${step.label}${appTag}`;
    });
    parts.push(`${tr("Kroki na ekranie ({n}):", { n: input.steps.length })}\n${lines.join("\n")}`);
  }

  return { text: parts.join("\n\n"), attachments };
}
