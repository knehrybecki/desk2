# Desk 2.0

Desktop app (Tauri 2, Rust, React 19), mobile app (Expo) and shared packages in one pnpm workspace. `docs/ARCHITECTURE.md` describes the parts. The rules of the mobile app are in `apps/mobile/AGENTS.md`.

## Code navigation

Use a language server in every session when your tools offer one:

- Definitions, references, types and call hierarchy: the LSP tool, before any text search.
- Before you rename a symbol or change its signature: find its references with the LSP tool.
- `rg` is for text that is not a symbol (copy, config keys, log lines), for the `*.tpl.html` templates, and for files that no language server covers.

## Checks

Before you call a task done, run `pnpm typecheck`, `pnpm test` and, after a change in Rust, `cargo test --lib` in `apps/desktop/src-tauri`.
