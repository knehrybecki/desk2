// What the engine (packages/front-shots) is told about Desk: how its page is built, and in which ways a state is seen.
// Only data. The states themselves are in scenes/, the page is in page/.

const INTER = "apps/desktop/node_modules/@fontsource/inter/files/inter-";
const LATIN = "U+0000-00FF,U+2000-206F,U+20AC,U+2212";
const LATIN_EXT = "U+0100-02BA,U+1E00-1E9F";

export const DESK = {
  id: "desk",
  name: "Desk",
  entry: "/screens/page/index.html",
  handle: "__desk",
  // A Wednesday, 10:30 in Warsaw.
  clock: { now: "2026-10-14T08:30:00Z", zone: "Europe/Warsaw", locale: "pl-PL" },
  storage: { "desk2.prefs": JSON.stringify({ lang: "pl", windowTheme: "obsidian" }) },
  axes: [
    { id: "size", name: "Szerokość", values: {
      narrow: { name: "Wąskie", window: [900, 700] }, normal: { name: "Zwykłe", window: [1440, 900] }, wide: { name: "Szerokie", window: [1920, 1080] },
    } },
    { id: "lang", name: "Język", values: { pl: { name: "Polski", call: ["setPrefs", { lang: "pl" }] }, en: { name: "Angielski", call: ["setPrefs", { lang: "en" }] } } },
    { id: "theme", name: "Motyw", still: true, values: { dark: { name: "Ciemny", call: ["setPrefs", { windowTheme: "obsidian" }] }, light: { name: "Jasny", call: ["setPrefs", { windowTheme: "light" }] } } },
  ],
  home: "normal-pl-dark",
  // Six of the twelve combinations. Every width still meets both languages and both themes, and every language both themes,
  // so only a fault that needs three of them at once waits for `--full`.
  usual: ["normal-en-light", "wide-en-light", "wide-pl-dark", "narrow-pl-light", "narrow-en-dark", "normal-pl-dark"],
  source: {
    parts: ["apps/desktop", "packages", "package.json", "pnpm-lock.yaml", ":!apps/desktop/src-tauri", ":!apps/desktop/screens", ":!packages/front-shots"],
    lay: "apps/desktop/screens",
    with: ["page", "vite.config.mjs"],
    install: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline", "--filter", "@desk2/desktop..."],
    in: "apps/desktop",
    build: ["node", "node_modules/vite/bin/vite.js", "build", "--config", "screens/vite.config.mjs"],
    out: "SCREENS_OUT",
  },
  cache: { name: "desk-screens", env: "DESK_SCREENS_DIR" },
  commands: { shoot: "pnpm screens", diff: "pnpm screens:diff", wall: "pnpm screens:wall" },
  /** The names of the menu, in its order. */
  screens: {
    start: "Start", sesje: "Sesje", rozmowa: "Rozmowy", makiety: "Makiety", boty: "Boty", pliki: "Pliki i podgląd", przegladarka: "Przeglądarka agenta",
    workflow: "Workflow", przeglad: "Przegląd i git", automaty: "Automatyzacje", glos: "Głos, gesty i połączenia", skille: "Skille i połączenia", konta: "Konta i limity",
    zdalnie: "Zdalnie i telefon", serwery: "Serwery i połączenia", docker: "Docker i kontenery", nowosci: "Co nowego", opcje: "Ustawienia", onboarding: "Pierwsze kroki",
  },
  wall: {
    title: "Ściana ekranów Deska",
    note: "Desk sam otworzył każdy swój ekran, okno i menu, przeszedł ścieżki krok po kroku i zrobił zdjęcie każdego stanu. Wszystkie dane na zdjęciach są pokazowe. Kliknij miniaturę, żeby zobaczyć ją większą.",
    example: "np. blokada",
    groups: ["ekrany", "czat", "okna i menu", "elementy", "ścieżki"],
    fonts: [400, 600].flatMap((weight) => [["latin", LATIN], ["latin-ext", LATIN_EXT]].map(([part, range]) => ({ family: "Inter", weight, file: `${INTER}${part}-${weight}-normal.woff2`, range }))),
  },
};
