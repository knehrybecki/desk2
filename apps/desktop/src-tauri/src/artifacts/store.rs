//! Files of the artifacts, in Desk's own folder: `artifacts/<id>/meta.json` and
//! one file for each version. Nobody but Desk names a file here.
use super::{Artifact, Author, Decision, Format, Kind, News, Told, Verdict, Version, Via, Waits};
use crate::accounts::write_atomic;
use crate::automations::{redact, redact_markup};
use crate::flow::def::slug;
use crate::orchestrator::safe_id;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const MAX_TEXT: usize = 5 * 1024 * 1024;
pub const MAX_IMAGE: usize = 15 * 1024 * 1024;
pub const MAX_NAME: usize = 120;
pub const MAX_NOTE: usize = 4000;
const MAX_SIDE: u32 = 16_384;
const MAX_VERSIONS: usize = 200;
/// All versions of all artifacts together.
const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;

pub struct Store {
    dir: PathBuf,
    /// Read from the disk at the first use; every change goes to the disk first.
    all: Mutex<Option<BTreeMap<String, Artifact>>>,
    /// Artifacts that only repeat another one (`set_copies_aside`): which one, and which of its versions.
    copies: OnceLock<BTreeMap<String, (String, u32)>>,
    max_total: u64,
    max_versions: usize,
}

/// What somebody wants to save.
pub struct Draft {
    pub bytes: Vec<u8>,
    pub format: Format,
    pub note: String,
    pub author: Author,
    /// The key of the calling session, which must not stay in a page.
    pub token: Option<String>,
}

/// A content ready to be written down.
struct Checked {
    bytes: Vec<u8>,
    masked: bool,
    sha: String,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn mb(bytes: u64) -> String {
    format!("{} MB", bytes / 1024 / 1024)
}

/// Whether a content of this size may be saved at all; asked before a file is read.
pub fn check_size(format: Format, size: u64) -> Result<(), String> {
    let most = if format.is_text() { MAX_TEXT } else { MAX_IMAGE } as u64;
    if size > most {
        let most = mb(most);
        return Err(tr!(
            format!("Za duży plik: artefakt tego rodzaju może mieć najwyżej {most}."),
            format!("Too large: an artifact of this format can have at most {most}.")
        ));
    }
    Ok(())
}

fn check(draft: &Draft) -> Result<Checked, String> {
    check_size(draft.format, draft.bytes.len() as u64)?;
    if draft.bytes.iter().all(u8::is_ascii_whitespace) {
        return Err(tr!("Artefakt jest pusty.", "The artifact is empty.").into());
    }
    let (bytes, masked) = if draft.format.is_text() {
        let text = std::str::from_utf8(&draft.bytes)
            .ok()
            .filter(|t| !t.contains('\0'))
            .ok_or_else(|| tr!("To nie jest tekst w UTF-8.", "This is not UTF-8 text.").to_string())?;
        if draft.format == Format::Svg && !text.contains("<svg") {
            return Err(tr!("W pliku SVG nie ma znacznika <svg>.", "The SVG file has no <svg> tag.").into());
        }
        let covered = redact_markup(text, draft.token.as_deref());
        let masked = covered != text;
        (covered.into_bytes(), masked)
    } else {
        check_image(draft.format, &draft.bytes)?;
        (draft.bytes.clone(), false)
    };
    let sha = crate::serve::sha256_hex(&bytes);
    Ok(Checked { bytes, masked, sha })
}

/// The picture is what its name says, and does not unpack into something enormous.
pub(crate) fn check_image(format: Format, bytes: &[u8]) -> Result<(), String> {
    use image::ImageFormat as I;
    let expected = match format {
        Format::Png => I::Png,
        Format::Jpeg => I::Jpeg,
        Format::Gif => I::Gif,
        _ => I::WebP,
    };
    let bad = || tr!("To nie jest poprawny obraz tego rodzaju.", "This is not a valid picture of this format.").to_string();
    if image::guess_format(bytes).ok() != Some(expected) {
        return Err(bad());
    }
    let (w, h) = image::ImageReader::with_format(std::io::Cursor::new(bytes), expected).into_dimensions().map_err(|_| bad())?;
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || u64::from(w) * u64::from(h) > 100_000_000 {
        return Err(tr!(format!("Obraz jest za duży: {w} × {h} pikseli."), format!("The picture is too large: {w} × {h} pixels.")));
    }
    Ok(())
}

/// One line without secrets and control characters.
fn line(text: &str, most: usize) -> String {
    let flat: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    redact(&flat).split_whitespace().collect::<Vec<_>>().join(" ").chars().take(most).collect()
}

fn paragraph(text: &str, most: usize) -> String {
    let clean: String = text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
    redact(clean.trim()).chars().take(most).collect()
}

fn missing(id: &str) -> String {
    tr!(format!("Nie ma artefaktu „{id}”."), format!("There is no artifact \"{id}\"."))
}

/// The newest version with this content.
fn version_with(a: &Artifact, sha: &str) -> Option<u32> {
    a.versions.iter().rev().find(|v| v.sha == sha).map(|v| v.n)
}

/// Takes out of `all` the artifacts that Desk made of its own copies: a file that repeats a version of an older
/// artifact, and that nobody has worked on or decided about since. Until 2.0.24 every copy in a worktree came
/// back like that, to be reviewed again, when the disk of the worktree had been away. Their files stay on the disk.
fn set_copies_aside(all: &mut BTreeMap<String, Artifact>) -> BTreeMap<String, (String, u32)> {
    let mut order: Vec<&Artifact> = all.values().collect();
    order.sort_by(|a, b| (a.created_ms, &a.id).cmp(&(b.created_ms, &b.id)));
    // By the project, the kind, the format and the content: the oldest artifact that has it, and its newest such version.
    let mut first: HashMap<(&str, u8, &str, String), (&str, u32)> = HashMap::new();
    let mut copies = BTreeMap::new();
    for a in order {
        let key = |v: &Version| (a.project.as_str(), a.kind as u8, a.format.extension(), v.sha.clone());
        let latest = a.latest();
        let untouched = a.versions.len() == 1 && latest.author.via == Via::File && latest.decision.is_none() && a.news.is_none();
        if let Some((of, n)) = first.get(&key(latest)).filter(|_| untouched) {
            copies.insert(a.id.clone(), (of.to_string(), *n));
            continue;
        }
        for v in &a.versions {
            let known = first.entry(key(v)).or_insert((a.id.as_str(), v.n));
            if known.0 == a.id {
                known.1 = v.n;
            }
        }
    }
    drop(first);
    all.retain(|id, _| !copies.contains_key(id));
    copies
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, all: Mutex::new(None), copies: OnceLock::new(), max_total: MAX_TOTAL, max_versions: MAX_VERSIONS }
    }

    #[cfg(test)]
    pub fn with_limits(dir: PathBuf, max_total: u64, max_versions: usize) -> Self {
        Self { max_total, max_versions, ..Self::new(dir) }
    }

    /// The artifact that `id` only repeats, and the version it repeats.
    pub fn copy_of(&self, id: &str) -> Option<(String, u32)> {
        self.with(|_| ());
        self.copies.get()?.get(id).cloned()
    }

    /// The ids that only repeat another artifact.
    pub fn copies(&self) -> Vec<String> {
        self.with(|_| ());
        self.copies.get().map(|c| c.keys().cloned().collect()).unwrap_or_default()
    }

    /// Conversations and files may still name a copy: it leads to the artifact it repeats.
    fn real(&self, id: &str) -> String {
        self.copy_of(id).map_or_else(|| id.into(), |(of, _)| of)
    }

    /// The artifact of the project that already has this content, and in which version; `named` goes before others.
    pub fn with_content(&self, project: &str, kind: Option<Kind>, draft: &Draft, named: &str) -> Option<(String, u32)> {
        let sha = check(draft).ok()?.sha;
        let named = self.real(named);
        self.with(|all| {
            let fits = all.values().filter(|a| a.project == project && a.format == draft.format && kind.is_none_or(|k| k == a.kind));
            let same = fits.filter_map(|a| Some((a, version_with(a, &sha)?)));
            same.min_by_key(|(a, _)| (a.id != named, a.created_ms)).map(|(a, n)| (a.id.clone(), n))
        })
    }

    fn with<T>(&self, f: impl FnOnce(&mut BTreeMap<String, Artifact>) -> T) -> T {
        let mut all = self.all.lock().unwrap_or_else(|e| e.into_inner());
        f(all.get_or_insert_with(|| self.load()))
    }

    fn load(&self) -> BTreeMap<String, Artifact> {
        let folders = std::fs::read_dir(&self.dir).into_iter().flatten().flatten();
        let mut all = folders
            .filter_map(|f| {
                let id = f.file_name().into_string().ok().filter(|id| safe_id(id))?;
                let read = std::fs::read(f.path().join("meta.json")).ok()?;
                let artifact: Artifact = serde_json::from_slice(&read)
                    .inspect_err(|e| eprintln!("artifacts: {id} cannot be read: {e}"))
                    .ok()?;
                (artifact.id == id && !artifact.versions.is_empty()).then_some((id, artifact))
            })
            .collect();
        let _ = self.copies.set(set_copies_aside(&mut all));
        all
    }

    pub(crate) fn file(&self, id: &str, n: u32, format: Format) -> Result<PathBuf, String> {
        if !safe_id(id) {
            return Err(missing(&line(id, 80)));
        }
        Ok(self.dir.join(id).join(format!("{n}.{}", format.extension())))
    }

    /// The content first: a crash between the two leaves a file nobody names, never a version without one.
    fn write(&self, artifact: &Artifact, content: Option<&[u8]>) -> Result<(), String> {
        let file = self.file(&artifact.id, artifact.latest().n, artifact.format)?;
        let folder = file.parent().unwrap_or(&self.dir);
        if folder.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return Err(tr!("Folder artefaktu nie jest zwykłym folderem.", "The folder of the artifact is not a plain folder.").into());
        }
        if let Some(bytes) = content {
            write_atomic(&file, bytes)?;
        }
        write_atomic(&folder.join("meta.json"), &serde_json::to_vec_pretty(artifact).map_err(|e| e.to_string())?)
    }

    fn room(&self, all: &BTreeMap<String, Artifact>, more: u64) -> Result<(), String> {
        let used: u64 = all.values().flat_map(|a| &a.versions).map(|v| v.size).sum();
        if used + more > self.max_total {
            return Err(tr!(
                format!("Artefakty zajmują już {} i nie ma miejsca na następny. Powiedz o tym właścicielowi.", mb(used)),
                format!("The artifacts already take {} and there is no room for another. Tell the owner.", mb(used))
            ));
        }
        Ok(())
    }

    pub fn create(&self, project: &str, name: &str, kind: Kind, draft: Draft) -> Result<Artifact, String> {
        let name = line(name, MAX_NAME);
        if name.is_empty() {
            return Err(tr!("Podaj nazwę artefaktu.", "Give the artifact a name.").into());
        }
        let checked = check(&draft)?;
        self.with(|all| {
            self.room(all, checked.bytes.len() as u64)?;
            let base: String = slug(&name).chars().take(40).collect();
            let base = if base.is_empty() { "artefakt".to_string() } else { base };
            let id = std::iter::repeat_with(|| format!("{}-{:06x}", base.trim_matches(['-', '_']), rand::random::<u32>() & 0xff_ffff))
                .find(|id| !all.contains_key(id) && !self.dir.join(id).exists())
                .expect("an endless iterator");
            let now = now_ms();
            let artifact = Artifact {
                id: id.clone(),
                name,
                kind,
                format: draft.format,
                project: project.into(),
                created_ms: now,
                versions: vec![version(1, now, &draft, &checked, None)],
                news: None,
            };
            self.write(&artifact, Some(&checked.bytes))?;
            all.insert(id, artifact.clone());
            Ok(artifact)
        })
    }

    /// A new version, or `false` when the content is the same as the latest one.
    /// `base`: the version the author worked on, when they said it.
    pub fn update(&self, id: &str, base: Option<u32>, name: Option<&str>, draft: Draft) -> Result<(Artifact, bool), String> {
        let checked = check(&draft)?;
        let id = &self.real(id);
        self.with(|all| {
            let old = all.get(id).ok_or_else(|| missing(&line(id, 80)))?;
            if old.format != draft.format {
                return Err(tr!(
                    format!("Ten artefakt jest w formacie {}. Inny format zapisz jako nowy artefakt.", old.format.extension()),
                    format!("This artifact is in the format {}. Save another format as a new artifact.", old.format.extension())
                ));
            }
            let latest = old.latest().n;
            if base.is_some_and(|b| b != latest) {
                return Err(tr!(
                    format!("Ktoś zapisał w międzyczasie wersję {latest}. Przeczytaj ją i dołącz swoje zmiany."),
                    format!("Somebody has saved version {latest} in the meantime. Read it and add your changes to it.")
                ));
            }
            let name = name.map(|n| line(n, MAX_NAME)).filter(|n| !n.is_empty());
            let mut artifact = old.clone();
            artifact.name = name.unwrap_or(artifact.name);
            let new = old.latest().sha != checked.sha;
            if new {
                self.add(all, &mut artifact, &draft, &checked, None)?;
            } else if artifact.name != old.name {
                self.write(&artifact, None)?;
            }
            all.insert(id.into(), artifact.clone());
            Ok((artifact, new))
        })
    }

    fn add(&self, all: &BTreeMap<String, Artifact>, artifact: &mut Artifact, draft: &Draft, checked: &Checked, from: Option<u32>) -> Result<(), String> {
        let most = self.max_versions;
        if artifact.versions.len() >= most {
            return Err(tr!(
                format!("Ten artefakt ma już {most} wersji. Zapisz dalszą pracę jako nowy."),
                format!("This artifact already has {most} versions. Save further work as a new one.")
            ));
        }
        self.room(all, checked.bytes.len() as u64)?;
        let next = artifact.latest().n + 1;
        artifact.versions.push(version(next, now_ms(), draft, checked, from));
        self.write(artifact, Some(&checked.bytes))
    }

    /// The older version again, as the newest one: nothing in between is lost.
    pub fn restore(&self, id: &str, n: u32, author: Author) -> Result<Artifact, String> {
        let (artifact, bytes) = self.read(id, Some(n))?;
        if artifact.latest().n == n {
            return Err(tr!(format!("Wersja {n} jest już najnowsza."), format!("Version {n} already is the newest.")));
        }
        let draft = Draft { bytes, format: artifact.format, note: String::new(), author, token: None };
        let checked = check(&draft)?;
        let id = &artifact.id;
        self.with(|all| {
            let mut artifact = all.get(id).cloned().ok_or_else(|| missing(&line(id, 80)))?;
            self.add(all, &mut artifact, &draft, &checked, Some(n))?;
            all.insert(id.into(), artifact.clone());
            Ok(artifact)
        })
    }

    /// The owner's decision about the version they were looking at. No tool of an agent leads here.
    pub fn decide(&self, id: &str, n: u32, verdict: Option<Verdict>, note: &str) -> Result<Artifact, String> {
        let note = paragraph(note, MAX_NOTE);
        if verdict == Some(Verdict::Changes) && note.is_empty() {
            return Err(tr!("Napisz, co poprawić.", "Write what to change.").into());
        }
        let id = &self.real(id);
        self.with(|all| {
            let mut artifact = all.get(id).cloned().ok_or_else(|| missing(&line(id, 80)))?;
            if artifact.kind != Kind::Mockup {
                return Err(tr!("Ocenia się tylko makiety.", "Only mockups are reviewed.").into());
            }
            if artifact.latest().n != n {
                return Err(tr!(
                    "W międzyczasie powstała nowsza wersja. Obejrzyj ją, zanim zdecydujesz.",
                    "A newer version has been saved in the meantime. Look at it before you decide."
                )
                .into());
            }
            let latest = artifact.versions.last_mut().expect("an artifact has a version");
            let known = latest.decision.as_ref().is_some_and(|d| d.told.is_some()) || artifact.news.as_ref().is_some_and(|w| w.n == n && w.known);
            latest.decision = verdict.map(|verdict| Decision { verdict, note: note.clone(), at_ms: now_ms(), told: None });
            // Taken back before any session knew it: then there is nothing to say.
            artifact.news = (verdict.is_some() || known).then(|| news(n, verdict, note, known));
            self.write(&artifact, None)?;
            all.insert(id.into(), artifact.clone());
            Ok(artifact)
        })
    }

    /// The decisions no session knows yet.
    pub fn with_news(&self) -> Vec<(Artifact, News)> {
        self.with(|all| all.values().filter_map(|a| Some((a.clone(), a.news.clone()?))).collect())
    }

    /// A session has got `sent`. `None`: there is nothing new for the window.
    pub fn news_told(&self, id: &str, sent: &News, told: Told) -> Result<Option<Artifact>, String> {
        self.change(id, |a| {
            if a.news.as_ref().is_some_and(|now| now.key == sent.key) {
                a.news = None;
                if let Some(d) = a.versions.iter_mut().find(|v| v.n == sent.n).and_then(|v| v.decision.as_mut()) {
                    d.told = Some(told);
                }
            } else {
                overtaken(a, sent);
            }
        })
    }

    /// The message `sent` could not go out. `unsure`: it may have, and nobody confirmed it.
    pub fn news_waits(&self, id: &str, sent: &News, why: Waits, unsure: bool) -> Result<Option<Artifact>, String> {
        self.change(id, |a| {
            if let Some(news) = a.news.as_mut().filter(|now| now.key == sent.key) {
                news.waits = Some(why);
                news.known |= unsure;
            } else if unsure {
                overtaken(a, sent);
            }
        })
    }

    fn change(&self, id: &str, work: impl FnOnce(&mut Artifact)) -> Result<Option<Artifact>, String> {
        self.with(|all| {
            let old = all.get(id).ok_or_else(|| missing(&line(id, 80)))?;
            let mut artifact = old.clone();
            work(&mut artifact);
            if artifact == *old {
                return Ok(None);
            }
            self.write(&artifact, None)?;
            all.insert(id.into(), artifact.clone());
            Ok(Some(artifact))
        })
    }

    pub fn get(&self, id: &str) -> Result<Artifact, String> {
        let real = self.real(id);
        self.with(|all| all.get(&real).cloned()).ok_or_else(|| missing(&line(id, 80)))
    }

    /// The most recently changed first.
    pub fn list(&self) -> Vec<Artifact> {
        let mut all: Vec<Artifact> = self.with(|all| all.values().cloned().collect());
        all.sort_by_key(|a| std::cmp::Reverse(a.latest().at_ms));
        all
    }

    /// The content of one version, the latest when `n` is not given.
    pub fn read(&self, id: &str, n: Option<u32>) -> Result<(Artifact, Vec<u8>), String> {
        let artifact = self.get(id)?;
        let n = n.unwrap_or(artifact.latest().n);
        if artifact.version(n).is_none() {
            return Err(tr!(format!("Ten artefakt nie ma wersji {n}."), format!("This artifact has no version {n}.")));
        }
        let bytes = read_plain(&self.file(&artifact.id, n, artifact.format)?, artifact.format)?;
        Ok((artifact, bytes))
    }
}

fn news(n: u32, verdict: Option<Verdict>, note: String, known: bool) -> News {
    News { key: format!("{:032x}", rand::random::<u128>()), n, verdict, note, at_ms: now_ms(), waits: None, known }
}

/// The owner decided anew while `sent` was on its way, and a session may know it now.
fn overtaken(a: &mut Artifact, sent: &News) {
    if sent.verdict.is_none() {
        return;
    }
    if let Some(now) = a.news.as_mut().filter(|now| now.n == sent.n) {
        now.known = true;
    } else if a.news.is_none() && a.version(sent.n).is_some_and(|v| v.decision.is_none()) {
        a.news = Some(news(sent.n, None, String::new(), true));
    }
}

/// A link could lead to any file of this computer.
pub fn read_plain(path: &Path, format: Format) -> Result<Vec<u8>, String> {
    let unreadable = |e: String| tr!(format!("Nie da się odczytać pliku: {e}"), format!("The file cannot be read: {e}"));
    let meta = path.symlink_metadata().map_err(|e| unreadable(e.to_string()))?;
    if !meta.is_file() {
        return Err(unreadable(tr!("to nie jest zwykły plik", "not a plain file").into()));
    }
    check_size(format, meta.len())?;
    std::fs::read(path).map_err(|e| unreadable(e.to_string()))
}

fn version(n: u32, at_ms: i64, draft: &Draft, checked: &Checked, restored_from: Option<u32>) -> Version {
    Version {
        n,
        at_ms,
        author: draft.author.clone(),
        size: checked.bytes.len() as u64,
        sha: checked.sha.clone(),
        note: paragraph(&draft.note, 500),
        restored_from,
        masked: checked.masked,
        decision: None,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn html(text: &str) -> Draft {
        Draft { bytes: text.into(), format: Format::Html, note: String::new(), author: by("claude"), token: None }
    }

    pub fn by(agent: &str) -> Author {
        Author { agent: agent.into(), session: format!("{agent}-1"), tile: Some(format!("{agent}-1")), lead: None, via: super::super::Via::Tool }
    }

    pub fn png(w: u32, h: u32) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(w, h).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    fn store() -> (tempfile::TempDir, Store) {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path().join("artifacts"));
        (tmp, store)
    }

    #[test]
    fn every_save_is_a_version_and_all_of_them_outlive_a_restart() {
        let (tmp, store) = store();
        let a = store.create("/p", "Ekran główny: żółty", Kind::Mockup, html("<p>1</p>")).unwrap();
        assert!(a.id.starts_with("ekran-glowny-zolty-") && safe_id(&a.id), "{}", a.id);
        let (b, new) = store.update(&a.id, Some(1), Some("Ekran"), Draft { author: by("codex"), note: "Większy tytuł".into(), ..html("<p>2</p>") }).unwrap();
        assert!(new);
        assert_eq!((b.name.as_str(), b.latest().n, b.latest().note.as_str()), ("Ekran", 2, "Większy tytuł"));

        // A new Desk, the same folder.
        let again = Store::new(tmp.path().join("artifacts"));
        let c = again.get(&a.id).unwrap();
        assert_eq!(c, b);
        assert_eq!((c.project.as_str(), c.versions[0].author.agent.as_str(), c.versions[1].author.session.as_str()), ("/p", "claude", "codex-1"));
        assert!(c.created_ms > 0);
        assert_eq!(again.read(&a.id, Some(1)).unwrap().1, b"<p>1</p>");
        assert_eq!(again.read(&a.id, None).unwrap().1, b"<p>2</p>");
        assert!(again.read(&a.id, Some(3)).is_err());
    }

    #[test]
    fn the_same_content_is_no_new_version_and_a_lost_race_is_said() {
        let (_tmp, store) = store();
        let a = store.create("/p", "A", Kind::Mockup, html("<p>1</p>")).unwrap();
        assert!(!store.update(&a.id, None, None, html("<p>1</p>")).unwrap().1);
        store.update(&a.id, Some(1), None, html("<p>2</p>")).unwrap();
        let e = store.update(&a.id, Some(1), None, html("<p>3</p>")).unwrap_err();
        assert!(e.contains("wersję 2"), "{e}");
        assert_eq!(store.get(&a.id).unwrap().versions.len(), 2);
    }

    #[test]
    fn going_back_adds_a_version_and_loses_none() {
        let (_tmp, store) = store();
        let a = store.create("/p", "A", Kind::Mockup, html("<p>1</p>")).unwrap();
        store.update(&a.id, None, None, html("<p>2</p>")).unwrap();
        let b = store.restore(&a.id, 1, by("claude")).unwrap();
        assert_eq!((b.latest().n, b.latest().restored_from), (3, Some(1)));
        assert_eq!(store.read(&a.id, None).unwrap().1, b"<p>1</p>");
        assert_eq!(store.read(&a.id, Some(2)).unwrap().1, b"<p>2</p>");
        assert!(store.restore(&a.id, 3, by("claude")).is_err());
        assert!(store.restore(&a.id, 9, by("claude")).is_err());
    }

    #[test]
    fn a_decision_belongs_to_the_version_the_owner_saw() {
        let (tmp, store) = store();
        let a = store.create("/p", "A", Kind::Mockup, html("<p>1</p>")).unwrap();
        assert_eq!(a.state(), Some("review"));
        assert!(store.decide(&a.id, 1, Some(Verdict::Changes), "  ").is_err(), "without a word nobody knows what to change");
        assert_eq!(store.decide(&a.id, 1, Some(Verdict::Changes), "Większe przyciski").unwrap().state(), Some("changes"));
        store.update(&a.id, None, None, html("<p>2</p>")).unwrap();
        assert_eq!(store.get(&a.id).unwrap().state(), Some("review"), "nobody has seen version 2 yet");
        assert!(store.decide(&a.id, 1, Some(Verdict::Accepted), "").is_err(), "the owner looked at an older one");
        assert_eq!(store.decide(&a.id, 2, Some(Verdict::Accepted), "").unwrap().state(), Some("accepted"));
        // An accepted mockup changed afterwards is not accepted any more, and the old decisions stay readable.
        store.update(&a.id, None, None, html("<p>3</p>")).unwrap();
        let now = Store::new(tmp.path().join("artifacts")).get(&a.id).unwrap();
        assert_eq!(now.state(), Some("review"));
        assert_eq!(now.versions[0].decision.as_ref().unwrap().note, "Większe przyciski");
        assert_eq!(now.versions[1].decision.as_ref().unwrap().verdict, Verdict::Accepted);
        assert_eq!(store.decide(&a.id, 3, Some(Verdict::Accepted), "").unwrap().state(), Some("accepted"));
        assert_eq!(store.decide(&a.id, 3, None, "").unwrap().state(), Some("review"));

        // Cancelled needs no word, outlives a restart, keeps everything, and a new version waits again.
        assert_eq!(store.decide(&a.id, 3, Some(Verdict::Cancelled), "").unwrap().state(), Some("cancelled"));
        let now = Store::new(tmp.path().join("artifacts")).get(&a.id).unwrap();
        assert_eq!((now.state(), now.versions.len()), (Some("cancelled"), 3));
        store.update(&a.id, None, None, html("<p>4</p>")).unwrap();
        let now = store.get(&a.id).unwrap();
        assert_eq!((now.state(), now.versions[2].decision.as_ref().unwrap().verdict), (Some("review"), Verdict::Cancelled));

        let doc = store.create("/p", "D", Kind::Document, html("<p>1</p>")).unwrap();
        assert_eq!(doc.state(), None);
        assert!(store.decide(&doc.id, 1, Some(Verdict::Accepted), "").is_err());
    }

    /// What Desk 2.0.24 left behind: copies of reviewed mockups that wait for a review of their own.
    #[test]
    fn copies_made_of_reviewed_mockups_do_not_wait_and_real_ones_do() {
        let (tmp, store) = store();
        let file = |text: &str| Draft { author: Author { via: Via::File, ..by("antigravity") }, ..html(text) };
        let a = store.create("/p", "A", Kind::Mockup, html("<p>1</p>")).unwrap();
        store.update(&a.id, None, None, html("<p>2</p>")).unwrap();
        store.decide(&a.id, 2, Some(Verdict::Accepted), "").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        let made = |project: &str, kind, draft| store.create(project, "A", kind, draft).unwrap().id;
        let copies = [made("/p", Kind::Mockup, file("<p>2</p>")), made("/p", Kind::Mockup, file("<p>2</p>")), made("/p", Kind::Mockup, file("<p>1</p>"))];
        let new = made("/p", Kind::Mockup, file("<p>nowa</p>"));
        let kept = [new, made("/q", Kind::Mockup, file("<p>2</p>")), made("/p", Kind::Document, file("<p>2</p>")), made("/p", Kind::Mockup, html("<p>2</p>"))];
        let changed = made("/p", Kind::Mockup, file("<p>2</p>"));
        store.update(&changed, None, None, file("<p>2, poprawiona</p>")).unwrap();

        let again = Store::new(tmp.path().join("artifacts"));
        let shown: Vec<String> = again.list().into_iter().map(|a| a.id).collect();
        assert_eq!(shown.len(), 6);
        assert!(kept.iter().chain([&a.id, &changed]).all(|id| shown.contains(id)));
        assert_eq!([again.copy_of(&copies[0]), again.copy_of(&copies[2]), again.copy_of(&a.id)], [Some((a.id.clone(), 2)), Some((a.id.clone(), 1)), None]);
        // An old conversation may still name a copy: it leads to the decision of the owner.
        let (read, bytes) = again.read(&copies[2], None).unwrap();
        assert_eq!((read.id.as_str(), read.state(), bytes.as_slice()), (a.id.as_str(), Some("accepted"), b"<p>2</p>".as_slice()));
        assert_eq!(again.update(&copies[0], None, None, html("<p>3</p>")).unwrap().0.id, a.id);
    }

    #[test]
    fn sizes_and_formats_are_checked() {
        let (_tmp, store) = store();
        let try_it = |format, bytes: Vec<u8>| store.create("/p", "A", Kind::Other, Draft { bytes, format, ..html("") });
        assert!(try_it(Format::Html, vec![b'a'; MAX_TEXT]).is_ok());
        assert!(try_it(Format::Html, vec![b'a'; MAX_TEXT + 1]).unwrap_err().contains("5 MB"));
        assert!(try_it(Format::Png, vec![0; MAX_IMAGE + 1]).unwrap_err().contains("15 MB"));
        assert!(try_it(Format::Html, b" \n".to_vec()).is_err());
        assert!(try_it(Format::Html, vec![0xff, 0xfe]).is_err());
        assert!(try_it(Format::Html, b"a\0b".to_vec()).is_err());
        assert!(try_it(Format::Svg, b"<p>".to_vec()).is_err());
        assert!(try_it(Format::Svg, b"<svg/>".to_vec()).is_ok());
        assert!(try_it(Format::Png, png(4, 4)).is_ok());
        assert!(try_it(Format::Jpeg, png(4, 4)).is_err(), "a picture is what its name says");
        assert!(try_it(Format::Png, b"<script>".to_vec()).is_err());
        assert!(try_it(Format::Png, png(MAX_SIDE + 1, 1)).unwrap_err().contains("16385"));
        assert!(store.create("/p", " \n ", Kind::Other, html("x")).is_err());
        let long = store.create("/p", &"ż".repeat(500), Kind::Other, html("x")).unwrap();
        assert_eq!(long.name.chars().count(), MAX_NAME);
        let a = try_it(Format::Html, b"a".to_vec()).unwrap();
        assert!(store.update(&a.id, None, None, Draft { bytes: png(1, 1), format: Format::Png, ..html("") }).is_err());
    }

    #[test]
    fn there_is_a_limit_for_everything_together_and_for_versions() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::with_limits(tmp.path().into(), 10, MAX_VERSIONS);
        let a = store.create("/p", "A", Kind::Other, html("123456")).unwrap();
        assert!(store.create("/p", "B", Kind::Other, html("12345")).is_err());
        assert!(store.update(&a.id, None, None, html("12345")).is_err());
        assert!(store.update(&a.id, None, None, html("1234")).is_ok());

        assert_eq!(Store::new(tmp.path().join("other")).max_versions, 200);
        // Every version goes to the disk for good, so the limit is reached with a few of them.
        let store = Store::with_limits(tmp.path().join("other"), MAX_TOTAL, 5);
        let a = store.create("/p", "A", Kind::Other, html("0")).unwrap();
        for i in 1..5 {
            store.update(&a.id, None, None, html(&i.to_string())).unwrap();
        }
        assert!(store.update(&a.id, None, None, html("x")).is_err());
        assert_eq!(store.read(&a.id, Some(1)).unwrap().1, b"0");
    }

    #[test]
    fn no_id_leads_out_of_the_folder() {
        let (tmp, store) = store();
        std::fs::write(tmp.path().join("meta.json"), "{}").unwrap();
        for id in ["..", "../x", "/etc", "a/b", "a\\b", "", ".", "C:x", "%2e%2e"] {
            assert!(store.get(id).is_err() && store.read(id, None).is_err(), "{id}");
            assert!(store.update(id, None, None, html("x")).is_err() && store.restore(id, 1, by("a")).is_err(), "{id}");
            assert!(store.decide(id, 1, Some(Verdict::Accepted), "").is_err(), "{id}");
        }
        assert!(store.create("/p", "../../../etc/passwd", Kind::Other, html("x")).unwrap().id.starts_with("etc-passwd-"));
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 2, "only `artifacts` and the file of this test");
    }

    /// A folder somebody put there by hand names a file outside, or lies about its id.
    #[test]
    #[cfg(unix)]
    fn a_link_in_the_folder_is_not_followed() {
        let (tmp, store) = store();
        let secret = tmp.path().join("secret.html");
        std::fs::write(&secret, "tajne").unwrap();
        let a = store.create("/p", "A", Kind::Other, html("x")).unwrap();
        let own = tmp.path().join("artifacts").join(&a.id);
        std::fs::remove_file(own.join("1.html")).unwrap();
        std::os::unix::fs::symlink(&secret, own.join("1.html")).unwrap();
        assert!(store.read(&a.id, None).is_err());

        let moved = tmp.path().join("moved");
        std::fs::rename(&own, &moved).unwrap();
        std::os::unix::fs::symlink(&moved, &own).unwrap();
        assert!(store.update(&a.id, None, None, html("y")).is_err());
        assert!(!moved.join("2.html").exists());

        std::fs::create_dir(tmp.path().join("artifacts/other")).unwrap();
        std::fs::copy(moved.join("meta.json"), tmp.path().join("artifacts/other/meta.json")).unwrap();
        assert!(Store::new(tmp.path().join("artifacts")).get("other").is_err());
    }

    #[test]
    fn a_broken_file_hides_only_its_own_artifact() {
        let (tmp, store) = store();
        let a = store.create("/p", "A", Kind::Other, html("x")).unwrap();
        let b = store.create("/p", "B", Kind::Other, html("x")).unwrap();
        std::fs::write(tmp.path().join("artifacts").join(&a.id).join("meta.json"), "{").unwrap();
        let ids: Vec<String> = Store::new(tmp.path().join("artifacts")).list().into_iter().map(|a| a.id).collect();
        assert_eq!(ids, [b.id]);
    }

    #[test]
    fn secrets_do_not_reach_the_disk() {
        let (tmp, store) = store();
        let token = "0123456789abcdef0123456789abcdef";
        let key = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
        let page = format!("<pre>{key}</pre><p>{token}</p><a href=\"https://jan:haslo123@example.com/x\">x</a>");
        let a = store.create("/p", &format!("Klucz {key}"), Kind::Mockup, Draft { token: Some(token.into()), note: format!("use {key}"), ..html(&page) }).unwrap();
        assert!(a.latest().masked);
        store.decide(&a.id, 1, Some(Verdict::Changes), &format!("Usuń {key}")).unwrap();
        for file in ["1.html", "meta.json"] {
            let text = std::fs::read_to_string(tmp.path().join("artifacts").join(&a.id).join(file)).unwrap();
            for secret in [key, token, "haslo123"] {
                assert!(!text.contains(secret), "{file}: {text}");
            }
        }
        // An ordinary page goes through untouched, with the words that only sound secret.
        let page = "<style>:root{--token:#fff}</style><input type=\"password\" name=\"password\" placeholder=\"Hasło\"><p>Token: 12 px</p>";
        let b = store.create("/p", "B", Kind::Mockup, html(page)).unwrap();
        assert!(!b.latest().masked);
        assert_eq!(store.read(&b.id, None).unwrap().1, page.as_bytes());
    }
}
