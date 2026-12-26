# Changelog

All notable changes to Desk 2 are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions adhere to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- "In background" also lists the command that the answer of Claude in a chat waits for now, once it takes more than a few seconds: its name, the command, how long it has worked, its last lines and "Stop". Stopping it ends only that command, and the answer goes on.
- On a Mac "In background" also shows what agents do not tell about: commands in terminals and of other agents, and what a finished command left behind, such as a server started with `&` or `nohup`. Each has its command, how long it has worked and "Stop", also after the agent or its session is gone.
  - Stopping one ends only that one. It is asked to end first and ended by force after five seconds. An agent, a terminal, Desk itself and programs of other users never get a signal.
  - What Desk cannot recognize or tie to a session is shown without "Stop", with its folder when that is known. That includes most of what was started before Desk.
  - The output of these is not shown, and an agent in a terminal is not told that you stopped something. Containers and other computers are not seen. On Linux and Windows nothing changes.

### Changed
- A session in Manager mode is no longer woken while a session it opened only waits. When a Claude chat ends its answer but left tests, a build or a watch in the background, Desk waits until the agent has gone on and really ended. A failure or a question goes to the Manager at once.
  - A preview that never ends does not hide the end: after 15 minutes without a new answer the message goes anyway and names what still works. For something that keeps on waking its agent the limit is an hour.
  - For terminals, for other agents and whenever Desk does not know about the background, the message goes at once, as before.
  - The Manager goes on for as long as the work moves. A new commit in the folder of one of its sessions, or a closed session, begins the count of five messages again. An answer alone does not.
  - After 30 messages without a word from you it stops in any case, and the last message says which of the two limits was reached. While the limit of its account is used up, Desk keeps the message and sends it when there is room again.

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
