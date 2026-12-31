# Sterowanie komputerem na Linuksie (X11 / Wayland): raport z próby

Data: 30.12.2026  
Gałąź: `wf/computer/linux` (baza: `main` / `f4f2f77f`)  
Środowisko próby: Google Colab (Ubuntu 24.04 x86_64, `Xvfb :99 1280x800x24 +extension XTEST`, `openbox`, `dbus-run-session`, `at-spi-bus-launcher`, dwa natywne okna GTK3/GIO — jedno jako zwykły użytkownik `desktest`, drugie jako `root`).

## 1. Testy jednostkowe i typowanie

| Zestaw | Wynik | Szczegóły |
| --- | --- | --- |
| `cargo check --lib --tests` (Linux) | OK | 0 błędów |
| `cargo test --lib screen::` (Linux) | **75 passed, 0 failed** | `linux_logic`, `programs`, `keys`, `guard`, `quick::cross`, `quick::judge`, `capture`, `frame`, `input_target` |
| `cargo test --lib computer::` (Linux) | **12 passed, 0 failed** (1 `ignored` — żywa próba X11) | state machine zgód, `local_gesture`, `computer::linux` |
| Frontend `tsc --noEmit` (`packages/protocol`, `apps/desktop`) | OK | 0 błędów |
| Frontend Vitest (`BrowserComputerSection.test.tsx`, `computer.test.ts`, `layoutSpacing.test.ts`) | **385 passed, 0 failed** | w tym testy UI dla Linux X11, Linux Wayland (PL i EN) oraz spójności odstępów |

## 2. Żywa próba na X11 (`computer::linux::tests::live_x11_end_to_end`)

Uruchomiona jako nieuprzywilejowany użytkownik `desktest` w sesji X11 (`DISPLAY=:99`, `XDG_SESSION_TYPE=x11`, bez `WAYLAND_DISPLAY`) wobec prawdziwego okna GTK3 (`org.example.X11Trial`, 520×380) oraz osobnego okna uruchomionego jako `root` (`org.example.RootWindow`). Czas wykonania: **4,42 s**, wynik: **1 passed, 0 failed**.

| Krok próby | Wynik | Zweryfikowany efekt |
| --- | --- | --- |
| Uprawnienia X11 (`computer::linux::permissions` i `screen::platform`) | OK | `supported=true`, `accessibility=true`, `screen_recording=true`, `input_monitoring=true`, `session="x11"`, `capabilities={read, click, stop}` |
| Odkrycie celu (`computer::linux::target("org.example.X11Trial")`) | OK | Dopasowanie po `_GTK_APPLICATION_ID`, zwrócony `Target { name: "Okno testowe X11", pid }` |
| Odczyt kontrolek AT-SPI2 + zrzut okna PNG (`observe(..., screenshot: true)`) | OK | 4 widoczne kontrolki (`AXStaticText`, 2× `AXButton`, `AXTextArea`), niepusty PNG **520×380** (15 862 B, bez niepotrzebnego powiększania) |
| Zrzut ekranu (`screen::linux::capture_screen`) | OK | Poprawny PNG **1280×800** zapisany pod blokadą `run_capture_with_fence` |
| Kliknięcie przycisku „Zapisz” (`Action::Click`) | OK | Wykonane w tle przez AT-SPI (`via: "accessibility"`), licznik kliknięć aplikacji: `clicks = 1` |
| Wpisanie polskich znaków UTF-8 (`Action::Type`) | OK | Wysłane przez X11 XTest z tymczasowym mapowaniem keysymów; aplikacja GTK3 odebrała dokładnie `zażółć gęślą jaźń` |
| Prawy klik, podwójny klik, przewijanie, skrót klawiszowy (`RightClick`, `DoubleClick`, `Scroll`, `Key`) | OK | Aplikacja potwierdziła `right_clicks >= 1`, `double_clicks >= 1`, `scrolls >= 1`, skrót `ctrl+a` przyjęty; `escape` odrzucony przez `refuse_stop_key` |
| Odmowa dla własnego okna Deska | OK | `check_pid_allowed(self_pid)` -> `Live nie może klikać ani wpisywać w oknach Desk.` |
| Odmowa dla chronionych aplikacji | OK | `target` odrzuca `keepassxc`, `gnome-terminal`, `desk`, `1password` |
| Odmowa dla okna roota / podniesionych uprawnień | OK | Dla realnego procesu `root` (`org.example.RootWindow`) zarówno `check_pid_allowed(root_pid)`, jak i `target("org.example.RootWindow")` zwracają: `To okno działa jako root (administrator). Desk go nie dotyka, zrób to samodzielnie.` |
| Odmowa dla pola hasła (`GtkEntry` z `visibility=false`, `Role::PasswordText`) | OK | Zrzut zablokowany (`Okno zawiera pole chronione. Zrzut jest zablokowany.`), pisanie zablokowane (`To pole hasła. Desk nic w nim nie wpisuje.`), pole hasła pozostało puste (`""`) |
| Odmowa przy zablokowanym ekranie (`org.freedesktop.ScreenSaver.GetActive() == true`) | OK | `require_unlocked_screen()` i `observe()` odrzucone: `Ekran jest zablokowany. Desk nic nie wykonał.` |

## 3. Wyłapane i naprawione problemy podczas próby na żywo

1. **Ukryte pole hasła w GTK3 (`State::Showing == false`):** GTK3 utrzymuje ukryte kontrolki (`gtk_widget_hide`) w drzewie dzieci AT-SPI bez stanu `Showing`. Sprawdzenie `PasswordText` przed `State::Showing` fałszywie blokowało zrzuty całego okna, mimo że pole hasła nie było widoczne. Naprawiono kolejność sprawdzeń w `computer/linux.rs` (spójnie ze `screen/linux.rs`).
2. **Niepotrzebne powiększanie małych okien w PNG:** `image::DynamicImage::thumbnail(1568, 1568)` powiększało okno 520×380 do 1568×1146 (445 KB zamiast 15,8 KB). Dodano warunek pomniejszania tylko gdy którykolwiek bok przekracza limit (`MAX_EDGE` / `WHOLE_EDGE`).

## 4. Ograniczenia (świadome i udokumentowane w UI)

- **Wayland:** celowo wyłącznie do odczytu (AT-SPI). Globalny hamulec `Esc Esc` X11 i weryfikacja okna pod punktem nie działają nad natywnymi oknami Wayland, dlatego klikanie, pisanie, zrzuty oraz `computer_control` są zablokowane z jasnym komunikatem w UI („Na Wayland Desk tylko czyta okna… Przy logowaniu wybierz sesję X11”).
- **Okna roota i innych użytkowników:** zawsze odrzucane (także gdy sam Desk działałby jako root); weryfikacja przez `/proc/<pid>/status` (`Uid:`) działa w trybie fail-closed.
- **Menedżery haseł na ekranie:** jeśli jakiekolwiek widoczne okno X11 należy do znanego menedżera haseł lub systemowego okna poświadczeń (`programs::keeps_secrets`), zrzuty ekranu i okna są blokowane.
- **Weryfikacja lokalna na Macu:** zgodnie z zasadą Deska Rust nie był kompilowany na Macu; kompilacja i testy Rusta zostały przeprowadzone na Linuksie (Colab), a macOS i Windows zweryfikuje Kierownik / CI po scaleniu.
