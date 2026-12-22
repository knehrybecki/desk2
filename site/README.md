# Strona do pobierania Deska

Strona `hejdesk.pages.dev` po polsku i angielsku. Teksty są w `strings.mjs`, a linki do plików skrypt `app.js` bierze z najnowszego wydania na GitHubie, więc nowa wersja Deska nie wymaga zmian na stronie.

```bash
node site/build.mjs                                              # buduje site/dist
python3 -m http.server 1438 -d site/dist                         # podgląd
npx wrangler pages deploy site/dist --project-name hejdesk       # publikacja, tylko za zgodą właściciela
```
