import type { HistorySession, PastEvent } from "@desk2/protocol";

/** Session history of the browser preview (no Tauri). */
export function fixtureHistory(root: string, count: boolean): HistorySession[] {
  const now = Date.now();
  const row = (
    id: string, path: string, title: string, last: HistorySession["last"], minutes: number, messages: number, more: Partial<HistorySession> = {},
  ): HistorySession => ({
    id, agent: "claude", account: "claude-default", path, title, last, model: "claude-opus-5-6", branch: "main",
    messages: count ? messages : null, modifiedMs: now - minutes * 60_000, tile: null, ...more,
  });
  const agent = (text: string) => ({ mine: false, text });
  const me = (text: string) => ({ mine: true, text });
  return [
    row("hist-1", `${root}/acme-crm`, "Kolejka webhooków", agent("Webhook zapisuje teraz zamówienie tylko raz: klucz idempotencji jest liczony z numeru zamówienia i czasu z nagłówka. Testy przechodzą."), 6, 24, { tile: "acme-crm-claude-1" }),
    row("hist-2", `${root}/acme-crm-wt-tests`, "Testy filtrów zamówień", me("Dopisz jeszcze przypadek z pustą listą."), 42, 9, { agent: "codex", account: "codex-default", model: "gpt-6.3-astra", branch: "feat/order-filter" }),
    row("hist-3", `${root}/acme-crm`, "Zaokrąglanie kwot na fakturze", agent("Grosz różnicy bierze się z zaokrąglania każdej pozycji osobno. Zaokrąglam teraz dopiero sumę."), 190, 31, { branch: "fix/invoice-rounding" }),
    row("hist-4", "/tmp/desk-chat", "Plan urlopu w sierpniu", agent("Najtaniej wychodzi wyjazd w drugim tygodniu, od wtorku do wtorku."), 320, 6, { model: "claude-sonnet-5-6", branch: null }),
    row("hist-5", `${root}/shop-frontend`, "Koszyk na telefonie", agent("Przycisk „Zamów” zostaje na dole ekranu także z otwartą klawiaturą."), 1500, 18, { branch: "feat/cart" }),
    row("hist-6", `${root}/acme-crm`, "Import kontrahentów z pliku CSV, który przerywa się na polskich znakach i nie mówi, w którym wierszu", me("Jak wznowić przerwany import?"), 2900, 47, { model: "claude-opus-5-5" }),
    row("hist-7", `${root}/planner`, "Kalendarz tygodnia", agent("Dodałem widok tygodnia."), 11_000, 12, { agent: "codex", account: "codex-default", model: "gpt-6.2-sol" }),
  ];
}

export function fixtureTranscript(id: string): PastEvent[] {
  const at = Date.now() - 45 * 60_000;
  const session = fixtureHistory("", true).find((s) => s.id === id);
  if (!session) throw new Error("Nie ma zapisu tej rozmowy.");
  return [
    { at, type: "user_message", text: session.title },
    { at, type: "turn_start" },
    { at: at + 1_000, type: "configuration", model: session.model ?? undefined },
    { at: at + 2_000, type: "text_delta", text: "Sprawdzam, jak to działa teraz." },
    { at: at + 3_000, type: "tool_call", id: "t1", name: "Read", input: JSON.stringify({ file_path: `${session.path}/README.md` }) },
    { at: at + 4_000, type: "tool_result", id: "t1", ok: true, output: "1\t# README" },
    { at: at + 60_000, type: "text_delta", text: session.last && !session.last.mine ? session.last.text : "Gotowe." },
    { at: at + 60_000, type: "turn_end", sessionId: id, interrupted: false },
  ];
}
