# Desk 2

Desk 2 is a desktop workspace for working with multiple AI agents in `tmux` terminals: Claude Code, Codex, and Gemini.

## Main screens

### Sessions
![Sessions](docs/screenshots/sessions.png)

### Start
![Start](docs/screenshots/start.png)

### Accounts
![Accounts](docs/screenshots/accounts.png)

### Automations
![Automations](docs/screenshots/automations.png)

### Skills
![Skills](docs/screenshots/skills.png)

### Settings
![Settings](docs/screenshots/settings.png)

## Installation

Download the alpha release from GitHub Releases. Alpha builds are unsigned. On macOS, right-click the app and choose **Open**, or run:

```sh
xattr -dr com.apple.quarantine "/Applications/Desk 2.app"
```

## Build from source

Install `pnpm`, Rust, and Tauri, then run:

```sh
pnpm install
pnpm build
```

## Development mode

Use a separate development instance instead of the stable version. It uses the `desk-dev` tmux socket.

```sh
pnpm dev
```

Browser preview of the UI (no Tauri, sample data): `pnpm dev:web`.

## License

MIT.
