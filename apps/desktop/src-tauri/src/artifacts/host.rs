//! Artifacts in the running Desk: the tools of the sessions, the folders of agents
//! without tools, the window that shows them and the owner's commands.
use super::folder::{FOLDER, Folders};
use super::store::Store;
use super::tools::{self, Caller};
use super::{Artifact, Author, Decision, Format, Kind, Verdict, Version, Via, Waits, news, page};
use crate::{App, chat, lock, tiles, unlocked};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::http::Response;
use tauri::{AppHandle, Emitter, Manager, State};

/// A new version, or a decision of the owner.
pub const EVENT: &str = "artifact://changed";
const LOOK_EVERY: Duration = Duration::from_secs(3);
const LOOK_IDLE: Duration = Duration::from_secs(12);

/// Adaptive cadence for `.desk/artifacts` folder watching: 3 s while artifact
/// folders are active or just synced, backing off to 12 s when none exist.
fn next_look(active: bool, idle_streak: &mut u32) -> Duration {
    if active {
        *idle_streak = 0;
        return LOOK_EVERY;
    }
    *idle_streak = idle_streak.saturating_add(1);
    match *idle_streak {
        0..=2 => LOOK_EVERY,
        3..=5 => Duration::from_secs(6),
        _ => LOOK_IDLE,
    }
}

pub struct AppArtifacts(pub Arc<Artifacts>);

pub struct Artifacts {
    pub store: Store,
    pub folders: Folders,
}

/// An artifact as Desk's window gets it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactView {
    id: String,
    name: String,
    kind: Kind,
    format: Format,
    project: String,
    project_name: String,
    created_ms: i64,
    updated_ms: i64,
    version: u32,
    state: Option<&'static str>,
    /// The decision has not reached a session yet: it is about to (`now`), or why it waits.
    telling: Option<&'static str>,
    decision: Option<Decision>,
    versions: Vec<Version>,
}

impl From<Artifact> for ArtifactView {
    fn from(a: Artifact) -> Self {
        let latest = a.latest();
        Self {
            project_name: Path::new(&a.project).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            updated_ms: latest.at_ms,
            version: latest.n,
            state: a.state(),
            telling: a.news.as_ref().map(|news| match news.waits {
                None => "now",
                Some(Waits::Closed) => "closed",
                Some(Waits::Busy) => "busy",
            }),
            decision: latest.decision.clone(),
            created_ms: a.created_ms,
            id: a.id,
            name: a.name,
            kind: a.kind,
            format: a.format,
            project: a.project,
            versions: a.versions,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changed {
    #[serde(flatten)]
    artifact: ArtifactView,
    /// Somebody saved a version, so there is something to look at.
    saved: bool,
}

pub fn setup(app: &AppHandle, support: &Path) {
    let dir = support.join("artifacts");
    let artifacts = Arc::new(Artifacts { folders: Folders::new(support.join("artifact-folders.json")), store: Store::new(dir) });
    app.manage(AppArtifacts(artifacts.clone()));
    news::start(app, artifacts.clone());
    let app = app.clone();
    let _ = std::thread::Builder::new().name("artifact-folders".into()).spawn(move || {
        // Nobody has to review what only repeats another artifact, so its notice stops waiting too.
        let copies: BTreeSet<String> = artifacts.store.copies().into_iter().collect();
        crate::inbox::forget(&app, |chat| chat.strip_prefix("mockup:").is_some_and(|id| copies.contains(id)));
        let mut idle_streak = 0u32;
        loop {
            let active = look(&app, &artifacts);
            std::thread::sleep(next_look(active, &mut idle_streak));
        }
    });
}

/// The project whose artifacts a session in `folder` sees. Loose conversations share a folder that is none.
pub(crate) fn project_of(folder: &Path) -> String {
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.into());
    if real(folder) == real(&crate::env::support_dir().join("rozmowa")) {
        return String::new();
    }
    crate::discovery::project_of(folder).to_string_lossy().into_owned()
}

fn look(app: &AppHandle, artifacts: &Artifacts) -> bool {
    let open: Vec<tiles::Tile> = app.state::<App>().tiles(&app.state::<chat::Chats>());
    let mut roots: BTreeSet<PathBuf> = artifacts.folders.roots().into_iter().collect();
    roots.extend(open.iter().map(|t| PathBuf::from(&t.info.path)).filter(|p| p.join(FOLDER).is_dir()));
    if roots.is_empty() {
        return false;
    }
    let mut synced = false;
    for root in roots {
        let here: Vec<(&str, &str)> = open.iter().filter(|t| Path::new(&t.info.path) == root).map(|t| (t.info.agent.as_str(), t.info.slug.as_str())).collect();
        let author = author(&here).map(|a| Author { lead: lead_of(app, a.tile.as_deref()), ..a });
        let now = chrono::Utc::now().timestamp_millis();
        for artifact in artifacts.folders.sync(&artifacts.store, &root, &project_of(&root), author, now) {
            synced = true;
            tell(app, artifact, true);
        }
    }
    synced
}

/// Whose file it is: known only when one session could have written it.
fn author(here: &[(&str, &str)]) -> Option<Author> {
    let agents: Vec<_> = here.iter().filter(|(agent, _)| *agent != "shell").collect();
    let without: Vec<_> = agents.iter().filter(|(agent, _)| !crate::mcp::has_artifact_tools(agent)).collect();
    let (agent, slug) = match (&without[..], &agents[..]) {
        ([one], _) => ***one,
        ([], [one]) => **one,
        _ => return None,
    };
    Some(Author { agent: agent.into(), session: slug.into(), tile: Some(slug.into()), lead: None, via: Via::File })
}

/// The Kierownik of a session, written down with every version: once the session is closed, nobody knows it any more.
pub(crate) fn lead_of(app: &AppHandle, tile: Option<&str>) -> Option<String> {
    tiles::parent_of(&app.state::<App>().hooks.state_dir, tile?)
}

pub(crate) fn tell(app: &AppHandle, artifact: Artifact, saved: bool) {
    let waits = saved && artifact.kind == Kind::Mockup;
    let mut news = crate::owner_events::News::new(
        format!("mockup:{}:{}", artifact.id, artifact.latest().n), crate::owner_events::What::Mockup, format!("mockup:{}", artifact.id),
    );
    news.entry.name = artifact.name.clone();
    news.entry.text = artifact.latest().note.clone();
    news.entry.agent = artifact.latest().author.agent.clone();
    news.entry.project = artifact.project.clone();
    let changed = Changed { artifact: artifact.into(), saved };
    let _ = app.emit_filter(EVENT, changed, |to| {
        matches!(to, tauri::EventTarget::Webview { label } | tauri::EventTarget::WebviewWindow { label } | tauri::EventTarget::AnyLabel { label } if page::may_ask(label))
    });
    if waits {
        crate::owner_events::tell(app, news);
    }
}

pub(crate) fn of(app: &AppHandle) -> Result<Arc<Artifacts>, String> {
    let state = app.try_state::<AppArtifacts>();
    state.map(|s| s.0.clone()).ok_or_else(|| tr!("Desk jeszcze się uruchamia. Spróbuj za chwilę.", "Desk is still starting. Try again in a moment.").into())
}

/// A tool used by a session.
pub fn tool(app: &AppHandle, mut who: Caller, tool: &str, args: &Value) -> Result<Value, String> {
    let artifacts = of(app)?;
    who.project = project_of(&who.folder);
    who.lead = lead_of(app, who.tile.as_deref());
    tools::call(&artifacts.store, &who, tool, args, &|a| tell(app, a.clone(), true))
}

/// The folder for a terminal whose agent has no tools of Desk, and how to tell the agent about it.
pub fn prepare(app: &AppHandle, agent: &str, folder: &Path) -> Vec<String> {
    let home = crate::env::home();
    if agent == "shell" || crate::mcp::has_artifact_tools(agent) || home.starts_with(folder) {
        return vec![];
    }
    let made = of(app).and_then(|a| a.folders.prepare(&a.store, folder, &project_of(folder)));
    match made {
        Ok(_) => introduce(agent),
        Err(e) => {
            eprintln!("artifacts: no folder in {}: {e}", folder.display());
            vec![]
        }
    }
}

/// Only for agents whose command line takes additional instructions.
fn introduce(agent: &str) -> Vec<String> {
    let flag = match agent {
        "pi" => "--append-system-prompt",
        "grok" => "--rules",
        _ => return vec![],
    };
    let text = format!(
        "You work inside the Desk app. Mockups (\"makieta\"), documents and pictures that the owner should see go into the folder {FOLDER} of this project. Read {FOLDER}/README.md before you save one, look for one or build from one."
    );
    vec![flag.into(), text]
}

/// What the window's frame gets. Nothing while Desk is locked.
pub fn serve(app: &AppHandle, webview: &str, path: &str) -> Response<Vec<u8>> {
    let locked = app.try_state::<lock::Lock>().is_none_or(|l| l.is_locked());
    match of(app) {
        Ok(artifacts) if !locked && page::may_ask(webview) => page::serve(&artifacts.store, path),
        _ => page::not_found(),
    }
}

/// Tells the windows that Desk is about to end, so that the pages running now are not taken for ones that
/// hung it (ArtifactFrame.tsx). A window that hangs does not hear this, and its page stays noted.
pub fn goodbye(app: &AppHandle) {
    if app.try_state::<lock::Lock>().is_some_and(|l| l.is_locked()) {
        return;
    }
    for (label, window) in app.webview_windows() {
        if page::may_ask(&label) {
            let _ = window.eval("dispatchEvent(new Event('desk-goodbye'))");
        }
    }
}

/// Ends Desk a moment later: flushes chat history (max 2 s), saves running chats for restart resume, and lets windows hear `goodbye`.
pub fn quit(app: &AppHandle) {
    let app = app.clone();
    crate::one_copy::leaving();
    std::thread::spawn(move || {
        crate::chat_history::flush_on_exit(&app);
        crate::after_update::prepare_restart(&app);
        goodbye(&app);
        std::thread::sleep(Duration::from_millis(200));
        #[cfg(target_os = "macos")]
        if crate::mac_quit::resolve(&app, true) {
            return;
        }
        app.exit(0);
    });
}

#[tauri::command(async)]
pub fn artifact_list(lock: State<lock::Lock>, artifacts: State<AppArtifacts>) -> Result<Vec<ArtifactView>, String> {
    unlocked(&lock)?;
    Ok(artifacts.0.store.list().into_iter().map(Into::into).collect())
}

/// The owner's decision about version `version`; `verdict` null takes it back.
#[tauri::command(async)]
pub fn artifact_decide(app: AppHandle, lock: State<lock::Lock>, artifacts: State<AppArtifacts>, id: String, version: u32, verdict: Option<Verdict>, note: String) -> Result<ArtifactView, String> {
    unlocked(&lock)?;
    decide(&app, &artifacts.0.store, &id, version, verdict, &note).map(Into::into)
}

/// The owner's click in the window or on a paired phone: the notice about the mockup stops waiting too.
pub(super) fn decide(app: &AppHandle, store: &Store, id: &str, version: u32, verdict: Option<Verdict>, note: &str) -> Result<Artifact, String> {
    let artifact = store.decide(id, version, verdict, note)?;
    crate::inbox::mockup(app, &format!("mockup:{id}"), verdict.map(|v| match v {
        Verdict::Accepted => tr!("Zaakceptowana", "Accepted"),
        Verdict::Changes => tr!("Do poprawy", "To be changed"),
        Verdict::Cancelled => tr!("Anulowana", "Cancelled"),
    }));
    // Record what the owner disagreed with on this mockup so it survives compaction and restarts.
    if verdict == Some(Verdict::Changes)
        && !note.trim().is_empty()
        && let Some(rejected) = app.try_state::<crate::rejected::AppRejected>()
    {
        let chat = artifact
            .latest()
            .author
            .tile
            .as_deref()
            .or_else(|| (!artifact.latest().author.session.is_empty()).then_some(artifact.latest().author.session.as_str()));
        if rejected
            .0
            .add(&artifact.project, chat, crate::rejected::Source::Mockup, &artifact.name, note)
            .ok()
            .flatten()
            .is_some()
        {
            crate::rejected::notify_changed(app);
        }
    }
    tell(app, artifact.clone(), false);
    Ok(artifact)
}

#[tauri::command(async)]
pub fn artifact_restore(app: AppHandle, lock: State<lock::Lock>, artifacts: State<AppArtifacts>, id: String, version: u32) -> Result<ArtifactView, String> {
    unlocked(&lock)?;
    let artifact = artifacts.0.store.restore(&id, version, Author { via: Via::Owner, ..Author::default() })?;
    tell(&app, artifact.clone(), false);
    Ok(artifact.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_belongs_to_the_only_session_that_could_write_it() {
        let who = |here: &[(&str, &str)]| author(here).map(|a| a.session);
        assert_eq!(who(&[("pi", "p-pi-1")]).as_deref(), Some("p-pi-1"));
        assert_eq!(who(&[("claude", "p-claude-1"), ("pi", "p-pi-1"), ("shell", "p-shell-1")]).as_deref(), Some("p-pi-1"));
        assert_eq!(who(&[("claude", "p-claude-1")]).as_deref(), Some("p-claude-1"));
        assert_eq!(who(&[("pi", "p-pi-1"), ("aider", "p-aider-1")]), None);
        assert_eq!(who(&[("claude", "p-claude-1"), ("codex", "p-codex-1")]), None);
        assert_eq!(who(&[("shell", "p-shell-1")]), None);
    }

    #[test]
    fn a_worktree_is_the_same_project() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("app");
        let copy = tmp.path().join("app-worktrees/x");
        std::fs::create_dir_all(&main).unwrap();
        let git = |args: &[&str]| crate::orchestrator::git(&main, args).unwrap();
        git(&["init", "-q"]);
        git(&["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x"]);
        git(&["worktree", "add", "-q", copy.to_str().unwrap()]);
        assert_eq!(project_of(&copy), project_of(&main));
        assert_eq!(project_of(&main), crate::discovery::strip_verbatim_on_windows(main.canonicalize().unwrap()).to_string_lossy());
        assert_ne!(project_of(tmp.path()), project_of(&main));
        // A folder that only says it is a worktree of the project is another project.
        let fake = tmp.path().join("obcy");
        std::fs::create_dir(&fake).unwrap();
        std::fs::copy(copy.join(".git"), fake.join(".git")).unwrap();
        assert_ne!(project_of(&fake), project_of(&main));
    }

    #[test]
    fn only_agents_that_take_instructions_get_them() {
        assert_eq!(introduce("pi")[0], "--append-system-prompt");
        assert!(introduce("grok")[1].contains(".desk/artifacts/README.md"));
        assert!(introduce("antigravity").is_empty() && introduce("aider").is_empty());
    }

    #[test]
    fn the_window_gets_the_state_and_no_path_of_the_disk() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path().into());
        let a = store.create("/p/sklep", "A", Kind::Mockup, super::super::store::tests::html("<p>x</p>")).unwrap();
        store.decide(&a.id, 1, Some(Verdict::Changes), "Popraw").unwrap();
        let view = serde_json::to_value(ArtifactView::from(store.get(&a.id).unwrap())).unwrap();
        assert_eq!((&view["state"], &view["projectName"], &view["decision"]["note"], &view["version"]), (&"changes".into(), &"sklep".into(), &"Popraw".into(), &1.into()));
        assert_eq!(view["versions"][0]["author"]["via"], "tool");
        assert!(!view.to_string().contains(&*tmp.path().to_string_lossy()));
    }

    #[test]
    fn adaptive_look_backs_off_when_idle() {
        let mut streak = 0u32;
        assert_eq!(next_look(true, &mut streak), LOOK_EVERY);
        assert_eq!(streak, 0);
        assert_eq!(next_look(false, &mut streak), LOOK_EVERY);
        assert_eq!(next_look(false, &mut streak), LOOK_EVERY);
        assert_eq!(next_look(false, &mut streak), Duration::from_secs(6));
        assert_eq!(next_look(false, &mut streak), Duration::from_secs(6));
        assert_eq!(next_look(false, &mut streak), Duration::from_secs(6));
        assert_eq!(next_look(false, &mut streak), LOOK_IDLE);
        assert_eq!(next_look(true, &mut streak), LOOK_EVERY);
        assert_eq!(streak, 0);
    }
}
