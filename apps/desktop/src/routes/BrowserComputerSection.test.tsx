// @vitest-environment happy-dom
// Options → Browser and computer, in every state of the accepted mockup and on every system.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Layout, ScreenPermissions } from "@desk2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { api, type AgentBrowserStatus, type DeskBrowserProfile, type DiscoveredBrowserProfile } from "@/lib/api";
import { computer, idleComputer } from "@/lib/computer";
import { onboardingApi } from "@/lib/onboardingApi";
import { setPrefs } from "@/state/prefs";
import { BrowserComputerSection } from "./BrowserComputerSection";

const desk = vi.hoisted(() => ({ layout: {} as Partial<Layout>, updateLayout: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/state/deskContext", () => ({ useDesk: () => desk }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const work: DeskBrowserProfile = {
  id: "work", name: "Praca", browser: "browseros", browserName: "BrowserOS", folder: "Default", email: "adam@example.com", avatar: null, extensionCount: 5,
  lastRefreshMs: new Date(2026, 11, 20, 10, 30).getTime(), isDefault: true, active: false, available: true, unavailableReason: null, cookiesOnly: false,
};
const tests: DeskBrowserProfile = { ...work, id: "tests", name: "Testy", browser: "brave", browserName: "Brave", folder: "Profile 1", email: null, extensionCount: 2, lastRefreshMs: 0, isDefault: false, cookiesOnly: true };
const source: DiscoveredBrowserProfile = {
  sourceId: "browseros:1", browser: "browseros", browserName: "BrowserOS", folder: "Default", name: "Praca", email: null, avatar: null, extensionCount: 5,
  browserInstalled: true, locked: false, alreadyImported: true,
};
const chrome: DiscoveredBrowserProfile = { ...source, sourceId: "chrome:1", browser: "chrome", browserName: "Chrome", name: "Osobisty", extensionCount: 3, alreadyImported: false };
const ready: AgentBrowserStatus = {
  browser: "BrowserOS", browserUse: true, npxAvailable: true, profile: "shared", cookiesReady: true, platform: "macos", defaultProfile: "work",
  profiles: [{ ...work, active: true }, tests], sourceProfiles: [source, { ...chrome, locked: true }], issue: null, agents: { claude: true, codex: true, gemini: true },
};
const empty: Partial<AgentBrowserStatus> = { profile: "empty", cookiesReady: false, defaultProfile: null, profiles: [] };
const granted: ScreenPermissions = { supported: true, accessibility: true, screenRecording: true, inputMonitoring: true, reason: null };

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let apply: MockInstance<typeof api.agentBrowserApply>;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
async function show(status: Partial<AgentBrowserStatus> = {}, perms: Partial<ScreenPermissions> = {}, layout: Partial<Layout> = { computerUse: true }, guardError?: string) {
  desk.layout = { browser: "auto", computerAsk: true, computerPause: true, ...layout };
  vi.spyOn(api, "agentBrowserStatus").mockResolvedValue({ ...ready, ...status });
  vi.spyOn(api, "screenPermissions").mockResolvedValue({ ...granted, ...perms });
  vi.spyOn(computer, "status").mockResolvedValue({ ...idleComputer, enabled: !!layout.computerUse, guardError });
  await draw();
}
async function draw() {
  await act(async () => root.render(<QueryClientProvider client={client}><BrowserComputerSection /></QueryClientProvider>));
  await settle();
}
const card = (n: 0 | 1) => host.querySelectorAll<HTMLElement>(".can")[n];
const state = (n: 0 | 1) => card(n).querySelector('[role="status"]')!.textContent;
const fact = (n: 0 | 1, name: string) => [...card(n).querySelectorAll("dt")].find((dt) => dt.textContent === name)?.nextElementSibling?.textContent;
const todo = (n: 0 | 1) => [...card(n).querySelectorAll(".can-todo .between")].map((row) => [row.firstElementChild!.textContent, row.querySelector("button")?.textContent ?? null]);
const main = (n: 0 | 1) => card(n).querySelector<HTMLButtonElement>('[role="switch"]')!;
const fold = (title: string) => [...host.querySelectorAll("details")].find((d) => d.querySelector(".section")!.textContent === title);
const sum = (title: string) => fold(title)!.querySelector(".sum")!.textContent;
const button = (label: string, scope: ParentNode = host) => [...scope.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label)!;
const press = async (b: HTMLElement) => { await act(async () => b.click()); await settle(); };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.restoreAllMocks();
  toast.mockReset();
  navigate.mockReset();
  desk.updateLayout.mockReset().mockResolvedValue(undefined);
  apply = vi.spyOn(api, "agentBrowserApply").mockResolvedValue(ready);
  vi.spyOn(onboardingApi, "fullDisk").mockResolvedValue("denied");
  vi.spyOn(api, "voiceShortcut").mockResolvedValue({ shortcut: "Fn", active: "Fn" });
  setPrefs({ lang: "pl" });
  client = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
});

describe("the states of the mockup", () => {
  it("everything works", async () => {
    await show();
    expect([state(0), state(1)]).toEqual(["Działa", "Działa"]);
    expect([todo(0), todo(1)]).toEqual([[], []]);
    expect([fact(0, "Program"), fact(0, "Profil")]).toEqual(["BrowserOS", "Praca"]);
    expect(fact(0, "Dostęp")).toBe("Agenci korzystają z kont zalogowanych w tym profilu. Inne programy na tym komputerze też mają dostęp do kart tej przeglądarki.");
    expect(fact(1, "Zgody macOS")).toBe("Potrzebne zgody są");
    expect(fact(1, "Stop")).toBe("Esc Esc zatrzymuje wszystko.");
    expect([sum("Profile i logowania"), sum("Połączenie z agentami"), sum("Zgody macOS")]).toEqual(["2 profile, domyślny: Praca", "Claude Code, Codex, Gemini", "Potrzebne zgody są"]);
    expect([...host.querySelectorAll("details")].some((d) => d.open)).toBe(false);
    // The counter and the numbers of the steps are gone.
    expect(host.textContent).not.toMatch(/\d\/2/);
  });

  it("the system permission is missing", async () => {
    const settings = vi.spyOn(computer, "settings").mockResolvedValue(undefined);
    await show({ sourceProfiles: [{ ...chrome, accessBlocked: true }] }, { accessibility: false, screenRecording: false });
    expect(state(1)).toBe("Nie działa: brak zgody macOS");
    expect(todo(1)).toEqual([["Włącz „Dostępność” w macOS.", "Ustawienia"], ["Włącz „Nagrywanie ekranu”.", "Ustawienia"]]);
    expect([fact(1, "Zgody macOS"), sum("Zgody macOS")]).toEqual(["Brakuje dwóch zgód", "Brakuje 2 zgód"]);
    for (const b of card(1).querySelectorAll<HTMLButtonElement>(".can-todo button")) await press(b);
    expect(settings.mock.calls).toEqual([["accessibility"], ["screenRecording"]]);
    const folder = vi.spyOn(api, "agentBrowserImportFolder").mockResolvedValue({ status: ready, changed: true, message: "ok" });
    const disk = vi.spyOn(api, "agentBrowserOpenFda").mockResolvedValue(undefined);
    expect(fold("Profile i logowania")!.textContent).toContain("macOS nie pozwala czytać");
    await press(button("Pełny dostęp do dysku", fold("Profile i logowania")));
    await press(button("Wybierz folder…: Osobisty"));
    expect(disk).toHaveBeenCalled();
    expect(folder).toHaveBeenCalledWith("chrome");
  });

  it("there is no browser", async () => {
    await show({ ...empty, browser: null, browserUse: false, sourceProfiles: [] });
    expect([state(0), fact(0, "Program"), fact(0, "Profil"), fact(0, "Dostęp")]).toEqual(["Brak przeglądarki", "Nie znaleziono", "Brak", "Agenci nie mają dostępu."]);
    expect(todo(0)).toEqual([["Zainstaluj BrowserOS, Brave lub Chrome.", "Sprawdź ponownie"]]);
    expect(main(0).disabled).toBe(true);
    const probe = vi.mocked(api.agentBrowserStatus);
    await press(card(0).querySelector<HTMLButtonElement>(".can-todo button")!);
    expect(probe).toHaveBeenLastCalledWith(true);
  });

  it("the browser of the default profile was uninstalled", async () => {
    const reason = "Profil „Praca” wymaga przeglądarki BrowserOS neo, która nie jest zainstalowana.";
    await show({ browser: null, browserUse: false, profile: "incomplete", cookiesReady: false, issue: reason, profiles: [{ ...work, browserName: "BrowserOS neo", available: false, unavailableReason: reason }, tests] });
    expect([state(0), fact(0, "Program")]).toEqual(["Brak przeglądarki", "Nie znaleziono: BrowserOS neo"]);
    // Once, not again as an issue.
    expect(todo(0)).toEqual([[reason, "Sprawdź ponownie"]]);
    expect(main(0).disabled).toBe(true);
    const choose = vi.spyOn(api, "agentBrowserSetDefaultProfile").mockResolvedValue({ status: ready, changed: true, message: null });
    await press(button("Ustaw jako domyślny: Testy"));
    expect(choose).toHaveBeenCalledWith("tests");
  });

  it("there is no profile, and an agent is not connected", async () => {
    await show({ ...empty, browser: "Chrome", agents: { claude: true, codex: false, gemini: true } });
    expect([state(0), fact(0, "Profil")]).toEqual(["Działa bez logowań", "Brak"]);
    expect(fact(0, "Dostęp")).toContain("Agenci widzą strony tak jak osoba niezalogowana.");
    expect(todo(0)).toEqual([["Dodaj profil z logowaniami.", "Dodaj profil"], ["Bez połączenia: Codex.", "Połącz"]]);
    expect([sum("Profile i logowania"), sum("Połączenie z agentami")]).toEqual(["Brak profili", "2 z 3 agentów"]);
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    await press(button("Dodaj profil: Dodaj profil z logowaniami."));
    expect(fold("Profile i logowania")!.open).toBe(true);
    expect(document.activeElement).toBe(fold("Profile i logowania")!.querySelector("summary"));
    expect(scroll).toHaveBeenCalled();
    await press(button("Połącz: Bez połączenia: Codex."));
    expect(apply).toHaveBeenCalledWith("install");
    expect(toast).toHaveBeenCalledWith("Claude Code: połączony · Codex: połączony · Gemini: połączony");
  });

  it("the profile waits for approval, and nothing is shared before it", async () => {
    await show({ ...empty, browser: "Chrome", browserUse: false, profile: "pending" });
    expect([state(0), fact(0, "Profil"), fact(0, "Dostęp"), sum("Profile i logowania")]).toEqual(["Czeka na Twoją zgodę", "Nowy, zalogowany ręcznie", "Agenci nie mają dostępu.", "Profil czeka na zgodę"]);
    expect(main(0).disabled).toBe(true);
    expect(apply).not.toHaveBeenCalled();
    await press(button("Udostępnij profil: Pozwól agentom używać kont z tego profilu."));
    expect(apply).toHaveBeenCalledWith("share");
  });

  it("both are off", async () => {
    await show({ browserUse: false }, {}, { computerUse: false });
    expect([state(0), state(1)]).toEqual(["Wyłączone", "Wyłączone"]);
    expect([fact(0, "Dostęp"), fact(1, "Dostęp")]).toEqual(Array(2).fill("Agenci nie mają dostępu, dopóki tego nie włączysz."));
    expect(host.textContent).not.toContain("Pytaj też przy odczycie");
    expect(fact(1, "Stop")).toBeUndefined();
    await press(main(0));
    expect(apply).toHaveBeenCalledWith("enable");
  });
});

describe("what is not in the mockup but happens", () => {
  it("does not say that it works when Esc Esc cannot stop it", async () => {
    const settings = vi.spyOn(computer, "settings").mockResolvedValue(undefined);
    await show({}, {}, { computerUse: true }, "Nie działa straż Esc Esc.");
    expect([state(1), fact(1, "Zgody macOS"), sum("Zgody macOS")]).toEqual(["Nie działa: brak zgody macOS", "Brakuje jednej zgody", "Brakuje 1 zgody"]);
    await press(card(1).querySelector<HTMLButtonElement>(".can-todo button")!);
    expect(settings).toHaveBeenCalledWith("inputMonitoring");
  });

  it("a browser that does not answer is started again", async () => {
    await show({ issue: "DevTools nie odpowiada." });
    expect([state(0), todo(0)]).toEqual(["Wymaga uwagi", [["DevTools nie odpowiada.", "Uruchom ponownie"]]]);
    await press(card(0).querySelector<HTMLButtonElement>(".can-todo button")!);
    expect(apply.mock.calls).toEqual([["disable"], ["enable"]]);
  });

  it("without Node.js or with no agent connected it does not claim to work", async () => {
    await show({ npxAvailable: false });
    expect(state(0)).toBe("Wymaga uwagi");
    expect(todo(0)[0][0]).toContain("Node.js");
    client.clear();
    await act(async () => root.unmount());
    root = createRoot(host);
    await show({ agents: { claude: false, codex: false, gemini: false } });
    expect(state(0)).toBe("Wymaga uwagi");
  });

  it("while the person signs in, nothing can be switched on", async () => {
    await show({ ...empty, browserUse: false, profile: "signingIn" });
    expect([state(0), main(0).disabled, button("Otwórz profil").disabled, button("Kopiuj same ciasteczka").disabled]).toEqual(["Trwa logowanie", true, true, true]);
  });

  it("an unreadable state is an error, not a working browser", async () => {
    desk.layout = { computerUse: true };
    vi.spyOn(api, "agentBrowserStatus").mockRejectedValue("Błąd odczytu");
    vi.spyOn(api, "screenPermissions").mockRejectedValue("Błąd zgód");
    await draw();
    expect([state(0), state(1)]).toEqual(["Nie udało się sprawdzić", "Nie udało się sprawdzić"]);
    expect([todo(0), todo(1)]).toEqual([[["Błąd odczytu", "Sprawdź ponownie"]], [["Błąd zgód", "Sprawdź ponownie"]]]);
    expect([main(0).disabled, main(1).disabled]).toEqual([true, true]);
  });
});

describe("computer control", () => {
  it("switched on without the macOS permission, it says at once what is missing", async () => {
    await show({}, { accessibility: false }, { computerUse: false });
    expect(state(1)).toBe("Wyłączone");
    desk.updateLayout.mockImplementation(async (patch: Partial<Layout>) => { desk.layout = { ...desk.layout, ...patch }; });
    await press(main(1));
    await draw();
    expect(desk.updateLayout).toHaveBeenCalledWith({ computerUse: true });
    expect(state(1)).toBe("Nie działa: brak zgody macOS");
    expect(todo(1)).toEqual([["Włącz „Dostępność” w macOS.", "Ustawienia"]]);
  });

  it("reads the permissions again when the person comes back from System Settings", async () => {
    await show({}, { accessibility: false });
    vi.mocked(api.screenPermissions).mockResolvedValue(granted);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(state(1)).toBe("Działa");
  });

  it("keeps the two choices about asking and pausing", async () => {
    await show();
    await press(button("Pytaj też przy odczycie i przewijaniu"));
    await press(button("Pauza, gdy ruszysz myszą albo klawiaturą"));
    expect(desk.updateLayout.mock.calls).toEqual([[{ computerAsk: false }], [{ computerPause: false }]]);
  });

  it("a choice that could not be saved is told", async () => {
    await show();
    desk.updateLayout.mockRejectedValue("Dysk jest pełny");
    await press(main(1));
    expect(toast).toHaveBeenCalledWith("Dysk jest pełny");
    expect(main(1).getAttribute("aria-checked")).toBe("true");
  });
});

describe("the details", () => {
  it("keep every action on profiles", async () => {
    const out = { status: ready, changed: true, message: null };
    const calls = [
      vi.spyOn(api, "agentBrowserSetDefaultProfile").mockResolvedValue(out), vi.spyOn(api, "agentBrowserRefreshProfile").mockResolvedValue(out),
      vi.spyOn(api, "agentBrowserRemoveProfile").mockResolvedValue(out), vi.spyOn(api, "agentBrowserImportProfiles").mockResolvedValue(out),
    ];
    await show({ sourceProfiles: [source, { ...chrome, locked: true }, { ...chrome, sourceId: "gone", name: "Bez programu", browserInstalled: false }] });
    const body = fold("Profile i logowania")!;
    expect(body.textContent).toContain("BrowserOS · adam@example.com · wtyczki: 5 · odświeżono 20.12.2026, 10:30");
    expect(body.textContent).toContain("Brave · wtyczki: 2 · jeszcze nie odświeżono");
    expect(body.textContent).toContain("Tylko ciasteczka");
    expect(body.textContent).toContain("Najpierw zamknij Chrome");
    expect(body.textContent).not.toContain("Bez programu");
    expect(body.querySelector(".line")!.getAttribute("title")).toBe("Folder: Default");
    // The profile in use stays as it is.
    expect(["Ustaw jako domyślny: Praca", "Odśwież: Praca", "Usuń: Praca"].map((label) => button(label).disabled)).toEqual([true, true, true]);
    for (const label of ["Ustaw jako domyślny: Testy", "Odśwież: Testy", "Usuń: Testy"]) await press(button(label));
    const [first, locked] = body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(locked.disabled).toBe(true);
    await press(first);
    await press(button("Kopiuj wybrane (1)"));
    expect(calls.map((c) => c.mock.calls[0])).toEqual([["tests"], ["tests"], ["tests"], [["browseros:1"]]]);
    expect(button("Kopiuj wybrane (0)").disabled).toBe(true);
  });

  it("copy only cookies and sign in by hand while the browser is off", async () => {
    const cookies = vi.spyOn(api, "agentBrowserImportCookies").mockResolvedValue({ status: { ...ready, browserUse: false }, changed: true, message: "Skopiowano" });
    await show();
    expect([button("Kopiuj same ciasteczka").disabled, button("Zaloguj ponownie").disabled]).toEqual([true, true]);
    await act(async () => client.setQueryData(["agentBrowser", "auto"], { ...ready, browserUse: false }));
    await settle();
    await press(button("Kopiuj same ciasteczka"));
    expect(cookies).toHaveBeenCalledWith(undefined);
    expect(toast).toHaveBeenCalledWith("Skopiowano");
    await press(button("Zaloguj ponownie"));
    expect(apply).toHaveBeenCalledWith("signIn");
  });

  it("list the four macOS permissions and open their settings", async () => {
    const settings = vi.spyOn(computer, "settings").mockResolvedValue(undefined);
    const disk = vi.spyOn(onboardingApi, "openPermission").mockResolvedValue(undefined);
    await show();
    for (const name of ["Dostępność", "Nagrywanie ekranu", "Monitorowanie wprowadzania", "Pełny dostęp do dysku"]) await press(button(`Otwórz ustawienia: ${name}`));
    expect(settings.mock.calls).toEqual([["accessibility"], ["screenRecording"], ["inputMonitoring"]]);
    expect(disk).toHaveBeenCalledWith("fullDisk");
  });

  it("switch Fn, open Live screen and copy an example", async () => {
    const set = vi.spyOn(api, "voiceSetShortcut").mockResolvedValue({ shortcut: "off", active: null });
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await show();
    await press(button("Przytrzymaj Fn, żeby pokazać i powiedzieć"));
    expect(set).toHaveBeenCalledWith("off");
    expect(button("Przytrzymaj Fn, żeby pokazać i powiedzieć").getAttribute("aria-checked")).toBe("false");
    set.mockRejectedValue("Skrót zajęty");
    await press(button("Przytrzymaj Fn, żeby pokazać i powiedzieć"));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Skrót zajęty");
    await press(button("Otwórz: Ekran na żywo"));
    expect(navigate).toHaveBeenCalledWith({ to: "/glos" });
    await press(button("Kopiuj: Wejdź na staging i sprawdź, czy koszyk działa."));
    expect(write).toHaveBeenCalledWith("Wejdź na staging i sprawdź, czy koszyk działa.");
  });
});

describe("other systems and languages", () => {
  it.each(["windows", "linux"] as const)("%s shows only what works there", async (platform) => {
    vi.spyOn(onboardingApi, "fullDisk").mockResolvedValue("unsupported");
    await show({ platform }, { supported: false, accessibility: false, screenRecording: false, inputMonitoring: false, reason: "x" });
    expect([state(0), state(1), main(1).disabled, main(1).getAttribute("aria-checked")]).toEqual(["Działa", "Niedostępne", true, "false"]);
    expect(fact(1, "Dostęp")).toBe("Sterowanie jest dostępne w aplikacji Desk na macOS.");
    expect(todo(1)).toEqual([]);
    expect(fold("Zgody macOS")).toBeUndefined();
    expect(host.textContent).not.toMatch(/Fn|Ekran na żywo|Dostępność|pęk kluczy\./);
    expect(fold("Ograniczenia i bezpieczeństwo")!.textContent).toContain(platform === "windows" ? "Windows chroni" : "pęk kluczy systemu");
  });

  it("speaks English", async () => {
    setPrefs({ lang: "en" });
    await show({}, { accessibility: false });
    expect([state(0), state(1), todo(1)]).toEqual(["Works", "Not working: macOS permission missing", [["Turn on “Accessibility” in macOS.", "Settings"]]]);
    expect(sum("Profiles and logins")).toBe("2 profiles, default: Praca");
    // Only names of profiles stay as the person wrote them.
    expect(host.textContent!.replace(/Praca|Testy|Osobisty/g, "")).not.toMatch(/[ąćęłńóśźż]/i);
  });

  it("shows Windows full computer control with screenshots and admin limits without macOS-only controls", async () => {
    vi.spyOn(onboardingApi, "fullDisk").mockResolvedValue("unsupported");
    await show(
      { platform: "windows" },
      {
        supported: true,
        accessibility: true,
        screenRecording: true,
        inputMonitoring: true,
        reason: null,
        platform: "windows",
        session: "win32",
        capabilities: { read: true, click: true, stop: true },
      },
    );
    expect(state(1)).toBe("Działa");
    expect(fact(1, "Co działa na tym systemie")).toBe("UI Automation, SendInput i zrzuty okien działają");
    expect(fact(1, "Dostęp")).toContain("uruchomieniem aplikacji i zrzutem");
    expect(fact(1, "Nie działa")).toBeUndefined();
    expect(host.textContent).toContain("Pytaj też przy odczycie i przewijaniu");
    expect(fold("Zgody macOS")).toBeUndefined();
    expect(host.textContent).not.toContain("Przytrzymaj Fn");
    const details = fold("Co działa na tym systemie")!;
    expect(details.textContent).toContain("UI Automation");
    expect(details.textContent).toContain("Zrzuty ekranu i okien");
    expect(details.textContent).toContain("Okna uruchomione jako administrator");

    // When the Windows Esc Esc guard is unavailable, Windows surfaces it as needing configuration.
    client.clear();
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(
      { platform: "windows" },
      {
        supported: true,
        accessibility: true,
        screenRecording: true,
        inputMonitoring: true,
        reason: null,
        platform: "windows",
        session: "win32",
        capabilities: { read: true, click: true, stop: true },
      },
      { computerUse: true },
      "Nie działa straż Esc Esc w Windows.",
    );
    expect(state(1)).toBe("Wymaga konfiguracji");
    expect(todo(1)).toEqual([["Nie działa straż Esc Esc w Windows.", "Sprawdź ponownie"]]);
  });

  it("shows Linux X11 full control with screenshots and Wayland read-only notice in Polish and English", async () => {
    vi.spyOn(onboardingApi, "fullDisk").mockResolvedValue("unsupported");
    await show(
      { platform: "linux" },
      {
        supported: true,
        accessibility: false,
        screenRecording: false,
        inputMonitoring: false,
        reason: null,
        platform: "linux",
        session: "wayland-gnome",
        capabilities: { read: true, click: false, stop: false },
      },
      { computerUse: false },
    );
    expect(state(1)).toBe("Tylko odczyt (Wayland)");
    expect(main(1).disabled).toBe(true);
    expect(todo(1).map(([text]) => text)).toEqual([
      "Na Wayland Desk tylko czyta okna — globalny skrót Esc Esc i okno pod kursorem nie działają. Aby sterować komputerem i robić zrzuty, przy logowaniu wybierz sesję X11.",
    ]);
    expect(fold("Zgody macOS")).toBeUndefined();
    expect(fold("Co działa na tym systemie")!.textContent).toContain("nie usłyszy Esc Esc");

    client.clear();
    await act(async () => root.unmount());
    root = createRoot(host);
    setPrefs({ lang: "en" });
    await show(
      { platform: "linux" },
      {
        supported: true,
        accessibility: true,
        screenRecording: true,
        inputMonitoring: true,
        reason: null,
        platform: "linux",
        session: "x11",
        capabilities: { read: true, click: true, stop: true },
      },
      { computerUse: true },
    );
    expect(state(1)).toBe("Works");
    expect(main(1).disabled).toBe(false);
    expect(todo(1)).toEqual([]);
    const details = fold("What works on this system")!;
    expect(details.textContent).toContain("Clicking and typing (X11 XTest)");
    expect(details.textContent).toContain("Window and screen screenshots (X11)");
    expect(details.textContent).toContain("Root and other-user windows");
    expect(host.textContent!.replace(/Praca|Testy|Osobisty/g, "")).not.toMatch(/[ąćęłńóśźż]/i);
  });
});
