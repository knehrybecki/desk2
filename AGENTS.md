# Desk 2.0

Desktop app (Tauri 2, Rust, React 19), mobile app (Expo) and shared packages in one pnpm workspace. `docs/ARCHITECTURE.md` describes the parts. The rules of the mobile app are in `apps/mobile/AGENTS.md`.

## Code navigation

Use a language server in every session when your tools offer one:

- Definitions, references, types and call hierarchy: the LSP tool, before any text search.
- Before you rename a symbol or change its signature: find its references with the LSP tool.
- `rg` is for text that is not a symbol (copy, config keys, log lines), for the `*.tpl.html` templates, and for files that no language server covers.

## Checks

Before you call a task done, run `pnpm typecheck`, `pnpm test` and, after a change in Rust, `cargo test --lib` in `apps/desktop/src-tauri`.

Many sessions share the owner's Mac, so the full typecheck and test suite run on Google Colab when `~/.local/bin/colab-test` exists. From your worktree:

```bash
~/.local/bin/colab-test -- 'pnpm typecheck & t=$!; pnpm test; r=$?; wait $t && exit $r'
```

- It sends the working copy with uncommitted changes, without ignored and `.env` files, to a fresh Linux machine, returns the exit code of the checks and releases the machine. It takes about two minutes: run it in the background and keep working.
- Exit code 124 is the time limit and 125 is a Colab problem, not a failed test. On 125, or without the tool, run the checks locally with at most two workers.
- Run a single test file locally, and repeat a failure that looks specific to Linux locally before you change code.
- Rust checks (`cargo`) stay on the Mac.
