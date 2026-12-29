# Makieta: kilka komputerów w telefonie

Prawdziwa aplikacja telefonu na zmyślonych komputerach, zbudowana sposobem z `../telefon-2`. Makieta przyjęta 29.12.2026. Etapy 1 i 2 są już w aplikacji, więc `build.mjs` pokazuje teraz jej prawdziwy kod. Opis i plan: `../../badania/telefon-kilka-komputerow.md`.

| Plik | Co robi |
| --- | --- |
| `scenes.js` | telefony, stany, droga do każdego i opisy |
| `fleet.ts`, `computers.ts` | zmyślone komputery: lista, stany i odpowiedzi |
| `parts.tsx` | nowe części, po polsku i angielsku |
| `plugin.mjs` | wstawiał je w ekrany sprzed budowy (`INSERT=1`, tylko na kodzie `ce7e5aaa`) |
| `start.tsx` | uruchamia aplikację albo rysuje zablokowany telefon |
| `page.html`, `build.mjs` | jeden plik HTML (ok. 1 MB, poza repozytorium) |
| `shots.mjs` | zdjęcia pod zakazami artefaktu, Chrome bez okna; zgłasza brakujące przyciski, błędy, małe pola dotyku i wystawanie |
| `try.mjs` | klika i sprawdza, na który komputer poszły zgoda i wiadomość |

```sh
mkdir -p /tmp/tk/tools && (cd /tmp/tk/tools && npm init -y && npm install react-native-web@0.21)
node docs/mockups/telefon-komputery/build.mjs /tmp/tk
node docs/mockups/telefon-komputery/shots.mjs /tmp/tk . android,iphone obsidian,light 1 pl,en
node docs/mockups/telefon-komputery/try.mjs /tmp/tk
```

`first.jpg` w folderze roboczym to obraz pokazywany, zanim ruszy skrypt. Przewijana wersja B („obok siebie, pięć”) zgłasza „wystaje”: to celowe.

Stany „Na zablokowanym telefonie”, „Agent dzwoni z drugiego” i wersja B to dalej rysunek: powiadomienia i dzwonienie są w etapie 3.
