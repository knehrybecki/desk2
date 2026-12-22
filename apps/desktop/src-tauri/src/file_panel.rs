//! Read-only, bounded workspace files for the session sidebar.
//! Paths from agents are untrusted. No links, private configuration, shell commands or writes.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, UNIX_EPOCH};

const MAX_FILES: usize = 20_000;
pub const MAX_BYTES: u64 = 20 * 1024 * 1024;
const MAX_TEXT: u64 = 2 * 1024 * 1024;
const MAX_GIT_LIST: u64 = 4 * 1024 * 1024;
const MAX_BASE: usize = 64 * 1024;

#[derive(Clone, Debug, Serialize)]
pub struct Entry {
    pub path: String,
    pub status: String,
    pub size: u64,
    pub modified: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub files: Vec<Entry>,
    pub truncated: bool,
    pub git_error: bool,
    pub changes: Option<Vec<Entry>>,
    pub base_commit: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Baseline {
    root: PathBuf,
    commit: String,
    started_at: u64,
    dirty: BTreeSet<String>,
}

#[derive(Deserialize)]
pub struct Edit {
    path: String,
    at: u64,
}

#[derive(Deserialize)]
pub struct Scope {
    tile: Option<String>,
    base: Option<String>,
    pub edits: Vec<Edit>,
}

impl Scope {
    pub fn base(&self, sessions: &crate::backend::Backend) -> Option<String> {
        match &self.tile {
            Some(slug) => sessions.file_panel_base(slug),
            None => self.base.clone(),
        }
    }
}

impl Baseline {
    /// Capture before the agent can write. Dirty paths have no clean starting
    /// point at this commit and must not be attributed to the session.
    pub fn capture(path: &Path) -> Option<String> {
        let root = root(path).ok()?;
        let commit = git_text(&root, &["rev-parse", "--verify", "HEAD^{commit}"])?;
        let dirty = working_status(&root).ok()?.into_keys().collect();
        // A checkout racing with capture makes the dirty paths ambiguous.
        if git_text(&root, &["rev-parse", "--verify", "HEAD^{commit}"])? != commit {
            return None;
        }
        let started_at = now_ms()?;
        let encoded = serde_json::to_string(&Self { root, commit, started_at, dirty }).ok()?;
        (encoded.len() <= MAX_BASE).then_some(encoded)
    }

    fn decode(root: &Path, encoded: &str) -> Option<Self> {
        if encoded.len() > MAX_BASE {
            return None;
        }
        let base: Self = serde_json::from_str(encoded).ok()?;
        (base.root == root && matches!(base.commit.len(), 40 | 64)
            && base.commit.bytes().all(|b| b.is_ascii_hexdigit()))
            .then_some(base)
    }

    fn includes(&self, edit: &Edit) -> bool {
        edit.at >= self.started_at && !self.dirty.contains(&edit.path)
    }
}

pub fn now_ms() -> Option<u64> {
    UNIX_EPOCH.elapsed().ok()?.as_millis().try_into().ok()
}

/// Keep evidence from the full tool payload. Display summaries truncate long writes.
pub fn tool_paths(name: &str, input: &serde_json::Value) -> Vec<String> {
    let mut paths = Vec::new();
    let mut add = |path: &str| {
        if !path.is_empty() && path.len() <= 4096 && paths.len() < MAX_FILES {
            paths.push(path.to_string());
        }
    };
    match name.to_ascii_lowercase().as_str() {
        "edit" | "write" | "multiedit" | "notebookedit" | "write_file" | "edit_file" | "replace" => {
            for key in ["file_path", "path", "Path", "notebook_path", "file"] {
                if let Some(path) = input[key].as_str() {
                    add(path);
                }
            }
        }
        // Codex: the older output, its app server.
        "file_change" | "filechange" => {
            if let Some(changes) = input.as_array().or_else(|| input["changes"].as_array()) {
                for path in changes.iter().filter_map(|change| change["path"].as_str()) {
                    add(path);
                }
            }
        }
        "apply_patch" => {
            if let Some(patch) = input.as_str().or_else(|| input["patch"].as_str()).or_else(|| input["input"].as_str()) {
                for line in patch.lines() {
                    if let Some(path) = ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "]
                        .iter().find_map(|prefix| line.strip_prefix(prefix)) {
                        add(path);
                    }
                }
            }
        }
        _ => {}
    }
    paths
}
#[derive(Debug, Serialize)]
pub struct Content {
    pub kind: &'static str,
    pub text: String,
}
fn denied() -> String {
    tr!("Ten plik nie jest dostępny w panelu projektu.", "This file is not available in the project panel.").into()
}
/// Conservative policy shared by listing, reading, diffs, previews and external actions.
pub fn allowed(rel: &str) -> bool {
    if rel.is_empty() || rel.contains('\\') || rel.contains('\0') || rel.contains(':') { return false; }
    Path::new(rel).components().all(|c| match c {
        Component::Normal(n) => {
            let n = n.to_string_lossy().to_ascii_lowercase();
            !n.starts_with('.') && !matches!(n.as_str(), "credentials" | "credentials.json" | "secrets" | "secrets.json" | "id_rsa" | "id_ed25519")
                && !n.ends_with(".pem") && !n.ends_with(".key") && !n.ends_with(".p12") && !n.ends_with(".pfx")
        },
        _ => false,
    })
}
pub fn root(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || !crate::preview::local_path(path) { return Err(denied()); }
    let root = path.canonicalize().map_err(|_| denied())?;
    let home = crate::env::home();
    let home = home.canonicalize().unwrap_or(home);
    if !root.is_dir() || home.starts_with(&root) { return Err(denied()); }
    // Hidden/private account directories are never workspace roots.
    if root.components().any(|c| matches!(c, Component::Normal(n) if matches!(n.to_str(), Some(".claude" | ".codex" | ".ssh" | ".gnupg" | ".aws" | ".azure")))) {
        return Err(denied());
    }
    Ok(root)
}
/// Validates each component before metadata/open-in-editor operations. Reads additionally
/// use project::read_regular's openat/NOFOLLOW handles, including hardlink rejection.
pub fn checked(root: &Path, rel: &str, missing: bool) -> Result<PathBuf, String> {
    if !allowed(rel) { return Err(denied()); }
    let mut full = root.to_path_buf();
    for c in Path::new(rel).components() {
        full.push(c);
        match std::fs::symlink_metadata(&full) {
            Ok(m) if m.file_type().is_symlink() => return Err(denied()),
            Ok(_) => {},
            Err(e) if missing && e.kind() == std::io::ErrorKind::NotFound => {},
            Err(_) => return Err(denied()),
        }
    }
    if !missing && !full.is_file() { return Err(denied()); }
    Ok(full)
}
pub fn bytes(root: &Path, rel: &str) -> Result<Vec<u8>, String> {
    checked(root, rel, false)?;
    crate::project::read_regular(root, Path::new(rel), MAX_BYTES).map_err(|_| {
        tr!("Nie można odczytać pliku. Limit podglądu to 20 MiB; dowiązania i pliki prywatne są pomijane.",
            "Cannot read file. Preview is limited to 20 MiB; links and private files are omitted.").into()
    })
}
pub fn read(path: &Path, rel: &str) -> Result<Content, String> {
    let root = root(path)?;
    let data = bytes(&root, rel)?;
    let ext = Path::new(rel).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let kind = match ext.as_str() {
        "md" | "markdown" | "mdx" | "mmd" | "mermaid" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "pdf" => "preview",
        _ => "text",
    };
    if kind == "preview" { return Ok(Content { kind, text: String::new() }); }
    if data.len() as u64 > MAX_TEXT || data.contains(&0) {
        return Ok(Content { kind: "binary", text: tr!("Brak podglądu tekstowego tego pliku. Otwórz go w edytorze lub pokaż w folderze.", "No text preview for this file. Open it in an editor or reveal it in its folder.").into() });
    }
    match String::from_utf8(data) {
        Ok(text) => Ok(Content { kind, text }),
        Err(_) => Ok(Content { kind: "binary", text: tr!("Plik binarny lub nieobsługiwane kodowanie.", "Binary file or unsupported encoding.").into() }),
    }
}
pub fn snapshot(path: &Path, base: Option<&str>, edits: &[Edit]) -> Result<Snapshot, String> {
    let root = root(path)?;
    let mut files = Vec::new();
    walk(&root, &root, 0, &mut files);
    let status = working_status(&root);
    let is_git = root.join(".git").exists();
    let git_error = is_git && status.is_err();
    let base = base.and_then(|base| Baseline::decode(&root, base));
    let changes = match (&base, &status) {
        (Some(base), Ok(statuses)) => session_changes(&root, base, edits, statuses).ok(),
        _ => None,
    };
    let statuses = status.unwrap_or_default();
    for (path, status) in &statuses {
        if files.len() == MAX_FILES { break; }
        if status.contains('D') && checked(&root, path, true).is_ok() && !files.iter().any(|e| &e.path == path) {
            files.push(Entry { path: path.clone(), status: status.clone(), size: 0, modified: "deleted".into() });
        }
    }
    for f in &mut files { if let Some(s) = statuses.get(&f.path) { f.status = s.clone(); } }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let changes = changes.map(|changes| {
        let files: BTreeMap<_, _> = files.iter().map(|file| (file.path.as_str(), file)).collect();
        changes.into_iter().map(|(path, status)| {
            let mut file = files.get(path.as_str()).map(|file| (*file).clone())
                .unwrap_or_else(|| Entry { path, status: String::new(), size: 0, modified: "deleted".into() });
            file.status = status;
            file
        }).collect()
    });
    Ok(Snapshot {
        truncated: files.len() == MAX_FILES,
        files,
        git_error,
        changes,
        base_commit: base.map(|base| base.commit),
    })
}
fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<Entry>) {
    if depth > 16 || out.len() >= MAX_FILES { return; }
    let Ok(items) = std::fs::read_dir(dir) else { return };
    for e in items.flatten() {
        if out.len() >= MAX_FILES { break; }
        let path = e.path();
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if !allowed(&rel) { continue; }
        if !e.file_type().is_ok_and(|t| !t.is_symlink()) { continue; }
        let Ok(m) = e.metadata() else { continue };
        if m.is_dir() {
            if !matches!(e.file_name().to_str(), Some("node_modules" | "target" | "dist" | "build" | "vendor" | "__pycache__")) { walk(root, &path, depth + 1, out); }
        } else if m.is_file() {
            out.push(Entry { path: rel, status: String::new(), size: m.len(), modified: m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_nanos().to_string()).unwrap_or_default() });
        }
    }
}
fn working_status(root: &Path) -> Result<BTreeMap<String, String>, String> {
    // Porcelain v1 paths are relative to the repository, even in a subfolder.
    let prefix = git_text(root, &["rev-parse", "--show-prefix"]).ok_or("Git root unavailable")?;
    let bytes = git(root, &["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=all", "--", "."], MAX_GIT_LIST)?;
    Ok(parse_status(&bytes, &prefix))
}

fn git_text(root: &Path, args: &[&str]) -> Option<String> {
    // Strip the line terminator only. Directory names can end in spaces.
    String::from_utf8(git(root, args, 4096).ok()?).ok()
        .map(|s| s.strip_suffix('\n').unwrap_or(&s).to_string())
}

fn parse_status(bytes: &[u8], prefix: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for record in bytes.split(|b| *b == 0) {
        if record.len() < 4 { continue; }
        let code = String::from_utf8_lossy(&record[..2]).trim().to_string();
        let Ok(path) = std::str::from_utf8(&record[3..]) else { continue };
        if let Some(path) = path.strip_prefix(prefix).filter(|path| allowed(path)) {
            out.insert(path.to_string(), code);
        }
    }
    out
}
const DIFF_ARGS: &[&str] = &["diff", "--relative", "--no-color", "--no-ext-diff",
    "--no-textconv", "--no-renames", "--ignore-submodules=all"];

fn session_changes(
    root: &Path,
    base: &Baseline,
    edits: &[Edit],
    working: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    let paths: BTreeSet<_> = edits.iter().take(MAX_FILES)
        .filter(|edit| base.includes(edit) && checked(root, &edit.path, true).is_ok())
        .map(|edit| edit.path.as_str()).collect();
    if paths.is_empty() {
        return Ok(BTreeMap::new());
    }

    let mut args = DIFF_ARGS.to_vec();
    args.extend(["--name-status", "-z", &base.commit, "--", "."]);
    let raw = git(root, &args, MAX_GIT_LIST)?;
    let mut names = raw.split(|b| *b == 0);
    let mut changes = BTreeMap::new();
    // --no-renames gives one NUL-delimited status/path pair per entry.
    while let (Some(status), Some(path)) = (names.next(), names.next()) {
        if let (Ok(status), Ok(path)) = (std::str::from_utf8(status), std::str::from_utf8(path)) {
            changes.insert(path, status);
        }
    }
    let mut scoped = BTreeMap::new();
    for path in paths {
        if let Some(status) = changes.get(path).copied().or_else(|| {
            working.get(path).filter(|status| *status == "??").map(|_| "A")
        }) {
            scoped.insert(path.to_string(), status.into());
        }
    }
    Ok(scoped)
}

pub fn diff(path: &Path, rel: &str, base: Option<&str>, edits: &[Edit]) -> Result<String, String> {
    let root = root(path)?;
    let full = checked(&root, rel, true)?;
    let Some(base) = base.and_then(|base| Baseline::decode(&root, base)) else {
        return Ok(String::new());
    };
    if !edits.iter().take(MAX_FILES).any(|edit| edit.path == rel && base.includes(edit)) {
        return Ok(String::new());
    }
    if full.exists() { bytes(&root, rel)?; }
    let mut args = DIFF_ARGS.to_vec();
    args.extend([&base.commit, "--", rel]);
    let patch = git(&root, &args, MAX_TEXT)?;
    if patch.is_empty() && working_status(&root)?.get(rel).is_some_and(|s| s == "??") {
        let c = read(&root, rel)?;
        return Ok(if c.kind == "text" { c.text.lines().map(|l| format!("+{l}\n")).collect() } else { tr!("Nowy plik. Wybierz Podgląd, aby go zobaczyć.", "New file. Choose Preview to see it.").into() });
    }
    Ok(String::from_utf8_lossy(&patch).into_owned())
}
type OddSettings = Vec<(std::ffi::OsString, &'static str)>;
/// Settings that switch off every filter in a `config --null --name-only --list`: the ones for `-c`,
/// and the ones `-c` would misread, because it ends a key at the first `=` in a driver's name.
fn no_filters(names: &[u8], version: impl FnOnce() -> Option<(u32, u32)>) -> Result<(Vec<String>, OddSettings), String> {
    let (mut plain, mut odd) = (Vec::new(), Vec::new());
    for key in names.split(|b| *b == 0).filter(|k| k.starts_with(b"filter.")) {
        let Some(driver) = [&b".clean"[..], b".smudge", b".process"].iter().find_map(|tail| key.strip_suffix(*tail)) else { continue };
        for (key, value) in [(key.to_vec(), ""), ([driver, b".required"].concat(), "false")] {
            match String::from_utf8(key) {
                Ok(key) if !key.contains('=') => plain.push(format!("{key}={value}")),
                Ok(key) => odd.push((key.into(), value)),
                #[cfg(unix)]
                Err(e) => odd.push((std::os::unix::ffi::OsStringExt::from_vec(e.into_bytes()), value)),
                #[cfg(not(unix))]
                Err(_) => return Err("Git filter cannot be switched off".into()),
            }
        }
    }
    // An older git ignores GIT_CONFIG_COUNT without a word, and the filter would run.
    if !odd.is_empty() && version().is_none_or(|v| v < (2, 31)) {
        return Err("Git filter cannot be switched off".into());
    }
    Ok((plain, odd))
}
fn git_version() -> Option<(u32, u32)> {
    static VERSION: std::sync::OnceLock<Option<(u32, u32)>> = std::sync::OnceLock::new();
    *VERSION.get_or_init(|| parse_version(&String::from_utf8_lossy(&Command::new("git").arg("--version").output().ok()?.stdout)))
}
fn parse_version(text: &str) -> Option<(u32, u32)> {
    let mut parts = text.strip_prefix("git version ")?.split('.');
    Some((parts.next()?.parse().ok()?, parts.next()?.trim().parse().ok()?))
}
/// Git is read-only, non-interactive, bounded and cannot launch repo diff/filter helpers.
pub(crate) fn git(root: &Path, args: &[&str], max: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let filters = if args.first() == Some(&"config") { Vec::new() } else {
        git(root, &["config", "--null", "--name-only", "--list"], 256 * 1024)?
    };
    let mut command = Command::new("git");
    command.arg("-C").arg(root);
    // Git may run clean/process filters even for a status or a diff. A project
    // must not turn this read-only panel into execution of its local config.
    let (plain, odd) = no_filters(&filters, git_version)?;
    for setting in plain { command.args(["-c", &setting]); }
    command.env("GIT_CONFIG_COUNT", odd.len().to_string());
    for (i, (key, value)) in odd.iter().enumerate() {
        command.env(format!("GIT_CONFIG_KEY_{i}"), key).env(format!("GIT_CONFIG_VALUE_{i}"), value);
    }
    let mut child = command
        .args(["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"])
        .args(args).env("GIT_TERMINAL_PROMPT", "0").env("GIT_NO_LAZY_FETCH", "1")
        .env_remove("GIT_EXTERNAL_DIFF")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_| "Git unavailable")?;
    let stdout = child.stdout.take().ok_or("Git output unavailable")?;
    let read = std::thread::spawn(move || {
        let mut b = Vec::new(); stdout.take(max + 1).read_to_end(&mut b).map(|_| b)
    });
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            let data = read.join().map_err(|_| "Git read failed")?.map_err(|e| e.to_string())?;
            if !status.success() || data.len() as u64 > max { return Err("Git output unavailable or too large".into()); }
            return Ok(data);
        }
        if started.elapsed() > Duration::from_secs(3) {
            let _ = child.kill(); let _ = child.wait(); let _ = read.join();
            return Err("Git timeout".into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn git_cmd(p: &Path, args: &[&str]) {
        assert!(Command::new("git").arg("-C").arg(p).args(args).status().unwrap().success());
    }

    fn init(p: &Path) {
        git_cmd(p, &["init", "-q"]);
        git_cmd(p, &["config", "user.name", "Test"]);
        git_cmd(p, &["config", "user.email", "test@example.test"]);
        git_cmd(p, &["add", "."]);
        git_cmd(p, &["commit", "-qm", "Initial"]);
    }

    fn edit(path: &str) -> Edit {
        Edit { path: path.into(), at: u64::MAX }
    }

    fn project() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        std::fs::create_dir(t.path().join("src")).unwrap();
        std::fs::write(t.path().join("src/a.ts"), "const a = 1;").unwrap();
        t
    }
    #[test]
    fn reads_real_files_and_refreshes_new_changed_deleted_files() {
        let t = project(); let p = t.path();
        let s = snapshot(p, None, &[]).unwrap();
        assert_eq!(s.files.len(), 1);
        assert_eq!(read(p, "src/a.ts").unwrap().text, "const a = 1;");
        std::fs::write(p.join("new.md"), "# New").unwrap();
        std::fs::write(p.join("src/a.ts"), "const a = 222;").unwrap();
        let s = snapshot(p, None, &[]).unwrap();
        assert_eq!(s.files.len(), 2);
        assert_eq!(read(p, "src/a.ts").unwrap().text, "const a = 222;");
        std::fs::remove_file(p.join("new.md")).unwrap();
        assert_eq!(snapshot(p, None, &[]).unwrap().files.len(), 1);
    }
    #[test]
    fn denies_escape_private_files_and_symlinks_for_every_entry_point() {
        let t = project(); let outside = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join(".env"), "fake-secret").unwrap();
        std::fs::write(outside.path().join("private.txt"), "fake-secret").unwrap();
        for p in ["../private.txt", ".env", "src/../../private.txt", "a\\..\\x", ":magic", "/etc/passwd"] {
            assert!(read(t.path(), p).is_err()); assert!(diff(t.path(), p, None, &[]).is_err());
        }
        #[cfg(unix)] {
            std::os::unix::fs::symlink(outside.path(), t.path().join("link")).unwrap();
            assert!(read(t.path(), "link/private.txt").is_err());
            assert!(diff(t.path(), "link/private.txt", None, &[]).is_err());
            std::fs::hard_link(outside.path().join("private.txt"), t.path().join("hard.txt")).unwrap();
            assert!(read(t.path(), "hard.txt").is_err());
        }
        assert!(!snapshot(t.path(), None, &[]).unwrap().files.iter().any(|f| f.path.contains("link") || f.path.starts_with('.')));
    }
    #[test]
    fn read_only_git_never_runs_repository_filters() {
        let t = project(); let p = t.path();
        init(p);
        std::fs::write(p.join(".gitattributes"), "*.ts filter=unsafe\n").unwrap();
        git_cmd(p, &["config", "filter.unsafe.clean", "touch panel-filter-ran; cat"]);
        git_cmd(p, &["config", "filter.unsafe.process", "touch panel-filter-ran; cat"]);
        git_cmd(p, &["config", "filter.unsafe.required", "true"]);
        let base = Baseline::capture(p);
        assert!(base.is_some());
        std::fs::write(p.join("src/a.ts"), "const a = 444;\n").unwrap();
        assert!(!snapshot(p, base.as_deref(), &[edit("src/a.ts")]).unwrap().git_error);
        assert!(diff(p, "src/a.ts", base.as_deref(), &[edit("src/a.ts")]).unwrap().contains("+const a = 444;"));
        assert!(!p.join("panel-filter-ran").exists());
    }
    #[test]
    fn an_old_git_is_refused_only_where_a_filter_could_run() {
        let plain = b"user.name\0filter.lfs.clean\0filter.lfs.required\0";
        let (args, odd) = no_filters(plain, || panic!("the version does not matter")).unwrap();
        assert_eq!((args, odd.len()), (vec!["filter.lfs.clean=".to_string(), "filter.lfs.required=false".into()], 0));
        let odd = b"filter.a=b.process\0";
        assert!(no_filters(odd, || Some((2, 30))).is_err());
        assert!(no_filters(odd, || None).is_err());
        assert_eq!(no_filters(odd, || Some((2, 31))).unwrap().1.len(), 2);
        assert_eq!(parse_version("git version 2.30.9 (Apple Git-1)"), Some((2, 30)));
        assert_eq!(parse_version("git version 3.0\n"), Some((3, 0)));
        assert_eq!(parse_version("nie git"), None);
    }
    /// `-c key=value` ends the key at the first `=`: such a name got past the override.
    #[cfg(unix)]
    #[test]
    fn a_filter_with_an_odd_name_never_runs_either() {
        use std::io::Write;
        for name in [&b"a=b"[..], b"z\xffly", b"kropka.w.nazwie"] {
            let t = project(); let p = t.path();
            init(p);
            let attributes = [b"*.ts filter=".as_slice(), name, b"\n"].concat();
            std::fs::write(p.join(".gitattributes"), attributes).unwrap();
            let mut config = std::fs::OpenOptions::new().append(true).open(p.join(".git/config")).unwrap();
            let section = [b"[filter \"".as_slice(), name, b"\"]\n\tclean = touch panel-filter-ran; cat\n\trequired = true\n"].concat();
            config.write_all(&section).unwrap();
            // The same length: only then git has to look inside, through the filter.
            std::fs::write(p.join("src/a.ts"), "const a = 2;").unwrap();
            Command::new("git").arg("-C").arg(p).args(["status", "--porcelain"]).output().unwrap();
            assert!(p.join("panel-filter-ran").exists(), "{name:?}");
            std::fs::remove_file(p.join("panel-filter-ran")).unwrap();
            std::fs::write(p.join("src/a.ts"), "const a = 3;").unwrap();
            assert_eq!(working_status(p).unwrap().get("src/a.ts").map(String::as_str), Some("M"));
            assert!(!p.join("panel-filter-ran").exists(), "{name:?}");
        }
    }
    #[test]
    fn session_changes_include_commits_staging_untracked_and_deletions_since_the_original_base() {
        let t = project(); let p = t.path();
        for path in ["removed.txt", "preexisting.txt", "unrelated.txt", "staged.txt"] {
            std::fs::write(p.join(path), "old\n").unwrap();
        }
        init(p);
        std::fs::write(p.join("preexisting.txt"), "already dirty\n").unwrap();
        std::fs::write(p.join("preexisting-new.txt"), "already here\n").unwrap();
        let base = Baseline::capture(p).expect("capture session base");
        let edits = [
            edit("src/a.ts"), edit("removed.txt"), edit("created.txt"), edit("staged.txt"),
            edit("preexisting.txt"), edit("preexisting-new.txt"),
            Edit { path: "unrelated.txt".into(), at: 0 },
        ];
        let scope = Some(base.as_str());
        std::fs::write(p.join("src/a.ts"), "const a = 2;\n").unwrap();
        std::fs::remove_file(p.join("removed.txt")).unwrap();
        git_cmd(p, &["add", "src/a.ts", "removed.txt"]);
        git_cmd(p, &["commit", "-qm", "Agent commit"]);
        std::fs::write(p.join("created.txt"), "new\n").unwrap();
        std::fs::write(p.join("staged.txt"), "staged\n").unwrap();
        git_cmd(p, &["add", "staged.txt"]);
        std::fs::write(p.join("unrelated.txt"), "outside the session\n").unwrap();
        std::fs::write(p.join("other.txt"), "outside the session\n").unwrap();

        let panel = snapshot(p, scope, &edits).unwrap();
        assert!(panel.files.iter().any(|f| f.path == "other.txt" && f.status == "??"));
        let changes = panel.changes.unwrap();
        let entries: Vec<_> = changes.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
        assert_eq!(entries, [("created.txt", "A"), ("removed.txt", "D"), ("src/a.ts", "M"), ("staged.txt", "M")]);
        assert!(diff(p, "src/a.ts", scope, &edits).unwrap().contains("+const a = 2;"));
        assert!(diff(p, "removed.txt", scope, &edits).unwrap().contains("-old"));
        assert!(diff(p, "staged.txt", scope, &edits).unwrap().contains("+staged"));
        assert_eq!(diff(p, "created.txt", scope, &edits).unwrap(), "+new\n");
        for path in ["preexisting.txt", "preexisting-new.txt", "unrelated.txt", "other.txt"] {
            assert!(diff(p, path, scope, &edits).unwrap().is_empty());
        }
        assert!(snapshot(p, scope, &[]).unwrap().changes.unwrap().is_empty());
        assert!(snapshot(p, None, &edits).unwrap().changes.is_none());
    }

    #[test]
    fn session_paths_are_relative_to_the_open_folder() {
        let t = project();
        init(t.path());
        let p = t.path().join("src");
        let base = Baseline::capture(&p).expect("subfolder base");
        std::fs::write(p.join("a.ts"), "new\n").unwrap();
        std::fs::write(t.path().join("a.ts"), "unrelated\n").unwrap();
        let edits = [edit("a.ts")];
        let files = snapshot(&p, Some(&base), &edits).unwrap();
        assert_eq!(files.files[0].status, "M");
        assert_eq!(files.changes.unwrap()[0].path, "a.ts");
        assert!(diff(&p, "a.ts", Some(&base), &edits).unwrap().contains("+new"));
        assert!(snapshot(t.path(), Some(&base), &edits).unwrap().changes.is_none());
    }
    #[test]
    fn binary_and_large_files_have_honest_states() {
        let t = project();
        std::fs::write(t.path().join("binary.dat"), [0,1,2]).unwrap();
        assert_eq!(read(t.path(), "binary.dat").unwrap().kind, "binary");
        let f = std::fs::File::create(t.path().join("large.txt")).unwrap();
        f.set_len(MAX_BYTES + 1).unwrap();
        assert!(read(t.path(), "large.txt").is_err());
    }
}
