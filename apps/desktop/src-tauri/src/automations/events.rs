//! One live source per (project, kind), reconciled when a bot changes. Only
//! the agent runs block, never the source, the UI or the cron scheduler.
use super::{
    Automations, Bot, CommandOutput, Trigger, resolve_executable, run_command_with_timeout, webhook,
};
use glob::{MatchOptions, Pattern};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const PUSH_INTERVAL: Duration = Duration::from_secs(5);
const PR_INTERVAL: Duration = Duration::from_secs(120);
const FILE_DEBOUNCE: Duration = Duration::from_millis(400);
const FILE_MAX_WAIT: Duration = Duration::from_secs(2);
const MAX_PENDING_PATHS: usize = 64;
const MAX_PENDING_ERRORS: usize = 16;
const ERROR_REPEAT_COOLDOWN: Duration = Duration::from_secs(30);
pub(super) type Report = Arc<dyn Fn(String) + Send + Sync>;

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
enum Source {
    Files(String),
    Pushes(String),
    Pulls(String),
    Webhooks,
}

fn sources(bots: &[Bot]) -> BTreeSet<Source> {
    let mut active = BTreeSet::new();
    for bot in bots {
        let s = &bot.spec;
        if s.paused || (!s.host.is_empty() && s.host != "local") {
            continue;
        }
        let project = &s.project_path;
        for trigger in &s.triggers {
            active.insert(match trigger {
                Trigger::Webhook { .. } => Source::Webhooks,
                Trigger::FileChange { .. } if !project.is_empty() => Source::Files(project.clone()),
                Trigger::GitPush { .. } if !project.is_empty() => Source::Pushes(project.clone()),
                Trigger::GitPr if !project.is_empty() => Source::Pulls(project.clone()),
                _ => continue,
            });
        }
    }
    active
}

pub(super) fn start(engine: &Arc<Automations>, report: Report) {
    let engine = engine.clone();
    let mut changes = engine.changes.subscribe();
    tauri::async_runtime::spawn(async move {
        let mut tasks = BTreeMap::<Source, tokio::task::JoinHandle<()>>::new();
        loop {
            let needed = sources(&engine.list());
            tasks.retain(|key, task| {
                if needed.contains(key) {
                    return true;
                }
                task.abort();
                false
            });
            for source in needed {
                tasks.entry(source.clone()).or_insert_with(|| {
                    let engine = engine.clone();
                    let report = report.clone();
                    tokio::spawn(async move {
                        match source {
                            Source::Pushes(project) => {
                                poll(engine, project, PUSH_INTERVAL, pushes, report).await
                            }
                            Source::Pulls(project) => {
                                poll(engine, project, PR_INTERVAL, pulls, report).await
                            }
                            _ => loop {
                                let result = match &source {
                                    Source::Files(project) => {
                                        watch_files(&engine, project, &report).await
                                    }
                                    _ => webhook::serve(&engine, &report).await,
                                };
                                if let Err(e) = result {
                                    report(e);
                                }
                                tokio::time::sleep(Duration::from_secs(30)).await;
                            },
                        }
                    })
                });
            }
            if changes.changed().await.is_err() {
                break;
            }
        }
    });
}

pub(super) enum Event {
    Files {
        project: String,
        paths: BTreeSet<String>,
    },
    Pushes {
        project: String,
        branches: Vec<String>,
    },
    Pulls {
        project: String,
        numbers: Vec<u64>,
    },
    Webhook {
        id: String,
        path: String,
    },
}

impl Event {
    fn name(&self) -> &'static str {
        match self {
            Self::Files { .. } => "file-change",
            Self::Pushes { .. } => "git-push",
            Self::Pulls { .. } => "git-pr",
            Self::Webhook { .. } => "webhook",
        }
    }

    pub(super) fn matches(&self, bot: &Bot) -> bool {
        let s = &bot.spec;
        if s.paused || (!s.host.is_empty() && s.host != "local") {
            return false;
        }
        s.triggers.iter().any(|t| match (self, t) {
            (Self::Files { project, paths }, Trigger::FileChange { glob })
                if project == &s.project_path =>
            {
                pattern(glob).is_ok_and(|p| paths.iter().any(|path| matches_path(&p, path)))
            }
            (Self::Pushes { project, branches }, Trigger::GitPush { branch }) => {
                project == &s.project_path && branch.as_ref().is_none_or(|b| branches.contains(b))
            }
            (Self::Pulls { project, .. }, Trigger::GitPr) => project == &s.project_path,
            (Self::Webhook { id, path }, Trigger::Webhook { path: configured }) => {
                id == &bot.id && webhook::route(configured).as_ref() == Ok(path)
            }
            _ => false,
        })
    }

    pub(super) fn data(&self, bot: &Bot) -> Option<String> {
        // Only matching, bounded, JSON-escaped data. Never forward a request
        // body, credentials, PR titles or other externally supplied text.
        Some(match self {
            Self::Files { paths, .. } => {
                let patterns: Vec<_> = bot.spec.triggers.iter().filter_map(|t| match t {
                    Trigger::FileChange { glob } => pattern(glob).ok(),
                    _ => None,
                }).collect();
                let files: Vec<_> = paths.iter().filter(|p| patterns.iter().any(|g| matches_path(g, p))).take(20).collect();
                serde_json::json!({"files":files})
            }
            Self::Pushes { branches, .. } => {
                let matched: Vec<_> = branches.iter().filter(|b| bot.spec.triggers.iter().any(|t|
                    matches!(t, Trigger::GitPush { branch } if branch.as_ref().is_none_or(|v| v == *b))
                )).take(20).collect();
                serde_json::json!({"branches":matched})
            }
            Self::Pulls { numbers, .. } => serde_json::json!({"pullRequests":numbers}),
            Self::Webhook { .. } => return None,
        }.to_string())
    }
}

impl Automations {
    pub(super) fn fire_event(self: &Arc<Self>, event: Event, report: &Report) -> bool {
        let event = Arc::new(event);
        let mut matched = false;
        for bot in self.list().iter().filter(|b| event.matches(b)) {
            matched = true;
            self.spawn_event_run(&bot.id, event.clone(), report);
        }
        matched
    }

    pub(super) fn fire_event_for_bot(
        self: &Arc<Self>,
        bot_id: &str,
        event: Event,
        report: &Report,
    ) -> bool {
        let Some(bot) = self.list().into_iter().find(|b| b.id == bot_id) else {
            return false;
        };
        if !event.matches(&bot) {
            return false;
        }
        self.spawn_event_run(&bot.id, Arc::new(event), report);
        true
    }

    fn spawn_event_run(self: &Arc<Self>, bot_id: &str, event: Arc<Event>, report: &Report) {
        let precheck = (|| -> Result<(), String> {
            let state = self
                .store
                .lock()
                .map_err(|_| "automations state poisoned")?;
            if let Some(err) = &state.init_error {
                return Err(format!("automations store is unavailable: {err}"));
            }
            let bot = state
                .data
                .bots
                .iter()
                .find(|b| b.id == bot_id)
                .ok_or("no such bot")?;
            if !event.matches(bot) {
                return Err("event no longer matches".into());
            }
            Ok(())
        })();
        match precheck {
            Ok(()) => {}
            Err(e) if e == "event no longer matches" || e == "no such bot" => {
                eprintln!(
                    "automations: skipped stale event {} for {bot_id}: {e}",
                    event.name()
                );
                return;
            }
            Err(e) => {
                report(e);
                return;
            }
        }
        let (id, engine, report) = (bot_id.to_owned(), self.clone(), report.clone());
        tauri::async_runtime::spawn_blocking(move || {
            match engine.run(&id, event.name(), true, Some(&event)) {
                Ok(_) => {}
                Err(e) if e == "event no longer matches" || e == "no such bot" => {
                    eprintln!(
                        "automations: skipped stale event {} for {id}: {e}",
                        event.name()
                    );
                }
                Err(e) => report(e),
            }
        });
    }
}

pub(super) fn pattern(glob: &str) -> Result<Pattern, String> {
    let glob = glob.replace('\\', "/");
    if glob.is_empty()
        || glob.contains(':')
        || glob.split('/').any(|p| matches!(p, ".." | "." | ""))
    {
        return Err(tr!(
            "Podaj wzorzec względem folderu projektu.",
            "Use a project-relative glob."
        )
        .into());
    }
    Pattern::new(&glob).map_err(|e| format!("Glob: {e}"))
}

fn matches_path(pattern: &Pattern, path: &str) -> bool {
    pattern.matches_with(
        path,
        MatchOptions {
            case_sensitive: !cfg!(windows),
            require_literal_separator: true,
            require_literal_leading_dot: false,
        },
    )
}

struct PendingBot {
    paths: BTreeSet<String>,
    first_at: std::time::Instant,
    ready_at: std::time::Instant,
}

struct InboxState {
    bots: Vec<(String, Vec<Pattern>)>,
    pending: BTreeMap<String, PendingBot>,
    errors: VecDeque<String>,
    dropped_errors: u64,
}

struct FileInbox {
    project: String,
    root: PathBuf,
    store_path: PathBuf,
    automations_dir: PathBuf,
    state: Mutex<InboxState>,
    notify: tokio::sync::Notify,
}

fn bot_patterns(bots: &[Bot], project: &str) -> Vec<(String, Vec<Pattern>)> {
    bots.iter()
        .filter(|b| {
            let s = &b.spec;
            !s.paused && (s.host.is_empty() || s.host == "local") && s.project_path == project
        })
        .filter_map(|b| {
            let patterns: Vec<Pattern> = b
                .spec
                .triggers
                .iter()
                .filter_map(|t| match t {
                    Trigger::FileChange { glob } => pattern(glob).ok(),
                    _ => None,
                })
                .collect();
            (!patterns.is_empty()).then(|| (b.id.clone(), patterns))
        })
        .collect()
}

impl FileInbox {
    fn new(engine: &Automations, project: &str, root: PathBuf) -> Self {
        Self {
            project: project.into(),
            root,
            store_path: engine.path.clone(),
            automations_dir: engine.path.with_file_name("automations"),
            state: Mutex::new(InboxState {
                bots: bot_patterns(&engine.list(), project),
                pending: BTreeMap::new(),
                errors: VecDeque::new(),
                dropped_errors: 0,
            }),
            notify: tokio::sync::Notify::new(),
        }
    }

    fn refresh_bots(&self, bots: &[Bot]) {
        let next = bot_patterns(bots, &self.project);
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state
            .pending
            .retain(|id, _| next.iter().any(|(bid, _)| bid == id));
        state.bots = next;
    }

    fn relative_path(&self, path: &Path) -> Option<String> {
        let rel = path.strip_prefix(&self.root).ok()?;
        if rel.as_os_str().is_empty()
            || rel.components().any(|c| c.as_os_str() == ".git")
            || path.is_dir()
            || path == self.store_path
            || path.starts_with(&self.automations_dir)
            || path
                .file_name()
                .is_some_and(|s| s.to_string_lossy().starts_with(".automations.json."))
        {
            return None;
        }
        Some(rel.to_string_lossy().replace('\\', "/"))
    }

    fn record(&self, res: notify::Result<notify::Event>) {
        let mut wake = false;
        match res {
            Ok(ev) => {
                if !matches!(
                    ev.kind,
                    EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                ) {
                    return;
                }
                let rels: Vec<String> = ev
                    .paths
                    .into_iter()
                    .filter_map(|path| self.relative_path(&path))
                    .collect();
                if rels.is_empty() {
                    return;
                }
                let now = std::time::Instant::now();
                let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                let mut matched: Vec<(String, Vec<&str>)> = Vec::new();
                for (id, patterns) in &state.bots {
                    let mut paths = Vec::new();
                    for rel in &rels {
                        if patterns.iter().any(|p| matches_path(p, rel)) {
                            paths.push(rel.as_str());
                        }
                    }
                    if !paths.is_empty() {
                        matched.push((id.clone(), paths));
                    }
                }
                for (id, paths) in matched {
                    let entry = state.pending.entry(id).or_insert_with(|| PendingBot {
                        paths: BTreeSet::new(),
                        first_at: now,
                        ready_at: now + FILE_DEBOUNCE,
                    });
                    for rel in paths {
                        if entry.paths.len() < MAX_PENDING_PATHS {
                            entry.paths.insert(rel.to_owned());
                        }
                    }
                    entry.ready_at = (now + FILE_DEBOUNCE).min(entry.first_at + FILE_MAX_WAIT);
                    wake = true;
                }
            }
            Err(err) => {
                let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                if state.errors.len() < MAX_PENDING_ERRORS {
                    state.errors.push_back(err.to_string());
                } else {
                    state.dropped_errors = state.dropped_errors.saturating_add(1);
                }
                wake = true;
            }
        }
        if wake {
            self.notify.notify_one();
        }
    }

    fn drain(
        &self,
        now: std::time::Instant,
    ) -> (
        Vec<(String, BTreeSet<String>)>,
        Vec<String>,
        Option<std::time::Instant>,
    ) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut due = Vec::new();
        let mut next_deadline: Option<std::time::Instant> = None;
        let ready_ids: Vec<String> = state
            .pending
            .iter()
            .filter_map(|(id, entry)| {
                if entry.ready_at <= now {
                    Some(id.clone())
                } else {
                    next_deadline = Some(match next_deadline {
                        Some(cur) => cur.min(entry.ready_at),
                        None => entry.ready_at,
                    });
                    None
                }
            })
            .collect();
        for id in ready_ids {
            if let Some(entry) = state.pending.remove(&id)
                && !entry.paths.is_empty()
            {
                due.push((id, entry.paths));
            }
        }
        let mut errors: Vec<String> = state.errors.drain(..).collect();
        if state.dropped_errors > 0 {
            errors.push(format!(
                "{} more watcher errors omitted",
                state.dropped_errors
            ));
            state.dropped_errors = 0;
        }
        (due, errors, next_deadline)
    }
}

fn file_source(
    engine: &Automations,
    project: &str,
) -> Result<(Box<dyn Watcher + Send>, Arc<FileInbox>), String> {
    let root = Path::new(project)
        .canonicalize()
        .map_err(|e| format!("{project}: {e}"))?;
    let inbox = Arc::new(FileInbox::new(engine, project, root.clone()));
    let inbox_cb = inbox.clone();
    let send = move |res: notify::Result<notify::Event>| {
        inbox_cb.record(res);
    };
    let config = notify::Config::default().with_follow_symlinks(false);
    let native = RecommendedWatcher::new(send.clone(), config).and_then(|mut w| {
        w.watch(&root, RecursiveMode::Recursive)?;
        Ok(w)
    });
    let watcher: Box<dyn Watcher + Send> = match native {
        Ok(w) => Box::new(w),
        Err(_) => {
            // FSEvents can be unavailable in a sandbox, and large trees can
            // exhaust inotify limits. Fall back only for the affected project.
            let mut w =
                notify::PollWatcher::new(send, config.with_poll_interval(Duration::from_secs(3)))
                    .map_err(|e| e.to_string())?;
            w.watch(&root, RecursiveMode::Recursive)
                .map_err(|e| e.to_string())?;
            Box::new(w)
        }
    };
    Ok((watcher, inbox))
}

async fn watch_files(
    engine: &Arc<Automations>,
    project: &str,
    report: &Report,
) -> Result<(), String> {
    let changes = engine.changes.subscribe();
    let engine_bg = engine.clone();
    let dir = project.to_owned();
    let (_watcher, inbox) = tokio::task::spawn_blocking(move || file_source(&engine_bg, &dir))
        .await
        .map_err(|e| e.to_string())??;
    process_files(engine, project, report, inbox, changes).await
}

async fn process_files(
    engine: &Arc<Automations>,
    project: &str,
    report: &Report,
    inbox: Arc<FileInbox>,
    mut changes: tokio::sync::watch::Receiver<()>,
) -> Result<(), String> {
    let mut last_errors = BTreeMap::<String, std::time::Instant>::new();
    // Editors often rename a temp file and emit several writes for one save.
    // Events are filtered and coalesced per bot instead of dropped in bursts.
    loop {
        let now = std::time::Instant::now();
        let (due, errors, next_deadline) = inbox.drain(now);
        for err in errors {
            let should_report = last_errors
                .get(&err)
                .is_none_or(|prev| now.saturating_duration_since(*prev) >= ERROR_REPEAT_COOLDOWN);
            if should_report {
                if last_errors.len() >= 64 {
                    last_errors
                        .retain(|_, t| now.saturating_duration_since(*t) < ERROR_REPEAT_COOLDOWN);
                    if last_errors.len() >= 64 {
                        last_errors.pop_first();
                    }
                }
                last_errors.insert(err.clone(), now);
                report(format!("{project}: {err}"));
            }
        }
        if !inbox.root.exists() {
            return Err(format!("{project}: project directory no longer exists"));
        }
        for (id, paths) in due {
            engine.fire_event_for_bot(
                &id,
                Event::Files {
                    project: project.into(),
                    paths,
                },
                report,
            );
        }
        if let Some(deadline) = next_deadline {
            let wait = deadline.saturating_duration_since(std::time::Instant::now());
            tokio::select! {
                _ = inbox.notify.notified() => {}
                _ = tokio::time::sleep(wait) => {}
                res = changes.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                    inbox.refresh_bots(&engine.list());
                }
            }
        } else {
            tokio::select! {
                _ = inbox.notify.notified() => {}
                res = changes.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                    inbox.refresh_bots(&engine.list());
                }
            }
        }
    }
}

type PollResult = Result<Option<Event>, String>;

async fn poll<T: Send + 'static>(
    engine: Arc<Automations>,
    project: String,
    interval: Duration,
    check: fn(&str, &mut Option<T>) -> PollResult,
    report: Report,
) {
    let mut previous = None;
    let mut failed = false;
    loop {
        let dir = project.clone();
        let Ok((snapshot, result)) = tokio::task::spawn_blocking(move || {
            let result = check(&dir, &mut previous);
            (previous, result)
        })
        .await
        else {
            break;
        };
        previous = snapshot;
        match result {
            Ok(event) => {
                failed = false;
                if let Some(event) = event {
                    engine.fire_event(event, &report);
                }
            }
            Err(e) => {
                if !failed {
                    report(format!("{project}: {e}"));
                }
                failed = true;
            }
        }
        tokio::time::sleep(interval).await;
    }
}

fn output(project: &str, program: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new(resolve_executable(program));
    cmd.current_dir(project)
        .args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env_remove("GH_REPO")
        .env("GH_PAGER", "")
        .env("GIT_TERMINAL_PROMPT", "0");
    match run_command_with_timeout(program, cmd, None, Duration::from_secs(25), 1024 * 1024)? {
        CommandOutput::Ok {
            stdout,
            stdout_truncated: false,
        } => Ok(stdout),
        _ => Err(tr!(
            format!("Nie udało się odczytać zdarzeń ({program})."),
            format!("Cannot read events ({program}).")
        )),
    }
}

// Git resolves the common directory of linked worktrees and packed refs. A
// fetch also changes refs/remotes, but only a push logs "update by push".
fn pushes(project: &str, previous: &mut Option<BTreeMap<String, String>>) -> PollResult {
    let refs = output(
        project,
        "git",
        &[
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "for-each-ref",
            "--format=%(refname)%09%(objectname)",
            "refs/remotes/",
        ],
    )?;
    let next: BTreeMap<String, String> = refs
        .lines()
        .filter_map(|line| {
            let (name, oid) = line.split_once('\t')?;
            (!name.ends_with("/HEAD")).then(|| (name.into(), oid.into()))
        })
        .collect();
    let mut branches = Vec::new();
    if let Some(old) = previous.as_ref() {
        for (name, oid) in &next {
            let prev_oid = old.get(name).map(String::as_str);
            if prev_oid == Some(oid.as_str()) {
                continue;
            }
            let Some((_, branch)) = name
                .strip_prefix("refs/remotes/")
                .and_then(|s| s.split_once('/'))
            else {
                continue;
            };
            // Scan recent reflog entries so a fetch running right after a push
            // within the poll interval does not hide the "update by push" entry.
            let log = output(
                project,
                "git",
                &[
                    "--no-optional-locks",
                    "-c",
                    "core.fsmonitor=false",
                    "reflog",
                    "show",
                    "-n",
                    "10",
                    "--format=%H%x09%gs",
                    name,
                    "--",
                ],
            )?;
            let pushed = log
                .lines()
                .filter_map(|line| line.split_once('\t'))
                .take_while(|(entry_oid, _)| Some(*entry_oid) != prev_oid)
                .any(|(_, gs)| gs == "update by push");
            if pushed {
                branches.push(branch.to_owned());
            }
        }
    }
    *previous = Some(next);
    Ok((!branches.is_empty()).then(|| Event::Pushes {
        project: project.into(),
        branches,
    }))
}

fn pulls(project: &str, previous: &mut Option<BTreeSet<u64>>) -> PollResult {
    let json = output(
        project,
        "gh",
        &[
            "pr", "list", "--state", "open", "--limit", "100", "--json", "number",
        ],
    )?;
    new_pulls(project, previous, &json)
}

fn new_pulls(project: &str, previous: &mut Option<BTreeSet<u64>>, json: &str) -> PollResult {
    #[derive(serde::Deserialize)]
    struct Pr {
        number: u64,
    }
    let prs: Vec<Pr> = serde_json::from_str(json).map_err(|e| format!("gh pr list: {e}"))?;
    let next: BTreeSet<_> = prs.into_iter().map(|pr| pr.number).collect();
    let Some(old) = previous.replace(next.clone()) else {
        return Ok(None);
    };
    // Closing a PR can bring an older one into a full page.
    let numbers: Vec<_> = next
        .difference(&old)
        .copied()
        .filter(|n| old.len() < 100 || old.first().is_none_or(|first| n > first))
        .collect();
    Ok((!numbers.is_empty()).then(|| Event::Pulls {
        project: project.into(),
        numbers,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automations::{BotRunner, BotSpec, Run, RunRequest, RunStatus, full_prompt};
    use std::fs;
    use tokio::sync::mpsc;
    use tokio::time::timeout;

    struct Echo;
    impl BotRunner for Echo {
        fn run(&self, req: &RunRequest) -> Result<String, String> {
            Ok(full_prompt(req))
        }
    }

    fn engine(dir: &Path) -> (Arc<Automations>, mpsc::UnboundedReceiver<Run>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (
            Arc::new(Automations::new(
                dir,
                Arc::new(Echo),
                Arc::new(move |r, _| {
                    if r.status != RunStatus::Running {
                        let _ = tx.send(r.clone());
                    }
                }),
            )),
            rx,
        )
    }

    fn report() -> Report {
        Arc::new(|err| panic!("{err}"))
    }

    fn bot(project: &str, trigger: Trigger) -> BotSpec {
        BotSpec {
            name: "test".into(),
            project_path: project.into(),
            triggers: vec![trigger],
            ..BotSpec::default()
        }
    }

    async fn result(rx: &mut mpsc::UnboundedReceiver<Run>) -> Run {
        timeout(Duration::from_secs(8), rx.recv())
            .await
            .unwrap()
            .unwrap()
    }

    #[tokio::test]
    async fn real_relative_file_watcher_filters_projects_globs_and_pauses() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().to_str().unwrap();
        let nested = dir.path().join("src").join("ui");
        fs::create_dir_all(&nested).unwrap();
        let (engine, mut rx) = engine(&dir.path().join("support"));
        let files = |glob: &str| Trigger::FileChange { glob: glob.into() };
        for glob in ["../*", "C:\\work\\*", "src/["] {
            assert!(engine.create(bot(project, files(glob))).is_err());
        }
        let target = engine.create(bot(project, files("src/**/*.rs"))).unwrap();
        engine.create(bot(project, files("src/*.rs"))).unwrap();
        engine
            .create(bot(nested.to_str().unwrap(), files("**/*.rs")))
            .unwrap();
        engine
            .create(BotSpec {
                paused: true,
                ..bot(project, files("**/*"))
            })
            .unwrap();
        let changes = engine.changes.subscribe();
        let (_watcher, inbox) = file_source(&engine, project).unwrap();
        fs::write(nested.join("skip.txt"), "hello").unwrap();
        fs::write(nested.join("test.rs"), "1").unwrap();
        fs::write(nested.join("test.rs"), "2").unwrap();
        let report = report();
        tokio::select! {
            res = process_files(&engine, project, &report, inbox, changes) => panic!("watch ended: {res:?}"),
            run = result(&mut rx) => {
                assert_eq!(run.bot_id, target.id);
                assert_eq!(run.trigger, "file-change");
                assert!(run.summary.contains("src/ui/test.rs"));
                assert!(!run.summary.contains("skip.txt"));
            }
        }
        assert!(
            timeout(Duration::from_millis(100), rx.recv())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn file_watcher_coalesces_bursts_and_survives_notify_errors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let project = root.to_str().unwrap();
        let (engine, mut rx) = engine(&root.join("support"));
        let rs_bot = engine
            .create(bot(
                project,
                Trigger::FileChange {
                    glob: "src/**/*.rs".into(),
                },
            ))
            .unwrap();
        let doc_bot = engine
            .create(bot(
                project,
                Trigger::FileChange {
                    glob: "docs/*.md".into(),
                },
            ))
            .unwrap();
        let changes = engine.changes.subscribe();
        let inbox = Arc::new(FileInbox::new(&engine, project, root.clone()));
        let errors = Arc::new(Mutex::new(Vec::<String>::new()));
        let errors_sink = errors.clone();
        let report: Report = Arc::new(move |err| errors_sink.lock().unwrap().push(err));
        let emit_modify = |rel: &str| {
            inbox.record(Ok(notify::Event {
                kind: EventKind::Modify(notify::event::ModifyKind::Data(
                    notify::event::DataChange::Content,
                )),
                paths: vec![root.join(rel)],
                attrs: Default::default(),
            }));
        };
        for i in 0..10_000 {
            emit_modify(&format!("node_modules/pkg/file_{i}.js"));
        }
        emit_modify("src/important.rs");
        emit_modify("docs/guide.md");
        inbox.record(Err(notify::Error::generic("transient glitch")));

        let proc_task = tokio::spawn({
            let engine = engine.clone();
            let project = project.to_owned();
            let report = report.clone();
            let inbox = inbox.clone();
            async move { process_files(&engine, &project, &report, inbox, changes).await }
        });
        let first = result(&mut rx).await;
        let second = result(&mut rx).await;
        let seen: BTreeSet<String> = [first.bot_id, second.bot_id].into_iter().collect();
        assert_eq!(
            seen,
            BTreeSet::from([rs_bot.id.clone(), doc_bot.id.clone()])
        );
        assert!(
            errors
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.contains("transient glitch"))
        );
        // The watcher task is still running after the error and delivers a follow-up event.
        emit_modify("src/after_error.rs");
        let after = result(&mut rx).await;
        assert_eq!(after.bot_id, rs_bot.id);
        assert!(after.summary.contains("src/after_error.rs"));
        proc_task.abort();
        let _ = proc_task.await;
    }

    #[tokio::test]
    async fn stale_event_race_skips_quietly_without_reporting_error() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().to_str().unwrap();
        let (engine, mut rx) = engine(&dir.path().join("support"));
        let bot = engine
            .create(bot(project, Trigger::GitPush { branch: Some("main".into()) }))
            .unwrap();
        let errors = Arc::new(Mutex::new(Vec::<String>::new()));
        let errors_sink = errors.clone();
        let report: Report = Arc::new(move |err| errors_sink.lock().unwrap().push(err));
        let event = Arc::new(Event::Pushes {
            project: project.into(),
            branches: vec!["main".into()],
        });
        // Pause, edit, and delete races must not emit an error toast or record a run.
        engine.set_paused(&bot.id, true).unwrap();
        engine.spawn_event_run(&bot.id, event.clone(), &report);
        engine.set_paused(&bot.id, false).unwrap();
        engine
            .update(&bot.id, self::bot(project, Trigger::Manual))
            .unwrap();
        engine.spawn_event_run(&bot.id, event.clone(), &report);
        engine.delete(&bot.id).unwrap();
        engine.spawn_event_run(&bot.id, event, &report);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(errors.lock().unwrap().is_empty());
        assert!(rx.try_recv().is_err());
    }

    fn git(project: &Path, args: &[&str]) {
        let result = Command::new("git")
            .current_dir(project)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", project.join("empty.gitconfig"))
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }

    #[tokio::test]
    async fn local_push_checks_branch_and_ignores_fetch_and_unchanged_refs() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let remote = root.join("remote.git");
        let project = root.join("work");
        fs::create_dir(&project).unwrap();
        let path = project.to_str().unwrap();
        git(root, &["init", "-q", "--bare", "remote.git"]);
        git(&project, &["init", "-q", "-b", "main"]);
        git(
            &project,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        git(&project, &["commit", "--allow-empty", "-qm", "test"]);
        let (engine, mut rx) = engine(&root.join("support"));
        let push = |branch: &str| Trigger::GitPush {
            branch: Some(branch.into()),
        };
        let target = engine.create(bot(path, push("topic/nested"))).unwrap();
        engine.create(bot(path, push("main"))).unwrap();
        let mut refs = None;
        assert!(pushes(path, &mut refs).unwrap().is_none());
        git(
            &project,
            &["push", "-q", "origin", "HEAD:refs/heads/topic/nested"],
        );
        let event = pushes(path, &mut refs).unwrap().unwrap();
        assert!(event.matches(&Bot {
            spec: bot(path, Trigger::GitPush { branch: None }),
            ..target.clone()
        }));
        assert!(engine.fire_event(event, &report()));
        let run = result(&mut rx).await;
        assert_eq!(run.bot_id, target.id);
        assert_eq!(run.trigger, "git-push");
        assert!(run.summary.contains("topic/nested"));
        assert!(pushes(path, &mut refs).unwrap().is_none());
        git(&remote, &["branch", "main", "topic/nested"]);
        git(&project, &["fetch", "-q", "origin"]);
        assert!(pushes(path, &mut refs).unwrap().is_none());
        // A push immediately followed by a fetch that updates the same remote ref is still detected.
        git(&project, &["commit", "--allow-empty", "-qm", "pushed"]);
        git(
            &project,
            &["push", "-q", "origin", "HEAD:refs/heads/topic/nested"],
        );
        git(&project, &["commit", "--allow-empty", "-qm", "fetched"]);
        git(
            &project,
            &[
                "push",
                "-q",
                remote.to_str().unwrap(),
                "HEAD:refs/heads/topic/nested",
            ],
        );
        git(&project, &["fetch", "-q", "origin"]);
        let after_fetch = pushes(path, &mut refs).unwrap().unwrap();
        assert!(after_fetch.matches(&target));
        assert!(pushes(path, &mut refs).unwrap().is_none());
        assert!(
            timeout(Duration::from_millis(100), rx.recv())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn pr_baseline_recovery_and_new_pr_only_for_the_active_project() {
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().to_str().unwrap();
        let (engine, mut rx) = engine(tmp.path());
        engine.create(bot(project, Trigger::Manual)).unwrap();
        let target = engine
            .create(BotSpec {
                paused: true,
                ..bot(project, Trigger::GitPr)
            })
            .unwrap();
        assert!(sources(&engine.list()).is_empty());
        engine.set_paused(&target.id, false).unwrap();
        assert_eq!(
            sources(&engine.list()),
            BTreeSet::from([Source::Pulls(project.into())])
        );
        engine
            .create(bot(
                tmp.path().join("other").to_str().unwrap(),
                Trigger::GitPr,
            ))
            .unwrap();
        let mut prs = None;
        assert!(
            new_pulls(project, &mut prs, r#"[{"number":31}]"#)
                .unwrap()
                .is_none()
        );
        assert!(new_pulls(project, &mut prs, "unavailable").is_err());
        let next = r#"[{"number":32},{"number":31}]"#;
        assert!(engine.fire_event(
            new_pulls(project, &mut prs, next).unwrap().unwrap(),
            &report()
        ));
        let run = result(&mut rx).await;
        assert_eq!(run.bot_id, target.id);
        assert_eq!(run.trigger, "git-pr");
        assert!(run.summary.contains("[32]"));
        assert!(new_pulls(project, &mut prs, next).unwrap().is_none());
        assert!(new_pulls(project, &mut prs, "[]").unwrap().is_none());
        assert!(
            timeout(Duration::from_millis(100), rx.recv())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn loopback_only_authenticated_webhook_is_scoped_and_respects_the_daily_limit() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpStream;
        async fn post(url: &str, path: &str, token: &str, method: &str) -> String {
            let url = url::Url::parse(url).unwrap();
            assert_eq!(url.host_str(), Some("127.0.0.1"));
            let mut socket =
                TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, url.port().unwrap()))
                    .await
                    .unwrap();
            socket.write_all(format!("{method} {path} HTTP/1.1\r\nAuthorization: Bearer {token}\r\nContent-Length: 6\r\n\r\nignore").as_bytes()).await.unwrap();
            let mut reply = String::new();
            socket.read_to_string(&mut reply).await.unwrap();
            reply.split_whitespace().nth(1).unwrap().to_string()
        }
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().to_str().unwrap();
        let (e, mut rx) = engine(tmp.path());
        let spec = bot(
            project,
            Trigger::Webhook {
                path: "test/run".into(),
            },
        );
        let a = e
            .create(BotSpec {
                daily_limit: Some(1),
                ..spec.clone()
            })
            .unwrap();
        let b = e.create(spec).unwrap();
        let engine = e.clone();
        let task = tokio::spawn(async move { webhook::serve(&engine, &report()).await });
        let info = timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(info) = e.webhook(&a.id) {
                    break info;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(info.url.ends_with("/test/run"));
        assert_ne!(info.secret, e.webhook(&b.id).unwrap().secret);
        assert!(
            !serde_json::to_string(&e.list())
                .unwrap()
                .contains(&info.secret)
        );
        assert_eq!(post(&info.url, "/test/run", "wrong", "POST").await, "401");
        assert_eq!(
            post(&info.url, "/test/run", &info.secret, "GET").await,
            "405"
        );
        assert_eq!(post(&info.url, "/wrong", &info.secret, "POST").await, "404");
        for expected in [RunStatus::Ok, RunStatus::Skipped] {
            assert_eq!(
                post(&info.url, "/test/run", &info.secret, "POST").await,
                "202"
            );
            let run = result(&mut rx).await;
            assert_eq!(run.bot_id, a.id);
            assert_eq!(run.trigger, "webhook");
            assert_eq!(run.status, expected);
            assert!(!run.summary.contains("ignore") && !run.summary.contains(&info.secret));
        }
        e.set_paused(&a.id, true).unwrap();
        assert_eq!(
            post(&info.url, "/test/run", &info.secret, "POST").await,
            "404"
        );
        e.delete(&a.id).unwrap();
        assert_eq!(
            post(&info.url, "/test/run", &info.secret, "POST").await,
            "401"
        );
        assert!(e.runs(&b.id).is_empty());
        task.abort();
        let _ = task.await;
    }

    #[tokio::test]
    async fn webhook_falls_back_from_occupied_port_persists_and_times_out_idle_clients() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::{TcpListener, TcpStream};
        let occupied = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let occupied_port = occupied.local_addr().unwrap().port();
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().to_str().unwrap();
        let (e, mut rx) = engine(tmp.path());
        let a = e
            .create(bot(
                project,
                Trigger::Webhook {
                    path: "fallback/run".into(),
                },
            ))
            .unwrap();
        e.with_store(|s| {
            s.webhook_port = occupied_port;
            Ok(())
        })
        .unwrap();
        let serve_engine = e.clone();
        let task = tokio::spawn(async move { webhook::serve(&serve_engine, &report()).await });
        let info = timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(info) = e.webhook(&a.id) {
                    break info;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let parsed = url::Url::parse(&info.url).unwrap();
        let new_port = parsed.port().unwrap();
        assert_ne!(new_port, occupied_port);
        assert_eq!(e.webhook_url(&a.id), Some(info.url.clone()));
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(tmp.path().join("automations.json")).unwrap())
                .unwrap();
        assert_eq!(saved["webhook_port"].as_u64(), Some(new_port as u64));

        // Idle connection times out quickly (408) instead of blocking slots for 5 seconds.
        let mut idle = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, new_port))
            .await
            .unwrap();
        let mut idle_reply = String::new();
        timeout(Duration::from_secs(3), idle.read_to_string(&mut idle_reply))
            .await
            .unwrap()
            .unwrap();
        assert!(idle_reply.contains("408"));

        let mut socket = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, new_port))
            .await
            .unwrap();
        socket
            .write_all(
                format!(
                    "POST /fallback/run HTTP/1.1\r\nAuthorization: Bearer {}\r\nContent-Length: 0\r\n\r\n",
                    info.secret
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut reply = String::new();
        socket.read_to_string(&mut reply).await.unwrap();
        assert!(reply.contains("202"));
        let run = result(&mut rx).await;
        assert_eq!(run.bot_id, a.id);
        task.abort();
        let _ = task.await;
        drop(occupied);
    }
}
