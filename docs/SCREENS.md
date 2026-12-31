# Checking how Desk looks

The unit tests do not look at the screen. This tool does: it goes through the screens of Desk in a browser without a window, takes a picture of every state, and shows what changed between two commits.

```sh
pnpm screens                       # pictures of the working copy; says which steps can no longer be done
pnpm screens:diff main             # main against the working copy
pnpm screens:diff v2.0.14 HEAD     # any two commits, branches or tags
pnpm screens:diff main --only "docker|konta"   # only some scenes, a few seconds
pnpm screens:wall                  # every view of the working copy on one page, to look at or to send
```

Options: `--only <regular expression>`, `--full` (12 combinations instead of 6), `--again` (forget the kept pictures), `--out <folder>`, `--pages <n>`, `--browser webkit`, `--inspect <file> --call <expression>`, `--list`.

`screens:diff` prints a short list and writes `index.html` with before, after and the difference. The list names a cut-out picture for every change, so an agent can open only those. The same change on many screens is described once. Exit codes: `0` nothing changed, `1` something changed, `2` the check did not succeed.

One pass is 300 states and 1800 pictures. It took 62 to 110 s on a Mac that other programs kept busy and 74 to 82 s on a rented machine with 8 slow cores. When the computer has no time left for it, it can take ten minutes. A commit is photographed once, later comparisons use the kept pictures.

You need Google Chrome. The tool starts it without a window and with an empty profile of its own.

## What it covers

- every screen of `SCREEN_ROUTE` with its tabs and with nothing in it, the first-run screen, dialogs and menus;
- the chat with every kind of answer part: steps, file changes, questions, consent, errors, limits, the queue, the "done" card;
- paths: what a person clicks and types, one picture after every step. A step that cannot be done is reported.

Each state is photographed in three window widths, two languages and two themes. The usual six combinations bring every pair of these together; `--full` takes all twelve.

## How it works

`apps/desktop/screens` is laid over a copy of each commit and built with its own Vite config, so both sides get the same scenes. It is outside `src` and never gets into the application.

- `packages/front-shots` is the engine. It opens a page, stops the clock and the animations, goes to a state, takes the picture, compares and keeps. It knows nothing about Desk; its README says how to describe another project.
- `project.mjs` is what the engine is told about Desk: widths, languages, themes, and how the page is built. Only data.
- `scenes/` says what to show, also only as data. `scenes/data.mjs` holds the demo data. No real names there: this repository is public.
- `page/` is the page that is photographed: the application on its demo data, with a handle for the scenes.

Pages, pictures and reports are kept outside the repository, in `~/Library/Caches/desk-screens` (`~/.cache/desk-screens` on Linux) or in `DESK_SCREENS_DIR`. The newest 12 commits stay. Do not commit pictures.

## Adding a state

Add it to a file in `scenes/`. A new screen in `SCREEN_ROUTE` without a scene fails `screens/scenes.test.mjs`.

```js
path("closing a session", "sesje", "/sessions?notices=none", [
  ["asked", click("Zamknij i zakończ")],   // a label, a hint or a text
  ["closed", pass(9000)],                  // the clock of the page moves on
]),
```

The steps are in `scenes/steps.mjs`. `setup: { answers }` in a scene replaces answers of the core, e.g. `{ listSessions: [] }`. `setup: { boot }` changes the sessions, their states and the layout the application starts with, `setup: { platform: "Win32" }` shows the shortcuts and words of Windows. `say(chat, events)` plays events of an agent into a conversation. `css:<selector> >> <text>` finds what has no name of its own.

A part of the kit has a scene in `scenes/parts.mjs`: `setup: { parts: [{ name, props, acts }] }` draws parts of `src/components/kit/work` by themselves, in a wide place and in a narrow one.

After a change to the tool itself run `pnpm --filter @desk2/desktop screens:test`. It breaks the page on purpose, with a wrong gap and a hidden button, and checks that exactly this is found.

## What it does not see

- Anything that the browser preview leaves out, because it needs the real application: the status bar and its panels (background work, temperature, heavy work), the external disk, the download of an update, native windows (the quick bar, marks on the screen) and the web pages in the browser panel.
- Movement: animations are off, so only the state after them is checked.
- WebKit. Desk on macOS draws with WebKit, the tool with Chrome. `--browser webkit` works after `pnpm --filter @desk2/front-shots exec playwright-core install webkit` (about 320 MB). It takes about three times as long, so keep it for a look before a release, not for every change.
- The phone app.
