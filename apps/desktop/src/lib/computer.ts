import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./api";

export type ComputerAction =
  | { action: "observe"; app: string; screenshot?: boolean }
  | { action: "open"; app: string }
  | { action: "click"; observation: string; element: string }
  | { action: "doubleClick"; observation: string; element: string }
  | { action: "rightClick"; observation: string; element: string }
  | { action: "type"; observation: string; element: string; text: string }
  | { action: "key"; observation: string; element: string; key: string }
  | { action: "scroll"; observation: string; element: string; direction: "up" | "down" | "left" | "right" }
  | { action: "focus"; observation: string; element: string };
export interface ComputerPending { id: string; caller: string; app: string; details: string; canRemember: boolean }
export interface ComputerStatus { enabled: boolean; paused: boolean; active: boolean; pending: ComputerPending[]; guardError?: string }
export interface ComputerPermissions { supported: boolean; accessibility: boolean; screenRecording: boolean }
export type ComputerUndoStepKind = "type" | "toggle" | "switchTabOrWindow" | "scroll" | "saveFile" | "key" | "click" | "brake";
export type ComputerUndoStepState = "done" | "undone" | "failed" | "brake" | "locked";
export interface ComputerUndoStep {
  id: string;
  sessionId: string;
  kind: ComputerUndoStepKind;
  title: string;
  appLabel: string;
  oldPreview?: string;
  newPreview?: string;
  reversible: boolean;
  brakeKind?: string;
  state: ComputerUndoStepState;
  timestampMs: number;
  errorReason?: string;
}
export interface ComputerUndoResult {
  verified: boolean;
  undoneCount: number;
  stoppedAtBrake: boolean;
  failedStepId?: string;
  message: string;
  steps: ComputerUndoStep[];
}
export type ComputerGesture = "pointer" | "keyboard";
export const idleComputer: ComputerStatus = { enabled: false, paused: false, active: false, pending: [] };

/** A renderer event classifies the gesture, but Rust must have witnessed a
 * matching native gesture for the current request in the focused main window. */
export function computerGesture(event: Pick<MouseEvent, "isTrusted" | "detail">): ComputerGesture | null {
  return event.isTrusted ? event.detail === 0 ? "keyboard" : "pointer" : null;
}

export const computer = {
  status: () => isTauriRuntime() ? invoke<ComputerStatus>("computer_status") : Promise.resolve(idleComputer),
  permissions: () => isTauriRuntime() ? invoke<ComputerPermissions>("computer_permissions") : Promise.resolve({ supported: false, accessibility: false, screenRecording: false }),
  subscribe: (f: (s: ComputerStatus) => void) => isTauriRuntime() ? listen<ComputerStatus>("computer://status", e => f(e.payload)) : Promise.resolve(() => {}),
  answer: (id: string, allow: boolean, remember: boolean, gesture: ComputerGesture) => invoke<void>("computer_answer", { id, allow, remember, gesture }),
  pause: () => invoke<void>("computer_pause"),
  resume: (gesture: ComputerGesture) => invoke<void>("computer_resume", { gesture }),
  request: (action: ComputerAction) => invoke<unknown>("computer_request", { action }),
  settings: (pane: "accessibility" | "screenRecording" | "inputMonitoring") => invoke<void>("computer_permission_settings", { pane }),
  undoList: (sessionId?: string) => isTauriRuntime() ? invoke<ComputerUndoStep[]>("computer_undo_list", { sessionId }) : Promise.resolve([]),
  subscribeUndo: (f: (steps: ComputerUndoStep[]) => void) => isTauriRuntime() ? listen<ComputerUndoStep[]>("computer://undo", e => f(e.payload)) : Promise.resolve(() => {}),
  undoStep: (stepId: string, sessionId?: string) => invoke<ComputerUndoResult>("computer_undo_step", { stepId, sessionId }),
  undoTo: (stepId: string, sessionId?: string) => invoke<ComputerUndoResult>("computer_undo_to", { stepId, sessionId }),
  undoAll: (sessionId?: string) => invoke<ComputerUndoResult>("computer_undo_all", { sessionId }),
};

/** A wake phrase starts no input injection. Even an unambiguous app request goes
 * through the same Rust target and human approval boundary as MCP. */
export function computerVoiceAction(text: string): ComputerAction | null {
  const known = /^(?:hej\s+desk[, ]+)?otwórz\s+(safari|notatki|kalkulator|textedit)[.!]?$/i.exec(text.trim());
  const apps: Record<string, string> = { safari: "com.apple.Safari", notatki: "com.apple.Notes", kalkulator: "com.apple.calculator", textedit: "com.apple.TextEdit" };
  if (known) return { action: "open", app: apps[known[1].toLowerCase()] };
  const m = /^(?:hej\s+desk[, ]+)?otwórz\s+aplikację\s+([a-z0-9][a-z0-9.-]+\.[a-z0-9.-]+)[.!]?$/i.exec(text.trim());
  return m ? { action: "open", app: m[1].replace(/\.$/, "") } : null;
}

export interface ComputerObservation { observation: string; elements: { id: string; title: string; role: string }[] }
/** Local voice grammar never interprets text read from the screen as a command.
 * Every request still requires the Rust consent boundary. */
export class ComputerVoice {
  private app: string | null = null;
  private busy = false;
  constructor(private request: (action: ComputerAction) => Promise<unknown>) {}
  accepts(text: string): boolean {
    return /^hej\s+desk[, ]+/i.test(text.trim()) && (computerVoiceAction(text) !== null || /^(kliknij|wpisz|przewiń)(?:\s|$)/i.test(text.trim().replace(/^hej\s+desk[, ]+/i, "")));
  }
  async run(text: string): Promise<void> {
    if (!this.accepts(text)) return;
    if (this.busy) throw new Error("Najpierw zakończ poprzednią czynność sterowania.");
    this.busy = true;
    try {
      const open = computerVoiceAction(text);
      if (open?.action === "open") { await this.request(open); this.app = open.app; return; }
      if (!this.app) throw new Error("Najpierw powiedz: hej desk, otwórz Safari, Notatki, Kalkulator lub aplikację z jej identyfikatorem.");
      const command = text.trim().replace(/^hej\s+desk[, ]+/i, "");
      const snapshot = await this.request({ action: "observe", app: this.app }) as ComputerObservation;
      const click = /^kliknij\s+(.+)$/i.exec(command);
      const type = /^wpisz\s+(.+?)\s+w polu\s+(.+)$/i.exec(command);
      const scroll = /^przewiń\s+(w dół|w górę|w lewo|w prawo)$/i.exec(command);
      const title = click?.[1] ?? type?.[2];
      const matching = scroll
        ? (snapshot.elements.filter(e => e.role === "AXWebArea").length === 1
            ? snapshot.elements.filter(e => e.role === "AXWebArea")
            : snapshot.elements.filter(e => e.role === "AXScrollArea"))
        : snapshot.elements.filter(e => e.title.toLocaleLowerCase("pl") === title?.toLocaleLowerCase("pl"));
      if (matching.length !== 1) throw new Error("Nie ma jednego pasującego elementu. Podaj dokładną nazwę przycisku lub pola.");
      const ref = { observation: snapshot.observation, element: matching[0].id };
      if (click) await this.request({ action: "click", ...ref });
      else if (type) await this.request({ action: "type", ...ref, text: type[1] });
      else if (scroll) await this.request({ action: "scroll", ...ref, direction: ({ "w dół": "down", "w górę": "up", "w lewo": "left", "w prawo": "right" } as const)[scroll[1].toLowerCase() as "w dół"] });
      else throw new Error("Powiedz: kliknij nazwa, wpisz tekst w polu nazwa albo przewiń w dół.");
    } finally { this.busy = false; }
  }
}
