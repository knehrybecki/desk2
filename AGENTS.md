# Desk 2.0

Desktop app (Tauri 2, Rust, React 19), mobile app (Expo) and shared packages in one pnpm workspace. `docs/ARCHITECTURE.md` describes the parts. The rules of the mobile app are in `apps/mobile/AGENTS.md`.

## Code navigation

Use a language server in every session when your tools offer one:

- Definitions, references, types and call hierarchy: the LSP tool, before any text search.
- Before you rename a symbol or change its signature: find its references with the LSP tool.
- `rg` is for text that is not a symbol (copy, config keys, log lines), for the `*.tpl.html` templates, and for files that no language server covers.

## Checks

While you work and before you call a task done, run `pnpm check`. It compares your branch, with uncommitted files, with the nearest `release/*` or `main` and runs only what the change can break: the types of the changed apps, the tests that import the changed files, and Rust only after a change in Rust.

Once before a merge or a release, run `pnpm check --full`: everything, also the web build and all Rust targets.

- Do not run the same tests again by hand. What passed on exactly the same code, in any worktree of this computer, is remembered for 7 days: the command says when and where, and ends at once. `--force` repeats it.
- `pnpm check --list` says what would run and why. `--base <branch>` compares with another branch.
- For one test while you write it: `pnpm exec vitest run <file>` in the app, or `cargo test --lib <module>::` in `apps/desktop/src-tauri`.
- `NOT RUN` in the summary is a check that this computer cannot do, not one that passed. Say so in your report.
- Many sessions share the owner's Mac, so with `--full` the types, interface tests and web build go to a fresh Linux machine on Google Colab when `~/.local/bin/colab-test` exists. It gets the working copy with uncommitted changes, without ignored and `.env` files. Run it in the background and keep working. Rust stays on the Mac, and `--local` keeps everything here.
- Exit code 124 from Colab is the time limit and 125 is a Colab problem, not a failed test. On 125 the command runs the tests here with two workers by itself. Repeat a failure that looks specific to Linux locally before you change code.
- In a test, wait for an event or a condition, never for a fixed time. When the code under test waits by itself, give it a shorter wait or a clock of the test.
