# Domyślne ustawienia głosu i klikania w Desku

Porównanie domyślnych wartości przed zmianą i po zmianie (dla osób, które same niczego nie wybrały). Świadome wybory zapisane w `localStorage` i `layout.json` pozostają nietknięte, także po aktualizacji.

## Tabela: dziś vs cel

| # | Ustawienie | Klucz / miejsce w kodzie | Domyślne dziś | Cel (ze zrzutu) | Zmiana? |
| --- | --- | --- | --- | --- | --- |
| 1 | **Mikrofon / Wyzwalanie** | `desk2.voice.micMode`, `getMicTriggerMode()` (`voiceDefaults.ts`) | `live` — **Ciągły (bez klikania)** | Ciągły (bez klikania) | **Bez zmian** (już domyślne) |
| 2a | **Mózg rozmowy (Planner)** | `desk2.voice.cliAgent` / `startSet()`, `getDefaultVoiceAgent()` (`voiceDefaults.ts`) | `claude` (**Claude**); bez Claude: `gemini` (Antigravity), potem `local` (Lokalny) | Claude (gdy brak: Antigravity, potem Lokalny) | **Bez zmian** (już domyślne) |
| 2b | **Model Claude w rozmowie** | `desk2.voice.liveModel`, `getLiveModel()` (`voiceDefaults.ts`) | `sonnet` (**Sonnet 5.6**) | `opus` (**Opus 5.6**) | **ZMIANA** (`sonnet` → `opus`) |
| 3a | **Celownik klikania (Grounding)** | `desk2.voice.clickGrounder`, `getClickGrounderMode()` (`voiceDefaults.ts`) | `subscription` (**AX + Subskrypcja**) | AX + Subskrypcja | **Bez zmian** (już domyślne) |
| 3b | **Model wizyjny do klikania** | `desk2.voice.clickModel`, `getDefaultClickModelIdx()` (`voiceDefaults.ts`) | `0` (**Claude**) dla zestawów `claude`/`subscription`; `4` (**Lokalny**) tylko w zestawie `local` (gdy brak Claude i Antigravity) | `4` (**Lokalny — Serwer Desk**) tylko gdy komputer spełnia wymagania i model jest zainstalowany; inaczej `0` (**Claude**) | **ZMIANA** (warunkowo `4` gdy lokalny model gotowy, inaczej `0`) |
| 3c | **Zgody klikania (Bezpieczeństwo)** | `desk2.voice.clickApproval`, `getClickApprovalMode()` (`voiceDefaults.ts`) | `ask` (**Zawsze pytaj**) | `free` (**Bez pytania**) | **ZMIANA** (`ask` → `free`) |
| 4a | **Głos wyjściowy (TTS)** | `desk2.voice.ttsMode`, `getTtsOutputMode()` (`voiceDefaults.ts`), `layout.tts_engine` (`layout.rs`) | `auto` (**Auto**) dla `claude`/`subscription` (`zonos3` dla `local`); pusty `tts_engine` używa ZONOS3-Mini | Auto | **Bez zmian** (już domyślne) |
| 4b | **Głos ZONOS3-Mini** | `desk2.voice.zonos3Voice`, `getZonos3Voice()` (`voiceDefaults.ts`), `layout.tts_voice` (`layout.rs`) | `piotr` (**Piotr**) | Piotr | **Bez zmian** (już domyślne) |
| 4c | **Rozpoznawanie mowy (STT)** | `desk2.voice.dictationProvider`, `getDictationProvider()` (`voiceDefaults.ts`), `layout.speech_language` (`layout.rs`, `glosModel.ts`) | `local` (**TinyASR**) + `pl` (**Polski**, niezależnie od języka systemu) | TinyASR, Polski | **Bez zmian** (już domyślne) |
| 5 | **Rozmowy z telefonu** | `layout.call_voice`, `layout.call_voice_consent` (`layout.rs`, `callVoice.ts`, `remote_audio_codex.rs`) | `auto` (**Automatycznie**), zgoda `""` (czeka na osobną zgodę przed wysłaniem dźwięku do OpenAI) | Automatycznie (bez wysyłania dźwięku do OpenAI bez osobnej zgody) | **Bez zmian** (już domyślne) |

## Co kod robi dziś przy „Lokalny (Serwer Desk)” do klikania

Sprawdzono `apps/desktop/src-tauri/src/local_grounder.rs`, `apps/desktop/src-tauri/src/screen/mod.rs`, `apps/desktop/src/state/live.tsx`, `apps/desktop/src/routes/glos.tsx` oraz `apps/desktop/src/lib/voiceDefaults.ts`:

1. **Wymagania sprzętowe i instalacja (`local_grounder.rs`):**
   - Wbudowany serwer lokalny (`llama-server` + `Qwen3VL-2B-Instruct-Q4_K_M.gguf` 1,03 GB + `mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf` 424 MB, łącznie ~1,5 GB) obsługuje wyłącznie macOS Apple Silicon (`macos`/`aarch64`), Windows x64 (`windows`/`x86_64`) i Linux (`x86_64`/`aarch64`) — `runtime_asset()` odrzuca inne platformy (np. Intel Mac).
   - `LocalGrounder::status()` zwraca `available: true` i `activeModel` wyłącznie wtedy, gdy:
     - `desk_local_installed()` jest spełnione (binarka `llama-server` oraz oba pliki modelu o dokładnych rozmiarach są już na dysku), **albo**
     - na localhost działa już Ollama (`127.0.0.1:11434`) lub LM Studio (`127.0.0.1:1234`) z zainstalowanym modelem wizyjnym.
   - W przeciwnym razie zwraca `available: false, activeModel: null`.
2. **Brak niespodziewanego pobierania > 1 GB:**
   - `local_grounder_pull` jest wywoływane **wyłącznie** po kliknięciu przycisku „Pobierz” w zakładce Głos (`glos.tsx:471`) albo przy jawnym uruchomieniu rozmowy głosowej z agentem `Lokalny` (`glos.tsx:401`, gdy `voiceAgent === "local"`).
   - Samo klikanie (`LiveProvider`, `screen_ground_target`, `local_grounder_refine`) **nigdy** nie wywołuje `local_grounder_pull`. Gdy model nie jest zainstalowany, `screen_ground_target` (`screen/mod.rs:621`) i `local_grounder_refine` (`local_grounder.rs:738`) bezbłędnie zwracają `Ok(None)`, a sesja `Ekran na żywo` (`live.tsx`) zawsze używa Claude (`liveThreadOptions`, `perm: "read"`) do oglądania ekranu.
3. **Nowe zachowanie domyślne (`voiceDefaults.ts` + `live.tsx` / `settings.tsx`):**
   - `rememberLocalClickModel(status)` zapisuje stan gotowości (`available && activeModel && !pulling && !error`) w wewnętrznym kluczu `desk2.voice.localClickReady` (osobnym od wyboru człowieka `desk2.voice.clickModel`).
   - Dopóki człowiek sam nie wybrał modelu do klikania (`desk2.voice.clickModel` jest puste), `getDefaultClickModelIdx()` zwraca `4` (`Lokalny`) **tylko wtedy**, gdy lokalny model jest już gotowy; w każdym innym przypadku (brak modelu, pobieranie w toku, niewspierany sprzęt lub brak odczytu) zwraca `0` (`Claude`) — bez błędu i bez pobierania w tle.

## Bezpieczeństwo przy domyślnym „Bez pytania” (`clickApproval = "free"`)

Zmiana domyślnej wartości `getClickApprovalMode()` z `"ask"` na `"free"` **nie osłabia** żadnych zabezpieczeń:

- **Włączenie sterowania komputerem:** `layout.computer_use` w `layout.rs` dalej startuje jako `false` — Desk nie klika, dopóki człowiek nie włączy sterowania komputerem w Opcjach i nie nada uprawnień systemowych.
- **Hamulec bezpieczeństwa (akcje ryzykowne):** w `LiveSession` (`liveSession.ts`) oraz w rdzeniu (`screen/quick/judge.rs`, `screen/quick/risk.rs`) kroki wysyłania, publikowania, zakupu, usuwania, nadpisywania, nadawania uprawnień, instalacji, wylogowania oraz nierozpoznane cele (`risk !== null`) **zawsze** pytają o zgodę nawet w trybie `free: true` (i bez opcji „Zawsze w tej sesji”).
- **Zakazy twarde (hasła, terminal, uprawnienia, sam Desk):**
  - Hasła: `screen/capture.rs` i `screen/desktop.rs` ukrywają/blokują zrzuty przy menedżerach haseł i Pęku kluczy (`keeps_secrets`), a `screen/input.rs` (`refuse_password`) oraz `screen/quick/run.rs` odmawiają wpisywania w pola haseł (`AXSecureTextField` / `SecureInput`).
  - Terminal, Ustawienia systemowe i sam Desk: `computer/native.rs` (`protected_app`) blokuje `com.apple.terminal`, `com.googlecode.iterm2`, `com.apple.systempreferences`, `com.apple.loginwindow`, menedżery haseł oraz Desk; `screen/input_target.rs` (`allowed_owner`) blokuje klikanie i wpisywanie w okna Deska.
- **Zatrzymywanie:** przycisk **Stop** (w pasku i w Głosie), głosowe „stop” oraz **dwa razy Esc** (zarówno w oknie Deska, jak i globalny strażnik `onLiveStop` / `screen/guard.rs`) natychmiast przerywają sesję.
- **Pierwsze kroki:** kreator pierwszego uruchomienia (`onboarding.tsx`, `i18n/onboarding.ts`) zawiera jedno jasne zdanie po polsku i angielsku o tym, że Desk domyślnie klika bez pytania i jak go zatrzymać (Stop albo dwa razy Esc).

## Rozmowy z telefonu („Automatycznie”)

`Layout::default()` w `apps/desktop/src-tauri/src/layout.rs` już ustawia `call_voice: "auto"` i `call_voice_consent: ""`. Funkcja `call_voice_allows_openai()` oraz `decide_call_voice()` w `apps/desktop/src-tauri/src/remote_audio_codex.rs` nie zezwalają na wysyłanie dźwięku do OpenAI, dopóki `call_voice_consent != "allow"` — do tego czasu używany jest lokalny głos na komputerze, a UI (`CallVoiceConsentNotice`) prosi o osobną zgodę.
