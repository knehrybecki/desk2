// The conversation: one picture for every kind of thing that an answer can hold.
import { CHAT_STATES, LONG_CONSENT, PROOFS, asked, end, reset, start, text } from "./data.mjs";
import { click, key, say, type } from "./steps.mjs";

const CHAT = "crm-419";
const TILE = "seschat:acme-crm-claude-1";
const about = { screen: "rozmowa", group: "czat", at: "/rozmowa?notices=none", before: [click("Filtry zamówień")] };
const FIELD = "Treść wiadomości";

const names = Object.keys(CHAT_STATES);
const PARTS = 4;
/** The states are spread over a few scenes, so that the pages share them. */
const chats = Array.from({ length: PARTS }, (_, part) => ({
  id: `czat ${part + 1}`, ...about, weight: 8,
  states: names.filter((_, i) => i % PARTS === part).map((name) => ({ name, steps: [say(CHAT, [reset, ...CHAT_STATES[name]])] })),
}));

/** A menu over the field closes before the next one opens. */
const menus = (list) => list.map(([name, target], i) => ({ name, steps: [...(i ? [key("Escape")] : []), click(target)] }));

export const CHATS = [
  ...chats,
  ...Object.entries(PROOFS).map(([name, view]) => ({
    id: `czat: karta gotowe, ${name}`, ...about, setup: { answers: { proofView: view, proofRun: view } },
    states: [{ name: "w rozmowie", steps: [say(CHAT, [reset, asked("Popraw filtr."), start, text("Filtr pamięta wybór."), end()])] }],
  })),
  { id: "czat: odpowiedź na zgodę", ...about, states: [
    { name: "zezwolono", steps: [say(CHAT, [reset, ...CHAT_STATES["zgoda na polecenie"]]), click("css:.kw-consent .btn-primary")] },
  ] },
  { id: "czat: zgoda na cały plik", ...about, states: [{ name: "zapis", steps: [say(CHAT, [reset, asked("Napisz filtr od nowa."), start, { type: "permission_request", id: "w1", tool: "Write", summary: JSON.stringify({ file_path: "src/filter.ts", content: "export const filter = 1;\n" }), cwd: "/Users/adam/Documents/projects/acme-crm" }])] }] },
  { id: "czat: widok pełny", ...about, storage: { "desk2.chat.view": "full" }, states: ["kroki zakończone", "kilku pomocników", "myśli"].map((name) => ({ name, steps: [say(CHAT, [reset, ...CHAT_STATES[name]])] })) },
  { id: "czat: rozwinięte", ...about, states: [
    { name: "skończone kroki", steps: [say(CHAT, [reset, ...CHAT_STATES["zmiany w plikach"]]), click("css:.kw-trail-head")] },
    { name: "zwinięte wiersze", steps: [click("css:button.kw-item")] },
    { name: "okno pomocnika", steps: [say(CHAT, [reset, ...CHAT_STATES["kilku pomocników"]]), click("css:.kw-branch .kw-row", { nth: 1 })] },
  ] },
  { id: "czat w sesjach: zgoda", screen: "sesje", group: "czat", at: "/sessions?notices=none&view=chat", states: [
    { name: "jeden kafelek", steps: [say(TILE, [reset, ...CHAT_STATES["zgoda na polecenie"]])] },
    { name: "długie polecenie", steps: [say(TILE, [reset, asked("Posprzątaj."), start, LONG_CONSENT])] },
    { name: "niski kafelek", steps: [click("Wróć do siatki")] },
  ] },
  { id: "czat: kolejka", ...about, chain: true, states: [
    { name: "jedna wiadomość czeka", steps: [say(CHAT, [reset, asked("Popraw filtr."), start, text("Pracuję.")]), type(FIELD, "Dodaj też filtr po dacie."), key("Enter")] },
    { name: "dwie wiadomości czekają", steps: [type(FIELD, "A potem uruchom wszystkie testy."), key("Enter")] },
    { name: "rój włączony", steps: [click("css:.composer [aria-label^='Rój'], .composer [aria-label^='Swarm']"), type(FIELD, "Zrób oba ekrany.")] },
    { name: "wiadomość do roju czeka", steps: [key("Enter")] },
  ] },
  { id: "czat: MCP", ...about, setup: { answers: { chatMcpLive: [
    { name: "docs", status: "connected" },
    { name: "calendar", status: "auth" },
    { name: "files", status: "failed", reason: "missing" },
    { name: "preview", status: "pending" },
    { name: "search", status: "disabled" },
  ] } }, states: [
    { name: "stan połączeń w trakcie odpowiedzi", steps: [
      say(CHAT, [reset, asked("Popraw filtr."), start, text("Sprawdzam filtrowanie.")]),
      type(FIELD, "/mcp"), key("Enter"),
    ] },
  ] },
  {
    id: "czat: limity modeli Antigravity", ...about,
    storage: { "desk2.chatCatalog.cache.v3": JSON.stringify({ "all::": {
      fetchedAt: Date.parse("2026-10-14T08:30:00Z"),
      catalog: { programs: { gemini: "agy" }, errors: [], models: [
        { agent: "gemini", program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: [] },
        { agent: "gemini", program: "agy", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", efforts: [] },
      ] },
    } }) },
    setup: { answers: {
      listAgents: [
        { id: "claude", name: "Claude Code", command: "claude", installed: true, builtin: true },
        { id: "gemini", name: "Antigravity", command: "agy", installed: true, builtin: true, acp: true },
      ],
      usage: [{ agent: "agy", windows: [
        { label: "5h", usedPercent: 6, resetsAt: 0, group: "Gemini" },
        { label: "5h", usedPercent: 100, resetsAt: 0, group: "Claude and GPT" },
      ] }],
    } },
    states: [{ name: "Gemini ma dostępny limit", steps: [
      click("css:.model-pick"), click('css:.model-provider-icon[aria-label="Antigravity"]'),
    ] }],
  },
  { id: "czat: pole pisania", ...about, weight: 4, states: [
    { name: "polecenia po ukośniku", steps: [type(FIELD, "/")] },
    { name: "długi tekst", steps: [key("Escape"), type(FIELD, "Pierwsza linia.\n".repeat(14))] },
    ...menus([
      ["menu plusa", "Dodaj plik, załącznik, skill albo narzędzie"], ["uprawnienia", "Uprawnienia"], ["wybór modelu", "css:.model-pick"], ["kontekst", "Kontekst"],
      ["tryb wytrwały", "Tryb wytrwały"], ["widok kroków", "Ile kroków agenta widać"], ["gałąź", "Zmień gałąź"],
    ]),
  ] },
];
