// Made-up data for states that the browser preview does not have by itself. No real names: this repository is public.

/** Events of `chat://event`. A scene plays them into a conversation of the preview. */
export const reset = { type: "reset" };
export const asked = (text) => ({ type: "user_message", text });
export const start = { type: "turn_start" };
export const text = (value) => ({ type: "text_delta", text: value });
export const end = (more = {}) => ({ type: "turn_end", sessionId: "demo", interrupted: false, ...more });
export const call = (id, name, input, more = {}) => ({ type: "tool_call", id, name, input: typeof input === "string" ? input : JSON.stringify(input), ...more });
export const result = (id, output = "", more = {}) => ({ type: "tool_result", id, ok: true, output, ...more });
const step = (id, name, input, output, more) => [call(id, name, input), result(id, output, more)];

const change = {
  path: "src/orders/filter.ts", kind: "update", added: 3, removed: 1,
  hunks: [{ old: 12, new: 12, lines: [" export function readFilter(params: URLSearchParams) {", "-  return params.get(\"status\");", "+  const saved = localStorage.getItem(\"filter\");", "+  // The address wins over what was kept.", "+  return params.get(\"status\") ?? saved;", " }"] }],
};
const added = { path: "tests/filter.test.ts", kind: "add", added: 4, removed: 0, hunks: [{ old: 0, new: 1, lines: ["+test(\"the address wins\", () => {", "+  localStorage.setItem(\"filter\", \"new\");", "+  expect(readFilter(new URLSearchParams(\"status=paid\"))).toBe(\"paid\");", "+});"] }] };
const removed = { path: "src/orders/old-filter.ts", kind: "delete", added: 0, removed: 2, hunks: [{ old: 1, new: 0, lines: ["-export const filters = [];", "-export default filters;"] }] };

const question = (questions) => JSON.stringify({ questions });
const markdown = `## Co się zmieniło

Filtr zamówień pamięta ostatni wybór. **Adres ma pierwszeństwo**, a *puste pole* czyści zapis.

1. Odczyt z \`localStorage\`
2. Zapis przy zmianie
   - tylko poprawne wartości
   - bez danych klienta

| Pole | Przed | Po |
| --- | --- | ---: |
| status | brak | zapamiętany |
| data | brak | 7 dni |

\`\`\`ts
export const keep = (value: string) => localStorage.setItem("filter", value);
\`\`\`

> Zapis dotyczy jednej przeglądarki.

Szczegóły: [opis zmiany](https://example.com/filtr) i wzór $a^2 + b^2 = c^2$.

- [x] test odczytu
- [ ] test zapisu`;

/** One entry is one picture: what the owner asked and what came back. */
export const LONG_CONSENT = { type: "permission_request", id: "z9", tool: "Bash", summary: JSON.stringify({ command: Array.from({ length: 18 }, (_, i) => `rm -rf build/bardzo-dlugi-folder-z-plikami-tymczasowymi/orders-${i}`).join(" && \\\n"), run_in_background: true }), cwd: "/Users/adam/Documents/projects/acme-crm", alwaysRule: "Bash(rm -rf:*)" };

export const CHAT_STATES = {
  "sam tekst": [asked("Co robi ten filtr?"), start, text("Filtr zawęża listę zamówień do wybranego statusu."), end()],
  "tekst z formatowaniem": [asked("Opisz zmianę."), start, text(markdown), end()],
  "długie słowo bez spacji": [asked("Podaj adres logu."), start, text(`Log: https://example.com/${"bardzo-dlugi-adres-".repeat(9)}koniec`), end()],
  "myśli": [asked("Dlaczego filtr znika?"), start, { type: "thinking_delta", text: "Zapis może ginąć przy zmianie adresu. Sprawdzę, kto czyści stan." }],
  "kroki w toku": [asked("Popraw filtr."), start, text("Sprawdzam kod."), ...step("r1", "Read", { file_path: "src/orders/filter.ts" }, "export function readFilter() {}"), ...step("g1", "Grep", { pattern: "readFilter" }, "src/orders/list.ts:4"), call("b1", "Bash", { command: "pnpm vitest run tests/filter.test.ts" })],
  "kroki zakończone": [asked("Popraw filtr."), start, ...step("r2", "Read", { file_path: "src/orders/filter.ts" }, "export function readFilter() {}"), ...step("b2", "Bash", { command: "pnpm vitest run" }, "Tests  12 passed (12)", { ms: 4200 }), ...step("w2", "WebSearch", { query: "URLSearchParams get" }, "MDN"), ...step("m2", "mcp__acme-crm__get_task", { id: 7 }, "{}"), text("Testy przechodzą."), end()],
  "krok nieudany": [asked("Uruchom testy."), start, call("b3", "Bash", { command: "pnpm vitest run" }), result("b3", "FAIL tests/filter.test.ts\nExpected: \"paid\"\nReceived: null", { ok: false, ms: 1900 }), text("Jeden test nie przechodzi, sprawdzam dlaczego."), end()],
  "zmiany w plikach": [asked("Popraw filtr."), start, call("e1", "Edit", { file_path: change.path }, { changes: [change] }), result("e1", "", { changes: [change] }), call("e2", "Write", { file_path: added.path }, { changes: [added] }), result("e2", "", { changes: [added] }), call("e3", "Bash", { command: "git rm src/orders/old-filter.ts" }, { changes: [removed] }), result("e3", "", { changes: [removed] }), text("Filtr pamięta wybór."), end()],
  "plan": [asked("Zrób to krok po kroku."), start, { type: "plan", steps: [{ text: "Znaleźć przyczynę", status: "done" }, { text: "Poprawić odczyt", status: "running" }, { text: "Dodać test", status: "pending" }] }, text("Poprawiam odczyt.")],
  "plan skończony": [asked("Zrób to krok po kroku."), start, { type: "plan", steps: [{ text: "Znaleźć przyczynę", status: "done" }, { text: "Poprawić odczyt", status: "done" }] }, text("Oba kroki są zrobione."), end()],
  "pomocnik w toku": [asked("Zleć testy."), start, call("t1", "Task", { description: "Testy filtra" }), { type: "subagent_start", parentToolId: "t1", agent: "Codex · testy" }, call("t1g", "Grep", { pattern: "filter" }, { parent: "t1" }), { type: "subagent_text", parentToolId: "t1", text: "Szukam testów filtra." }],
  "pomocnik skończył": [asked("Zleć testy."), start, call("t2", "Task", { description: "Testy filtra" }), { type: "subagent_start", parentToolId: "t2", agent: "Codex · testy" }, call("t2g", "Grep", { pattern: "filter" }, { parent: "t2" }), result("t2g", "3"), { type: "subagent_end", parentToolId: "t2", agent: "Codex · testy" }, result("t2", "3 testy"), text("Testy są gotowe."), end()],
  "kilku pomocników": [asked("Zleć to kilku naraz."), start, call("h0", "Read", { file_path: "src/orders/filter.ts" }), result("h0", "x"), call("h00", "Read", { file_path: "src/orders/list.tsx" }), result("h00", "x"), ...[["h1", "Explore", "Znajdź wszystkie miejsca z filtrem dat"], ["h2", "Codex · testy", "Uruchom testy listy zamówień razem z filtrem, sortowaniem i numerem strony, także w wąskim oknie"], ["h3", "Tester", "Sprawdź eksport"]].flatMap(([id, agent, task]) => [call(id, "Task", { description: task }), { type: "subagent_start", parentToolId: id, agent }]),
    call("h2b", "Bash", { command: "pnpm vitest run src/orders" }, { parent: "h2" }), { type: "subagent_end", parentToolId: "h1", agent: "Explore" }, result("h1", "Sześć miejsc."), { type: "subagent_end", parentToolId: "h3", agent: "Tester" }, result("h3", "Eksport nie działa.", { ok: false })],
  "zgoda na długie polecenie": [asked("Posprzątaj."), start, text("Usunę stare pliki."), LONG_CONSENT],
  "wiadomość innej sesji": [asked("Uzgodnij to z drugą sesją."), start, { type: "peer_message", from: "Lista zamówień", address: "uds:/tmp/demo.sock", text: "Zmieniam `filter.ts`. Czy mogę scalać?" }, call("p1", "SendMessage", { to: "uds:/tmp/demo.sock", summary: "Zgoda", message: "Tak, **możesz scalać**." }), result("p1", "{\"success\":true}"), text("Uzgodnione."), end()],
  "pytanie z wyborem": [asked("Zapamiętaj filtr."), start, text("Potrzebuję jednej decyzji."), { type: "permission_request", id: "q1", tool: "AskUserQuestion", summary: question([{ question: "Jak długo pamiętać filtr?", header: "Czas", multiSelect: false, options: [{ label: "7 dni (polecane)", description: "Tyle trwa zwykły przegląd listy." }, { label: "Bez końca", description: "Do zmiany w ustawieniach." }] }]) }],
  "pytanie z wieloma odpowiedziami": [asked("Zapamiętaj filtr."), start, { type: "permission_request", id: "q2", tool: "AskUserQuestion", summary: question([{ question: "Które pola pamiętać?", header: "Pola", multiSelect: true, options: [{ label: "Status" }, { label: "Data", description: "Zakres dat z kalendarza." }, { label: "Handlowiec" }] }, { question: "Coś jeszcze?", header: "", multiSelect: false, options: [] }]) }],
  "pytanie o zgodę na publikację": [asked("Wydaj nową wersję."), start, { type: "permission_request", id: "q3", tool: "AskUserQuestion", summary: question([{ question: "Opublikować wersję 1.4.0 na serwerze testowym?", header: "Zgoda", multiSelect: false, options: [{ label: "Opublikuj", description: "Testerzy zobaczą ją od razu." }, { label: "Nie teraz" }] }]) }],
  "zgoda na polecenie": [asked("Uruchom migrację."), start, text("Migracja jest gotowa."), { type: "permission_request", id: "z1", tool: "Bash", summary: "{\"command\":\"pnpm migrate:staging\"}", cwd: "/Users/adam/Documents/projects/acme-crm", alwaysRule: "Bash(pnpm migrate:staging)" }],
  "zgoda na zmianę pliku": [asked("Popraw filtr."), start, { type: "permission_request", id: "z2", tool: "Edit", summary: "{\"file_path\":\"src/orders/filter.ts\"}", alwaysRule: "Edit(src/orders/filter.ts)" }],
  "zgoda zatrzymana hamulcem": [asked("Wyślij gałąź."), start, { type: "permission_request", id: "z3", tool: "Bash", summary: "{\"command\":\"git push origin feat/filter\"}", brake: [{ kind: "publish", what: "git push", target: "adam/acme-crm (feat/filter)" }] }],
  "obrazek w toku": [asked("Zrób ilustrację do koszyka."), start, text("Zamawiam ilustrację."), call("o1", "mcp__desk__make_picture", { description: "A calm cart", shape: "16:9" })],
  "obrazek": [asked("Zrób ilustrację do koszyka."), start, call("o2", "mcp__desk__make_picture", { description: "A calm cart", shape: "16:9" }), result("o2", JSON.stringify({ picture: "koszyk-na-telefonie-1a2b3c", version: 2, name: "Koszyk na telefonie", shape: "16:9", from: "Google (Antigravity)", leftInChat: 4 })), text("Tło jest spokojne, więc zmieści się na nim tytuł."), end()],
  "obrazek nieudany": [asked("Zrób ilustrację do koszyka."), start, call("o3", "mcp__desk__make_picture", { description: "A calm cart", shape: "1:1" }), result("o3", "Nie da się teraz zrobić obrazka: limit Google (Antigravity) jest wykorzystany do 18:40; Codex nie jest zainstalowany.\nNie próbuj ponownie.", { ok: false }), text("Narysuję zamiast tego kartę."), end()],
  "błąd odpowiedzi": [asked("Popraw filtr."), start, text("Zaczynam."), { type: "error", message: "API Error: 500 Internal server error" }, end()],
  "błąd logowania": [asked("Popraw filtr."), start, { type: "error", message: "Invalid API key · Please run /login" }, end()],
  "limit konta": [asked("Popraw filtr."), start, { type: "error", message: "You've hit your usage limit · resets 1:05pm" }, end()],
  "limit subskrypcji: potrzebne kredyty": [asked("Popraw filtr."), start, text("Zaczynam."), { type: "claude_quota", status: "credits_required" }],
  "limit subskrypcji: czeka na odnowienie": [asked("Popraw filtr."), start, text("Zaczynam."), { type: "claude_quota", status: "reset_awaiting_user" }],
  "przerwana": [asked("Popraw filtr."), start, text("Zaczynam od"), end({ interrupted: true })],
  "skracanie kontekstu w toku": [asked("Popraw filtr."), start, text("Zaczynam."), { type: "compaction", state: "running" }],
  "skracanie kontekstu zrobione": [asked("Popraw filtr."), start, text("Zaczynam."), { type: "compaction", state: "done", before: 152_000, after: 18_000 }, text("Wracam do pracy."), { type: "usage", inputTokens: 18_000, outputTokens: 400, contextUsed: 18_000, contextLimit: 200_000 }, end()],
  "skracanie kontekstu nieudane": [asked("Popraw filtr."), start, { type: "compaction", state: "failed" }, end()],
  "pełny kontekst": [asked("Popraw filtr."), start, text("Kontekst jest prawie pełny."), { type: "usage", inputTokens: 190_000, outputTokens: 900, contextUsed: 191_000, contextLimit: 200_000 }, end()],
  "tryb wytrwały": [asked("Dokończ filtr."), start, text("Runda druga."), { type: "persistent", status: { status: "active", objective: "Filtr zamówień pamięta wybór, a testy przechodzą", round: 2, maxRounds: 10, elapsedMinutes: 14, maxMinutes: 120, activity: null, agentsUsed: 1, maxAgents: 4, verifyCommand: "pnpm test" } }],
  "tryb wytrwały skończony": [asked("Dokończ filtr."), start, text("Gotowe."), end(), { type: "persistent", status: { status: "done", objective: "Filtr zamówień pamięta wybór, a testy przechodzą", round: 4, maxRounds: 10, elapsedMinutes: 31, maxMinutes: 120, verifyCommand: "pnpm test", lastVerification: { passed: true, exitCode: 0, output: "12 passed", timedOut: false, error: null } } }],
};

// --- the "done" card ---
const check = (id, status, more = {}) => ({ id, name: id, command: `pnpm ${id}`, source: "package.json", cwd: "/Users/adam/Documents/projects/acme-crm", status, exitCode: status === "passed" ? 0 : status === "failed" ? 1 : null, timedOut: false, durationMs: 8200, output: "", finishedAtMs: 1791966300000, ...more });
const proof = (overall, checks, more = {}) => {
  const place = { projectRoot: "/Users/adam/Documents/projects/acme-crm", cwd: "/Users/adam/Documents/projects/acme-crm" };
  const codeState = { head: "4f1c2ab", dirty: true, fingerprint: "demo", label: "4f1c2ab + zmiany" };
  const discovered = ["test", "typecheck", "lint"].map((id) => ({ id, name: id, command: `pnpm ${id}`, source: "package.json", cwd: place.cwd }));
  return {
    ...place, codeState, discovered, confirmed: discovered.map((d) => ({ ...d, confirmedAtMs: 1791966000000, baseline: {} })), needsConfirmation: false, scriptChanges: {},
    run: checks && { runId: "p1", ...place, codeState, startedAtMs: 1791966240000, finishedAtMs: overall === "running" ? null : 1791966300000, checks },
    stale: overall === "stale", overall, testAudit: { baseRef: "main", warnings: [] }, ...more,
  };
};
export const PROOFS = {
  "przeszło": proof("passed", [check("test", "passed"), check("typecheck", "passed"), check("lint", "passed")]),
  "nie przeszło": proof("failed", [check("test", "failed", { output: "FAIL tests/filter.test.ts\n  Expected: \"paid\"\n  Received: null" }), check("typecheck", "passed"), check("lint", "notRun", { notRunReason: "aborted" })]),
  "w toku": proof("running", [check("test", "running", { finishedAtMs: null, durationMs: 0 }), check("typecheck", "queued", { finishedAtMs: null, durationMs: 0 })]),
  "nieaktualne": proof("stale", [check("test", "passed"), check("typecheck", "passed")]),
  "czeka na potwierdzenie": proof("notRun", null, { needsConfirmation: true, confirmed: [] }),
  "ze zmienionymi testami": proof("passed", [check("test", "passed")], { testAudit: { baseRef: "main", warnings: [{ path: "tests/filter.test.ts", kind: "disabled", detail: "test.skip" }, { path: "tests/old.test.ts", kind: "deleted", detail: "2 testy" }] } }),
};
