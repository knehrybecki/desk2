// Nakładka dyktowania: te same funkcje rysują stronę przy budowaniu i potem w przeglądarce.
export const BARS = 56;
export const SAID = "Cześć, zamówienie jest już spakowane i jutro rano wyjedzie do klienta.";
export const LONG = "Cześć, zamówienie jest już spakowane i jutro rano wyjedzie do klienta. Kurier zadzwoni pół godziny wcześniej, a gdyby nikogo nie było, zostawi paczkę w punkcie przy rynku i wyśle kod SMS-em.";
export const KEYS = {
  mac: { hold: "Fn", paste: "⌘V", app: "Komunikator" },
  win: { hold: "Prawy Ctrl", paste: "Ctrl+V", app: "Komunikator" },
  linux: { hold: "Prawy Ctrl", paste: "Ctrl+V", app: "Komunikator" },
};

const svg = (path, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICON = {
  done: svg('<path d="m4.500 12.800 4.700 4.700L19.500 7"/>'),
  copied: svg('<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"/>'),
  cross: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  nomic: svg('<path d="M3 3l18 18M9 9v3a3 3 0 0 0 4.500 2.600M15 10V6a3 3 0 0 0-5.700-1.300M6 11v1a6 6 0 0 0 9 5.200M18 11v1c0 .700-.100 1.300-.300 1.900M12 18v3"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
};
const kbd = (text) => `<kbd>${text}</kbd>`;
const words = (n) => `${n} ${n === 1 ? "słowo" : n % 10 > 1 && n % 10 < 5 && (n < 12 || n > 14) ? "słowa" : "słów"}`;
export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** Kształt fali na obrazku bez skryptów i przy ograniczonym ruchu. */
export const still = (i) => Math.max(0.1, Math.abs(Math.sin(i * 0.52) * Math.sin(i * 0.17 + 0.6)) * (i < 8 ? 0.25 : 1));

/** Co mówi nakładka w danym stanie. `o`: enter, copy, os, text, secs. */
export function saying(st, o) {
  const k = KEYS[o.os];
  const extra = o.enter && o.copy ? " z Enterem, kopia w schowku" : o.enter ? " i naciśnięto Enter" : o.copy ? ", kopia w schowku" : "";
  return {
    start: { icon: "", title: "Włączam mikrofon", text: "", ghost: "Mów, gdy ruszy fala", hint: `Trzymaj ${kbd(k.hold)}` },
    listen: { icon: "", title: "Słucham", text: o.text, ghost: "Powiedz, co wpisać", hint: `Puść ${kbd(k.hold)}, żeby wpisać` },
    pause: { icon: "", title: "Słucham dalej", text: o.text, ghost: "", hint: `Puść ${kbd(k.hold)}, żeby skończyć` },
    work: { icon: "", title: "Rozpoznaję mowę", text: o.text, ghost: "", hint: "Zaraz wpiszę" },
    done: { icon: "done", title: `Wpisano${extra}`, line: `${words(o.text.split(/\s+/).filter(Boolean).length)}, ${clock(o.secs)}` },
    copied: { icon: "copied", title: "Tekst czeka w schowku", line: `To okno nie przyjęło tekstu. Wklej go: ${kbd(k.paste)}` },
    unheard: { icon: "cross", title: "Nie dosłyszałem", line: "Nagranie jeszcze jest, można rozpoznać je drugi raz.", acts: ["Rozpoznaj ponownie", "Zamknij"] },
    nomic: { icon: "nomic", title: "Brak dostępu do mikrofonu", line: o.os === "mac" ? "Włącz Desk w Prywatność i ochrona, Mikrofon." : "Włącz mikrofon dla aplikacji w ustawieniach systemu.", acts: ["Otwórz ustawienia", "Zamknij"] },
    nodev: { icon: "nomic", title: "Nie widzę mikrofonu", line: "Podłącz mikrofon albo wybierz go w ustawieniach dźwięku.", acts: ["Ustawienia dźwięku", "Zamknij"] },
    pass: { icon: "lock", title: "To pole hasła", line: "Desk nic tu nie wpisał i niczego nie skopiował." },
  }[st];
}

const talks = (st) => ["start", "listen", "pause", "work"].includes(st);
/** Wnętrze nakładki. */
export function overlay(st, o) {
  const s = saying(st, o);
  const light = '<span class="dk-light" aria-hidden="true"><i></i><i></i><i></i></span>';
  if (!talks(st)) {
    return `${light}<div class="dk-msg"><span class="dk-ico">${ICON[s.icon]}</span><div><b>${s.title}</b><p>${s.line}</p></div></div>${s.acts ? `<div class="dk-acts"><button type="button" class="dk-b is-main">${s.acts[0]}</button><button type="button" class="dk-b">${s.acts[1]}</button></div>` : ""}`;
  }
  const bars = Array.from({ length: BARS }, (_, i) => `<i style="transform:scaleY(${(st === "listen" ? still(i) : 0.1).toFixed(2)})"></i>`).join("");
  const will = [o.enter ? `${kbd("Enter")}` : "", o.copy ? `<span class="dk-copy">${ICON.copied.replace(/(width|height)="16"/g, '$1="12"')}kopia</span>` : ""].join("");
  return `${light}<div class="dk-top"><span class="dk-who"><span class="dk-sign"></span><b>${s.title}</b></span><span class="dk-clock">${st === "start" ? "" : clock(o.secs)}</span></div>
<div class="dk-wave" aria-hidden="true">${bars}</div>
<div class="dk-words"><p>${s.text || `<span class="dk-ghost">${s.ghost}</span>`}</p></div>
<div class="dk-foot"><span>${s.hint}</span><span class="dk-to"><span class="dk-app">do: ${KEYS[o.os].app}</span>${will}</span></div>`;
}

/** To samo dziś: pasek nad systemem i pigułka w oknie, znaczniki z `routes/bar.tsx` i `FnHoldIndicator.tsx`. */
export function today(st, o) {
  const shown = { listen: ["listening", o.text || "Słucham", "Puść Fn, żeby wpisać"], work: ["recognizing", o.text || "Rozpoznaję mowę", o.text ? "Rozpoznaję mowę" : ""] }[st];
  const why = {
    start: "Nic nie widać, dopóki mikrofon się nie włączy. U Ciebie trwało to zwykle około sekundy.",
    pause: "Po sekundzie ciszy nakładka znika, choć mikrofon dalej słucha.",
    done: "Nakładka po prostu znika. „Wpisano” pokazuje się tylko w oknie Deska.",
    copied: "Nakładka znika. Że tekst jest w schowku, mówi tylko okno Deska.",
    unheard: "Nakładka znika, a powód stoi tylko w oknie Deska. Ponowienia tu nie ma.",
    nomic: "Nakładka się nie pokazuje. Komunikat jest tylko w oknie Deska.",
    nodev: "Nakładka się nie pokazuje. Komunikat jest tylko w oknie Deska.",
    pass: "Nakładka znika. Komunikat jest tylko w oknie Deska.",
  }[st];
  if (!shown) return `<div class="now-none"><b>Dziś w tym stanie</b><p>${why}</p></div>`;
  const wave = (name) => `<span class="${name}" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>`;
  const [phase, text, hint] = shown;
  return `<p class="now-cap">Nad systemem</p><div class="now-bar" data-theme="obsidian"><div class="pk" data-mode="quick" data-listening="true" style="--pk-top:32px"><div class="pk-shape" style="width:540px"><div class="pk-large"><div class="pk-ears"><span>${KEYS[o.os].app}</span><div class="pk-corner"><span class="pk-who">Dyktowanie</span></div></div><div class="pk-body"><div class="pk-line">${wave("pk-wave")}<div class="pk-text"><h2 class="pk-big">${text}</h2>${hint ? `<p class="pk-sub">${hint}</p>` : ""}</div></div></div></div></div></div></div>
<p class="now-cap">Jednocześnie w oknie Deska</p><div class="now-pill"><div class="fn-hold-pill" data-phase="${phase}" style="--fn-level:.55">${wave("fn-hold-wave")}<span class="fn-hold-body"><span class="fn-hold-text">${text}</span><span class="fn-hold-hint">Dyktowanie${hint ? ` · ${hint}` : ""}</span></span></div></div>`;
}
