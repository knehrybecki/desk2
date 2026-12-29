# Makieta: kilka komputerów w telefonie

Prawdziwa aplikacja telefonu na zmyślonych komputerach, zbudowana sposobem z `../telefon-2`. Kod aplikacji jest nietknięty: nowe części wchodzą dopiero przy budowaniu. Opis i plan: `../../badania/telefon-kilka-komputerow.md`.

| Plik | Co robi |
| --- | --- |
| `scenes.js` | telefony, stany, droga do każdego i opisy |
| `fleet.ts`, `computers.ts` | zmyślone komputery: lista, stany i odpowiedzi |
| `parts.tsx` | nowe części, po polsku i angielsku |
| `plugin.mjs` | wstawia je w prawdziwe ekrany; zatrzymuje budowanie, gdy miejsce w kodzie się zmieniło |
| `start.tsx` | uruchamia aplikację albo rysuje zablokowany telefon |
| `page.html`, `build.mjs` | jeden plik HTML (ok. 1 MB, poza repozytorium); `PLAIN=1` buduje dzisiejszą aplikację |
| `shots.mjs` | zdjęcia pod zakazami artefaktu, Chrome bez okna; zgłasza brakujące przyciski, błędy, małe pola dotyku i wystawanie |
| `try.mjs` | klika i sprawdza, na który komputer poszły zgoda i wiadomość |

```sh
mkdir -p /tmp/tk/tools && (cd /tmp/tk/tools && npm init -y && npm install react-native-web@0.21)
node docs/mockups/telefon-komputery/build.mjs /tmp/tk
node docs/mockups/telefon-komputery/shots.mjs /tmp/tk . android,iphone obsidian,light 1 pl,en
node docs/mockups/telefon-komputery/try.mjs /tmp/tk
```

`first.jpg` w folderze roboczym to obraz pokazywany, zanim ruszy skrypt. Przewijana wersja B („obok siebie, pięć”) zgłasza „wystaje”: to celowe.

`parts.tsx` to rysunek, nie kod do przeniesienia.
