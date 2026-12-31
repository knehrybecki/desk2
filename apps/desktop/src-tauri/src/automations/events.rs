//! What Desk itself watches for the bots: one live source per (kind, place), reconciled when a bot changes. A source only
//! compares and hands over names and numbers (`wakes.rs` decides when the bot runs), and keeps on the disk what it has
//! seen, so a restart loses nothing. It never blocks the UI or the schedules.
use super::folder::{self, Folder};
use super::wakes::{Happening, Hold, What};
use super::{Automations, Bot, CommandOutput, Trigger, now_ms, resolve_executable, run_command_with_timeout, save_private, webhook};
use glob::{MatchOptions, Pattern};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const PUSH_INTERVAL: Duration = Duration::from_secs(5);
const PR_INTERVAL: Duration = Duration::from_secs(120);
pub(super) type Report = Arc<dyn Fn(String) + Send + Sync>;

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
enum Source {
    /// Each bot has its own picture of a folder.
    Files { bot: String, folder: Folder },
    Pushes(String),
    Pulls(String),
    Webhooks,
}

impl Source {
    /// Where the source keeps what it has seen.
    fn file(&self, engine: &Automations) -> Option<PathBuf> {
        let name = match self {
            Self::Files { bot, folder } => format!("files\n{bot}\n{}\n{}\n{}", folder.folder.display(), folder.glob, folder.added),
            Self::Pushes(project) => format!("pushes\n{project}"),
            Self::Pulls(project) => format!("pulls\n{project}"),
            Self::Webhooks => return None,
        };
        let hash: String = Sha256::digest(name).iter().take(16).map(|b| format!("{b:02x}")).collect();
        Some(engine.path.with_file_name("automations").join("events").join(format!("{hash}.json")))
    }
}

fn sources_of(bot: &Bot) -> impl Iterator<Item = Source> + '_ {
    let s = &bot.spec;
    let here = s.host.is_empty() || s.host == "local";
    let project = Some(&s.project_path).filter(|p| !p.is_empty());
    s.triggers.iter().filter(move |_| here).filter_map(move |trigger| match trigger {
        Trigger::Webhook { .. } => Some(Source::Webhooks),
        Trigger::FileChange { .. } => folder::of(trigger, &s.project_path).map(|folder| Source::Files { bot: bot.id.clone(), folder }),
        Trigger::GitPush { .. } => project.cloned().map(Source::Pushes),
        Trigger::GitPr => project.cloned().map(Source::Pulls),
        Trigger::Schedule { .. } | Trigger::Manual => None,
    })
}

/// The sources of a bot, as its troubles name them.
pub(super) fn places(bot: &Bot) -> BTreeSet<String> {
    sources_of(bot).map(|source| match source {
        Source::Files { folder, .. } => folder::place(&folder.folder),
        Source::Pushes(_) => "git".into(),
        Source::Pulls(_) => "github".into(),
        Source::Webhooks => "webhook".into(),
    }).collect()
}

/// Can anything that happens wake this bot?
pub(super) fn listens(bot: &Bot) -> bool {
    sources_of(bot).next().is_some()
}

fn sources(bots: &[Bot]) -> BTreeSet<Source> {
    bots.iter().filter(|b| !b.spec.paused).flat_map(sources_of).collect()
}

/// Without a source its picture is worth nothing: a bot that is switched on again begins with what is there then.
fn forget(engine: &Automations, needed: &BTreeSet<Source>) {
    // Bots that could not be read are not bots that are gone.
    if engine.init_error().is_some() {
        return;
    }
    let keep: BTreeSet<PathBuf> = needed.iter().filter_map(|s| s.file(engine)).collect();
    let Ok(files) = std::fs::read_dir(engine.path.with_file_name("automations").join("events")) else { return };
    for path in files.flatten().map(|f| f.path()) {
        if path.extension().is_some_and(|e| e == "json") && !keep.contains(&path) {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub(super) fn start(engine: &Arc<Automations>, report: Report) {
    let engine = engine.clone();
    let mut changes = engine.changes.subscribe();
    tauri::async_runtime::spawn(async move {
        let mut tasks = BTreeMap::<Source, tokio::task::JoinHandle<()>>::new();
        let mut before = None;
        loop {
            let needed = sources(&engine.list());
            if before.as_ref() != Some(&needed) {
                tasks.retain(|key, task| {
                    if needed.contains(key) {
                        return true;
                    }
                    task.abort();
                    false
                });
                forget(&engine, &needed);
                for source in &needed {
                    tasks.entry(source.clone()).or_insert_with(|| tokio::spawn(follow(engine.clone(), source.clone(), report.clone())));
                }
                before = Some(needed);
            }
            if changes.changed().await.is_err() {
                break;
            }
        }
    });
}

async fn follow(engine: Arc<Automations>, source: Source, report: Report) {
    let seen_at = source.file(&engine).unwrap_or_default();
    match source {
        Source::Files { bot, folder } => folder::watch(engine, bot, folder, seen_at, report).await,
        Source::Pushes(project) => poll(engine, project, PUSH_INTERVAL, "git", pushes, rollback_pushes, seen_at, report).await,
        Source::Pulls(project) => poll(engine, project, PR_INTERVAL, "github", pulls, rollback_pulls, seen_at, report).await,
        Source::Webhooks => loop {
            if let Err(e) = webhook::serve(&engine, &report).await {
                report(e);
            }
            tokio::time::sleep(Duration::from_secs(30)).await;
        },
    }
}

/// A source that cannot be read is asked less and less often, at least once an hour.
pub(super) fn pause_after(failed: u32) -> Duration {
    Duration::from_secs((60 << failed.saturating_sub(1).min(6)).min(3600))
}

pub(super) enum Event {
    /// Branches, each with the commit it was pushed to.
    Pushes { project: String, branches: Vec<(String, String)> },
    Pulls { project: String, numbers: Vec<u64> },
    Webhook { id: String, path: String, call: String },
}

impl Event {
    /// What of it is for this bot. Only names and numbers: never forward a request body, credentials, PR titles or other
    /// externally supplied text.
    fn of(&self, bot: &Bot) -> Vec<Happening> {
        let s = &bot.spec;
        if s.paused || (!s.host.is_empty() && s.host != "local") {
            return vec![];
        }
        match self {
            Self::Pushes { project, branches } if project == &s.project_path => branches
                .iter()
                .filter(|(name, _)| s.triggers.iter().any(|t| matches!(t, Trigger::GitPush { branch } if branch.as_ref().is_none_or(|b| b == name))))
                .map(|(name, oid)| Happening::new(format!("push|{name}|{oid}"), What::Push, name.clone()))
                .collect(),
            Self::Pulls { project, numbers } if project == &s.project_path && s.triggers.contains(&Trigger::GitPr) => {
                numbers.iter().map(|n| Happening::new(format!("pull|{project}|{n}"), What::Pull, n.to_string())).collect()
            }
            Self::Webhook { id, path, call } if id == &bot.id => s
                .triggers
                .iter()
                .filter(|t| matches!(t, Trigger::Webhook { path: own } if webhook::route(own).as_ref() == Ok(path)))
                .map(|_| Happening::new(call.clone(), What::Call, path.clone()))
                .take(1)
                .collect(),
            _ => vec![],
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Fired {
    pub matched: bool,
    pub refused: BTreeSet<String>,
    /// The night holds it until then.
    pub night_until: Option<i64>,
}

impl Automations {
    pub(super) fn fire_event(&self, event: &Event) -> Result<Fired, String> {
        let mut fired = Fired::default();
        for bot in self.list() {
            let new = event.of(&bot);
            if new.is_empty() {
                continue;
            }
            match self.happened(&bot.id, new, now_ms()) {
                Ok(refused) => {
                    fired.matched = true;
                    fired.refused.extend(refused);
                    fired.night_until = self.wake_view(&bot).filter(|v| v.hold == Hold::Night).and_then(|v| v.until_ms);
                }
                // Deleted just now.
                Err(e) if e == "no such bot" => {}
                Err(e) => return Err(e),
            }
        }
        Ok(fired)
    }

    /// Every source looks now, also one that waits after an error.
    pub fn look_again(&self) {
        self.looks.send_replace(());
    }
}

pub(super) fn pattern(glob: &str) -> Result<Pattern, String> {
    let glob = glob.replace('\\', "/");
    if glob.is_empty()
        || glob.contains(':')
        || glob.split('/').any(|p| matches!(p, ".." | "." | ""))
    {
        return Err(tr!(
            "Podaj wzorzec względem folderu.",
            "Use a glob relative to the folder."
        )
        .into());
    }
    Pattern::new(&glob).map_err(|e| format!("Glob: {e}"))
}

pub(super) fn matches_path(pattern: &Pattern, path: &str) -> bool {
    pattern.matches_with(
        path,
        MatchOptions {
            case_sensitive: cfg!(target_os = "linux"),
            require_literal_separator: true,
            require_literal_leading_dot: false,
        },
    )
}

type PollResult = Result<Option<Event>, String>;

fn poll_once<T: Clone + PartialEq + serde::Serialize>(
    engine: &Automations,
    project: &str,
    before: &Option<T>,
    check: impl FnOnce(&str, &mut Option<T>) -> PollResult,
    rollback: impl FnOnce(&Option<T>, &mut Option<T>, &Event, &BTreeSet<String>),
    seen_at: &Path,
) -> Result<Option<T>, String> {
    let mut next = before.clone();
    // First to the bots and then to the picture: what falls between the two comes again and is known by its key.
    if let Some(event) = check(project, &mut next)? {
        let fired = engine.fire_event(&event)?;
        if !fired.refused.is_empty() {
            rollback(before, &mut next, &event, &fired.refused);
        }
    }
    if next != *before {
        save_private(seen_at, serde_json::to_string(&next).map_err(|e| e.to_string())?.as_bytes())?;
    }
    Ok(next)
}

async fn poll<T: Clone + PartialEq + serde::Serialize + serde::de::DeserializeOwned + Send + 'static>(
    engine: Arc<Automations>,
    project: String,
    interval: Duration,
    kind: &'static str,
    check: fn(&str, &mut Option<T>) -> PollResult,
    rollback: fn(&Option<T>, &mut Option<T>, &Event, &BTreeSet<String>),
    seen_at: PathBuf,
    report: Report,
) {
    let mut previous: Option<T> = std::fs::read(&seen_at).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let mut asked = engine.looks.subscribe();
    let mut failed = 0;
    loop {
        let (at, dir, file, before) = (engine.clone(), project.clone(), seen_at.clone(), previous.clone());
        let looked = tokio::task::spawn_blocking(move || poll_once(&at, &dir, &before, check, rollback, &file))
            .await;
        let bots: Vec<String> = engine.list().iter()
            .filter(|b| !b.spec.paused && sources_of(b).any(|s| matches!((&s, kind), (Source::Pushes(p), "git") | (Source::Pulls(p), "github") if *p == project)))
            .map(|b| b.id.clone())
            .collect();
        let wait = match looked {
            Ok(Ok(next)) => {
                (previous, failed) = (next, 0);
                engine.looked(&bots, kind, now_ms());
                interval
            }
            Ok(Err(e)) => {
                if failed == 0 {
                    eprintln!("automations: {project}: {e}");
                }
                failed += 1;
                engine.trouble(&bots, kind, &e, now_ms());
                pause_after(failed)
            }
            Err(e) => return report(e.to_string()),
        };
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            changed = asked.changed() => if changed.is_err() { return },
        }
    }
}

fn output(project: &str, program: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = crate::background::command(resolve_executable(program));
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
                branches.push((branch.to_owned(), oid.clone()));
            }
        }
    }
    *previous = Some(next);
    Ok((!branches.is_empty()).then(|| Event::Pushes {
        project: project.into(),
        branches,
    }))
}

fn rollback_pushes(
    before: &Option<BTreeMap<String, String>>,
    next: &mut Option<BTreeMap<String, String>>,
    _event: &Event,
    refused: &BTreeSet<String>,
) {
    let Some(next_refs) = next.as_mut() else { return };
    let revert: Vec<String> = next_refs
        .iter()
        .filter_map(|(refname, oid)| {
            let (_, branch) = refname.strip_prefix("refs/remotes/")?.split_once('/')?;
            refused
                .contains(&format!("push|{branch}|{oid}"))
                .then(|| refname.clone())
        })
        .collect();
    for refname in revert {
        match before.as_ref().and_then(|old| old.get(&refname)) {
            Some(old_oid) => {
                next_refs.insert(refname, old_oid.clone());
            }
            None => {
                next_refs.remove(&refname);
            }
        }
    }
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

fn rollback_pulls(
    before: &Option<BTreeSet<u64>>,
    next: &mut Option<BTreeSet<u64>>,
    event: &Event,
    refused: &BTreeSet<String>,
) {
    let Event::Pulls { project, numbers } = event else { return };
    let Some(next_prs) = next.as_mut() else { return };
    for n in numbers {
        if refused.contains(&format!("pull|{project}|{n}"))
            && !before.as_ref().is_some_and(|old| old.contains(n))
        {
            next_prs.remove(n);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automations::{BotRunner, BotSpec, Run, RunRequest, RunStatus, full_prompt, wakes};
    use std::fs;
    use std::path::Path;
    use tokio::sync::mpsc;
    use tokio::time::timeout;

    struct Echo;
    impl BotRunner for Echo {
        fn run(&self, req: &RunRequest) -> Result<String, String> {
            Ok(full_prompt(req))
        }
    }

    fn engine(dir: &Path) -> (Arc<Automations>, mpsc::UnboundedReceiver<Run>) {
        engine_with(dir, Arc::new(|| None))
    }

    fn engine_with(dir: &Path, night: wakes::Night) -> (Arc<Automations>, mpsc::UnboundedReceiver<Run>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let mut engine = Automations::new(
            dir,
            Arc::new(Echo),
            Arc::new(move |r, _| {
                if r.status != RunStatus::Running {
                    let _ = tx.send(r.clone());
                }
            }),
        );
        engine.merge_ms = 0;
        let engine = Arc::new(engine);
        wakes::start(&engine, night, report());
        (engine, rx)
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

    /// Waits for a state of the engine, never for a time.
    async fn until(what: &str, is: impl Fn() -> bool) {
        timeout(Duration::from_secs(20), async {
            while !is() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("never: {what}"));
    }

    fn checks(engine: &Automations, bot: &Bot) -> u32 {
        engine.wake_view(bot).unwrap().checks
    }

    #[tokio::test]
    async fn a_new_file_wakes_only_its_bot_also_when_it_came_while_desk_was_closed() {
        let dir = tempfile::tempdir().unwrap();
        let (support, invoices) = (dir.path().join("support"), dir.path().join("invoices"));
        fs::create_dir_all(invoices.join("2026")).unwrap();
        fs::write(invoices.join("before.pdf"), "1").unwrap();
        let pdf = |folder: &Path| Trigger::FileChange {
            glob: "**/*.pdf".into(), folder: folder.to_str().unwrap().into(), added: true, task: "List the sums".into(),
        };
        let (e, mut rx) = engine(&support);
        start(&e, report());
        let target = e.create(bot("", pdf(&invoices))).unwrap();
        let other = e.create(bot("", pdf(&support))).unwrap();
        until("a first look", || checks(&e, &target) > 0 && checks(&e, &other) > 0).await;
        fs::write(invoices.join("skip.txt"), "1").unwrap();
        fs::write(invoices.join("2026/new.pdf"), "1").unwrap();
        let run = result(&mut rx).await;
        assert_eq!((run.bot_id.as_str(), run.trigger.as_str()), (target.id.as_str(), "file-change"));
        assert!(run.summary.contains("2026/new.pdf") && run.summary.contains("List the sums"), "{}", run.summary);
        assert!(!run.summary.contains("skip.txt") && !run.summary.contains("before.pdf"));

        // Desk is closed, a file comes, Desk starts again.
        until("the picture is kept", || fs::read_dir(support.join("automations/events")).is_ok_and(|files| {
            files.flatten().any(|f| fs::read_to_string(f.path()).is_ok_and(|text| text.contains("new.pdf")))
        })).await;
        let closed = tempfile::tempdir().unwrap();
        fs::create_dir_all(closed.path().join("automations/events")).unwrap();
        fs::copy(support.join("automations.json"), closed.path().join("automations.json")).unwrap();
        for f in fs::read_dir(support.join("automations/events")).unwrap().flatten() {
            fs::copy(f.path(), closed.path().join("automations/events").join(f.file_name())).unwrap();
        }
        e.set_paused(&target.id, true).unwrap();
        fs::write(invoices.join("night.pdf"), "1").unwrap();
        let (again, mut rx) = self::engine(closed.path());
        start(&again, report());
        let run = result(&mut rx).await;
        let names: Vec<_> = run.woke.unwrap().by.into_iter().map(|h| h.name).collect();
        assert_eq!(names, ["night.pdf"], "neither what was known nor what the bot has had");

        // A pause forgets the picture: what came meanwhile is no news.
        until("the picture is gone", || fs::read_dir(support.join("automations/events")).unwrap().count() == 1).await;
        let looks = checks(&e, &target);
        e.set_paused(&target.id, false).unwrap();
        until("a look after the pause", || checks(&e, &target) > looks).await;
        assert_eq!(e.wake_view(&target).unwrap().waiting, 0);

        // The folder goes away: the bot sleeps, and "check again" finds it when it is back.
        fs::rename(&invoices, dir.path().join("away")).unwrap();
        e.look_again();
        until("a trouble", || e.wake_view(&target).unwrap().trouble.is_some()).await;
        fs::rename(dir.path().join("away"), &invoices).unwrap();
        e.look_again();
        until("no trouble", || e.wake_view(&target).unwrap().trouble.is_none()).await;
        assert_eq!(e.wake_view(&target).unwrap().waiting, 0, "nothing in it is new");
    }

    fn git(project: &Path, args: &[&str]) {
        let result = crate::background::command("git")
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
        let any = Bot { spec: bot(path, Trigger::GitPush { branch: None }), ..target.clone() };
        assert_eq!(event.of(&any).len(), 1);
        assert!(engine.fire_event(&event).unwrap().matched);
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
        assert_eq!(after_fetch.of(&target).len(), 1);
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
        assert!(engine.fire_event(&new_pulls(project, &mut prs, next).unwrap().unwrap()).unwrap().matched);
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
        // The second one is over the limit: it waits, and that is said once.
        for (expected, trigger) in [(RunStatus::Ok, "webhook"), (RunStatus::Skipped, "event")] {
            assert_eq!(
                post(&info.url, "/test/run", &info.secret, "POST").await,
                "202"
            );
            let run = result(&mut rx).await;
            assert_eq!(run.bot_id, a.id);
            assert_eq!(run.trigger, trigger);
            assert_eq!(run.status, expected);
            assert!(!run.summary.contains("ignore") && !run.summary.contains(&info.secret));
        }
        assert_eq!((e.runs(&a.id).len(), e.wake_view(&a).unwrap().waiting), (1, 1));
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
        let night = Arc::new(std::sync::Mutex::new(None));
        let clock = night.clone();
        let (e, mut rx) = engine_with(tmp.path(), Arc::new(move || *clock.lock().unwrap()));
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
        assert!(reply.contains("202") && reply.ends_with("Content-Length: 0\r\n\r\n"), "{reply}");
        let run = result(&mut rx).await;
        assert_eq!(run.bot_id, a.id);

        // At night the call is taken, waits, and the caller hears until when.
        let morning = now_ms() + 3_600_000;
        *night.lock().unwrap() = Some(morning);
        *e.night.lock().unwrap() = Some(morning);
        let port = url::Url::parse(&info.url).unwrap().port().unwrap();
        let mut socket = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await.unwrap();
        let call = format!("POST /fallback/run HTTP/1.1\r\nAuthorization: Bearer {}\r\n\r\n", info.secret);
        socket.write_all(call.as_bytes()).await.unwrap();
        let mut reply = String::new();
        socket.read_to_string(&mut reply).await.unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("HTTP/1.1 202 ") && head.contains(&format!("Content-Length: {}", body.len())), "{reply}");
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        let until = chrono::DateTime::parse_from_rfc3339(body["until"].as_str().unwrap()).unwrap();
        assert_eq!((body["status"].as_str(), until.timestamp()), (Some("waiting"), morning / 1000));
        assert!(body["message"].as_str().unwrap().contains(&until.format("%H:%M").to_string()));
        assert_eq!((e.runs(&a.id).len(), e.wake_view(&a).unwrap().waiting), (1, 1));
        task.abort();
        let _ = task.await;
        drop(occupied);
    }

    #[tokio::test]
    async fn full_queue_webhook_returns_503_with_retry_after() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpStream;
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().to_str().unwrap();
        let (e, mut rx) = engine(tmp.path());
        let a = e
            .create(BotSpec {
                daily_limit: Some(1),
                ..bot(project, Trigger::Webhook { path: "busy/hook".into() })
            })
            .unwrap();
        // Use up the daily limit so queued webhooks wait instead of immediately draining.
        e.run_blocking(&a.id, "manual", false).unwrap();
        let _ = result(&mut rx).await;
        let fill: Vec<_> = (0..2_000)
            .map(|i| Happening::new(format!("call-pre-{i}"), What::Call, "/busy/hook".into()))
            .collect();
        assert!(e.happened(&a.id, fill, now_ms()).unwrap().is_empty());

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
        let port = url::Url::parse(&info.url).unwrap().port().unwrap();
        let post_raw = || async {
            let mut socket = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await.unwrap();
            socket
                .write_all(
                    format!(
                        "POST /busy/hook HTTP/1.1\r\nAuthorization: Bearer {}\r\nContent-Length: 0\r\n\r\n",
                        info.secret
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            let mut reply = String::new();
            socket.read_to_string(&mut reply).await.unwrap();
            reply
        };

        let first = post_raw().await;
        assert!(first.starts_with("HTTP/1.1 503 "), "expected 503 when queue is full, got: {first}");
        assert!(first.to_ascii_lowercase().contains("\r\nretry-after:"), "expected Retry-After header, got: {first}");
        // The notice of the used up daily limit comes on its own time, before this one or after it.
        let mut notice = result(&mut rx).await;
        if notice.id.starts_with("wake-limit-") {
            notice = result(&mut rx).await;
        }
        assert!(notice.id.starts_with("wake-full-"), "expected one wake-full notice, got: {notice:?}");

        let second = post_raw().await;
        assert!(second.starts_with("HTTP/1.1 503 "), "expected 503 on retry while full, got: {second}");
        while let Ok(Some(more)) = timeout(Duration::from_millis(150), rx.recv()).await {
            assert!(!more.id.starts_with("wake-full-"), "must not send a second notice on every attempt: {more:?}");
        }

        // Once room frees up, the retried webhook succeeds with 202.
        e.wake_now(&a.id, None).unwrap();
        let _ = result(&mut rx).await;
        let retried = post_raw().await;
        assert!(retried.starts_with("HTTP/1.1 202 "), "expected 202 after room freed, got: {retried}");

        task.abort();
        let _ = task.await;
    }

    #[tokio::test]
    async fn full_queue_git_push_keeps_refused_and_does_not_repeat_accepted() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let remote = root.join("remote.git");
        let project = root.join("work");
        fs::create_dir(&project).unwrap();
        let path = project.to_str().unwrap();
        git(root, &["init", "-q", "--bare", "remote.git"]);
        git(&project, &["init", "-q", "-b", "main"]);
        git(&project, &["remote", "add", "origin", remote.to_str().unwrap()]);
        git(&project, &["commit", "--allow-empty", "-qm", "init"]);
        git(&project, &["push", "-q", "origin", "HEAD:refs/heads/main"]);

        let (e, mut rx) = engine(&root.join("support"));
        let target = e
            .create(BotSpec {
                daily_limit: Some(1),
                ..bot(path, Trigger::GitPush { branch: None })
            })
            .unwrap();
        e.run_blocking(&target.id, "manual", false).unwrap();
        let _ = result(&mut rx).await;

        let seen_at = root.join("pushes.json");
        let mut prev: Option<BTreeMap<String, String>> = None;
        prev = poll_once(&e, path, &prev, pushes, rollback_pushes, &seen_at).unwrap();
        assert!(prev.as_ref().unwrap().contains_key("refs/remotes/origin/main"));

        // Leave room for exactly 1 push.
        let fill: Vec<_> = (0..1_999)
            .map(|i| Happening::new(format!("push|pre|{i}"), What::Push, "pre".into()))
            .collect();
        assert!(e.happened(&target.id, fill, now_ms()).unwrap().is_empty());
        let _ = timeout(Duration::from_millis(200), rx.recv()).await;

        // Push two branches: `alpha` fits, `beta` does not.
        git(&project, &["commit", "--allow-empty", "-qm", "alpha"]);
        git(&project, &["push", "-q", "origin", "HEAD:refs/heads/alpha"]);
        git(&project, &["commit", "--allow-empty", "-qm", "beta"]);
        git(&project, &["push", "-q", "origin", "HEAD:refs/heads/beta"]);

        prev = poll_once(&e, path, &prev, pushes, rollback_pushes, &seen_at).unwrap();
        let saved: BTreeMap<String, String> = serde_json::from_str(&fs::read_to_string(&seen_at).unwrap()).unwrap();
        assert!(saved.contains_key("refs/remotes/origin/alpha"), "accepted branch must advance");
        assert!(!saved.contains_key("refs/remotes/origin/beta"), "refused branch must stay rolled back");
        assert_eq!(e.wake_view(&target).unwrap().waiting, 2_000);
        // The notice of the used up daily limit comes on its own time, before this one or after it.
        let mut notice = result(&mut rx).await;
        if notice.id.starts_with("wake-limit-") {
            notice = result(&mut rx).await;
        }
        assert!(notice.id.starts_with("wake-full-"), "expected one wake-full notice, got: {notice:?}");

        // Polling again while full must not lose `beta` and must not repeat the notice.
        prev = poll_once(&e, path, &prev, pushes, rollback_pushes, &seen_at).unwrap();
        assert!(!prev.as_ref().unwrap().contains_key("refs/remotes/origin/beta"));
        while let Ok(Some(more)) = timeout(Duration::from_millis(150), rx.recv()).await {
            assert!(!more.id.starts_with("wake-full-"), "must not repeat the notice: {more:?}");
        }

        // Free room: next poll queues `beta`, does not repeat `alpha`, and advances `beta`.
        e.wake_now(&target.id, None).unwrap();
        let _ = result(&mut rx).await;
        let waiting_before = e.wake_view(&target).unwrap().waiting;
        prev = poll_once(&e, path, &prev, pushes, rollback_pushes, &seen_at).unwrap();
        assert!(prev.as_ref().unwrap().contains_key("refs/remotes/origin/beta"));
        assert_eq!(e.wake_view(&target).unwrap().waiting, waiting_before + 1, "only beta should arrive");
    }

    #[tokio::test]
    async fn full_queue_pr_keeps_refused_and_does_not_repeat_accepted() {
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().to_str().unwrap();
        let (e, mut rx) = engine(tmp.path());
        let target = e
            .create(BotSpec {
                daily_limit: Some(1),
                ..bot(project, Trigger::GitPr)
            })
            .unwrap();
        e.run_blocking(&target.id, "manual", false).unwrap();
        let _ = result(&mut rx).await;

        let seen_at = tmp.path().join("pulls.json");
        let mut prev: Option<BTreeSet<u64>> = None;
        prev = poll_once(&e, project, &prev, |p, s| new_pulls(p, s, r#"[{"number":31}]"#), rollback_pulls, &seen_at).unwrap();
        assert_eq!(prev, Some(BTreeSet::from([31])));

        // Leave room for exactly 1 PR.
        let fill: Vec<_> = (1_000..2_999)
            .map(|i| Happening::new(format!("pull|{project}|{i}"), What::Pull, i.to_string()))
            .collect();
        assert!(e.happened(&target.id, fill, now_ms()).unwrap().is_empty());
        let _ = timeout(Duration::from_millis(200), rx.recv()).await;

        let next_json = r#"[{"number":31},{"number":32},{"number":33}]"#;
        prev = poll_once(&e, project, &prev, |p, s| new_pulls(p, s, next_json), rollback_pulls, &seen_at).unwrap();
        assert_eq!(prev, Some(BTreeSet::from([31, 32])), "PR 32 accepted, PR 33 rolled back");
        let saved: BTreeSet<u64> = serde_json::from_str(&fs::read_to_string(&seen_at).unwrap()).unwrap();
        assert_eq!(saved, BTreeSet::from([31, 32]));
        // The notice of the used up daily limit comes on its own time, before this one or after it.
        let mut notice = result(&mut rx).await;
        if notice.id.starts_with("wake-limit-") {
            notice = result(&mut rx).await;
        }
        assert!(notice.id.starts_with("wake-full-"), "expected one wake-full notice, got: {notice:?}");

        // Polling again while full keeps PR 33 rolled back and does not repeat the notice.
        prev = poll_once(&e, project, &prev, |p, s| new_pulls(p, s, next_json), rollback_pulls, &seen_at).unwrap();
        assert_eq!(prev, Some(BTreeSet::from([31, 32])));
        while let Ok(Some(more)) = timeout(Duration::from_millis(150), rx.recv()).await {
            assert!(!more.id.starts_with("wake-full-"), "must not repeat the notice: {more:?}");
        }

        // Free room: next poll queues only PR 33, never PR 32 again.
        e.wake_now(&target.id, None).unwrap();
        let _ = result(&mut rx).await;
        let waiting_before = e.wake_view(&target).unwrap().waiting;
        prev = poll_once(&e, project, &prev, |p, s| new_pulls(p, s, next_json), rollback_pulls, &seen_at).unwrap();
        assert_eq!(prev, Some(BTreeSet::from([31, 32, 33])));
        assert_eq!(e.wake_view(&target).unwrap().waiting, waiting_before + 1);
    }
}
