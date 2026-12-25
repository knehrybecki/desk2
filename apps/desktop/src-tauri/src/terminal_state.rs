//! What the agents in terminals are at and what their conversations are called, so the list of
//! sessions says as much about a terminal as about a chat.
//!
//! Claude tells its state by hooks (state_watch.rs). Codex, Gemini and Antigravity have none:
//! theirs is read from the conversation file and the screen, the same way as for workflows.
use crate::flow::run::TurnState;
use crate::hooks::{SessionState, State};
use crate::mirror::turn::Watch;
use crate::tmux::{Shown, Tmux};
use crate::{App, phone};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const LOOK: Duration = Duration::from_millis(2500);
const LOOK_IDLE: Duration = Duration::from_secs(8);
/// An agent at rest whose pane has not changed for this long is not looked at again until it does.
const QUIET_S: i64 = 40;
const TITLE_CHARS: usize = 80;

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
}

#[derive(Default)]
pub(crate) struct Terminals(Mutex<HashMap<String, Said>>);

impl Terminals {
    fn said(&self) -> std::sync::MutexGuard<'_, HashMap<String, Said>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `None` until the conversation has a name.
    pub fn title(&self, slug: &str) -> Option<String> {
        self.said().get(slug)?.title.clone()
    }

    /// The states from the hooks with those of the agents that have no hooks.
    pub fn with_hooks(&self, mut hooks: Vec<SessionState>) -> Vec<SessionState> {
        let own: Vec<SessionState> = self.said().values().filter_map(|s| s.state.clone()).collect();
        hooks.extend(own.into_iter().filter(|s| !hooks.iter().any(|h| h.slug == s.slug)).collect::<Vec<_>>());
        hooks
    }

    /// Looks at every terminal once. Returns the states that have changed.
    fn look(&self, tmux: &Tmux, watches: &mut HashMap<String, Watch>, home: &Path, state_dir: &Path, now_ms: i64) -> Vec<SessionState> {
        let shown = tmux.shown();
        watches.retain(|slug, _| shown.iter().any(|s| s.slug == *slug));
        let before = self.said().clone();
        let mut next = HashMap::new();
        let mut changed = Vec::new();
        for pane in shown {
            let old = before.get(&pane.slug).cloned().unwrap_or_default();
            let said = match pane.agent.as_str() {
                "claude" => Said { title: phone::title(&pane.title), state: None },
                "codex" | "gemini" | "agy" | "antigravity" => {
                    if rests(&old, &pane, now_ms) {
                        old.clone()
                    } else {
                        let watch = watches.entry(pane.slug.clone()).or_insert_with(|| Watch::new(pane.slug.clone()));
                        let turn = watch.poll(tmux, home, state_dir, now_ms).state;
                        let title = Some(phone::one_line(watch.asked(), TITLE_CHARS)).filter(|t| !t.is_empty());
                        if turn == TurnState::Gone {
                            // Another agent may run under this name by now.
                            watches.remove(&pane.slug);
                        }
                        Said { title, state: state_of(turn).map(|state| kept(&old, &pane, state, now_ms)) }
                    }
                }
                _ => continue,
            };
            if let Some(state) = said.state.as_ref().filter(|s| old.state.as_ref() != Some(*s)) {
                changed.push(state.clone());
            }
            next.insert(pane.slug, said);
        }
        *self.said() = next;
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
            // Terminals without tmux end together with Desk and have no transcript to follow.
            let Ok(tmux) = state.sessions.chat_tmux() else { return };
            let now = chrono::Utc::now().timestamp_millis();
            let changed = state.said.look(tmux, &mut watches, &home, &state.hooks.state_dir, now);
            let active = !changed.is_empty() || state.said.has_active_non_hook();
            for c in changed {
                let _ = app.emit("session-state", c);
            }
            std::thread::sleep(next_look(active, &mut idle_streak));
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
        let state = SessionState { slug: "s".into(), state, event: "terminal".into(), ts, message: None, session_id: None, cache_expires_ms: None, asks: None };
        Said { title: None, state: Some(state) }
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
        terminals.said().insert("claude".into(), Said { title: Some("Koszyk".into()), state: None });
        assert_eq!(terminals.with_hooks(Vec::new()).len(), 1);
        let hook = SessionState { event: "Stop".into(), ..said(State::Idle, 2).state.unwrap() };
        assert_eq!(terminals.with_hooks(vec![hook.clone()]), [hook]);
        assert_eq!(terminals.title("claude").as_deref(), Some("Koszyk"));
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
            terminals.with_hooks(Vec::new()).into_iter().find(|s| s.slug == slug).map(|s| s.state)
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
}
