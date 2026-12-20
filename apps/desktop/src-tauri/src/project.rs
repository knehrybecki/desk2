//! Things to do inside a project: find its files (⌘F) and the commands it
//! can run, like a dev server (⌘U). Read from the project's own files only.

use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 20_000;
const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "vendor",
    "__pycache__",
];

/// Everything in the project, relative to it: hidden and git-ignored files
/// too (`.env`, `.env.docker`). In a repository, `git ls-files` lists the
/// files and a git-ignored folder comes as `folder/`, otherwise a bounded
/// walk does the same for heavy folders (`node_modules`, `.venv`...). A
/// `folder/` entry is listed when it is opened ([`dir`]). Only `.git` is left out.
pub fn files(root: &Path) -> Vec<String> {
    let git = |extra: &[&str]| {
        std::process::Command::new("git")
            .arg("-C")
            .arg(root)
            .args([
                "--no-optional-locks",
                "-c",
                "core.fsmonitor=false",
                "ls-files",
                "--others",
                "--exclude-standard",
            ])
            .args(extra)
            .output()
            .ok()
            .filter(|out| out.status.success())
    };
    if let Some(out) = git(&["--cached"]) {
        let mut v: Vec<String> = String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::to_string)
            .collect();
        // Ignored files one by one, ignored folders whole (opened on demand).
        if let Some(ignored) = git(&["--ignored", "--directory"]) {
            v.extend(String::from_utf8_lossy(&ignored.stdout).lines().map(str::to_string));
        }
        v.sort();
        v.dedup();
        v.truncate(MAX_FILES);
        return v;
    }
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    out
}

/// One level of `rel` (a folder inside `root`): its files, and its folders
/// as `rel/name/`. For a folder [`files`] listed as `rel/`.
pub fn dir(root: &Path, rel: &str) -> Result<Vec<String>, String> {
    let rel = rel.trim_end_matches('/');
    let base = root.canonicalize().map_err(|e| e.to_string())?;
    let full = base.join(rel).canonicalize().map_err(|e| format!("{rel}: {e}"))?;
    if !full.starts_with(&base) || !full.is_dir() {
        return Err(tr!(
            format!("{rel} nie jest folderem tego projektu"),
            format!("{rel} is not a folder of this project")
        ));
    }
    let mut out: Vec<String> = std::fs::read_dir(&full)
        .map_err(|e| format!("{rel}: {e}"))?
        .flatten()
        .take(MAX_FILES)
        .map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let slash = if e.path().is_dir() { "/" } else { "" };
            format!("{rel}/{name}{slash}")
        })
        .collect();
    out.sort();
    Ok(out)
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() >= MAX_FILES {
            return;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let path = e.path();
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_file() {
            out.push(rel);
        } else if !kind.is_dir() || name == ".git" {
            // git's own data, never project files.
        } else if depth < 8 && !name.starts_with('.') && !SKIP_DIRS.contains(&name.as_str()) {
            walk(root, &path, depth + 1, out);
        } else {
            // Heavy or hidden folders (node_modules, .venv): listed when opened.
            out.push(format!("{rel}/"));
        }
    }
}

/// `rel` inside `root` (no `..` or symlink escapes), as an absolute path.
pub fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let full = root
        .join(rel)
        .canonicalize()
        .map_err(|e| format!("{rel}: {e}"))?;
    if full.starts_with(&root) && full.is_file() {
        Ok(full)
    } else {
        Err(tr!(
            format!("{rel} nie jest plikiem tego projektu"),
            format!("{rel} is not a file of this project")
        ))
    }
}

/// Open a project file in a code editor (VS Code, Cursor, Zed or Sublime
/// when installed), else in the system's default text editor. Never in the
/// file's default app, which for a script would run it.
pub fn open_in_editor(root: &Path, rel: &str) -> Result<(), String> {
    open_path_in_editor(&inside(root, rel)?)
}

/// `file` in a code editor or the system's text editor (never run).
pub fn open_path_in_editor(file: &Path) -> Result<(), String> {
    let file = file.to_path_buf();
    for editor in ["code", "cursor", "zed", "subl"] {
        if let Some(bin) = crate::agents::which(editor) {
            let mut cmd = std::process::Command::new(bin);
            if editor == "code" || editor == "cursor" {
                cmd.arg("--goto");
            }
            return cmd
                .arg(&file)
                .spawn()
                .map(|_| ())
                .map_err(|e| e.to_string());
        }
    }
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("open");
        c.arg("-t");
        c
    } else if cfg!(windows) {
        std::process::Command::new("notepad")
    } else {
        // Not xdg-open: for a script that may mean running it.
        let editor = [
            "gnome-text-editor",
            "gedit",
            "kate",
            "mousepad",
            "xed",
            "pluma",
        ]
        .into_iter()
        .find_map(crate::agents::which)
        .ok_or(tr!(
            "nie znalazłem edytora tekstu (np. VS Code, gedit, kate)",
            "found no text editor (e.g. VS Code, gedit, kate)"
        ))?;
        std::process::Command::new(editor)
    };
    cmd.arg(&file)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Read from one opened regular file. The root is canonical and supplied by
/// the caller. Never check a pathname and then reopen it for the actual read.
pub(crate) fn read_regular(root: &Path, rel: &Path, limit: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    if !root.is_absolute() || rel.as_os_str().is_empty()
        || !rel.components().all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return Err("Invalid relative file path".into());
    }
    let file = open_regular(root, rel).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > limit {
        return Err("Expected a regular file within the size limit".into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit {
        return Err("File grew beyond the size limit".into());
    }
    Ok(bytes)
}

#[cfg(unix)]
fn open_regular(root: &Path, rel: &Path) -> std::io::Result<std::fs::File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    use std::os::unix::fs::MetadataExt;
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let mut fd = open(root, flags | OFlags::DIRECTORY, Mode::empty())?;
    let mut parts = rel.components().peekable();
    while let Some(part) = parts.next() {
        let flags = if parts.peek().is_some() { flags | OFlags::DIRECTORY } else { flags };
        fd = openat(&fd, part.as_os_str(), flags, Mode::empty())?;
    }
    let file = std::fs::File::from(fd);
    if file.metadata()?.nlink() != 1 {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

#[cfg(windows)]
fn open_regular(root: &Path, rel: &Path) -> std::io::Result<std::fs::File> {
    use std::os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, GetFinalPathNameByHandleW};
    let file = std::fs::OpenOptions::new().read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(root.join(rel))?;
    // The final path comes back as `\\?\C:\...` with long folder names, so compare it
    // with the root in that same form (TEMP, for one, is often an 8.3 short name).
    // The root itself is trusted; any redirection below it still fails the check.
    let expected = root.canonicalize()?.join(rel);
    let mut buf = vec![0u16; 32768];
    // SAFETY: file owns the live handle and buf has room for the supplied character count.
    let len = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0) } as usize;
    if len == 0 || len >= buf.len() || PathBuf::from(std::ffi::OsString::from_wide(&buf[..len])) != expected {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

/// Use Git to enumerate candidates only. Even a tracked path may now have
/// a symlink in place of its parent directory.
pub fn search(root: &Path, query: &str) -> Vec<String> {
    const LIMIT: usize = 500;
    if query.trim().is_empty() {
        return Vec::new();
    }
    let Ok(root) = root.canonicalize() else { return Vec::new() };
    let candidates: Vec<String> = match std::process::Command::new("git")
        .arg("-C").arg(&root)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false", "ls-files", "-z",
               "--cached", "--others", "--exclude-standard"])
        .output()
    {
        Ok(out) if out.status.success() => out.stdout.split(|b| *b == 0)
            .filter_map(|s| std::str::from_utf8(s).ok())
            .filter(|s| !s.is_empty()).take(MAX_FILES).map(String::from).collect(),
        _ => {
            let mut list = Vec::new();
            walk(&root, &root, 0, &mut list);
            list
        }
    };
    let needle = query.to_lowercase();
    candidates.into_iter().filter(|rel| {
        read_regular(&root, Path::new(rel), 1024 * 1024).is_ok_and(|bytes| {
            !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok_and(|s| s.to_lowercase().contains(&needle))
        })
    }).take(LIMIT).collect()
}

/// Show a file or folder in Finder / Explorer / the file manager.
pub fn reveal(path: &Path) -> Result<(), String> {
    if !path.is_absolute() || !crate::preview::local_path(path) || !path.exists() {
        return Err(tr!(format!("nie ma {}", path.display()), format!("no {}", path.display())));
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg("-R").arg(path);
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("explorer.exe");
        // explorer wants `/select,"path"` as one argument, quoted its own way.
        c.raw_arg(format!("/select,\"{}\"", path.display()));
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        // A folder (never a file: xdg-open would open that file's default app).
        let dir = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        let mut c = std::process::Command::new("xdg-open");
        c.arg(dir);
        c
    };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RunTarget {
    /// What it is, e.g. "package.json" or "Cargo.toml".
    pub source: String,
    /// The shell command, e.g. "pnpm dev".
    pub command: String,
}

/// Commands the project defines: package.json scripts (with its package
/// manager), Cargo, Make targets, Django, Docker Compose. Dev servers first.
pub fn run_targets(root: &Path) -> Vec<RunTarget> {
    let mut out = Vec::new();
    let target = |source: &str, command: String| RunTarget {
        source: source.to_string(),
        command,
    };
    if let Some(scripts) = read_json(&root.join("package.json"))
        .as_ref()
        .and_then(|v| v.get("scripts"))
        .and_then(Value::as_object)
    {
        let pm = package_manager(root);
        let mut names: Vec<&String> = scripts.keys().collect();
        names.sort_by_key(|n| (script_rank(n), n.to_string()));
        for n in names {
            // A script name is data: quoted unless plainly safe, so
            // `"dev; rm -rf ~"` stays one (odd) script name for the shell.
            let n = script_arg(n);
            let command = match pm {
                "npm" => format!("npm run {n}"),
                _ => format!("{pm} {n}"),
            };
            out.push(target("package.json", command));
        }
    }
    if root.join("Cargo.toml").is_file() {
        out.push(target("Cargo.toml", "cargo run".into()));
        out.push(target("Cargo.toml", "cargo test".into()));
    }
    if root.join("manage.py").is_file() {
        out.push(target("manage.py", "python manage.py runserver".into()));
    }
    for f in [
        "docker-compose.yml",
        "docker-compose.yaml",
        "compose.yml",
        "compose.yaml",
    ] {
        if root.join(f).is_file() {
            out.push(target(f, "docker compose up".into()));
            break;
        }
    }
    if let Ok(text) = std::fs::read_to_string(root.join("Makefile")) {
        for t in make_targets(&text) {
            out.push(target("Makefile", format!("make {t}")));
        }
    }
    out
}

fn script_arg(name: &str) -> String {
    let plain = !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ":_.-/@".contains(c));
    if plain {
        name.to_string()
    } else {
        crate::tmux::shell_quote(name)
    }
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn package_manager(root: &Path) -> &'static str {
    if root.join("pnpm-lock.yaml").is_file() {
        "pnpm"
    } else if root.join("yarn.lock").is_file() {
        "yarn"
    } else if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
        "bun"
    } else {
        "npm"
    }
}

fn script_rank(name: &str) -> u8 {
    match name {
        "dev" => 0,
        "start" => 1,
        "serve" | "preview" => 2,
        n if n.starts_with("dev:") => 3,
        _ => 4,
    }
}

/// Plain `name:` rule lines; skips special (`.PHONY`), pattern and variable ones.
pub fn make_targets(makefile: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in makefile.lines() {
        let Some((name, rest)) = line.split_once(':') else {
            continue;
        };
        if rest.starts_with('=')
            || name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            continue;
        }
        if !out.iter().any(|t| t == name) {
            out.push(name.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn review_fallback_search_respects_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("nonrepo");
        std::fs::create_dir(&root).unwrap();
        let marker = dir.path().join("other.txt");
        std::fs::write(&marker, "test marker").unwrap();
        std::os::unix::fs::symlink(&marker, root.join("alias.txt")).unwrap();
        let matches = search(&root, "test marker");
        assert!(
            matches.is_empty(),
            "fallback searched other file via {matches:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn search_rejects_replaced_tracked_parent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.txt"), "marker").unwrap();
        for args in [["init", "-q"], ["add", "src"]] {
            assert!(std::process::Command::new("git").current_dir(&root).args(args).status().unwrap().success());
        }
        let other = dir.path().join("elsewhere");
        std::fs::rename(root.join("src"), &other).unwrap();
        std::os::unix::fs::symlink(other, root.join("src")).unwrap();
        assert!(search(&root, "marker").is_empty());
    }

    #[test]
    fn finds_scripts_with_the_projects_package_manager() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        std::fs::write(
            d.join("package.json"),
            r#"{"scripts":{"build":"vite build","dev":"vite","lint":"eslint ."}}"#,
        )
        .unwrap();
        std::fs::write(d.join("pnpm-lock.yaml"), "").unwrap();
        std::fs::write(d.join("Cargo.toml"), "").unwrap();
        let cmds: Vec<String> = run_targets(d).into_iter().map(|t| t.command).collect();
        assert_eq!(
            cmds,
            [
                "pnpm dev",
                "pnpm build",
                "pnpm lint",
                "cargo run",
                "cargo test"
            ]
        );
        std::fs::remove_file(d.join("pnpm-lock.yaml")).unwrap();
        assert_eq!(run_targets(d)[0].command, "npm run dev");

        std::fs::write(
            d.join("package.json"),
            r#"{"scripts":{"dev; touch pwned":"x","test:e2e":"y"}}"#,
        )
        .unwrap();
        let cmds: Vec<String> = run_targets(d).into_iter().map(|t| t.command).collect();
        assert!(
            cmds.contains(&"npm run 'dev; touch pwned'".to_string()),
            "{cmds:?}"
        );
        assert!(cmds.contains(&"npm run test:e2e".to_string()));
    }

    #[test]
    fn searches_file_contents() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::write(d.join("src/a.ts"), "const Needle = 1;").unwrap();
        std::fs::write(d.join("b.md"), "nothing here").unwrap();
        // Not a repository: the walk.
        assert_eq!(search(d, "needle"), ["src/a.ts"]);
        assert!(search(d, "  ").is_empty());
        // A repository: untracked files included, options are data.
        std::process::Command::new("git")
            .arg("init")
            .arg("-q")
            .arg(d)
            .status()
            .unwrap();
        assert_eq!(search(d, "NEEDLE"), ["src/a.ts"]);
        assert!(search(d, "--version").is_empty());
    }

    #[test]
    fn lists_git_ignored_files_and_folders() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        std::process::Command::new("git")
            .arg("init")
            .arg("-q")
            .arg(d)
            .status()
            .unwrap();
        std::fs::create_dir_all(d.join("node_modules/x")).unwrap();
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::write(d.join(".gitignore"), ".env*\nnode_modules/\n").unwrap();
        std::fs::write(d.join(".env"), "").unwrap();
        std::fs::write(d.join(".env.docker"), "").unwrap();
        std::fs::write(d.join("src/a.ts"), "").unwrap();
        std::fs::write(d.join("node_modules/x/i.js"), "").unwrap();
        assert_eq!(
            files(d),
            [".env", ".env.docker", ".gitignore", "node_modules/", "src/a.ts"]
        );
    }

    #[test]
    fn reads_make_targets() {
        let mk =
            ".PHONY: all\nall: build\nbuild:\n\tcc x.c\nCC := gcc\n%.o: %.c\ntest-unit: build\n";
        assert_eq!(make_targets(mk), ["all", "build", "test-unit"]);
    }

    #[test]
    fn lists_files_and_keeps_paths_inside() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::create_dir_all(d.join("node_modules/x")).unwrap();
        std::fs::create_dir_all(d.join(".hidden")).unwrap();
        std::fs::write(d.join("src/a.ts"), "").unwrap();
        std::fs::write(d.join("node_modules/x/i.js"), "").unwrap();
        std::fs::create_dir_all(d.join(".git")).unwrap();
        std::fs::write(d.join(".hidden/s"), "").unwrap();
        std::fs::write(d.join(".env"), "").unwrap();
        // Hidden files show; heavy and hidden folders come whole, opened on demand.
        assert_eq!(files(d), [".env", ".hidden/", "node_modules/", "src/a.ts"]);
        assert_eq!(dir(d, "node_modules/").unwrap(), ["node_modules/x/"]);
        assert_eq!(dir(d, "node_modules/x").unwrap(), ["node_modules/x/i.js"]);
        assert!(dir(d, "..").is_err());
        assert!(dir(d, "src/a.ts").is_err());
        assert!(inside(d, "src/a.ts").is_ok());
        assert!(inside(d, "../outside").is_err());
        assert!(inside(d, "src").is_err());
    }
}

#[cfg(test)]
mod live {
    /// `cargo test live_projects -- --ignored --nocapture`: this machine's projects.
    #[test]
    #[ignore]
    fn live_projects() {
        let home = crate::env::home();
        for p in [
            "desk",
            "Documents/projects/acme-crm",
            "Documents/projects/shop-frontend",
        ] {
            let root = home.join(p);
            let t = std::time::Instant::now();
            let files = super::files(&root);
            let cmds: Vec<String> = super::run_targets(&root)
                .into_iter()
                .map(|t| t.command)
                .collect();
            println!(
                "{p}: {} files in {:?}; run: {cmds:?}",
                files.len(),
                t.elapsed()
            );
        }
    }
}
