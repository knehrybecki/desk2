# Gesty w całej aplikacji

## Włączenie i prywatność

W Opcje → Ogólne przełącznik **Gesty w całym Desk** zapisuje
`gesturesEnabled` w istniejących preferencjach. Domyślna wartość to `false`.
Wcześniejszy sam wybór trybu na ekranie Głos nie uruchamia kamery na nowym
starcie aplikacji bez tego włączenia. Wybranie Nasłuch lub Tryb desk na ekranie
Głos także włącza ten sam przełącznik. Wyłącz gesty, Zwykły Mac i Esc wyłączają
go, więc następny start nie przywraca kamery wbrew ostatniemu wyborowi.

`GestureProvider` przy głównym `Outlet` tworzy jeden `LiveGestures` na cały
czas życia aplikacji. Zmiana strony nie uruchamia ani nie zatrzymuje kamery.
Głos wyświetla stan, pozwala odsłonić podgląd i uczyć dłoń, ale nie jest
właścicielem silnika. Globalne akcje Kawa, Blokada i zmiana trybu korzystają
z istniejących reguł `gestures/deskActions.ts`.

Kamera jest używana wyłącznie po świadomym włączeniu. Rozpoznawanie gestów
ładuje model dłoni, bez modelu twarzy; `getUserMedia` ma `audio: false`.
Obraz nie jest wysyłany na serwer. Mały pasek na każdej stronie pokazuje stan
kamery, błędy i przycisk wyłączenia. Gdy okno jest schowane, ten pasek jest
schowany razem z oknem; systemowy wskaźnik użycia kamery pozostaje kontrolą
prywatności macOS. Nie dodajemy osobnej ukrytej kamery ani procesu.

## Blokada, uśpienie i ukryte okno

Ukrycie dropdownu nie jest uśpieniem ekranu. Silnik używa pojedynczego
ograniczonego timera (do 30 przebiegów/s w widocznym oknie, 10/s w ukrytym),
zamiast `requestAnimationFrame`, który przestaje działać w ukrytym oknie.
Nie gromadzi zaległych klatek.

Natywny moduł `gesture_environment.rs` obserwuje osobno uśpienie wyświetlacza,
uśpienie systemu, zmianę aktywnej sesji i blokadę ekranu. Wybudzenie jednego
nie kasuje drugiego powodu zatrzymania. Kamera gestów zatrzymuje się także
przy blokadzie samego Desk. Przy starcie nie ruszy, zanim natywny stan będzie
znany; opóźniona odpowiedź nie cofnie nowszego zdarzenia. Błąd odczytu stanu
zatrzymuje gesty i pozostawia widoczny komunikat z ponowieniem. Niezależne
istniejące funkcje ekranu blokady nie są częścią tej zmiany.

`backgroundThrottling: disabled` dotyczy tylko głównego okna. W przypiętej
wersji Wry to ustawienie korzysta z `WKInactiveSchedulingPolicy::None`
na **macOS 14 i nowszych**. Na starszym macOS działanie gestów w ukrytym oknie
nie jest potwierdzone; konfiguracja nie zmienia minimalnej wersji całej aplikacji.

## Zgoda na kamerę i weryfikacja WKWebView

Sprawdzone źródła dokładnych zależności z `Cargo.lock`:

- Tauri 2.12.5: `src/webview/mod.rs`, `on_permission_request`, oraz
  `src/app.rs`, globalny handler uprawnień.
- Wry 0.57.1:
  `src/wkwebview/class/wry_web_view_ui_delegate.rs` implementuje
  `requestMediaCapturePermissionForOrigin`; `PermissionResponse::Default`
  oznacza decyzję `Prompt`, nie automatyczne udzielenie dostępu.
- Wry 0.57.1: `src/wkwebview/mod.rs` ustawia harmonogram ukrytego widoku dla
  macOS 14+. Tao w tej blokadzie zależności ma wersję 0.37.2.
- Projekt ma już `NSCameraUsageDescription` w `Info.plist` oraz uprawnienie
  kamery w `Entitlements.plist`.

Handler kamery dopuszcza zwykły systemowy przebieg pytania tylko z głównego,
lokalnego widoku aplikacji (lub lokalnego adresu developerskiego w debug).
Inne okna i zdalne strony nie otrzymują zgody tym handlerem. Nie zwracamy
`Allow`, nie obchodzimy odmowy ani nie zerujemy zapisanej decyzji.
macOS/WebKit zapamiętuje zgodę lub odmowę zgodnie ze swoimi regułami; nawigacja
w Desk nie ponawia prośby. Po odmowie lub braku kamery jest widoczny stan,
przycisk Ustawienia systemowe i jawne Spróbuj ponownie. Odmowa kamery jest
pokazana bez czekania na pobranie lub kompilację modeli.

Weryfikacja obejmuje źródła przypiętych zależności, kompilację natywnego
handlera i testy na atrapach. **Nie uruchamiano Desk ani prawdziwej kamery**.
Testy nie dowodzą zachowania rzeczywistego okna WKWebView, uprawnień TCC,
sterownika kamery, systemowego wskaźnika prywatności ani harmonogramu GPU.

## Sprawdzenie na żywo przez właściciela

1. W systemie z kamerą, bez nadanej zgody, włączyć gesty w Opcjach. Powinno
   pojawić się systemowe pytanie; odmowa ma dać komunikat i Ustawienia systemowe.
2. Nadać zgodę i wybrać Spróbuj ponownie. Pasek pokazuje Kamera włączona.
   Sprawdzić Kawa, Blokada i otwartą dłoń na Start, Sesje, Opcje i Głos.
3. Schować dropdown na macOS 14+. Kamera i gesty pozostają aktywne, nie pojawia
   się nowe pytanie o zgodę; odsłonięcie okna pokazuje ten sam stan.
4. Uśpić ekran, zablokować system oraz osobno zablokować Desk. Gesty nie wykonują
   akcji. Po odblokowaniu/wybudzeniu wracają tylko, jeśli były włączone.
5. Wyłączyć gesty i ponownie uruchomić aplikację. Kamera pozostaje wyłączona.
   Odłączyć kamerę i sprawdzić komunikat braku urządzenia zamiast udawanego sukcesu.

Testy jednostkowe nie otwierają kamery ani mikrofonu. `global.test.tsx` renderuje
prawdziwy Shell z atrapą rozpoznawania i nawigacją między stronami;
`live.test.ts` sprawdza realny cykl silnika, `vision.test.ts` syntetyczne media,
a `glos.gestures.test.ts` synchronizację ekranu z globalnym zatrzymaniem.
