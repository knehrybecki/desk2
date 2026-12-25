//! The course of cloud tasks: sending, asking how it goes, taking the result, and what the owner decides.
//!
//! A provider answers in seconds or minutes, so it is never asked under the lock of the store. What it says counts
//! only while the task is still on the course it was asked about (`RunRecord::turn`).

use super::runner::{self, Action, LaunchSpec, Provider, ProviderError, ProviderUpdate, RunRecord, RunState, RunView, unix_now};
use super::{Assessment, Place, Runtime, Service, Why, measure, refusal_message};
use crate::usage::Window;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// Reads the limits of an account of a service.
pub type Usage = Arc<dyn Fn(Service, Option<&str>) -> Vec<Window> + Send + Sync>;

const POLL_SECS: u64 = 20;
const SLOW_POLL_SECS: u64 = 60;
/// A message to the session needs a moment before it shows in the conversation.
const AFTER_MESSAGE_SECS: u64 = 60;
const READY_SECS: u64 = 600;
const NOT_READY_SECS: u64 = 120;

/// What the owner or an agent asks for.
#[derive(Debug, Clone, Default)]
pub struct Ask {
    pub folder: PathBuf,
    pub task: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub account: Option<String>,
    pub branch_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Job {
    Launch(String),
    Poll(String),
    Resume(String),
}

fn no_run() -> String {
    tr!("Nie ma takiego zadania w chmurze", "There is no such cloud task").into()
}

impl Runtime {
    fn provider(&self, service: Service) -> Result<Arc<dyn Provider>, String> {
        self.providers.read().unwrap().get(&service).cloned().ok_or_else(|| refusal_message(Why::Unavailable))
    }

    fn allows(&self, spec: &LaunchSpec) -> bool {
        self.consents.lock().unwrap().allows(&spec.project_root, spec.service)
    }

    /// Changes a task and saves it. None: it is gone or went another way since `turn`.
    fn edit(&self, id: &str, turn: Option<u64>, change: impl FnOnce(&mut RunRecord)) -> Option<RunView> {
        let mut store = self.store.lock().unwrap();
        let rec = store.get_mut(id).filter(|r| turn.is_none_or(|t| t == r.turn))?;
        change(rec);
        let view = rec.view();
        store.save();
        Some(view)
    }

    fn look(&self, id: &str) -> Result<RunRecord, String> {
        self.store.lock().unwrap().get(id).cloned().ok_or_else(no_run)
    }

    /// Puts the task on the list; `watch` sends it a moment later. Only for a verdict that says the cloud.
    pub fn start_run(&self, verdict: &Assessment, ask: Ask, usage: &[Window]) -> Result<RunView, String> {
        if verdict.place != Some(Place::Cloud) {
            return Err(refusal_message(verdict.why));
        }
        let task = ask.task.trim().to_string();
        if task.is_empty() {
            return Err(tr!("Napisz, co agent ma zrobić w chmurze", "Write what the agent should do in the cloud").into());
        }
        // Both become arguments of a command.
        if ask.model.as_deref().is_some_and(|m| !m.is_empty() && !crate::chat::valid_model(m)) || ask.effort.as_deref().is_some_and(|e| !e.chars().all(|c| c.is_ascii_lowercase())) {
            return Err(tr!("Nieprawidłowy model albo wysiłek", "Wrong model or effort").into());
        }
        let provider = self.provider(verdict.service)?;
        let no_commit = || tr!("Ten projekt nie ma jeszcze żadnego commita, a do chmury idzie tylko zatwierdzony kod", "This project has no commit yet, and only committed code goes to the cloud").to_string();
        let head = runner::head_of(&ask.folder).map_err(|_| no_commit())?;
        let spec = LaunchSpec {
            project_root: verdict.project.clone(),
            base_branch: crate::git::branch(&ask.folder).ok_or_else(no_commit)?,
            base_commit: head,
            target_branch: runner::cloud_branch_name(ask.branch_hint.as_deref().unwrap_or(&task)),
            service: provider.service(),
            model: ask.model.filter(|m| !m.is_empty()),
            effort: ask.effort.filter(|e| !e.is_empty()),
            account: ask.account,
            work_dir: ask.folder,
            task,
        };
        let uncommitted = crate::git::dirty_count(&spec.work_dir).unwrap_or(0);
        let mut store = self.store.lock().unwrap();
        let mut rec = RunRecord::new(store.next_id(), spec, verdict.why, usage);
        rec.note(tr!("Desk: przygotowuję kopię zatwierdzonego kodu.", "Desk: preparing a copy of the committed code.").into());
        if uncommitted > 0 {
            rec.note(tr!(
                format!("Desk: niezatwierdzone zmiany ({uncommitted}) zostają na tym komputerze, agent ich nie zobaczy."),
                format!("Desk: uncommitted changes ({uncommitted}) stay on this computer, the agent will not see them.")
            ));
        }
        let view = rec.view();
        store.insert(rec);
        store.save();
        Ok(view)
    }

    /// Sends the code and the task. Takes up to a few minutes.
    pub fn launch(&self, id: &str) -> Result<RunView, String> {
        let RunRecord { spec, turn, .. } = self.look(id)?;
        let provider = self.provider(spec.service)?;
        let wanted = || self.allows(&spec) && self.store.lock().unwrap().get(id).is_some_and(|r| r.turn == turn);
        let started = if wanted() { provider.start(&spec, &wanted) } else { Err(ProviderError::Permanent(refusal_message(Why::NoConsent))) };
        let orphan = started.as_ref().ok().map(|s| s.handle.clone());
        let done = self.edit(id, Some(turn), |rec| match started {
            Ok(started) => {
                rec.handle = Some(started.handle);
                started.notes.into_iter().for_each(|n| rec.note(n));
                rec.note(tr!("Desk: kod wysłany, agent pracuje w chmurze.", "Desk: the code is sent, the agent works in the cloud.").into());
                rec.turn_to(RunState::Running);
            }
            Err(ProviderError::LimitExhausted { resets_at, message }) => self.stand(rec, resets_at, message, &[]),
            Err(err) => {
                let can_retry = matches!(err, ProviderError::Transient(_));
                fail(rec, err.to_string(), can_retry, false);
            }
        });
        match (done, orphan) {
            (Some(view), _) => Ok(view),
            // The owner closed the task while it was being sent.
            (None, Some(handle)) => {
                let _ = provider.cancel(&handle);
                Err(no_run())
            }
            (None, None) => Err(no_run()),
        }
    }

    /// Asks how it goes, takes the result, and handles errors and limits. `usage` is read only when it is needed.
    pub fn poll_run(&self, id: &str, usage: &dyn Fn() -> Vec<Window>) -> Result<RunView, String> {
        let rec = self.look(id)?;
        let (Some(handle), turn) = (rec.handle.clone(), rec.turn) else { return Ok(rec.view()) };
        if !matches!(rec.state, RunState::Running | RunState::Waiting { .. }) {
            return Ok(rec.view());
        }
        let provider = self.provider(rec.spec.service)?;
        let update = provider.poll(&handle);
        let pace = if unix_now().saturating_sub(rec.started_at) < 1800 { POLL_SECS } else { SLOW_POLL_SECS };
        let in_time = |rec: &mut RunRecord, secs: u64| rec.next_at = unix_now() + secs;
        let changed = match update {
            ProviderUpdate::Running { lines } => self.edit(id, Some(turn), |rec| {
                rec.lines = lines;
                if rec.state != RunState::Running {
                    rec.turn_to(RunState::Running);
                }
                (rec.trouble, rec.misses) = (None, 0);
                in_time(rec, pace);
            }),
            ProviderUpdate::Waiting { lines, question } => self.edit(id, Some(turn), |rec| {
                rec.lines = lines;
                let state = RunState::Waiting { question };
                if rec.state != state {
                    rec.turn_to(state);
                }
                rec.trouble = None;
                in_time(rec, pace);
            }),
            ProviderUpdate::Unreachable { message } => self.edit(id, Some(turn), |rec| {
                rec.trouble = Some(message);
                in_time(rec, SLOW_POLL_SECS);
            }),
            ProviderUpdate::Completed { diff, lines, summary } => {
                if self.look(id).is_ok_and(|r| r.turn != turn) {
                    return self.look(id).map(|r| r.view());
                }
                let came = self.receive(&rec, &diff, &summary);
                let spent = self.spent(&rec, &usage());
                self.edit(id, Some(turn), |rec| {
                    rec.lines = lines;
                    rec.after.clear();
                    rec.used_percent = spent.or(rec.used_percent);
                    match came {
                        Came::Same(state) => rec.turn_to(state),
                        Came::Branch { state, tip, sum, note } => {
                            rec.note(note);
                            (rec.tip, rec.received) = (Some(tip), Some((sum, state.clone())));
                            rec.turn_to(state);
                        }
                        Came::Stuck(message) => fail(rec, message, false, true),
                    }
                })
            }
            ProviderUpdate::Empty { lines, summary } => {
                let spent = self.spent(&rec, &usage());
                self.edit(id, Some(turn), |rec| {
                    rec.lines = lines;
                    rec.after.clear();
                    rec.used_percent = spent.or(rec.used_percent);
                    rec.note(tr!("Desk: agent skończył i nie zmienił żadnego pliku.", "Desk: the agent ended and changed no file.").into());
                    rec.turn_to(RunState::Empty { summary });
                })
            }
            ProviderUpdate::NotFetched { lines, message } => self.edit(id, Some(turn), |rec| {
                rec.lines = lines;
                rec.misses += 1;
                if rec.misses < 3 { in_time(rec, POLL_SECS) } else { fail(rec, message, false, true) }
            }),
            ProviderUpdate::Failed { message, retryable, gone } => {
                let again = retryable && !gone && rec.attempts < runner::MAX_AUTO_ATTEMPTS && self.allows(&rec.spec);
                let resumed = again && provider.resume(&handle).is_ok();
                self.edit(id, Some(turn), |rec| {
                    if resumed {
                        rec.attempts += 1;
                        rec.note(tr!(format!("Desk: błąd ({message}). Proszę agenta raz, żeby kontynuował."), format!("Desk: an error ({message}). Asking the agent once to go on.")));
                        rec.turn_to(RunState::Running);
                        in_time(rec, AFTER_MESSAGE_SECS);
                        return;
                    }
                    if gone {
                        rec.handle = None;
                    }
                    fail(rec, message, retryable || gone, !gone);
                })
            }
            ProviderUpdate::LimitExhausted { resets_at, message } => {
                let windows = usage();
                self.edit(id, Some(turn), |rec| self.stand(rec, resets_at, message, &windows))
            }
        };
        changed.map_or_else(|| self.look(id).map(|r| r.view()), Ok)
    }

    /// The limit is gone: the session stays where it is.
    fn stand(&self, rec: &mut RunRecord, resets_at: Option<u64>, message: String, windows: &[Window]) {
        let now = unix_now();
        let resets_at = resets_at.or_else(|| windows.iter().filter(|w| w.used_percent >= 99.0 && w.resets_at > now).map(|w| w.resets_at).max());
        rec.note(tr!(format!("Desk: koniec limitu ({message}). Praca zostaje w sesji w chmurze."), format!("Desk: the limit is used up ({message}). The work stays in the cloud session.")));
        rec.turn_to(RunState::LimitExhausted { resets_at, message, waiting_resume: false });
    }

    fn spent(&self, rec: &RunRecord, now: &[Window]) -> Option<f32> {
        let mut meter = self.meter.lock().unwrap();
        let spent = meter.record_delta(rec.spec.service, true, &rec.before_usage, now);
        if let Err(e) = meter.save(&measure::file(&self.support)) {
            eprintln!("cloud-meter.json: {e}");
        }
        spent
    }

    fn receive(&self, rec: &RunRecord, diff: &[u8], summary: &str) -> Came {
        let sum = format!("{:x}", Sha256::digest(diff));
        if let Some((_, state)) = rec.received.as_ref().filter(|(known, _)| *known == sum) {
            return Came::Same(state.clone());
        }
        let title: String = rec.spec.task.lines().next().unwrap_or_default().chars().take(72).collect();
        let message = format!("{title}\n\n{summary}\n");
        match runner::receive_branch(&rec.spec.project_root, &rec.spec.base_commit, &rec.spec.target_branch, diff, &message) {
            Ok((s, tip)) => Came::Branch {
                note: tr!(format!("Desk: wynik pobrany jako gałąź {}.", s.branch), format!("Desk: the result is here as the branch {}.", s.branch)),
                state: RunState::ReadyToMerge { branch: s.branch, files: s.files, insertions: s.insertions, deletions: s.deletions, summary: summary.into() },
                tip,
                sum,
            },
            Err(why) => {
                let file = self.support.join("cloud").join("results").join(format!("{}-{}.patch", rec.id, &sum[..8]));
                let kept = std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string()).and_then(|()| crate::accounts::write_atomic(&file, diff));
                Came::Stuck(match kept {
                    Ok(()) => tr!(
                        format!("Zmian nie da się nałożyć na wysłany kod ({why}). Leżą w pliku {}", file.display()),
                        format!("The changes do not apply to the code that was sent ({why}). They are in the file {}", file.display())
                    ),
                    Err(e) => tr!(
                        format!("Zmian nie da się nałożyć ani zapisać ({why}; {e}). Zostają w sesji w chmurze"),
                        format!("The changes can be neither applied nor saved ({why}; {e}). They stay in the cloud session")
                    ),
                })
            }
        }
    }

    /// The limit came back, or the owner wants another try: the same session goes on, or a new one starts.
    fn resume(&self, id: &str) -> Result<RunView, String> {
        let rec = self.look(id)?;
        if !self.allows(&rec.spec) {
            self.edit(id, Some(rec.turn), |rec| rec.next_at = unix_now() + READY_SECS);
            return Err(refusal_message(Why::NoConsent));
        }
        let Some(handle) = &rec.handle else {
            return self.edit(id, Some(rec.turn), |rec| rec.turn_to(RunState::Starting)).ok_or_else(no_run);
        };
        let sent = self.provider(rec.spec.service)?.resume(handle);
        let view = self.edit(id, Some(rec.turn), |rec| match &sent {
            Ok(()) => {
                rec.note(tr!("Desk: poprosiłem agenta, żeby kontynuował.", "Desk: asked the agent to go on.").into());
                rec.turn_to(RunState::Running);
                rec.next_at = unix_now() + AFTER_MESSAGE_SECS;
            }
            Err(e) => (rec.trouble, rec.next_at) = (Some(e.to_string()), unix_now() + READY_SECS),
        });
        sent.map_err(|e| e.to_string())?;
        view.ok_or_else(no_run)
    }

    /// What the owner decides about a task.
    pub fn act(&self, id: &str, action: Action) -> Result<RunView, String> {
        let rec = self.look(id)?;
        let turn = Some(rec.turn);
        // Nobody is told that the agent stopped before it did.
        let stop = || match (&rec.handle, rec.state.is_active()) {
            (Some(handle), true) => self.provider(rec.spec.service)?.cancel(handle).map_err(|e| {
                tr!(format!("Nie udało się zatrzymać agenta w chmurze ({e}). Pracuje dalej"), format!("The agent in the cloud could not be stopped ({e}). It works on"))
            }),
            _ => Ok(()),
        };
        let view = match (action, &rec.state) {
            (Action::Merge, RunState::ReadyToMerge { branch, .. }) => {
                let folder = if rec.spec.work_dir.is_dir() { &rec.spec.work_dir } else { &rec.spec.project_root };
                runner::merge_branch(folder, branch, &rec.spec.base_branch)?;
                self.edit(id, turn, |r| {
                    r.note(format!("✓ {}", tr!(format!("Scalone do {}.", rec.spec.base_branch), format!("Merged into {}.", rec.spec.base_branch))));
                    r.turn_to(RunState::Merged { branch: branch.clone() });
                })
            }
            (Action::Discard, RunState::ReadyToMerge { branch, .. }) => {
                runner::discard_branch(&rec.spec.project_root, branch, rec.tip.as_deref().unwrap_or_default())?;
                self.edit(id, turn, |r| r.turn_to(RunState::Discarded { branch: branch.clone() }))
            }
            (Action::Retry, RunState::Failed { can_retry: true, .. }) => {
                self.resume(id)?;
                self.edit(id, None, |r| r.attempts = r.attempts.saturating_add(1))
            }
            (Action::Fetch, RunState::Failed { can_fetch: true, .. } | RunState::Empty { .. } | RunState::ReadyToMerge { .. }) if rec.handle.is_some() => {
                self.edit(id, turn, |r| r.turn_to(RunState::Running))
            }
            (Action::Fetch, state) if state.is_active() => self.edit(id, turn, |r| r.next_at = 0),
            (Action::WaitResume, RunState::LimitExhausted { resets_at, message, .. }) => {
                let state = RunState::LimitExhausted { resets_at: *resets_at, message: message.clone(), waiting_resume: true };
                self.edit(id, turn, |r| {
                    r.turn_to(state);
                    r.next_at = resets_at.map_or(unix_now() + 3600, |at| at + 60);
                })
            }
            (Action::MoveLocal, state) if !matches!(state, RunState::ReadyToMerge { .. } | RunState::Merged { .. }) => {
                stop()?;
                self.edit(id, turn, |r| r.turn_to(RunState::MovedLocal { branch: r.spec.base_branch.clone() }))
            }
            (Action::Close, _) => {
                stop()?;
                let view = self.edit(id, turn, |r| r.turn_to(RunState::Cancelled));
                if view.is_some() {
                    let mut store = self.store.lock().unwrap();
                    store.remove(id);
                    store.save();
                }
                view
            }
            _ => return Err(tr!("Tego nie da się teraz zrobić z tym zadaniem", "This cannot be done with this task now").into()),
        };
        view.ok_or_else(|| tr!("Stan zadania właśnie się zmienił. Spróbuj jeszcze raz", "The task has just changed. Try once more").into())
    }

    /// What to do now. A task that is being worked on is left alone.
    fn due(&self, now: u64) -> Vec<Job> {
        let mut store = self.store.lock().unwrap();
        let of = |r: &RunRecord| match &r.state {
            _ if r.busy || r.next_at > now => None,
            RunState::Starting => Some(Job::Launch(r.id.clone())),
            RunState::Running | RunState::Waiting { .. } => Some(Job::Poll(r.id.clone())),
            RunState::LimitExhausted { waiting_resume: true, resets_at, .. } if resets_at.is_none_or(|at| at + 60 <= now) => Some(Job::Resume(r.id.clone())),
            _ => None,
        };
        let jobs: Vec<Job> = store.all().filter_map(of).collect();
        for Job::Launch(id) | Job::Poll(id) | Job::Resume(id) in &jobs {
            if let Some(r) = store.get_mut(id) {
                r.busy = true;
            }
        }
        jobs
    }

    /// Asks the providers whether they would work now. Until then nothing about the cloud is offered.
    pub fn check_ready(&self) -> bool {
        let all: Vec<_> = self.providers.read().unwrap().values().cloned().collect();
        let ready: std::collections::BTreeSet<Service> = all.iter().filter(|p| p.ready()).map(|p| p.service()).collect();
        let every = ready.len() == all.len();
        *self.ready.write().unwrap() = ready;
        every
    }

    /// Keeps the tasks going for as long as Desk runs.
    pub fn watch(self: &Arc<Self>, usage: Usage) {
        let me = self.clone();
        std::thread::spawn(move || {
            while me.check_ready() || !me.providers.read().unwrap().is_empty() {
                let pause = if me.available().is_empty() { NOT_READY_SECS } else { READY_SECS };
                std::thread::sleep(Duration::from_secs(pause));
            }
        });
        let me = self.clone();
        std::thread::spawn(move || {
            loop {
                for job in me.due(unix_now()) {
                    let (me, usage) = (me.clone(), usage.clone());
                    std::thread::spawn(move || me.work(job, &usage));
                }
                std::thread::sleep(Duration::from_secs(1));
            }
        });
    }

    fn work(&self, job: Job, usage: &Usage) {
        /// Also after a panic: a task that stays busy would never move again.
        struct Free<'a>(&'a Runtime, String);
        impl Drop for Free<'_> {
            fn drop(&mut self) {
                if let Ok(mut store) = self.0.store.lock()
                    && let Some(rec) = store.get_mut(&self.1)
                {
                    rec.busy = false;
                }
            }
        }
        let (Job::Launch(id) | Job::Poll(id) | Job::Resume(id)) = &job;
        let _free = Free(self, id.clone());
        // The state of the task says what went wrong.
        let _ = match &job {
            Job::Launch(id) => self.launch(id),
            Job::Poll(id) => {
                let account = self.look(id).ok().map(|r| (r.spec.service, r.spec.account));
                self.poll_run(id, &|| account.as_ref().map_or_else(Vec::new, |(s, a)| usage(*s, a.as_deref())))
            }
            Job::Resume(id) => self.resume(id),
        };
    }
}

enum Came {
    /// The same as the last time.
    Same(RunState),
    Branch { state: RunState, tip: String, sum: String, note: String },
    Stuck(String),
}

fn fail(rec: &mut RunRecord, message: String, can_retry: bool, can_fetch: bool) {
    let message = message.trim_end_matches('.').to_string();
    rec.note(tr!(format!("Desk: nie udało się ({message})."), format!("Desk: it failed ({message}).")));
    let (used_percent, attempts) = (rec.used_percent, rec.attempts);
    rec.turn_to(RunState::Failed { message, used_percent, attempts, can_retry, can_fetch: can_fetch && rec.handle.is_some() });
}

#[cfg(test)]
#[path = "runs_tests.rs"]
mod tests;
