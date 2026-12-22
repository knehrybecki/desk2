# Powiadomienia na iPhone'a prosto przez Apple

**Cel:** powiadomienia mają działać same, bez adresu serwera, tokenu i dodatkowej aplikacji.

**Decyzja właściciela (22.12.2026):** iPhone przez Apple zamiast serwera ntfy wbudowanego w Deska.

## Rozważone drogi
1. **Mac → Apple → aplikacja Desk (wybrane).** Działa poza domem i bez pośredników. Wymaga klucza z płatnego konta, więc obcy użytkownik potrzebuje własnego klucza i własnej wersji aplikacji.
2. Serwer zgodny z ntfy w Desku. Na iPhonie potrzebuje aplikacji ntfy, adresu osiągalnego z telefonu i budzenia przez ntfy.sh. Może dojść później dla osób bez konta Apple.
3. Dołączony oficjalny serwer ntfy. Nie jest wspierany na macOS.

## Gotowe, gdy
- Dodanie pliku `.p8` to jedyne ustawienie na komputerze.
- iPhone zgłasza się sam po sparowaniu i zezwoleniu na powiadomienia; wyłączenie w Desku zostaje w mocy.
- Zgoda, koniec pracy, raport bota i telefon od agenta idą tą drogą, zgodnie z wyborem i ciszą nocną.
- Apple nie dostaje treści rozmów, nazw projektów ani ścieżek.
- Pola ntfy i e-mail są w „Zaawansowane”.
- „Wyślij próbne” mówi zrozumiale, co odpowiedziało Apple.

## Poza zakresem
Dzwonienie na pełnym ekranie przy zamkniętej aplikacji (PushKit i CallKit), serwer ntfy w Desku.
