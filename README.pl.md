# Desk 2

Desk 2 to pulpit do pracy z wieloma agentami AI w terminalach `tmux`: Claude Code, Codex i Gemini.

## Główne ekrany

### Sesje
![Sesje](docs/screenshots/sessions.png)

### Start
![Start](docs/screenshots/start.png)

### Konta
![Konta](docs/screenshots/accounts.png)

### Automatyzacje
![Automatyzacje](docs/screenshots/automations.png)

### Skille
![Skille](docs/screenshots/skills.png)

### Ustawienia
![Ustawienia](docs/screenshots/settings.png)

## Instalacja

Pobierz wersję alfa z GitHub Releases. Wersja alfa nie jest podpisana. Na macOS kliknij prawym przyciskiem myszy i wybierz **Otwórz**, albo uruchom:

```sh
xattr -dr com.apple.quarantine "/Applications/Desk 2.app"
```

## Budowanie ze źródeł

Zainstaluj `pnpm`, Rust i Tauri, a następnie uruchom:

```sh
pnpm install
pnpm build
```

## Tryb deweloperski

Używaj osobnej wersji deweloperskiej zamiast stabilnej. Korzysta ona z gniazda `tmux` `desk-dev`.

```sh
pnpm dev
```

Podgląd interfejsu w przeglądarce (bez Tauri, przykładowe dane): `pnpm dev:web`.

## Licencja

MIT.
