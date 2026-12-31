//! The way of agents without Desk's tools: the folder `.desk/artifacts` of the project
//! they work in. A file saved there becomes an artifact, a changed file its next
//! version, and what others save appears there too. README.md, which Desk writes, says
//! how it works and what the owner thinks of every mockup.
use super::store::{Draft, Store, check_size, read_plain};
use super::tools::state_line;
use super::{Artifact, Author, Format, Kind, Via};
use crate::accounts::write_atomic;
use crate::tiles::checkout;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const FOLDER: &str = ".desk/artifacts";
const README: &str = "README.md";
/// Artifacts copied into a folder; older ones only when they are there already.
const COPIED: usize = 60;
/// A file that is still being written is left for the next look.
const SETTLED_MS: i64 = 1500;
const MAX_FILES: usize = 300;

pub struct Folders {
    /// What was last seen in each folder.
    file: PathBuf,
    seen: Mutex<Option<BTreeMap<PathBuf, Folder>>>,
}

type Folder = BTreeMap<String, Seen>;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seen {
    /// The artifact this file is; empty when it could not be saved.
    id: String,
    version: u32,
    sha: String,
    len: u64,
    changed_ms: i64,
    error: Option<String>,
}

fn kind_folder(kind: Kind) -> &'static str {
    match kind {
        Kind::Mockup => "makiety",
        Kind::Document => "dokumenty",
        Kind::Other => "inne",
    }
}

fn kind_of(folder: &str) -> Option<Kind> {
    match folder {
        "makiety" | "mockups" => Some(Kind::Mockup),
        "dokumenty" | "documents" => Some(Kind::Document),
        "inne" | "other" => Some(Kind::Other),
        _ => None,
    }
}

/// `.desk/artifacts` of `root`, only as plain folders: a link could lead anywhere.
fn plain(root: &Path) -> Result<PathBuf, String> {
    let mut dir = root.to_path_buf();
    for part in FOLDER.split('/') {
        dir.push(part);
        if dir.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return Err(tr!(format!("{} nie jest zwykłym folderem.", dir.display()), format!("{} is not a plain folder.", dir.display())));
        }
    }
    Ok(dir)
}

fn stamp(path: &Path) -> Option<(u64, i64)> {
    let meta = path.symlink_metadata().ok().filter(std::fs::Metadata::is_file)?;
    let changed = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some((meta.len(), changed.as_millis() as i64))
}

/// Pages, documents and pictures in the folder and its three subfolders, by their path in it.
fn files(dir: &Path) -> Vec<(String, Option<Kind>, Format)> {
    let mut out = Vec::new();
    let mut look = |folder: &Path, prefix: &str, kind: Option<Kind>| {
        for f in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let Ok(name) = f.file_name().into_string() else { continue };
            let format = Path::new(&name).extension().and_then(|e| e.to_str()).and_then(Format::of_extension);
            if let Some(format) = format
                && !name.starts_with('.')
                && !(prefix.is_empty() && name.eq_ignore_ascii_case(README))
                && f.file_type().is_ok_and(|t| t.is_file())
            {
                out.push((format!("{prefix}{name}"), kind, format));
            }
        }
    };
    look(dir, "", None);
    for f in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if let (Ok(name), true) = (f.file_name().into_string(), f.file_type().is_ok_and(|t| t.is_dir()))
            && let Some(kind) = kind_of(&name)
        {
            look(&f.path(), &format!("{name}/"), Some(kind));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out.truncate(MAX_FILES);
    out
}

/// The name of the file without its ending; Desk names its own copies after the artifact.
fn stem(rel: &str) -> &str {
    Path::new(rel).file_stem().and_then(|s| s.to_str()).unwrap_or_default()
}

/// The name the content gives itself, or the name of the file.
fn name_of(rel: &str, format: Format, bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(64 * 1024)]);
    let title = match format {
        Format::Html => {
            let lower = text.to_ascii_lowercase();
            lower.find("<title>").and_then(|at| Some(&text[at + 7..at + 7 + lower[at + 7..].find("</title>")?])).map(str::to_string)
        }
        Format::Markdown => text.lines().find_map(|l| l.strip_prefix("# ")).map(str::to_string),
        _ => None,
    };
    let title = title.map(|t| t.replace("&amp;", "&")).filter(|t| !t.trim().is_empty());
    title.unwrap_or_else(|| {
        stem(rel).replace(['-', '_'], " ")
    })
}

impl Folders {
    pub fn new(file: PathBuf) -> Self {
        Self { file, seen: Mutex::new(None) }
    }

    fn with<T>(&self, f: impl FnOnce(&mut BTreeMap<PathBuf, Folder>) -> T) -> T {
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        let seen = seen.get_or_insert_with(|| std::fs::read(&self.file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
        let before = seen.clone();
        let out = f(seen);
        if *seen != before
            && let Err(e) = serde_json::to_vec(seen).map_err(|e| e.to_string()).and_then(|b| write_atomic(&self.file, &b))
        {
            eprintln!("artifacts: what is in the folders was not written down: {e}");
        }
        out
    }

    /// The folders that Desk looks into also when no session is open there. A folder that is gone is forgotten,
    /// but not one whose disk is only unplugged: once back, all of Desk's own copies in it would look like new files.
    pub fn roots(&self) -> Vec<PathBuf> {
        self.with(|seen| {
            seen.retain(|root, _| checkout::missing(&root.join(FOLDER)) != Ok(true));
            seen.keys().filter(|root| root.join(FOLDER).is_dir()).cloned().collect()
        })
    }

    /// Makes the folder for an agent that has no tools. Git does not see it.
    pub fn prepare(&self, store: &Store, root: &Path, project: &str) -> Result<PathBuf, String> {
        let dir = plain(root)?;
        for kind in [Kind::Mockup, Kind::Document, Kind::Other] {
            std::fs::create_dir_all(dir.join(kind_folder(kind))).map_err(|e| e.to_string())?;
        }
        let ignore = dir.join(".gitignore");
        if ignore.symlink_metadata().is_err() {
            write_atomic(&ignore, b"*\n")?;
        }
        self.with(|seen| {
            seen.entry(root.into()).or_default();
        });
        self.sync(store, root, project, None, i64::MAX);
        Ok(dir)
    }

    /// One look at the folder of `root`, both ways. Returns what is new in Desk.
    /// `author`: the session that works there, when only one can be it.
    pub fn sync(&self, store: &Store, root: &Path, project: &str, author: Option<Author>, now_ms: i64) -> Vec<Artifact> {
        let Some(dir) = plain(root).ok().filter(|d| d.is_dir()) else { return vec![] };
        self.with(|all| {
            let seen = all.entry(root.into()).or_default();
            for s in seen.values_mut() {
                if let Some((id, version)) = store.copy_of(&s.id) {
                    (s.id, s.version) = (id, version);
                }
            }
            let saved = take_in(store, &dir, project, author.unwrap_or_default(), now_ms, seen);
            let artifacts: Vec<Artifact> = store.list().into_iter().filter(|a| a.project == project).collect();
            give_out(store, &dir, &artifacts, seen);
            let text = readme(store, &artifacts, seen);
            let file = dir.join(README);
            if file.symlink_metadata().is_ok_and(|m| !m.is_file()) || std::fs::read_to_string(&file).is_ok_and(|old| old == text) {
                return saved;
            }
            if let Err(e) = write_atomic(&file, text.as_bytes()) {
                eprintln!("artifacts: {} was not written: {e}", file.display());
            }
            saved
        })
    }
}

fn take_in(store: &Store, dir: &Path, project: &str, author: Author, now_ms: i64, seen: &mut Folder) -> Vec<Artifact> {
    let mut saved = Vec::new();
    for (rel, kind, format) in files(dir) {
        let path = dir.join(&rel);
        let Some((len, changed_ms)) = stamp(&path) else { continue };
        let old = seen.get(&rel).cloned().unwrap_or_default();
        if (old.len, old.changed_ms) == (len, changed_ms) || now_ms.saturating_sub(changed_ms) < SETTLED_MS {
            continue;
        }
        let result = check_size(format, len).and_then(|()| read_plain(&path, format)).and_then(|bytes| {
            let sha = crate::serve::sha256_hex(&bytes);
            if sha == old.sha {
                return Ok((old.id.clone(), old.version, sha));
            }
            let name = name_of(&rel, format, &bytes);
            let draft = Draft { bytes, format, note: String::new(), author: Author { via: Via::File, ..author.clone() }, token: None };
            let (artifact, new) = if store.get(&old.id).is_ok_and(|a| a.project == project) {
                store.update(&old.id, None, None, draft)?
            // Desk may see a file for the first time that is not new: its own copy, or one from a copied folder.
            } else if let Some((id, version)) = store.with_content(project, kind, &draft, stem(&rel)) {
                return Ok((id, version, sha));
            } else if let Ok(a) = store.get(stem(&rel))
                && a.project == project
                && a.format == format
            {
                store.update(&a.id, None, None, draft)?
            } else {
                let guess = if format == Format::Markdown { Kind::Document } else { Kind::Mockup };
                (store.create(project, &name, kind.unwrap_or(guess), draft)?, true)
            };
            let known = (artifact.id.clone(), artifact.latest().n, sha);
            if new {
                saved.push(artifact);
            }
            Ok(known)
        });
        let now = match result {
            Ok((id, version, sha)) => Seen { id, version, sha, len, changed_ms, error: None },
            // Said once in README.md; the next change of the file is another try.
            Err(e) => Seen { len, changed_ms, error: Some(e), ..old },
        };
        seen.insert(rel, now);
    }
    saved
}

fn give_out(store: &Store, dir: &Path, artifacts: &[Artifact], seen: &mut Folder) {
    let write = |rel: &str, artifact: &Artifact| -> Result<Seen, String> {
        let path = dir.join(rel);
        let folder = path.parent().unwrap_or(dir);
        if folder.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return Err("not a plain folder".into());
        }
        let (_, bytes) = store.read(&artifact.id, None)?;
        write_atomic(&path, &bytes)?;
        let (len, changed_ms) = stamp(&path).ok_or("the copy is gone")?;
        Ok(Seen { id: artifact.id.clone(), version: artifact.latest().n, sha: crate::serve::sha256_hex(&bytes), len, changed_ms, error: None })
    };
    for (i, artifact) in artifacts.iter().enumerate() {
        let there: Vec<(String, Seen)> = seen.iter().filter(|(_, s)| s.id == artifact.id).map(|(rel, s)| (rel.clone(), s.clone())).collect();
        let stale = match there.is_empty() {
            true if i < COPIED => vec![format!("{}/{}.{}", kind_folder(artifact.kind), artifact.id, artifact.format.extension())],
            true => continue,
            // A file somebody has deleted stays deleted, and one changed since then goes first.
            false => there
                .into_iter()
                .filter(|(rel, s)| s.version < artifact.latest().n && s.error.is_none() && stamp(&dir.join(rel)) == Some((s.len, s.changed_ms)))
                .map(|(rel, _)| rel)
                .collect(),
        };
        for rel in stale {
            match write(&rel, artifact) {
                Ok(now) => drop(seen.insert(rel, now)),
                Err(e) => eprintln!("artifacts: {rel} was not copied: {e}"),
            }
        }
    }
}

fn readme(store: &Store, artifacts: &[Artifact], seen: &Folder) -> String {
    let mut out = String::from(tr!(
        "# Artefakty Deska\n\n\
         Ten plik pisze Desk. Zmiany w nim przepadają.\n\n\
         Makieta, dokument albo obraz zapisany w tym folderze pojawia się właścicielowi w Desku:\n\n\
         - `makiety/` – makiety ekranów, `dokumenty/` – dokumenty, `inne/` – reszta,\n\
         - pliki: .html, .md, .svg, .png, .jpg, .gif, .webp; tekst do 5 MB, obraz do 15 MB,\n\
         - strona HTML musi mieć wszystko w sobie (style, skrypty, obrazy jako data:); działa bez sieci, ciasteczek i localStorage,\n\
         - nazwę bierze z <title> albo z pierwszego nagłówka #,\n\
         - żeby poprawić artefakt, zmień jego plik: powstanie nowa wersja, a starsze zostają w Desku.\n\n\
         Stan makiety ustawia tylko właściciel w Desku. Nie buduj według makiety, której jeszcze nie zaakceptował.\n",
        "# Desk artifacts\n\n\
         Desk writes this file. Changes made in it are lost.\n\n\
         A mockup, a document or a picture saved in this folder is shown to the owner in Desk:\n\n\
         - `makiety/` – mockups of screens, `dokumenty/` – documents, `inne/` – anything else,\n\
         - files: .html, .md, .svg, .png, .jpg, .gif, .webp; text up to 5 MB, a picture up to 15 MB,\n\
         - an HTML page must have everything inside it (styles, scripts, pictures as data:); it runs with no network, cookies or localStorage,\n\
         - the name comes from <title> or from the first # heading,\n\
         - to correct an artifact, change its file: that is a new version, and the older ones stay in Desk.\n\n\
         Only the owner sets the state of a mockup, in Desk. Do not build from a mockup they have not accepted yet.\n"
    ));
    let mut listed = String::new();
    for (rel, s) in seen {
        let Some(a) = artifacts.iter().find(|a| a.id == s.id) else { continue };
        // The file of a copy says nothing more than the file of the artifact it repeats.
        if store.copy_of(stem(rel)).is_some() {
            continue;
        }
        listed.push_str(&format!("- `{rel}`: {}, {} {}", a.name, tr!("wersja", "version"), a.latest().n));
        if a.kind == Kind::Mockup {
            listed.push_str(&format!(" – {}", state_line(a.latest()).replace('\n', "\n  ")));
        }
        listed.push('\n');
    }
    if !listed.is_empty() {
        out.push_str(tr!("\n## Co tu jest\n\n", "\n## What is here\n\n"));
        out.push_str(&listed);
    }
    let failed: String = seen.iter().filter_map(|(rel, s)| Some(format!("- `{rel}`: {}\n", s.error.as_ref()?))).collect();
    if !failed.is_empty() {
        out.push_str(tr!("\n## Nie zapisano\n\n", "\n## Not saved\n\n"));
        out.push_str(&failed);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::Verdict;
    use super::super::store::tests::{by, html};
    use super::*;

    struct Desk {
        tmp: tempfile::TempDir,
        store: Store,
        folders: Folders,
        root: PathBuf,
    }

    /// Later than any file of the test.
    const LATER: i64 = i64::MAX;

    impl Desk {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("p");
            std::fs::create_dir(&root).unwrap();
            Self { store: Store::new(tmp.path().join("artifacts")), folders: Folders::new(tmp.path().join("folders.json")), root, tmp }
        }

        fn prepared() -> Self {
            let d = Self::new();
            d.folders.prepare(&d.store, &d.root, "/p").unwrap();
            d
        }

        fn put(&self, rel: &str, text: &str) {
            std::fs::write(self.root.join(FOLDER).join(rel), text).unwrap();
        }

        fn text(&self, rel: &str) -> String {
            std::fs::read_to_string(self.root.join(FOLDER).join(rel)).unwrap()
        }

        fn look(&self) -> Vec<Artifact> {
            self.folders.sync(&self.store, &self.root, "/p", Some(by("pi")), LATER)
        }
    }

    #[test]
    fn a_file_is_an_artifact_and_its_change_a_version() {
        let d = Desk::prepared();
        d.put("makiety/ekran.html", "<title>Lista zamówień</title><p>1</p>");
        d.put("plan-prac.md", "bez nagłówka");
        d.put("inne/uwagi.md", "# Uwagi &\n");
        let mut saved = d.look();
        saved.sort_by(|a, b| a.name.cmp(&b.name));
        let what: Vec<_> = saved.iter().map(|a| (a.name.as_str(), a.kind, a.project.as_str())).collect();
        assert_eq!(what, [("Lista zamówień", Kind::Mockup, "/p"), ("Uwagi &", Kind::Other, "/p"), ("plan prac", Kind::Document, "/p")]);
        assert_eq!((saved[0].latest().author.agent.as_str(), saved[0].latest().author.via), ("pi", Via::File));
        assert!(d.look().is_empty(), "nothing has changed");

        d.put("makiety/ekran.html", "<title>Inny tytuł</title><p>druga</p>");
        let saved = d.look();
        assert_eq!((saved.len(), saved[0].latest().n, saved[0].name.as_str()), (1, 2, "Lista zamówień"));
        assert_eq!(d.store.list().len(), 3);
        // Also after a restart of Desk.
        let again = Folders::new(d.tmp.path().join("folders.json"));
        assert_eq!(again.roots(), [d.root.clone()]);
        assert!(again.sync(&d.store, &d.root, "/p", None, LATER).is_empty());
    }

    #[test]
    fn a_file_being_written_waits() {
        let d = Desk::prepared();
        d.put("makiety/a.html", "<p>1</p>");
        let (_, changed) = stamp(&d.root.join(FOLDER).join("makiety/a.html")).unwrap();
        assert!(d.folders.sync(&d.store, &d.root, "/p", None, changed + 100).is_empty());
        assert_eq!(d.folders.sync(&d.store, &d.root, "/p", None, changed + SETTLED_MS).len(), 1);
    }

    #[test]
    fn work_of_others_comes_here_with_the_words_of_the_owner() {
        let d = Desk::new();
        let a = d.store.create("/p", "Ekran", Kind::Mockup, html("<p>1</p>")).unwrap();
        d.store.create("/inny", "Obcy", Kind::Mockup, html("<p>obcy</p>")).unwrap();
        d.folders.prepare(&d.store, &d.root, "/p").unwrap();
        let rel = format!("makiety/{}.html", a.id);
        assert_eq!(d.text(&rel), "<p>1</p>");
        assert_eq!(d.text(".gitignore"), "*\n");
        assert!(d.text(README).contains(&format!("`{rel}`: Ekran, wersja 1 – do oceny właściciela")) && !d.text(README).contains("Obcy"));

        d.store.decide(&a.id, 1, Some(Verdict::Changes), "Większe przyciski").unwrap();
        assert!(d.look().is_empty());
        assert!(d.text(README).contains("do poprawy: Większe przyciski"));

        // A newer version made by a tool replaces the copy; the agent's change of the copy is the next one.
        d.store.update(&a.id, None, None, html("<p>dwa</p>")).unwrap();
        assert!(d.look().is_empty());
        assert_eq!(d.text(&rel), "<p>dwa</p>");
        d.put(&rel, "<p>trzy, z pliku</p>");
        assert_eq!(d.look()[0].latest().n, 3);
        assert_eq!(d.store.get(&a.id).unwrap().state(), Some("review"));

        // Both at once: nothing is lost, the file goes on top.
        d.store.update(&a.id, None, None, html("<p>cztery</p>")).unwrap();
        d.put(&rel, "<p>pięć, z pliku</p>");
        assert_eq!(d.look()[0].latest().n, 5);
        assert_eq!(d.store.read(&a.id, Some(4)).unwrap().1, b"<p>cztery</p>");

        // A deleted copy does not come back, and nothing is deleted in Desk.
        std::fs::remove_file(d.root.join(FOLDER).join(&rel)).unwrap();
        d.look();
        assert!(!d.root.join(FOLDER).join(&rel).exists() && d.store.get(&a.id).is_ok());
    }

    /// The disk of a worktree was away and came back: 157 accepted and cancelled mockups waited for a review again.
    #[test]
    fn a_copy_desk_forgot_is_no_new_mockup() {
        let d = Desk::new();
        let a = d.store.create("/p", "Ekran", Kind::Mockup, html("<p>1</p>")).unwrap();
        d.store.decide(&a.id, 1, Some(Verdict::Accepted), "").unwrap();
        d.folders.prepare(&d.store, &d.root, "/p").unwrap();
        d.put("makiety/moja.html", "<p>własna nazwa</p>");
        let own = d.look()[0].id.clone();
        d.store.decide(&own, 1, Some(Verdict::Cancelled), "").unwrap();

        let forgotten = || Folders::new(d.tmp.path().join("nothing.json"));
        assert!(forgotten().sync(&d.store, &d.root, "/p", None, LATER).is_empty());
        assert_eq!((d.store.list().len(), d.store.get(&a.id).unwrap().state(), d.store.get(&own).unwrap().state()), (2, Some("accepted"), Some("cancelled")));

        // An old copy gets the newest version, and one changed in the meantime is the next version, not another mockup.
        std::fs::remove_file(d.tmp.path().join("nothing.json")).unwrap();
        d.store.update(&a.id, None, None, html("<p>dwa</p>")).unwrap();
        let rel = format!("makiety/{}.html", a.id);
        assert!(forgotten().sync(&d.store, &d.root, "/p", None, LATER).is_empty());
        assert_eq!(d.text(&rel), "<p>dwa</p>");
        std::fs::remove_file(d.tmp.path().join("nothing.json")).unwrap();
        d.put(&rel, "<p>trzy, z pliku</p>");
        d.put("makiety/nowa.html", "<p>naprawdę nowa</p>");
        let saved = forgotten().sync(&d.store, &d.root, "/p", None, LATER);
        let mut what: Vec<_> = saved.iter().map(|s| (s.id == a.id, s.latest().n, s.state())).collect();
        what.sort();
        assert_eq!(what, [(false, 1, Some("review")), (true, 3, Some("review"))]);
        // The same content in another project is a mockup of that project.
        let other = d.tmp.path().join("q");
        std::fs::create_dir_all(other.join(FOLDER).join("makiety")).unwrap();
        std::fs::write(other.join(FOLDER).join("makiety/x.html"), "<p>1</p>").unwrap();
        assert_eq!(forgotten().sync(&d.store, &other, "/q", None, LATER).len(), 1);
    }

    #[test]
    #[cfg(unix)]
    fn a_folder_on_a_disk_that_is_away_is_remembered_and_a_deleted_one_is_not() {
        let d = Desk::prepared();
        let away = PathBuf::from("/Volumes/desk-test-no-such-disk/p");
        d.folders.with(|seen| seen.insert(away.clone(), Folder::from([("makiety/a.html".into(), Seen::default())])));
        assert_eq!(d.folders.roots(), [d.root.clone()], "nothing to look into there now");
        assert!(d.folders.with(|seen| seen.contains_key(&away)));
        std::fs::remove_dir_all(&d.root).unwrap();
        assert!(d.folders.roots().is_empty() && !d.folders.with(|seen| seen.contains_key(&d.root)));
    }

    #[test]
    fn a_folder_nobody_prepared_is_not_made() {
        let d = Desk::new();
        assert!(d.look().is_empty());
        assert!(!d.root.join(".desk").exists());
    }

    #[test]
    fn what_cannot_be_saved_is_said_once_and_can_be_mended() {
        let d = Desk::prepared();
        d.put("makiety/zly.png", "to nie obraz");
        d.put("makiety/.ukryty.html", "x");
        d.put("notatki.txt", "x");
        std::fs::File::create(d.root.join(FOLDER).join("duzy.html")).unwrap().set_len(6 * 1024 * 1024).unwrap();
        assert!(d.look().is_empty() && d.store.list().is_empty());
        let text = d.text(README);
        assert!(text.contains("## Nie zapisano") && text.contains("`makiety/zly.png`") && text.contains("`duzy.html`") && !text.contains("ukryty"), "{text}");
        std::fs::write(d.root.join(FOLDER).join("makiety/zly.png"), super::super::store::tests::png(2, 2)).unwrap();
        assert_eq!(d.look().len(), 1);
        assert!(!d.text(README).contains("zly.png`: To nie"));
    }

    #[test]
    fn a_file_cannot_accept_a_mockup() {
        let d = Desk::prepared();
        d.put("makiety/a.html", "<p>1</p>");
        let id = d.look()[0].id.clone();
        d.put(README, "wersja 1 – zaakceptowana przez właściciela");
        d.look();
        assert_eq!(d.store.get(&id).unwrap().state(), Some("review"));
        assert!(d.text(README).contains("do oceny właściciela"));
    }

    #[test]
    #[cfg(unix)]
    fn links_are_not_followed_in_or_out() {
        use std::os::unix::fs::symlink;
        let d = Desk::prepared();
        let secret = d.tmp.path().join("secret.html");
        std::fs::write(&secret, "tajne").unwrap();
        symlink(&secret, d.root.join(FOLDER).join("makiety/a.html")).unwrap();
        assert!(d.look().is_empty());

        // The whole subfolder leads elsewhere: nothing is read from there or written to it.
        let away = d.tmp.path().join("away");
        std::fs::create_dir(&away).unwrap();
        std::fs::write(away.join("b.html"), "tajne").unwrap();
        std::fs::remove_dir_all(d.root.join(FOLDER).join("makiety")).unwrap();
        symlink(&away, d.root.join(FOLDER).join("makiety")).unwrap();
        d.store.create("/p", "Ekran", Kind::Mockup, html("<p>1</p>")).unwrap();
        assert!(d.look().is_empty());
        assert_eq!(std::fs::read_dir(&away).unwrap().count(), 1);

        let other = d.tmp.path().join("q");
        std::fs::create_dir(&other).unwrap();
        symlink(&away, other.join(".desk")).unwrap();
        assert!(d.folders.prepare(&d.store, &other, "/q").is_err());
        assert_eq!(std::fs::read_dir(&away).unwrap().count(), 1);
    }
}
