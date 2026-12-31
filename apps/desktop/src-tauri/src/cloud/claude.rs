//! Claude's own cloud (`claude --cloud`), without GitHub.
//!
//! Out: a fresh repository with one commit, the files of HEAD (`snapshot`). No history, nothing uncommitted,
//! nothing git ignores, no secret files. Claude Code asks two questions about it in its terminal; Desk answers
//! them only for this very folder and only while the owner's consent for the project holds.
//!
//! Back: the copy carries a Stop hook (`result.sh`) that prints the changes at the end of a turn, so they become
//! a part of the conversation. `claude -p --teleport` with a local hook that refuses the prompt fetches that
//! conversation to a file: no question to the model, no window, no use of the limit.

use super::runner::{LaunchSpec, Provider, ProviderError, ProviderUpdate, RemoteHandle, Started};
use super::Service;
use crate::voice::claude_live::Terminal;
use crate::within;
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime};

const HOOK: &str = include_str!("result.sh");
const HOOK_FILE: &str = ".claude/desk-result.sh";
const SETTINGS_FILE: &str = ".claude/settings.json";
/// A local hook that keeps the fetched conversation from going on here.
const REFUSE: &str = r#"{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"echo desk >&2; exit 2"}]}]}}"#;
const START_LIMIT: Duration = Duration::from_secs(120);
const FETCH_LIMIT: Duration = Duration::from_secs(90);
/// The agent left something running (a server) and wrote nothing for this long: it is done.
const SETTLED_SECS: i64 = 180;
const MOST_LINES: usize = 80;

pub struct ClaudeCloud {
    support: PathBuf,
    home: PathBuf,
}

/// What the owner may be asked for in words when Desk does not know the question.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Screen {
    Trust,
    Upload,
    Created(String),
    /// A question Desk has no consent to answer.
    Unknown(String),
    Busy,
}

/// The conversation as fetched.
#[derive(Debug, PartialEq)]
struct Reading {
    lines: Vec<String>,
    phase: Phase,
}

#[derive(Debug, PartialEq)]
enum Phase {
    Working,
    Waiting(String),
    Done { result: Result<Changes, String>, said: String },
    Limit(String),
    Broken(String),
}

#[derive(Debug, PartialEq)]
struct Changes {
    base: String,
    diff: Vec<u8>,
    /// Claude changed the project's settings of Claude Code, which Desk does not take back.
    settings: bool,
}

impl ClaudeCloud {
    pub fn new(support: PathBuf, home: PathBuf) -> Self {
        Self { support, home }
    }

    fn dir(&self) -> PathBuf {
        self.support.join("cloud")
    }

    fn account_env(&self, account: Option<&str>) -> Result<Vec<(String, String)>, ProviderError> {
        let vars = crate::accounts::env_for(&self.support, &self.home, "claude", account).map_err(ProviderError::Permanent)?;
        if vars.iter().any(|(k, _)| k == "DESK_API_ACCOUNT") {
            return Err(ProviderError::Permanent(
                tr!("Chmura Claude działa tylko z kontem claude.ai, nie z kluczem API", "Claude's cloud works only with a claude.ai account, not with an API key").into(),
            ));
        }
        Ok(vars)
    }

    /// The folder Desk talks to the cloud from: empty, so nothing of a project is loaded or run.
    fn desk_folder(&self) -> Result<PathBuf, String> {
        let dir = self.dir().join("fetch");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        if !dir.join(".git").exists() {
            git(&dir, &["init", "-q", "--template="], &[])?;
        }
        Ok(dir)
    }

    fn config_dir(&self, env: &[(String, String)]) -> PathBuf {
        env.iter()
            .find(|(k, _)| k == "CLAUDE_CONFIG_DIR")
            .map(|(_, dir)| PathBuf::from(dir))
            .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from))
            .unwrap_or_else(|| self.home.join(".claude"))
    }

    fn command(&self, env: &[(String, String)]) -> Result<Command, String> {
        let mut cmd = crate::background::command(crate::env::claude_bin());
        cmd.current_dir(self.desk_folder()?).env("DISABLE_AUTOUPDATER", "1").envs(env.iter().cloned());
        Ok(cmd)
    }

    fn fetch(&self, handle: &RemoteHandle) -> Result<String, Fetch> {
        let env = self.account_env(handle.account.as_deref()).map_err(|e| Fetch::Later(e.to_string()))?;
        let mut cmd = self.command(&env).map_err(Fetch::Later)?;
        cmd.args(["-p", "--teleport", &handle.remote_id, "--setting-sources", "", "--strict-mcp-config", "--tools", ""]);
        cmd.args(["--output-format", "json", "--settings", REFUSE, "x"]);
        let out = within::output(&mut cmd, FETCH_LIMIT).map_err(Fetch::Later)?;
        let id = serde_json::from_slice::<Value>(&out.stdout).ok().and_then(|v| session_id(&v));
        let Some(id) = id else {
            return Err(fetch_error(&format!("{}\n{}", String::from_utf8_lossy(&out.stderr), String::from_utf8_lossy(&out.stdout))));
        };
        let file = std::fs::read_dir(self.config_dir(&env).join("projects"))
            .map_err(|e| Fetch::Later(e.to_string()))?
            .flatten()
            .map(|d| d.path().join(format!("{id}.jsonl")))
            .find(|f| f.is_file())
            .ok_or_else(|| Fetch::Later(tr!("Claude Code nie zapisał rozmowy", "Claude Code did not save the conversation").into()))?;
        let text = std::fs::read(&file).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|e| Fetch::Later(e.to_string()));
        // This copy was made a moment ago for Desk alone; the next one is new.
        let _ = std::fs::remove_file(&file);
        text
    }

    fn send(&self, handle: &RemoteHandle, message: &str) -> Result<(), ProviderError> {
        let env = self.account_env(handle.account.as_deref())?;
        let mut cmd = self.command(&env).map_err(ProviderError::Transient)?;
        cmd.args(["-p", message, "--cloud", &handle.remote_id, "--output-format", "json"]);
        let out = within::output(&mut cmd, FETCH_LIMIT).map_err(ProviderError::Transient)?;
        let answer: Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
        if answer["ok"] == json!(true) {
            return Ok(());
        }
        let why = answer["error"].as_str().map(str::to_string).unwrap_or_else(|| last_line(&String::from_utf8_lossy(&out.stderr)));
        Err(ProviderError::Transient(why))
    }

    /// Runs `claude --cloud` in a hidden terminal and answers its two questions about `repo`.
    fn launch(&self, spec: &LaunchSpec, repo: &Path, env: &[(String, String)], allowed: &dyn Fn() -> bool) -> Result<String, ProviderError> {
        let mut cmd = crate::background::pty_command(crate::env::claude_bin());
        cmd.cwd(repo);
        cmd.env("TERM", "xterm-256color");
        cmd.env("DISABLE_AUTOUPDATER", "1");
        env.iter().for_each(|(k, v)| cmd.env(k, v));
        // The settings of the project are for the cloud; its hooks must not run here.
        cmd.args(["--setting-sources", "", "--strict-mcp-config"]);
        if let Some(model) = &spec.model {
            cmd.args(["--model", model]);
        }
        if let Some(effort) = &spec.effort {
            cmd.args(["--effort", effort]);
        }
        cmd.args(["--cloud", &brief(&spec.task)]);
        // Wide, so the path of the folder stays in one line.
        let mut term = Terminal::open(cmd, 50, 240).map_err(ProviderError::Permanent)?;
        let until = Instant::now() + START_LIMIT;
        let (mut pressed, mut unknown) = (Instant::now(), None::<(String, Instant)>);
        while Instant::now() < until {
            std::thread::sleep(Duration::from_millis(250));
            let screen = term.screen();
            match read_screen(&screen, repo) {
                Screen::Created(id) => return Ok(id),
                Screen::Trust | Screen::Upload => {
                    if !allowed() {
                        return Err(ProviderError::Permanent(super::refusal_message(super::Why::NoConsent)));
                    }
                    if pressed.elapsed() > Duration::from_millis(700) {
                        term.press(if chosen_yes(&screen) { b"\r" } else { b"\x1b[B" });
                        pressed = Instant::now();
                    }
                    unknown = None;
                }
                Screen::Unknown(text) => match &unknown {
                    Some((same, since)) if *same == text => {
                        if since.elapsed() > Duration::from_secs(6) {
                            return Err(ProviderError::Permanent(tr!(
                                format!("Claude Code pyta o coś, na co Desk nie ma Twojej zgody: „{text}”. Nic nie wysłano"),
                                format!("Claude Code asks something Desk has no consent to answer: “{text}”. Nothing was sent")
                            )));
                        }
                    }
                    _ => unknown = Some((text, Instant::now())),
                },
                Screen::Busy => unknown = None,
            }
            if term.ended() {
                // The last lines may still be on their way to the screen.
                std::thread::sleep(Duration::from_millis(400));
                let screen = term.screen();
                return match read_screen(&screen, repo) {
                    Screen::Created(id) => Ok(id),
                    _ => Err(start_error(&screen)),
                };
            }
        }
        Err(ProviderError::Transient(tr!("Claude Code nie wysłał kodu na czas", "Claude Code did not send the code in time").into()))
    }
}

impl Provider for ClaudeCloud {
    fn service(&self) -> Service {
        Service::Claude
    }

    /// Claude Code that has a cloud and is signed in with a plan, and git.
    fn ready(&self) -> bool {
        if cfg!(windows) || crate::agents::which("git").is_none() {
            return false;
        }
        let ask = |args: &[&str]| within::output(crate::background::command(crate::env::claude_bin()).args(args), Duration::from_secs(30)).map(|o| o.stdout).unwrap_or_default();
        let help = String::from_utf8_lossy(&ask(&["--help"])).into_owned();
        help.contains("--cloud") && help.contains("--teleport") && signed_in(&ask(&["auth", "status", "--json"]))
    }

    fn start(&self, spec: &LaunchSpec, allowed: &dyn Fn() -> bool) -> Result<Started, ProviderError> {
        let env = self.account_env(spec.account.as_deref())?;
        std::fs::create_dir_all(self.dir()).map_err(|e| ProviderError::Permanent(e.to_string()))?;
        let tmp = tempfile::Builder::new().prefix("send-").tempdir_in(self.dir()).map_err(|e| ProviderError::Permanent(e.to_string()))?;
        let repo = tmp.path().canonicalize().map_err(|e| ProviderError::Permanent(e.to_string()))?.join("repo");
        let sent = snapshot(&spec.work_dir, &spec.base_commit, &spec.base_branch, &repo).map_err(ProviderError::Permanent)?;
        let launched = self.launch(spec, &repo, &env, allowed);
        // Claude Code remembers the folder it was told to trust; the folder ends here, so that goes too.
        if let Ok(mut cmd) = self.command(&env) {
            let _ = within::output(cmd.args(["purge", "--yes"]).arg(&repo), Duration::from_secs(20));
        }
        let remote_id = launched?;
        let mut notes = vec![
            tr!("Desk: potwierdziłem w Twoim imieniu dwa pytania Claude’a: o zaufanie do tymczasowej kopii i o jej wysłanie do Anthropic.",
                "Desk: I answered Claude's two questions on your behalf: to trust the temporary copy and to send it to Anthropic.").to_string(),
        ];
        if !sent.left_out.is_empty() {
            let (n, names) = (sent.left_out.len(), sent.left_out.iter().take(3).cloned().collect::<Vec<_>>().join(", "));
            notes.push(tr!(format!("Desk: na komputerze zostało plików: {n} ({names})."), format!("Desk: files that stayed on this computer: {n} ({names}).")));
        }
        let url = format!("https://claude.ai/code/{remote_id}");
        Ok(Started {
            handle: RemoteHandle { remote_id, service: Service::Claude, account: spec.account.clone(), url: Some(url), base_tree: Some(sent.tree) },
            notes,
        })
    }

    fn poll(&self, handle: &RemoteHandle) -> ProviderUpdate {
        let text = match self.fetch(handle) {
            Ok(text) => text,
            Err(Fetch::Later(message)) => return ProviderUpdate::Unreachable { message },
            Err(Fetch::Gone) => {
                return ProviderUpdate::Failed {
                    message: tr!("Tej sesji nie ma już w chmurze", "This session is no longer in the cloud").into(),
                    retryable: false,
                    gone: true,
                };
            }
        };
        let Reading { lines, phase } = read(&text, now());
        match phase {
            Phase::Working => ProviderUpdate::Running { lines },
            Phase::Waiting(question) => ProviderUpdate::Waiting { lines, question },
            Phase::Limit(message) => ProviderUpdate::LimitExhausted { resets_at: None, message },
            Phase::Broken(message) => ProviderUpdate::Failed { message, retryable: true, gone: false },
            Phase::Done { result: Err(message), .. } => ProviderUpdate::NotFetched { lines, message },
            Phase::Done { result: Ok(changes), said } => {
                if handle.base_tree.as_ref().is_some_and(|t| *t != changes.base) {
                    return ProviderUpdate::NotFetched {
                        lines,
                        message: tr!("Zmiany z chmury nie są policzone od wysłanego kodu", "The changes from the cloud do not start from the code that was sent").into(),
                    };
                }
                if changes.diff.is_empty() {
                    return ProviderUpdate::Empty { lines, summary: said };
                }
                let mut lines = lines;
                if changes.settings {
                    lines.push(tr!(
                        "Desk: Claude zmienił też .claude/settings.json. Tej jednej zmiany Desk nie pobiera.",
                        "Desk: Claude also changed .claude/settings.json. Desk does not take back that one change."
                    ).into());
                }
                ProviderUpdate::Completed { diff: changes.diff, lines, summary: said }
            }
        }
    }

    fn resume(&self, handle: &RemoteHandle) -> Result<(), ProviderError> {
        self.send(handle, "Continue the task where it stopped.")
    }

    fn cancel(&self, handle: &RemoteHandle) -> Result<(), String> {
        self.send(handle, "Stop now and do nothing more.").map_err(|e| e.to_string())
    }
}

/// The task as Claude gets it. Without the second part it would push, or complain that it cannot.
fn brief(task: &str) -> String {
    format!(
        "{}\n\n(Note from Desk, which started this session: work on the files of this repository directly. There is no remote. \
         Desk takes the changed files back by itself when you finish, so do not push, open a pull request, or print the changes.)",
        task.trim()
    )
}

fn now() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

fn signed_in(json: &[u8]) -> bool {
    serde_json::from_slice::<Value>(json).is_ok_and(|v| v["loggedIn"] == json!(true) && v["authMethod"] == json!("claude.ai"))
}

fn session_id(answer: &Value) -> Option<String> {
    let last = answer.as_array().and_then(|a| a.last()).unwrap_or(answer);
    let id = last["session_id"].as_str()?;
    // It becomes the name of a file.
    (!id.is_empty() && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')).then(|| id.to_string())
}

// ── Out ─────────────────────────────────────────────────────────────────────

struct Sent {
    tree: String,
    left_out: Vec<String>,
}

fn git(dir: &Path, args: &[&str], input: &[u8]) -> Result<String, String> {
    git_env(dir, args, input, &[]).map(|out| String::from_utf8_lossy(&out).trim().to_string())
}

/// No hooks and no watcher of the person's repository run for what Desk does here.
pub(super) fn git_env(dir: &Path, args: &[&str], input: &[u8], env: &[(&str, &std::ffi::OsStr)]) -> Result<Vec<u8>, String> {
    let mut cmd = crate::background::command("git");
    cmd.arg("-C").arg(dir).args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false"]);
    cmd.args(args).envs(env.iter().copied()).env("GIT_LFS_SKIP_SMUDGE", "1");
    let mut child = cmd
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("git: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("git: stdin")?;
    let input = input.to_vec();
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let out = child.wait_with_output().map_err(|e| format!("git: {e}"))?;
    let _ = writer.join();
    if out.status.success() { Ok(out.stdout) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

/// Names that hold secrets. They stay here even when somebody committed them.
fn secret(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_lowercase();
    let sample = [".example", ".sample", ".template", ".dist"].iter().any(|end| name.ends_with(end));
    let env = name == ".env" || name == ".envrc" || name.starts_with(".env.") || name.ends_with(".env");
    let key = ["pem", "key", "p8", "p12", "pfx", "jks", "keystore", "tfvars", "mobileprovision"].iter().any(|ext| name.ends_with(&format!(".{ext}")));
    let known = ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", ".netrc", ".pgpass", "credentials.json"].contains(&name.as_str());
    (env && !sample) || key || known
}

/// A repository with one commit: the files of `commit`, without what must not leave the computer, and Desk's hook.
fn snapshot(from: &Path, commit: &str, branch: &str, to: &Path) -> Result<Sent, String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    git(to, &["init", "-q", "--template="], &[])?;
    let common = git(from, &["rev-parse", "--path-format=absolute", "--git-common-dir"], &[])?;
    let borrowed = to.join(".git/objects/info/alternates");
    std::fs::create_dir_all(borrowed.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(&borrowed, format!("{common}/objects\n")).map_err(|e| e.to_string())?;
    git(to, &["read-tree", commit], &[])?;

    // Files that were committed although git ignores them, secrets, and other repositories inside this one.
    let listed = git_env(to, &["ls-files", "-s", "-z"], &[], &[])?;
    let (mut names, mut out) = (Vec::new(), std::collections::BTreeSet::new());
    for entry in listed.split(|b| *b == 0).filter(|e| !e.is_empty()) {
        let tab = entry.iter().position(|b| *b == b'\t').ok_or("git ls-files")?;
        let name = &entry[tab + 1..];
        if entry.starts_with(b"160000") || secret(&String::from_utf8_lossy(name)) {
            out.insert(name.to_vec());
        }
        names.extend_from_slice(name);
        names.push(0);
    }
    // Asked in the project: also its own .git/info/exclude counts. Exit 1 means that none is ignored.
    let ignored = git_env(from, &["check-ignore", "--no-index", "-z", "--stdin"], &names, &[]);
    match ignored {
        Ok(found) => out.extend(found.split(|b| *b == 0).filter(|e| !e.is_empty()).map(<[u8]>::to_vec)),
        Err(e) if e.is_empty() => {}
        Err(e) => return Err(e),
    }
    let mut gone = Vec::new();
    out.iter().for_each(|name| {
        gone.extend_from_slice(name);
        gone.push(0);
    });
    git(to, &["update-index", "--force-remove", "-z", "--stdin"], &gone)?;
    git(to, &["checkout-index", "-a"], &[])?;

    let claude = to.join(".claude");
    if claude.is_symlink() || to.join(SETTINGS_FILE).is_symlink() {
        return Err(tr!("Folder .claude w projekcie jest dowiązaniem, więc Desk nie doda swojej części", "The .claude folder of the project is a link, so Desk cannot add its part").into());
    }
    std::fs::create_dir_all(&claude).map_err(|e| e.to_string())?;
    let own = std::fs::read(to.join(SETTINGS_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let settings = serde_json::to_string_pretty(&with_hook(own)).map_err(|e| e.to_string())?;
    std::fs::write(to.join(SETTINGS_FILE), settings).map_err(|e| e.to_string())?;
    std::fs::write(to.join(HOOK_FILE), HOOK).map_err(|e| e.to_string())?;
    git(to, &["add", "-f", SETTINGS_FILE, HOOK_FILE], &[])?;
    let tree = git(to, &["write-tree"], &[])?;
    let made = git(to, &["-c", "user.name=Desk", "-c", "user.email=desk@localhost", "commit-tree", &tree, "-m", "Code sent by Desk"], &[])?;
    // `branch` may be a short commit id when no branch is checked out.
    let name = if git(to, &["check-ref-format", "--branch", branch], &[]).is_ok() { branch } else { "main" };
    git(to, &["update-ref", &format!("refs/heads/{name}"), &made], &[])?;
    git(to, &["symbolic-ref", "HEAD", &format!("refs/heads/{name}")], &[])?;
    // Only what this commit holds comes over from the project; then the two have nothing in common.
    git(to, &["repack", "-a", "-d", "-q"], &[])?;
    std::fs::remove_file(&borrowed).map_err(|e| e.to_string())?;
    git(to, &["fsck", "--connectivity-only", "--no-dangling"], &[])?;
    Ok(Sent { tree, left_out: out.iter().map(|n| String::from_utf8_lossy(n).into_owned()).collect() })
}

/// The project's settings of Claude Code with Desk's hook added.
fn with_hook(own: Option<Value>) -> Value {
    let mut all = own.filter(Value::is_object).unwrap_or_else(|| json!({}));
    let map = all.as_object_mut().expect("an object");
    map.remove("disableAllHooks");
    if !map.get("hooks").is_some_and(Value::is_object) {
        map.insert("hooks".into(), json!({}));
    }
    for (event, part) in [("SessionStart", "start"), ("Stop", "stop"), ("StopFailure", "stop")] {
        let hook = json!({"hooks": [{"type": "command", "command": format!("sh \"$CLAUDE_PROJECT_DIR/{HOOK_FILE}\" {part}"), "timeout": 300}]});
        let list = &mut all["hooks"][event];
        match list.as_array_mut() {
            Some(list) => list.push(hook),
            None => *list = json!([hook]),
        }
    }
    all
}

/// The part of the screen after the last full line above a question, with spaces of the frame gone.
fn read_screen(screen: &str, repo: &Path) -> Screen {
    let lines: Vec<&str> = screen.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if screen.contains("Created cloud session") {
        let id: Option<String> = screen.split("session_").skip(1).map(|t| t.chars().take_while(char::is_ascii_alphanumeric).collect()).find(|t: &String| t.len() >= 16);
        return id.map_or(Screen::Busy, |id| Screen::Created(format!("session_{id}")));
    }
    if !lines.iter().any(|l| l.starts_with('❯')) {
        return Screen::Busy;
    }
    let here = repo.to_string_lossy();
    let about_repo = lines.iter().any(|l| *l == here);
    let offers = |text: &str| lines.iter().any(|l| l.trim_start_matches('❯').trim().starts_with(text));
    if about_repo && lines.contains(&"Trust this folder?") && offers("Yes, I trust this folder") {
        return Screen::Trust;
    }
    if about_repo && lines.contains(&"Upload this repository to Anthropic?") && offers("Yes, upload it") {
        return Screen::Upload;
    }
    let question = lines.iter().find(|l| l.ends_with('?')).or(lines.first()).copied().unwrap_or_default();
    Screen::Unknown(question.chars().take(160).collect())
}

fn chosen_yes(screen: &str) -> bool {
    screen.lines().any(|l| l.trim().strip_prefix('❯').is_some_and(|l| l.trim().starts_with("Yes,")))
}

fn last_line(text: &str) -> String {
    text.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or_default().chars().take(300).collect()
}

fn start_error(screen: &str) -> ProviderError {
    let why = last_line(screen);
    if crate::router::is_limit_error(&why) {
        ProviderError::LimitExhausted { resets_at: None, message: why }
    } else if offline(&why) {
        ProviderError::Transient(tr!("Nie ma połączenia z chmurą Claude", "There is no connection to Claude's cloud").into())
    } else if why.is_empty() {
        ProviderError::Transient(tr!("Claude Code zakończył się bez słowa", "Claude Code ended without a word").into())
    } else {
        ProviderError::Permanent(why)
    }
}

// ── Back ────────────────────────────────────────────────────────────────────

#[derive(Debug, PartialEq)]
enum Fetch {
    /// Nothing is lost: the same question may work in a moment.
    Later(String),
    Gone,
}

fn offline(text: &str) -> bool {
    let t = text.to_lowercase();
    ["econn", "enotfound", "etimedout", "eai_again", "fetch failed", "network", "socket", "timed out", "unable to connect"].iter().any(|w| t.contains(w))
}

fn fetch_error(text: &str) -> Fetch {
    if text.contains("Session not found") {
        return Fetch::Gone;
    }
    Fetch::Later(if offline(text) {
        tr!("Nie ma połączenia z chmurą Claude", "There is no connection to Claude's cloud").into()
    } else if text.contains("auth login") || text.contains("/login") {
        tr!("Claude Code jest wylogowany. Zaloguj się na to konto", "Claude Code is signed out. Sign in to this account").into()
    } else {
        last_line(text)
    })
}

fn words(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

fn short(text: &str, most: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= most { line } else { format!("{}…", line.chars().take(most).collect::<String>()) }
}

/// What the agent did in one line, like in a terminal.
fn step(tool: &Value) -> String {
    let (name, input) = (tool["name"].as_str().unwrap_or_default(), &tool["input"]);
    let about = ["command", "file_path", "path", "pattern", "description", "url", "query"].iter().find_map(|k| input[*k].as_str()).unwrap_or_default();
    let about = about.strip_prefix("/home/user/repo/").unwrap_or(about);
    if name == "Bash" { format!("$ {}", short(about, 140)) } else { short(&format!("● {name} {about}"), 142) }
}

/// Reads a fetched conversation. It ends with what the fetching itself added, which does not count.
fn read(text: &str, now: i64) -> Reading {
    let mut lines = Vec::new();
    let (mut said, mut phase, mut result) = (String::new(), Phase::Working, None);
    // Tools that were called and gave nothing back yet.
    let mut open: Vec<(String, String)> = Vec::new();
    for row in text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        let message = &row["message"];
        match row["type"].as_str() {
            Some("user") => {
                let said_by = words(&message["content"]);
                if row["isMeta"] == json!(true) && said_by.starts_with("This session is being continued from another machine") {
                    break;
                }
                let mut tools = 0;
                for part in message["content"].as_array().into_iter().flatten().filter(|p| p["type"] == json!("tool_result")) {
                    tools += 1;
                    if !words(&part["content"]).contains("Tool call result not in this copy") {
                        open.retain(|(id, _)| Some(id.as_str()) != part["tool_use_id"].as_str());
                    }
                }
                if tools == 0 {
                    // A new turn: what the last one gave is not the end any more.
                    (phase, result) = (Phase::Working, None);
                    open.clear();
                }
            }
            Some("assistant") => {
                let spoken = words(&message["content"]);
                if row["isApiErrorMessage"] == json!(true) {
                    let limit = row["error"] == json!("rate_limit") || crate::router::is_limit_error(&spoken);
                    lines.push(format!("✗ {}", short(&spoken, 200)));
                    phase = if limit { Phase::Limit(short(&spoken, 200)) } else { Phase::Broken(short(&spoken, 200)) };
                    continue;
                }
                // Claude Code writes such an answer itself when it fetches a session in the middle of a step.
                if message["model"] == json!("<synthetic>") {
                    continue;
                }
                phase = Phase::Working;
                for part in message["content"].as_array().into_iter().flatten() {
                    match part["type"].as_str() {
                        Some("text") => {
                            said = part["text"].as_str().unwrap_or_default().trim().to_string();
                            lines.extend(said.lines().filter(|l| !l.trim().is_empty()).map(|l| short(l, 400)));
                        }
                        Some("tool_use") => {
                            lines.push(step(part));
                            let question = match part["name"].as_str() {
                                Some("AskUserQuestion") => part["input"]["questions"][0]["question"].as_str().unwrap_or_default().to_string(),
                                Some("ExitPlanMode") => tr!("Czy plan jest dobry?", "Is the plan good?").to_string(),
                                _ => String::new(),
                            };
                            open.push((part["id"].as_str().unwrap_or_default().to_string(), question));
                        }
                        _ => {}
                    }
                }
            }
            Some("attachment") => {
                let hook = &row["attachment"];
                let printed = hook["stdout"].as_str().unwrap_or_default();
                if hook["type"] == json!("hook_success") && printed.starts_with("DESK-RESULT ") {
                    result = Some((printed.to_string(), row["timestamp"].as_str().and_then(seconds).unwrap_or(now)));
                }
            }
            Some("system") if row["subtype"] == json!("stop_hook_summary") => {
                if matches!(phase, Phase::Working) {
                    phase = Phase::Done { result: Err(String::new()), said: said.clone() };
                }
            }
            _ => {}
        }
    }
    if let Phase::Done { .. } = phase {
        phase = match &result {
            None => Phase::Done { result: Err(tr!("Chmura nie oddała zmian", "The cloud did not hand the changes back").into()), said },
            // Work goes on behind a finished turn; the agent speaks again when it ends.
            Some((printed, at)) if printed.contains(" busy=1") && now - at < SETTLED_SECS => Phase::Working,
            Some((printed, _)) => Phase::Done { result: unpack(printed), said },
        };
    } else if matches!(phase, Phase::Working)
        && let Some((_, question)) = open.iter().find(|(_, q)| !q.is_empty())
    {
        phase = Phase::Waiting(short(question, 400));
    }
    if lines.len() > MOST_LINES {
        lines.drain(..lines.len() - MOST_LINES);
    }
    Reading { lines, phase }
}

fn seconds(stamp: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(stamp).ok().map(|t| t.timestamp())
}

/// The changes as `result.sh` printed them.
fn unpack(printed: &str) -> Result<Changes, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let damaged = || tr!("Zmiany z chmury przyszły uszkodzone", "The changes from the cloud arrived damaged").to_string();
    let (head, body) = printed.split_once('\n').ok_or_else(damaged)?;
    let field = |name: &str| head.split(' ').find_map(|f| f.strip_prefix(name)?.strip_prefix('=')).unwrap_or_default().to_string();
    let packed: String = body.split("DESK-RESULT-END").next().unwrap_or_default().split_whitespace().collect();
    let size: u64 = field("size").parse().map_err(|_| damaged())?;
    if packed.is_empty() && size > 0 {
        let mb = size as f64 / 1_000_000.0;
        return Err(tr!(format!("Zmiany są za duże, żeby je pobrać ({mb:.1} MB)"), format!("The changes are too large to fetch ({mb:.1} MB)")));
    }
    if !body.contains("DESK-RESULT-END") {
        return Err(damaged());
    }
    let zipped = STANDARD.decode(packed).map_err(|_| damaged())?;
    let mut diff = Vec::new();
    // A few MB packed: far more than this unpacked is not a change of code.
    flate2::read::GzDecoder::new(&zipped[..]).take(256 * 1024 * 1024).read_to_end(&mut diff).map_err(|_| damaged())?;
    if format!("{:x}", Sha256::digest(&diff)) != field("sum") {
        return Err(damaged());
    }
    Ok(Changes { base: field("base"), diff, settings: field("rules") == "1" })
}

#[cfg(test)]
#[path = "claude_tests.rs"]
mod tests;
