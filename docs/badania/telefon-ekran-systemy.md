# Ekran komputera na telefonie: Windows i Linux

Data: 31.12.2026. Gałąź `wf/telefon/ekran-win-linux`.

## Co działa

| System | Obraz | Mysz, przewijanie, pisanie | Odblokowanie |
| --- | --- | --- | --- |
| macOS | tak (jak dotąd) | tak | tak |
| Windows | tak | tak | nie (niżej) |
| Linux X11 | tak | tak | tak, gdy blokadę ekranu zgłasza pulpit albo `logind` |
| Linux Wayland | nie | nie | nie (niżej) |

Telefon dostaje `seesScreen`, `controls`, `unlocks` i `screenLimit` z tego, co dany system potrafi (`screen::phone_abilities`).

Ręka telefonu to ręka właściciela, tak jak na Macu: nie ma blokad agenta (pola haseł, menedżery haseł, własne okna Deska, `Esc Esc`). Zostaje to, czego nie przepuszcza sam system.

## Windows: czego system nie przepuszcza

- **Ekran blokady i pytanie UAC** stoją na osobnym pulpicie (`Winlogon`). Zwykły program nie zrobi mu zdjęcia i nic na nim nie wpisze.
- **Okna uruchomione jako administrator** (gdy Desk nim nie jest): Windows po cichu odrzuca kliknięcia i klawisze (UIPI). Desk mówi to wprost zamiast udawać, że zadziałało. Gdy takie okno jest na wierzchu, Windows nie pozwala nawet ruszyć kursorem (sprawdzone 31.12: `SendInput` i `SetCursorPos` nic nie robią), więc z telefonu nie dałoby się z niego wyjść. Dlatego przy pierwszym ruchu palcem Desk przenosi fokus na pulpit, tak jak kliknięcie obok okna. Do samego okna nic nie idzie.
- **Zasłona blokady** (przed polem hasła) stoi jeszcze na pulpicie użytkownika, więc Desk pyta system, czy sesja jest zablokowana, i wtedy nic nie wysyła.

### Odblokowanie z telefonu: co byłoby potrzebne

Nie zbudowane. Potrzebne jest jedno z dwóch:

1. **Dostawca poświadczeń** (Credential Provider): biblioteka DLL ładowana przez ekran logowania jako SYSTEM, która dostaje hasło od Deska i loguje nim użytkownika. To droga przewidziana przez Microsoft.
2. **Usługa działająca jako SYSTEM**, która uruchamia pomocnika na pulpicie `Winlogon` i wpisuje hasło.

Ryzyka obu:

- kod z najwyższymi prawami, do którego prowadzi droga z internetu (telefon → Desk → usługa). Błąd w nim oddaje cały komputer;
- instalacja wymaga administratora, a aktualizacja Deska musiałaby podnosić uprawnienia;
- błąd w dostawcy poświadczeń potrafi zablokować logowanie do Windowsa (ratunek: tryb awaryjny);
- antywirusy traktują takie elementy podejrzliwie, a plik trzeba podpisać.

**Decyzja należy do właściciela.** Zalecenie: nie robić. Zamiast tego Kawa trzyma komputer obudzonym, a kto chce pracować z telefonu, ustawia w Windowsie dłuższy czas do blokady.

## Linux: odblokowanie na X11

Desk budzi ekran, czyści pole i wpisuje hasło przez XTest, tak jak na Macu (trzy złe hasła i koniec prób). Działa, gdy:

- pulpit odpowiada na `org.freedesktop.ScreenSaver` (albo GNOME, Cinnamon, MATE, Xfce) lub `logind` ma ustawione `LockedHint`. Blokady typu `i3lock` czy `slock` tego nie zgłaszają: Desk nie wie, że ekran jest zablokowany, i telefon nie pokaże przycisku „Odblokuj”;
- pole hasła na ekranie blokady przyjmuje zdarzenia XTest, jak każde zwykłe pole. Sprawdzone na zastępczym ekranie blokady; na prawdziwych ekranach GNOME i KDE jeszcze nie.

## Jak sprawdzone (31.12.2026)

Próba wołała wprost to, co wołają akcje telefonu (`remote_hand::act` i `look`, `phone_unlock`), bez aplikacji Desk i bez telefonu.

- **Windows 11** (maszyna wirtualna ARM64, program x86-64, ekran 2584×1544 przy skali 200%): obraz, polskie litery, kliknięcie w pokazane miejsce, podwójne i prawe kliknięcie, przewijanie, przeciąganie, skróty z Ctrl, okno administratora, zablokowany ekran.
- **Linux X11** (Xvfb 1280×800 z openboxem, okno GTK): to samo oraz Caps Lock, dwa monitory (`xrandr --setmonitor`) i odblokowanie na zastępczym ekranie blokady.
- **Nie sprawdzone:** całość z prawdziwym telefonem, kilka monitorów i skale inne niż 200% na Windowsie, prawdziwe pulpity GNOME i KDE, budowanie na macOS.

## Linux Wayland: co stoi na drodze

Wayland nie pozwala programowi ani patrzeć na ekran, ani ruszać myszą. Jedyna droga to portale `xdg-desktop-portal`:

- **`RemoteDesktop`** (mysz i klawiatura: `NotifyPointerMotion`, `NotifyPointerButton`, `NotifyPointerAxis`, `NotifyKeyboardKeysym`),
- **`ScreenCast`** w tej samej sesji (obraz jako strumień PipeWire).

Przeszkody:

1. **Zgoda na komputerze.** Przy pierwszym użyciu portal pyta okienkiem na ekranie komputera. Od wersji 2 można zapamiętać zgodę (`persist_mode`, `restore_token`, token jednorazowy, po każdym starcie nowy). Zgodę trzeba więc dać zawczasu, przy biurku. W KDE bywały błędy z pamiętaniem po restarcie.
2. **Obraz wymaga PipeWire.** Potrzebna jest nowa biblioteka natywna (`pipewire` dla Rusta, `libpipewire-0.3-dev` przy budowaniu i w paczkach) albo uruchamianie `gst-launch`. To największa część pracy.
3. **Nie każdy pulpit.** GNOME i KDE mają oba portale. Kompozytory wlroots (Sway, Hyprland) dają zwykle tylko `ScreenCast`, więc tam zostałby sam podgląd (niesprawdzone).
4. **Ekran zablokowany:** portale nie działają na ekranie blokady, więc odblokowania na Waylandzie nie będzie.
5. **Próba.** Nie da się jej zrobić na wirtualnym serwerze X. Trzeba prawdziwej sesji GNOME i KDE, np. na maszynie „Desk Linux”.

### Plan

1. Próba na „Desk Linux” (GNOME Wayland): sesja `RemoteDesktop` + `ScreenCast` przez `zbus` (już jest w projekcie), zapamiętanie tokena.
2. Sama ręka (mysz, klawisze): osobna implementacja `screen::remote_hand::Hand`. Mała praca.
3. Obraz z PipeWire: jedna klatka na żądanie telefonu, z tym samym zmniejszaniem i JPEG.
4. Ustawienia na komputerze: przycisk „Zezwól na ekran z telefonu”, który otwiera pytanie portalu, gdy właściciel siedzi przy komputerze.

Do tego czasu telefon na Waylandzie mówi, że podglądu i sterowania nie ma, i że działają w sesji X11.
