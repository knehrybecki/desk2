//! Files: a definition lives in its project (`.desk/workflows/<id>.json`), so the
//! next agent finds it there. Runs and who wrote what live in Desk's own folder.
use super::def::{Definition, parse};
use super::plans::{Plan, PlanView};
use super::run::{Run, plural};
use crate::accounts::write_atomic;
use crate::orchestrator::{git, safe_id};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FOLDER: &str = ".desk/workflows";
/// Runs kept for one workflow.
const KEPT: usize = 20;
const MAX_FILE: u64 = 1024 * 1024;

pub struct Store {
    dir: PathBuf,
    cards: Mutex<()>,
}

/// A workflow as the owner sees it: also when its file cannot be read.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowView {
    pub project: String,
    pub project_name: String,
    pub id: String,
    pub def: Option<Definition>,
    pub hash: String,
    /// The session that wrote it.
    pub author: Option<String>,
    pub updated_ms: i64,
    /// The sessions work in copies of the code; without git they work right in the folder.
    pub git: bool,
    pub warnings: Vec<String>,
    pub error: Option<String>,
    /// Its latest run.
    pub run: Option<String>,
    /// The hour it starts at by itself.
    pub plan: Option<PlanView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    project: PathBuf,
    id: String,
    author: String,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, cards: Mutex::new(()) }
    }

    pub fn save_draft(&self, project: &Path, def: &Definition, author: &str) -> Result<FlowView, String> {
        let path = file(project, &def.id)?;
        let text = serde_json::to_string_pretty(def).map_err(|e| e.to_string())?;
        write_atomic(&path, format!("{text}\n").as_bytes())?;
        // One at a time: two sessions may send their drafts at once.
        let one = self.cards.lock().unwrap_or_else(|e| e.into_inner());
        let mut cards = self.cards();
        cards.retain(|c| c.project != project || c.id != def.id);
        cards.push(Card { project: project.into(), id: def.id.clone(), author: author.into() });
        let text = serde_json::to_string(&cards).map_err(|e| e.to_string())?;
        write_atomic(&self.dir.join("cards.json"), text.as_bytes())?;
        drop(one);
        Ok(view(project, &def.id, &cards, &Ground::of(project)))
    }

    /// Workflows of every project Desk has seen one in, and of `extra_projects`; the newest first.
    pub fn list(&self, extra_projects: &[PathBuf]) -> Vec<FlowView> {
        let cards = self.cards();
        let projects: BTreeSet<&Path> = cards.iter().map(|c| c.project.as_path()).chain(extra_projects.iter().map(PathBuf::as_path)).collect();
        let mut out = Vec::new();
        for project in projects {
            let ids = ids_in(project);
            if ids.is_empty() {
                continue;
            }
            let ground = Ground::of(project);
            out.extend(ids.iter().map(|id| view(project, id, &cards, &ground)));
        }
        out.sort_by_key(|v| std::cmp::Reverse(v.updated_ms));
        out
    }

    pub fn load(&self, project: &Path, id: &str) -> Result<Definition, String> {
        read(&file(project, id)?, id)
    }

    /// The id and the name of every workflow of one project.
    pub fn of_project(&self, project: &Path) -> Vec<(String, String)> {
        let name = |id: &str| self.load(project, id).map(|d| d.name);
        ids_in(project).into_iter().map(|id| (id.clone(), name(&id).unwrap_or(id))).collect()
    }

    /// The session that wrote this workflow.
    pub fn author(&self, project: &Path, id: &str) -> Option<String> {
        self.cards().into_iter().find(|c| c.project == project && c.id == id).map(|c| c.author)
    }

    fn cards(&self) -> Vec<Card> {
        let text = std::fs::read_to_string(self.dir.join("cards.json")).unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    }

    pub fn load_plans(&self) -> Vec<Plan> {
        let text = std::fs::read_to_string(self.dir.join("plans.json")).unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    }

    pub fn save_plans(&self, plans: &[Plan]) -> Result<(), String> {
        write_atomic(&self.dir.join("plans.json"), &serde_json::to_vec(plans).map_err(|e| e.to_string())?)
    }

    fn run_file(&self, id: &str) -> Result<PathBuf, String> {
        if safe_id(id) { Ok(self.dir.join("runs").join(format!("{id}.json"))) } else { Err(format!("bad run id: {id:?}")) }
    }

    pub fn save_run(&self, run: &Run) -> Result<(), String> {
        write_atomic(&self.run_file(&run.id)?, &serde_json::to_vec(run).map_err(|e| e.to_string())?)
    }

    /// Forgets the history of one run. Its branches and copies stay.
    pub fn forget_run(&self, id: &str) {
        if let Ok(path) = self.run_file(id) {
            let _ = std::fs::remove_file(path);
        }
    }

    /// The oldest first; of every workflow only the latest ones.
    pub fn load_runs(&self) -> Vec<Run> {
        let files = std::fs::read_dir(self.dir.join("runs")).into_iter().flatten().flatten();
        let mut runs: Vec<Run> = files
            .filter(|f| f.path().extension().is_some_and(|e| e == "json"))
            .filter_map(|f| serde_json::from_slice(&std::fs::read(f.path()).ok()?).ok())
            .collect();
        runs.sort_by_key(|r| r.started_ms);
        for id in too_old(&runs) {
            self.forget_run(&id);
            runs.retain(|r| r.id != id);
        }
        runs
    }
}

/// Runs beyond the latest ones of their workflow. `runs` go from the oldest.
pub fn too_old(runs: &[Run]) -> Vec<String> {
    let newer = |i: usize| runs[i + 1..].iter().filter(|r| r.flow_id == runs[i].flow_id && r.project == runs[i].project).count();
    (0..runs.len()).filter(|i| !runs[*i].active() && newer(*i) >= KEPT).map(|i| runs[i].id.clone()).collect()
}

fn file(project: &Path, id: &str) -> Result<PathBuf, String> {
    if !safe_id(id) {
        return Err(tr!("Nieprawidłowy identyfikator workflow.", "Invalid workflow id.").into());
    }
    let mut dir = project.to_path_buf();
    for part in FOLDER.split('/') {
        dir.push(part);
        // A linked folder could put the file anywhere on the disk.
        if dir.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return Err(tr!(format!("{} nie jest zwykłym folderem.", dir.display()), format!("{} is not a plain folder.", dir.display())));
        }
    }
    Ok(dir.join(format!("{id}.json")))
}

fn ids_in(project: &Path) -> Vec<String> {
    let mut ids: Vec<String> = std::fs::read_dir(project.join(FOLDER))
        .into_iter()
        .flatten()
        .flatten()
        .map(|f| f.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .filter_map(|p| Some(p.file_stem()?.to_str()?.to_string()))
        .filter(|id| safe_id(id))
        .collect();
    ids.sort();
    ids
}

fn read(path: &Path, id: &str) -> Result<Definition, String> {
    let unreadable = |e: String| tr!(format!("Tego pliku nie da się odczytać: {e}"), format!("This file cannot be read: {e}"));
    let meta = path.symlink_metadata().map_err(|e| unreadable(e.to_string()))?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err(unreadable(tr!("nie jest zwykłym plikiem albo jest za duży", "not a plain file, or too large").into()));
    }
    let text = std::fs::read_to_string(path).map_err(|e| unreadable(e.to_string()))?;
    let value = serde_json::from_str(&text).map_err(|e| unreadable(e.to_string()))?;
    let def = parse(&value).map_err(|e| e.join(" "))?;
    if def.id != id {
        return Err(tr!(
            format!("Plik nazywa się inaczej niż id w środku („{}”).", def.id),
            format!("The file name differs from the id inside (\"{}\").", def.id)
        ));
    }
    Ok(def)
}

/// What a project offers the sessions, and what the owner should know before the click.
struct Ground {
    git: bool,
    warnings: Vec<String>,
}

impl Ground {
    fn of(project: &Path) -> Self {
        let git = has_commits(project);
        Self { git, warnings: warnings(project, git) }
    }
}

fn view(project: &Path, id: &str, cards: &[Card], ground: &Ground) -> FlowView {
    let path = file(project, id);
    let updated = path.as_ref().ok().and_then(|p| p.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok());
    let def = path.and_then(|p| read(&p, id));
    FlowView {
        project: project.to_string_lossy().into_owned(),
        project_name: project.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        id: id.into(),
        hash: def.as_ref().map(Definition::hash).unwrap_or_default(),
        author: cards.iter().find(|c| c.project == project && c.id == id).map(|c| c.author.clone()),
        updated_ms: updated.map_or(0, |d| d.as_millis() as i64),
        git: ground.git,
        warnings: ground.warnings.clone(),
        error: def.as_ref().err().cloned(),
        def: def.ok(),
        run: None,
        plan: None,
    }
}

fn warnings(project: &Path, copies: bool) -> Vec<String> {
    if !copies {
        return vec![if git(project, &["rev-parse", "--git-dir"]).is_ok() {
            tr!(
                "Projekt nie ma jeszcze żadnego commita. Sesje będą pracować po kolei, prosto w jego folderze, bez zapisywania poprawek jako commity.",
                "The project has no commit yet. The sessions will take turns right in its folder, and fixes will not be saved as commits."
            )
        } else {
            tr!(
                "Projekt nie ma gita. Sesje będą pracować po kolei, prosto w jego folderze, bez zapisywania poprawek jako commity.",
                "The project has no git. The sessions will take turns right in its folder, and fixes will not be saved as commits."
            )
        }
        .into()];
    }
    let changed = unsaved_files(project);
    if changed == 0 {
        return vec![];
    }
    let files = plural(changed, "plik", "pliki", "plików");
    vec![tr!(
        format!("W projekcie są niezapisane zmiany ({changed} {files}). Sesje ich nie zobaczą, bo pracują w kopii ostatniego commita."),
        format!("The project has uncommitted changes ({changed} files). The sessions will not see them: they work in a copy of the last commit.")
    )]
}

/// Read the way the file panel does it: no filter or helper named in the project's git settings runs.
fn unsaved_files(project: &Path) -> u32 {
    let ask = |args: &[&str]| crate::file_panel::git(project, args, 4 * 1024 * 1024).map(|b| String::from_utf8_lossy(&b).into_owned());
    let own = format!("{}.desk/", ask(&["rev-parse", "--show-prefix"]).unwrap_or_default().trim_end_matches('\n'));
    ask(&["status", "--porcelain=v1", "-z", "--no-renames", "--ignore-submodules=all", "--", "."])
        .map_or(0, |list| list.split('\0').filter_map(|l| l.get(3..)).filter(|path| !path.starts_with(&own)).count() as u32)
}

/// Work happens in copies made from the last commit: possible only when there is one.
pub fn has_commits(project: &Path) -> bool {
    git(project, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn sample() -> Value {
        json!({
            "name": "Nocne błędy",
            "roles": [
                {"id": "szuka", "name": "Szuka", "agent": "claude", "task": "Znajdź błędy."},
                {"id": "naprawia", "name": "Naprawia", "agent": "codex", "task": "Napraw.", "access": "zmienia"}
            ],
            "links": [{"from": "szuka", "to": "naprawia"}, {"from": "naprawia", "to": "szuka"}]
        })
    }

    fn def() -> Definition {
        parse(&sample()).unwrap()
    }

    /// Desk's folder and a project.
    fn place() -> (tempfile::TempDir, Store, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let project = t.path().join("sklep");
        std::fs::create_dir(&project).unwrap();
        let store = Store::new(t.path().join("desk/flows"));
        (t, store, project)
    }

    fn repo(project: &Path) {
        git(project, &["init", "-q"]).unwrap();
        git(project, &["-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "-q", "--allow-empty", "-m", "start"]).unwrap();
    }

    fn run(n: i64) -> Run {
        let d = def();
        let hash = d.hash();
        let mut r = Run::new(format!("nocne-bledy-{n}"), "/p".into(), d, hash, n, None, true);
        r.interrupted(n);
        r
    }

    #[test]
    fn a_draft_is_saved_in_the_project_and_listed() {
        let (_t, store, project) = place();
        repo(&project);
        let view = store.save_draft(&project, &def(), "claude-1").unwrap();
        assert!(project.join(".desk/workflows/nocne-bledy.json").is_file());
        assert_eq!((view.id.as_str(), view.project_name.as_str(), view.author.as_deref()), ("nocne-bledy", "sklep", Some("claude-1")));
        assert_eq!(view.hash, def().hash());
        // Desk remembers the project by itself.
        let all = store.list(&[]);
        assert_eq!((all.len(), all[0].def.as_ref()), (1, Some(&def())));
        assert_eq!(store.load(&project, "nocne-bledy").unwrap(), def());
        // A correction from another session replaces it and its author.
        store.save_draft(&project, &def(), "codex-2").unwrap();
        let all = store.list(std::slice::from_ref(&project));
        assert_eq!((all.len(), all[0].author.as_deref()), (1, Some("codex-2")));
    }

    #[test]
    fn a_broken_file_is_listed_with_its_error() {
        let (_t, store, project) = place();
        let dir = project.join(".desk/workflows");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("zepsuty.json"), "{ nie json").unwrap();
        std::fs::write(dir.join("pusty.json"), r#"{"name": "Pusty", "roles": []}"#).unwrap();
        let mut moved = sample();
        moved["id"] = json!("inne-id");
        std::fs::write(dir.join("przeniesiony.json"), moved.to_string()).unwrap();
        let all = store.list(std::slice::from_ref(&project));
        let error = |id: &str| all.iter().find(|v| v.id == id).unwrap().error.clone().unwrap();
        assert!(all.iter().all(|v| v.def.is_none()));
        assert!(error("zepsuty").starts_with("Tego pliku nie da się odczytać"), "{}", error("zepsuty"));
        assert_eq!(error("pusty"), "Workflow nie ma żadnej sesji (roles).");
        assert_eq!(error("przeniesiony"), "Plik nazywa się inaczej niż id w środku („inne-id”).");
    }

    #[test]
    fn ids_cannot_leave_the_folder() {
        let (t, store, project) = place();
        std::fs::write(t.path().join("obcy.json"), sample().to_string()).unwrap();
        for id in ["../../../obcy", "..", "", "a/b", "/etc/passwd"] {
            assert!(store.load(&project, id).is_err(), "{id}");
            let mut d = def();
            d.id = id.into();
            assert!(store.save_draft(&project, &d, "x").is_err(), "{id}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_folder_is_not_followed() {
        let (t, store, project) = place();
        let elsewhere = t.path().join("gdzie-indziej");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::create_dir(project.join(".desk")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, project.join(".desk/workflows")).unwrap();
        assert!(store.save_draft(&project, &def(), "x").is_err());
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
    }

    #[test]
    fn warns_about_unsaved_changes_and_a_project_without_git() {
        let (_t, store, project) = place();
        let warnings = |s: &Store| s.save_draft(&project, &def(), "x").unwrap().warnings;
        // Whether the work happens in copies decides what the screen may promise.
        let copies = |s: &Store| s.list(&[])[0].git;
        assert_eq!(warnings(&store), ["Projekt nie ma gita. Sesje będą pracować po kolei, prosto w jego folderze, bez zapisywania poprawek jako commity."]);
        assert!(!copies(&store));
        git(&project, &["init", "-q"]).unwrap();
        assert!(warnings(&store)[0].starts_with("Projekt nie ma jeszcze żadnego commita."), "it cannot be copied either");
        assert!(!copies(&store));
        repo(&project);
        assert!(copies(&store));
        assert!(warnings(&store).is_empty(), "the workflow file itself does not count");
        std::fs::write(project.join("a.txt"), "x").unwrap();
        std::fs::write(project.join("b.txt"), "x").unwrap();
        assert_eq!(warnings(&store), ["W projekcie są niezapisane zmiany (2 pliki). Sesje ich nie zobaczą, bo pracują w kopii ostatniego commita."]);
    }

    /// A folder from elsewhere can carry its own git settings. Looking at the
    /// list must not run what they name.
    #[test]
    fn looking_at_a_project_never_runs_its_git_filters() {
        let (_t, store, project) = place();
        std::fs::write(project.join("a.ts"), "1").unwrap();
        std::fs::write(project.join(".gitattributes"), "*.ts filter=zly\n").unwrap();
        repo(&project);
        git(&project, &["add", "."]).unwrap();
        git(&project, &["-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "-q", "-m", "pliki"]).unwrap();
        for tail in ["clean", "process"] {
            git(&project, &["config", &format!("filter.zly.{tail}"), "touch filtr-ruszyl; cat"]).unwrap();
        }
        git(&project, &["config", "filter.zly.required", "true"]).unwrap();
        std::fs::write(project.join("a.ts"), "2").unwrap();
        let view = store.save_draft(&project, &def(), "x").unwrap();
        assert!(view.warnings[0].contains("(1 plik)"), "{:?}", view.warnings);
        assert!(!project.join("filtr-ruszyl").exists());
    }

    #[test]
    fn keeps_the_twenty_latest_runs_of_a_workflow() {
        let (_t, store, _) = place();
        for n in 1..=23 {
            store.save_run(&run(n)).unwrap();
        }
        let ids: Vec<i64> = store.load_runs().iter().map(|r| r.started_ms).collect();
        assert_eq!(ids, (4..=23).collect::<Vec<_>>());
    }

    #[test]
    fn a_damaged_run_does_not_hide_the_others() {
        let (t, store, _) = place();
        store.save_run(&run(1)).unwrap();
        std::fs::write(t.path().join("desk/flows/runs/zly.json"), "{").unwrap();
        assert_eq!(store.load_runs().len(), 1);
    }
}
