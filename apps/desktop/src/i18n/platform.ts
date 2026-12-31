import { fmtHint, isMac } from "@/lib/platform";
import { translate, type Lang, type MessageKey } from "./index";
import { makeTr } from "./tpl";

// Only whole UI literals. Never rewrite a host name, path or interpolated text.
const portable = new Map<string, MessageKey>([
  ["Ten Mac", "platform.computer"],
  ["Zwykły Mac", "platform.normal"],
  ["Mac", "platform.device"],
  ["Na tym Macu", "platform.onDevice"],
  ["Finder", "platform.folder"],
  ["Pokaż w Finderze", "platform.reveal"],
  ["Otwórz w Finderze", "platform.open"],
  ["Pokazuję w Finderze · {path}", "platform.showing"],
  ["Nie udało się otworzyć Findera: {e}", "platform.folderError"],
  ["Dyktuj w dowolnej aplikacji na Macu (Slack, Chrome, Mail, VS Code, Terminal, Desk) — wpisuje prosto w kursor.", "platform.dictate"],
  ["Offline na tym Macu · zero chmury", "platform.offline"],
  ["Wbudowana przeglądarka Desk to silnik Safari, który nie ma rozszerzeń Chrome. Ten profil otwiera się w {browser}: z Twoim kontem Google, rozszerzeniami i MCP dla agentów.", "platform.browser"],
  ["Pracuje w chmurze, nie na tym Macu", "platform.cloud"],
  ["Własny tunel cloudflared skonfigurowany na tym Macu.", "platform.tunnel"],
  ["Telefon i Mac milczą.", "platform.silentBoth"],
  ["Mac milczy.", "platform.silent"],
  ["Telefon i Mac milczą do rana. Wyjątki są na dole.", "platform.untilMorningBoth"],
  ["Mac milczy do rana. Wyjątki są na dole.", "platform.untilMorning"],
  ["Telefon i Mac odezwą się tylko wtedy, gdy stanie cała praca albo Mac będzie zaraz zasypiał.", "platform.alertBoth"],
  ["Mac odezwie się tylko wtedy, gdy stanie cała praca albo będzie zaraz zasypiał.", "platform.alert"],
  ["Mac nie zaśnie, dopóki trwa praca.", "platform.awake"],
  ["Mac nie zaśnie, dopóki trwa praca i klapa jest otwarta.", "platform.awakeLid"],
  ["Mac może zasnąć, bo nikt nie pracuje.", "platform.sleep"],
  ["Mac działa na baterii: {n}%", "platform.battery"],
  ["Podłącz zasilanie. Przy 15% Mac zaśnie, a praca stanie.", "platform.plugIn"],
  ["Teraz zamknięcie klapy usypia Maca.", "platform.lid"],
  ["Mac działa na baterii. Przy 20% telefon się odezwie.", "platform.batteryPhone"],
  ["Mac działa na baterii. Przy 20% się odezwie.", "platform.batteryAlone"],
  ["Desk odezwał się o {time}: kończyła się bateria i Mac miał zaraz zasnąć.", "platform.lowBattery"],
]);

// Off macOS, by the Polish text. The English one is made from the translation, unless it is given here.
const elsewhere = new Map<string, string | { pl: string; en: string }>([
  ["Dzwoni na Macu.", { pl: "Dzwoni na komputerze.", en: "Ringing on this computer." }],
  ["Globalne dyktowanie wszędzie (Fn · ⌥⇧D)", { pl: "Globalne dyktowanie wszędzie (Prawy Ctrl · Alt+Shift+D)", en: "Global dictation everywhere (Right Ctrl · Alt+Shift+D)" }],
  ["Wbudowany TinyASR offline (34 MB, ~60 ms) na tym Macu — działa lokalnie bez internetu", "Wbudowany TinyASR offline (34 MB, ~60 ms) na tym komputerze — działa lokalnie bez internetu"],
  // Reverb runs only in the macOS package (L-12).
  ["Teraz używany: ChatGPT słucha przez Codexa, odpowiada agent i mówi Reverb (brak głosu na żywo w tej wersji Codexa).", "Teraz używany: ChatGPT słucha przez Codexa, odpowiada agent i mówi Piper (brak głosu na żywo w tej wersji Codexa)."],
  ["Wbudowany serwer Desk · Qwen3-VL-2B · głos Reverb-TTS", "Wbudowany serwer Desk · Qwen3-VL-2B · głos Piper"],
  ["{model} · TinyASR + Reverb · {steps} kroków · {actions} akcji", "{model} · TinyASR + Piper · {steps} kroków · {actions} akcji"],
  ["TinyASR + Reverb-TTS", { pl: "TinyASR + Piper", en: "TinyASR + Piper" }],
  ["TinyASR + Reverb", { pl: "TinyASR + Piper", en: "TinyASR + Piper" }],
  ["Klikanie i ekran (wymaga zgód macOS)", { pl: "Klikanie i ekran", en: "Clicking and screen" }],
  // Saving in an editor, where ⌘S is not the shortcut of the side panel.
  ["⌘S", { pl: "Ctrl+S", en: "Ctrl+S" }],
  ["Cofnij operację Git (⌘Z / Ctrl+Z)", { pl: "Cofnij operację Git (Ctrl+Z)", en: "Undo Git operation (Ctrl+Z)" }],
  // OrbStack is only for macOS.
  ["Zainstaluj Docker lub OrbStack i kliknij Odśwież stan.", { pl: "Zainstaluj Dockera i kliknij Odśwież stan.", en: "Install Docker and click Refresh status." }],
  ["Uruchom demona Docker (np. OrbStack lub Docker Desktop), aby zarządzać kontenerami, obrazami i wolumenami.", { pl: "Uruchom Dockera, aby zarządzać kontenerami, obrazami i wolumenami.", en: "Start Docker to manage containers, images and volumes." }],
  ["Klucze w pęku kluczy macOS. Agent dostaje tunel, nie widzi klucza.", { pl: "Klucze w systemowym pęku kluczy. Agent dostaje tunel, nie widzi klucza.", en: "Keys stay in the system keychain. Agents receive a tunnel, never the key." }],
  ["Klucz zostanie zapisany wyłącznie w pęku kluczy macOS i przekazany wybranej sesji.", { pl: "Klucz zostanie zapisany wyłącznie w systemowym pęku kluczy i przekazany wybranej sesji.", en: "The key is saved only in the system keychain and passed to the chosen session." }],
  // The cloud and the work of this computer.
  ["Wysyłaj, gdy Mac jest zajęty", "Wysyłaj, gdy komputer jest zajęty"],
  ["Bez tego wszystko zostaje na Macu. Desk wybiera chmurę tylko dla zadań, które się do niej nadają. Miejsce zawsze zmienisz dla jednej sesji.", "Bez tego wszystko zostaje na komputerze. Desk wybiera chmurę tylko dla zadań, które się do niej nadają. Miejsce zawsze zmienisz dla jednej sesji."],
  ["Gdy po zadaniu zostałoby mniej, Desk nie wysyła go do chmury. Praca zostaje na Macu albo czeka w kolejce.", "Gdy po zadaniu zostałoby mniej, Desk nie wysyła go do chmury. Praca zostaje na komputerze albo czeka w kolejce."],
  ["Każde zużywa limit tego samego konta co praca na Macu.", "Każde zużywa limit tego samego konta co praca na komputerze."],
  ["Chmura zastępuje pracę na Macu, nie dokłada jej. Jedno zadanie to jeden agent w jednym miejscu, a po błędzie Desk próbuje najwyżej raz.", "Chmura zastępuje pracę na komputerze, nie dokłada jej. Jedno zadanie to jeden agent w jednym miejscu, a po błędzie Desk próbuje najwyżej raz."],
  ["Kod nie wychodzi z tego Maca.", "Kod nie wychodzi z tego komputera."],
  ["Wychodzi z Maca", "Wychodzi z komputera"],
  ["Zostaje na Macu", "Zostaje na komputerze"],
  ["To zadanie wymaga tego Maca.", "To zadanie wymaga tego komputera."],
  ["Kod tego projektu nie wychodzi z tego Maca. Zgodę możesz dać tylko Ty, osobno dla projektu.", "Kod tego projektu nie wychodzi z tego komputera. Zgodę możesz dać tylko Ty, osobno dla projektu."],
  ["Wybierz innego agenta albo tego Maca.", "Wybierz innego agenta albo ten komputer."],
  ["Twój wybór: ten Mac", "Twój wybór: ten komputer"],
  ["Desk wybrał: ten Mac", "Desk wybrał: ten komputer"],
  ["Desk wybrał: ten Mac, w kolejce", "Desk wybrał: ten komputer, w kolejce"],
  ["Mac jest zajęty, więc zadanie ruszy, gdy zwolni się miejsce.", "Komputer jest zajęty, więc zadanie ruszy, gdy zwolni się miejsce."],
  ["Kod nie wychodzi z Maca.", "Kod nie wychodzi z komputera."],
  ["Mac ma wolne miejsce, więc chmura nie jest potrzebna.", "Komputer ma wolne miejsce, więc chmura nie jest potrzebna."],
  ["Ten projekt nie ma zgody na chmurę, więc kod nie wychodzi z Maca.", "Ten projekt nie ma zgody na chmurę, więc kod nie wychodzi z komputera."],
  ["{service} w chmurze zużywa wyraźnie więcej limitu niż na Macu.", "{service} w chmurze zużywa wyraźnie więcej limitu niż na komputerze."],
  ["Mac jest zajęty, zadanie nadaje się do chmury, a {service} ma zapas limitu.", "Komputer jest zajęty, zadanie nadaje się do chmury, a {service} ma zapas limitu."],
  ["Mac był zajęty, a {service} miał zapas limitu.", "Komputer był zajęty, a {service} miał zapas limitu."],
  ["Przeniesienie zatrzyma agenta w chmurze i zacznie zadanie od nowa na Macu.", "Przeniesienie zatrzyma agenta w chmurze i zacznie zadanie od nowa na komputerze."],
  ["Przenieś na tego Maca", "Przenieś na ten komputer"],
  ["Zrób na tym Macu", "Zrób na tym komputerze"],
  ["Mac i chmura mają wspólny limit, więc przeniesienie na Maca nie pomoże.", "Komputer i chmura mają wspólny limit, więc przeniesienie na komputer nie pomoże."],
  ["Sesja przeniesiona na tego Maca.", "Sesja przeniesiona na ten komputer."],
  ["Miejsca na Macu są zajęte. Zadania, które mogą, idą do chmury.", { pl: "Miejsca na komputerze są zajęte. Zadania, które mogą, idą do chmury.", en: "The places on the computer are taken. Tasks that can, go to the cloud." }],
]);

// Off macOS and Windows (where Desk takes no pictures of the screen yet), it clicks on a command and no agent looks.
const blindElsewhere = new Map<string, string | { pl: string; en: string }>([
  ["Klikanie i ekran (wymaga zgód macOS)", { pl: "Klikanie i pisanie na polecenie", en: "Clicking and typing on your command" }],
  ["Agent proponuje:", { pl: "Czy zrobić to?", en: "Do this?" }],
  ["Kliknij (Zezwól)", { pl: "Zezwól", en: "Allow" }],
  ["Kto klika (gdy mu każesz)", { pl: "Klikanie na polecenie", en: "Clicking on your command" }],
  ["Agent proponuje kliknięcia, a klika dopiero po Twojej zgodzie. Wybierz model z obrazem:", {
    pl: "Uruchom klikanie, a potem powiedz albo napisz: „kliknij Zapisz”. Desk klika w oknie na wierzchu, a gdy na wierzchu jest Desk, w oknie tuż pod nim.",
    en: "Start clicking, then say or write in Polish: “kliknij Zapisz” (click Save). Desk clicks in the window in front, or in the one right under it when Desk is in front.",
  }],
  ["Agent słucha, widzi ekran i proponuje działania — klika dopiero, gdy pozwolisz albo mu każesz.", { pl: "Rozmawiasz z agentem głosem.", en: "You talk with an agent by voice." }],
  ["Gdy włączone, agent widzi ekran i pyta zanim kliknie. Gdy wyłączone, działa sam głos w tle.", {
    pl: "Na tym systemie Desk nie robi jeszcze zrzutów ekranu, więc agent w rozmowie go nie widzi.", en: "On this system Desk does not take pictures of the screen yet, so the agent does not see it in a conversation.",
  }],
]);

const computerIn = (english: string) => english
  .replace(/\b([Tt])h(is|e) Mac\b/g, "$1h$2 computer").replace(/\bReverb(-TTS)?\b/g, "Piper");

/** Has other words on Windows and Linux. */
export const isPortable = (literal: string) => portable.has(literal) || elsewhere.has(literal) || blindElsewhere.has(literal);

const onWindows = () => typeof navigator !== "undefined" && /^win/i.test(navigator.platform ?? "");

export function screenTranslator(lang: Lang, mac = isMac(), windows = onWindows()) {
  const tr = makeTr(lang);
  if (mac) return tr;
  return (literal: string) => {
    const key = portable.get(literal);
    if (key) return translate(lang, key);
    const other = (!windows ? blindElsewhere.get(literal) : undefined) ?? elsewhere.get(literal);
    if (typeof other === "string") return lang === "pl" ? other : computerIn(tr(literal));
    return other ? other[lang] : fmtHint(tr(literal), false);
  };
}
