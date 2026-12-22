# Strona do pobierania Deska

Strona `hejdesk.pages.dev` po polsku i angielsku. Teksty są w `strings.mjs`, a linki do plików skrypt `app.js` bierze z najnowszego wydania na GitHubie, więc nowa wersja Deska nie wymaga zmian na stronie. GitHub odpowiada jednej sieci tylko 60 razy na godzinę, dlatego strona ma też wbudowaną listę plików z dnia publikacji: po wydaniu nowej wersji zbuduj ją i opublikuj jeszcze raz.

iPhone nie ma pliku do pobrania: testerzy zapisują się w TestFlight. Publiczny link (`https://testflight.apple.com/join/...`, App Store Connect → TestFlight → grupa zewnętrzna) wpisz do stałej `testflight` w `build.mjs` i opublikuj stronę jeszcze raz. Dopóki jest pusta, strona pokazuje „Zapisy wkrótce”.

```bash
node site/build.mjs                                              # buduje site/dist
python3 -m http.server 1438 -d site/dist                         # podgląd
npx wrangler pages deploy site/dist --project-name hejdesk       # publikacja, tylko za zgodą właściciela
```
