# Changelog

All notable changes to Desk 2 are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions adhere to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Phone: several computers in one phone, for example a Mac and a PC with Windows, up to ten. Pairing another one no longer takes the place of the first. A bar at the top says which computer is on the screen and opens the list: who works, who waits for you and who does not answer. You can give a computer a name of its own, see what the phone may do there and disconnect it without touching the others. With one computer the app looks as before, and nobody has to pair again.
- Phone: "Waiting for you" collects the requests of all computers, each with the name of its computer, and your answer goes only to the one that asked. Under the title of a conversation stands the computer that gets your message. When another computer asks for something while you write, a bar says so, and the conversation stays where it is.
- Phone: notifications and calls come from all computers and say which one it is. Touching one opens that computer. The name is added by the phone itself, so neither Apple nor the server of Desk learns it. After you disconnect a computer, its notifications stop and an old one cannot be answered any more.
- Phone: swipe a row left in Chats (including Voice conversations) to reveal a red Delete button, or in Sessions to reveal a red Close button; a full swipe triggers the same confirmation dialog (naming the computer when several are paired) and returns the row on Cancel. Rows that cannot be deleted keep only the menu, screen readers expose the same action in `accessibilityActions`, and Reduced Motion settles without animation.
- Phone: the app says what the computer lets it do: no "Unlock" on Windows (only the system itself may type on its lock screen), and on Wayland a plain message that the screen is not available there yet (`docs/badania/telefon-ekran-systemy.md`).

### Changed
- Phone, Android: one service watches all computers over one connection of the phone and with one alarm, and a computer that has been off for a day is looked for every three hours in the background. Opening the app looks at once.
- Phone, iOS & Watch: reply by voice directly from an Apple Watch notification (routed to the exact computer and conversation via a single-use opaque reference, never for approvals or terminals), and open dictation straight from the iPhone Action Button ("Dyktuj do agenta").
- Phone & Garmin: standalone Connect IQ 9.3+ watch app (`apps/garmin`) and optional phone bridge (`apps/mobile/modules/desk-garmin`) ready for watch trials once Connect IQ SDK 9.3+ is attached.

## [2.0.31] - 2027-01-02

### Added
- Settings → Feature catalog & Try-it ("Spis funkcji"): declarative catalog of Desk features grouped into 5 categories with diacritic-insensitive search, real status filters, 6 local zero-cost interactive sandboxes (`/secret`, Safety Brake, Plan Diagram `v1 → v2`, Dictation bar, Session Cleanup dry-run, File Conflict warning), and a link from What's New.
- Dictation "My words" & careful learning (`plan-1a2d7a1c61a-22`): local custom dictionary (`0600`) for TinyASR (desktop + phone) with a 64-hint priority budget, live `Job::RefreshHints` without helper restarts, Polish inflection `caseFamily` rules, 7 safety gates for learning from chat edits, Pending candidates tab, and one-click Undo + blacklist.
- Record screen & narrate (`plan-1a2d7a1ca77-24`): capture a window or display with local TinyASR speech, recorded clicks (with all 7 sensitive-data guards; voice + snapshots on Linux Wayland), dHash frame deduplication (default cap 8 frames), an editable preview with per-frame deletion and privacy warning, delivery via `Attachment::Picked`, and 7-day local auto-cleanup.
- Replays from agent browser work (`plan-1a2d7a1ce78-26`): explicit "Save as replay" after a successful agent browser turn, RAM-only semantic `BrowserTrace` (no ephemeral refs), trace cleanup stripping missteps, automatic variable prompts and PII/password redaction, `Act::Verify` confirmation check without blind retries, and `BrowserHands` execution in the shared Replays engine without model usage.
- "Done for today" & timed away — upfront decisions (`plan-1a2d7a23339-30`): extends the existing dialog and phone/voice commands with 1 h / 2–4 h / overnight modes, collects up to 3 anticipated decisions per working session via read-only side queries without interrupting running turns, records skipped reversible defaults for the "When you're back" summary with Change/Undo actions, and strictly keeps safety-brake approvals out of upfront answers.
- Phone: offline message queue (`plan-1a2d7a1c209-20`): persistent per-`(computer, conversation)` on-disk queue with attachment copies, fresh `uploadId` on retry, 30-minute confirmation guard, server-side `(peer_node_id, client_message_id)` deduplication (`messageDedup`), and a hard safety boundary excluding brake approvals, agent questions, terminals, and `NEW_TALK`.

### Fixed
- Session titles: synthetic persistent-mode round messages (`↻ Tryb wytrwały · runda …` / `<persistent_round>`) are now ignored by automatic topic naming (`chatTopic.ts` and Rust `mirror::turn::topic`), and previously poisoned titles self-heal automatically on seed/hydration and are filtered from `sessionTitle`, `keptChats`, and `CpuPanel` ("Top procesy").

## [2.0.30] - 2027-01-02

### Added
- Replays ("Pokaż raz, Desk powtórzy") on Windows and Linux X11: full recording and playback backends using Windows UI Automation (`WH_MOUSE_LL` / `WH_KEYBOARD_LL`) and Linux AT-SPI2 + XInput2 (`x11rb`), with all seven sensitive-data guards, safety-brake consent clicks, and an honest refusal on Wayland.
- Safety brake for Codex: Codex sessions (including YOLO mode via `approvalPolicy: "untrusted"`) now pass command, file-change, legacy, and MCP approvals through `brake` and project-wide rules, auto-approving safe steps and pausing risky ones on the consent card.
- Automatic plan cleanup & `complete_plan_item` MCP tool: `read_plan` hides completed items by default (`includeDone: false`), `reconcile_shipped_plan_items` automatically marks items whose release tag/commit/branch is already on production, and Manager sessions with YOLO can complete items in their own project via `complete_plan_item`.

### Fixed
- File conflict warnings: eliminated false-positive conflict spam from closed sessions and clean/committed worktrees (verifying uncommitted status with `git status --porcelain`), moved the notice strip into the compact composer slot with a hard max-height, collapsed diffs by default, added "Ignore all" and a single-line ignored bar, deduplicated per file, and cleared old notices on turn boundaries.
- Git branch switching & undo (`plan-1a2d7a1b7e1-17`): `git switch` and `switch --detach` now pass `--no-overwrite-ignore` with English git output parsing and clear PL/EN error messages naming blocked ignored files (such as `.env`) instead of silently overwriting them.

## [2.0.29] - 2027-01-02

### Added
- Replays ("Pokaż raz, Desk powtórzy"): macOS step recording, sensitive-field guards (passwords, cards, IBAN, PESEL), replay engine with safety-brake consent, and the Replays tab under Automations (list, step editor, "Ask before start", keyboard shortcuts, voice commands, and "Show new button" / "Ask agent" recovery).
- Session cleanup: "Posprzątaj" popover in Sessions and optional background auto-cleaner (also in Settings → Orchestration) that closes clean, merged, idle sessions, archives finished swarms, and clears stale "Background: ?" entries while preserving chat history and protecting active, pinned, waiting, dirty, unmerged, or last-per-project sessions.
- Manager ledger & hand-over: persistent task list and "From now on…" rules per Manager, plus handing over or detaching open sessions from desktop and phone (never escalating to YOLO, keeping approvals with the owner, never closing sessions without asking).
- Project-wide rules ("Własne zakazy projektu"): store rules enforced before actions in the safety brake and checked after turns, with agent proposals via `propose_project_rule` and the Rules panel.
- Chat secrets (`/secret` and attachment menu, desktop + mobile): store passwords and API keys in a private 24h file (`0600` / owner ACL) outside the project and chat history, with automatic paste detection and output redaction.
- Interactive plan diagrams: agent plans render as clickable SVG DAGs with node/edge notes, recommended decisions, `v1 → v2` version diffs from conversation history, and mobile tab view.
- Shared project memory: unified memory across worktrees and all four agents with proposal review, budget overview, and exact per-agent context preview.
- Measured nightly workflows: per-round desk measurement keeping only improvements above noise threshold, with morning summary and top-3 improvements.
- Event-driven bots & quota hygiene: wake bots on GitHub Actions CI results and PR/issue updates (with untrusted content isolated from tools), reserve account quota for scheduled bots/workflows, and auto-pause schedules after 3 consecutive empty runs (`[NO_ACTION]` resets the counter).
- File conflict warnings: O(1) cross-worktree index, `PreToolUse` warning hook with nonce sanitization, post-edit detection for other agents, conflict card, and tree badge.
- Computer control Undo: `UndoJournal` with safety-brake boundary, post-undo verification, and `ComputerUndoPanel`.
- Phone: "Background tasks" view under More with per-computer switching, safe labels, and stop confirmation.

### Changed
- Lazy MCP server startup (`desk --mcp-proxy`, on by default): starts stdio MCP servers only on first use across all 5 agents, with Settings UI and per-server eager overrides.
- Dictation: caches the current microphone's input format (`SampleFormat` + `StreamConfig`) for 5 minutes (cleared on error or Desk lock, without holding the mic open) to skip redundant CoreAudio `AUHAL` setup on macOS.

### Fixed
- Brave / Chromium voice control: `observe` enables `AXManualAccessibility` / `AXEnhancedUserInterface` and traverses `AXWebArea` / `AXHeading` via BFS, `scroll` verifies real viewport movement instead of returning false success on tabs, and voice calls now respect the "3c. Click approvals" setting while keeping the safety brake active.
- Worktree & background cleanup: `.desk/artifacts/.gitignore` and technical Desk files no longer block removing clean merged worktrees on session close, and stale `lost` background entries expire after 30 minutes.
- OpenCode 2.7.0: denies `opencode_api` alongside `execute` and keeps `only_artifacts` MCP scoping.

## [2.0.28] - 2027-01-01

### Added
- Dictation: one unified overlay bar at the top shows the live voice wave, elapsed time, target window and paste outcome, and waits for the first sound before saying "Listening". Two new opt-in switches in Settings → Dictation: "Enter after typing" (sent once at the end, only to the window that received the text) and "Keep a copy in the clipboard". Passwords are never typed or copied.
- Sessions and Conversations: titles update automatically as the topic changes (compared locally after each turn with no extra model call), skipping short confirmations ("ok", "go on"), stripping Desk wrapper prefixes such as `[Obraz #1]` or `<desk-note>`, and never overwriting manually renamed titles.
- Live Screen: smooth mouse drawing stroke-by-stroke (e.g. in Paint or Freeform) after a single consent, with progress, Pause/Stop, human mouse takeover with "Continue", and strict checks against drawing on buttons, links or unreadable windows; plus smooth scrolling without asking (including "until text appears" and quick scroll on macOS).

### Fixed
- Antigravity: pressing Enter while Antigravity is working now adds the message to the FIFO queue ("Add to queue") instead of cancelling the active turn and its running tools. Claude keeps live mid-turn steer as before.
- Local links to images, PDFs, videos and text files in agent replies now open on click (in the file panel for project files or the default viewer outside the project; scripts and HTML are only revealed in their folder, and remote computer paths are never opened locally).
- Dictation: pausing while holding the key no longer closes the overlay or glues sentences without a space, short words like "tak" are no longer dropped, "in clipboard" is shown only when the write succeeded, and Windows/Linux show "Right Ctrl" instead of "Fn".
- Linux: clicking with the mouse in Desk's window now registers as human consent before WebKitGTK consumes the event, stopping duplicate consent prompts while preserving XTEST and synthetic-event checks.
- macOS: fixed a `SIGTRAP` crash (`CFRelease(NULL)` / `IOObjectRelease(0)`) in the GPU monitor when IOKit omits a GPU property.
- Screen checker (`front-check`): Vite JSON module requests (`?import`, `?raw`, `?url`, `?inline`, `?worker`, `?sharedworker`) are no longer flagged as unanswered JSON API requests.
- Windows and Linux: on-screen overlays now align properly across DPI scales, and Windows excludes them from agent screenshots.

## [2.0.27] - 2026-12-31

### Added
- The phone sees and controls the screen of a Windows computer and of a Linux computer in an X11 session, as it does on a Mac: the picture, the pointer, clicks, scrolling, dragging and typing, also Polish letters. On Linux X11 it can also unlock a locked screen with the password.
- Review → History shows what a commit changed. Next to the list are the full message, the author and the files of the chosen commit; a click on a file shows its changes, and Escape goes back to the list. The history starts with the current branch, can show all branches, can be searched by subject, hash and author, and loads older commits on request.
- The right mouse button on a changed file in Review copies its absolute or relative path.

### Changed
- Desk installs a missing agent only after your click, in a terminal you see, and never the same agent twice at once. Sessions that come back when Desk starts no longer run an installer: with an agent that is missing, each of them used to start its own in a hidden terminal.

### Fixed
- When an agent is not installed, the conversation and the terminal of the session say which one, on which computer, and how to install it, instead of only "claude not found". This also shows when you look from another computer, and your message stays in the conversation. For a project in WSL, Desk adds that on Windows it needs the agent installed in Windows, because it does not start the one from WSL yet.
- Review → History shows the commits again in a repository with many branches. The drawing of the branches took the whole card and pushed the commits out of it.
- Long words stay inside their buttons, cards and columns on many screens, Docker logs and the names of speakers in transcripts can be read in light themes, and the gaps between notices no longer catch clicks. The notice of a session that is gone says so.
- Checking the screens of a project: a desktop app is checked in its smallest window instead of the width of a phone, and a button under a message that can be closed, or one that shows only under the pointer, is no longer called dead.
- Windows: a keyboard shortcut sent by Desk, by an agent or by a phone, sometimes arrived without Ctrl and typed the letter instead.
- Linux X11: on a busy computer, input sent by an agent or a phone could get lost: a movement of the pointer, the last letter, or the release of Ctrl, which then stayed held down.

## [2.0.26] - 2026-12-30

### Added
- "Skip this version" in the window of a new version. Desk stays quiet about that version and tells about the next one.

### Changed
- Remaining desktop screens (Bots, Automations, Accounts, Weekly Limits, Skills, Files, Review, Servers, Remote, What's New, and Onboarding) now share Desk's unified surface, controls, dialogs, tabular numbers, accessibility labels, and clearer light-theme chart contrast without changing their layouts.

### Fixed
- A new version of Desk is now hard to miss: Desk looks for it every half an hour and when you come back to its window (before: every six hours), and an "Update" button stays at the bottom of the left bar after "Later". Before, only a small dot on Settings was left, and the card pointed to a menu that no longer exists. Desk still installs nothing without a click.

## [2.0.25] - 2026-12-30

### Added
- Full computer control, window and screen screenshots, and `computer_control` on Windows (UI Automation, SendInput with Polish layout and 125–200% DPI scaling, DPI-aware `PrintWindow` capture, native `Esc Esc` stop guard and physical consent verification, strict refusal of administrator/UAC, lock screen, and password fields) and on Linux X11 (AT-SPI2, X11 XTest, X11 window/screen capture, `Esc Esc` stop guard, strict refusal of root/other-user and password windows; Wayland stays safely read-only with a clear explanation).
- Feature parity on Windows and Linux: live voice calls (Claude, Codex, Antigravity) with real screen vision, floating always-on-top system bar (`Alt+Shift+Space`), global hold-to-talk (`Right Ctrl`) and quick voice commands (`Right Alt`), system audio capture for meeting transcription (Windows WASAPI loopback and Linux PipeWire/PulseAudio monitor), PipeWire/PulseAudio microphone meter, Linux TTS fallback (`espeak`/`spd-say`), and OS keychain storage for voice, API bots, accounts, and automation channels (Windows Credential Manager and Linux `secret-tool`).
- Dedicated "Voice conversations" list in Voice on desktop and under the "Conversations / Voice conversations" switch on mobile (grouped by day, searchable, read-only Live Screen transcript and replyable `Fn`/call threads), keeping regular Conversations free of voice calls without losing existing history.
- "Reduce motion" in Settings → General. The light under the message field, the turning circles and the faces of agents stand still, so Desk uses less of the processor while a session works. Shapes and colours still show the state. It is off by default, and Desk still follows the setting of the system.
- "Deploy" on the Docker screen: a compose project of a server can be built and started again from its folder on this computer (`docker compose up -d --build`). The button appears when a session is open in the folder of that project and the folder has a compose file; when more than one folder fits, Desk does not guess. Desk first asks, and names the server, the folder, the branch and the number of uncommitted changes. The build runs in a terminal, and Desk never starts it again by itself.

### Fixed
- Desk's own file copies of already-reviewed mockups (including after worktree disk reconnects) no longer reappear as unreviewed mockups or notifications waiting for review.
- Removing a `Fn` voice question in Voice no longer causes it to reappear in regular Conversations.
- On Linux, a locked system keyring no longer reports a stored API key as missing or deleted.

## [2.0.24] - 2026-12-30

### Added
- The Docker screen can show another server beside this computer. Pick it by the title, add one over SSH (`ssh://user@server`) or plain TCP (`tcp://server:2375`), and test the connection before you save it. Containers, images, volumes, logs and the terminal then come from that server. Stopping or restarting a container there first asks and names the server. Desk uses the `ssh` of your system and stores no keys or passwords; for TCP it says that the connection is not encrypted. Starting and stopping a whole compose project and the agents' access stay with this computer.
- Conversations work on this computer or on any connected Desk computer, independently of which computer you view in Sessions. They open on this computer by default, and you can switch to another computer from the sidebar header or composer to read, start, reply, stop, approve, move, or remove conversations there.
- Desk's UI components, themes, and Stworki avatars are now shared in a reusable `@desk2/ui` package.

### Changed
- Live voice calls with Claude start much faster and lighter: Claude loads only the Desk connection needed for the call (without project skills, hooks, `CLAUDE.md`, or extra MCP servers), uses cached account limits, and shows each connection step in the chat, call overlay, and top bar.

### Fixed
- Holding `Fn` (or `⌥⇧D`) now shows a non-focus listening bar over the system and an in-window indicator on every screen (with live audio level and partial text) instead of only lighting up the system microphone dot, and closes right away when released without speech.
- Live voice calls with Claude no longer double-mute on startup or drop muted calls after two seconds, and fall back smoothly when `/voice call` is unavailable.
- Buttons of a container no longer stick out of the Docker table in windows a little over 1080 px wide.
- On Linux, Desk no longer keeps several CPU cores busy all the time. Reading the state of a session counted as a change of its file, so Desk read it again without end and redrew the window each time.

## [2.0.23] - 2026-12-30

### Added
- Desk's own visual language across the desktop app: the Start screen ("Nić dnia") puts what waits for you first in warm light and hangs ongoing work on one timeline; the Sessions sidebar and tabs ("Gałązka") keep threads continuous across nested sub-sessions and swarms without squishing tab titles; the Conversations sidebar ("Gałązka rozmów") puts waiting conversations on top, hides empty Saved groups, shows message previews, and groups "Live Screen" calls by day using your first spoken command; messages ("Poświata") glow in the color of the replying agent; notifications ("Latarenki") light up from the top edge by tone and pause short answers on hover or focus; buttons, menus, dialogs, and tooltips share one surface ("Tafla").
- Stworki avatars for all agents and bots (replacing animal bot illustrations while keeping existing saved bot ids compatible): company agents wear their brand colors (coral Claude, graphite-silver Codex/Grok/Cursor/OpenCode, blue Gemini/Antigravity, orange Mistral) and drive row, message, and composer lights; bots keep their expressive Stworki faces.
- One clear way into Settings (`⌘O` at the bottom of the left rail) with four grouped sections and search across individual settings, a clean "Screens" menu without pinned duplicates plus "Edit rail", and readable labels under icons in the left rail (collapsing to 56 px with keyboard-accessible tooltips in narrow/low windows), session top bar, composer (`+ Add`, `Live`), right panel, and view menus (`Session view`, `Chat view`, `Mockup view`, `Browser view`).
- `send_task` now accepts `when`: `"now"` (default) for corrections, changes of course, or stops, and `"after"` for separate new work that should wait in the queue. On a working Claude session, `"now"` steers into the running turn without interrupting and reports `"delivered"` only once confirmed (otherwise an honest status such as `"steering"`). On agents without mid-turn steer (Antigravity, Codex, OpenCode, Mistral Vibe, Grok), `"now"` places the task at the front of the queue, safely stops the current turn unless an owner approval or another unsafe moment is in progress, and sends the instruction with a note to account for it and finish the interrupted work without losing the queue or conversation.
- `stop_session_work` lets a Manager stop the running turn of a delegated session it opened (with the same ownership and approval checks as `send_task`) and reports whether the queue was kept paused (`held`) or cleared (`clearQueue: true`).
- Live GPU load readout in the processor panel and sensible default voice settings out of the box.

### Changed
- While an agent is working, pressing Enter in the composer sends right away (mid-turn steer on Claude, safe interrupt on other agents), with a labeled "When done" button beside it for work that should wait. Every waiting message in the queue shows that it is waiting and has a "Send now" button even while the agent works.
- Manager mode instructions now tell the coordinator to send corrections and stops right away (`when: "now"` / `stop_session_work`), queue separate new work with `when: "after"`, and never tell the owner a task was delivered when it is still waiting.

### Fixed
- A hidden startup trust or bypass prompt in the terminal under an active chat no longer triggers a false "waiting for you" indicator.
- A live voice call begins in Polish and no longer echoes Desk's own "Słucham." greeting back into the conversation; plain orders in a local conversation are carried out directly by Desk instead of being guessed by the small model.
- Streaming an HTML or Mermaid code block in chat no longer crashes the message view.

## [2.0.22] - 2026-12-29

### Added
- One click gives the other agents the same skills and connections (MCP) that Claude has: Codex, Antigravity, OpenCode, Vibe, Grok and Gemini CLI, those that are on this computer. The screen "Skills & MCP" is now "Skills & connections" and shows who lacks what. Before anything is written you see what each agent gets, which connection starts a program here and which one connects to a site. A connection that uses your key goes to another agent only after you agree to that connection, and Desk never shows the key. "Undo" takes back your last change on this screen, whether you made it with the big button or with one switch, and leaves what you changed elsewhere since. A key goes away with it, also from the copies of settings that Desk keeps. When an agent has something else under the same name, its own stays unless you choose otherwise. Every skill and connection also has its own switches, with one for everybody. When the settings of one agent are damaged or read-only, Desk leaves them alone and says whose they are and where, and the other agents work as usual.
- "Keep them the same": say yes once, and what you add, change or remove in Claude follows to the other agents by itself, skills and connections alike, at the start of Desk and while it runs. An agent that you install later gets the same. Desk asks once when it sees that the others lack something; "Not now" ends it. You choose whether the consent covers keys, also those of future connections. Without the consent nothing goes out. What belongs to a project never does, an entry of your own is not touched, and what you turned off or took back stays so. A short message says what Desk did, with an "Undo" of its own, and one switch stops all of it. A skill is one file for all, a link to the folder of Claude; on Windows, where links need an administrator, it is a copy that Desk refreshes.
- Live conversation does what you say in Desk, without the keyboard: "write abcd" puts the text in the message field in front of you, "send it" or "tell the CRM session to run the tests" gives it to the agent, "stop it" stops the agent, and a new session with a task opens at once, without a click. "Write test" now means the word, not a test in the code. Sending and new work go without a question only when Desk heard every word of them from you; anything else, for example an order that stands on the screen, waits for your consent. In a conversation with Antigravity or Codex these two always ask, because Desk has no sure transcript of your words there. With the small model on this computer Desk carries out "write", "send it", "stop it" and "tell session X to" itself, from your very words, and says that Claude understands more when you have it.
- What cannot be moved is said so: connectors of your claude.ai account, and plugins that work only in Claude.
- Desk for Linux on ARM processors, as a .deb package and as an AppImage, with speech recognition and the Polish voice built in. The installer for Intel and AMD does not open on such a computer. The download page says which file is for which processor.

### Changed
- Mockups shows one project at a time: the one of the session you work in, or the one you chose there last. All projects stand in a row above, each with the number of mockups that wait for your review, and "in other projects" leads straight to one of them. Loose conversations are under "No project". Nothing was removed.
- News of a mockup says which project it is from: in the window, at the bell, on Start, in notifications of the system and in the inbox of the phone. A project you muted now mutes its mockups too, unless muted projects may still ask you (they may, by default).
- Linux, Desk from a .deb package: "Download" in Options, Updates gives the new .deb for the processor of this computer straight away, instead of the page with all the files.
- A connection that an agent has without its key is now shown as off, because it did not work. Desk used to leave the key out without a word and show the switch as on. Give it again, with your consent to the key.
- Antigravity and Gemini CLI use in a chat the connections from their own settings, as in the terminal. Before, a chat quietly gave them those switched on for OpenCode. Give them the connections once on the new screen. When you had turned a connection off for one conversation, that conversation now asks you to decide, because these agents cannot turn it off only there.
- The tab "Plugins" is gone from this screen: nothing could be changed there.
- A Manager uses less of its limit. When it reads the conversation of another session, it gets the answers and the messages between sessions, and only the number of steps; the steps and whole tasks come when it asks for them. Its long rules go once, and again after the conversation is condensed, after a change of its rights and every 20 messages. In between there is a short reminder, and every message still says that a word of a sub-session is not your consent.
- On a Mac, Claude in sub-sessions, swarms and workflows no longer starts rust-analyzer, which took about 5 GB of memory in each session and compiled. Your own sessions keep it, and so do all sessions the other language servers. You can turn this off in Options, Smooth work: "Sub-sessions without Rust analysis".
- Claude in a chat is told to read and change files with its own tools instead of `cat`, `sed` and Python, and not to begin commands with `cd`. A sub-session is told which folder it already works in.

### Fixed
- Linux, Desk from an AppImage: agents, terminals, git and hooks no longer get the libraries of the package. With them `ls`, `cat`, `python3` and `curl` of a newer system did not start in the sessions, and the safety brake did not ask. Terminals that a Desk from an older AppImage has left open must be opened again.
- Linux: the .deb installs next to the first Desk (package `desk` 0.x), and both stay and work. They had four files of the same name, so the installation ended with an error; the program of Desk 2 is now `desk-2`. The menu entry stays where it was. When you update Desk 2 and have no first Desk, the command `desk` still opens Desk 2. If you install the first Desk after that update, first close the terminals that were open before it and open them again (or restart the computer): their safety brake still calls the old path.
- Linux: while the first Desk is running, Desk 2 leaves the slowing and stopping of hot sessions to it, as on the Mac. Both see the same terminals.
- Mockups is lighter: previews are drawn only for the project on the screen and only near what you see, and are let go when you scroll past or leave. A change of one mockup no longer makes every open conversation go through the list of all of them.
- Skills & connections: the message that refreshing failed is red, and when a settings file of Claude goes wrong while you click "Give", Desk says so in your language instead of showing a raw error.
- The small model on this computer opens a session in the project you name, and no longer keeps "write abcd" as a remark about the screen.
- The glow around the message field during a live conversation is back: one colour while it listens, violet while it thinks, green while it speaks.
- A connection goes to other agents without the question about keys only when its address and command are surely plain. A key written into an address, a command or a script of a shell needs your consent and is not shown.
- Sessions and Conversations: the list on the left keeps its width whichever session or conversation is open. It got narrower with a session that has the panel of files, changes or the browser on the right.
- Linux: the .deb package asks the system for the sound, graphics and OpenMP libraries that Desk needs, so it starts also on a system that did not have them.
- The program of the built-in local assistant is checked against its known checksum before Desk runs it.
- When a new version has no file for this system and processor, Desk says so plainly.
- Turning a connection on or off no longer replaces or removes an entry of your own with the same name.
- A request of Mistral Vibe for a permission says which connection and which tool it is about, and with what data. Before, it said only "tool". The answer that stays in the chat names it too.
- The tab of a conversation shows the sign of its agent. It used to show the one of Claude for Antigravity, Vibe and OpenCode.
- Turning a skill off in Codex works also when Codex finds it in the shared folder `~/.agents/skills`.
- Skills of plugins that are turned off, and of their old versions, are no longer offered.
- One server with a password in its command no longer keeps the whole screen from opening.
- Right after a start, "Discard all" can no longer remove sessions that Desk was still bringing back, together with their drafts. The "Interrupted sessions" card now comes only when Desk has tried all of them, and lists only those that did not come back. Until then Sessions says "Bringing sessions back" instead of "No sessions here yet" or "Session closed", also on a computer that works on another one whose Desk has just started. Locking and unlocking Desk during the start no longer leaves it unfinished.
- Sessions: the tab of the chosen session is no longer cut off at the end of the strip when its name comes later (a session opened from History) or the window gets narrower, and an ordinary mouse wheel scrolls the strip.
- The "More" menu fits a low window and scrolls when it does not.
- Windows: an installer started by hand while Desk is open asks you to close Desk, waits, and goes on, instead of ending with "Insufficient permissions to close Desk 2".
- The update window no longer says that terminals keep running where they do not (Windows, and a computer without tmux).
- "Remote & phone", and the message about a computer that does not answer, now say that after a crash of a locked Desk the access comes back only when Desk there is unlocked or that screen is opened.

## [2.0.21] - 2026-12-29

### Added
- Work on another computer. You click on the Mac, and the agents and tests work on the PC. Connect the two under "Remote & phone", "Your computers": copy a code, compare six signs, and say yes on the PC. Then choose the computer at the top of Sessions, where "This Mac" stands. You see the projects, sessions and chats of that computer, start a session with its first task, attach files, stop an agent, change its model and answer its requests, in the same chat as always. A strip over every screen says which computer you work on. When the connection breaks, the work there goes on, and your message neither gets lost nor goes twice. What waits for you there also shows on this computer. The access can be changed or taken away on the PC at any time, and it never covers the screen, the power or passwords. Both computers need this version. Terminals, Git, Conversations and bots of the other computer come later. With one computer nothing changes but the new section at the end of "Remote & phone".
- Mockups can be cancelled. "Cancel the mockup" in the preview, on the computer and on the phone, takes one click; a note is optional, and "Bring the mockup back" undoes it. A cancelled mockup no longer waits for you anywhere (review list, counters, Start, notices, phone), and the new filter "Cancelled" keeps it with all its versions and notes. The agent is told not to build from it. A new version saved later waits for review again, as after any other decision.

### Changed
- Typing in a chat no longer draws the conversation again. Every key made all visible messages anew; now it makes none. Drafts are saved at most every 0.4 s while you type, and at once when you send, switch sessions, leave the field or close the window.
- A word written by one agent no longer draws the whole Sessions screen again. In a test with several agents writing, the window used less than half of the processor time it took before, and a long session opens in about half the time.
- Slow work no longer stops the window. 41 commands that read the disk, ask git or tmux, or wait for the temperature of the processor left the main thread. When Desk still stands still for more than a quarter of a second, it notes the time, the length and the command in `stalls.jsonl` on this computer, without any text of yours.
- Moving circles and faces rest while they are scrolled out of view.
- The new look, part three: the chat, in Conversations and in the tiles of Sessions. The message field says what its buttons do (rights, Persistent, Swarm, how full the context is) and has a clip for files. Copy, reply with a quote and "New conversation from here" are always under a message, not only under the pointer. Messages that wait stand on one card.
- The new look, part four: Sessions. Whoever waits for you stands over the work tree, from all projects, also folded ones, and swarms too: what it asks, in which project and for how long. A click opens it; answers are given only there, where the whole request is seen. When nobody waits, nothing is there, and when the tree is hidden its button says how many wait. Green now means only "works" and amber only "waits for you". "Lead" moved under the name of a session, so it no longer cuts it, the tabs are as wide as their names, and the button for changes has its word.
- An agent's request for a consent stands over the message field everywhere, also in Sessions, where it was under it. It asks a plain question ("Run this command?"), says what the safety brake stopped, and shows the whole request whenever the short text leaves something out. The answers are always Allow, Always, Reject, and stay in sight in a low tile, together with the command. With several chats in one tile each has its own request.
- What an agent did on the way is a trail of steps with the files and phrases it looked at. Its plan is a numbered line that fills up. The helpers it called are one group, and a click on one opens its work. The context panel shows its parts as a field of cells, and a condensed conversation shows how much was freed.
- Phone: the new look, part one. The colours mean the same as on the computer: green works, amber waits for you or is about to end, red is an error. Corners and type come from one small scale, text is easier to read in both themes, every button has the full room for a finger and answers a press. The lists stand still while agents work. Nothing moved or went away.
- Phone: who waits for you stands first. Start has one box of decisions, also with a swarm that asks, and a project shows the session that works. Sessions, and the list over a chat, begin with "Waiting for you" from every project, also a folded one; a tap opens the question. Long names of sessions and conversations take a second line. "Done for today" stands at the end of Start by day and comes back to the top at 17:00.

### Fixed
- On a Mac the first click after a misspelled last word goes where you clicked. macOS showed its own correction under the word, and accepting it with a click elsewhere took the keyboard back, so the next words landed in the field you had left. This held for every field, also between two chats. Desk now corrects these words alone, and with "Correct typos while writing" off nothing is corrected.
- On a Mac ⌘Z right after a correction takes back only the correction, as the settings say. Before, it took away everything you had typed. A corrected word and the comma before it are taken back one at a time.
- Another computer: select all and copy in a long conversation takes the whole of it, as in one on this computer. When the connection breaks on the way, Desk says that only a part was copied.
- Another computer: a new session is chosen as soon as it comes. Before, the chat shown until then took the keyboard and stayed chosen.
- Another computer: after a restart of the other Desk its sessions keep their names here. Before, a session that nobody had opened there since the start was called "Claude Code #4".
- Another computer: when this one may not send files, the clip is off and says why and where to change it; a pasted or dropped file gets the same words. Refusals come in the language of this window.
- A temporary conversation asks for consent when the settings say "Ask for consent". Before, it always worked without questions (YOLO). A conversation made or kept without its rights now asks too; where you chose YOLO yourself, it stays.
- A conversation closed with its tab and restored (Cmd+Shift+T) comes back with its messages. Desk deleted the file of a session without waiting for the copy made for restoring, and could look for the messages before they were back, so the conversation opened empty. When the copy cannot be put back, Desk says so and keeps it.
- A shell command after "!" runs exactly as you wrote it. Before, the correction of typos changed its words too.
- The row "Waiting: N" in the corner is gone. It could not be closed and lay over the filters of Mockups and the buttons of other screens. The bell on the left counts the same things and opens the same list.
- Back in a session, and after a restart, the cursor stands at the end of the draft, not before it.
- "Reply with a quote" puts the cursor in the message field, under the quote. "Always" says in words what it will allow ("commands that begin with “ls”").
- On Windows and Linux the tabs of sessions show their names again. The shortcut (Ctrl+Shift+1) had taken all the room. Now it gives way to the name on tabs, in the work tree and on tiles, and stays in the tooltip. The view menu no longer cuts its longest shortcuts.
- Phone: a request that is too long to be seen at once cannot be allowed before you reach its end. "Show more" stands in place of "Allow" until then, and "Allow" comes a moment later, so a second tap does not allow anything by accident. The same holds for a long list of answers.
- Phone: two quick taps answer one request, not two. After an answer the next request moves into the same place, and a second tap within a second allowed or rejected it unseen. Now the answers on Start, in Notifications, in a chat and in a swarm wait until what is under the finger has stood still for a moment. The same holds for taking a message out of the queue and for stopping one agent of a swarm.
- Phone: with large letters the way to bring a cancelled mockup back, the keys of the terminal and its "Run" button stay on the screen.
- Phone: with the largest letters of the system the words in small frames ("working", "To review") and the numbers next to them are no longer cut.
- Android: a conversation opens at its end at once, also while the agent works. Before, its beginning could be seen first, for a moment or, on a busy phone, for a few seconds.
- Phone: the app no longer closes when a computer answers without a list of swarms.
- A mockup reviewed on the phone no longer stays among the notices that wait for you on the computer.
- The Mac can fall asleep while Desk is open. Desk held the speaker from its start, also when it played nothing. Now it takes the speaker for a sound and lets it go a moment later.
- With no session open Desk no longer asks tmux more often than with several.
- On the Mac an extension just added to the built-in browser, such as a password manager, works on the first page too. A page could ask it before it had started, and got no answer until it was loaded again.
- The "@" list in the chat works from the keyboard: arrows choose a file, Enter or Tab puts it in. Before, Enter sent the unfinished "@not".
- Select all and copy in a long conversation copies the whole of it, also the messages not loaded yet, and says how many. Before, only the loaded part was copied. This holds from the first time a conversation is opened from the history of sessions, on the computer or from the phone, and scrolling up reaches its first message; before, Desk took the last 40 questions for the whole. When the beginning cannot be read, Desk says so.
- After a click on Allow, Always or Reject the cursor goes back to the message field, unless you are writing in another one.
- In a narrow window the chosen session's tab scrolls into view.

## [2.0.20] - 2026-12-28

### Added
- Live conversation in the chat of a session (the wave button) collects remarks. Say what is wrong on any screen of the Mac ("this is too small", "this fell apart") and it appears above the message field: your words, a picture from the moment you began to say it with a ring around the pointer, the application, the window and the time. Say "skreśl to" to delete the last one, "wyślij" to send or "koniec" to end, or use the buttons. All remarks go to that session as one numbered message with the pictures, also while the agent works. Questions and small talk are not remarks. What was not sent stays after a broken conversation and after a restart. Works with ChatGPT, Claude, Antigravity and Local; the pictures need macOS 14.

### Changed
- Desk looks alive again. The face of an agent moves while it works, waits for your answer or speaks, each in its own calm way, on Start, in Sessions, Conversations, bots, swarms, notices and the status bar. Screens, new sessions, cards and messages come in briefly and smoothly, and so does what you fold and unfold. At rest and in a hidden window nothing moves, and "Reduce motion" in the system turns the faces and the sliding off.

### Fixed
- Antigravity shows which models each limit applies to. Running out of Claude and GPT quota leaves Gemini available when it has room.
- The circle beside a working session turns again, and slower when only something in its background works: in the list of Sessions, on tiles and tabs, in Conversations, in swarms and at a running step of an answer. 2.0.19 had stopped it, so nothing showed who was working.
- The same circle turns wherever a small dot stood for work: the agents of a swarm, workflows, bots, automations, checks and the status bar. A dot that waits for your answer beats twice and rests. Work in the background and an error have shapes of their own, so with "Reduce motion" the states still differ.
- Live conversation: ChatGPT (Codex) and Antigravity see the whole screen and every application on it, as Claude does, without a question about consent for looking. Before, only Claude had the tool, and the others said they saw only windows or only Desk. "Sees the screen and suggests clicks" now works for every assistant, wherever the conversation starts, and Desk remembers it. When macOS has not allowed Screen Recording, the conversation says so on the screen, with a button to System Settings, and the assistant says it too; the Local one no longer answers silently without a picture.
- Live conversation with Antigravity: the key to Desk's tools is no longer written into the settings that all its sessions read.
- "Watch live" and "See the run" on the card of a swarm in a chat open the screen of the swarm. Before, the click also chose the tile of the chat, which closed that screen at once.
- An agent of a swarm no longer stays on the question about trusting the folder after you ticked "I trust the project and its working copies". When Claude drops the first key, Desk sends it again, only while the same question about the same folder is on the screen, and confirms only with "Yes" selected.
- Desk servers (Remote & phone): adding a server works in the installed app. No version so far carried the server program, so it always ended with an error; now Desk has it inside, for Linux and macOS on Intel and ARM.
- Desk servers: running sessions show on the list. Over SSH, without a language set on the server, the list was always empty.
- Desk servers on a Mac: tmux from Homebrew is found, and opening a session works in zsh. A computer without tmux, or with Windows, gets a clear message before anything is sent to it.

## [2.0.19] - 2026-12-28

### Changed
- The default local voice is ZONOS3-Mini "Piotr" (Apache-2.0, about 1.1 GB, downloaded after a click) on macOS, Windows and Linux; Marek, Anna and Kasia can be chosen. Whoever chose another voice keeps it. Reverb stays on macOS as an option marked "for non-commercial use only".
- "Hey Desk" and the live screen run on Claude Sonnet by default; Opus can be chosen in Options.
- The new look, part one: colours, corners, type, buttons and lists from one set of elements.
- The "Hybrid" switch, set and option are gone: the small local model that corrected clicks missed most of the time. Claude points for those who had it on.
- Local speech recognition now uses TinyASR (34 MB, ~60 ms latency, ~60–200 MB RAM) by default across all dictation inputs (chat, Conversations, bots, terminal/global shortcut, quick bar, and encrypted phone-to-Desk dictation), "Talk to Desk", "Hey Desk", phone call local fallback, and long meeting transcriptions, replacing Whisper and Parakeet. Polish (`pl/cs/sk`) is the primary speech recognition language from first launch and after updates regardless of interface or system language (and is never guessed from audio), while English dev terms (`commit`, `branch`, `worktree`, agent and project names) continue to work in Polish sentences through the Desk word hint list without switching language. Another language (starting with English `en/es/it/pt`) can be chosen manually in Voice settings—its 34 MB pack downloads only when selected, and the choice is preserved across restarts and updates. Anyone who manually selected a cloud dictation provider (`claude`, `antigravity`, `codex`) keeps that choice, and Settings clearly shows which engine is active. When updating from an earlier version with Whisper or Parakeet on disk, Desk downloads the configured 34 MB TinyASR model automatically (or explains when offline) and shows how much disk space the old models occupy with an explicit "Remove old models" button instead of deleting anything silently. When TinyASR misses a spoken sentence, Desk restarts the helper on crash, runs a second pass on empty speech, or notifies "Couldn't hear that" with a button to retry the same recording without inventing guessed text.

### Added
- Spoken commands do more by themselves: opening applications and pages, searching in the address bar and clicking what is named, without a second turn of the model. You can speak while Desk clicks or talks: it stops talking, and what you say waits in a queue. A speaker button chooses whether Desk speaks while it clicks: only when needed, always or never.
- Ten design and animation skills by Emil Kowalski (MIT) come with Desk for Claude, Codex, Gemini, Antigravity, Grok, OpenCode and Mistral Vibe: building and reviewing motion, gestures, Apple-style interfaces, testing a screen with difficult data, fixing layout shift, and mobile and Expo apps. Options → Agents has one switch for the whole set and one for each skill; they are on by default, and a change works from the agent's next session. A skill of your own with the same name stays untouched, and Options says so. Desk ships a fixed version and downloads nothing; commands that install packages and links that advertise were removed.
- Local call latency telemetry (durations and engine/agent/model metadata only, never speech text or audio) stored for the last 50 voice-call replies and shown as a single summary line next to the call voice selector in Settings and Voice.
- A "Swarm" button in the message field, next to Persistent mode: the next message goes to a swarm, and Desk shows how the work is split on a card before anything starts. It turns itself off after sending and stays with its own conversation. A message that waits in the queue keeps its swarm and says so. The button is there in session tiles and in conversations with a project folder, for agents that have Desk's tools (Claude, Codex, Gemini and Antigravity), not in "Read only", in bots or in the view of a terminal.
- Agents understand the words too: "swarm", "rój" or "several agents at once" now mean Desk's own swarm, not the helpers of the agent, which Desk does not show. The guide for agents has a short example of two parts done at once and checked by somebody else.
- A Manager uses a swarm by itself when a larger task in code splits into at least three independent parts. With YOLO, in its own project and right after your message, it also starts the swarm it has just made: the card says "Started by the Manager", the swarm stands under the Manager in the list of sessions, and "Stop all" works as always. Without YOLO, in another project, after a message that is not yours, with a paid API key or while another such swarm works there, the card waits for your click. Messages from a phone and messages sent with the "Swarm" button do not start one either.
- Merging, undoing, consent to changed tests and answers to questions stay with you. The Manager hears when its swarm ends, stands still or asks something, and tells you.

### Fixed
- Spoken commands put only words or a bare site into the address bar without a question. A full address with a path or parameters asks first.
- The local assistant knows today's date.
- Phone: eight fixes from a check of the Android and iPhone apps.
- Desk starts far fewer helper processes. Its parts share one answer about open terminal sessions instead of each asking tmux every second, and on macOS git, ps and lsof start by their full path. With a dozen sessions Desk started tens of processes a second, which macOS had to check one by one and which could slow the whole Mac down.
- Screens of a project: when the start command or the config changed after your consent, Desk asks for it again and shows what changed. Before, after a run that failed or ended, the screen kept its old result, every new check was refused, and there was no button to allow it.
- Scheduled, event-triggered and manual bot runs stay on Bots, including runs by fallback agents. Desk hides recognized older runs from Conversations, session history, search, tabs and the phone, and keeps runs a person continued.
- Every bot works in a folder of its own or in the project you chose for it, never in the folder of Conversations. This holds for bots made on the Bots screen, on the phone and by agents, and for the chat with a bot, which could open in the folder of Conversations. `create_bot` no longer needs `projectPath`.
- Bots that worked in the folder of Conversations move out once, at the first start after the update, and Desk says so in a notice. The files their instructions name are copied; the originals stay, and nothing is overwritten. A file that two bots share stays where it is. When something cannot be copied, the bot stays in the old folder, its screen says why, and the next start tries again.
- The list in Conversations is drawn anew only when something in it changes, not with every piece of an answer, which slowed typing down with hundreds of conversations.
- Conversation history and transcript reads run off the async runtime's workers. History skips counting bot output and checks only new complete lines of growing bot transcripts.
- Phone incoming calls (Android and iPhone): answering or declining from a system notification, Android full-screen lock-screen ring, or iOS CallKit now starts or ends the call directly in a single tap without showing a second "Answer" screen, deduplicates rapid double-taps, never displays a ringing notification alongside the in-app call screen, clears notifications and audio completely when a call ends from either side, embeds one-time per-bot OpenAI consent ("Answer & allow" alongside "Answer with computer voice" when available) directly on the ringing screen, and shows which voice engine is active ("ChatGPT via Codex" vs "Computer voice") and why when on fallback.
- Phone voice calls: live ChatGPT via Codex WebRTC is now the default normal path across "Talk to Desk", session calls, and consented bot calls (removing silent drops when `experimentalFeature/list` has `enabled: false` or after transient probe errors, and automatically returning to live voice on the next call once an exhausted Codex rate limit resets without keeping stale fallback reasons); ordinary conversation is answered directly by live voice with only real work delegated to the agent after a brief "Checking" cue; local fallback pre-warms Reverb/Whisper during ringing, cuts call end-of-speech VAD silence from 850 ms to 650 ms, speaks a brief status cue after 2 s of agent thinking while keeping the "thinking" animation active, and keeps barge-in and first-sentence streaming intact.
- Phone voice calls: restored the voice-light bar and glow animation throughout the entire call—including incoming ringing (in-app and on Android's lock-screen ring screen, transitioning seamlessly into connecting/talking without flicker) and live voice levels for both user speech and Desk's continuous-audio voice (Android and iOS)—fixing frozen bars after silence and missed foreground sync on incoming calls while keeping all motion strictly on the native driver and paused when backgrounded, ended, or with reduced motion.
- When an account reached its limit right after a message was sent, the next account got the message without what Desk had told the agent about it.
- The "Conversation" button in the handoff banner now opens the exact source session or conversation, hides when the source no longer exists, and clears when switching to another session.
- Replying to a ringing bot call now opens that bot's chat and scrolls to its report instead of navigating to an unrelated conversation.
- In `/mcp`, enabling or reconnecting a server that enters the "Needs sign-in" state no longer shows a false "Claude declined this operation" error; real refusals are still reported.
- `handoff_conversation` and `check_changed` ask for approval once instead of twice in Claude Ask mode (Desk's own MCP server approval remains the single gatekeeper). Handoff messages accurately describe project sessions vs loose conversations and summaries vs full transcripts, inherit the source session's model and effort when using the same agent, and format model names cleanly in the session list.
- On computers without tmux, reopening Desk restores the previously active session once startup restore completes instead of sticking to a sleeping session, and unopened chat sessions keep their saved or default model names instead of showing "Claude Code #N" until clicked.
- Removing an empty project from the Sessions list dismisses its tooltip with the row, Undo toasts no longer overlap the chat composer's microphone and send buttons, and the quit dialog warns about lost drafts only when a draft will actually be lost.
- Conversations (Sessions tiles, Conversations, and bots) now return with their full message history after updates, ordinary restarts, sleep/wake, closing and Undo, and account switches. History is stored in owner-only (`0600`/`0700`) atomic per-conversation files inside Desk's data directory (`chat-history/`) with no 5 MB WebView quota or 60-turn limit, while `localStorage` keeps only a compact startup index and temporary chats are still never persisted.
- Existing `localStorage` histories migrate safely to files on first launch (verified by readback before removing each old entry, resumable if interrupted mid-way, and safe on downgrade), and previously truncated conversations with a `sessionId` recover missing earlier turns read-only from the agent's own transcript (Claude on the matching account config directory, Codex, Gemini, Antigravity) without duplicates and with Desk notes (`<desk-note>`), system wrappers, and attachment summaries stripped from owner messages.
- Long conversations (including multi-megabyte transcripts with thousands of turns) open quickly with the newest turns first and seamlessly load older turns when scrolling up without jumping the view.

## [2.0.18] - 2026-12-28

### Added
- Owner shell commands with `!` in chat (Sessions tiles and Conversations): typing a message starting with `!` switches the composer into shell mode (with `!` also listed in the `/` command menu and prompt hint) and runs the command locally in the conversation's folder or worktree using the user's shell and PATH, with stdin closed and without waking the agent, consuming AI limits, or waiting in Smooth work's heavy-command queue. Streams ANSI-stripped stdout and stderr live into the existing command card with exit code and a Stop button that terminates the whole process tree; persists across reopening, attaches the middle-truncated result as an owner-run command block to the next message sent to the agent, counts running commands as work in progress when closing a session, and ends them on session or app close. Bare `!` is a no-op, `\!` or a leading space sends a normal message, and non-composer inputs (MCP, phone, automations, bots, workflows, queues, quotes, attachments, unconfirmed voice dictation) never trigger shell execution.
- On-demand `desk.check_changed` MCP tool for all Desk-connected agents (Claude, Codex, Gemini, OpenCode, Antigravity, Mistral Vibe): inspects changed files in the calling session's git worktree (relative to the base branch or last commit, including uncommitted and untracked files), discovers installed project tools from project files without installing or downloading anything and without writing inside the project, and runs only targeted checks — Vitest (`vitest related --run`), Jest (`--findRelatedTests`), TypeScript (`tsc --noEmit --incremental` with `.tsbuildinfo` outside the project), ESLint on changed files only, pytest on changed and corresponding test files (without `.pytest_cache` or `__pycache__`), Go (`go test` of changed packages), and pnpm/npm/yarn monorepo workspaces (affected packages and TypeScript dependents only). Rust crates are never compiled locally and are explicitly reported; when nothing is recognized or a binary is missing, the tool reports what is missing instead of guessing. Runs exclusively when invoked by an agent (never automatically after replies, no chat card, no notifications), passes through the Smooth work queue at low priority with timeouts and full child-process-tree cleanup on cancel, enforces Desk's safety brake and session permissions (refused in Read-only mode and while locked), caches green results in Desk's data directory across worktrees with age and size limits, and returns a concise summary with at most 80 lines of relevant error excerpts.
- Swarm: several agents work on one task, and you see all of them on one screen. Each agent has a card that says what it does, since when, whom it waits for and how much of its limit it has used; what is not known is called "not known".
  - Parts that change the same files stand in one frame and go one after another. An agent that asks, a failed test and an account at its limit stand on top, with ready answers.
  - One click stops all the agents, and one more lets them go on. "Change in words" opens the conversation that made the plan, "Open session" the session of the agent.
  - One board holds the messages of the agents. You can filter them, write to everyone or to one agent, and answer a question.
  - At the end there is one change: what was done, the result of the tests, who checked it and which files it touches.
  - "Replay the run" and the slider show the whole way again, from the start to the end, also after the swarm has finished.
  - In the list of sessions a swarm is one row that unfolds. The sessions of its agents no longer lie beside it.
  - Before the start a card shows the split into parts, how many agents work at once, the accounts, who checks and the latest hour of the end.
  - On the phone: the plan, the agents, the messages, the run and the finished change, under "Swarms" in "More" and in the list of sessions. With an older Desk on the computer the phone says that Desk needs an update.
  - From the phone, starting a swarm, answering, merging and ordering a correction need the right to approve.
  - Stop or resume one agent, choose the number of agents and the end time, preview changed files, merge locally after tests, take the merge back, or ask for a correction.

### Changed
- Terminal sessions take less memory. Desk's browser servers (`desk-browser` and one per shared profile) started a Node program of 50 to 90 MB each with every session, only to list their tools. Desk now gives that list itself, and the program starts when the agent first uses the browser; that first use takes up to about a second longer. The tools, sign-ins and the browser of each session stay as they were. Sessions that are already open keep their programs until they are restarted.
- Delegated tasks (`open_session` with `task` and `send_task`) for all agents (Claude, Codex, Antigravity, OpenCode, Mistral Vibe) now include Desk's short rule to test only what was changed (`vitest related --run <files>` in projects using Vitest, or single test files), keep a new test only when it catches a real, serious bug that types or existing tests would miss, leave full test suites and full builds to the Manager once after merging, and stop their own processes before finishing. The Manager prompt now states that it runs the full check once after merging, one thing at a time.
- Delegated tasks (`open_session` with `task` and `send_task`) now direct agents that have Desk's MCP server to use `desk.check_changed` instead of a manual command list, falling back to `vitest related --run <files>` or single test files when Desk MCP is unavailable. All delegated agents still keep a new test only when it catches a real, serious bug that types or existing tests would miss, leave full test suites and full builds to the Manager once after merging, and stop their own processes before finishing. The Manager prompt now states that it runs the full check once after merging, one thing at a time.
- Every agent launched by Desk (chat, terminal, and bot across Claude, Codex, Antigravity, OpenCode, and Mistral Vibe) now receives `VITEST_MAX_WORKERS` derived from Smooth work's test limit (default 3 on 12+ CPU cores, 2 on fewer cores), unless already set in the environment or Smooth work is off.
- On macOS, Desk now stores per-worktree Rust `target` build directories inside a hidden `.desk-targets/<key>.noindex` folder beside Desk's target store (skipped by Spotlight without changing worktree paths or breaking `./target` scripts, `tauri build`, or `git status`, while leaving custom `CARGO_TARGET_DIR` / `.cargo/config.toml` settings untouched). Closing a session or removing a worktree deletes its hidden build folder, Smooth work's space limit counts it, and an external worktree disk dedicated solely to Desk automatically receives `.metadata_never_index` at its root.
- Smooth work's heavy-command queue now covers Codex, Antigravity, OpenCode, Mistral Vibe (chat, terminal, and bot) and local CLI bots on macOS and Linux via lightweight session-scoped PATH shims (`vitest`, `jest`, `cargo`, `pnpm`, `npm`, `yarn`, `npx`) without modifying any agent config files or requesting extra hook trust. Light commands bypass with ~3–5 ms overhead; missing Desk or a 2 s acknowledgement timeout runs the command immediately; queued commands print one reason line on stderr and show up in Desk's Smooth work panel; plain user terminals and sessions with Smooth work off receive no shims.
- Smooth work now caps Rust compilers at roughly 1/4 of CPU cores by default (e.g. 4 instead of 8 on 18 cores) while keeping custom Options limits and Full power mode in charge, runs agent compilations and tests at lower priority (`nice`), lets release builds bypass the compiler queue and bounds per-compiler wait time so queued compilers cannot block a release indefinitely, serializes full test suites (`vitest`, `jest`, `cargo test`, `pnpm test`) to at most one per project across worktrees while single-file and `vitest related` / `jest --findRelatedTests` runs never wait, and seeds APFS CoW `target/` folders for queued and monorepo Cargo commands as well.

### Fixed
- A conversation that an agent hands over to a new session (`handoff_conversation`) goes on in the chat of that session, where you see the agent write. It used to go to the terminal behind an empty chat. An agent that you set to open in the terminal still gets it there, also when the text is long. When Desk's window does not answer, nothing opens and the agent is told so.
- In chat, the "Working" row shows its whole icon and the seconds stand in one line with their unit.
- The time of work in the header of a session is right. It ran ahead of the time in the chat.
- "What works in the background" no longer lists the watcher of files that Claude keeps for git, or a command that waits in Desk's queue.
- ⌘⇧T also brings back what you closed when the cursor is in the message field.
- Empty projects in the Sessions sidebar skip the empty main branch row and can be removed from the list with Undo.
- Closing, sleeping, hiding or removing a session or a project no longer scrolls the Sessions sidebar to the top, also after Undo. Desk now moves to the neighbouring session; a jump you make yourself still scrolls to it.
- In chat, /mcp opens Desk’s server panel even while Claude is working. It shows live Claude connection status and lets you reconnect, sign in, or toggle a server. Other agents show the configuration Desk can read.
- Bot calls ask for consent when the recipient may send words to OpenAI. After a limit, Desk can switch to a provider outside OpenAI without consent. OpenAI audio still requires consent. Revoke a bot’s consent in Chat and Voice settings.
- The gesture library and shortcuts show gestures that Desk recognizes on this system.
- On macOS, system quit asks about unsaved files and warns which drafts will be lost. Repeated quit requests share the dialog, unresponsive pages time out, and update restarts proceed directly. A locked Desk does not hold up logout when nothing would be lost.
- Stopping, sleeping, closing, or switching a session to another agent or account now terminates the session's child process groups and orphaned descendants (`ppid 1`, such as leftover vitest workers) by tracked process group, remembered `(pid, start)` identity, or per-launch token—never by process name. Processes of other sessions and the user stay untouched, and consciously backgrounded commands remain running when Desk shows them in "What works in the background".

### Removed
- Automatic post-turn verification checks (`proof`) and the proof card under replies, on Start, on the morning page, in "Done for today", and on the phone. Desk no longer runs project test, lint, or typecheck scripts automatically after an agent finishes, and the related setting in Options -> Agents has been removed. Existing `proofMode`, `proof-config.json`, and `proof-runs.json` files are ignored without being modified or deleted.
- Automatic post-turn frontend screen checking and auto-fix before "done", along with the appearance summary rows under replies. The Screens map remains available on demand when opened and started manually, and the `front_problems` and `front_check_changed` MCP tools still work when explicitly invoked.

## [2.0.17] - 2026-12-28

### Changed
- Releases use thin LTO, and their dependencies are compiled ahead on `main`, so the installers for Linux and Windows are ready sooner.

### Fixed
- Mac: checking the screens of a project starts. Desk kept the copy of the project in its own data folder, and its sandbox denied reading that folder, so the start ended at once with a wrong hint about packages.
- Mac: projects in Next.js with Turbopack compile in that check instead of answering "Internal Server Error" everywhere. Turbopack refuses packages linked from outside the project, so the copy gets its own clone of them. Pages that need a database still show an error there: the copy gets no passwords and no network.
- Code checks at "Done" now follow the worktree where a turn actually changed files instead of running in an untouched conversation folder, label the card with the branch or folder that was checked, skip repeating checks that a sub-session already ran for the same code state, avoid attributing edits from unrelated concurrent sessions, and report "No tests" as its own neutral state rather than a red failure or green pass.
- Code checks at "Done" no longer raise a false "Check modified in this work" warning on recursive workspace commands (`pnpm -r …`) whose subpackage manifests and scripts are unchanged from git, explain runs interrupted by a new message plainly with what already passed while resuming automatically after the next turn without repeating already-passed checks, and ignore pre-existing untracked config directories after a restart.
- Windows: the consent to check the screens of a project holds in its other worktrees too. Git writes files there with other line ends, and Desk took that for a change and asked again.
- A sleeping session can be closed without waking it: "Close" is in its menu, and ⌘⇧Q works on it too. The same goes for a project or a branch whose sessions all sleep. "Undo" brings the session back asleep, with its conversation and the messages that waited. When Desk cannot close something, it now says why.
- The work tree no longer shows an empty row for a branch whose sessions stand under the Manager that gave them work. The branch is in the tooltip of the session.
- Every function was tried in the running app on macOS, Windows and Linux. The entries below come from those trials.
- Manager: after a restart of Desk it hears that its session is done, also when its chat is not open; its tools come back in the same conversation; the sessions of a Manager with YOLO work in YOLO too; closing a finished session also removes the working copy that Desk made for it; its cards and refusals follow the language of the window, and in "Read only" it names that mode as the reason.
- Sessions and chats: conversations come back after a restart also without tmux, with their name, model and effort. Stop no longer hangs after "Answer now", and it leaves only your own messages in the queue. A sleeping session says so and has a button that wakes it. Quitting asks first when sessions would be lost.
- Files: an edit that is not saved survives another screen, another session and a restart, and Desk asks before it is lost. A file that changed on disk is never overwritten without asking. Line ends and UTF-16 stay as they were. A selection and a dropped file reach the chat.
- Code checks at "Done": no card under an answer that changed nothing, and a missing program or missing dependencies read "Could not be checked" instead of a failure.
- Browser: a click in the address selects all of it, also after a click in the page. ⌘T opens a tab and stays in the browser.
- Mac: the hidden browser of agents no longer opens in place of your Chrome. Desk takes Chrome for Testing, then another Chromium browser that is not running (such as Brave), and ordinary Chrome last. It has its own profile, so pages may ask agents to sign in once more, and it ends with Desk. The old profile stays on disk.
- Windows: no console windows flash up, agents install through npm, creating a window or a tab no longer blocks Desk, opening Desk again shows the running one, and shortcuts work on keyboards where AltGr types a letter.
- Linux: pages, terminals and the window share the space correctly, "Keep awake" says whether it works, limits of Wayland are explained, and the package recommends tmux.
- Calls: words said to a chat reach OpenAI only after your consent, also when that chat sleeps or may move to Codex after a limit.
- Bots and automations: a removed bot takes with it what it said, memory that was not saved is kept, and an automation with a webhook shows its address.

### Known issues
- Windows on ARM: close Desk before you run a new installer by hand. A system service holds the program file while Desk runs, and the installer stops.

## [2.0.16] - 2026-12-27

### Added
- Chats work with OpenCode 2 (from 2.4.4 on), next to 1.19.3 and newer 1.x. Every step still asks for your consent and goes through the safety brake; a version that Desk does not know yet is named, with what to do. The tools of Desk also speak the MCP version of 2026-07-28, and older agents connect as before.
- Pictures in a conversation: an agent can ask Desk for an illustration (`make_picture`: a description, a shape and an optional reference from its folder), and the picture stands in the answer on the computer and on the phone.
  - Desk uses a tool you already have: Antigravity, and when it is missing, signed out or out of limit, Codex with a ChatGPT plan. With neither, the agent hears why and draws a card or an SVG instead.
  - The tool runs without a window in a new empty folder, with no access to the project, one picture at a time and for at most 160 seconds. Desk stops it as soon as it wants to do anything but draw, and takes only one file, checked to be a real picture.
  - Under the picture you see whose limit it used, with "Save in the project" and "Make another"; a click enlarges it.
  - Settings -> Chat -> Pictures turns it off and sets how many one conversation may have (5 at first). A limit that has ended is told in one sentence and not tried again until it is back. Nothing is ordered while Desk is locked.
  - Only the description and the reference leave the computer: see `docs/PRIVACY.md`.
- Core backend for automatic frontend screen checking (`src/front/` + `front-check` crate):
  - Path-dependency integration of `front-check` across macOS, Linux, and Windows, with an explicit plain-language warning before first run on systems without an OS process sandbox (`sandbox-exec` or `bwrap`).
  - Cached non-spawning frontend detection, owner-only consent with SHA-256 tamper detection on the start command, `package.json` scripts, and server configs (expiring consent on edits), plus Safety brake enforcement on start commands.
  - Private `0700`/`0600` storage in Desk's support directory (same-volume APFS copy placement via `worktree_disk`, strict screenshot name traversal validation, 2 GB LRU disk budget, 5 GB minimum free space guard for mapping, and automatic map inheritance & cleanup across git worktrees).
  - Crash- and `SIGKILL`-safe child-process cleanup (`process_guard` + pipe-EOF watchdog + startup orphan sweep), Smooth work heavy-slot queuing (`Guard::try_take_desk_test`, one run per computer), and ordered ~200 ms `front://event` batches with monotonic sequence numbers.
  - Post-turn incremental checks for both chat and terminal sessions (cancelling active runs on new turns), optional auto-fix before "gotowe" (max 2 rounds per human turn, skipped when AI limits are exhausted), sanitized untrusted-data blocks in agent prompts, one-time synthetic mock preparation, read-only + consent-gated MCP tools (`front_problems`, `front_check_changed`), and phone remote endpoints (`FrontState`, `FrontShot`, `FrontFix`, `FrontKeep`).
- Inline graphic cards (`desk-karta`) in chat replies on desktop and mobile, sharing schema, strict validation, limits, and deterministic math in `packages/protocol/src/chatCards/` (reusing `liveBoard` plurals and number formatting).
  - Seven card kinds matching the approved mockup: decisions (`sprawy`), work status (`prace`), line chart (`wykres`), timeline (`os`), before/after comparison (`porownanie`), diagram (`schemat`), and line drawing (`rysunek`).
  - Five states: ready, streaming (delayed ~300 ms skeleton to prevent flicker), empty, invalid data (safe plain-text fallback), and older/stale (read-only).
  - No HTML or network URLs allowed in card payloads; before/after images only resolve safe project-relative paths or `artifact:<id>` references.
  - Decision cards never grant tool approval: they compose a visible plain-text message sent via the existing send/queue path with a double-click guard. Drawing cards support stroke-by-stroke animation (respecting `lib/chatMotion` and reduced motion), pen, arrow, undo, comment, and sending the annotated PNG sketch through existing attachments.
  - Every card offers "Show as text" and "Copy as text" (charts copy as a tab-separated table); drafts, choices, and sketches persist across session switches and collapsed tiles.
  - Concise prompt instructions (<= 1200 chars, PL/EN) are injected only for chat-view sessions when enabled, with a toggle in Settings -> Chat. Older mobile clients receive stripped plain-text fallbacks automatically.
- Phone calls with continuous audio: the phone recognizes your words, which works much better in Polish than the model on the computer. The agent of the call still answers and the computer still speaks with Reverb-TTS. It needs a new app and a new Desk; with an older one of them calls work as before.
  - The sound comes from the microphone that the call already uses, so there is no beep and the earpiece does not change. Desk still decides when a sentence ends and when you interrupt it.
  - The iPhone and phones with Android 13 or later can do it. When the phone cannot, reports an error or does not answer within 2.5 seconds, the computer recognizes the same sentence. A sentence never reaches the agent twice. After two failures in a row the computer listens until the end of the call.
  - The sound stays on the phone when it has Polish for recognition without a network. Otherwise the phone sends it to its speech service, usually Google or Apple. The settings of the app say so.
  - "The phone recognizes speech in calls" in the settings switches it off, from the next call on. Then only the computer listens and the phone sends no sound to Google or Apple. When the computer cannot listen, the call goes on in writing.
- Phone calls with continuous audio: you can add something while Desk recognizes, thinks or works, and it changes the work that goes on. Before, those words were lost. Several additions keep their order, none is sent twice, and you hear one answer to everything. It needs only a new Desk on the computer, not a new app.
  - Claude takes the words into its running work, in a call with Desk, with a bot and with a session in a terminal. In calls with Desk and with bots another agent is interrupted and asked again with both together, but only while it has not used a tool. After that, and in a terminal with another agent, the words go out right after its work ends.
  - A cough or a knock no longer ends an answer. Desk goes quiet, and when there were no words it goes on from where it stopped. Real words interrupt it as before.
  - "Stop", "przestań", "anuluj", "cancel" and the like, said as a whole sentence, end the work. Said while an answer is only being read, they end the reading.
  - Words added while Desk is thinking are not shown in the conversation on the phone yet.
- In a phone call with continuous audio you can interrupt Desk with an ordinary voice, at the ear and on the loudspeaker. Before, that took a loud voice without any gap between syllables. Desk usually goes quiet about a quarter of a second after you begin, and your first words are recognized with the rest.
  - Desk measures in every call how much of its own voice comes back from the phone and how loud the room is, instead of using one fixed level. Its own echo does not interrupt it: what sounds like Desk and has the same words is ignored.
  - A cough can quiet Desk for a moment, and then it goes on. Whoever talks quietly on a loudspeaker that plays Desk loudly still has to raise the voice.
  - An agent in a call answers in Polish also after a single word that was recognized as another language. When ChatGPT writes your words in another alphabet, the model on this computer listens to the same recording again.
  - The app on the phone does not need an update for this.
- In a voice call the agent now knows that it is one: a call with Desk, with a bot and with a session, on the phone and on the computer. It is told that the words come from speech recognition and may be wrong, that the answer is read out, so one or two short sentences without lists, code and links, and to ask again when a sentence makes no sense.
  - This goes along only with what is said. It is not shown as your words, and a written chat does not get it.
  - A session of another agent than Claude in a terminal gets it only when its message field can take it; OpenCode gets a short version, and none with a long sentence.
- Phone calls through ChatGPT: with Codex installed and signed in with a ChatGPT plan, a call goes through ChatGPT's live voice. You speak and interrupt as in an ordinary call, also when the window of Desk is hidden.
  - Before any sound of a call goes to OpenAI, Desk asks once on a notice card ("Talk via ChatGPT" or "Stay with the voice on this computer"). Until you answer, the call runs on the local voice. You can take the consent back in the settings, also during a call: Desk then changes to the local voice at once and drops the sound it has collected.
  - What you ask for goes to the agent of the call. Desk says and shows what it handed over, takes additions while the agent works, and "stop" cancels it. The safety brake works as everywhere, and nothing is approved by voice.
  - Desk goes down one list, and a failure does not end the call: ChatGPT live, recognition by Codex, recognition by the phone, Whisper on the computer. In the last three the agent of the call answers and Reverb-TTS speaks.
  - Settings have one choice in place of the earlier switch: "Automatic", "ChatGPT via Codex" and "On this Mac (Whisper and Reverb)", with a line that says which voice is used now and why. Choosing the voice on this computer also takes the consent back.
  - The app on the phone does not need an update for this.

### Changed
- Code checks at "Done" now run by themselves after an agent turn that changed files — in chats, sub-sessions and terminals, also while the Desk window is hidden — without asking for confirmation over and over:
  - A project is confirmed at most once. That choice holds across all of its worktrees and branches at the same time, confirming in one worktree no longer invalidates another, and earlier saved confirmations carry over without asking again.
  - Version bumps, dependency updates and other manifest changes that do not alter how checks run no longer invalidate anything. A new check command added later does not start by itself; the card proposes it without holding up the confirmed checks.
  - When the work actually changed a check script or test configuration, Desk still runs the check by default, shows "Check modified in this work" with a preview of the change, and marks the result with a warning instead of ordinary green — in chat, on Start, on the morning page and in "Done for today".
  - Options -> Agents -> "Code checks after agent work" offers three modes: "Check automatically" (default), "Ask when a check changes" and "Button only".
  - A check stopped by the safety brake no longer asks in a loop: the card explains in one sentence what stopped it and lets you change the project's active checks on the spot. Workspace script runners (`pnpm -r`, `--filter` and package workspaces) no longer trigger a false safety-brake refusal.
  - Checks run once per code state, stop when a new turn begins, skip commands already covered by a broader check in the same run, run Rust checks one worktree at a time on top of the "Smooth work" queue, and stay in the background without opening windows or taking keyboard focus.
- Chat motion on the computer now covers the rest of the conversation: sending a message lifts the bubble out of the composer and settles the field back to one line, the active thinking/working line carries a single moving light and tabular rolling seconds, question and approval cards enter from below (with buttons active from the first frame) and fold to one line after you answer, queued messages slide smoothly into the conversation and reorder without jumping, the floating "To bottom" button slides in when you scroll up, and the time and action buttons settle in a reserved slot when an answer finishes or stops. Opening old threads, switching sessions, waking a sleeping session, reduced motion, hidden tiles and hidden windows play no animations.

### Fixed
- The account of a conversation can be changed without changing its model: in Conversations, in tiles, on the phone and also when the conversation stopped at a limit. It works for every agent with more than one account, and the conversation, the model and the effort stay.
- With "Switch accounts automatically" on, a conversation that hits its limit goes on by itself on another account of the same agent, and when none has room, on another agent. Before, this worked only for Auto, bots and at night. It works also in sessions opened by a manager, does not send your task twice, never moves to an account paid by an API key, and does not answer a question that waits for you. When it cannot switch, the conversation says why.
- Changing the account from the phone no longer ends with "This conversation is already open" or "This session already works on the chosen account": a chat changes its account in place, and a terminal moves to the first free number when its own is taken there. The app on the phone does not need an update for Claude; for other agents with more than one account it does.
- A conversation stays whole when you change the agent, model, effort, permissions, account or folder: the next message continues it, in Conversations, tiles, bots, the team channel and on the phone, also after Desk restarts. When the new agent cannot open the earlier session, Desk gives it the record of the conversation. Only the middle of a very long one is shortened, and the agent is told so.
- Sessions on removed worktrees keep a name on desktop and phone. Managers can close their idle, merged sessions overnight. Closing checks the last known branch and waits for disconnected disks.
- Accounts and limits ("Connected accounts", status bar and phone limits): removed the empty Gemini CLI card from limit views and the account counter while keeping Antigravity (including Gemini model group limits) and Gemini CLI session launching intact. Each quota window (5 h, 7 d, per-model and Antigravity groups) now displays its own reset time, countdown, elapsed marker and Desk 1 pace/budget forecast directly beneath its bar, removes the shared card-level footer timer, aligns meter rows cleanly across adjacent cards, reports unknown reset times without borrowing from other windows, hides stale percentages after a window expires, and ensures Codex live `app-server` probes find `node` on minimal GUI `PATH`s so both 5 h and 7 d windows load reliably.
- Desktop views now fit the skills matrix and camera errors in narrow windows, guide users through empty skills and sessions, and keep automation channels, bot notices and proof checkboxes in place. Fixed missing English labels and Polish transcription counts.
- Reading higher up in a conversation while an answer grows at the bottom no longer pulls the text away under your eyes, and expanding or collapsing steps keeps the clicked line in place.
- Phone chat: tapping the iPhone status bar to jump to the top now turns off auto-follow, and a missed scroll-momentum end event no longer leaves auto-follow stuck off until the next gesture.

## [2.0.15] - 2026-12-27

### Added
- The name of a session in a chat, such as `desk2-claude3-6281feec`, is a link: a click opens that session, like a click in the tree. It works in answers (also in inline code), in the rows about sub-sessions and in messages between sessions, in the chat view and in tiles.
  - The tooltip has the title of the session, and the link is reached with the keyboard too.
  - A closed session is a link while Desk knows its conversation and the history has it: a click goes back to it, as from "/resume". Otherwise its name stays text.
  - A name that a later session got still means the earlier one in older answers, or stays text: it never opens the newer session in its place.
  - Names in blocks of code stay text.
- "What's new" is a screen that says in plain words what changed: the most important news of the versions you have not read, each with "Show" where there is something to open, then "Faster and lighter", "Phone" and "Fixes" folded. The list on the left opens any older version, and the technical list is one link away.
  - After an update a small grey dot on "More" says that there is something to read. Nothing opens by itself, and the dot goes out once the screen is opened. A fresh install starts without it.
  - Descriptions exist from 2.0.11 on, in Polish and English. Older versions show their technical list. A stable release without a description is stopped by the checks.
- Proof without photos at "Done": Desk itself discovers project checks from repository files, asks you to confirm them once per project, and runs them on the exact code state an agent handed back. Agents have no tool to write or change the result.
  - Checks go through the safety brake and the "Smooth work" heavy-work test limit, run without secrets in the environment or captured output, support timeouts and cancellation, deduplicate on the same code state, and turn stale (never green) after any edit.
  - A test script or config edited in the branch is never run automatically until you review the diff and confirm it again. Missing checks never look like success.
- Informational test-audit warning computed from the real git diff whenever an agent modifies, removes, or disables an existing test (including edits via shell). New test files and additive tests never warn, and the notice never blocks completion.
- Persistent rejected-ideas list for mockup revisions and denied task steps that survives conversation compaction and restarts, is automatically re-injected to agents, and can be reviewed and cleaned up in the side panel ("Pamięć" tab).
- Bots that wake up when something happens. In the panel of a bot, "Routines" now asks when it works: at a set time, or when a file comes to a folder, a push or a new PR is there, or a webhook is called. Any folder of this Mac can be chosen, and one sentence says what comes out of the choice and how often it would have woken the bot in the last week.
  - Desk itself compares names, sizes and dates, so while nothing happens no agent starts and no limit is used. "Today" shows how often the bot woke up and how often Desk checked without it.
  - Things that come within two minutes are one run. At most 10 wakings a day (5 or 20 on choice), at once, once an hour or once in the morning. At night, and after "Done for today", Desk collects and wakes the bot once in the morning. What waits is kept on the disk, also when Desk is closed, and nothing is given to the bot twice.
  - After three failed runs in a row the bot is not woken any more. A folder or GitHub that cannot be read is said once. In each case a card in the conversation says why the bot sleeps and has the button that helps: "Check again", "Wake now", "Try now".
  - A run says what woke it, and "Run again" gives the bot the same things once more.
  - Desk cannot tell the bot's own files from yours: a file that comes while it works wakes it once more, and what comes during that second run waits for the next waking.
  - Only for folders where you alone put files. Reading what other people send, without tools and passwords, comes later, and so do test results, issues and mail.
- Phone calls, Android fallback voice and audio routing: fallback system TTS now plays with `USAGE_VOICE_COMMUNICATION` + `CONTENT_TYPE_SPEECH` so earpiece, wired headset and Bluetooth routes are honoured instead of falling through `USAGE_MEDIA` to the loudspeaker; keeps `MODE_IN_COMMUNICATION` active for the whole call, returns the real active route so the microphone closes during speech whenever the earpiece/headset route cannot be confirmed, opens manual "Talk to Desk" calls on the earpiece/headset by default while remembering the last speaker choice, and shows a quiet one-line update hint when the paired desktop Desk is too old for live audio.
- Phone calls, continuous audio with desktop Reverb-TTS: when the paired computer has Reverb-TTS and a local speech model ready, calls stream compressed 16 kHz IMA ADPCM audio (65.6 kbps each way) over the existing encrypted iroh connection using a single open microphone with hardware echo cancellation (no start/stop recognition beeps), playing Desk's Reverb-TTS voice in the earpiece/headset by default (with speaker/headset/Bluetooth switching and remembered speaker preference for manual calls). Falls back seamlessly to the phone's voice with a short notice when Reverb is missing or the link is weak.
- "Accounts and limits" shows how fast the weekly limits and the limits of single models are used, and when they run out at this pace. There are three views, and Desk remembers the one you chose last:
  - "Bars": a row for every limit with what is used, what will be used by the reset, how much of the week has passed, and how much a day you can use to last until then.
  - "Chart": the readings of one account since the reset, with a dashed line of the forecast, for the week or for the 5 h window. Point at it to see the numbers of a moment.
  - "Timeline": the limit that ends first, with the time left, and how long each limit lasts.
  - The pace is the average since the last reset. In the first three hours of a week there is no forecast. Desk keeps the readings of model limits from this version on, so their line begins with the first one.
- Helpers of Claude in a chat show the model they work on, for example "Fable 5.2 · Reads the docs": in the list "In background", in its row under the session, in the tooltip of the button in the header and at the helper in the session tree. The model comes from the helper itself, or from the call that started it. When neither names one, nothing is shown.
  - A helper that the answer waits for is now on the list too, with "Stop", like a command. It does not keep the chat from sleeping and wakes nobody.
- A model that costs much more than most has the mark "pricier", with its price per 1M tokens in the tooltip: at the session in the tree, on the model button of the message field, at a helper and in the list of models.
  - The rule is the price alone: from 30 USD per 1M tokens of output, for models of every maker. Now that means Fable and GPT-6.3 Astra, and not Opus, Sonnet or Haiku. A model without a known price has no mark, and neither does a session in a terminal, whose model Desk does not know.
- "In background" also lists the command that the answer of Claude in a chat waits for now, once it takes more than a few seconds: its name, the command, how long it has worked, its last lines and "Stop". Stopping it ends only that command, and the answer goes on.
- On a Mac "In background" also shows what agents do not tell about: commands in terminals and of other agents, and what a finished command left behind, such as a server started with `&` or `nohup`. Each has its command, how long it has worked and "Stop", also after the agent or its session is gone.
  - Stopping one ends only that one. It is asked to end first and ended by force after five seconds. An agent, a terminal, Desk itself and programs of other users never get a signal.
  - What Desk cannot recognize or tie to a session is shown without "Stop", with its folder when that is known. That includes most of what was started before Desk.
  - The output of these is not shown, and an agent in a terminal is not told that you stopped something. Containers and other computers are not seen. On Linux and Windows nothing changes.
- A skill for designing mockups comes with Desk: `desk-mockups`. It tells an agent to start from the design rules of the project, which layout and spacing guidelines to open for which screen, what to check, and to show the mockup before it builds anything.
  - Claude, Codex, Gemini, Antigravity, Grok, OpenCode and Mistral Vibe get it as a link in their own folder of skills, once they have been set up on this computer. Because it is their folder, they also see it outside Desk. A skill of yours with the same name stays as it is.
  - On the Skills screen it is marked "built into Desk". You can read it there and turn it off for each agent; it stays off after an update. The table has two new columns, Antigravity and Vibe, which work only for the skills of Desk for now.
- On macOS 15.4 and later the built-in browser runs Safari extensions, for example Bitwarden. The new "Extensions" button lists those that came with the apps on this Mac; "Load from a folder…" takes an unpacked one. Desk brings none itself.
  - Before anything is added, Desk shows who signed it and what it will be able to do, and you choose between all pages and a question on every new site. Later requests for more wait for your answer in a strip above the page.
  - The icon of an extension stands on the bar and opens its own window. In the list you can turn an extension off, hide its icon or remove it together with its data.
  - Pages opened by agents, and all pages in the browser of a bot, have no extensions until you turn that on, because an agent can read what is on its page. Agents never see the pages of an extension itself, such as an open vault.
  - Touch ID and other things that need the app of the password manager do not work. Where extensions are available, the button that opens the page in a Chromium window is now called "Open window".
- "+" of a project has three choices: "Chat", "Chat CLI" (the agent in its own terminal) and "Terminal (CLI)", which now opens a plain shell. A remembered "Terminal" goes on opening the agent's CLI. With chats turned off the menu offers the other two.
- Closing all sessions of a project, or its last one, also asks whether to take the project off the list. "End and remove from the list" does both at once; the folder on disk stays, and "Undo" brings it all back.
- The question of ⌘⇧Q before closing a session or a project also has "Sleep": the agents stop, the sessions stay on the list and go on with their conversations once you wake them.
- "Edit details" has 16 colors instead of 6, ordered by hue. Projects keep the color they have.
- "Edit details" of a project also takes any color of your own, from the color picker or written as #RRGGBB, and one of 24 icons that the list of projects shows instead of the folder. An emptied color field gives back the earlier color. Closing a project and "Undo" keep both.
- Arrow up in an empty message field of a chat brings a message back to be changed: the newest one that waits in the queue, or else the last one you sent. More arrows up go to older messages, arrow down to newer ones. A changed message goes out as a new one; the old one stays in the conversation. Its images and files come back with it.
- The shortcut that improves the prompt can be changed in Options, Shortcuts. The new key works in chats and in terminals; ⌘G stays the default. Ctrl+G in a terminal belongs to Claude Code and goes on working there.
- While a chat improves the prompt, a purple ring goes around the message field and "Improving the prompt…" stands beside its buttons. When you write on meanwhile, your text stays and can be improved again at once.
- A session of Claude that has set itself a wakeup says when it comes, for example "wakes at 20:05", in its header, in the tree and in the list of conversations, and no longer "idle". The hour is local, and on another day the date stands before it. It works in chats and in terminals.
  - Only a wakeup that comes once is shown. A task that repeats is not, because it never ends.
  - What works in the background now comes first. After the hour the text goes away.
  - A wakeup does not keep a chat from sleeping: after 10 minutes off the screen the agent stops, its wakeup does not come and the text goes away too.

### Changed
- Chat replies on the computer and the phone now move smoothly as they arrive: new words fade in without shifting text that is already on screen, active work steps carry a single soft moving light and turn into a checkmark when done, collapsible thoughts, steps and file changes open and close smoothly (with very large file previews opening at once), line-change numbers roll up to their new values, and the "Done" check card enters cleanly. Opening an older conversation, switching sessions, scrolling up, turning on reduced motion, or leaving a tile or the phone in the background plays no animations.
- "Live screen" asks the model less often and acts sooner. The model may send the whole plan at once, also with buttons that only appear after an earlier step, and Desk starts each step as soon as it has arrived whole, while the rest of the answer is still being written.
  - A button of a later step is named, and Desk waits a moment for it. When the name fits several things or none, Desk does not guess and asks the model again with a fresh view.
  - After every step Desk itself checks what happened. A step without the expected effect, an error, a question or another program in front stops the rest of the plan, and the model gets the new view and the reason.
  - "Done" is said only after such a check or a fresh look at the screen, not because the model said so.
  - Every step still goes through the same consents and locks right before it is carried out. A question for your consent holds the rest, and Stop, a pause or a new request also cancels an answer that is still arriving.
- "Live screen" lets go of the mouse at once when you move it or type, and the bar says "Paused, the mouse is yours". Desk comes back by itself after 2 seconds of rest (4 after a click or a key), always with a new look at the screen. A pause you turned on yourself and Stop never end by themselves.
- CI test return and Manager auto-wake stop forwarding raw errors after two consecutive fix rounds with the same failure or non-decreasing failing check count, tell the agent to change its plan, and escalate to you if the next round still makes no progress. Every automatic message counts toward the upper round cap.
- Bot run cards on the computer and the phone now show the whole report directly in the conversation — lead, all case groups expanded, and all sections — without a separate "Read the whole report" view or truncated partial output. Opening a run from a notice or the run list scrolls the conversation to that run's card.
- A session whose answer has ended while its helpers or commands still work says "works in background" in its header, in the tree, in the list of conversations and in the command palette, and no longer "idle". Claude in a terminal tells this itself at the end of its answer, also for helpers and on every system. Only the words and the icon change: notifications and sleep go by the same state as before.
- A session in Manager mode is no longer woken while a session it opened only waits. When Claude, in a chat or in a terminal, ends its answer but left tests, a build or a watch in the background, Desk waits until the agent has gone on and really ended. A failure or a question goes to the Manager at once.
  - A preview that never ends does not hide the end: after 15 minutes without a new answer the message goes anyway and names what still works. For something that keeps on waking its agent the limit is an hour.
  - For other agents and whenever Desk does not know about the background, the message goes at once, as before.
  - The Manager goes on for as long as the work moves. A new commit in the folder of one of its sessions, or a closed session, begins the count of five messages again. An answer alone does not.
  - After 30 messages without a word from you it stops in any case, and the last message says which of the two limits was reached. While the limit of its account is used up, Desk keeps the message and sends it when there is room again.
- ⌘Q puts the selected session to sleep at once, also one that works, instead of closing it. The next awake session gets the focus. ⌘⇧Q asks as before.
- The improved prompt follows the rules of the classic Desk again: a task starts with "Cel:" and "Kontekst:", keeps what you allow and forbid, and ends with the request to finish the whole work, to ask before deleting and to sum up in plain words. Desk 2 had an older version of these rules. Follow-ups, questions and ideas stay as they were.

### Fixed
- A sleeping session stays on the list until it has really opened and its chat is back. Before, closing the question about the account, or an error, took the session off the list with its conversation, and Desk still said that it woke up. When one session of a project cannot be woken, the others wake up and Desk says which one failed. Two quick clicks wake it once.
- A command started with "Run" can be put to sleep and woken up: Desk remembers the command and starts it again. One that an older Desk put to sleep stays on the list, and Desk explains that its command has to be started again.
- A new session, also one opened by a Manager or from the phone, no longer gets the number of a sleeping one. Before, it could erase the conversation of the sleeping session and stay hidden behind it.
- A terminal session no longer stays marked "works in background" after its background tasks finish or the session is put to sleep.
- Clickable session names in chat now keep a sleeping session open instead of jumping back to the first awake session, leave sleeping sessions of hidden projects as plain text, keep older mentions pointing to history when a slug is reused by a sleeping session, let you drag-select part of a name to copy without switching sessions, and preserve your custom title for closed sessions.
- Pale labels, placeholders, keyboard shortcuts, filter counts, and status tags now have enough contrast against their backgrounds in all twelve window themes. Also fixed the theme picker circles flattening in narrow windows, the voice wave crossing the status text, the model name getting cut off in Sessions at medium widths, and layout overlaps with longer text in Docker, Skills, Start, and Bots.
- In a split view, a session opened from outside the tree (for example from a workflow) takes the pane that has the focus. Before, it could get the focus and stay off the screen.
- A chat whose terminal has ended while its own command still works says "works in background", not "finished".
- The arrow keys no longer write an empty box into a text field. When macOS hands an arrow over as text, the character is stopped and the cursor moves.
- ⌘Enter (Ctrl+Enter on Windows and Linux) starts a new line in the message field of a chat, as Shift+Enter does. Before, it sent the message.
- The message field of a chat grows with its text. Before, it stayed at two lines, so after "Improve prompt" only the end of the text could be seen. A very long text scrolls inside and starts from its beginning.
- ⌘G improves the prompt in a chat too. Before, the message field of a chat knew only Ctrl+G.
- Improving the prompt works in terminals with the current Claude Code again. It keeps the draft in a new folder, which Desk did not know, so a text editor opened instead.
- Questions of agents in a tile of Sessions show their answers in full. Long descriptions ran out of the frame in one line.
- When only one answer to an ordinary question cannot be taken back, only that one has to be held. Before, all of them had to be, and the description of a harmless answer stood above them as a warning.
- The Claude that Desk starts only to read the commands or the context of a chat no longer gets the hooks of the queue of heavy work.
- `pnpm check` passes on Node 26, whose own `localStorage` hid the one of the tests, and on a computer where Desk has written its queue settings.
- A consent with a long command no longer pushes "Allow" and "Reject" out of its tile. The command scrolls inside the bar and the answers stay in sight, also in a small tile.
- The right-click menu of a session closes that session. Before, it offered to remove and group the whole project.
- Chats in tiles work without tmux. Before, Desk without tmux opened the CLI of the agent whenever you picked "Chat".
- Without tmux, closing a session no longer holds up the other terminals, and a new shell does not wait for git.
- A terminal with an agent no longer comes back empty when you switch to it. Desk restored the screen from before the agent started, and it stayed blank until the agent drew something.
- Switching between terminals, and closing one, no longer freezes the window for up to half a second. A hidden terminal keeps its graphics context until another one needs it.
- "Edit details" and "New group" open in the middle of the window again, not in its top left corner under the window buttons. "Edit details" shows the saved color, and saving only a new name no longer changes the color.
- Switching sessions with ⌘1–9 shows the chosen one at once. Before, the tile could go on showing the previous session for up to 15 seconds.
- "+" and "Chat" opens the chat from the first moment. Before, the tile could start with the agent's default view, or as the terminal of an older workflow with the same name, and show its CLI instead.
- ⌘A selects all the text of the field you write in, such as the message field of a chat. Before, it did nothing on macOS.
- Safety brake: some ways to write a command hid what stood behind it, so it ran without a question. The brake now sees it.
  - A commit or a pull request with its text in `"$(cat <<'EOF' … EOF)"`: an apostrophe, a bracket or a lone quote in that text hid the rest of the line, for example `&& git push --force origin main` or `&& npm publish`. The same went for a comment or a `case` inside `$( )`.
  - Arithmetic with a shift, such as `((1<<2))`, hid all lines after it. So did a here-document with an unusual end word. When its end is not found, its lines are now checked as commands.
  - A here-document for a group, such as `(bash) <<EOF`, is checked, and so are letters written as numbers in more forms, such as `$'\U00000072m'`.
  - A command with more nested brackets than can be checked, one that bash and zsh read in different ways, or one with a quote or a bracket left open, is refused, and the agent is asked to split it.
  - Text that `cat` hands to a shell counts as commands: `cat <<EOF | sh`, also with `bash -s` and other options. The same text for `grep`, `tee` or a file is still only text.
  - A `#` behind a carriage return, or at the start of a line that goes on from the one before inside `$(…)`, no longer hides the rest of the command.
  - The brake now understands more complex shell syntax and stops commands it cannot parse with certainty.
- Mistral Vibe asks Desk about every command in every mode. Before, outside full rights, it ran some by their first word, and some versions let `echo x > file` through that way.
- A question for a consent with several choices that let something through now says for each choice what Desk will let through. Before, it said that the safety brake would ask anyway.
- Phone calls with continuous audio: when dictation in Desk is set to Codex, the same service recognizes what you say in a call, and the sound of the call goes to OpenAI for that. If it does not answer, the model on the computer takes over.
- Phone calls with continuous audio: the voice is no longer distorted in either direction, which also helps Desk recognize words. Desk keeps the first syllables when you interrupt it, goes quiet at once, does not take its own voice for yours at the end of an answer, and a long answer no longer looks like a weak connection.
- Phone calls with continuous audio on Android: with the earpiece or a headset the microphone no longer goes through two noise reductions, which took the consonants away and made Desk hear other words.
- Phone calls with continuous audio understand you better: a quiet voice and a one-word answer are heard, and a short sentence is no longer repeated in the text many times. Dictation with Whisper no longer repeats a short sentence either.
- Turning a skill off for OpenCode wrote a rule that OpenCode 1 does not accept, so it refused its whole configuration in the terminals of Desk. The rule now has the right form, and it also works in chats.
- A session of Mistral Vibe or another agent from the catalog shows its chat, where a delegated task goes, and not an empty terminal.
- In its conversation a bot that works with Mistral Vibe, OpenCode or another agent from the catalog can call you when you ask it to. Before, only bots with Claude, Codex or Gemini could.
- Phone, "Talk to Desk": loudspeaker echo of Desk's own speech no longer interrupts the answer or sends Desk's words back as a new turn; iPhone shares the voice-processing audio session with speech synthesis (and activates it before speaking so the hardware mute switch does not silence replies), and Android passes the primary language subtag so Polish is spoken with a Polish voice instead of falling back to the system default.
- Phone, "Talk to Desk": interim speech is submitted when the OS recognizer ends without a final event instead of staying stuck on screen; speech synthesis serializes stop and speak calls, recovers from unexpected OS interruptions, and surfaces playback errors, missing language voices, empty computer replies, recognition errors, locked Desk, account limits and missing agent binaries in plain words instead of staying silent.
- Phone, "Talk to Desk": shorter pause detection before finalizing speech, faster progress polling (300 ms), pre-warming the agent on call start and low-effort responses on the computer reduce the delay before the first spoken word.
- Desktop, live voice and system bar: microphone denial, account limits, missing tools and unexpected background voice exits are reported in plain words instead of falling back silently.
- Codex limits now refresh directly from Codex every few minutes, for both the default account and additional accounts, without starting a Codex session. When a limit resets early, Desk clears the remembered exhaustion, shows the fresh numbers on the computer and the phone, and stops skipping Codex when picking an agent.
- The bottom status bar now labels every reported limit window for every agent (for example `5h 4% · 7d 45%`), showing only the window an account actually reports when there is one. Clicking its refresh button asks the providers again immediately.
- Built-in browser sign-ins now stay shared across regular sessions and survive restarts, including session-only cookies (without an expiration date) and Windows WebView2 data directories. Bots keep their own isolated stores, also when they answer in the channel of the team, and signing out clarifies that it affects all regular browser sessions while leaving bots and Chrome untouched.
- Built-in browser profile import and Chrome sign-in windows now pass all headless switches before `about:blank`, wait longer for background cookie reads, skip expired cookies, fail with a clear reason if no active sign-ins can be saved or if a sign-in window closes prematurely, and close the profile panel reliably after sign-out.
- On macOS, `Cmd+A`, `Cmd+C`, `Cmd+V`, `Cmd+X`, `Cmd+Z`, and `Cmd+Shift+Z` now work in built-in browser pages and address bars (`Ctrl+A` keeps standard macOS beginning-of-line behavior), while focused terminals keep `Cmd+A` inside the terminal and ignore `Cmd+Z` / `Cmd+Shift+Z`. Submitting the address bar returns keyboard focus to the page.
- Each session (including multiple sessions in the same project, Manager sessions, Manager sub-sessions, and standalone conversations) now has its own isolated built-in browser — with separate tabs, active page, back/forward history, pane width, focus, and agent control — while still sharing owner sign-ins across regular sessions without copying cookies. Bots keep isolated tabs and isolated sign-in stores. An agent therefore no longer reaches a page you opened on the Browser screen: open it beside the conversation.
- On macOS, the hidden Chrome that Desk starts for agents no longer leaves a copy of the program behind each time. The copies took almost no space, but disk tools showed them as hundreds of gigabytes.
- Closing a session closes the pages its agent opened; yours stay. Deleting a bot also deletes the sign-ins of its built-in browser.
- Select All in chat (session tiles, Conversations, and bot chats) now selects only the focused conversation — including older and offscreen messages — without selecting the sidebar, buttons, or other tiles. From an empty composer it selects the conversation right away; with text in the composer, the first press selects the draft and the second selects the full conversation (`Cmd+A` on macOS, plus `Ctrl+A` outside text fields on macOS while preserving system beginning-of-line in inputs; `Ctrl+A` on Windows/Linux). Copying afterwards produces a clean chronological transcript split by speaker without button labels, line numbers, or hidden elements.

## [2.0.14] - 2026-12-26

### Changed
- Phone: "Talk to Desk" has a calmer full-screen look in dark and light themes — Desk's mark and a greeting (with your first name when known) give way to the conversation once you speak, one bottom bar holds typing, microphone and end, and vertical light bars above it react to your voice. Incoming calls from agents and bots share the same calm style. The light stops moving in the background, when muted or typing, and with reduced motion.

### Added
- Safety brake: agents go on with full rights, and Desk asks before four things: sending to a foreign address, paying, publishing and deleting for good on a server, in a repository, a database or the cloud. The usual card shows the target, taken from the command, and has no "Always". Everything else runs without a question.
  - Files outside the project, and a whole project, are not deleted: the agent is told to move them to the Trash.
  - It works for Claude in chats, terminals, bots and workflows, and for OpenCode and Mistral Vibe in chats. Other agents, and these two in terminals and bots, are marked "no safety brake" where their permissions are chosen.
  - In the browser of Desk it asks for every agent before a button that pays, publishes, sends or deletes, by the name of the button. Pages on this computer and its network are left out.
  - A bot or a workflow step that runs by itself gets a refusal at once and goes on with the rest. The same holds after "Done for today", and for a terminal while Desk is not running. What was not done waits on Start.
  - A consent you gave to a question of a Claude chat, by holding the button, covers the step it named, once and within an hour; for the release of one version 12 hours. Payments always show the card.
  - It reads commands and is no sandbox: what a script or a program does inside is not seen. The limits are in docs/SAFETY_BRAKE.md.
- The morning after "Done for today": when the silence ends, or when you press "I'm back", Start becomes one page of the night. The title says how many things wait and about how long they take, and the counts under it lead to each part. The page stays for six hours from when you first use Desk, survives a restart, and a new silence ends it. After a night without work it says so.
  - "Stopped at night" says when and why. A Claude session that stands at the limit of its account goes on at the account with the most room with one press, in the same conversation. A bot can be started again.
  - "To decide" has the ordinary questions with a recommendation, and one button takes them all. Consents stand apart and are answered one by one, and so are questions without a recommendation. Every press on an answer sends it at once. "Undo" asks the agent to stop and to ask again; what it has already done stays. Questions of terminals, those with several parts, mockups and workflows show the button that opens them.
  - "Went on at night" lists the sessions that went on at another account and the failed tests on GitHub that went back to their agent, with how those tests are now.
  - "Finished" keeps every result of the night also after it was read. Each unfolds to its last words, where Desk knows them, and opens its conversation.
- Questions in the window "Done for today" on the computer: at most three, only those a session stands still for. Consents come first, then what waits longest; one sentence says how many more wait until the morning. Nothing is chosen in advance, a choice can be changed or taken back, and the plan and the line at the bottom show its effect at once. The answers go out only with "Done for today"; "Cancel", the cross and Esc send nothing. When an answer cannot be sent, the window stays open and the card says why. A question answered elsewhere meanwhile leaves the window.
  - "Take the recommended" chooses the recommended answers of the ordinary questions. It leaves consents, commands, questions without a recommendation and the change of an account alone.
  - A consent has a lock, the whole command, and "Allow", "Reject" and "Wait until the morning". Questions with several parts or several answers, and those of terminals, are answered in their session.
  - When the limit of an account that works will run out before the silence ends, by its pace of the last two hours, the window says about when and asks whether to go on at another account of Claude, the one with the most room. That holds for this night only and changes nothing in Accounts. With "Switch accounts automatically" on there is no question, only a sentence.
  - With that consent or that setting, a Claude session that its limit stops during the silence goes on by itself at the other account, in the same conversation and with its waiting messages. A session comes to each account once in a night; when none has room, or when it waits for an answer, it stays for the morning. Desk has to be unlocked for it.
  - The plan also lists the bots and workflows that start by themselves before the silence ends, with the hour.
- Failed tests on GitHub can go back by themselves to the agent that wrote the code. The switch "Send failed tests back to the agent" is in Review and git, for each project, and is off until you turn it on. Once all tests of the latest change of a branch have ended, the open session on that branch gets one message with the names of the failed tests, their links and the part of the log that matters, without passwords and keys.
  - The agent has three tries for a branch. Then the matter waits for you on Start, with the changes that did not help. Tests that pass, or your own message in the session, begin the count again. Review shows the state, for example "The agent is fixing the failed tests, try 2 of 3", and stops it for the branch.
  - Desk waits while the session works or asks, while the limit of the account is used up and while Desk is locked. A test that fails on the target branch too goes to you and not to the agent, and so does a change that was not made on this computer. A cancelled run, or one GitHub had no machine for, starts once more and costs no try.
  - Desk merges and pushes nothing by itself and does not change the permissions of the session. After "Done for today" the agent goes on, and what needs you waits for the morning. Needs `gh` that is signed in; without it, or without a network, nothing happens and no error is shown.
- Desk shows what an agent left working in the background, for now in chats with Claude: previews, tests, watches and helpers. "In background: 3" is in the header of the session, under the session in the tree and, for all sessions together, in the status bar. The list has the name and the command, how long it works, its last lines and how it ended.
  - "Stop" ends one of them and "Stop all" asks first. The row says when it is being stopped, when that did not work and when it ended by itself. The agent stays on, hears with your next message what you stopped, and is told not to start it again without asking.
  - Desk does not guess. After the agent or Desk was closed, for a session in a terminal and for other agents it says "In background: ?" and never that nothing works.
  - The last lines are only on the screen and are never saved. An agent with something in the background is no longer put to sleep after ten minutes.
- "New project" says when a folder of that name already exists and opens a session in it. A repository from GitHub whose folder is taken can be cloned beside it under another name. Before, both ended with "already exists".
- Phone, "Talk to Desk": while the agent works, it says and shows what it does, for example which file it reads, and it starts to read the answer aloud at the first whole sentence. Needs the new Desk on the computer; with an older one the call works as before.
- Phone, "Can this phone ring?" in Options: shows what keeps calls from ringing, such as notifications, the full screen on Android, battery limits, Do Not Disturb and the settings of Xiaomi phones, with buttons to the right settings. "Test ring" rings after 8 seconds, so there is time to lock the phone.

### Fixed
- Calls from agents and bots ring on an Android phone also when the app is in the background or closed. Before, they came as an ordinary message. The ringing stops when the computer stops calling or somebody answers elsewhere.
- A test call from the computer waits until the phone confirms that it rings, and says when the settings of the phone silence it. A call that never reached the phone is listed as "Not delivered to phone" and not as "Missed". A missed call leaves a notice for a day that opens its conversation.
- Calls about the limits of an account no longer repeat every minute when both the five-hour and the weekly limit are nearly used up.
- "New project" works before a projects folder was ever saved, also when it clones from GitHub. Desk now uses the folder it finds on the computer, such as `~/Projects`, and shows it in the window. Before, it showed one that might not exist and ended with "the parent folder does not exist".
- During "Done for today", with the window of Desk left in front and nobody at the computer, what came in the night no longer counts as read.
- When Desk starts again while a terminal waits for a consent, the notice keeps the agent, the project and the command. It became a short sentence without them.

## [2.0.13] - 2026-12-25

### Added
- "+" of a project in the work tree of Sessions asks whether the new session is a chat or a terminal (CLI). With "Remember the choice" it opens that one at once; Shift-click on "+" asks again.
- "Done for today" on Start: one silence until an hour of the morning, 7:00 unless you choose another one between 5:00 and 9:00. The window shows which sessions work, which wait for you, and the limits of the accounts. Until that hour the phones, the notifications and sounds of the computer and the calls of agents and bots are silent. What sessions, bots and workflows finish, ask or stop at is collected on Start, and so are a disk that was unplugged, the messages of agents and those of the Guardian. A click opens the session or the workflow.
  - Only two things are said at once: all work has stopped and something waits, or the battery is down to 20% while work goes on. Work that has simply finished waits for the morning, a workflow too.
  - At the end, or when you press "I'm back", one notification says how many things wait and how many have finished. Nothing is made up for one by one. When the computer sleeps at that hour, the notification comes after it wakes up.
  - The computer does not fall asleep while work goes on, and may sleep afterwards. A full build or test suite that a session left running in the background is work too. On battery the window also has a switch for working with the lid closed; it is off until you turn it on.
  - The silence survives a restart of Desk. The quiet hours of the phones and of the calls stay as they are beside it. The phone app works without an update; the new one shows the entries of workflows, disks and the Guardian with their own icons and marks them as read.
- "Done for today" on the phone: a row under the greeting on Start opens a sheet with what works, what waits and the hour, and on battery also the switch for working with the lid closed. During the silence Start shows until when it lasts and how much has gathered, with "I'm back" and "Change the hour". A change made on the computer shows on the phone and the other way. The phone that ends the silence gets no notification about it; the others and the computer get the usual one. The app raises no notification by itself during the silence, and on Android the alarms of the night go away when it is over. It needs the right to "Power", like "Keep awake", and Desk that is not locked. Needs the new phone app and the new Desk; an older one of either works as before, without the row.
- "Done for today" and "I'm back" also work as words, in Polish and English: said to Desk on the computer or on the phone, or written in the bar. Desk answers with one sentence: until when it is silent and how many sessions work. An hour can be added, "Done for today, until eight"; one outside 5:00 to 9:00 is refused and nothing is switched on. "I'm back" is an order only during the silence, otherwise it goes to the agent like any other sentence. In a call about one session every word stays with that session.

### Changed
- Cmd+Left / Cmd+Right go round: after the last project comes the first one, and the other way. The work tree scrolls to the session that becomes active when it is out of sight, or to the row it is folded in.
- The question before closing a session or a project starts at "End", so Enter answers it. Removing a project from Desk still starts at "Cancel".
- Sessions open and close faster. A closed session leaves the screen with the click and Desk ends it behind that; when it cannot be ended, it comes back with the reason. A new terminal no longer waits for git, for the layout to be saved or for its shell to start twice.
- The work tree of Sessions is calmer: no card around the open branch, one clear background for the open session, and the icons of sessions in line with their branch.

### Fixed
- More questions of agents count as a consent, in Polish and English: deploying, ordering, signing, transfers, payments and refunds, invoices, overwriting, wiping and resetting, uploading, inviting, giving access, merging into the main branch and similar, also when only an answer or its description says so. "Pick recommended" leaves them alone, notifications have no ready answers for them, and in a conversation "Yes" has to be held. Questions about performance ("wydajność") no longer count as one.
- Phone: the card of a question chooses no answer in advance when the question asks for a consent. Before, the first answer was chosen, so "Answer" alone sent it.
- Closing a terminal no longer freezes the window and the other terminals. Each one held them for at least 50 ms, so a project with six sessions took about a third of a second.
- Options → Updates: "Download and restart" no longer looks dead while sessions run. The question about them was below the release notes, out of sight; now it is right under the button.
- The bar of an update shows the real download: the percentage and the size, then that Desk installs it. Before, it stood still.
- Dragging a project or a session over the work tree no longer leaves the rows on its way highlighted.
- A new working copy of a Rust project starts again with the finished build of the project instead of compiling everything from the beginning. Since Rust 1.100 Cargo keeps its files in other folders, so Desk did not recognise the build. It also looked for Cargo's lock in the wrong folder and could copy a build that was still running.

## [2.0.12] - 2026-12-25

### Added
- Phone: the Claude account of a conversation can be changed, and chosen for a new one. It is in the menu of a session, a conversation and a bot, beside the model, and in "New session". The list has the accounts of the computer with their limits, marks the one in use, and marks an account that is signed out or has used up its limit. A session starts again on the new account after a yes and its conversation stays; while the agent works or waits for an answer it is not restarted and the phone says why. A conversation without a session lets a running answer finish first. A change shows on the computer at once, and an open session on the phone follows a change made on the computer. Needs the new phone app and the new Desk; an older one of either works as before, without the choice.
- Claude in the cloud: a new session can run on Anthropic's machines instead of this computer. Write the task, choose "Cloud" and Desk sends it there. The options are visible only when Claude Code on this computer can do it, and only for projects you gave consent for in Options → Smooth work → Cloud. An agent cannot give that consent.
- Only the last commit leaves the computer, as one snapshot without history. Unsaved changes, files git ignores and files with secrets, such as `.env`, stay here, also when somebody committed them.
- Claude Code asks two questions before it sends a project: whether you trust the folder and whether the repository may be uploaded. The consent window shows both in plain words, and Desk answers them only for a project with your consent. Any other question stops the start and is shown to you.
- The result comes back by itself, without GitHub, as a new branch `chmura/…`. Desk does not touch your current branch or unsaved files and never merges on its own. "Show changes" opens the branch in Review and git before you merge or discard it.
- The bar of a cloud session says whether it is starting, works, waits for your answer, has finished, ended without changes or failed, and why. A lost connection, a used up limit or a result that cannot be applied does not lose the work: Desk tries again or leads to the session in Claude.

### Fixed
- The menus of the message field in a session open in full again: where the agent works, the folder, the branch, the view, permissions and "+". In Sesje they were cut to a strip one line high. In a narrow tile every menu, the list of models and the panel "Kontekst" now stay inside their tile, the notes in the menu of the view wrap instead of being cut, the switches of tools have their shape back, and the row under the field shortens the name of the folder instead of running out of the tile.
- A bot on Mistral Vibe that runs long now ends with its result instead of "the run took too long". After 22 of its 30 minutes Desk stops the work and asks the same Vibe session for the answer from what it has, without running anything more; the answer starts with a note that the bot was cut short. A long conversation is also summarized with less thinking, so it takes less of the run.
- A run of a bot that does run out of time is still an error, but its card no longer shows only the limit: it says where Vibe stopped (summarizing a long conversation, thinking, or waiting for a tool), what it had done, and the last thing the bot wrote. The last words of the bot are kept for every agent. The phone shows where it stopped, and with a new version of the app also what the bot had done.
- Phone (Android): Desk no longer keeps the phone awake all day to wait for notifications, which used up its battery. It held the processor awake without a break and sent a sign of life to the computer every 5 seconds. Now the phone sleeps between notifications and wakes up only to handle them. When nothing has worked on the computer for 5 minutes and you have been away from it for 10 (Desk can tell that on a Mac), the phone disconnects and looks again every 10 minutes, when you turn the screen on or when you open the app. The first notification after such a quiet time can therefore come about 10 minutes later. A computer that is off is tried less and less often, and without a network the phone does not try at all. During an open voice call the phone stays awake as before. The full saving needs the new phone app and the new Desk; with an older Desk the phone sleeps but stays connected, and an older app works as before.
- Questions of Antigravity in a chat now appear in the panel above the message field, like Claude's: with options and the recommended one, several questions at once, multiple choice, your own answer and "later". The answer goes back to the agent and it works on. Before, the step showed an error, the questions came as plain text and your next message was taken as the answer to all of them. A question waits for you in every mode, also with "Bez pytania", and the session, notifications, Start and the phone show that the agent waits. The same now works for Mistral Vibe, which did not ask questions in Desk at all.
- Changing the account keeps the conversation and its context in more places: the "Profile" choice in a conversation of Rozmowy and of a bot no longer starts the agent with no memory of it, in a session it now opens the account switch instead of doing nothing, a session switched to another account no longer shows an empty chat, and switching back brings what was said on the other account.
- Phone: "Accounts and limits" shows every account of that screen on the computer, with every limit: the 5-hour and weekly window, the limit of one model and both groups of models of Antigravity. An account without a reading says why, old numbers say from when they are, and a lost connection no longer looks like having no limits. Before, the computer left out accounts without a reading, and since 2.0.11 also the limits of single models and one group of Antigravity. Needs the new phone app and the new Desk; an older one of either still works and shows what it showed before.
- The permission in the bar of a bot's conversation is the one its runs work with. A choice made there, on the computer or on the phone, is saved in the bot, and a change in the bot shows in its conversation at once. Before, the bar could say "YOLO" while every run still worked with "ask".
- What you choose for a bot under "Permissions" stays. A template no longer changes it, neither in a new bot nor in the form of a saved one, on the computer and on the phone.
- A run whose tools were refused, because nobody was there to agree, no longer shows a green "OK". It says "No permission", which tools were refused and where to allow them, also in the notification. This works for bots and automations on Claude, Mistral Vibe and Antigravity, whose programs report refused tools.
- Bots and automations on Antigravity work again. Its current version took a flag of Desk for the task and ended before it started.
- "Read only" on Antigravity only reads. Before, it could also run what you once always allowed in Antigravity itself, such as a command or a tool of another browser.
- A bot or an automation that Auto gives to another agent, or that goes on with another one after a limit, has the browser of Desk there too.
- A file can be dropped from Finder on a page in the built-in browser and in the page preview, for example to upload it. Before, Desk took the file and the page never got it. A file that misses the upload field does not open in place of the page.
- Built-in browser (macOS): an agent or bot clicking, typing, opening pages, or triggering dialogs with autofocus/scripted `focus()` no longer pulls the keyboard cursor out of Desk's input fields or out of another browser tab, and no longer brings Desk to the front when it is in the background. Agent actions still fill fields, use dialogs, submit forms, and trigger focus/blur events on pages, while clicking a page or opening/switching a tab yourself moves the cursor into the page as before.
- Built-in browser: styled checkboxes and radio buttons whose row or label contains an inline help button (such as Material icon buttons) now appear with their real checkbox/radio role, clean label name without icon text, and checked/not checked state. Clicking them toggles the control instead of hitting the help button and explicitly reports when the state did not change; Tab lands on them and Space toggles them.
- Built-in browser (macOS): choosing files to upload (`<input type="file">`, single or multiple) no longer blocks the app's main thread with a synchronous `NSOpenPanel::runModal()` dialog. Before, holding the file picker open for more than 4 seconds froze Desk, triggered `stage.rs` to hide the browser pane, and caused concurrent agent `browser` calls to time out. The file dialog now runs asynchronously as a sheet/panel and cleans up safely if the tab closes.

### Changed
- "Ekran na żywo" and the bar over the system act much sooner. A simple command ("kliknij Archiwizuj", "przewiń w dół", "otwórz nową kartę", "otwórz Kalendarz", "wpisz …") is done by Desk itself, without a picture and without asking Claude. For anything else Claude first gets the list of the controls of the window instead of a picture of the screen, and asks for the picture only when the list is not enough.
- The screen is driven by Claude Sonnet without thinking instead of Opus, with short instructions of its own, and its agent starts together with the session, not with the first command. On made-up screens the first action of a command that needs Claude came after about 1.1 s in the middle case instead of 4.6 s; single answers of Claude still took up to 15 s.
- The bar and "Ekran na żywo" say at once what happens: connecting, looking, thinking, clicking. Risky steps are asked about as before, password fields stay blocked, and Stop, two times Esc and moving the mouse stop the quick steps too.
- Every new bot has full access (YOLO), however it is made: an empty form, any template, the phone, or an agent with `create_bot`. Until now a bot made by an agent always got "ask", so its routines could only read, and four templates made a bot that only reads. The card on which you approve a bot made by an agent says that it gets full access; the agent cannot choose or change that.
- A new automation starts with full access too, until you choose something else.
- Full access on Antigravity is now real: its bots and automations can change files, run commands and use the browser of Desk. Before, they only read and planned, whatever you chose. What you have forbidden in Antigravity itself stays forbidden.
- Bots and automations you already have with "ask for approval" get full access once, at the first start of this version, when Desk also gives full access to every agent that may work for them (Options). While they worked by themselves nobody could agree, so their web search, browser and commands were refused. A notice lists what was changed and says where to choose otherwise. Those that only read stay as they are, and so does an "ask" that you choose from now on.
- The result of a run of a bot reads like a report, in text as large as the conversation. Its card says first what came of it: how many cases are urgent, that there is nothing new, or why there is no report and what you can do. "Read the whole report" opens it in place of the conversation, with a table of contents, and Esc goes back. The activity of a bot is now a list of runs with that verdict and one line each.
- Desk asks every bot to put its cases under "Urgent", "Important" and "For information" (in the language of Desk), with what you should do, a command to copy and the source. It never guesses urgency: a report without those headings is shown as a document. A bot with a schedule is also asked to say when it found nothing new.
- An error Desk knows (the model did not answer, the run took too long, the account is at its limit or not signed in) is said in words, in the card of a run, in its notification and in a chat. The raw text stays under it.
- On the phone, the list of bots says what came of the last run and its first sentence, without the model and the tokens. The bot's chat has the card of that run, and the whole report opens on the full screen. This needs the new app and the new Desk; with an older Desk the chat has no card.
- Manager mode shares the work between Claude, Antigravity and Codex instead of giving everything to Claude until its limit runs out. Among agents that suit a task about equally, Desk looks at how much of the limit is left and who got work lately; the hardest coding tasks still go to the strongest models first. The reason says why this agent was chosen and who was left out and why. Mistral Vibe takes part once you mark it as free in Options → Orchestration; a paid API key is still never used without asking. Your own rules stay as they are, and Auto outside Manager mode chooses in the same order as before.
- Phone: "Talk to Desk" has a new screen that looks like the chat. Your own call connects at once, and a ring from an agent says who calls and about what. Your words appear while you say them; the answer can be stopped, and after the call it stays to read or copy. You can write instead of speaking in the same call. No access to the microphone, a computer that does not answer and an answer that comes late each say what to do. Speech is recognized and read in the language of the app. Needs only the new phone app.
- Consents for the cloud given in 2.0.11 have to be given again, because the question now says exactly what is sent and what Desk answers for you.
- The top of the list in Rozmowy matches the rest of the app. "Nowa rozmowa" is as high as the tabs beside it and on one line with them, "Tymczasowa" and the search have the same height and spacing, and "Zapisane" stands as close as the other groups. They stay in place while the list alone scrolls.
- The tabs at the top of Rozmowy are the conversations you opened and have not closed. A conversation started on the phone, one that works in the background, one resumed after an update or the live screen no longer gets a tab by itself; the list shows its state. After a restart only the conversation you looked at last comes back, and the pile of tabs from an earlier version is gone on its own. Closing a tab takes only the tab away: the work goes on and the queued messages and unsent text stay. A temporary conversation still ends with its tab. Tabs keep a readable title and scroll when they do not fit.

## [2.0.11] - 2026-12-24

### Changed
- Before a press that sends, publishes, buys or deletes, and before one on a button without a name, Desk asks, also with "Bez pytania". The rules are in Desk itself, not in what it tells the AI, and hold for short commands and for the bar that controls the screen. A yes holds for that window with those texts and for half a minute: if anything differs, nothing is pressed and Desk asks again.
- Desk never types into a password field: not from a short command, not from the bar and not from dictation.
- The agent's questions in a chat grow out of the message field as one surface. Two plain yes/no questions take two clicks and go by themselves after 4 s, with time to undo. A yes to something that goes outside or cannot be undone (publish, send, pay, delete, declare) has to be held, not clicked. A question can be left for later, the recommended answer is marked, and the conversation keeps what was chosen.
- Claude in a chat is told to ask for decisions with its question tool instead of listing questions in its reply, so they land in the panel. Codex, Gemini and opencode chats are not covered yet.
- Start is a new screen. The one thing that waits for you comes first, whole and with its answers; under it the other things that wait, what has stopped, and who works and for how long. At the side: the account that runs out first and when its limit renews, today's runs of the bots, and what has finished. When nothing waits it offers your last conversation, and a new person sees the first steps. The switches of Desk and the default voice open from the link "Funkcje i głos".
- Desk always asks before it removes a bot on the Boty screen, also with full access, and says what goes with it: the conversation, memory, routines and run history. When a bot cannot be removed, the question stays open and says why.
- The list in Rozmowy is split into Today, Yesterday, Last 7 days and Older, by calendar day, in place of one list of recent conversations. It moves on by itself after midnight. Yesterday's conversations show the hour, older ones the date.
- Phone: a conversation has a new layout. Answers stand without frames, with coloured code, tables and links. One card at the bottom says what the agent does now, with Stop always at hand; a request, a question or a used up limit takes its place. The message field is simple, the rest is under "+". A tap on the line above an answer shows its steps and changes.

### Added
- Smooth work: Desk keeps the computer quick while many agents work. Builds and whole test suites of the sessions run a few at once and the others wait their turn; the session tree says which one waits, for how long and why. Three modes (Gentle, Balanced, Full power) or limits of your own, in Options → Smooth work; a change works at once, also for builds that already run. One test file or a test picked by name never waits.
- "I need the power" in the status bar: heavy tasks that run go slower and new ones wait, for an hour or until you undo it. The status bar says in a few words how the computer copes, and a click shows the processor, the memory, what runs and what waits. The former processor panel is under "Processor details".
- Smooth work, memory guard: with little free memory left, new heavy tasks wait until there is more. Not on Windows.
- Smooth work follows the load by itself (macOS): an overloaded computer gets fewer heavy tasks at once, and the limit comes back when it has caught up. With the processor less than half busy and enough free memory, more than the mode's starting limit may run so agents do not wait without need. The Full power mode never lets in fewer.
- "You first" (macOS): while you type or click at an overloaded computer, the tasks in the sessions go at lower priority without holding new work. They speed up when you leave or when there is less to do. Clicks made by an agent do not count. New heavy tasks wait only for "I need the power", overheating or little memory.
- Claude hears that its command waited in the queue and did not hang, and the wait does not count towards the time limit of the command. Codex, Gemini and other agents start their tests at once; their Rust builds wait in the queue of compilers.
- One queue for all Rust compilers of the computer (macOS, Linux), also outside Desk. Desk adds one line to Cargo's `config.toml`, keeps everything else in it, and takes the line away when Smooth work is turned off. Builds work the same with Desk closed or removed. Another compiler wrapper, such as sccache, is left alone.
- Smooth work, shared compilation (macOS, APFS): new git worktrees (and the first Cargo run in one without a `target/`) clone a clean, compatible Rust `target/` from the same APFS volume with Copy-on-Write (`cp -cRp`), skipping targets locked by an active build and falling back silently on other file systems or low disk space. Desk keeps an LRU template store with a space limit and a Clear button in Options → Smooth work; builds stay completely independent of Desk.
- Cloud rules and consent per project in Options → Smooth work → Cloud: every project starts without consent, and only the owner can grant or revoke which services may receive committed code (never exposed to agents via MCP). Cloud session launch controls stay hidden until live provider verification is complete.
- Short commands by voice, in Polish, without AI and without a screenshot: hold the right ⌘ alone for a moment, speak and let go. Volume ("głośność 30", "ciszej", "wycisz"), two windows side by side ("Safari po lewej, Notatki po prawej"), scrolling, "otwórz…", "kliknij…", and "pokaż numery" followed by the number of a button. Another key with ⌘ is an ordinary shortcut; Fn and talking with Claude are unchanged. A sentence that is not a command does nothing: the closest command or "Zapytaj Claude" is offered.
- Short commands understand how the local speech model mishears Polish: "Тишей" is "ciszej", "Przewień w dół" and "Zjet na du" scroll down. Only volume, scrolling and the numbers are mended this way; a word with a meaning of its own ("przecież" for "przycisz") is only offered, and no mishearing is taken for a yes to a risky press.
- A short command never waits for Claude. It is always heard on this Mac, whatever dictation is chosen, and right ⌘ also works while the bar still connects to Claude. The words are recognized as soon as you pause, so the command is done right after you let the key go, and never before.
- Desk says what keeps right ⌘ from working: that macOS does not let it hear the keys (Input Monitoring), that the microphone is off, or that speech recognition is still loading.
- Phone, Android: the ongoing notification has a "Stop" button. Desk then does not run in the background, also after a restart of the phone, until you resume it from the notification, on Start or in Options. With notifications turned off, or blocked by the phone, it does not run in the background at all.
- A bot can work on Mistral Vibe when it is installed: choose it as the agent in the bot's form. Its routines then run with your own model. Without full access Vibe refuses what needs a yes and still answers. It has no read-only mode, so Desk does not save such a bot. Automations have it too.
- The form of a bot has "Quiet when there is nothing new", until now set only by some templates.
- Manager mode can delegate tasks to ChatGPT Dot as a full executor with `ask_dot` and read its replies with `dot_result` (including follow-up messages after an initial acknowledgement) — for code tasks in a worktree of any Desk project on this Mac (`projectPath` attaches the directory, git branch, local-connection check and commit-without-push rules) as well as research, web search, writing and second opinions. Sending asks for your approval like other external actions, also in YOLO mode, and the message and replies show in Dot's chat in Desk.
- A conversation in the list of Rozmowy, saved ones too, shows what it is doing as a session does: working, waiting for your answer or your yes, stopped by an error, or finished with an answer you have not read.
- Phone, with this Desk on the computer: the plan of the agent and its sub-agents, steps that failed, line numbers in changes, what each ready answer means, the end of what a command wrote, and pictures that an answer shows, to enlarge, save or send on. A picture needs the phone's right to files and comes only from the folders of your projects. The iPhone asks for permission when you save the first picture.
- Phone: while an answer is being written, only what is new travels from the computer, not the whole conversation each time.
- The built-in browser takes the sign-ins of a Chrome, Brave or Edge profile (on a Mac). Pick the profile on the empty page or with the new button on the bar, and the sites you are signed in to there are signed in here too, without a password. Chrome may stay open. Desk copies the sign-ins only, on this Mac only; the same place refreshes them or signs Desk out of all sites.
- Mistral Vibe is in the model picker when it is installed, with its models, thinking levels and permissions (ask or YOLO). A Manager can give it work, and a session opened for it starts as a chat.
- Options → Orchestration can mark an agent as free (Mistral Vibe, OpenCode), for a model of your own or your company's. A Manager then uses it without asking about the cost, and gives it tasks first.

### Fixed
- Desk's window no longer uses a full CPU core when a browser or preview pane is open beside a chat. Before, streaming chat text, scrolling, and endless CSS spinners measured every positioned element in the window on every animation frame, even while the window was hidden. Measurements now skip unrelated DOM updates, endless animations, and hidden windows, while still hiding or moving the page at once for dialogs, menus, notices, and other layers over it.
- A Claude limit reset before its time shows in Desk within minutes, without a restart. Before, an open session that did nothing kept repeating its old number, and the higher number won over the fresh one from the account. A question that fails keeps the last answer. A limit that had stopped a session is forgotten once the account shows room again, so Auto takes that account back too. An open model picker and the limits shown in Manager mode refresh by themselves.
- The chat of a Mistral Vibe tile starts Mistral Vibe, not Claude.
- "Continue with Google" and other sign-in windows no longer end on an empty page: the window can answer the page that opened it, and closes by itself (on a Mac).
- A page that opens a window no longer ends Desk when its own window is on no screen.
- When Claude Code waits on its first screens or is not signed in, the bar says so and what to do, instead of "Łączę z Claude" for a long time. Desk no longer presses Enter on those screens for you.
- Linux: a session paused because its disk went away always says so. With tmux 3.4 the note could be missing.
- Right after Desk starts, an old session can no longer put its old Claude limit over a newer one when the account does not answer: the newest reading wins, not the highest, and each Claude account reads only its own sessions. The account is now asked every 4 minutes, so the screen is at most 5 minutes behind.
- A second Claude account shows its limits: Desk reads the login Claude Code keeps for its folder, also for an account brought over from Desk 1.
- Accounts and limits shows Antigravity under its own name and mark, with the 5-hour and 7-day limit of both its groups of models. The Manager and the `account_limits` tool get them too.
- A card without a reading says why (signed out, Gemini CLI does not give its limit, and so on) and offers to sign in where that helps. Old numbers say from when they are. The refresh button asks the providers again and shows when it did, and the weekly chart agrees with the cards.
- A full limit of one model (for example Fable) shows as its own meter and no longer makes the whole account look spent.

## [2.0.10] - 2026-12-24

Coming from 2.0.8 or older, install it when no conversation is working: conversations go on by themselves only from the update after 2.0.9.

### Added
- The runs of a bot show in its own conversation: the report, or why there is none. A run that failed or was skipped has a "Run now" button there, on its card and on the macOS notification. A late run says when it was due and whether the Mac was asleep or Desk was not running.
- A routine skipped because the daily limit is used up, and a run cut short by closing Desk, are now told of instead of staying silent.

### Fixed
- Auto takes an account or an agent again once its limit is back, in the same conversation and without a restart of Desk. Before, a conversation that a limit had moved never went back. A bot that changes its model at a limit goes back to the model and account you gave it; a model you pick yourself after the change stays.
- A bot on its default account now tries the second account of the same agent also when another conversation has used up the first one.
- When Auto cannot switch, the conversation says why in plain words: which account waits for its limit and until when, that work already begun is not repeated, and what you can do.
- A bot no longer answers "No conversation found with session ID" after a restart. Desk remembers which agent a saved conversation belongs to, and when an agent does not have it, the bot starts a new one with what was said before and your message goes once.
- A bot's routine with full access could run no command on a computer where a company policy forbids bypassing approvals. It now runs in Claude's auto mode there.
- "Run now" starts a routine also when its daily limit is used up. The limit holds what starts by itself.
- A click on a notification of a bot opens that bot, not the first one on the list.
## [2.0.9] - 2026-12-24

### Added
- Manager mode: a Manager with YOLO looks after its own sessions without asking you each time. It opens them with a task, makes their worktrees, gives them further tasks, changes their model and closes them, only in its own project and on accounts that are not paid by use. Desk still asks about everything else, and says on the card why. The conversation and the action log show what was done without asking. You can turn it off in Options, Orchestration.
- Manager mode: these actions have a daily limit of their own (300 per agent). Above it, with 12 sessions open at once or 30 opened within an hour, Desk asks again instead of refusing. A Manager can always close its own session.
- Notices as cards in the top right corner. What waits for you (an approval, a question, work that has stopped, a mockup to review) stays until you answer or open it, with the buttons to do it right there. What has finished stays until you open or close it; a short answer leaves after 8 seconds. At most two cards are whole, the rest is one row. Sub-sessions are silent except for approvals and questions, and their Manager sends one summary. When you come back to the computer, one card sums up what came while you were away.
- A list under the bell: Waiting for you, Finished, Earlier. The same list is on Start, and it outlives a restart. Sessions and bots with something new have a dot and a bold name until you open them.
- Mute a session or a bot from its card or with a right click on the list. A muted one is silent about the end of its work and still asks for approvals and answers, unless you turn that off.
- Notifications of macOS have buttons: Allow, Deny, the ready answers of a question, Open. Allow is there only when the whole request fits into the notification, and an old or an answered request does nothing. They come in two groups, what waits and what has finished, say what kind they are, and the number on the Dock icon is the number of the list. Locking Desk takes them all away. The first start may ask again for the permission to show the number.
- Options → Notifications: each of the eight kinds on or off for Desk, this computer and the phone, how long work must take for its card to stay, whether the phone rings while you work in Desk, and the list of what is muted.
- Phone: the same list as under the bell on the computer, with a bell on Start. Allow, deny or pick a ready answer right there; what you read or answer on one device is read on the other, and Android takes its notification away by itself. Sessions and bots with something new have a dot, can be muted from their menu, and Settings has a switch for each of the eight kinds. An older Desk keeps the old screen.
- Phone: change what an agent may do in a conversation, and answer a request with "Always" where the agent offers it. Both, like a new conversation or a bot that never asks, need the phone's right to approve.
- Phone: the messages that wait for an agent can be sent at another moment or taken back.
- Phone: Mockups has its own place in the bar. Look at every version, accept it or write what to change. A mockup cannot reach the network there.
- Phone: Start shows what waits for you and what each project is doing.
- After an update, conversations go on by themselves. Whatever worked when Desk was updated (chats of sessions and sub-sessions, the Manager, Conversations, bots) finishes its answer in the same conversation, with the same model, level, account, permissions and queue. The agent hears that an update interrupted it, that it has to check the state first, and that sessions have new addresses. What asked for an approval or an answer asks again. What stood, what you stopped and what is out of its limit stays as it was. They start one after another, each at most once per update, and wait until Desk is unlocked. A notice says what went on, what did not and why. An ordinary quit and start works as before. It works from the update after this one: 2.0.8 does not write down what was at work, so install 2.0.9 when no conversation is working.

### Fixed
- Phone: changing to another computer takes seconds also when the old one does not answer. Before, it hung on "Connecting…" for minutes, on Android until the app was restarted. When the new computer does not answer either, a message comes after 20 seconds, and another one can be chosen at any time.
- A conversation no longer starts anew without a word after a restart. With a full storage Desk lost the id of the agent's session, so the Manager forgot everything after the update to 2.0.8. Desk now keeps the id from the first words of an answer, in two places, and when a conversation cannot be continued it says so there and gives the new agent what was said so far.

### Changed
- The phone app looks and works like the desktop: the same colours, fonts, icons and layout of Start, Sessions, Conversations and More, in light and dark. Bots are in More. It needs Desk of the same version on the computer; with an older one it says what is missing.
- Phone: after 20 seconds without an answer the app says that the computer does not respond. Before, it took one to two minutes.
- The remaining screens, dialogs and side panels use the same distances and text sizes as Sessions and Conversations: Start, Files, Browser, Review, Workflow, Automations, Voice, Skills, Accounts, Remote, Servers and Docker.
- The questions of an agent slide out right above the message field, all of them in one list: answers to click with their descriptions, and a field for your own. You can answer only some and send. The list folds to a bar with a counter, keeps what you wrote when you look at another conversation, and goes away once the answers are sent. The card on the right comes only for a conversation that is not on the screen, and now has Open also for bots and conversations.

### Security
- iPhone: a notification about an approval no longer shows the agent, the project and the request on the lock screen, and one about a bot no longer names the bot.
- Characters that hide or reorder text are written out in every request you allow from a card, a notification or the phone, and a request with a long gap in a line has to be opened first.

## [2.0.8] - 2026-12-23

### Added
- Bots can call you on request (`call_owner`) so you can switch straight to a voice call when you ask a bot to ring you.
- The left bar shows the screens used most; the others are in "More", where you can pin any of them to the bar. The open screen is always on the bar, and "More" shows the dots of the screens inside it. ⌘P now finds every screen.
- Conversations and Bots hide their list in a narrow window like Sessions does, with the same button and ⌘S. The list comes back when the window is wider, unless you hid it yourself.
- Options, Projects: an external disk for worktrees. Choose it from the list of plugged-in disks, and the new worktrees of sessions, agents, workflows and Manager mode, with everything built in them, go to that disk. Those that exist stay where they are. Desk knows the disk by its id, so it finds it also under another name or path.
- When the disk is not plugged in, nothing is made on the computer instead: the task shows "Waiting for the disk" and starts by itself once the disk is back, or you choose "Do it on this computer".
- When the disk goes away during work, the sessions on it are paused with the reason and their conversations stay. Once it is back (and Desk is unlocked) they go on, and those that were working first check the state of their files. The lead of paused sessions gets one message about it.
- "Eject safely" shows which sessions and programs use the disk, pauses the sessions if you agree, and never forces it.
- Desk warns when little space is left on the computer or on the disk and lists unused worktrees to move, one by one. It also says when the disk is not encrypted.
- A new screen, Mockups, in the left bar (⌘⌥M, also in ⌘P): every mockup of your agents with a small picture, its state, version, agent, date and your note. Filter them by state and project. A dot on the icon says that something waits for your review. Documents and other artifacts are there too.
- A canvas for mockups. Click one on the screen Mockups and all mockups of its project lie side by side. Move the canvas with two fingers, by dragging the background or with the space bar; zoom with a pinch, ⌘ and scrolling, ⌘+, ⌘− and ⌘0. Drag the frames where you like: Desk remembers the layout, the zoom and the place. Click a chosen mockup once more, or press Enter, and the page works for real; Esc leaves it. Versions, your review, the panel and full screen are at hand.
- Accept a mockup or write what to change, and the session that saved it gets your decision and note by itself, clearly marked as yours. When that session is closed, its lead gets it; when that one is closed too, the decision waits. No agent can send such a message through Desk.
- Artifacts open in a panel beside the conversation, on the screens Sessions and Conversations. The big window stays: the card and the notice offer both, and Desk remembers where you opened the last one. Versions, your review and going back to an older version work the same in both.
- The name of an open artifact is a list of all artifacts of the project, so you can go to another one without looking for its card.
- A mockup of a whole computer window keeps its layout however narrow the panel is. Fit it to the width, look at it 1:1 with scrolling, or give it the full screen of Desk. A page can also be shown as on a phone. The panel can be made as wide as the conversation allows.
- A double click on a session in the work tree, on its tab or in its tile changes its name; an empty name gives back the automatic one. A tile shows the given name instead of the model.
- The grid of Sessions has from 1 to 8 columns, set in its bar. A window too narrow for them scrolls sideways.
- Each project can lay out its sessions in its own way (stack, row or tabs), with the icons in the header of its tile or from its menu. This and the layout of the whole grid are kept after a restart.
- Projects and sessions can be dragged into any order in the work tree, the tabs and the grid, also to another column. The order is kept after a restart.
- "Correct typos while writing" also puts in missing punctuation, in Polish and with fewer rules in English. A comma appears where the rule is certain (before "że", "który", "żeby", "bo", "ale", "gdy" and similar), and a full stop or a question mark when you send. A doubtful place stays as it is, and so do code, paths, commands, lists and short answers. Cmd+Z takes a mark back, and Desk does not put it in again. It works on your computer, without a model or a server.
- In the work tree of Sessions, an arrow at a session folds the sessions and sub-agents under it. Folded, it says how many they are and whether one waits for you, failed or works. The left and right arrow keys fold and unfold the chosen row.
- A globe at the right edge of Sessions and Conversations shows and hides the browser beside them. It is there also when the browser is closed, and a page never covers it.
- The Git icon beside a session opens Git in the panel on the right, next to Files and Memory: branch, changed files with their diff, staging, commit and the last commits. The full review is one click away.
- Closing a project asks first, wherever you close it: how many sessions it has, which of them work, whether a Manager is among them and how many sessions it leads. You can hide the project while its sessions go on working, end the sessions, or cancel, which is the default.
- "Undo" after closing, and "Restore project" in the work tree, the view menu, the command palette, the session history and under Cmd+Shift+T, also after Desk was restarted. All sessions of the project open at once in the same conversations and places, with the crown, the Manager's sessions under it, the model, effort, account and the messages that waited unsent.
- The session history marks the conversations of a Manager with a crown and the word, says how many sessions it had, and has a filter for them. Its sessions stand under it or say whose they are. This also works for older conversations whose files say so.
- Options → Heat and coffee: what Desk does when the processor is hot. It can slow the programs that agents start, run the fans along a curve of up to four steps (macOS), and freeze the work of every session and chat at a limit you choose, until you click Resume. The settings of the classic Desk are taken over once.
- While the classic Desk is running, Desk 2 only shows the temperature and leaves the fans and the sessions to it.
- The panel behind the temperature says what Desk is doing about the heat. Options choose which parts it shows, and from which temperatures the number turns yellow and red.
- The arrow keys choose a row in the Cmd+P palette. Enter, Cmd+Enter and Cmd+Backspace act on the chosen row.
- Mac: a system notification when a conversation or a session has finished, waits for your approval, asks a question or was cut short (an error or a limit), when a bot has answered and when a mockup waits for your review. It comes only when you are not looking at that conversation, a click opens it, and coming back to it takes the notification away. To keep notifications on the screen until you close them, choose "Persistent" for Desk 2 in System Settings, Notifications.

### Changed
- Sessions, Conversations, Bots, Options and the frame around them use one scale of distances and of text sizes, and their lists, headings and message fields start on common edges. As much fits on the screen as before. The rules are in docs/LAYOUT.md.
- Bots in a narrow window: the details of a bot lie over the conversation and start closed, so the message field is never squeezed. They come back when the window grows.
- One event gives one notification on each device. The end of a session opened by a lead in Manager mode is told only by the lead; its approvals and questions still come to you.
- A new bot also answers with a notification on the Mac and on the phone. Bots you already have keep their settings.
- iPhone: your own Apple key is only under "Advanced", also when it is already added, and can be removed from Desk there. Without the server of Desk nothing changes.
- iPhone: notifications go through the server of Desk, so nobody needs an Apple key. It gets only the phone's address, the kind of event and the language, never a text. Who has added an own key keeps using it.
- Closing one session asks when it works, has unsent messages in its queue, or is a Manager with open sessions. An idle one closes at once, as before.
- A conversation in the history has the name you gave its session, or what it is about, instead of the opening words of every task from a Manager.
- Settings, Browser and computer: two cards at the top say whether the browser and computer control work, with which program and profile, and what agents can reach. When something is missing, the card names it and has a button that takes care of it. The rest (profiles and logins, agents, macOS permissions, Fn, Live screen, limits, examples) is folded below, and each heading says how it stands. Profiles and logins are in one place instead of two.
- The work tree of Sessions has no "•••" in its rows, so names have more room. The same menu opens with the right mouse button, or with Shift+F10 on the chosen row.
- Several browser profiles can be ticked and only their cookies copied, not just the whole profiles.
- Computer control turned on without a macOS permission says at once what is missing, in Settings and on the Start screen. Before, it looked as if it worked.
- Cmd+1-9 count the sessions of the shown project, and Cmd+Left / Cmd+Right go to the project before or after it, as in the previous Desk. In the message field the arrows do so while it is empty; with a text they move in the line. The work tree and the tabs show these shortcuts.
- The temperature of the processor is next to the usage in the status bar, with the speed of the fans and the number of slowed programs.

### Fixed
- Auto mode now switches to Antigravity in YOLO mode when Claude or Codex accounts hit their usage limit, and Antigravity models expose their effort selector in the model picker.
- YOLO mode no longer keeps prompting for tool approvals in Antigravity (`agy acp --dangerously-skip-permissions`) or Claude (except interactive questions), and Antigravity chats show the permission switch.
- A question from an agent no longer shows Approve in the conversation. That button closed the question without an answer, and the agent read that you did not answer. The question now waits until you answer or reject it.
- Closing a session also ends its agent in the chat. Before, it could go on working in the background with no tile. An agent left without its terminal is now on the list of sessions, where you can open or end it, and "This conversation is already open" leads to it.
- A restored Manager can still give tasks to its sessions, change their model and close them, and it hears when they are done.
- A session closed by a Manager or from the phone does not open again, empty, with the next start of Desk.
- Options: every card of a tab has the same left and right edge. Before, the card of the disk and a few others stood some pixels off.
- The right panel (files, memory, Git) in a narrow window lies over the conversation. Before, it squeezed the conversation into a strip that could not be read.
- The buttons of the left bar stay big enough to hit in a low window, and the chosen bot is marked once instead of twice.
- An agent in a terminal keeps Desk's tools after Desk restarts or updates. Before, it could no longer see or open other sessions until it was started again. Terminals opened before this version have to be reopened once.
- A session in a terminal says as much as a chat, on the computer and on the phone: the title of its conversation instead of "Claude Code #2", whether Codex, Gemini or Antigravity works or waits, and the crown when it has given work to other sessions.
- An agent in a terminal can use the local worker model too, each time with your approval.
- Gemini in a terminal starts also when it runs on Antigravity (`agy`), which refused one of Desk's options and closed at once.
- Terminals resumed after a restart of the computer keep their place in the work tree and the sessions they opened.
- Phone: notifications that something finished or waits really come. On Android they were dropped whenever the app was open, and Desk counted them as shown; now only the conversation on the screen stays quiet. Questions, work cut short by an error or a limit, and mockups to review are told too, each with its own general text. The phone app must be updated.
- Desk really waits for your answer before it disconnects a phone, removes a host or a Desk server, or runs the installer of a CLI. Before, it did so whatever you answered. The question is now on the page, and a no changes nothing.
- Removing a Desk server leaves its sessions running, unless you tick that they should end too.
- When the external disk goes away during work, neither the phone nor the Mac says that the paused sessions have finished or failed. The Mac says once that the disk is not plugged in.
- A conversation is no longer reported as finished when it only takes the next message from the queue, and one that failed is no longer reported as finished.
- The browser beside a session no longer stays on top of Desk without its bar and ✕. When macOS ended the page of Desk's window and it loaded again, the web page was left over approvals, menus and everything else, and nothing could close it. A page now stands only while the window itself keeps confirming its place: after a reload, when the window hangs or when there is no room, the page hides. The same holds for the Browser screen, bots, the file preview and Docker.
- Approvals, notices, menus, dialogs, tooltips and every new kind of layer are always above a web page. Desk finds them by what is drawn over the page, not by a list of names.
- Cmd+W closes the browser beside a session also while you write or while the web page has the keyboard, and never the session. A shortcut of your own for it works in all these places too, whatever its modifiers. The menu of a session has Close browser too.
- A page opened by an agent no longer takes the keyboard away from the message you are writing.
- Manager mode: a session opened without a named account stays on the account of the lead, or of the project, also when a rule of Auto names another one. Another account of the same agent comes in only when that one is known to be used up, and an account whose limit is unknown never goes before one with known room. The reason says why the account was chosen.
- Desk remembers the limit that stopped a session until the time the agent named, skips that account when it chooses, and shows it as used up in the limits of accounts.
- Manager mode: when the limit stops a new session before it does anything, the lead hears it at once, with the account to use instead, so the task is not lost. When it happens later, the message to the lead says the same.
- Auto no longer takes a programming task for writing because it mentions the changelog or the documentation, nor for a task with pictures because it mentions a screen.
- A folded branch in the work tree of Sessions stays folded. Every event of a working agent used to unfold it, often within a fraction of a second. Folded projects, branches and sessions are kept after a restart, and a folded row with the open session inside is marked.
- A click on a project or a session in the work tree works also when the hand slips a little; it used to count as dragging.
- A session whose chat waits for your permission shows so in the work tree, not as working, and one whose last work failed shows an error, not as done.
- The branch menu of a tile opens at its button in every column, and the menus of a tile low in the window open upwards.
- Showing a grid with many terminals no longer freezes the window: they are drawn a few at a time, and they no longer take the graphics contexts from one another.
- A tile with several sessions folds to its header in the grid.
- In the work tree of Sessions, sessions in different folders on the same branch are together under one branch row.
- The "Waiting for you" card goes away after Open and does not cover the session it is about. It comes back when the session waits again.
- Going back to a terminal no longer changes the clipboard. Without tmux it replayed all the output of the session, and with it every earlier copy, so a fresh screenshot was replaced by old text. Now it only adds what came meanwhile, which is also quicker.
- Text that a program in a terminal copies reaches the system clipboard, only right after a click or a key in that terminal. A notice shows the start of the copied text, and another one says when Desk blocked such a copy.
- A project in Sessions has the name of its folder, not the title of its first session. Conversations without a project are together under "Conversations", with an icon of their own.

## [2.0.7] - 2026-12-23

### Added
- Artifacts: an agent saves a mockup, a document or a picture in Desk, and a card with a small picture of it appears in the conversation. A click opens it with all its versions; an older one can be brought back. Other agents in the project can find it, read it and correct it.
- A mockup waits for your review: accept it, or write what should change. The agent reads your decision, but only you can make it.
- Agents without Desk's tools save artifacts as files in `.desk/artifacts/` of the project.
- A page made by an agent opens closed off from Desk, your files and the network.
- Manager mode: the lead gives corrections and next steps to the session that already knows the topic, instead of opening a new one each time. While that session works, the task waits in its message queue. The lead can give tasks only to sessions it opened itself, and you confirm them like the first one.
- Manager mode: the lead can change the model and effort of the sessions it opened, also while they work: Claude takes a new model at once, and a new effort with the next message. The list of sessions shows the effort next to their model.
- Manager mode: a session opened by the lead starts with low effort, in every agent whose model has a choice of effort. The lead can ask for more when the work is hard, and you change the usual level in Settings, Orchestration.
- Manager mode: Desk chooses the agent, model and effort for a task by its kind and size, the limits of your accounts and the cost, with the rules of Auto. A simple task gets a cheaper model, a hard one a stronger model and more effort. The reason is in the question for your approval, at the session in the list, and in the history of Auto. What you or the lead name stays as named, and Desk never takes an API key on its own.
- Manager mode: before the next task, Desk checks whether the session still suits it: how full its context is, the limit of its account, and its model. If it does not, nothing is sent, and the lead hears whether to change the model or open a fresh session. A change to a model too small for the conversation is stopped.
- Manager mode: Desk wakes the lead when a session it opened is done, fails or asks something, so you no longer have to watch those sessions. Several such events make one message, a working lead gets it after its answer, and nothing wakes a lead that you stopped. After five such messages without a word from you, the lead stops and tells you why.
- Manager mode: the lead sees when the work of a session failed, for example at a usage limit, and why. Before, such a session looked idle.
- Manager mode: the lead sees how full the context of a session is and which tasks wait in it. After it gives work away, it is free for your next message.
- Phone: the list of sessions shows the crown of a lead, the sessions it opened under it with their model and effort, and the sub-agents that work now with their state. The crown is also at the title of an open conversation.
- Phone: the model sheet works like the one on the computer: Auto and Manager mode on top, the score and cost of each model at the chosen effort, and a slider for the effort. Manager mode can be turned on and off from the phone. It needs this version of Desk on the computer.
- Android: "Send a test" also goes to the phone and says whether the phone showed it, and if not, why. Desk shows when notifications are off on the phone.
- iPhone: notifications can come through a server of Desk, so nobody needs an Apple key. It passes only a general text, and only the paired computer can send to a phone. It starts to work once the server is deployed and its address is in the release; one's own Apple key still works.
- Android: after pairing, the phone asks whether to turn notifications on, and leads to its settings when they are blocked there.
- Phone: approvals of Desk itself (for example a new task in the plan) are on the first screen under "Waiting for you", in full, also when a chat, a bot or the voice asks. An answer on the phone closes the card on the computer, and the other way round.

### Changed
- Desk looks for a new version by itself, after the start and every six hours, and shows a notice. Nothing is downloaded before you ask; after "Later" the version waits in the "More" menu.
- An approval of Desk waits up to 30 minutes instead of 55 seconds. It goes away sooner when the agent stops waiting, and then nothing is done. Agents that are already running keep their old limit until they start again.
- Cmd+S folds and unfolds the sidebar of the sessions screen. It no longer opens Conversations, which stay under Cmd+R.
- Manager mode: the lead closes a session as soon as its work is done and merged, so the list shows only the ones that still have something to do.

### Fixed
- A session opened by an agent or from the phone is always on the list of sessions, and its task reaches it. Before, it could take over the slug of an older session that you had hidden, start hidden as well, and be closed with an error. It no longer takes over the name, pin or mute of that session either.
- When an agent asks Desk to show a session, it hears an error if the window does not show it.
- A conversation no longer scrolls sideways. Wide tables, code and changes in files scroll inside their own frame.
- Cmd+1-9, Cmd+D, Cmd+T and the other shortcuts of the sessions screen work while the focus is in a chat or a terminal.
- A click in a chat makes its session the active one, and Cmd+1-9 follows the order shown on the screen.
- When you change the effort while Claude works, the chat says that it counts from your next message, and for a new model that it counts from the next step. Since 2.0.5 Desk said nothing, or that both work at once; for the effort that was not true. The phone says the same.
- Manager mode: a session opened by the lead shows the view chosen in Settings, with the task and the progress in it. Before, the task ran in the chat while the session showed an empty terminal, and the lead read no answers from it.
- Manager mode: a session opened by the lead works on the account of the lead, or on the account of the project. Before, it could get the account of a session closed long ago, even one with its limit used up. The question for your approval names the account.
- Manager mode: work can be given to Antigravity together with a chosen model.
- When the window of Desk does not answer, an agent that reads another session gets an error instead of an empty conversation.
- The effort slider changes only the effort. Before, it could also change the model: to the one under the pointer, or to the first on the list.
- A bot that answers in its own conversation is shown as working in the list of bots.
- The address of a file on your disk is no longer sent to Google as a search by Desk's browser; the browser says that it does not open files.
- Android: notifications now arrive while the app is in the background, with the screen off, and after a restart of the phone. Before, the phone went silent as soon as the app left the screen.
- Phone: notifications also come from a session or a chat that is open as a conversation: when the agent waits for your approval and when it is done. Before, only sessions in a terminal sent them, so the usual Claude session stayed silent.
- Android: the color of the effort slider reaches the knob at every level. Before, it could stop short of it, for example at Maximum.
- Android: the app could close by itself right after the start or after pairing.
- Phone: notifications blocked or allowed again in the settings of the phone change the switch in the app and in Desk too.
- Phone: approval requests are announced only to a phone that may answer them.

## [2.0.6] - 2026-12-22

### Added
- Manager mode: the lead session gives work to other agents in sessions of their own, which open as chats, and the list of sessions shows them under it. When they are done, the lead merges their work and closes them. Desk refuses to close one whose changes are not committed or merged.
- A session in Manager mode has a crown over its avatar in the list of sessions.
- A click on a sub-agent in the list of sessions shows its work.
- "During work" in the message queue: the agent gets the message while it works. It appears in the conversation where the agent read it.

### Changed
- A message written while the agent works goes to it at once. Claude reads it at its next step, other agents when they finish. The other choices stay until the agent has read it: choosing one takes the message back first.
- Stop takes back a message that the agent has not read yet; it waits in the queue.
- A conversation is named by AI from its first message, on the same account. Until the title is ready, and when it cannot be written, the beginning of the message is shown as before.

### Fixed
- The prompt cache timer of a Claude session knows whether the cache lives 5 minutes or an hour, and appears only for the last 10 minutes.
- "Auto" in the choice of a model can be turned off again.
- A new session opened with one click or Cmd+D starts with the model, effort and Claude profile picked last. Before, it did not remember them and always took the Claude account that was not the default.
- A project removed from the list can be found again in the palette (Cmd+P) by its name; opening it, or adding its folder in Settings, puts it back on the list.

## [2.0.5] - 2026-12-22

### Added
- The model, effort, permissions and MCP servers of a conversation can be changed while the agent is writing. Claude takes a new model, effort and permissions at once; Codex and other agents take them with the next message, and Desk says so.
- Phone: effort can be chosen for a new conversation and for Claude in a terminal.
- iPhone: notifications arrive while the app is closed, straight from the computer through Apple. Add your Apple key once in Remote and phone; the phone registers by itself.
- Claude in a live conversation in Desk bar can look at the whole screen by itself before it answers. Windows of password managers are left out of every picture of the screen, and each look is written in a log.

### Changed
- Phone: a new look in the colors of Desk. The first screen starts with calling an agent, what waits for you and the bots; every answer shows who wrote it.
- Phone: one panel for the agent, model and effort, opened from a button by the message field that always shows the current choice. It stays open while you choose and says when a change starts to work.
- Approvals, finished work and bot reports are chosen from the start. The ntfy and email fields are under "Advanced".
- The bot template for repairs is now called Fixer.

### Fixed
- The effort of a chosen model is shown in words, not as "high" or "medium".
- Phone: bots have the same faces as on the computer, and all of them can be chosen in the form of a bot.
- System questions about the camera, microphone, photos and Face ID are in English, and in Polish on a Polish system.
- Cmd+D also works from the message field, and a new session remembers the last model and profile.
- Titles of browser tabs stay in one line.

## [2.0.4] - 2026-12-22

The first public version of the phone app. It also has everything listed for the phone in 2.0.3.

### Added
- Phone: "Check for updates" in Settings. It opens Google Play or TestFlight, or downloads the newer file from GitHub.
- The pairing screen on the computer has codes with links to the phone apps.

### Fixed
- Android: a newer APK can be installed over an older one built on the same Mac.

## [2.0.3] - 2026-12-22

On computers versions 2.0.1 and 2.0.2 were not published; their changes are in this one. The phone app stays at 2.0.1.

### Added
- Typing mistakes are corrected while you write, in the chat and with bots. Cmd+Z right after a correction takes it back, and Desk remembers the word. It can be turned off in Settings.
- The Claude model of a live conversation can be chosen in Settings. It is Opus unless you pick another one.
- Claude speaks with its own voice in a live conversation, in a chat, on the Voice screen, in Desk bar, after "Hej Desk" and when you answer its call on the Mac.
- An agent or a bot that calls introduces itself and says what it is calling about. You can give it more work, and it calls back with the result.
- Phone: sessions by project, conversations, chat with bots, the team channel, Dot and making new bots.
- Phone: unlocks the Mac with its password.
- Messages between sessions are visible in the chat and on the phone.
- Full Disk Access can be turned on at the first start and in Settings.

### Changed
- The phone and the tile on the computer share one conversation.
- Desk starts with the recommended voice and with clicking on the computer turned on.
- A side conversation keeps its thread and is passed on to the main one when the agent finishes.
- Dictation: the round button always sends, also while the agent works, and the wave fills the whole field.

### Fixed
- Stopping an agent no longer shows a technical message as an error.
- The camera no longer turns off right after it starts: hand and face recognition refused their own model files in the built app.
- When a hook of Claude Code refuses a question in a live conversation, Desk says why instead of leaving only the voice.
- Phone: zooming while controlling the computer, and the picture no longer flickers.
- A status line of Claude is no longer read aloud as an answer.
- Bot pictures have no background or frame.

## [2.0.0] - 2026-12-22

The first stable version of Desk 2.

### Added
- "Hej Desk" starts an ordinary live conversation with the chosen assistant. A question said together with the phrase is passed on at once.
- Three looks of a live conversation: Aurora, Orb and Wave, chosen in Settings and on the Voice screen.
- The assistant can switch the screens of Desk, and its cursor shows what it opens.
- Phone: a new app with sessions, chat, terminal, bots, the computer and account limits, in Polish and English.
- Phone: controls the computer with its screen, mouse and keyboard, locks it, puts it to sleep and wakes it, and shares files and the clipboard. Five separate permissions for each phone.
- Git: choosing a pull request shows its files and changes.

### Changed
- Listening for the phrase is shown only by a small mark in the bottom bar, no longer by a bubble over the screen.
- Remote access comes back with Desk when a phone is paired, unless it was turned off or Desk was closed while locked.
- Desk bar: remembers "do not ask", listens for the answer and dictates through the subscription.

### Fixed
- A live conversation started outside a chat was not visible.
- Gestures and face unlock work in every build: the camera models are always included.
- Git: a pull request without checks is no longer an error, and the running time of Actions no longer shows NaN.
- The calls screen says what to turn on so that the phone rings.
- A task sent from the phone reaches Claude.

## [2.0.0-alpha.5] - 2026-12-22

### Added
- Phone: scan the pairing QR code with the camera inside the app.

### Fixed
- Android: the app no longer closes itself when it connects to a computer.
- Phone: the Desk logo on the icon, the start screen and in the header, in place of the template pictures.
- iPhone: Desk is in Polish on a Polish phone.

## [2.0.0-alpha.4] - 2026-12-22

### Added
- Desk bar above the whole system, in place of Freefall.
- Custom workflows described in words: several agents work in rounds, survive a restart, hand over at an account limit and can start at a chosen hour.
- Richer chat: file changes, plan, steps and time, a command list under `/`, a context panel, attachments and a message queue.
- Browser beside the session and beside each bot, with sign-in through Chrome or Brave.
- Bot team channel, bot memory and a bot panel.
- Session history and `/resume`.
- CPU temperature in the bottom bar.
- English texts for all screens.
- Separate release of the Android and iPhone apps.

### Changed
- **Bots work without asking.** A new bot has full access. Bots saved with "Ask for permission" are switched to full access once, when the default permission in Desk is full access. "Read only" bots stay as they were, and both limits can still be chosen for each bot.
- Routines on Antigravity only read and plan.

### Fixed
- A bot stays silent only when its answer starts with `[NO_ACTION]`, so a quoted marker no longer hides a notification.
- Text written by another bot is marked as data, not as the owner's command.
- An approval request shows everything that the agent asks for.

## [2.0.0-alpha.3] - 2026-12-21

### Changed
- Desktop Rust crate now builds only `rlib` instead of redundant `staticlib` and `cdylib` artifacts, removing two duplicate LTO link passes on every release build.
- Release workflow now configures prerelease optimization flags before restoring/saving `rust-cache` with separate prerelease and stable keys so cached artifacts are actually reused.
- macOS CI and release workflows cache the source-built `reverb-tts-helper` binary by input SHA-256 stamp instead of recompiling `llama.cpp` on every run.
- Android CI and release workflows now cache the `apps/mobile/native/desk-iroh` Rust workspace and reuse the cached `cargo-ndk` binary.

### Fixed
- Bottom status bar: switched from an unstyled bordered `.surface-2` footer to the mockup `.statusbar` bar (`--rail` background, monospace typography, left/right grouped interactive segments with live dots and threshold colors).
- Start screen (native), Remote screen (native), Review, Accounts API Bots, and App shell: restored full mockup layout and styling across all native views (`startData.tsx`, `remoteNative.tsx`, `review.css`, `apiBots.css`, `.app2 .scr`).
- First-run onboarding: redesigned agent selection as a tile grid limited to core everyday agents (with expandable catalog), removed the unnecessary first-project step, added direct native macOS permission prompts (microphone, camera, screen recording, accessibility), centered step numbers inside circular indicators, and added colored status badges.
- Release workflow now passes the supported `includeUpdaterJson` input to `tauri-apps/tauri-action` instead of the ignored `uploadUpdaterJson` and `uploadUpdaterSignatures` inputs.

## [2.0.0-alpha.2] - 2026-12-21

### Added
- First-run setup: owner name, agents and accounts, first project, macOS permissions, voice and gestures, appearance, phone pairing and import from the previous Desk.
- Start, Accounts, Servers and Skills show real data: projects, sessions, tasks, limits, saved usage history and backend server events.
- Model picker with an **Auto** entry that picks the agent and model from installed CLIs and account limits; MCP toggles in ACP chats and the Claude terminal chat.
- Agent catalog with detection of 30+ coding CLIs, permission mapping, custom agents and generic ACP chats.
- Routing to Antigravity and OpenCode, mid-turn limit handover and API bots (`api:<id>`) with keys kept in the system keychain.
- Manager mode: planner, stall and limit handover, reassignment and cross-provider review.
- Persistent mode with a local worker and an enforced verification gate that asks the owner when checked files changed.
- Subagent and attention cards, inline question answers (Claude), tab status and early keystrokes.
- Command lenses: command output as a table, tree or badges.
- Git review: commit graph, per-line staging, line comments sent to the session's agent, ⌘Z undo journal.
- File panel previews: images, PDF, Markdown with Mermaid, JSON/YAML outlines; a Markdown note pinned to each session.
- Automation channels: SMTP e-mail replies, optional Grok review, read-only SSH repository report.
- Animated agent avatars with shared states; the mouth follows the real output level of the played voice.
- Live cloud voice, call transcription with summaries, agent calls to the phone, session restore after reboot.
- `desk-serve`: Desk sessions on a remote machine over SSH with host-key pinning.

### Fixed
- Release builds: JavaScript Tauri packages now match the Rust crates (the alpha.1 release run failed on every platform).
- Windows: extended-length (`\\?\`) paths.
- Background terminals no longer render while hidden.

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
