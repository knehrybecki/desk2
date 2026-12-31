//! The real sessions, git, `gh` and lists behind `watch.rs`. Nothing here ever shows an error: without a network, `gh`
//! or a login there is only no report.
use super::report::{self, Report};
use super::watch::{Host, Matter, Place, Session, State};
use crate::inbox::{self, Entry};
use crate::layout::Place as Where;
use crate::owner_events::{self, What, Word};
use crate::remote::RemoteSession;
use crate::{App, chat, discovery, evening, flow, lock, phone_host, remote, routing_runtime, within};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

const GIT: Duration = Duration::from_secs(10);
const GH: Duration = Duration::from_secs(40);

pub(super) struct Desk {
    pub app: AppHandle,
}

fn git(folder: &Path, args: &[&str]) -> Option<String> {
    let mut command = crate::background::command("git");
    command.args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"]).arg(folder).args(args).env("GIT_TERMINAL_PROMPT", "0");
    let out = within::output(&mut command, GIT).ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// What `gh` printed, and whether it is content with it.
fn gh(folder: &Path, args: &[&str]) -> Option<(bool, Vec<u8>)> {
    let mut command = crate::background::command("gh");
    command.arg("api").args(["--hostname", "github.com"]).args(args).current_dir(folder).env("GH_PROMPT_DISABLED", "1").env("GIT_TERMINAL_PROMPT", "0");
    let out = within::output(&mut command, GH).ok()?;
    Some((out.status.success(), out.stdout))
}

/// "owner/name" of an address on github.com.
fn on_github(url: &str) -> Option<String> {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, rest)| rest);
    let at = rest.find("github.com")?;
    // Only a name of a user may stand before it.
    if at > 0 && !rest[..at].ends_with('@') || rest[..at].contains('/') {
        return None;
    }
    let path = rest[at + "github.com".len()..].strip_prefix([':', '/'])?.trim_end_matches('/');
    let (owner, name) = path.strip_suffix(".git").unwrap_or(path).split_once('/')?;
    let plain = |s: &str| !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    (plain(owner) && plain(name)).then(|| format!("{owner}/{name}"))
}

/// The branch of a folder as it is here and as it was last pushed. None: it was never pushed to GitHub.
fn place(folder: &Path, project: String, branch: String) -> Option<Place> {
    let head = git(folder, &["rev-parse", "--verify", "-q", "HEAD"])?.trim().to_string();
    let refs = git(folder, &["for-each-ref", "--format=%(refname) %(objectname)", &format!("refs/remotes/*/{branch}")])?;
    let settings = git(folder, &["config", "--get-regexp", r"^(remote\..*\.url|user\.email)$"])?;
    let setting = |name: &str| settings.lines().filter_map(|l| l.split_once(' ')).filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.to_string()).next_back();
    let pushed: Vec<(String, String, &str)> = refs.lines().filter_map(|l| {
        let (name, sha) = l.split_once(' ')?;
        let remote = name.strip_prefix("refs/remotes/")?.strip_suffix(&format!("/{branch}"))?;
        Some((on_github(&setting(&format!("remote.{remote}.url"))?)?, sha.to_string(), name))
    }).collect();
    let (repo, pushed, there) = pushed.iter().find(|(_, sha, _)| *sha == head).or(pushed.first())?.clone();
    let log = |name: &str| git(folder, &["log", "-g", "-n", "200", "--format=%H %gs", name, "--"]).unwrap_or_default();
    let made_here = head == pushed && made_here(&log(&format!("refs/heads/{branch}")), &log(there), &head);
    Some(Place { project, branch, folder: folder.into(), repo, head, pushed, me: setting("user.email").unwrap_or_default(), made_here, sessions: vec![] })
}

/// Whether git wrote down that this change was made on the branch here and got to GitHub from here.
/// Only the first word on it counts: a change that was taken over can come up again later in other ways.
fn made_here(branch: &str, there: &str, sha: &str) -> bool {
    let first = |log: &str| log.lines().filter_map(|l| l.split_once(' ')).filter(|(at, _)| *at == sha).last().map(|(_, how)| how.to_string());
    let Some(how) = first(branch) else { return false };
    let does = |word: &str| how.starts_with(word);
    // A rebase without own changes, and a pick that needs no new commit, only move the branch to the change of somebody else.
    let rebased = how.split_once("(finish): ").and_then(|(_, to)| to.rsplit_once(" onto ")).is_some_and(|(_, base)| base != sha);
    let made = does("commit") || does("revert") || (does("cherry-pick") && how != "cherry-pick: fast-forward")
        || (does("rebase") && rebased) || ((does("merge") || does("pull")) && (rebased || how.contains("Merge made by")));
    made && first(there).is_some_and(|how| how == "update by push")
}

fn state(name: Option<&str>) -> Option<State> {
    match name? {
        // One that has stopped with an error can take a message.
        "idle" | "error" => Some(State::Idle),
        "working" => Some(State::Working),
        "waiting" => Some(State::Waiting),
        _ => None,
    }
}

impl Desk {
    /// Every open session of an agent that nobody else leads, with its folder.
    fn sessions(&self, wanted: impl Fn(&Path) -> bool) -> Vec<(PathBuf, Session)> {
        let app = self.app.state::<App>();
        let flows = self.app.try_state::<flow::host::AppFlows>().map(|f| f.0.runs()).unwrap_or_default();
        // A workflow gives its sessions their work itself.
        let led = |slug: &str| flows.iter().any(|run| run.active() && run.role_of(slug).is_some());
        let hooks = app.states(&self.app.state::<chat::Chats>());
        let open: Vec<RemoteSession> = app.tiles(&self.app.state::<chat::Chats>()).into_iter().map(|t| t.info)
            .filter(|s| s.agent != "shell" && wanted(Path::new(&s.path)) && !led(&s.slug))
            .map(|s| {
                let hook = hooks.iter().find(|h| h.slug == s.slug);
                RemoteSession {
                    state: hook.and_then(|h| serde_json::to_value(h.state).ok()?.as_str().map(Into::into)),
                    last_active_ts: hook.map(|h| h.ts), branch: None, slug: s.slug, path: s.path, agent: s.agent, instance: s.instance,
                }
            }).collect();
        if open.is_empty() {
            return vec![];
        }
        phone_host::sessions_for_agents(&self.app, open).as_array().into_iter().flatten().filter_map(|row| {
            let text = |key: &str| row[key].as_str().unwrap_or_default().to_string();
            let session = Session { slug: text("slug"), agent: text("agent"), model: text("model"), state: state(row["state"].as_str()), active: row["lastActiveTs"].as_u64().unwrap_or(0) };
            Some((PathBuf::from(row["path"].as_str()?), session))
        }).collect()
    }
}

impl Host for Desk {
    fn now(&self) -> u64 {
        remote::now()
    }

    fn places(&self, projects: &BTreeSet<String>) -> Vec<Place> {
        let ours = |folder: &Path| projects.contains(&discovery::project_of(folder).display().to_string());
        let mut folders: BTreeMap<PathBuf, Vec<Session>> = BTreeMap::new();
        for (folder, session) in self.sessions(ours) {
            folders.entry(folder).or_default().push(session);
        }
        let mut places: Vec<Place> = vec![];
        for (folder, sessions) in folders {
            let Some(branch) = crate::git::branch(&folder) else { continue };
            let Some(found) = place(&folder, discovery::project_of(&folder).display().to_string(), branch) else { continue };
            // Two folders inside one worktree are one branch.
            match places.iter_mut().find(|p| p.project == found.project && p.branch == found.branch) {
                Some(p) => p.sessions.extend(sessions),
                None => places.push(Place { sessions, ..found }),
            }
        }
        places
    }

    fn ask(&self, place: &Place) -> Option<Report> {
        let (owner, name) = place.repo.split_once('/')?;
        let field = |key: &str, value: &str| format!("{key}={value}");
        // GitHub answers with an error also when only a part of it is missing.
        let (_, answer) = gh(&place.folder, &[
            "graphql", "-f", &field("query", report::QUERY), "-f", &field("owner", owner), "-f", &field("name", name), "-f", &field("ref", &format!("refs/heads/{}", place.branch)),
        ])?;
        report::parse(&serde_json::from_slice(&answer).ok()?)
    }

    fn log(&self, place: &Place, job: u64) -> Option<String> {
        let (ok, log) = gh(&place.folder, &[&format!("repos/{}/actions/jobs/{job}/logs", place.repo)])?;
        ok.then(|| String::from_utf8_lossy(&log).into_owned())
    }

    fn rerun(&self, place: &Place, run: u64, failed_only: bool) -> bool {
        let what = if failed_only { "rerun-failed-jobs" } else { "rerun" };
        gh(&place.folder, &["--method", "POST", &format!("repos/{}/actions/runs/{run}/{what}", place.repo)]).is_some_and(|(ok, _)| ok)
    }

    fn unlocked(&self) -> bool {
        self.app.try_state::<lock::Lock>().is_some_and(|l| !l.is_locked())
    }

    fn free(&self, slug: &str) -> bool {
        // The window may have closed it in the meantime.
        self.sessions(|_| true).iter().find(|(_, s)| s.slug == slug).is_some_and(|(_, s)| !matches!(s.state, Some(State::Working | State::Waiting)))
    }

    fn room(&self, session: &Session) -> bool {
        // The chat of a tile may work with another account than its terminal.
        let (agent, account) = phone_host::chat_agent(&self.app, &session.slug).unwrap_or_else(|| (session.agent.clone(), None));
        let account = account.or_else(|| {
            let tiles = self.app.state::<App>().tiles(&self.app.state::<chat::Chats>());
            tiles.into_iter().find(|t| t.info.slug == session.slug).map(|t| t.info.account)
        });
        let agent = if agent == "antigravity" { "agy" } else { agent.as_str() };
        // Of a model that nobody knows only the limit of the whole account counts.
        let model = if session.model.is_empty() { "-" } else { &session.model };
        routing_runtime::limited(&routing_runtime::current_availability(&[agent]), agent, &account.unwrap_or_default(), model).is_none()
    }

    fn send(&self, slug: &str, text: &str, key: &str) -> Result<(), bool> {
        // Locked in this very moment: it has not got there, and goes once Desk is unlocked.
        if !self.unlocked() {
            return Err(false);
        }
        phone_host::tell_decision(&self.app, slug, text, key)
    }

    fn returned(&self, slug: &str, place: &Place, attempt: u32, tests: &[String]) {
        evening::tests_returned(&self.app, slug, &place.project, &place.branch, attempt, tests);
    }

    fn tell(&self, matter: &Matter) {
        tell(&self.app, matter);
    }

    fn settle(&self, chat: &str, key: &str) {
        inbox::settled(&self.app, chat, key, "");
    }
}

/// On Start and, outside the silence of "Done for today", as a notification.
fn tell<R: Runtime>(app: &AppHandle<R>, matter: &Matter) {
    let mut entry = Entry::new(matter.id.clone(), matter.chat.clone(), What::Failed, remote::now());
    let (state, chats) = (app.try_state::<App>(), app.try_state::<chat::Chats>());
    let tile = state.zip(chats).and_then(|(app, chats)| app.tiles(&chats).into_iter().find(|t| t.info.slug == matter.chat));
    let layout = inbox::layout_now(app);
    inbox::about(&mut entry, tile.as_ref(), &layout);
    (entry.text, entry.request, entry.note) = (matter.text.clone(), matter.key.clone(), true);
    let (id, project, name) = (entry.id.clone(), entry.project.clone(), entry.name.clone());
    inbox::add(app, entry, false);
    if evening::is_silent(app) {
        // It waits for the morning in the list, without a card.
        return inbox::card_down(app, &id);
    }
    let title = if name.is_empty() { tr!("Testy na GitHubie", "Tests on GitHub") } else { &name };
    let word = Word { chat: &matter.chat, what: What::Failed, title, body: &matter.text, project: &project };
    owner_events::show(app, word, layout.tells(Where::Mac, What::Failed, &matter.chat, &project));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_of_github_name_a_repository() {
        for url in ["https://github.com/o/r.git", "https://github.com/o/r", "git@github.com:o/r.git", "ssh://git@github.com/o/r.git", "https://me@github.com/o/r/"] {
            assert_eq!(on_github(url).as_deref(), Some("o/r"), "{url}");
        }
        for url in ["https://example.com/o/r", "https://example.com/github.com/o/r", "https://notgithub.com/o/r", "git@gitlab.com:o/r", "/srv/github.com", "https://github.com/o", "https://github.com/o/r/x"] {
            assert_eq!(on_github(url), None, "{url}");
        }
    }

    #[test]
    fn a_branch_is_compared_with_what_was_pushed_under_its_own_name() {
        let dir = tempfile::tempdir().unwrap();
        let run = |args: &[&str]| git(dir.path(), args).unwrap_or_else(|| panic!("{args:?}")).trim().to_string();
        run(&["init", "-q", "-b", "feat/x"]);
        for (key, value) in [("user.email", "a@example.com"), ("user.name", "A"), ("commit.gpgsign", "false"), ("remote.origin.url", "git@github.com:o/r.git"), ("remote.other.url", "https://example.com/o/r")] {
            run(&["config", key, value]);
        }
        let commit = || { run(&["commit", "-q", "--allow-empty", "-m", "x"]); run(&["rev-parse", "HEAD"]) };
        let first = commit();
        let look = || place(dir.path(), "/p".into(), "feat/x".into());
        assert_eq!(look(), None, "never pushed");
        run(&["update-ref", "refs/remotes/origin/main", &first]);
        run(&["update-ref", "refs/remotes/other/feat/x", &first]);
        assert_eq!(look(), None, "another branch, and another service");
        run(&["update-ref", "-m", "update by push", "refs/remotes/origin/feat/x", &first]);
        let found = look().unwrap();
        assert_eq!((found.repo.as_str(), found.me.as_str(), found.head == first, found.pushed == first), ("o/r", "a@example.com", true, true));
        assert!(found.made_here);
        let second = commit();
        let found = look().unwrap();
        assert_eq!((&found.head, &found.pushed), (&second, &first), "the new change is only here");
        // Somebody else pushed a change, also with this address, and it was only taken over here.
        let tree = run(&["rev-parse", "HEAD^{tree}"]);
        let theirs = run(&["commit-tree", &tree, "-p", &second, "-m", "theirs"]);
        run(&["update-ref", "-m", "fetch origin: fast-forward", "refs/remotes/origin/feat/x", &theirs]);
        for take in [&["merge", "-q", "--ff-only", "refs/remotes/origin/feat/x"][..], &["rebase", "-q", "refs/remotes/origin/feat/x"], &["cherry-pick", "--ff", "refs/remotes/origin/feat/x"]] {
            run(&["reset", "-q", "--hard", &second]);
            run(take);
            let found = look().unwrap();
            assert_eq!((found.head == theirs, found.pushed == theirs, found.made_here), (true, true, false), "{take:?}");
        }
    }

    #[test]
    fn an_own_change_put_on_top_of_a_foreign_one_is_made_here() {
        let dir = tempfile::tempdir().unwrap();
        let run = |args: &[&str]| git(dir.path(), args).unwrap_or_else(|| panic!("{args:?}")).trim().to_string();
        run(&["init", "-q", "-b", "x"]);
        for (key, value) in [("user.email", "a@example.com"), ("user.name", "A"), ("commit.gpgsign", "false"), ("remote.origin.url", "git@github.com:o/r.git")] {
            run(&["config", key, value]);
        }
        let commit = |text: &str| { run(&["commit", "-q", "--allow-empty", "-m", text]); run(&["rev-parse", "HEAD"]) };
        let base = commit("base");
        let tree = run(&["rev-parse", "HEAD^{tree}"]);
        let theirs = run(&["commit-tree", &tree, "-p", &base, "-m", "theirs"]);
        run(&["update-ref", "-m", "fetch origin: fast-forward", "refs/remotes/origin/x", &theirs]);
        commit("mine");
        run(&["rebase", "-q", "refs/remotes/origin/x"]);
        let mine = run(&["rev-parse", "HEAD"]);
        assert_ne!(mine, theirs);
        run(&["update-ref", "-m", "update by push", "refs/remotes/origin/x", &mine]);
        assert!(place(dir.path(), "/p".into(), "x".into()).unwrap().made_here);
    }

    #[test]
    fn a_change_counts_as_made_here_only_when_git_made_it() {
        let pushed = "a update by push";
        for how in ["commit: x", "commit: fast-forward", "commit (amend): x", "commit (merge): x", "rebase (finish): refs/heads/x onto b", "pull --rebase origin x (finish): refs/heads/x onto b", "cherry-pick: x", "merge main: Merge made by the 'ort' strategy."] {
            assert!(made_here(&format!("b pull: Fast-forward\na {how}"), pushed, "a"), "{how}");
        }
        for how in ["branch: Created from origin/x", "pull: Fast-forward", "merge origin/x: Fast-forward", "reset: moving to origin/x", "rebase (finish): refs/heads/x onto a", "pull --rebase (finish): refs/heads/x onto a", "cherry-pick: fast-forward", "fetch"] {
            assert!(!made_here(&format!("a {how}\nb commit: x"), pushed, "a"), "{how}");
        }
        // Taken over first, and only then the end of a rebase that dropped the own change.
        assert!(!made_here("a rebase (finish): refs/heads/x onto b\na pull: Fast-forward", pushed, "a"));
        // It came from GitHub, whatever the branch says, also when it was pushed once more later.
        for there in ["a fetch origin: fast-forward", "a pull --rebase origin x: fast-forward", "a update by push\na fetch: forced-update", "b update by push", ""] {
            assert!(!made_here("a rebase (finish): refs/heads/x onto b", there, "a"), "{there}");
        }
    }

    #[test]
    fn a_matter_waits_on_start_and_in_the_silence_nothing_rings() {
        let (dir, app) = (tempfile::tempdir().unwrap(), tauri::test::mock_app());
        let app = app.handle();
        app.manage(inbox::Inbox::new(dir.path().join("inbox.json")));
        app.manage(crate::mac_notices::Shown::default());
        let shown = || app.state::<crate::mac_notices::Shown>().0.lock().unwrap().len();
        let rows = || inbox::for_phone(app)["rows"].as_array().cloned().unwrap_or_default();
        let matter = |n: u32| Matter { key: format!("k{n}"), id: format!("ci:{n}"), chat: format!("s{n}"), text: "The tests still fail.".into() };
        tell(app, &matter(1));
        assert_eq!((shown(), rows().len(), rows()[0]["part"].as_str(), rows()[0]["card"].as_bool()), (1, 1, Some("waiting"), Some(true)));
        app.manage(evening::Evening::silent(dir.path(), remote::now() + 3600));
        tell(app, &matter(2));
        tell(app, &matter(2));
        assert_eq!((shown(), rows().len()), (1, 2), "in the list once, and no notification");
        assert_eq!((rows()[0]["text"].as_str(), rows()[0]["part"].as_str(), rows()[0]["card"].as_bool()), (Some("The tests still fail."), Some("waiting"), Some(false)));
        // The tests pass, so nobody has to do anything.
        inbox::settled(app, "s2", "k2", "");
        assert_eq!(rows().iter().filter(|r| r["part"] == "waiting").count(), 1);
    }
}
