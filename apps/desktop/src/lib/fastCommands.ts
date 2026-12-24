// OpenSky-style 0 ms deterministic Polish command parser (zero LLM round-trip).
import { type LiveAction, type LiveScreen, toPicturePoint, validKeyCombo, validateAction } from "./screenLive";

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
  // Not "włącz": "włącz tryb ciemny" is not the name of an application.
  const openMatch = /^(?:otwórz|otworz|uruchom|odpal)\s+(?:aplikacj[ęe]\s+|apk[ęe]\s+)?(.+)$/iu.exec(clean);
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

/**
 * A plain command as the one action it means; null when it takes an agent. `locate` finds the named control on the
 * desktop. Only what is certain is done here: a wrong guess would be a click in the wrong place.
 */
export async function quickAction(
  text: string,
  shot: LiveScreen,
  locate: (target: string) => Promise<{ x: number; y: number; label: string } | null>,
): Promise<LiveAction | null> {
  const command = parseFastPolishCommand(text);
  let raw: object | null = null;
  if (command?.kind === "open_app") raw = { type: "open", app: command.app };
  // "Napisz do Anny, że…" asks for a message; only "wpisz" is a dictation.
  else if (command?.kind === "type" && !command.target && /^wpisz\s/iu.test(text.trim())) raw = { type: "type", text: command.text };
  else if (command?.kind === "click" && !validKeyCombo(command.target)) {
    const found = await locate(command.target);
    if (found) raw = { type: "click", ...toPicturePoint(found, shot), why: found.label };
  }
  const action = raw && validateAction(raw, shot);
  return typeof action === "string" ? null : action;
}
