// Every screen of `SCREEN_ROUTE` (src/lib/nav.ts) with its tabs and with nothing in it.
// `scenes.test.mjs` fails when a screen of the application is missing here.
import { clear, click, create, key, say, type } from "./steps.mjs";

const QUIET = "?notices=none";
const one = (name) => [{ name }];
/** A tab is opened by its name, so the first picture of a tab that is gone says so. */
const tabs = (id, screen, at, list, { noFirst, ...more } = {}) => ({
  id, screen, at: `${at}${QUIET}`, tall: true, weight: list.length, ...more,
  states: [...(noFirst ? [] : one("główny")), ...list.map(([name, ...clicks]) => ({ name, steps: clicks.map((c) => click(c)) }))],
});
const empty = (id, screen, at, answers, { chats, ...more } = {}) => ({ id, screen, at: `${at}${QUIET}`, tall: true, setup: { answers, ...(chats === false && { chats }) }, states: one("pusty"), ...more });

/** The history of a repository with so many branches that a line for each of them would take the whole list. */
const MANY_BRANCHES = Array.from({ length: 70 }, (_, i) => ({
  parents: ["f".repeat(40)], refs: i ? `origin/feature/${i}` : "HEAD -> dev, origin/dev",
  commit: {
    hash: `${i}`.padStart(40, "a"), shortHash: `${i}`.padStart(8, "a"), authorName: "Adam Kowalski", authorEmail: "adam@example.com",
    date: "2026-01-10T10:00:00+01:00", subject: `fix(orders): filters of the list keep their place, part ${i + 1}`, body: "",
  },
}));

const NO_SESSIONS ={ listSessions: [], listProjects: [], sessionHistory: [], sessionHistoryListing: { sessions: [], botSessions: [] } };
/** Conversations held by voice: a live session, a held-Fn question and two calls known from their transcripts. */
const NOW = Date.parse("2026-10-14T08:30:00Z");
const voiceCall = (id, title, minutes, last) => ({ id, agent: "claude", account: "claude-default", path: "/tmp/desk-chat", title, last: { mine: false, text: last }, model: "claude-sonnet-5-6", branch: null, messages: null, modifiedMs: NOW - minutes * 60_000, tile: null, voice: true });
const CALLS = [
  voiceCall("call-1", "Przełącz na sesję z koszykiem i powiedz, co jeszcze zostało do zrobienia przed wydaniem", 95, "W koszyku zostały dwa testy i opis zmian."),
  voiceCall("call-2", "Rozmawiamy wyłącznie po polsku, od pierwszego słowa, także wtedy, gdy powiem coś krótkiego albo niewyraźnego. Na to ni…", 1600, "OK"),
];
const VOICE_CHATS = [
  { id: "voice-live", cwd: "/tmp/desk-chat", projectPath: null, projectName: "", modelIdx: 1, perm: "read", title: "Ekran na żywo", screen: true },
  { id: "voice-fn", cwd: "/tmp/desk-chat", projectPath: null, projectName: "", modelIdx: 0, perm: "read", title: "Co oznacza ten komunikat w Dockerze?", voice: true },
];
const answered = (text, sessionId) => [{ type: "turn_start" }, { type: "text_delta", text }, { type: "turn_end", sessionId, interrupted: false }];
const LIVE_SAID = [
  { type: "user_message", text: "Zegar komputera: środa.\n\nUżytkownik: Otwórz Pocztę i pokaż wiadomości od księgowości" },
  ...answered('{"actions":[{"type":"open","app":"Mail","why":"poczta"},{"type":"type","on":"Szukaj","text":"księgowość"},{"type":"key","key":"return","why":"szukaj"}],"done":true,"say":"Widać trzy wiadomości od księgowości, najnowsza jest z dziś."}', "s-live"),
  { type: "user_message", text: "Użytkownik: Otwórz tę z dziś" },
  ...answered('{"actions":[{"type":"click","on":"Faktury za październik"}],"done":true,"say":"Otwarta."}', "s-live"),
];
const FN_SAID = [{ type: "user_message", text: "Co oznacza ten komunikat w Dockerze?" }, ...answered("Port `5432` jest już zajęty przez inną bazę.\n\n- Zatrzymaj tamten kontener albo\n- zmień port w `compose.yml`.", "s-fn")];
const CALL_SAID = [
  "Rozmawiamy wyłącznie po polsku, od pierwszego słowa, także wtedy, gdy powiem coś krótkiego albo niewyraźnego.", "OK",
  "Przełącz na sesję z koszykiem i powiedz, co jeszcze zostało do zrobienia przed wydaniem", "W koszyku zostały **dwa testy** i opis zmian. Mam je zlecić?", "Tak, zleć testy", "Zlecone.",
].flatMap((text, i) => {
  const at = NOW - 95 * 60_000 + i * 20_000;
  return i % 2 ? [{ at, type: "turn_start" }, { at, type: "text_delta", text }, { at, type: "turn_end", sessionId: "call-1", interrupted: false }] : [{ at, type: "user_message", text }];
});
const crmLink = (id, more) => ({ id: `${id}::global`, name: id, kind: "claude", project: null, program: false, place: `${id}.example.com`, key: false, claude: true, on: [], conflicts: [], cannot: [], onlyClaude: false, ...more });
/** One agent with a damaged file, one that lacks only a connection with a key, and one that cannot have a connection. */
const SKILLS_TROUBLE = {
  agents: ["codex", "agy", "mistral-vibe", "grok"], missing: [], connectors: [], plugins: [], keep: true, keys: false, asked: true, deed: null, trouble: [{ agent: "mistral-vibe", why: "Vibe: Desk nie może tu nic zapisać ani usunąć: /Users/adam/.vibe/config.toml. Sprawdź prawa zapisu i wolne miejsce na dysku." }], waiting: [], undo: { id: 1, names: ["kalendarz"] },
  damaged: [{ agent: "agy", why: "Antigravity: plik ustawień jest uszkodzony. Desk go nie ruszył, żeby niczego nie stracić: /Users/adam/.gemini/config/mcp_config.json.", file: "/Users/adam/.gemini/config/mcp_config.json" }],
  skills: [{ id: "skill::faktury", name: "faktury", about: "Odczytuje kwoty z faktur", path: "~/.claude/skills/faktury/SKILL.md", scripts: false, kind: "claude", project: null, claude: true, on: ["mistral-vibe", "grok"], locked: ["agy"], content: null }],
  links: [crmLink("company-crm", { key: true, on: ["grok"] }), crmLink("magazyn", { on: ["grok"], cannot: [{ agent: "mistral-vibe", why: "Ten agent nie obsługuje takiego połączenia." }] })],
};
/** After the consent: everybody has the same, and Desk says what it did last. */
const SKILLS_SAME = {
  ...SKILLS_TROUBLE, keys: true, damaged: [], trouble: [], undo: null, waiting: [],
  deed: { id: 4, at: 1789000000, token: "done 4", given: ["kalendarz", "faktury"], changed: ["company-crm"], gone: ["stary-serwer"], undo: true },
  skills: SKILLS_TROUBLE.skills.map((s) => ({ ...s, on: SKILLS_TROUBLE.agents, locked: [] })),
  links: [crmLink("company-crm", { key: true, on: SKILLS_TROUBLE.agents }), crmLink("kalendarz", { on: SKILLS_TROUBLE.agents })],
};
const SKILLS_NO_KEYS = { ...SKILLS_SAME, keys: false, waiting: ["bank::global"], links: [...SKILLS_SAME.links, crmLink("bank", { key: true, on: ["grok"] })] };
const SKILLS_ASK = { ask: { agents: ["codex", "agy", "mistral-vibe"], skills: 5, links: 3, keys: true }, done: [], trouble: [], held: [] };
const OPTIONS = ["Wysuwane okno", "Skróty", "Agenci", "Czat i głos", "Przeglądarka i komputer", "Orkiestracja", "Projekty", "Powiadomienia", "Temperatura i kawa", "Płynna praca", "Aktualizacje", "Pierwsze kroki", "Prywatność i dane"];
const half = Math.ceil(OPTIONS.length / 2);
const byName = (names, where = "") => names.map((n) => [n, where + n]);

/** Many sessions with long names; five of them wait, one in a folded project, one under the session that gave it work. */
const ROOT = "/Users/adam/Documents/projects";
const NAMES = ["Filtr zamówień pamięta wybór razem z sortowaniem i numerem strony", "Import cennika", "Przeniesienie płatności na nową wersję biblioteki bez przerwy w sprzedaży", "Testy koszyka", "Bardzodługanazwabezżadnejspacjiktóramusisięgdzieśuciąć", "Faktury PDF", "Nowy ekran logowania", "Porządki w stylach"];
const MANY = Array.from({ length: 24 }, (_, i) => ({
  slug: `many-${i}`, path: `${ROOT}/${["acme-crm", "desk_2.0", "shop-frontend"][Math.floor(i / 8)]}`, agent: ["claude", "codex", "claude", "opencode"][i % 4], instance: i, view: "term", title: NAMES[i % 8],
  ...(i > 0 && i < 4 && { parent: `many-${i - 1}` }),
}));
const WAITING = { "many-2": ["Który cennik ma być domyślny?", 1500], "many-4": ["Zezwolić na polecenie: pnpm migrate:staging", 660], "many-9": [null, 240], "many-13": ["Usunąć nieużywane pliki?", 90], "many-17": ["Czy opublikować wersję testową?", 7300] };
const manyStates = MANY.map((s, i) => ({ slug: s.slug, state: WAITING[s.slug] ? "waiting" : i % 3 ? "idle" : "working", message: WAITING[s.slug]?.[0] ?? null, ago: WAITING[s.slug]?.[1] ?? 60 * (i + 1) }));

/** Mockups of several projects, one with a long name and one of loose conversations; the shown project has nothing that waits. */
const mockup = (id, name, project, verdict) => {
  const decision = verdict ? { verdict, note: verdict === "changes" ? "Większy odstęp nad przyciskiem." : "", atMs: 1766400000000 } : null;
  const version = { n: 1, atMs: 1766390000000, author: { agent: "claude", session: "s", tile: null, via: "tool" }, size: 1200, sha: id, note: "", restoredFrom: null, masked: false, decision };
  return { id, name, kind: "mockup", format: "html", project: project && `${ROOT}/${project}`, projectName: project, createdMs: version.atMs, updatedMs: version.atMs, version: 1, state: verdict ?? "review", telling: null, decision, versions: [version] };
};
const MOCKUPS = [
  mockup("m1", "Lista zamówień", "acme-crm", "accepted"), mockup("m2", "Karta klienta", "acme-crm", "changes"), mockup("m3", "Koszyk na telefonie", "shop-frontend"), mockup("m4", "Płatność", "shop-frontend"),
  mockup("m5", "Start", "desk_2.0", "accepted"), mockup("m6", "Kalendarz", "planner"), mockup("m7", "Paleta kolorów", "", null), mockup("m8", "Etykiety", "magazyn-i-wysylki-z-bardzo-dluga-nazwa-projektu", "accepted"),
];

export const SCREENS = [
  { id: "start", screen: "start", tall: true, at: `/${QUIET}`, states: one("główny") },
  { id: "start: czekają pytania", screen: "start", tall: true, at: "/?notices=all", states: one("główny") },
  { id: "start: cisza do rana", screen: "start", tall: true, at: "/?notices=ask&evening=on", states: one("główny") },
  { id: "start: rano", screen: "start", tall: true, at: "/?notices=morning&evening=morning", states: one("główny") },
  empty("start: bez danych", "start", "/", { ...NO_SESSIONS, automationsList: [], accountsList: [] }),

  { id: "sesje", screen: "sesje", at: `/sessions${QUIET}`, weight: 3, states: [{ name: "terminal albo czat" }, { name: "siatka", steps: [click("Wróć do siatki")] }] },
  { id: "sesje: czat", screen: "sesje", at: `/sessions${QUIET}&view=chat`, states: one("główny") },
  { id: "sesje: karty powiadomień", screen: "sesje", at: "/sessions?notices=all", states: one("główny") },
  { id: "sesje: dużo sesji", screen: "sesje", at: `/sessions${QUIET}`, weight: 4, chain: true, setup: { boot: { sessions: MANY, states: manyStates, layout: { slept: [], hiddenSessionSlugs: [], titles: {} } } }, states: [
    { name: "pięć czeka" },
    { name: "wszyscy, którzy czekają", steps: [click("css:.kw-rest")] },
    { name: "projekt zwinięty", steps: [click("css:.se-project", { nth: 2 })] },
    { name: "otwarta sesja z listy", steps: [click("css:.kw-waiting .kw-row")] },
    { name: "lista ukryta", steps: [click("Ukryj drzewo pracy")] },
    { name: "lista znowu widoczna", steps: [click("css:.se-open-tree")] },
  ] },
  { id: "sesje: Windows", screen: "sesje", at: `/sessions${QUIET}`, weight: 5, chain: true, setup: { platform: "Win32", boot: { sessions: MANY, states: manyStates, layout: { slept: [], hiddenSessionSlugs: [], titles: {} } } }, states: [
    { name: "karty i drzewo" },
    { name: "menu widoku", steps: [click("Widok sesji")] },
    { name: "siatka", steps: [key("Escape"), click("Wróć do siatki")] },
    { name: "sesje jako karty w kafelku", steps: [click("Karty")] },
  ] },
  { id: "sesje: Windows, zwykłe nazwy", screen: "sesje", at: `/sessions${QUIET}`, setup: { platform: "Win32" }, states: one("główny") },
  empty("sesje: bez sesji", "sesje", "/sessions", NO_SESSIONS, { tall: false }),

  { id: "rozmowa", screen: "rozmowa", at: `/rozmowa${QUIET}`, weight: 2, states: [
    { name: "bez otwartej rozmowy" },
    { name: "rozmowa z krokami i zgodą", steps: [click("Kolejka webhooków")] },
    { name: "krótka rozmowa", steps: [click("Filtry zamówień")] },
  ] },
  empty("rozmowa: bez rozmów", "rozmowa", "/rozmowa", { recentConversations: [], ...NO_SESSIONS }, { tall: false, chats: false }),

  tabs("makiety", "makiety", "/makiety", [["do oceny", "Do oceny"], ["do poprawy", "Do poprawy"], ["zaakceptowane", "Zaakceptowane"], ["anulowane", "Anulowane"]]),
  { id: "makiety: jedna makieta", screen: "makiety", at: `/makiety${QUIET}`, states: [{ name: "podgląd", steps: [click("css:.mk-card")] }] },
  { id: "makiety: kilka projektów", screen: "makiety", at: `/makiety${QUIET}`, setup: { answers: { artifactList: MOCKUPS } }, states: [
    { name: "projekt sesji" },
    { name: "inny projekt", steps: [click("css:.mk-projects button:nth-of-type(5)")] },
    { name: "czeka gdzie indziej", steps: [click("css:.mk-elsewhere")] },
  ] },
  empty("makiety: bez makiet", "makiety", "/makiety", { artifactList: [] }),

  tabs("boty", "boty", "/bots", [
    ["rutyny", "css:[role=tab]:nth-of-type(2)"], ["pamięć", "css:[role=tab]:nth-of-type(3)"], ["logi", "css:[role=tab]:nth-of-type(4)"],
    ["drugi bot", "Bot przeglądu PR"], ["kanał zespołu", "Kanał zespołu"], ["nowy bot", "Nowy bot"],
  ], { tall: false }),
  empty("boty: bez botów", "boty", "/bots", { automationsList: [], automationsRuns: [] }, { tall: false }),

  tabs("pliki", "pliki", "/pliki", [["folder", "src"], ["plik", "README.md"]], { tall: false }),
  empty("pliki: bez projektów", "pliki", "/pliki", NO_SESSIONS, { tall: false }),

  tabs("przeglądarka", "przegladarka", "/browser", [["widok", "Widok przeglądarki"]], { tall: false }),

  tabs("workflow", "workflow", "/workflow", [["pytania", "Pytania"], ["przekazania", "Przekazania"], ["krok czeka", "03"]], { tall: false }),
  empty("workflow: bez workflow", "workflow", "/workflow", { flowList: [], flowRuns: [], workflowList: [] }, { tall: false }),

  tabs("przegląd", "przeglad", "/przeglad", [["historia", "Historia"], ["actions", "Actions"], ["zmiany w stage", "Zmiany", "W stage"], ["pull request", "PR #219"], ["nowy pull request", "Nowy PR"]], { tall: false }),
  { id: "przegląd: historia wielu gałęzi", screen: "przeglad", at: `/przeglad${QUIET}`, setup: { answers: { reviewGraph: MANY_BRANCHES } }, states: [{ name: "historia", steps: [click("Historia")] }] },
  empty("przegląd: bez zmian","przeglad", "/przeglad", { reviewStatus: { branch: "main", base: "main", files: [], ahead: 0, behind: 0 }, reviewDiff: [], reviewListPrs: [], reviewListCommits: [] }, { tall: false }),

  tabs("automatyzacje", "automaty", "/automations", [["kanały", "Kanały automatyzacji"], ["dziennik MCP", "Dziennik akcji MCP"], ["historia jednej", "Historia i opcje"]]),
  empty("automatyzacje: bez automatyzacji", "automaty", "/automations", { automationsList: [], mcpActionLog: [], automationsRuns: [] }),

  tabs("głos: gesty", "glos", "/glos", byName(["Okna i aplikacje", "Pozy dłoni", "Wzrok i usta", "Pisanie w powietrzu", "Kawa i blokada"])),
  tabs("głos", "glos", "/glos", [["głos", "Głos"], ["agent dzwoni", "Agent dzwoni do Ciebie"], ["na żywo", "Na żywo"], ["transkrypcja", "Transkrypcja"], ["tryb nasłuch", "Nasłuch"], ["tryb desk", "Tryb desk"]], { noFirst: true }),

  { id: "głos: rozmowy głosowe", screen: "glos", at: `/glos${QUIET}`, weight: 6, chain: true, setup: { answers: { sessionHistoryListing: { sessions: CALLS, botSessions: [] }, sessionTranscript: CALL_SAID } }, states: [
    { name: "lista", steps: [create(VOICE_CHATS), say("voice-live", LIVE_SAID), say("voice-fn", FN_SAID), click("Rozmowy głosowe")] },
    { name: "ekran na żywo", steps: [click("css:.vt .conv-main", { nth: 1 })] },
    { name: "rozmowa z Claude", steps: [click("css:.vt .conv-main", { nth: 2 })] },
    { name: "pytanie z Fn", steps: [click("css:.vt .conv-main", { nth: 0 })] },
    { name: "po usunięciu", steps: [click("css:.vt-head .t-rose")] },
    { name: "nic nie pasuje", steps: [type("css:.vt-find input", "xyz")] },
  ] },
  { id: "głos: bez rozmów głosowych", screen: "glos", at: `/glos${QUIET}`, states: [{ name: "pusto", steps: [click("Rozmowy głosowe")] }] },

  tabs("skille", "skille", "/skills", [["treść skilla", "css:.sk-name"], ["podgląd", "Zamknij", "Daj innym to samo co Claude"], ["połączenia", "Anuluj", "Połączenia (MCP)"]]),
  { id: "skille: kłopoty", screen: "skille", at: `/skills${QUIET}`, tall: true, weight: 4, setup: { answers: { skillsShareLoad: SKILLS_TROUBLE, skillsShareGive: { rows: [{ agent: "codex", skills: 1, links: 1, error: null, file: null }, { agent: "mistral-vibe", skills: 0, links: 0, error: "Vibe: Desk nie może tu nic zapisać ani usunąć: /Users/adam/.vibe/config.toml. Sprawdź prawa zapisu i wolne miejsce na dysku.", file: "/Users/adam/.vibe/config.toml" }], undo: 1 } } }, states: [
    { name: "uszkodzony plik" },
    { name: "podgląd bez zgody na klucz", steps: [click("Daj innym to samo co Claude")] },
    { name: "nie zapisano", steps: [click("Daj 1 skill i 1 połączenie")] },
    { name: "góra po błędzie", steps: [key("Escape")] },
  ] },
  { id: "skille: takie same", screen: "skille", at: `/skills${QUIET}`, tall: true, setup: { answers: { skillsShareLoad: SKILLS_SAME } }, states: one("po zgodzie") },
  { id: "skille: bez kluczy", screen: "skille", at: `/skills${QUIET}`, tall: true, setup: { answers: { skillsShareLoad: SKILLS_NO_KEYS } }, states: one("nowe połączenie czeka") },
  { id: "skille: pytanie", screen: "sesje", at: `/sessions${QUIET}`, setup: { answers: { skillsShareNews: SKILLS_ASK } }, states: one("jedno pytanie") },
  { id: "skille: co zrobił Desk", screen: "sesje", at: `/sessions${QUIET}`, setup: { answers: { skillsShareNews: { ...SKILLS_ASK, ask: null, done: [SKILLS_SAME.deed] } } }, states: one("dymek") },
  empty("skille: pusto", "skille", "/skills", { skillsShareLoad: { agents: ["codex", "agy"], missing: ["opencode"], skills: [], links: [], damaged: [], connectors: [], plugins: [], undo: null, keep: false, keys: false, asked: false, deed: null, trouble: [], waiting: [] } }),

  tabs("konta", "konta", "/accounts", [["menu konta", "Opcje konta Claude"]]),
  tabs("konta: boty API", "konta", "/accounts", [["boty API i czaty", "Boty API i czaty"]], { noFirst: true }),
  { id: "konta: limit się kończy", screen: "konta", at: `/accounts${QUIET}&evening=limit`, tall: true, states: one("główny") },
  empty("konta: bez kont", "konta", "/accounts", { accountsList: [], accountsUsage: [] }),

  tabs("zdalnie", "zdalnie", "/remote", [["tunel cloudflare", "Tunel Cloudflare"], ["tailscale", "Tailscale"], ["podgląd: czat", "Czat"], ["podgląd: bus", "Bus"], ["podgląd: tui", "TUI"]]),
  empty("zdalnie: bez urządzeń", "zdalnie", "/remote", { remoteDevices: [], remoteStatus: { running: false, nodeId: "", relayUrl: null, devices: [] } }),

  tabs("serwery", "serwery", "/serwery", [["jeden serwer", "css:.dn-host-row"], ["kto może się łączyć", "Kto może się łączyć"], ["tylko prod", "prod ("], ["nowy serwer", "Dodaj serwer"]]),

  tabs("docker", "docker", "/docker", [["obrazy", "Obrazy"], ["wolumeny", "Wolumeny"], ["sieci", "Sieci"], ["logi", "Kontenery", "Logi"]]),
  empty("docker: bez kontenerów", "docker", "/docker", { dockerSnapshot: { groups: [], images: [], volumes: [] } }),

  tabs("co nowego", "nowosci", "/whats-new", [["starsza wersja", "2.0.11"], ["wersja bez opisu", "2.0.6"]]),
  { id: "co nowego: rozwinięte", screen: "nowosci", at: `/whats-new${QUIET}`, tall: true, states: [{ name: "poprawki", steps: [click("Poprawki")] }] },

  tabs("opcje", "opcje", "/settings", byName(OPTIONS.slice(0, half), "css:.nav-btn >> "), { weight: 9 }),
  tabs("opcje, dalej", "opcje", "/settings", byName(OPTIONS.slice(half), "css:.nav-btn >> "), { weight: 9, noFirst: true }),
  { id: "opcje: szukanie", screen: "opcje", at: `/settings${QUIET}`, tall: true, states: [
    { name: "znalezione", steps: [type("Szukaj ustawień", "kawa")] },
    { name: "nic nie pasuje", steps: [type("Szukaj ustawień", "qqqq")] },
    { name: "skok do ustawienia", steps: [clear("Szukaj ustawień"), type("Szukaj ustawień", "schowek"), click("css:.opt-hit")] },
  ] },

  // The browser skips macOS permissions. Count from the end to compare with older builds.
  tabs("pierwsze kroki", "onboarding", "/onboarding", [["agenci i konta", "2"], ["głos i gesty", "css:.onboard-steps button:nth-last-of-type(4)"], ["wygląd", "css:.onboard-steps button:nth-last-of-type(3)"], ["telefon", "css:.onboard-steps button:nth-last-of-type(2)"], ["dane poprzedniego", "css:.onboard-steps button:last-of-type"]], { tall: false }),
];
