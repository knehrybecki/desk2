# Strona do pobierania Deska

Strona `hejdesk.pages.dev` po polsku i angielsku. Teksty są w `strings.mjs`, a linki do plików skrypt `app.js` bierze z najnowszego wydania na GitHubie, więc nowa wersja Deska nie wymaga zmian na stronie. GitHub odpowiada jednej sieci tylko 60 razy na godzinę, dlatego strona ma też wbudowaną listę plików z dnia publikacji: po wydaniu nowej wersji zbuduj ją i opublikuj jeszcze raz.

Telefony nie mają na stronie pliku do pobrania. Androida instaluje się tylko z Google Play, więc plików APK strona nie pokazuje (w wydaniach `mobile-v*` na GitHubie zostają, bo z nich aktualizuje się już zainstalowana aplikacja). Testerzy z iPhonem zapisują się w TestFlight. Publiczny link (`https://testflight.apple.com/join/...`, App Store Connect → TestFlight → grupa zewnętrzna) wpisz do stałej `testflight` w `build.mjs` i opublikuj stronę jeszcze raz. Dopóki jest pusta, strona pokazuje „Zapisy wkrótce”. Adresy obu testów sprawdza też `build.test.mjs`: po zmianie któregoś popraw go i tam.

Test na Androidzie: chętni zgłaszają adres Gmail w Formularzu Google, a właściciel dopisuje go do testu wewnętrznego w Google Play. Link do formularza (`https://forms.gle/...` albo `https://docs.google.com/forms/.../viewform`, przycisk „Wyślij” → link; nie adres edycji `/edit`) wpisz do stałej `androidTest` w `build.mjs` i opublikuj stronę jeszcze raz. Na telefonie z Androidem to jest główny przycisk strony. Dopóki stała jest pusta, przy Androidzie stoi „Zapisy wkrótce”. Formularz ma być otwarty dla osób spoza firmy. Linku do testu w Google Play ani adresów e-mail testerów na stronę nie wpisujemy.

Polityka prywatności: strony `/prywatnosc/` i `/en/privacy/` powstają z `docs/play-store/privacy-policy.pl.md` i `.en.md`. Prowadzą do nich linki w aplikacji na telefon. Nazwa administratora i e-mail nie są w publicznym repo: budowanie bierze je z pliku `~/.desk-release/policy-controller.json` (`{"name": "...", "email": "..."}`, inny plik wskazuje `DESK_POLICY_CONTROLLER`). Bez niego strona się nie zbuduje, bo publikacja zastępuje całą stronę i polityka by zniknęła. Po zmianie tekstu zmień też datę w obu plikach.

```bash
node --test site/build.test.mjs                                  # testy
node site/build.mjs                                              # buduje site/dist
python3 -m http.server 1438 -d site/dist                         # podgląd
npx wrangler pages deploy site/dist --project-name hejdesk --branch main   # publikacja, tylko za zgodą właściciela; bez --branch main wychodzi sam podgląd
```
