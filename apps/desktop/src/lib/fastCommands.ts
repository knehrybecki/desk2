// OpenSky-style 0 ms deterministic Polish command parser (zero LLM round-trip)
// + parser for `[AKCJA: ...]` directives returned by any Planner (Local 2B, Claude, Codex, Antigravity).

export type FastDesktopCommand =
  | { kind: "stop" }
  | { kind: "open_app"; app: string }
  | { kind: "click"; target: string }
  | { kind: "type"; text: string; target?: string };

const CLEAN_END = /[.!?,;:]+$/u;

export function parseFastPolishCommand(raw: string): FastDesktopCommand | null {
  const trimmed = raw.trim().replace(/\s+/gu, " ");
  if (!trimmed || trimmed.length > 140) return null;
  const clean = trimmed.replace(CLEAN_END, "").trim();
  const lower = clean.toLocaleLowerCase("pl");

  if (["stop", "anuluj", "przerwij", "cisza", "zamknij"].includes(lower)) {
    return { kind: "stop" };
  }

  // "otwórz Safari", "uruchom Terminal", "odpal Spotify"
  const openMatch = /^(?:otwórz|otworz|uruchom|odpal|włącz|wlacz)\s+(?:aplikacj[ęe]\s+|apk[ęe]\s+)?(.+)$/iu.exec(clean);
  if (openMatch) {
    const app = openMatch[1].trim().replace(CLEAN_END, "").trim();
    // Skip complex multi-word questions ("otwórz i sprawdź co tam jest") — let Planner handle those.
    if (app && app.split(/\s+/u).length <= 3 && !/\b(?:i|oraz|żeby|zeby|bo|gdzie|jak)\b/iu.test(app)) {
      return { kind: "open_app", app };
    }
  }

  // "kliknij Wyślij", "naciśnij przycisk Zapisz", "wciśnij Zaloguj"
  const clickMatch = /^(?:kliknij|naciśnij|nacisnij|wciśnij|wcisnij|wybierz)\s+(?:na\s+)?(?:przycisk\s+|ikon[ęe]\s+|link\s+|pole\s+|zakładk[ęe]\s+|zakladke\s+)?(.+)$/iu.exec(clean);
  if (clickMatch) {
    const target = clickMatch[1].trim().replace(/^["„']|["”']$/gu, "").trim();
    if (target && target.length <= 60) {
      return { kind: "click", target };
    }
  }

  // "wpisz <tekst> w <pole>" or "wpisz <tekst>"
  const typeInMatch = /^(?:wpisz|napisz)\s+(.+?)\s+(?:w\s+pol[eu]|w|do)\s+(.+)$/iu.exec(clean);
  if (typeInMatch) {
    const text = typeInMatch[1].trim().replace(/^["„']|["”']$/gu, "");
    const target = typeInMatch[2].trim().replace(/^["„']|["”']$/gu, "");
    if (text && target) return { kind: "type", text, target };
  }
  const typeMatch = /^(?:wpisz|napisz)\s+["„']?([^"”']+)["”']?$/iu.exec(clean);
  if (typeMatch) {
    const text = typeMatch[1].trim();
    if (text) return { kind: "type", text };
  }

  return null;
}

export interface ParsedPlannerAction {
  action: "open_app" | "click" | "type";
  app?: string;
  target?: string;
  text?: string;
}

/** Extracts `[AKCJA: click/type/open_app {...}]` lines from any agent's text reply. */
export function extractPlannerActions(raw: string): { cleanText: string; actions: ParsedPlannerAction[] } {
  const actions: ParsedPlannerAction[] = [];
  const kept: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const m = /^\[AKCJA:\s*(\w+)\s+(\{.*\})\]$/u.exec(trimmed);
    if (m) {
      const tool = m[1];
      try {
        const args = JSON.parse(m[2]) as Record<string, unknown>;
        if (tool === "open_app" && typeof args.app === "string" && args.app.trim()) {
          actions.push({ action: "open_app", app: args.app.trim() });
          continue;
        }
        if (tool === "click" && typeof args.target === "string" && args.target.trim()) {
          actions.push({ action: "click", target: args.target.trim() });
          continue;
        }
        if (tool === "type" && typeof args.text === "string") {
          actions.push({
            action: "type",
            target: typeof args.target === "string" ? args.target.trim() : undefined,
            text: args.text,
          });
          continue;
        }
      } catch { /* keep line as plain text if malformed JSON */ }
    }
    kept.push(line);
  }
  return { cleanText: kept.join("\n").trim(), actions };
}
