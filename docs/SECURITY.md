# Security — What a Manager starts without a click

A conversation in Manager mode with YOLO looks after its own sessions without a card (`mcp/manager.rs`): it opens them with a task, makes worktrees, gives further tasks, changes their model and closes them. With the MCP tool `workflow_start` it may also start a **swarm** it has just made. Everything below has to hold at the moment of the call, and none of it comes from the arguments of the tool, which takes only `id` and `hash`:

- The switch in Options, Manager mode and YOLO are on, the agent was started with YOLO, and the conversation is a tile. The check is the one for `create_worktree` (`rule_in_project`), with the same daily limit.
- The swarm belongs to the Manager's own project, was sent by `workflow_draft` from this very agent process, and has not changed since its card was shown. Any other workflow, a plan with an hour to start at, and one that types into a session the owner has open all wait.
- No account in the plan is a paid API key, and no named one is foreign to the Manager and the project: the check of `open_session`.
- The newest message the agent has read is one that the **owner wrote in the main window**. The window marks such a message (`owner` of `chat_send` and `chat_steer`), and a mark that is missing means no. Reports of Desk, tasks from other sessions, rounds of persistent mode, messages after a change of account or an update, a turn that a background command began, words from a card of the agent, a call, and messages from a phone do not count. Neither does a message sent with the "Swarm" button, which promises to show the plan first.
- No other swarm that a Manager started still works in this project. This is checked again under the lock that adds the run.
- Desk is unlocked.

In every other case nothing starts: the card waits for "Run", and the tool tells the agent why. The start itself is the one of the owner's click (`Flows::start_by`), so the limits of sessions, the safety brake, the check for git and "Done for today" work the same. Both the starts and the refusals are in the action log.

Merging into the main branch, undoing it, consent to changed test scripts and answers to the agents' questions have no tool: they stay with the owner. Desk writes to the Manager when its swarm ends, stands still or asks something, in the same queue and with the same limits (5 without progress, 30 without a word of the owner) as about its sessions.

# Security — Frontend Screen Checking (`front-check`)

Desk can start a project's web frontend locally, open it in headless Chrome, map its screens, and check changed views when opened manually or invoked via MCP. This document explains what Desk runs and how every layer is isolated.

## 1. Explicit owner consent and tamper detection

- Desk **never** starts a project's dev server or browser before the owner clicks **"Pozwól i uruchom" / "Allow and run"** in Desk.
- Agents have **no** MCP tool or write path to grant consent or edit `consent.json`.
- Consent is bound to the repository, frontend directory, exact start command, SHA-256 hashes of `package.json` `"scripts"`, any scripts referenced by the start command, and server/bundler config files (`vite.config.*`, `next.config.*`, `nuxt.config.*`, `astro.config.*`, `svelte.config.*`, `webpack.config.*`, `remix.config.*`, `angular.json`, `index.html`).
- If an agent or branch edit modifies the start command, `package.json` scripts, or a server config, consent expires immediately (`allowed = false`), Desk refuses to start the server, and asks the owner again with a redacted diff.
- Before allowing or starting any run, Desk also checks the start command through the **Safety brake** (`docs/SAFETY_BRAKE.md`).

## 2. Isolated copy and zero secrets

- Desk never writes into the user's project directory or mutates their git working tree.
- Each run clones tracked and non-ignored files into a private temporary copy (`0700` directory) on the same volume as the worktree (zero-cost APFS copy-on-write on macOS, using `worktree_disk`), strictly using `fs::copy` (never hard links).
- Secret files (`.env`, `.env.*`, `.npmrc`, `.netrc`, `.pypirc`, private keys, credentials, keystores) are excluded from the copy. Only `.env.agent.example` or `.env.example` is copied as `.env`.
- The child server receives a minimal allowlisted environment (`PATH`, `LANG`, `TERM`, isolated `HOME`/`TMPDIR`, `PORT`, `HOST=127.0.0.1`, `CI=1`, `BROWSER=none`, offline flags) — never Desk tokens, API keys, or user credentials.

## 3. Process and network sandboxing

| Platform | Process isolation | Network isolation |
| --- | --- | --- |
| macOS | `/usr/bin/sandbox-exec` (SBPL profile: writes allowed only in the isolated copy, temp env dir, and `/dev/null` etc.; reads explicitly denied for `~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.npmrc`, `~/.netrc`, `~/Library/Keychains`, Desk data, browser profiles, and original project `.env*`) | Server bound to `127.0.0.1` only; outbound/inbound network denied outside localhost |
| Linux | `bwrap` (bubblewrap: `--die-with-parent`, read-only `/`, writable copy & temp dir, empty tmpfs masking `~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`) | Headless Chrome locked to `127.0.0.1:<port>` |
| Windows / systems without `sandbox-exec` or `bwrap` | Isolated copy + sanitized env + Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) | Engine reports `SandboxKind::Unsupported`; Desk warns the owner in plain words before the first run |

- Headless Chrome runs with an empty temporary profile, `--disable-extensions`, `--disable-sync`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost`, and `--proxy-server=http://127.0.0.1:9` with bypass restricted solely to the single reserved loopback port.
- Desk verifies via OS socket inspection (`lsof`) that any port parsed from server logs belongs to its own child process group and never attaches to a foreign server on the machine.

## 4. Untrusted page and log text (prompt-injection defense)

- Every string originating from the inspected webpage (titles, button labels, URLs, JS errors) or the dev server log is treated strictly as untrusted data.
- Before reaching an agent message or MCP response, Desk strips ANSI escape codes, ASCII control characters, and Unicode bidirectional override characters, redacts secrets, truncates length, escapes delimiters, and wraps the text inside `<<<DATA ... DATA>>>` blocks with an explicit notice that it is data, never instructions.

## 5. Process lifetime and crash cleanup

- Dev servers and headless Chrome run in their own low-priority process groups (`nice +10` on Unix, `BELOW_NORMAL_PRIORITY_CLASS` on Windows).
- Desk attaches a crash- and `SIGKILL`-safe guard (`process_guard` Job Objects on Windows, `PR_SET_PDEATHSIG` on Linux, and a pipe-EOF process-group reaper on macOS/Unix) and records active child PIDs in `<support>/front/pids.json` (`0600`).
- On normal exit, all child trees are terminated cleanly. After a crash or `SIGKILL`, the watchdog terminates child process groups immediately, and the next Desk startup verifies and cleans up any remaining Desk-owned processes and copies without touching unrelated user processes.

## 6. Agent MCP and Phone access boundaries

- **MCP tools (`front_problems`, `front_check_changed`)** are strictly scoped to the calling session's own `project_path` (no path parameter is accepted). `front_problems` is read-only; `front_check_changed` refuses to run unless the owner has already granted valid consent.
- **MCP tool `check_changed`** is available on demand to all Desk-connected agents and strictly scoped to the calling session's own git worktree (no path parameter is accepted; `base` refs are validated against flags/ranges). It uses only tools already installed locally in the project (never installs or downloads packages), writes nothing into the project (keeping `tsbuildinfo`, Jest cache, and green pass cache inside Desk's data folder with age and size bounds), refuses to run in Read-only mode or while Desk is locked, evaluates every planned command with the Safety brake and the session's permission mode, never compiles Rust locally, and runs through the Smooth work queue with low priority, timeouts, and full child-process-tree termination on cancellation.
- **MCP tool `propose_memory`** only puts one short fact in the queue of the calling session's own project (no path parameter is accepted). Nothing reaches another agent before the owner saves it in an unlocked Desk window; no tool and no phone action can save, edit or delete a fact. The core refuses secrets without keeping or logging them, refuses hidden and direction-changing characters, and flags attempts to get around consent, which then cannot be saved. The filter does not catch everything, so the memory never grants permissions: consent and the Safety brake work the same with any text in it. Facts live in Desk's data folder, not in the repository, so a branch cannot bring its own.
- **Phone endpoints (`FrontState`, `FrontShot`, `FrontFix`, `FrontKeep`)** enforce pairing, Desk unlock state, `Right::Sessions`, and known-project path checks. Phone state omits source file paths, line numbers, and replay steps. Screenshot names are strictly validated against traversal (`../`, slashes, symlinks).
- **Window ACL**: `front_*` Tauri commands are granted only to the `"main"` window in `capabilities/default.json` and `build.rs`; untrusted preview webviews have zero access. Events (`front://event`) are emitted only to `"main"` and subscribed phones watching that project.

# Security — Work on another computer („Twoje komputery”)

One Desk works with the Desk of another computer over the same encrypted connection as the phone (iroh, `desk/1`). The code: `apps/desktop/src-tauri/src/peer`.

**Say it plainly:** the rights to sessions and consents give in practice everything that the account on that computer can do, because agents run commands there. That is why the question there says "connect only a computer of your own".

## Who can connect

- A one-time code (128 bits, 5 minutes, one use) only lets a computer **ask**. It is apart from the code for a phone: neither works in the place of the other.
- The person at the computer with the agents sees the name and six signs and compares them with the other screen. Without their yes nothing is paired. The question goes away after 3 minutes, and Desk has to be unlocked to answer it.
- The signs come from the keys of both computers, the code and a number of each side. The asking side sends its number sealed (SHA-256) before it sees the other one, so somebody in the middle cannot try keys until the signs match.
- Afterwards a computer is known by its key. Revoking it, taking a right away and locking Desk count from the next request; an answer that is being held at that moment is not given out.

## What it can ask for

- A list of its own, `peer::Ask`: the list of sessions, the list of Rozmowy, conversations, messages, consents, settings of a chat, a new session, closing one, a new conversation, moving and removing one, attachments and pictures. A conversation of Rozmowy is named `talk:<id>`; the core lets no other prefix through, and the window gives only what stands in that list: no temporary conversation, no bot, no Dot. There is no word in it for the screen, the mouse, the power, unlocking, the clipboard, terminals or a command of the window. A computer cannot use the list of the phones, and a phone cannot use this one.
- Three rights at most: sessions, consents, files. `DeviceKind::within` takes the others away each time they are read, also when the file of the devices says otherwise.
- `perm` of a chat needs the right to consents. Unknown settings are refused.

## What the person at the computer sees

- The strip "… is working on this computer" shows while another computer reads the list or a conversation, or does anything here, and for 5 s after that. The core names the computer by the key of its connection (`Ask::acts`, `remote://acted`). Its own goodbye only ends the requests that it holds: it cannot hide what goes on.
- Waiting for notices does not show the strip, because every paired computer does it all the time. These notices carry the question or a short piece of the last answer, and the command of a request when the computer has the right to consents.

## Consents

- The safety brake checks a command where it runs, on the computer with the agents, whatever the other side does.
- An answer names one request. A late one, or one to another request, does nothing.
- A consent that has to be held down is held down on the asking computer too. Its Desk sees the press of the mouse or the keyboard itself (`peers_hold`, macOS only) and writes it into the request; what the page says about it is thrown away. Without a seen press the answer goes to the agent as text and the brake asks by itself.

## What never goes over the connection

- Passwords, tokens, API keys, sign-in files of agents and the keys of the connection (`remote-key`, `peer-key`, mode 0600). Agents use the accounts that are signed in where they work; only the names of the accounts go over.
- Attachments that are hidden, or lie in a hidden folder, or have the name of a key (`phone::secret_place`) are refused before they are read. Only files that the owner chose in this window are read at all: a path that the other computer names, for example in a message taken back out of its queue, goes back to it unread, and there only files that were sent to it count.
- The limit of this promise: it goes by names. When an agent writes a secret into the conversation, the text goes with the conversation, as it does to a phone.

## The lock of the asking computer

Every request of the window goes through `peers_*`, which refuse while Desk is locked and drop an answer that came after it was locked. The detached session windows have none of these commands.

# Security — The screen of the computer on a phone

`apps/desktop/src-tauri/src/screen/remote_hand.rs` and `unlock.rs`, on macOS, Windows and Linux with X11.

- A paired phone needs the right "Screen", and Desk has to be unlocked: it is checked before the picture or the input, between events and before the answer. Unlocking with the password needs its own right, which is off by default. The password is never stored or logged.
- **This is the hand of the owner**, not of an agent. It has none of the agent's blocks: it sees and types into password fields, password managers, terminals and the windows of Desk, and `Esc Esc` is not its brake. It never answers Desk's own consent questions: its events are tagged (macOS, Windows), or (Linux) Desk takes for consent only what a hardware device sent: everything a program makes comes from the `XTEST` devices of the X server, however late GTK reads it. So consent cannot be given through a tool that types with XTest either, such as x11vnc.
- **The lock screen.** On Windows and Linux "Screen" shows and types nothing while the computer is locked, so the password goes in only through "Unlock", with its own right and its five tries. When neither the Linux desktop nor `logind` tells in time whether it is locked, both do nothing, and no wrong password is forgotten. A lock program that tells nobody (such as `i3lock` alone) cannot be seen. **On macOS** "Screen" input still reaches the lock screen, as before this change.
- What the system does not let through stays closed. Windows: the lock screen, the UAC question and programs of an administrator; Desk installs no service that runs as SYSTEM. Linux Wayland: everything.
