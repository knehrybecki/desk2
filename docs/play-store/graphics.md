# Grafiki do sklepu

Wymiary sprawdzone 24.12.2026 w [pomocy Play Console](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en).

| Grafika | Wymagana | Wymiary i format | Co jest w repo | Co zrobić |
| --- | --- | --- | --- | --- |
| Ikona | tak | 512 × 512 px, 32-bitowy PNG z kanałem alfa, do 1024 KB | `apps/mobile/assets/icon.png` 1024 × 1024 | zmniejszyć do 512 × 512 i zapisać w wymaganym formacie |
| Grafika główna (feature graphic) | tak | 1024 × 500 px, JPEG lub 24-bitowy PNG bez alfy | brak; `site/assets/share-pl.jpg` i `share-en.jpg` mają 1200 × 630 | zaprojektować |
| Zrzuty z telefonu | tak, 2–8 | PNG (24 bity, bez alfy) lub JPEG, do 8 MB, bok 320–3840 px, dłuższy bok najwyżej 2,3 razy dłuższy od krótszego | brak; `docs/screenshots/` pokazuje program na komputerze, 1440 × 900 | zrobić na telefonie lub emulatorze |
| Zrzuty z tabletu | nie | co najmniej 4, bok 1080–7680 px, 16:9 lub 9:16 | brak | pominąć na start |
| Zrzuty ze składanego telefonu | nie | 3–8, bok 960–3840 px | brak | pominąć na start |
| Film w sklepie | nie | link do YouTube | brak | pominąć na start |

## Zrzuty z telefonu

Google poleca co najmniej 4 zrzuty 1080 × 1920 px (9:16). Wysokie ekrany telefonów, na przykład 1080 × 2400, mają proporcję 2,22, więc mieszczą się w limicie 2,3.

Propozycja kolejności:

1. Start: co pracuje i co czeka na odpowiedź
2. Rozmowa z agentem
3. Prośba o zgodę
4. Ekran komputera ze sterowaniem
5. Boty
6. Prawa telefonu

Zrób je na danych przykładowych: bez prawdziwych projektów, nazw komputerów, botów i kont. Wyczyść pasek powiadomień. Osobny zestaw po polsku i po angielsku.

## Osobno: film dla recenzenta

Do deklaracji usługi w tle Google wymaga linku do filmu. To nie jest film ze sklepu. Scenariusz jest w [declarations.md](declarations.md).
