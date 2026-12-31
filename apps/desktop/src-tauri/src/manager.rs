//! Manager mode: what the engine in `orchestrator` needs beyond running nodes.
//!
//! - review verdicts: a reviewer grades every criterion DONE / PARTIAL / MISSING;
//!   [`review_grades`] reads those grades so gaps go back to the writer.
//! - the final gate: [`run_gate`] merges the finished branches into a separate
//!   gate worktree, runs the project's own checks there and reports
//!   works / partial / none. It never touches the project's checked-out branch,
//!   never installs the app and never pushes.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

// ---- review verdicts ------------------------------------------------------------

/// Grades found in a reviewer's text.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Grades {
    /// Lines graded at all (DONE, PARTIAL or MISSING).
    pub graded: usize,
    /// Lines graded PARTIAL or MISSING, trimmed.
    pub gaps: Vec<String>,
}

/// A line counts when it holds exactly one grade word in capitals. A line that
/// names several (the legend "DONE / PARTIAL / MISSING") is not a verdict.
pub fn review_grades(text: &str) -> Grades {
    let mut out = Grades::default();
    for line in text.lines() {
        let mut found: Vec<&str> = Vec::new();
        for word in line.split(|c: char| !c.is_ascii_alphabetic()) {
            if matches!(word, "DONE" | "PARTIAL" | "MISSING") && !found.contains(&word) {
                found.push(word);
            }
        }
        if found.len() != 1 {
            continue;
        }
        out.graded += 1;
        if found[0] != "DONE" && out.gaps.len() < 20 {
            let line = line.trim();
            out.gaps.push(line.chars().take(400).collect());
        }
    }
    out
}

// ---- final gate -------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    /// All branches merged and every check passed.
    Works,
    /// Something merged or passed, but not everything.
    Partial,
    /// Nothing merged, or nothing passed.
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StepState {
    Pending,
    Running,
    Passed,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateStep {
    pub name: String,
    pub state: StepState,
    /// Tail of the output (bounded).
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateReport {
    pub workflow_id: String,
    pub finished: bool,
    pub verdict: Option<Verdict>,
    pub merged: Vec<String>,
    pub conflicts: Vec<String>,
    pub steps: Vec<GateStep>,
    pub note: String,
}

/// One check of the gate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GateCommand {
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
    /// Relative to the gate worktree.
    pub dir: String,
    /// An install step: failing it only skips the checks, it is not a check itself.
    pub setup: bool,
}

fn cmd(name: &str, program: &str, args: &[&str], dir: &str, setup: bool) -> GateCommand {
    GateCommand {
        name: name.into(),
        program: program.into(),
        args: args.iter().map(|s| s.to_string()).collect(),
        dir: dir.into(),
        setup,
    }
}

fn cargo_dirs(root: &Path, rel: &str, depth: usize, out: &mut Vec<String>) {
    if depth > 3 || out.len() >= 3 {
        return;
    }
    let dir = root.join(rel);
    if dir.join("Cargo.toml").is_file() {
        out.push(if rel.is_empty() { ".".into() } else { rel.into() });
        return;
    }
    let Ok(read) = std::fs::read_dir(&dir) else { return };
    let mut names: Vec<String> = read
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| !n.starts_with('.') && !matches!(n.as_str(), "node_modules" | "target" | "dist"))
        .collect();
    names.sort();
    for name in names {
        let next = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        cargo_dirs(root, &next, depth + 1, out);
    }
}

/// The project's own checks, found from its files: `typecheck` and `test` scripts
/// of package.json, `cargo test` for every Cargo.toml (up to 3, shallow).
pub fn detect_commands(root: &Path) -> Vec<GateCommand> {
    let mut out = Vec::new();
    if let Ok(text) = std::fs::read_to_string(root.join("package.json")) {
        let scripts = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|v| v.get("scripts").cloned())
            .unwrap_or_default();
        let has = |name: &str| scripts.get(name).and_then(|s| s.as_str()).is_some();
        let pnpm = root.join("pnpm-lock.yaml").is_file();
        if pnpm {
            out.push(cmd("pnpm install", "pnpm", &["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"], ".", true));
        } else if root.join("package-lock.json").is_file() {
            out.push(cmd("npm ci", "npm", &["ci", "--ignore-scripts", "--prefer-offline"], ".", true));
        }
        let runner = if pnpm { "pnpm" } else { "npm" };
        if has("typecheck") {
            out.push(cmd(&format!("{runner} typecheck"), runner, &["run", "typecheck"], ".", false));
        }
        if has("test") {
            out.push(cmd(&format!("{runner} test"), runner, &["run", "test"], ".", false));
        }
    }
    let mut dirs = Vec::new();
    cargo_dirs(root, "", 0, &mut dirs);
    for dir in dirs {
        out.push(cmd(&format!("cargo test ({dir})"), "cargo", &["test"], &dir, false));
    }
    out
}

fn verdict(merged: usize, conflicts: usize, checks: &[(bool, bool)]) -> Verdict {
    // checks: (ran, passed) per real check.
    let passed = checks.iter().filter(|(ran, ok)| *ran && *ok).count();
    let all_pass = !checks.is_empty() && passed == checks.len();
    if merged > 0 && conflicts == 0 && all_pass {
        Verdict::Works
    } else if merged == 0 || passed == 0 && !checks.is_empty() {
        Verdict::None
    } else {
        Verdict::Partial
    }
}

/// Merge `branches` (in order) with `merge`, then run `commands` with `run`.
/// `merge` returns Err for a conflict (already aborted). `run` returns
/// (passed, output tail). `progress` sees the report after every step.
pub fn run_gate(
    workflow_id: &str,
    branches: &[(String, String)],
    commands: &[GateCommand],
    merge: &mut dyn FnMut(&str) -> Result<(), String>,
    run: &mut dyn FnMut(&GateCommand) -> (bool, String),
    progress: &mut dyn FnMut(&GateReport),
) -> GateReport {
    let mut report = GateReport {
        workflow_id: workflow_id.into(),
        finished: false,
        verdict: None,
        merged: vec![],
        conflicts: vec![],
        steps: commands
            .iter()
            .map(|c| GateStep { name: c.name.clone(), state: StepState::Pending, output: String::new() })
            .collect(),
        note: String::new(),
    };
    progress(&report);
    for (name, branch) in branches {
        match merge(branch) {
            Ok(()) => report.merged.push(name.clone()),
            Err(e) => {
                report.conflicts.push(format!("{name}: {}", e.chars().take(300).collect::<String>()));
            }
        }
        progress(&report);
    }
    let mut checks: Vec<(bool, bool)> = Vec::new();
    let mut setup_failed = false;
    if report.merged.is_empty() {
        report.note = "Nie scalono żadnej gałęzi.".into();
    }
    for (i, c) in commands.iter().enumerate() {
        if report.merged.is_empty() || (setup_failed && !c.setup) {
            report.steps[i].state = StepState::Skipped;
            if !c.setup {
                checks.push((false, false));
            }
            continue;
        }
        report.steps[i].state = StepState::Running;
        progress(&report);
        let (ok, output) = run(c);
        report.steps[i].state = if ok { StepState::Passed } else { StepState::Failed };
        report.steps[i].output = output;
        if c.setup {
            setup_failed |= !ok;
        } else {
            checks.push((true, ok));
        }
        progress(&report);
    }
    if checks.is_empty() && !report.merged.is_empty() && report.note.is_empty() {
        report.note = "Projekt nie ma rozpoznanych testów, więc wynik nie jest potwierdzony.".into();
    }
    report.verdict = Some(if checks.is_empty() && !report.merged.is_empty() && report.conflicts.is_empty() {
        Verdict::Partial
    } else {
        verdict(report.merged.len(), report.conflicts.len(), &checks)
    });
    report.finished = true;
    progress(&report);
    report
}

// ---- running it for real ----------------------------------------------------------

fn tail(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.len() <= max {
        return text.to_string();
    }
    let start = text.ceil_char_boundary(text.len() - max);
    format!("…{}", &text[start..])
}

/// Environment names a gate command may keep: no tokens, keys or Desk's own variables.
fn env_allowed(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    let secret = ["TOKEN", "KEY", "SECRET", "PASSWORD", "PASSWD", "CREDENTIAL", "AUTH", "COOKIE", "SESSION"]
        .iter()
        .any(|w| upper.contains(w));
    if secret || upper.starts_with("AWS_") || upper.starts_with("GITHUB_") || upper.starts_with("DESK") || upper.starts_with("MCP") {
        return false;
    }
    matches!(upper.as_str(), "PATH" | "HOME" | "LANG" | "TMPDIR" | "USER" | "LOGNAME" | "SHELL" | "TERM" | "CARGO_HOME" | "RUSTUP_HOME" | "PNPM_HOME" | "CI")
        || upper.starts_with("LC_")
        || upper.starts_with("PNPM_")
        || upper.starts_with("NPM_CONFIG_STORE")
        || upper.starts_with("XDG_")
}

/// The scrubbed environment of a gate command.
pub fn scrub_env(vars: impl IntoIterator<Item = (String, String)>) -> Vec<(String, String)> {
    vars.into_iter().filter(|(k, _)| env_allowed(k)).collect()
}

/// Runs one check in `dir`, output to a temp file (no pipe to fill up), with a timeout.
pub fn run_command(dir: &Path, c: &GateCommand, timeout: Duration) -> (bool, String) {
    let Some(program) = crate::agents::which(&c.program) else {
        return (false, format!("Nie znaleziono programu {}", c.program));
    };
    let Ok(log) = tempfile::tempfile() else { return (false, "Nie można utworzyć pliku wyniku".into()) };
    let Ok(err) = log.try_clone() else { return (false, "Nie można utworzyć pliku wyniku".into()) };
    let changes = front_check::background::appimage_changes(program.as_os_str());
    let outside = std::env::vars().filter_map(|(name, value)| match changes.iter().find(|(other, _)| *other == *name) {
        Some((_, new)) => Some((name, new.clone()?.into_string().ok()?)),
        None => Some((name, value)),
    });
    let mut child = match crate::background::command(program)
        .args(&c.args)
        .current_dir(dir.join(&c.dir))
        .env_clear()
        .envs(scrub_env(outside))
        .env("CI", "1")
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone().unwrap())
        .stderr(err)
        .spawn()
    {
        Ok(child) => child,
        Err(e) => return (false, e.to_string()),
    };
    let until = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(200)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    use std::io::{Read, Seek};
    let mut log = log;
    let mut text = String::new();
    let _ = log.rewind();
    let mut bytes = Vec::new();
    let _ = log.read_to_end(&mut bytes);
    text.push_str(&String::from_utf8_lossy(&bytes));
    match status {
        Some(s) => (s.success(), tail(&text, 4000)),
        None => (false, format!("Przekroczono limit czasu.\n{}", tail(&text, 3000))),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub branch: String,
    pub path: String,
    pub diff: String,
}

fn is_build_file(path: &str, referenced: &[String]) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    matches!(
        name,
        "package.json" | "pnpm-workspace.yaml" | ".npmrc" | ".yarnrc" | ".yarnrc.yml" | "Cargo.toml" | "Cargo.lock" | "build.rs"
            | "Makefile" | "makefile" | "GNUmakefile" | "justfile" | "Justfile" | "package-lock.json" | "yarn.lock" | "pnpm-lock.yaml"
            | "bun.lockb" | "bun.lock" | "rust-toolchain" | "rust-toolchain.toml"
    ) || name.ends_with(".lock")
        || path.contains(".cargo/config")
        || referenced.iter().any(|r| r == path)
}

/// Files named by the `typecheck`/`test` scripts of package.json (paths that exist in `root`).
fn referenced_scripts(root: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(root.join("package.json")) else { return vec![] };
    let scripts = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|v| v.get("scripts").cloned()).unwrap_or_default();
    let mut out = Vec::new();
    for key in ["typecheck", "test", "pretest", "posttest", "pretypecheck"] {
        let Some(line) = scripts.get(key).and_then(|s| s.as_str()) else { continue };
        for token in line.split_whitespace() {
            let token = token.trim_matches(|c| c == '"' || c == '\'').trim_start_matches("./");
            if token.contains('/') || [".mjs", ".js", ".cjs", ".ts", ".sh", ".py"].iter().any(|e| token.ends_with(e)) {
                out.push(token.to_string());
            }
        }
    }
    out
}

/// Build-relevant files that `branches` changed against the project's HEAD, with their diffs.
/// These run code (install and test scripts), so the owner sees them before the gate starts.
pub fn changed_build_files(project: &Path, branches: &[(String, String)]) -> Vec<ChangedFile> {
    let referenced = referenced_scripts(project);
    let mut out = Vec::new();
    for (name, branch) in branches {
        let range = format!("HEAD...{branch}");
        let Ok(list) = crate::orchestrator::git(project, &["diff", "--name-only", &range]) else { continue };
        for path in list.lines().map(str::trim).filter(|p| !p.is_empty() && is_build_file(p, &referenced)) {
            let diff = crate::orchestrator::git(project, &["diff", &range, "--", path]).unwrap_or_default();
            out.push(ChangedFile { branch: name.clone(), path: path.to_string(), diff: tail(&diff, 6000) });
        }
    }
    out
}

/// Gates in flight or finished, by workflow id. In memory: a gate is cheap to run again.
#[derive(Default, Clone)]
pub struct Gates(Arc<Mutex<HashMap<String, GateReport>>>);

impl Gates {
    pub fn get(&self, id: &str) -> Option<GateReport> {
        self.0.lock().unwrap().get(id).cloned()
    }
    pub fn clear(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }
    /// Reserve the slot; false when a gate already runs or finished for this run.
    fn begin(&self, id: &str) -> bool {
        let mut map = self.0.lock().unwrap();
        if map.contains_key(id) {
            return false;
        }
        map.insert(
            id.into(),
            GateReport {
                workflow_id: id.into(),
                finished: false,
                verdict: None,
                merged: vec![],
                conflicts: vec![],
                steps: vec![],
                note: "Przygotowanie bramki.".into(),
            },
        );
        true
    }
    fn put(&self, report: &GateReport) {
        self.0.lock().unwrap().insert(report.workflow_id.clone(), report.clone());
    }
    fn fail(&self, id: &str, note: String) {
        self.put(&GateReport {
            workflow_id: id.into(),
            finished: true,
            verdict: Some(Verdict::None),
            merged: vec![],
            conflicts: vec![],
            steps: vec![],
            note,
        });
    }

    /// Start the gate of a finished workflow on a thread. Does nothing when it
    /// already ran for this run (`clear` is called when the workflow runs again).
    /// `finished`: (display name, branch) of every task that is done and reviewed, in plan order.
    pub fn start(&self, workflow_id: &str, project: &Path, finished: Vec<(String, String)>) -> bool {
        if !self.begin(workflow_id) {
            return false;
        }
        let (gates, id, project) = (self.clone(), workflow_id.to_string(), project.to_path_buf());
        let spawned = std::thread::Builder::new().name("manager-gate".into()).spawn(move || {
            let run = std::panic::AssertUnwindSafe(|| gates.execute(&id, &project, &finished));
            if std::panic::catch_unwind(run).is_err() {
                gates.fail(&id, "Wewnętrzny błąd bramki.".into());
            }
        });
        if spawned.is_err() {
            self.fail(workflow_id, "Nie udało się uruchomić bramki.".into());
        }
        true
    }

    fn execute(&self, id: &str, project: &Path, finished: &[(String, String)]) {
        let branch = crate::orchestrator::node_branch(id, "gate");
        let make = || crate::orchestrator::create_worktree(project, id, "gate");
        let gate = match crate::worktree_disk::patiently(project, &format!("{id}/gate"), &branch, || true, make) {
            Ok(path) => path,
            Err(e) => return self.fail(id, format!("Nie utworzono worktree bramki: {e}")),
        };
        let commands = detect_commands(&gate);
        let mut merge = |branch: &str| crate::orchestrator::merge_branch(&gate, branch);
        let mut run = |c: &GateCommand| run_command(&gate, c, Duration::from_secs(30 * 60));
        let mut progress = |r: &GateReport| self.put(r);
        run_gate(id, finished, &commands, &mut merge, &mut run, &mut progress);
    }
}

/// Where the gate of a workflow works.
pub fn gate_path(project: &Path, workflow: &str) -> Result<PathBuf, String> {
    crate::orchestrator::worktree_folder(project, workflow, "gate")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grades_count_one_grade_lines_and_ignore_the_legend() {
        let text = "Legenda: DONE / PARTIAL / MISSING\n1. DONE - parser, src/a.rs:10\n2. PARTIAL - brak testu\n- MISSING: obsługa błędu\nTekst bez oceny.\nWynik done małymi literami";
        let g = review_grades(text);
        assert_eq!(g.graded, 3);
        assert_eq!(g.gaps, vec!["2. PARTIAL - brak testu", "- MISSING: obsługa błędu"]);
    }

    #[test]
    fn no_grades_means_not_graded() {
        assert_eq!(review_grades("Wszystko wygląda dobrze."), Grades::default());
    }

    fn c(name: &str, setup: bool) -> GateCommand {
        cmd(name, "x", &[], ".", setup)
    }

    fn gate(
        merge_fail: &[&str],
        fail: &[&str],
        commands: &[GateCommand],
    ) -> GateReport {
        let branches = vec![("a".to_string(), "wf/x/a".to_string()), ("b".to_string(), "wf/x/b".to_string())];
        let mut merge = |b: &str| if merge_fail.iter().any(|f| b.ends_with(f)) { Err("conflict".to_string()) } else { Ok(()) };
        let mut run = |c: &GateCommand| (!fail.contains(&c.name.as_str()), String::new());
        let mut seen = 0;
        let mut progress = |_: &GateReport| seen += 1;
        let report = run_gate("x", &branches, commands, &mut merge, &mut run, &mut progress);
        assert!(seen >= 3);
        report
    }

    #[test]
    fn everything_green_works() {
        let r = gate(&[], &[], &[c("install", true), c("typecheck", false), c("test", false)]);
        assert_eq!(r.verdict, Some(Verdict::Works));
        assert!(r.finished);
        assert_eq!(r.merged, ["a", "b"]);
    }

    #[test]
    fn a_failed_check_or_a_conflict_is_partial() {
        let r = gate(&[], &["test"], &[c("typecheck", false), c("test", false)]);
        assert_eq!(r.verdict, Some(Verdict::Partial));
        let r = gate(&["b"], &[], &[c("typecheck", false)]);
        assert_eq!(r.verdict, Some(Verdict::Partial));
        assert_eq!(r.conflicts.len(), 1);
        assert_eq!(r.merged, ["a"]);
    }

    #[test]
    fn nothing_merged_or_nothing_passing_is_none() {
        let r = gate(&["a", "b"], &[], &[c("test", false)]);
        assert_eq!(r.verdict, Some(Verdict::None));
        assert_eq!(r.steps[0].state, StepState::Skipped);
        let r = gate(&[], &["typecheck", "test"], &[c("typecheck", false), c("test", false)]);
        assert_eq!(r.verdict, Some(Verdict::None));
    }

    #[test]
    fn failed_install_skips_the_checks_and_is_none() {
        let r = gate(&[], &["install"], &[c("install", true), c("test", false)]);
        assert_eq!(r.steps[0].state, StepState::Failed);
        assert_eq!(r.steps[1].state, StepState::Skipped);
        assert_eq!(r.verdict, Some(Verdict::None));
    }

    #[test]
    fn a_project_without_checks_is_never_works() {
        let r = gate(&[], &[], &[]);
        assert_eq!(r.verdict, Some(Verdict::Partial));
        assert!(r.note.contains("nie ma rozpoznanych testów"));
    }

    #[test]
    fn detects_the_projects_own_checks() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"scripts":{"typecheck":"tsc","test":"vitest"}}"#).unwrap();
        std::fs::write(dir.path().join("pnpm-lock.yaml"), "").unwrap();
        std::fs::create_dir_all(dir.path().join("apps/x/src-tauri")).unwrap();
        std::fs::write(dir.path().join("apps/x/src-tauri/Cargo.toml"), "").unwrap();
        std::fs::create_dir_all(dir.path().join("node_modules/y")).unwrap();
        std::fs::write(dir.path().join("node_modules/y/Cargo.toml"), "").unwrap();
        let names: Vec<String> = detect_commands(dir.path()).into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["pnpm install", "pnpm typecheck", "pnpm test", "cargo test (apps/x/src-tauri)"]);
    }

    #[test]
    fn run_command_reports_failure_and_missing_programs() {
        let dir = tempfile::tempdir().unwrap();
        let (ok, out) = run_command(dir.path(), &cmd("n", "definitely-not-a-program-xyz", &[], ".", false), Duration::from_secs(5));
        assert!(!ok && out.contains("Nie znaleziono"));
        if cfg!(unix) {
            let (ok, out) = run_command(dir.path(), &cmd("e", "sh", &["-c", "echo hello; exit 3"], ".", false), Duration::from_secs(5));
            assert!(!ok && out.contains("hello"));
            let (ok, _) = run_command(dir.path(), &cmd("s", "sh", &["-c", "sleep 5"], ".", false), Duration::from_millis(300));
            assert!(!ok);
        }
    }

    #[test]
    fn install_never_runs_dependency_scripts() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"scripts":{"test":"x"}}"#).unwrap();
        std::fs::write(dir.path().join("pnpm-lock.yaml"), "").unwrap();
        let install = detect_commands(dir.path()).remove(0);
        assert!(install.setup && install.args.contains(&"--ignore-scripts".to_string()));
        assert!(install.args.contains(&"--frozen-lockfile".to_string()));
    }

    #[test]
    fn the_gate_environment_drops_secrets_and_desk_variables() {
        let vars = [
            "PATH", "HOME", "LANG", "LC_ALL", "CARGO_HOME", "RUSTUP_HOME", "PNPM_HOME", "NPM_CONFIG_STORE_DIR",
            "GITHUB_TOKEN", "GH_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "AWS_ACCESS_KEY_ID", "AWS_REGION", "NPM_TOKEN",
            "MY_SECRET", "DB_PASSWORD", "DESK_MCP_TOKEN", "DESK_SUPPORT_DIR", "SSH_AUTH_SOCK", "RANDOM_VAR",
        ]
        .map(|k| (k.to_string(), "v".to_string()));
        let kept: Vec<String> = scrub_env(vars).into_iter().map(|(k, _)| k).collect();
        assert_eq!(kept, ["PATH", "HOME", "LANG", "LC_ALL", "CARGO_HOME", "RUSTUP_HOME", "PNPM_HOME", "NPM_CONFIG_STORE_DIR"]);
    }

    #[test]
    fn a_gate_command_does_not_see_the_owners_secrets() {
        if !cfg!(unix) {
            return;
        }
        // SAFETY of the test: a variable only this test reads.
        unsafe { std::env::set_var("DESK_TEST_SECRET_TOKEN", "leak") };
        let dir = tempfile::tempdir().unwrap();
        let (ok, out) = run_command(dir.path(), &cmd("e", "sh", &["-c", "echo \"[$DESK_TEST_SECRET_TOKEN]\""], ".", false), Duration::from_secs(5));
        assert!(ok && out.contains("[]"), "{out}");
    }

    #[test]
    fn build_files_changed_by_a_branch_are_found_with_their_diff() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let git = |args: &[&str]| crate::orchestrator::git(p, &["-c", "user.email=a@b.c", "-c", "user.name=t"].iter().chain(args).copied().collect::<Vec<_>>()).unwrap();
        git(&["init", "-b", "main"]);
        std::fs::write(p.join("package.json"), r#"{"scripts":{"test":"node scripts/check.mjs"}}"#).unwrap();
        std::fs::create_dir_all(p.join("scripts")).unwrap();
        std::fs::write(p.join("scripts/check.mjs"), "1").unwrap();
        std::fs::write(p.join("a.txt"), "a").unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-m", "base"]);
        git(&["switch", "-c", "task"]);
        std::fs::write(p.join("a.txt"), "b").unwrap();
        std::fs::write(p.join("scripts/check.mjs"), "2").unwrap();
        std::fs::write(p.join("pnpm-lock.yaml"), "x").unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-m", "task"]);
        git(&["switch", "main"]);
        git(&["switch", "-c", "clean"]);
        git(&["switch", "main"]);
        let found = changed_build_files(p, &[("T".into(), "task".into()), ("C".into(), "clean".into())]);
        let paths: Vec<&str> = found.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["pnpm-lock.yaml", "scripts/check.mjs"]);
        assert!(found[1].diff.contains("+2"));
        assert!(found.iter().all(|f| f.branch == "T"));
    }

    #[test]
    fn the_gate_never_starts_by_itself() {
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/orchestrator.rs")).unwrap();
        let status = source.split("fn status(&self, event: &StatusEvent) {\n        use tauri::Emitter;").nth(1).expect("status host impl");
        let body = &status[..status.find("\n    }").unwrap()];
        assert!(!body.contains("Gates"), "status events must not start the gate");
        assert!(source.contains("confirm_build_changes"), "the start command enforces the second confirmation");
    }
}
