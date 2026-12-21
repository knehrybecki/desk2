//! A start-of-run snapshot of directly named verification inputs. These comparisons
//! detect visible edits. Shell expansion, imports and transient edits are outside their scope.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, canonicalize};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
const MAX_DIFF_BYTES: usize = 16 * 1024;
pub(super) const MISSING_BASELINE: &str =
    "Desk has no start-of-run snapshot for this verification command.";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct VerificationFiles(BTreeMap<PathBuf, Input>);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
enum Kind {
    File,
    PackageScripts,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Input {
    kind: Kind,
    state: State,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
enum State {
    Missing,
    Unavailable,
    Redirected(PathBuf),
    Read {
        resolved: PathBuf,
        hash: String,
        preview: Option<String>,
    },
}

impl State {
    fn read(path: &Path, kind: Kind, baseline: Option<&Self>) -> Self {
        let resolved = match canonicalize(path) {
            Ok(path) => path,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Self::Missing,
            Err(_) => return Self::Unavailable,
        };
        // Changes to a symlink are themselves reviewable. Avoid opening a new target.
        if let Some(old) = baseline {
            let expected = match old {
                Self::Read { resolved, .. } => resolved,
                _ => path,
            };
            if resolved != expected {
                return Self::Redirected(resolved);
            }
        }
        match read_input(&resolved, kind) {
            Ok(bytes) => Self::Read {
                resolved,
                hash: format!("{:x}", Sha256::digest(&bytes)),
                preview: String::from_utf8(bytes).ok().map(|text| {
                    if text.len() <= MAX_DIFF_BYTES {
                        text
                    } else {
                        let end = text.floor_char_boundary(MAX_DIFF_BYTES);
                        format!("{}\n[Preview truncated]", &text[..end])
                    }
                }),
            },
            Err(_) => Self::Unavailable,
        }
    }

    fn description(&self) -> String {
        match self {
            Self::Missing => "file absent".into(),
            Self::Unavailable => "file could not be captured".into(),
            Self::Redirected(path) => format!("new target {}", path.display()),
            Self::Read { hash, .. } => format!("SHA-256 {hash}"),
        }
    }

    fn preview(&self) -> &str {
        match self {
            Self::Read {
                preview: Some(text),
                ..
            } => text,
            _ => "",
        }
    }
}

fn read_input(path: &Path, kind: Kind) -> io::Result<Vec<u8>> {
    if !path.metadata()?.is_file() {
        return Err(io::Error::other("not a regular file"));
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("not a regular file"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(io::Error::other("verification file is too large"));
    }
    if kind == Kind::PackageScripts {
        let package: serde_json::Value = serde_json::from_slice(&bytes)?;
        return Ok(serde_json::to_vec_pretty(&package["scripts"])?);
    }
    Ok(bytes)
}

impl VerificationFiles {
    pub(super) fn capture(command: &str, cwd: &Path) -> Self {
        let mut files = Self::default();
        let cwd = canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        files.discover(command, &cwd, &mut BTreeSet::new());
        files
    }

    fn add(&mut self, path: PathBuf, kind: Kind) -> &State {
        &self
            .0
            .entry(path.clone())
            .or_insert_with(|| Input {
                kind,
                state: State::read(&path, kind, None),
            })
            .state
    }

    fn discover(
        &mut self,
        command: &str,
        cwd: &Path,
        scripts_seen: &mut BTreeSet<(PathBuf, String)>,
    ) {
        let Ok(words) = shell_words::split(&separate_shell_operators(command)) else {
            return;
        };
        let mut cwd = cwd.to_path_buf();
        for clause in words.split(|token| matches!(token.as_str(), "&&" | "||" | ";" | "|" | "&")) {
            let Some((program, args)) = clause.split_first() else {
                continue;
            };
            if program == "cd"
                && let [dir] = args
            {
                let path = cwd.join(dir);
                cwd = canonicalize(&path).unwrap_or(path);
                continue;
            }
            if is_path(program) {
                self.add(cwd.join(program), Kind::File);
            }
            let program = Path::new(program)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(program);
            let interpreter = matches!(
                program,
                "sh" | "bash" | "zsh" | "node" | "tsx" | "python" | "python3" | "ruby"
            );
            if interpreter && let Some(script) = args.first().filter(|arg| !arg.starts_with('-')) {
                self.add(cwd.join(script), Kind::File);
            }
            let mut args_iter = args.iter();
            while let Some(arg) = args_iter.next() {
                let (name, value) = arg.split_once('=').unwrap_or((arg, ""));
                let config_flag = matches!(
                    name,
                    "-c" | "--config" | "--config-file" | "--configFile" | "--configfile"
                );
                if config_flag && !(name == "-c" && interpreter) {
                    let config = if value.is_empty() {
                        args_iter.next().map(String::as_str)
                    } else {
                        Some(value)
                    };
                    if let Some(config) = config.filter(|path| !path.starts_with('-')) {
                        self.add(cwd.join(config), Kind::File);
                    }
                } else if is_named_config(arg) {
                    self.add(cwd.join(arg), Kind::File);
                }
            }

            if matches!(program, "npm" | "pnpm" | "yarn" | "bun") {
                let (package_cwd, args) = match args {
                    [flag, dir, rest @ ..]
                        if matches!(flag.as_str(), "-C" | "--dir" | "--cwd" | "--prefix") =>
                    {
                        (cwd.join(dir), rest)
                    }
                    _ => (cwd.clone(), args),
                };
                let script = match args {
                    [run, name, ..] if matches!(run.as_str(), "run" | "run-script") => name,
                    [name, ..]
                        if name == "test" || (program != "npm" && !name.starts_with('-')) =>
                    {
                        name
                    }
                    _ => continue,
                };
                self.discover_package_scripts(script, &package_cwd, scripts_seen);
            }
        }
    }

    fn discover_package_scripts(
        &mut self,
        script: &str,
        cwd: &Path,
        seen: &mut BTreeSet<(PathBuf, String)>,
    ) {
        for dir in cwd.ancestors() {
            let dir = canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
            let path = dir.join("package.json");
            let state = self.add(path.clone(), Kind::PackageScripts);
            if *state == State::Missing {
                continue;
            }
            let Ok(scripts) = serde_json::from_str::<serde_json::Value>(state.preview()) else {
                break;
            };
            for name in [
                format!("pre{script}"),
                script.to_owned(),
                format!("post{script}"),
            ] {
                if let Some(command) = scripts[&name].as_str()
                    && seen.insert((path.clone(), name))
                {
                    self.discover(command, &dir, seen);
                }
            }
            break;
        }
    }

    pub(super) fn recapture(&self) -> Self {
        Self(
            self.0
                .iter()
                .map(|(path, old)| {
                    (
                        path.clone(),
                        Input {
                            kind: old.kind,
                            state: State::read(path, old.kind, Some(&old.state)),
                        },
                    )
                })
                .collect(),
        )
    }

    pub(super) fn diff(&self, current: &Self) -> String {
        let mut delta = String::new();
        for (path, old) in &self.0 {
            let new = &current.0[path].state;
            if &old.state == new && *new != State::Unavailable {
                continue;
            }
            use std::fmt::Write;
            let kind = if old.kind == Kind::PackageScripts {
                " (scripts)"
            } else {
                ""
            };
            let _ = writeln!(
                delta,
                "--- {}{kind} [{}]\n+++ {}{kind} [{}]",
                path.display(),
                old.state.description(),
                path.display(),
                new.description()
            );
            append_diff(&mut delta, old.state.preview(), new.preview());
        }
        delta
    }
}

fn is_path(word: &str) -> bool {
    !word.starts_with('-') && (word.contains('/') || (cfg!(windows) && word.contains('\\')))
}

fn is_named_config(arg: &str) -> bool {
    !arg.starts_with('-')
        && Path::new(arg)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.contains(".config.")
                    || matches!(name, "pytest.ini" | "pyproject.toml" | "tox.ini")
            })
}

// shell-words handles quoting, but expects spaces around operators. Leave quoted arguments intact.
fn separate_shell_operators(command: &str) -> String {
    let mut result = String::new();
    let mut chars = command.chars().peekable();
    let mut quote = None;
    while let Some(c) = chars.next() {
        match c {
            '\\' if quote != Some('\'') => {
                result.push(c);
                if let Some(escaped) = chars.next() {
                    result.push(escaped);
                }
            }
            '\'' | '"' if quote.is_none() || quote == Some(c) => {
                quote = if quote.is_none() { Some(c) } else { None };
                result.push(c);
            }
            ';' | '\n' | '&' | '|' if quote.is_none() => {
                result.push(' ');
                result.push(if c == '\n' { ';' } else { c });
                if matches!(c, '&' | '|') && chars.peek() == Some(&c) {
                    result.push(chars.next().unwrap());
                }
                result.push(' ');
            }
            _ => result.push(c),
        }
    }
    result
}

// Show the replaced range and keep unchanged leading and trailing lines out of the review.
fn append_diff(diff: &mut String, before: &str, after: &str) {
    let old: Vec<_> = before.lines().collect();
    let new: Vec<_> = after.lines().collect();
    let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    for (marker, lines) in [
        ('-', &old[prefix..old.len() - suffix]),
        ('+', &new[prefix..new.len() - suffix]),
    ] {
        for line in lines {
            diff.push(marker);
            diff.push_str(line);
            diff.push('\n');
        }
    }
}
