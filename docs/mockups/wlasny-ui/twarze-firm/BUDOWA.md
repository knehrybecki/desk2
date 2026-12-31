# Budowa: twarze firm, wariant „Samo logo”

Makieta „Własny UI: twarze firm, od Claude” (`wlasny-ui-twarze-firm-od-claude-e6532a`), przyjęta 29.12.2026 (wersja 1, bez uwag). Budujemy polecany wariant „Samo logo”. Wygląd: `logos.css`, znaczniki: `logos.mjs`. Znaki pobiera `pobierz.sh`, nie leżą w repo.

Zmienia przyjęty element „Własny UI 4” tylko dla firm: agent firmy przestaje mieć bryłę Stworka. **Boty i Desk zostają Stworkami bez żadnej zmiany.**

## Najpierw decyzja właściciela: prawa do znaków

Repo i aplikacja są publiczne. Anthropic wymaga zgody przed użyciem znaku, OpenAI zgody albo zgodności z ich warunkami, Google radzi zwykły tekst i dopuszcza ikonę „gdy to konieczne”. Do wyboru:

1. poprosić o zgodę i do odpowiedzi pokazywać litery,
2. pokazać logo od razu, na odpowiedzialność właściciela,
3. zostać przy literach tam, gdzie zgody brak.

Bez tej decyzji nie dodawaj plików znaków do repo. Budowa liter i znaku stanu może iść od razu.

| Firma | Zasady (stan na 29.12.2026) | Znak w Desku |
| --- | --- | --- |
| Claude | [zgoda przed użyciem](https://www.anthropic.com/legal/trademark-guidelines), bez zmian koloru i proporcji | „Claude Spark, Clay” z [paczki prasowej](https://www.anthropic.com/press-kit), `#D97757` |
| ChatGPT, Codex, Dot | [zgoda albo ich warunki](https://openai.com/brand/), bez kolorów, tekstur i efektów | Blossom, czarny na jasnym, biały na ciemnym |
| Gemini | [zwykły tekst, ikona gdy konieczna](https://partnermarketinghub.withgoogle.com/brands/google/trademarks-and-terms/trademark-guidelines-for-proper-usage/), bez zmian | iskra w czterech kolorach; plik z lobe-icons, do podmiany |
| Antigravity | [pliki bez zasad](https://www.antigravity.google/press), ogólne zasady Google | symbol w pełnym kolorze |
| Grok | [wolno, żeby dokładnie wskazać usługę](https://x.ai/legal/brand-guidelines), plik bez żadnych zmian | plik z lobe-icons, do podmiany na plik z x.ai |
| OpenCode | [wolno narzędziom, które z nim działają](https://opencode.ai/brand); bez kolorów, cienia, poświaty, obwódki, gradientu; najmniej 16 × 20 px | pliki jasny i ciemny |
| Mistral | [partnerzy mogą](https://mistral.ai/brand); bez przekolorowania, ramki i kolorowego tła | plik z lobe-icons, do podmiany na paczkę ze strony |
| Cursor | [pliki bez zasad](https://cursor.com/brand) | kostka 2D, `#26251E` i `#EDECEC` |
| Amp | [pliki bez zasad](https://ampcode.com/press-kit) | ikona aplikacji |
| Kiro | [logo zabronione, tylko tekst](https://aws.amazon.com/trademark-guidelines/) | litery |
| GitHub Copilot | [osobne logo wycofane](https://brand.github.com/foundations/logo) | litery |
| Devin, Aider | Devin ma tylko czarny znak, Aider sam napis | litery |
| Cline, Droid, Goose, Kimi, Qwen, Crush, Continue, Auggie | nie znaleziono zasad | litery |

## Gotowe, gdy

- [ ] Agent firmy to samo logo: bez bryły, tła, cienia, poświaty, przekolorowania i ruchu.
- [ ] Stan stoi w znaku obok logo i każdy ma inny kształt.
- [ ] Firma bez zgody albo bez pliku ma dwie litery.
- [ ] Boty wyglądają dokładnie tak jak dziś.
- [ ] Światło wiersza, wiadomości i pola pisania idzie za nowym kolorem.
- [ ] W spokoju nic się nie rusza. Przy ograniczonym ruchu nie rusza się nic.
- [ ] Sprawdzone: 16, 20, 24, 28, 40 i 80 px, 12 motywów, telefon.

## Co zmienić w kodzie

| Plik | Zmiana |
| --- | --- |
| `apps/desktop/src/components/AgentAvatar.tsx` | `BRANDS`: znak i kolor z tabel; gałąź firmy rysuje logo i znak stanu zamiast bryły; `BRAND_AGENT_MAP` uzupełnić o `dot`, `chatgpt`, `opencode2` i agentów z `agent_catalog.rs` |
| `apps/desktop/src/styles/avatars.css` | nowe klasy z `logos.css`; stany firm nie używają `--form-*` |
| `packages/protocol/src/avatar.ts` | `baseColor` firm; `antigravity` i `agy` mają dziś alias do Gemini, a mają własny znak |
| `apps/desktop/src/styles/desk-proto.css` | `--agent-claude`, `--agent-codex`, `--agent-grok` z tabeli niżej |

## Wartości

| Część | Wartości |
| --- | --- |
| pole | jak dziś `--av` |
| logo | na środku 47% i 47%; wielkość: Claude, ChatGPT, Grok, Cursor 86%, Gemini i Antigravity 90%, Amp 80%, Mistral 78%, OpenCode 74% |
| litery | pole 88%, róg 28%, pismo 600 i 40% wysokości, tło `--fg` 13% na `--canvas` |
| znak stanu | bok 42% pola, najmniej 8, najwięcej 24; wysunięty o 36% w prawo i 26% w dół; obwódka w kolorze tła 1,5 do 3 px |

| Stan | Znak | Kolor | Ruch |
| --- | --- | --- | --- |
| spokój | brak | | stoi |
| myśli | trzy kropki | `--fg` | gasną po kolei, 1,2 s |
| pracuje | otwarte kółko | `--emerald` | obrót 1,1 s |
| w tle | dwa łuki | `--emerald` | obrót 2,6 s |
| słucha | trzy paski | `--accent` | 1,2 s |
| mówi | trzy paski | `--emerald` | 0,6 s albo poziom głosu |
| czeka | pełny, wykrzyknik | `--amber` | stoi |
| gotowe | pełny, ptaszek | `--emerald` | stoi |
| błąd | pełny, krzyżyk | `--rose` | stoi |
| śpi | pełny, „z” | `--fg-muted` | stoi |

Światło (odcień i siła, jasność z motywu jak dziś): Claude 39 i .8, Gemini 258 i 1, Antigravity 258 i .75, Mistral 38 i 1, Amp 130 i .4, a ChatGPT, Grok, Cursor, OpenCode i agenci z literami srebrne (.05). Karta zgody zostaje bursztynowa: jej światło mówi „czeka na Ciebie”, nie kto pyta.

## Pułapki

- **Nie szarzej i nie przezroczystość.** Dziś błąd i uśpienie zmieniają kolor bryły. Logo zostaje bez zmian, zmienia się tylko znak obok.
- **Codex, ChatGPT i Dot mają to samo logo.** Odróżnia je nazwa obok, nie dorabiaj koloru.
- Przy wierszu sesji stoi już kółko stanu po prawej. Znak przy logo mówi to samo, tak jak dziś znak przy Stworku.
- Znak stanu wystaje poza pole o około 15%. Sprawdź kafelki i karty z `overflow: hidden`.
- Repo Deska ma w `THIRD_PARTY_NOTICES.md` dopisać właścicieli znaków i zdanie, że Desk nie jest z nimi powiązany.
