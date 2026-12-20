# Changelog

All notable changes to Desk 2 are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions adhere to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0-alpha.1] - 2026-12-20

### Added
- Unified `2.0.0-alpha.1` versioning across root, desktop, mobile, protocol, `tauri.conf.json`, and `Cargo.toml`, verified by `pnpm check:versions`, Vitest, and Rust tests.
- Signed in-app updates via `tauri-plugin-updater` (no `gh` CLI dependency) pinned to `https://github.com/knehrybecki/desk2/`.
- SemVer 2.0.0 prerelease update discovery using the public GitHub Releases API (works with or without the `voice` feature) so alpha builds can discover newer prereleases.
- Manual update flow in **Options → Updates** displaying real release notes, honest unavailable/error states, manual download links for Linux `.deb` and dev builds, and a restart confirmation listing all running agent sessions (including hidden tiles).
- Side-by-side **Desk 2** (`local.desk2.app`, `desk`, `tmux -L desk`) and **Desk Dev** (`local.desk2.app.dev`, `desk-dev`, `tmux -L desk-dev`) isolation via `tauri.dev.conf.json` and `apps/desktop/scripts/tauri.mjs`.
- Windows NSIS (`-setup.exe`) and MSI (`.msi`) release targets alongside macOS (`aarch64` `.dmg`) and Linux (`.deb`, `.AppImage`), with `updaterJsonPreferNsis: true`.
- Release workflow (`release.yml`) prerelease detection for any version containing `-` (including `workflow_dispatch`), changelog extraction from `CHANGELOG.md`, and Linux build dependencies matching `ci.yml`.
- Session tiles with autostart, file previews, run shortcuts, and lead/worker management.
- Tile chat with the same conversation as the terminal, safe paste, and explicit approval.
- Automations with real triggers, schedules, templates, run logs, daily limits, and bot memory.
- Agent browser with isolated profiles, local-only DevTools, profile import, and safe MCP startup.
- Desk MCP server for reading Desk state and creating bots, workflows, and sessions with approval.

### Changed
- `build.rs` now fails closed: updater signing defaults to missing (`DESK_UPDATER_SIGNING_MISSING=1`) unless the release build explicitly sets `0` or `false`.
- Prerelease update checks no longer fall back silently to `/releases/latest` when the GitHub Releases API fails or lacks a signed `latest.json` manifest.
- Removed automatic startup update checks and the mock changelog from Options.

### Fixed
- ⌘Q closes only the selected tab, as in the previous Desk.
- Session opening, path quoting, and network-safe previews.
- Automation webhook, blocking, file-event, and phone-response handling.
- CI caching and test setup, including failed-run cache reuse and platform-specific shortcuts.
