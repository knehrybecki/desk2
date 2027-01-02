# Safety brake

Agents work with full rights. Before four things Desk stops the step and asks:

| What | Examples |
| --- | --- |
| Sending to a foreign address | `curl` with data, `scp` and `rsync` to a host outside the network, a push to a repository of somebody else, a gist, a tunnel, an e-mail |
| Paying | a charge or a transfer, ordering a paid service, a domain, a button like "Buy now" |
| Publishing | a package, a release or its tag, a page or a service, an app sent to a store, a container image, a message to people through a tool |
| Deleting for good | on a server, in a repository, a database, the cloud or a container volume; emptying the Trash; erasing a disk |

Everything else runs without a question. Text is not a command: a commit message with `rm -rf` in it passes.

## Deleting files on this computer

- Files of the project, temporary files and folders a build makes again are deleted as before.
- Anything outside the project, or the whole project at once, is not deleted. The agent gets the command that moves it to the Trash.
- When the command does not show which folder would go, the agent has to write out the full path.
- Codex, OpenCode and Mistral Vibe do not pass on the reason of a refusal, so there a card asks.

## The card

It is the usual card of a permission. It shows what would happen and the target, taken from the command and not from what the agent says about it. There is no "Always".

When nobody can answer, the step is refused at once, the agent goes on with the rest, and the matter waits on Start. That holds for bots and workflow steps that run by themselves, after "Done for today", and for a terminal while Desk is not running. An error of the brake is a refusal too.

## A consent given before

A question of a Claude chat with the header `Consent` (or `Zgoda`) can cover the step that follows. All of this has to be true:

- a person answered it with the held button in the window of Desk on macOS, or on a paired phone with the right to give consents;
- the question and the chosen answer name everything the command touches: the repository and the version, the address and each file, the branch;
- it is the same chat, and the command stands alone or among commands that change nothing;
- it is used once within an hour. The commands of a release of one version share a consent for 12 hours.

Payments, publishing without a version, and deleting anything but a branch or a tag always show the card. Consents live in memory only, and an agent has no way to make one.

## Which agents

| | Chat | Terminal | Bots and workflows |
| --- | --- | --- | --- |
| Claude | yes | yes | yes, refuses |
| Codex, OpenCode, Mistral Vibe | yes | no | no |
| Antigravity and others | no | no | no |

An agent without the brake is marked "no safety brake" where its permissions are chosen. Agents in the cloud and on other computers have none either. When a company policy for Claude Code closes all hooks but its own, Claude is marked too.

Buttons in the browser of Desk are checked for every agent, by the name they have on the page at that moment. Pages on this computer and its network are left out.

## How it works

- `brake/rules.rs` has all the rules and `brake/shell.rs` takes a command apart. What is too nested for that, what bash and zsh are known to read in different ways, or what ends inside an open quote or bracket, is refused with the advice to split it. `brake/target.rs` knows what belongs to the project and which addresses are near.
- Claude: a `PreToolUse` hook, `desk --desk-brake`, that Desk adds with `--settings` (`brake/hook.rs`). It checks the rules itself, so it needs no running Desk to refuse. From Claude Code 2.1.295 on, a hook that breaks blocks the step.
- Codex: `codex app-server` asks Desk before untrusted commands, file changes and MCP tool calls (`brake/codex.rs`, `chat/rpc.rs`). In YOLO mode with the brake active, Desk passes `approvalPolicy: "untrusted"` with `sandbox: "danger-full-access"` and `approvalsReviewer: "user"`: steps without brake hits get an immediate one-shot `accept`, while hits show the card with no "Always" (and are refused at once when nobody can answer or when touching guarded Desk files).
- OpenCode and Mistral Vibe ask Desk before each step (`brake/acp.rs`, `chat/policy.rs`). Desk starts Vibe with an empty list of commands that need no question, in every mode and whatever its own settings allow: some versions look only at how a command begins, so `echo x > file` would pass unseen. With full rights Vibe gets a yes at once unless the brake stops the step. A chat with OpenCode (1.19.3 and newer 1.x, or 2.4.4 and newer 2.x) always shows its steps to the person; for OpenCode 2 Desk turns off Code Mode (`execute`), background automations, session/worktree/API helpers (`opencode_session_*`, `opencode_api`, `opencode_worktree_create`) that do not ask or steer sessions outside Desk, and saved approvals (`experimental.permission.save`, `experimental.tool.auto`), so every step is a direct call that asks Desk (in 2.7.0+ standalone `webfetch` moved into `execute`, so web fetches go through braked shell commands like `curl` or a user-configured MCP server, while regular OpenCode chats keep `only_artifacts` without Desk's `browser` tool), where the brake adds the target to the card and refuses in the quiet of the evening.
- The browser: `browser_tool::pressed` and `brake/page.rs`. What was seen goes along to that one step, with the tab and the page it was seen on, and the step presses nothing else. When the page has changed since, also through the typing of the same step, nothing is pressed and the agent looks again.
- `desk2-runtime/brake/` has the mark of a running Desk, whose the repositories are, and what was refused. The hook refuses changes to these files. The owners are noted when a session starts, so an agent cannot add a foreign repository to them.
- Frontend screen checks (`front/baseline.rs`) run every project start command through `brake/rules.rs` before starting it.

## What it does not see

The brake reads commands. It is no sandbox and does not stop an agent that hides what it does:

- what a binary program, a shell script file or a `Makefile` does inside. Scripts of `package.json` are read, also across workspace packages (`pnpm -r`, `pnpm --filter`, `npm` and `yarn` workspaces);
- a local `rsync --delete`, options read from a file (`curl -K`), text typed into a running program in pieces;
- an unknown variable in the address of a plain download;
- a link that deletes by being opened, a message sent with Enter from a field without a button, a button whose name does not say what it does;
- tools of other servers go by their names only, and so do those that the settings of Vibe always allow without a question;
- a repository of somebody else that was cloned and later opened as a project counts as own.
