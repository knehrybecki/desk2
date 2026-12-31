// Work on another computer (docs/mockups/drugi-komputer). The states come from src/peer/peerFixture.ts.
import { click, pass, type } from "./steps.mjs";

const at = (state, screen = "/sessions") => `${screen}?notices=none&view=chat&peer=${state}`;
const one = (id, state, steps = [pass(1500)], more = {}) => ({ id: `drugi komputer: ${id}`, group: "drugi komputer", screen: "sesje", at: at(state), states: [{ name: "główny", steps }], ...more });

export const PEERS = [
  one("pracuję na PC", "on"),
  { ...one("wybór komputera", "mac"), states: [{ name: "lista", steps: [pass(1000), click("css:.pk-head .se-host")] }] },
  one("Desk tam startuje", "starting"),
  one("słabe łącze", "slow"),
  { ...one("rozłączenie", "lost"), states: [{ name: "główny", steps: [pass(1500)] }, { name: "dlaczego nie wraca", steps: [pass(1500), click("Nie wraca?")] }] },
  one("powrót", "back", [pass(1000), pass(3000)]),
  one("wyłączony", "off"),
  one("za stary Desk", "old"),
  one("Desk zablokowany", "locked"),
  one("odłączony z PC", "gone"),
  one("prośba o zgodę", "ask"),
  one("hamulec", "brake"),
  one("sesja w terminalu", "terminal"),
  { ...one("nowa sesja", "on"), states: [{ name: "okno", steps: [pass(1500), click("Nowy worktree")] }] },
  { ...one("zamykanie sesji", "on"), states: [{ name: "pytanie", steps: [pass(1500), click("css:.ftab .icon-btn")] }] },
  one("ekran, którego nie ma", "on", [pass(1500)], { screen: "docker", at: at("on", "/docker") }),
  ...[["rozmowy na PC", "on&talks=pc", [pass(1500), click("css:.conv-main[title='Faktury z grudnia']")]], ["rozmowy, wybór komputera", "on", [pass(1500), click("css:.pk-head .se-host")]], ["rozmowy na tym komputerze", "mac", [pass(1500)]],
    ["rozmowy na tym komputerze, sesje na PC", "on", [pass(1500)]],
    ["rozmowy bez połączenia", "off&talks=pc", [pass(1500)]], ["rozmowy, za stary Desk", "notalks&talks=pc", [pass(1500)]]].map(([id, state, steps]) => one(id, state, steps, { screen: "rozmowa", at: at(state, "/rozmowa") })),
  one("opcje", "on", [pass(1500)], { screen: "opcje", at: at("on", "/settings") }),
  one("gdy ktoś tu pracuje", "pc"),
  one("moje komputery", "mac", [pass(1000), click("Pokaż kod")], { screen: "zdalnie", at: at("mac", "/remote") }),
  one("dostęp do tego komputera", "pc", [pass(1000), click("Odłącz")], { screen: "zdalnie", at: at("pc", "/remote") }),
  one("prośba z PC na tym komputerze", "mac", [pass(1500)]),
  { ...one("parowanie: kod", "mac"), at: `${at("mac", "/remote")}&peerdlg=code`, screen: "zdalnie", states: [{ name: "kod", steps: [pass(500), type("Kod z drugiego komputera", "desk://pair/eyJ2IjoxLCJub2RlIjoiN2YzYTFj")] }] },
  one("parowanie: znaki", "mac", [pass(500)], { at: `${at("mac", "/remote")}&peerdlg=match`, screen: "zdalnie" }),
  one("parowanie: połączono", "mac", [pass(500)], { at: `${at("mac", "/remote")}&peerdlg=done`, screen: "zdalnie" }),
  one("parowanie: pytanie na PC", "one", [pass(500)], { at: `${at("one")}&peerdlg=ask` }),
];
