// The phones, the states and the way to each: names of real buttons, in both languages.
window.PHONES = {
  android: { name: "Android", os: "android", w: 412, h: 892, insets: { top: 32, right: 0, bottom: 24, left: 0 }, keyboard: 310 },
  "android-maly": { name: "Android, mały", os: "android", w: 360, h: 640, insets: { top: 28, right: 0, bottom: 20, left: 0 }, keyboard: 270 },
  iphone: { name: "iPhone", os: "ios", w: 393, h: 852, insets: { top: 59, right: 0, bottom: 34, left: 0 }, keyboard: 336 },
  "iphone-maly": { name: "iPhone, mały", os: "ios", w: 375, h: 667, insets: { top: 20, right: 0, bottom: 0, left: 0 }, keyboard: 260 },
};
const b64 = (o) => { const raw = String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))); return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, ""); };
const CODE = (en) => "desk://pair/" + b64({ v: 1, node: "pc", relay: null, token: "demo", name: en ? "Home Windows" : "Windows w domu" });
const SW = ["~Komputer: ", "~Computer: "], MORE_PC = ["~Więcej działań: Windows", "~More actions: Home"], NAME = ["Nazwa w tym telefonie", "Name in this phone"];
const two = { fleet: "two" };
window.SCENES = [
  { id: "jeden", group: "Na co dzień", name: "Jeden komputer", state: { fleet: "one" }, steps: [], notes: [["Prawie jak dziś", "Bez drugiego komputera nie ma paska wyboru, nazw przy prośbach ani nowych przycisków. Zmienia się jedno: „Połącz inny komputer” nazywa się „Dodaj komputer” i niczego już nie zastępuje."]] },
  { id: "dwa", group: "Na co dzień", name: "Dwa komputery", state: two, steps: [], notes: [
    ["Jeden komputer na ekranie", "Na górze stoi, który to. Sesje, rozmowy, boty i limity są z niego. Dotknięcie otwiera listę komputerów."],
    ["Jedno „Czeka na Ciebie”", "Prośby ze wszystkich komputerów są razem, a przy każdej stoi nazwa komputera. Odpowiedź idzie tam, skąd przyszła prośba, bez przełączania."]] },
  { id: "wybor", group: "Na co dzień", name: "Lista komputerów", state: two, steps: [SW], notes: [["Widać, gdzie co się dzieje", "Ilu agentów pracuje i czy ktoś czeka. Trzy kropki obok: nazwa, prawa telefonu i rozłączenie."]] },
  { id: "piec", group: "Na co dzień", name: "Pięć komputerów", state: { fleet: "five" }, steps: [SW], notes: [["Ta sama lista", "Długa nazwa łamie się na dwa wiersze. Kolejność jest stała: tak, jak komputery były dodawane, więc nic nie ucieka spod palca."]] },
  { id: "sesje", group: "Na co dzień", name: "Sesje na Windowsie", state: { ...two, at: "pc" }, steps: [["Sesje", "Sessions"]], notes: [["Po przełączeniu", "Ten sam ekran, tylko z drugiego komputera. Pasek na górze jest na każdym z pięciu głównych ekranów w tym samym miejscu."]] },

  { id: "czat", group: "Rozmowa i zgoda", name: "Drugi woła w trakcie rozmowy", state: two, steps: [["Sesje", "Sessions"], "~Wykres opadów"], notes: [
    ["Rozmowa zostaje", "Pasek mówi, który komputer prosi i o co. Dotknięcie pokazuje prośbę nad rozmową. Krzyżyk chowa pasek, a prośba dalej czeka na Starcie."],
    ["Wiadomość nie pomyli komputera", "Pod tytułem rozmowy zawsze stoi nazwa komputera. Wiadomość jest przypięta do komputera tej rozmowy, także gdy w tym czasie coś przełączysz."]] },
  { id: "zgoda-drugi", group: "Rozmowa i zgoda", name: "Prośba z drugiego", state: two, steps: [["Sesje", "Sessions"], "~Wykres opadów", ["~Windows w domu. Prosi", "~Home Windows. Asks"]], notes: [["Zgoda mówi, gdzie", "Nazwa komputera stoi nad prośbą i jeszcze raz przy poleceniu. Po odpowiedzi wracasz do swojej rozmowy."]] },
  { id: "zgoda", group: "Rozmowa i zgoda", name: "Prośba w rozmowie", state: { ...two, quiet: true }, steps: [["Sesje", "Sessions"], "~Koszyk na telefonie"], notes: [["Także na wybranym komputerze", "Od dwóch komputerów nazwa jest przy każdej prośbie, nie tylko przy tej z drugiego."]] },

  { id: "powiadomienia", group: "Powiadomienia", name: "Na zablokowanym telefonie", state: { ...two, locked: true }, steps: [], notes: [
    ["Tytułem jest komputer", "Treść zostaje ogólna, jak dziś: bez projektu i polecenia. Powiadomienie z jednego komputera nie zastępuje powiadomienia z drugiego. Przy jednym komputerze tytułem dalej jest „Desk”."],
    ["Dotknij powiadomienia", "Otwiera się prośba z tego komputera, a nie przypadkowy ekran."]] },
  { id: "dzwoni", group: "Powiadomienia", name: "Agent dzwoni z drugiego", state: { ...two, ring: true, quietMac: true }, steps: [2500], notes: [["Wiadomo, kto dzwoni", "Ekran połączenia podaje nazwę komputera. Rozmowa głosowa jest naraz tylko jedna."]] },

  { id: "wylaczony", group: "Gdy coś nie działa", name: "Jeden wyłączony", state: { ...two, off: ["pc"] }, steps: [SW], notes: [["Reszta działa", "Wyłączony komputer jest na liście szary, z godziną ostatniego kontaktu. Nie wyskakuje żaden błąd."]] },
  { id: "wylaczony-wybrany", group: "Gdy coś nie działa", name: "Wybrany jest wyłączony", state: { ...two, off: ["pc"], at: "pc" }, steps: [], notes: [["Prośby z Maca zostają", "Dalej je tu widać i można na nie odpowiedzieć."], ["Bez „Obudź”", "Telefon umie dziś obudzić tylko Maca. Desk na Windowsie i Linuksie nie podaje jeszcze adresu do budzenia."]] },
  { id: "brak-sieci", group: "Gdy coś nie działa", name: "Brak sieci", state: { ...two, offline: true }, steps: [], notes: [["Jeden komunikat", "Gdy milczą wszystkie komputery, winny jest raczej telefon. Desk mówi to raz, a nie osobno przy każdym."]] },

  { id: "dodaj", group: "Lista komputerów", name: "Dodawanie", state: { fleet: "one" }, steps: [["Więcej", "More"], ["~Zdalnie i telefon", "~Remote and phone"], ["Dodaj komputer", "Add a computer"]], notes: [["Ten sam kod co dziś", "Kod QR z Deska na drugim komputerze. Od drugiego komputera „Dodaj komputer” jest też na dole listy."]] },
  { id: "dodaj-zgoda", group: "Lista komputerów", name: "Pytanie przy dodawaniu", state: { fleet: "one" }, steps: [["Więcej", "More"], ["~Zdalnie i telefon", "~Remote and phone"], ["Dodaj komputer", "Add a computer"], ["Wklej link", "Paste a link"], { type: "CODE", into: ["Link z komputera", "Link from the computer"] }, ["Połącz", "Connect"]], notes: [["Nic nie znika", "Dziś w tym miejscu telefon pyta, czy zastąpić dotychczasowy komputer. Teraz mówi, że tamten zostaje. Prawa wybiera się osobno dla każdego."]] },
  { id: "nazwa", group: "Lista komputerów", name: "Zmiana nazwy", state: two, steps: [SW, MORE_PC, ["~Zmień nazwę", "~Rename"], { type: ["Windows w domu", "Home Windows"], into: NAME }], notes: [["Tylko w telefonie", "Na komputerze nazwa się nie zmienia. Pusta nie przejdzie."]] },
  { id: "menu", group: "Lista komputerów", name: "Menu komputera", state: { ...two, off: ["demo"], at: "pc" }, steps: [SW, ["~Więcej działań: Mac", "~More actions: Office"]], notes: [["Wszystko o jednym komputerze", "„Obudź” jest tylko przy Macu, który nie odpowiada."]] },
  { id: "usun", group: "Lista komputerów", name: "Rozłączenie", state: two, steps: [SW, MORE_PC, ["~Rozłącz", "~Disconnect"]], notes: [["Rozłącza się tylko ten jeden", "Pytanie nazywa komputer, który odchodzi, i ten, który zostaje."]] },

  { id: "inny-wybor", group: "Do wyboru", name: "Komputery obok siebie", state: { ...two, chips: true }, steps: [], notes: [["Wersja B paska", "Przełączenie jednym dotknięciem, ale przy trzech i więcej trzeba przewijać, długie nazwy się ucinają i nie widać stanu. Proponuję wersję z listą."]] },
  { id: "inny-wybor-piec", group: "Do wyboru", name: "Obok siebie, pięć", state: { fleet: "five", chips: true }, steps: [], notes: [["Wersja B przy pięciu", "Widać dwa komputery z pięciu."]] },
];
const HOSTS = { one: ["demo"], two: ["demo", "pc"], five: ["demo", "pc", "mini", "linux", "laptop"] };
/** What one frame needs to know. */
window.makeScene = (scene, phone, look, letters, lang, more = {}) => {
  const p = PHONES[phone], en = lang === "en", pick = (x) => (Array.isArray(x) ? x[en ? 1 : 0] : x);
  const steps = scene.steps.map((x) => (typeof x === "number" ? x : x.focus ? { focus: pick(x.focus) } : x.into ? { type: x.type === "CODE" ? CODE(en) : pick(x.type), into: pick(x.into) } : pick(x)));
  const seen = new Date(2026, 11, 28, 9, 12).getTime();
  return { id: scene.id, steps, state: scene.state, os: p.os, insets: p.insets, keyboard: p.keyboard, letters, kept: {
    "desk2.locale": lang, "desk2.theme": look, "desk2.notices": "on", "desk2.iroh.secretKey": "0".repeat(64), "desk2.iroh.pairedHost": JSON.stringify({ node: scene.state.at ?? "demo", relay: null, addrs: [] }),
    // What the finished app keeps of several computers.
    "desk2.iroh.hosts": JSON.stringify(HOSTS[scene.state.fleet]), ...Object.fromEntries(HOSTS[scene.state.fleet].map((node) => ["desk2.iroh.host." + node, JSON.stringify({ node, relay: null, addrs: [] })])),
    ...Object.fromEntries(["demo", "pc", "laptop"].map((id) => ["desk2.computer." + id, JSON.stringify({ name: { demo: en ? "Office Mac" : "Mac w biurze", pc: en ? "Home Windows" : "Windows w domu", laptop: en ? "Living room laptop" : "Laptop w salonie" }[id], os: id === "demo" ? "macos" : "windows", network: id === "pc" ? [] : [{ mac: "bb", ip: "192.0.2.6", broadcast: "192.0.2.255" }], seen, slept: false })])),
  }, ...more };
};
