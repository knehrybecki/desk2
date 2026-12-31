//! What the agents in terminals are at and what their conversations are called, so the list of
//! sessions says as much about a terminal as about a chat.
//!
//! Claude tells its state by hooks (state_watch.rs). Codex, Gemini and Antigravity have none:
//! theirs is read from the conversation file and the screen, the same way as for workflows.
use crate::flow::run::TurnState;
use crate::hooks::{SessionState, State};
use crate::mirror::turn::Watch;
use crate::thermal::{self, Proc};
use crate::tiles::View;
use crate::tmux::{SessionInfo, Shown, Tmux};
use crate::{App, phone};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const LOOK: Duration = Duration::from_millis(2500);
const LOOK_IDLE: Duration = Duration::from_secs(8);
/// Responsive cadence while plain shell/run terminals are open so CloseDialog sees live commands quickly (L-21).
const LOOK_SHELL: Duration = Duration::from_secs(2);
/// An agent at rest whose pane has not changed for this long is not looked at again until it does.
const QUIET_S: i64 = 40;
const TITLE_CHARS: usize = 80;

/// Console/host helpers that sit under a shell without being user-run work.
const CONSOLE_HELPERS: &[&str] = &["conhost", "openconsole", "csrss", "login", "tmux"];

/// Returns the first non-shell, non-stopped command running under `root_pid` (BFS),
/// or `None` when only idle shells / console helpers remain (L-21: macOS, Linux, Windows).
pub(crate) fn running_command(root_pid: u32, table: &[Proc]) -> Option<String> {
    if root_pid <= 1 || root_pid == std::process::id() {
        return None;
    }
    let by_pid: HashMap<u32, &Proc> = table.iter().map(|p| (p.pid, p)).collect();
    if !by_pid.contains_key(&root_pid) {
        return None;
    }
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in table {
        if p.pid != p.parent && p.pid > 1 {
            children.entry(p.parent).or_default().push(p.pid);
        }
    }
    for kids in children.values_mut() {
        kids.sort_unstable();
    }
    let self_pid = std::process::id();
    let mut seen = HashSet::new();
    let mut queue = VecDeque::from([root_pid]);
    while let Some(pid) = queue.pop_front() {
        if pid <= 1 || pid == self_pid || !seen.insert(pid) {
            continue;
        }
        let Some(proc) = by_pid.get(&pid) else { continue };
        let is_helper = proc.name.is_empty()
            || thermal::is_shell_name(&proc.name)
            || CONSOLE_HELPERS.contains(&proc.name.as_str())
            || proc.name.contains("defunct");
        if !is_helper && !proc.stopped {
            return Some(proc.name.clone());
        }
        if let Some(kids) = children.get(&pid) {
            queue.extend(kids.iter().copied());
        }
    }
    None
}

fn monitored_by_process(agent: &str, has_tmux: bool) -> bool {
    match agent {
        "claude" => false,
        "codex" | "gemini" | "agy" | "antigravity" => !has_tmux,
        _ => true,
    }
}

/// Adaptive poll cadence for non-hook terminal watchers: 2.5 s while any non-hook
/// agent is working/waiting or just changed, backing off to 8 s when idle.
fn next_look(active: bool, idle_streak: &mut u32) -> Duration {
    if active {
        *idle_streak = 0;
        return LOOK;
    }
    *idle_streak = idle_streak.saturating_add(1);
    match *idle_streak {
        0..=3 => LOOK,
        4..=6 => Duration::from_secs(5),
        _ => LOOK_IDLE,
    }
}

#[derive(Clone, Default)]
struct Said {
    title: Option<String>,
    state: Option<SessionState>,
    /// True when this entry is maintained by `look_processes` rather than the tmux agent screen watcher.
    by_process: bool,
    /// It waits because the agent asks whether to trust the folder.
    trust: bool,
}

impl Said {
    /// What Desk says of it. A session that works in its chat has a terminal nobody looks at: only its startup
    /// trust/bypass prompt is silenced; real work (`Working`) and other questions stay visible.
    fn told(&self, by_chat: bool) -> Option<SessionState> {
        let mut state = self.state.clone()?;
        if self.trust && state.state == State::Waiting {
            if by_chat {
                (state.state, state.message) = (State::Idle, None);
            } else {
                state.message = Some(tr!("pyta, czy ufasz temu folderowi", "asks if you trust this folder").into());
            }
        }
        Some(state)
    }
}

/// Which sessions work in their chat and not in their terminal.
#[derive(Default)]
struct Rule {
    /// From the window: only it knows what a tile shows, and that a chat which sleeps now has a conversation.
    views: HashMap<String, View>,
    /// Those whose chat counted when the window was last told.
    by_chat: HashSet<String>,
}

impl Rule {
    /// `open`: the chat of the session has an agent now. It decides until the window has said what the tile shows.
    fn by_chat(&self, slug: &str, open: &impl Fn(&str) -> bool) -> bool {
        self.views.get(slug).map_or_else(|| open(slug), |view| *view == View::Chat)
    }
}

#[derive(Default)]
pub(crate) struct Terminals {
    said: Mutex<HashMap<String, Said>>,
    /// Locked before `said` where both are.
    rule: Mutex<Rule>,
}

impl Terminals {
    fn said(&self) -> std::sync::MutexGuard<'_, HashMap<String, Said>> {
        self.said.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn rule(&self) -> std::sync::MutexGuard<'_, Rule> {
        self.rule.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What the tiles show; without those whose chat has no conversation yet.
    pub fn show(&self, views: HashMap<String, View>) {
        self.rule().views = views;
    }

    /// What the window is to hear: of the `changed` those that count, and every session whose startup trust prompt
    /// has been hidden or shown again as it moved between terminal and chat.
    pub fn news(&self, changed: Vec<SessionState>, open: impl Fn(&str) -> bool) -> Vec<SessionState> {
        let mut rule = self.rule();
        let said = self.said();
        let by_chat: HashSet<String> = said.keys().filter(|slug| rule.by_chat(slug, &open)).cloned().collect();
        let mut news: Vec<SessionState> = by_chat.symmetric_difference(&rule.by_chat)
            .filter_map(|slug| said.get(slug).filter(|s| s.trust)?.told(by_chat.contains(slug)))
            .collect();
        for state in changed {
            if news.iter().any(|s| s.slug == state.slug) {
                continue;
            }
            let is_chat = by_chat.contains(&state.slug);
            if let Some(s) = said.get(&state.slug) {
                if is_chat && s.trust && state.state == State::Waiting {
                    continue;
                }
                if let Some(told) = s.told(is_chat) {
                    news.push(told);
                }
            } else {
                news.push(state);
            }
        }
        rule.by_chat = by_chat;
        news
    }

    /// `None` until the conversation has a name.
    pub fn title(&self, slug: &str) -> Option<String> {
        self.said().get(slug)?.title.clone()
    }

    /// The states from the hooks with those of the agents that have no hooks. `open`: see `Rule::by_chat`.
    pub fn with_hooks(&self, mut hooks: Vec<SessionState>, open: impl Fn(&str) -> bool) -> Vec<SessionState> {
        let rule = self.rule();
        let own: Vec<SessionState> = self.said().iter().filter_map(|(slug, s)| s.told(rule.by_chat(slug, &open))).collect();
        hooks.extend(own.into_iter().filter(|s| !hooks.iter().any(|h| h.slug == s.slug)).collect::<Vec<_>>());
        hooks
    }

    /// Looks at every tmux agent terminal once. Returns the states that have changed.
    fn look(&self, tmux: &Tmux, watches: &mut HashMap<String, Watch>, home: &Path, state_dir: &Path, now_ms: i64) -> Vec<SessionState> {
        let shown = tmux.shown();
        watches.retain(|slug, _| shown.iter().any(|s| s.slug == *slug));
        let before = self.said().clone();
        let mut next: HashMap<String, Said> = before
            .iter()
            .filter(|(_, v)| v.by_process)
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let mut changed = Vec::new();
        for pane in &shown {
            let old = before.get(&pane.slug).cloned().unwrap_or_default();
            let said = match pane.agent.as_str() {
                "claude" => Said { title: phone::title(&pane.title), ..Said::default() },
                "codex" | "gemini" | "agy" | "antigravity" => {
                    if rests(&old, pane, now_ms) {
                        old.clone()
                    } else {
                        let watch = watches.entry(pane.slug.clone()).or_insert_with(|| Watch::new(pane.slug.clone()));
                        let turn = watch.poll(tmux, home, state_dir, now_ms).state;
                        let title = Some(phone::one_line(watch.asked(), TITLE_CHARS)).filter(|t| !t.is_empty());
                        let trust = watch.at_trust();
                        if turn == TurnState::Gone {
                            // Another agent may run under this name by now.
                            watches.remove(&pane.slug);
                        }
                        Said { title, state: state_of(turn).map(|state| kept(&old, pane, state, now_ms)), by_process: false, trust }
                    }
                }
                _ => continue,
            };
            if let Some(state) = said.state.as_ref().filter(|s| old.state.as_ref() != Some(*s) || old.trust != said.trust) {
                changed.push(state.clone());
            }
            next.insert(pane.slug.clone(), said);
        }
        *self.said() = next;
        changed
    }

    /// Checks live OS process trees for shell/run (and non-tmux) terminals (L-21).
    /// Returns changed states and prunes closed sessions from `self.said()`.
    fn look_processes(
        &self,
        sessions: &[SessionInfo],
        pids: &[(String, u32)],
        table: &[Proc],
        has_tmux: bool,
        now_ms: i64,
    ) -> Vec<SessionState> {
        let live_slugs: HashSet<&str> = sessions.iter().map(|s| s.slug.as_str()).collect();
        let mut pids_by_slug: HashMap<&str, Vec<u32>> = HashMap::new();
        for (slug, pid) in pids {
            pids_by_slug.entry(slug.as_str()).or_default().push(*pid);
        }
        let mut guard = self.said();
        guard.retain(|slug, _| live_slugs.contains(slug.as_str()));
        let mut changed = Vec::new();
        for s in sessions {
            if !monitored_by_process(&s.agent, has_tmux) {
                continue;
            }
            let Some(root_pids) = pids_by_slug.get(s.slug.as_str()) else {
                continue;
            };
            let cmd = root_pids.iter().find_map(|&root_pid| running_command(root_pid, table));
            let next_state = if cmd.is_some() { State::Working } else { State::Idle };
            let old = guard.get(&s.slug).cloned().unwrap_or_default();
            let same_state = old.state.as_ref().is_some_and(|st| st.state == next_state);
            let ts = if same_state {
                old.state.as_ref().map_or((now_ms / 1000).max(0) as u64, |st| st.ts)
            } else {
                (now_ms / 1000).max(0) as u64
            };
            let state = SessionState {
                slug: s.slug.clone(),
                state: next_state,
                event: "terminal".into(),
                ts,
                message: cmd,
                session_id: None,
                cache_expires_ms: None,
                asks: None,
                background: Vec::new(),
                wakes_at: None,
            };
            let prev_changed = old.state.as_ref().is_none_or(|p| p.state != state.state || p.message != state.message);
            if prev_changed {
                // Only emit Idle if we previously reported Working (avoid flooding idle updates at startup).
                if state.state == State::Working || old.state.as_ref().is_some_and(|p| p.state == State::Working) {
                    changed.push(state.clone());
                }
            }
            guard.insert(s.slug.clone(), Said { title: old.title, state: Some(state), by_process: true, trust: false });
        }
        changed
    }

    fn has_active_non_hook(&self) -> bool {
        self.said().values().any(|s| {
            s.state
                .as_ref()
                .is_some_and(|st| matches!(st.state, State::Working | State::Waiting))
        })
    }
}

fn rests(old: &Said, pane: &Shown, now_ms: i64) -> bool {
    old.state.as_ref().is_some_and(|s| s.state != State::Working) && now_ms / 1000 - pane.active > QUIET_S
}

/// The state with the time since when it holds.
fn kept(old: &Said, pane: &Shown, state: State, now_ms: i64) -> SessionState {
    if let Some(same) = old.state.as_ref().filter(|s| s.state == state) {
        return same.clone();
    }
    // One that rested before Desk looked has done so since its pane last changed.
    let since = if old.state.is_none() && state == State::Idle { pane.active } else { now_ms / 1000 };
    SessionState {
        slug: pane.slug.clone(),
        state,
        event: "terminal".into(),
        ts: since.max(0) as u64,
        message: None,
        session_id: None,
        cache_expires_ms: None,
        asks: None,
        background: Vec::new(),
        wakes_at: None,
    }
}

fn state_of(turn: TurnState) -> Option<State> {
    match turn {
        TurnState::Working | TurnState::Woke => Some(State::Working),
        TurnState::Approval => Some(State::Waiting),
        TurnState::Idle | TurnState::Limit => Some(State::Idle),
        TurnState::Starting | TurnState::Gone => None,
    }
}

pub(crate) fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut watches = HashMap::new();
        let home = crate::env::home();
        let mut idle_streak = 0u32;
        loop {
            let state = app.state::<App>();
            let now = chrono::Utc::now().timestamp_millis();
            let mut changed = Vec::new();
            let tmux = state.sessions.chat_tmux().ok();
            let has_tmux = tmux.is_some();
            if let Some(tmux) = tmux {
                changed.extend(state.said.look(&tmux, &mut watches, &home, &state.hooks.state_dir, now));
            }
            let sessions = state.sessions.list();
            let has_proc_targets = sessions.iter().any(|s| monitored_by_process(&s.agent, has_tmux));
            if has_proc_targets {
                let pids = state.sessions.pids();
                let table = thermal::processes();
                changed.extend(state.said.look_processes(&sessions, &pids, &table, has_tmux, now));
            } else {
                // Still prune dead slugs when the last terminal closes.
                let live: HashSet<String> = sessions.into_iter().map(|s| s.slug).collect();
                state.said.said().retain(|slug, _| live.contains(slug));
            }
            let active = !changed.is_empty() || state.said.has_active_non_hook();
            let chats = app.state::<crate::chat::Chats>();
            for c in state.said.news(changed, |slug| chats.has_tile(slug)) {
                let _ = app.emit("session-state", c);
            }
            let wait = next_look(active, &mut idle_streak);
            std::thread::sleep(if has_proc_targets { wait.min(LOOK_SHELL) } else { wait });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pane(active: i64) -> Shown {
        Shown { slug: "s".into(), agent: "codex".into(), active, title: String::new() }
    }

    fn said(state: State, ts: u64) -> Said {
        let state = SessionState { slug: "s".into(), state, event: "terminal".into(), ts, message: None, session_id: None, cache_expires_ms: None, asks: None, background: vec![], wakes_at: None };
        Said { title: None, state: Some(state), ..Said::default() }
    }

    #[test]
    fn a_state_keeps_the_time_it_began() {
        assert_eq!(kept(&said(State::Working, 5), &pane(90), State::Working, 100_000).ts, 5);
        assert_eq!(kept(&said(State::Working, 5), &pane(90), State::Idle, 100_000).ts, 100);
        // Desk has just started and the agent has rested for long.
        assert_eq!(kept(&Said::default(), &pane(40), State::Idle, 100_000).ts, 40);
        assert_eq!(kept(&Said::default(), &pane(40), State::Working, 100_000).ts, 100);
    }

    #[test]
    fn adaptive_look_backs_off_when_all_non_hook_sessions_are_idle() {
        let mut streak = 0;
        assert_eq!(next_look(true, &mut streak), LOOK);
        for _ in 0..3 {
            assert_eq!(next_look(false, &mut streak), LOOK);
        }
        assert_eq!(next_look(false, &mut streak), Duration::from_secs(5));
        for _ in 0..3 {
            let _ = next_look(false, &mut streak);
        }
        assert_eq!(next_look(false, &mut streak), LOOK_IDLE);
        assert_eq!(next_look(true, &mut streak), LOOK);
        assert_eq!(streak, 0);
    }

    #[test]
    fn only_an_agent_at_rest_is_left_alone() {
        assert!(rests(&said(State::Idle, 1), &pane(10), 100_000));
        assert!(!rests(&said(State::Idle, 1), &pane(90), 100_000));
        // Its last look said that it works: it may have been interrupted since.
        assert!(!rests(&said(State::Working, 1), &pane(10), 100_000));
        assert!(!rests(&Said::default(), &pane(10), 100_000));
    }

    #[test]
    fn a_hook_goes_before_what_the_screen_says() {
        let terminals = Terminals::default();
        terminals.said().insert("s".into(), said(State::Working, 1));
        terminals.said().insert("claude".into(), Said { title: Some("Koszyk".into()), state: None, ..Said::default() });
        assert_eq!(terminals.with_hooks(Vec::new(), |_| false).len(), 1);
        let hook = SessionState { event: "Stop".into(), ..said(State::Idle, 2).state.unwrap() };
        assert_eq!(terminals.with_hooks(vec![hook.clone()], |_| false), [hook]);
        assert_eq!(terminals.title("claude").as_deref(), Some("Koszyk"));
    }

    /// The hidden terminal of a chat stood at "Do you trust this folder?", and its session waited for the owner for ever.
    #[test]
    fn a_chat_goes_before_the_screen_of_its_terminal() {
        let terminals = Terminals::default();
        let asks = said(State::Waiting, 1);
        terminals.said().insert("s".into(), Said { trust: true, ..asks.clone() });
        let now = |open: bool| terminals.with_hooks(Vec::new(), |_| open).remove(0);
        let news = |open: bool| terminals.news(vec![asks.state.clone().unwrap()], |_| open).into_iter().map(|s| s.state).collect::<Vec<_>>();
        let show = |view: View| terminals.show(HashMap::from([("s".into(), view)]));

        // No chat: it waits, and says for what.
        assert_eq!((now(false).state, news(false)), (State::Waiting, vec![State::Waiting]));
        assert!(now(false).message.is_some());
        // The chat has an agent: the window hears once that nothing waits.
        assert_eq!((now(true).state, now(true).message), (State::Idle, None));
        assert_eq!((news(true), news(true)), (vec![State::Idle], vec![]));
        // It sleeps, but the tile still shows it.
        show(View::Chat);
        assert_eq!((now(false).state, news(false)), (State::Idle, vec![]));
        // The owner went over to the terminal, while the agent of the chat is still there.
        show(View::Term);
        assert_eq!((now(true).state, news(true)), (State::Waiting, vec![State::Waiting]));

        // Real work in the hidden terminal is never masked, even when the chat is active: cannot close.
        show(View::Chat);
        let work = said(State::Working, 2);
        terminals.said().insert("s".into(), work.clone());
        let working_state = now(true);
        assert_eq!(working_state.state, State::Working);
        assert!(crate::tiles::checkout::idle(matches!(working_state.state, State::Working | State::Waiting), false).is_err());

        // Real non-trust question in the hidden terminal stays visible too.
        let other_q = said(State::Waiting, 3);
        terminals.said().insert("s".into(), other_q);
        assert_eq!(now(true).state, State::Waiting);

        // Chat finished + startup trust prompt in the hidden terminal: can close.
        terminals.said().insert("s".into(), Said { trust: true, ..asks });
        let trust_under_chat = now(false);
        assert_eq!(trust_under_chat.state, State::Idle);
        assert!(crate::tiles::checkout::idle(matches!(trust_under_chat.state, State::Working | State::Waiting), false).is_ok());
    }

    /// Real tmux on a socket of its own, with scripts in place of the agents.
    #[cfg(unix)]
    #[test]
    fn terminals_say_what_they_do_and_only_those_of_desk() {
        use std::os::unix::fs::PermissionsExt;
        if crate::agents::which("tmux").is_none() { return; }
        let dir = tempfile::tempdir().unwrap();
        let socket = format!("desk-said-test-{}", std::process::id());
        let tmux = Tmux::new(dir.path(), "tmux".into()).unwrap().with_socket(&socket);
        struct Stop<'a>(&'a Tmux);
        impl Drop for Stop<'_> {
            fn drop(&mut self) { let _ = self.0.command().arg("kill-server").output(); }
        }
        let _stop = Stop(&tmux);
        let rule = "────────────────────────";
        let script = |name: &str, text: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{text}\nexec sleep 60\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path.display().to_string()
        };
        let start = |slug: &str, agent: &str, program: String| {
            let out = tmux.command().args(["new-session", "-d", "-x", "100", "-y", "30", "-s", slug, &program]).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            if !agent.is_empty() {
                tmux.command().args(["set-option", "-t", slug, "@desk_agent", agent]).output().unwrap();
            }
        };
        start("claude", "claude", script("claude", "printf '\\033]2;✳ Naprawa koszyka\\007'"));
        start("codex", "codex", script("codex", &format!("printf '• Working (3s • esc to interrupt)\\n{rule}\\n› Ask\\n{rule}\\n'")));
        start("rest", "codex", script("rest", &format!("printf '{rule}\\n› Ask Codex to do anything\\n{rule}\\n'")));
        start("shell", "shell", script("shell", "printf '\\033]2;cos innego\\007'"));

        let terminals = Terminals::default();
        let mut watches = HashMap::new();
        let mut state = |slug: &str| {
            let now = chrono::Utc::now().timestamp_millis();
            terminals.look(&tmux, &mut watches, dir.path(), dir.path(), now);
            terminals.with_hooks(Vec::new(), |_| false).into_iter().find(|s| s.slug == slug).map(|s| s.state)
        };
        for _ in 0..40 {
            if state("codex").is_some() && state("rest").is_some() && terminals.title("claude").is_some() { break; }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(state("codex"), Some(State::Working));
        assert_eq!(state("rest"), Some(State::Idle));
        // Claude has hooks for this.
        assert_eq!(state("claude"), None);
        assert_eq!(terminals.title("claude").as_deref(), Some("Naprawa koszyka"));
        assert_eq!((state("shell"), terminals.title("shell")), (None, None));
        tmux.command().args(["kill-session", "-t", "codex"]).output().unwrap();
        assert_eq!(state("codex"), None);
    }

    #[test]
    fn detects_running_terminal_commands_on_macos_linux_and_windows() {
        let proc_ = |pid: u32, parent: u32, name: &str, stopped: bool| Proc {
            pid,
            parent,
            name: name.into(),
            tty: None,
            group: None,
            stopped,
        };

        // macOS: idle zsh vs zsh -> sleep / sh -> node
        let mac_idle = [proc_(100, 1, "zsh", false)];
        assert_eq!(running_command(100, &mac_idle), None);
        let mac_busy = [proc_(100, 1, "zsh", false), proc_(101, 100, "sleep", false)];
        assert_eq!(running_command(100, &mac_busy).as_deref(), Some("sleep"));
        let mac_nested = [
            proc_(100, 1, "zsh", false),
            proc_(101, 100, "sh", false),
            proc_(102, 101, "node", false),
        ];
        assert_eq!(running_command(100, &mac_nested).as_deref(), Some("node"));
        let mac_stopped = [proc_(100, 1, "zsh", false), proc_(101, 100, "sleep", true)];
        assert_eq!(running_command(100, &mac_stopped), None);

        // Linux: idle bash (with nested bash or defunct child) vs bash -> sleep
        let linux_idle = [
            proc_(200, 1, "bash", false),
            proc_(201, 200, "bash", false),
            proc_(202, 200, "<defunct>", false),
        ];
        assert_eq!(running_command(200, &linux_idle), None);
        let linux_busy = [proc_(200, 1, "bash", false), proc_(205, 200, "sleep", false)];
        assert_eq!(running_command(200, &linux_busy).as_deref(), Some("sleep"));

        // Windows: idle PowerShell/cmd with conhost/openconsole vs running ping/node
        let win_idle = [
            proc_(300, 1, "powershell", false),
            proc_(301, 300, "conhost", false),
            proc_(302, 300, "openconsole", false),
        ];
        assert_eq!(running_command(300, &win_idle), None);
        let win_busy = [
            proc_(300, 1, "powershell", false),
            proc_(301, 300, "conhost", false),
            proc_(303, 300, "node", false),
        ];
        assert_eq!(running_command(300, &win_busy).as_deref(), Some("node"));
        let win_cmd_busy = [proc_(400, 1, "cmd", false), proc_(401, 400, "ping", false)];
        assert_eq!(running_command(400, &win_cmd_busy).as_deref(), Some("ping"));
    }

    #[test]
    fn look_processes_emits_working_and_idle_transitions_for_shell_sessions() {
        let terminals = Terminals::default();
        let sess = SessionInfo {
            slug: "proj-shell".into(),
            path: "/p/proj".into(),
            agent: "shell".into(),
            instance: 0,
            account: String::new(),
        };
        let pids = vec![("proj-shell".into(), 500u32)];
        let proc_ = |pid: u32, parent: u32, name: &str| Proc {
            pid,
            parent,
            name: name.into(),
            tty: None,
            group: None,
            stopped: false,
        };

        // Initially idle: no noisy idle event emitted.
        let idle_table = [proc_(500, 1, "bash")];
        assert!(terminals.look_processes(&[sess.clone()], &pids, &idle_table, false, 10_000).is_empty());

        // User runs `sleep 555`: emits Working with ts = 15 and message = "sleep".
        let busy_table = [proc_(500, 1, "bash"), proc_(501, 500, "sleep")];
        let ev1 = terminals.look_processes(&[sess.clone()], &pids, &busy_table, false, 15_000);
        assert_eq!(ev1.len(), 1);
        assert_eq!(ev1[0].state, State::Working);
        assert_eq!(ev1[0].message.as_deref(), Some("sleep"));
        assert_eq!(ev1[0].ts, 15);
        assert_eq!(terminals.with_hooks(Vec::new(), |_| false)[0].state, State::Working);

        // Still running: no duplicate event, preserves original start timestamp.
        assert!(terminals.look_processes(&[sess.clone()], &pids, &busy_table, false, 20_000).is_empty());
        assert_eq!(terminals.with_hooks(Vec::new(), |_| false)[0].ts, 15);

        // Command finishes: emits Idle.
        let ev2 = terminals.look_processes(&[sess], &pids, &idle_table, false, 25_000);
        assert_eq!(ev2.len(), 1);
        assert_eq!(ev2[0].state, State::Idle);
        assert_eq!(ev2[0].message, None);
    }
}
