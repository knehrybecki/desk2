// Pure rules for the app-wide gesture engine (no DOM, no MediaPipe).
import type { MessageKey } from "@/i18n";
import { parseCommand } from "./commands";
import type { Point } from "./shared";
import type { Mode } from "./types";

export type CameraStatus = "off" | "starting" | "running" | "denied" | "none" | "error";

/** Głos screen modes by index: 0 "Zwykły Mac", 1 "Nasłuch", 2 "Tryb desk". */
export const UI_MODE = { mac: 0, listen: 1, desk: 2 } as const;

/** getUserMedia failure -> state shown in the camera pill. */
export function classifyCameraError(error: unknown): CameraStatus {
  const name = (error as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return "none";
  return "error";
}

/** Hiding a window is not screen sleep. Native sleep/lock signals pause capture explicitly. */
export const cameraWanted = (uiMode: number, _hidden: boolean, locked = false, sleeping = false): boolean =>
  (uiMode === UI_MODE.listen || uiMode === UI_MODE.desk) && !locked && !sleeping;

export const GLOS_MODE_KEY = "desk2.glos.mode";

type ModeStore = Pick<Storage, "getItem" | "setItem">;

/**
 * The Głos mode the user chose last. Głos opens with the camera off (Zwykły Mac) until the
 * user has picked Nasłuch or Tryb desk, and keeps that choice afterwards.
 */
export function loadGlosMode(store: ModeStore | null | undefined): number {
  try {
    const n = Number(store?.getItem(GLOS_MODE_KEY));
    return n === UI_MODE.listen || n === UI_MODE.desk ? n : UI_MODE.mac;
  } catch {
    return UI_MODE.mac;
  }
}

export function saveGlosMode(store: ModeStore | null | undefined, uiMode: number): void {
  try {
    store?.setItem(GLOS_MODE_KEY, String(uiMode));
  } catch {
    /* storage unavailable: the choice is just not remembered */
  }
}

/** Nasłuch waits for an open palm (engine "asleep"); Tryb desk is the awake engine. */
export const engineMode = (uiMode: number): Mode => (uiMode === UI_MODE.desk ? "desk" : "asleep");

/** Engine mode change -> Głos mode. Fist 1 s (Bezpiecznik) and the wave end control; an open palm wakes Tryb desk. */
export function uiModeAfter(change: Mode, current: number): number {
  if (change === "desk") return UI_MODE.desk;
  if (change === "asleep") return UI_MODE.mac;
  return current;
}

/** The spoken "stop" family (stop, pa pa, śpij ...) ends control like Esc. */
export const isStopPhrase = (text: string): boolean => parseCommand(text, false).type === "sleep";

export function cameraPill(status: CameraStatus, preview: boolean): { key: MessageKey; dot: "emerald" | "amber" | "rose" | "" } {
  switch (status) {
    case "running":
      return { key: preview ? "glos.camPreviewOn" : "glos.camChip", dot: "emerald" };
    case "starting":
      return { key: "glos.camStarting", dot: "amber" };
    case "denied":
      return { key: "glos.camDenied", dot: "rose" };
    case "none":
      return { key: "glos.camNone", dot: "rose" };
    case "error":
      return { key: "glos.camError", dot: "rose" };
    default:
      return { key: "glos.camOff", dot: "" };
  }
}

/** Hand bones as index pairs of the 21 MediaPipe landmarks. */
export const HAND_BONES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/** Line segments (pixels) of one hand skeleton; empty when the landmark set is incomplete. */
export function handSegments(landmarks: readonly Point[], width: number, height: number): [Point, Point][] {
  if (landmarks.length < 21) return [];
  return HAND_BONES.map(([a, b]) => [
    { x: landmarks[a].x * width, y: landmarks[a].y * height },
    { x: landmarks[b].x * width, y: landmarks[b].y * height },
  ]);
}

/** Why a fetched file is not a MediaPipe .task model (a zip archive), or null when it looks fine. */
export function modelProblem(res: { ok: boolean; status: number; contentType: string | null }, head: Uint8Array): string | null {
  if (!res.ok) return "HTTP " + res.status;
  // Google's models carry two zero bytes of padding before the zip header.
  const start = head.findIndex((byte) => byte !== 0);
  if (start >= 0 && [0x50, 0x4b, 0x03, 0x04].every((byte, i) => head[start + i] === byte)) return null;
  // The label only explains a bad body: the built app calls every file with an unknown extension, also .task, HTML.
  return (res.contentType ?? "").toLowerCase().includes("text/html")
    ? "odpowiedź HTML zamiast modelu"
    : "to nie jest plik modelu (brak nagłówka zip)";
}
