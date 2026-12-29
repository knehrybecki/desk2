# Desk 2.0

Desktop app (Tauri 2, Rust, React 19), mobile app (Expo) and shared packages in one pnpm workspace. `docs/ARCHITECTURE.md` describes the parts. The rules of the mobile app are in `apps/mobile/AGENTS.md`.

## Code navigation

- `rg` first: to find text, a file or where something is defined. It is instant and covers Rust and the `*.tpl.html` templates too.
- The LSP tool before you rename a symbol or change its signature, and when you need every use of it in TypeScript. In Claude load it once with ToolSearch (`select:LSP`). Its first answer after the start can be incomplete: ask twice or compare with `rg`.
- Not rust-analyzer in a sub-session on the Mac: it compiles and takes about 5 GB. For Rust use `rg`.
- Read files with Read and change them with Edit or Write, not with `cat`, `sed` or Python. Your session starts in its worktree, so commands need no `cd`; for a package use `pnpm -C apps/desktop …`.

## Mockups and layout

Before you draw a mockup or change a screen, read `docs/UI.md`: the owner accepted it for every new element, so take its colours, corners, type, motion, words and component sets, and nothing of your own. Then read `docs/LAYOUT.md`: it has Desk's own scale of spacing and type, and it comes first. For what it does not settle, open the guidelines that fit the screen:

- macOS and iPhone: [Apple, Layout](https://developer.apple.com/design/human-interface-guidelines/layout)
- Android, and the arrangement of a whole screen: [Material 3, Canonical layouts](https://m3.material.io/foundations/layout/canonical-examples/overview)
- Dense panels, forms and tables: [Ant Design, Layout](https://ant.design/docs/spec/layout), [Fluent 2, Layout](https://fluent2.microsoft.design/layout)
- The scale of spacing: [Atlassian, Spacing](https://atlassian.design/foundations/spacing), [Carbon, Spacing](https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview)

## Local test discipline

- While working, run only targeted tests for what you changed (for example, `pnpm exec vitest run <file>` in the package or `node --test <file>` for a script).
- Run `pnpm check:changed` once, right before handoff. It checks only changed files against `public/main`, queues across worktrees on the same machine, caps test workers at 2 by default, and reuses cached green results.
- Full test suites and cross-platform builds run on GitHub CI.
- Do not compile or run Rust locally; `pnpm check:changed` lists changed Rust modules without building them, and Rust is verified by the manager session or GitHub CI.
- If the same failure happens twice, stop and report it instead of retrying.
- Add a new test only when you can name the specific data loss, security flaw, race condition, protocol bug, or path bug it catches; prefer extending an existing test first.
- Stop every background process, server, or watcher you started before finishing.

## Checks

While you work and before you call a task done, run `pnpm check`. It compares your branch, with uncommitted files, with the nearest `release/*` or `main` and runs only what the change can break: the types of the changed apps, the tests that import the changed files, and Rust only after a change in Rust.

Once before a merge or a release, run `pnpm check --full`: everything, also the web build and all Rust targets.

- Do not run the same tests again by hand. What passed on exactly the same code, in any worktree of this computer, is remembered for 7 days: the command says when and where, and ends at once. `--force` repeats it.
- `pnpm check --list` says what would run and why. `--base <branch>` compares with another branch.
- For one test while you write it: `pnpm exec vitest run <file>` in the app, or `cargo test --lib <module>::` in `apps/desktop/src-tauri`.
- `NOT RUN` in the summary is a check that this computer cannot do, not one that passed. Say so in your report.
- Many sessions share the owner's Mac, so with `--full` the types, interface tests and web build go to a fresh Linux machine on Google Colab when `~/.local/bin/colab-test` exists. It gets the working copy with uncommitted changes, without ignored and `.env` files. Run it in the background and keep working. Rust stays on the Mac, and `--local` keeps everything here.
- Exit code 124 from Colab is the time limit and 125 is a Colab problem, not a failed test. On 125 the command runs the tests here with two workers by itself. Repeat a failure that looks specific to Linux locally before you change code.
- After a change that a person can see, run `pnpm screens:diff <the commit you started from>`. It shows every screen that looks different now, also the ones you did not mean to change. `docs/SCREENS.md` describes it.
- In a test, wait for an event or a condition, never for a fixed time. When the code under test waits by itself, give it a shorter wait or a clock of the test.
