//! Native views of common shell command output.
//!
//! Desk never rewrites the PTY bytes. After a simple command finishes, the
//! frontend asks [`try_lens`] whether the captured text is a shape we can
//! show as a table, tree or badges. Pipelines, lists, stdout redirections
//! and output that does not match the expected shape stay raw.

use serde::{Deserialize, Serialize};

/// Programs that run another program; skipped to find the one whose output
/// the terminal shows.
const WRAPPERS: &[&str] = &[
    "sudo", "doas", "exec", "time", "nice", "nohup", "env", "command", "builtin", "caffeinate",
    "npx", "bunx", "pnpx", "uvx", "pipx",
];

const MAX_OUTPUT: usize = 1_048_576;
const MAX_ROWS: usize = 500;

/// A native view of one finished command. `raw` is the captured text, unchanged.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LensView {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub badges: Vec<LensBadge>,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub tree: Vec<LensTreeItem>,
    pub raw: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LensBadge {
    pub text: String,
    pub tone: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LensTreeItem {
    pub label: String,
    pub detail: String,
    pub tone: String,
    pub children: Vec<LensTreeItem>,
}

/// A simple command read from a shell line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Command {
    pub program: String,
    pub args: Vec<String>,
}

impl Command {
    /// The simple command `line` runs, or `None` for pipelines, lists, stdout
    /// redirections, subshells, heredocs and substituted programs.
    pub fn parse(line: &str) -> Option<Self> {
        let words = Lexer::new(line).words()?;
        let texts: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
        let at = program_index(&texts);
        let word = words.get(at)?;
        let program = basename(&word.text);
        if word.subst || program.is_empty() {
            return None;
        }
        Some(Self {
            program: program.to_owned(),
            args: words[at + 1..].iter().map(|w| w.text.clone()).collect(),
        })
    }

    fn flag(&self, flags: &[&str]) -> bool {
        self.args.iter().take_while(|a| *a != "--").any(|arg| {
            flags.iter().any(|f| matches_flag(arg, f))
        })
    }

    fn sub(&self, valued: &[&str]) -> Option<&str> {
        self.sub_index(valued).map(|i| self.args[i].as_str())
    }

    fn rest(&self, valued: &[&str]) -> &[String] {
        self.sub_index(valued)
            .map_or(&[][..], |i| &self.args[i + 1..])
    }

    fn sub_index(&self, valued: &[&str]) -> Option<usize> {
        let mut i = 0;
        while let Some(arg) = self.args.get(i) {
            if arg == "--" {
                return (i + 1 < self.args.len()).then_some(i + 1);
            }
            if !is_option(arg) {
                return Some(i);
            }
            i += if valued.contains(&arg.as_str()) { 2 } else { 1 };
        }
        None
    }
}

/// Try to build a native view. `None` means "show the raw output unchanged".
pub fn try_lens(command_line: &str, output: &str) -> Option<LensView> {
    if output.len() > MAX_OUTPUT {
        return None;
    }
    if interactive(output) {
        return None;
    }
    let cmd = Command::parse(command_line)?;
    let text = strip_output(output);
    let raw = output.to_owned();
    let view = match cmd.program.as_str() {
        "git" => git_view(&cmd, &text),
        "cargo" => cargo_view(&cmd, &text),
        "pnpm" | "npm" => js_test_view(&cmd, &text),
        "docker" => docker_view(&cmd, &text),
        "kubectl" => kubectl_view(&cmd, &text),
        "terraform" | "tofu" => terraform_view(&cmd, &text),
        "ls" | "gls" => ls_view(&cmd, &text),
        _ => None,
    }?;
    Some(LensView { raw, ..view })
}

fn interactive(output: &str) -> bool {
    output.contains("\x1b[?1049h")
        || output.contains("\x1b[?47h")
        || output.contains("\x1b[?1047h")
        || output.contains("\x1b[?1000h")
        || output.contains("\x1b[?1002h")
        || output.contains("\x1b[6n")
}

/// Strip ANSI and apply carriage-return rewrites. Does not change the PTY.
pub fn strip_output(output: &str) -> String {
    let mut out = String::with_capacity(output.len());
    let bytes = output.as_bytes();
    let mut i = 0;
    let mut line = String::new();
    while i < bytes.len() {
        let b = bytes[i];
        if b == 0x1b {
            i += 1;
            if i >= bytes.len() {
                break;
            }
            match bytes[i] {
                b'[' => {
                    i += 1;
                    while i < bytes.len() {
                        let c = bytes[i];
                        i += 1;
                        if (0x40..=0x7e).contains(&c) {
                            break;
                        }
                    }
                }
                b']' => {
                    i += 1;
                    while i < bytes.len() {
                        if bytes[i] == 0x07 {
                            i += 1;
                            break;
                        }
                        if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                            i += 2;
                            break;
                        }
                        i += 1;
                    }
                }
                b'(' | b')' => {
                    i += 2.min(bytes.len() - i);
                }
                _ => {
                    i += 1;
                }
            }
            // Anything can follow ESC: step over the whole letter, not one byte of it.
            while !output.is_char_boundary(i) {
                i += 1;
            }
            continue;
        }
        if b == b'\r' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                out.push_str(&line);
                out.push('\n');
                line.clear();
                i += 2;
                continue;
            }
            line.clear();
            i += 1;
            continue;
        }
        if b == b'\n' {
            out.push_str(&line);
            out.push('\n');
            line.clear();
            i += 1;
            continue;
        }
        if b == 0x08 {
            line.pop();
            i += 1;
            continue;
        }
        let ch = output[i..].chars().next().unwrap();
        line.push(ch);
        i += ch.len_utf8();
    }
    out.push_str(&line);
    out
}

fn git_view(cmd: &Command, text: &str) -> Option<LensView> {
    if cmd.flag(&["-p", "--paginate"]) {
        return None;
    }
    let sub = cmd.sub(&["-C", "-c", "--git-dir", "--work-tree", "--namespace"])?;
    match sub {
        "status" => {
            if cmd.flag(&["-v", "--verbose", "-z", "--null"])
                || cmd.args.iter().any(|a| a == "--porcelain=v2" || a == "--porcelain=2")
            {
                return None;
            }
            git_status(text)
        }
        "diff" => {
            if cmd.flag(&[
                "--word-diff",
                "--color-words",
                "-z",
                "--numstat",
                "--shortstat",
                "--name-only",
                "--name-status",
                "--stat",
            ]) {
                return None;
            }
            git_diff(text)
        }
        "log" => git_log(cmd, text),
        "branch" => git_branch(cmd, text),
        _ => None,
    }
}

fn git_status(text: &str) -> Option<LensView> {
    let lines: Vec<&str> = text.lines().collect();
    if lines.iter().any(|l| l.starts_with("fatal:") || l.starts_with("error:")) {
        return None;
    }
    if lines.iter().any(|l| l.starts_with("## ") || short_status_line(l)) {
        return git_status_short(&lines);
    }
    git_status_long(&lines)
}

fn short_status_line(line: &str) -> bool {
    let b = line.as_bytes();
    b.len() >= 4 && b[2] == b' ' && b" MADRCUT?!".contains(&b[0]) && b" MADRCUT?!".contains(&b[1])
}

fn git_status_short(lines: &[&str]) -> Option<LensView> {
    let mut badges = Vec::new();
    let mut rows = Vec::new();
    let mut any = false;
    for line in lines {
        let t = line.trim_end();
        if t.is_empty() {
            continue;
        }
        any = true;
        if let Some(b) = t.strip_prefix("## ") {
            badges.push(LensBadge {
                text: b.to_owned(),
                tone: "info".into(),
            });
            continue;
        }
        if !short_status_line(t) {
            return None;
        }
        rows.push(vec![t[..2].to_string(), t[3..].to_string()]);
    }
    any.then(|| table("git.status", "git status", badges, vec!["Stan".into(), "Ścieżka".into()], rows))
}

fn git_status_long(lines: &[&str]) -> Option<LensView> {
    let mut badges = Vec::new();
    let mut tree = Vec::new();
    let mut area: Option<&str> = None;
    let mut known = false;
    let mut clean = false;
    for line in lines {
        let raw = line.trim_end();
        let t = raw.trim_start();
        if t.is_empty() {
            area = None;
            continue;
        }
        if let Some(b) = t.strip_prefix("On branch ") {
            badges.push(badge(b, "info"));
            known = true;
            continue;
        }
        if t.starts_with("HEAD detached ") || t == "Not currently on any branch." {
            badges.push(badge("HEAD", "warning"));
            known = true;
            continue;
        }
        if t.starts_with("Your branch ") || t.starts_with("and have ") {
            badges.push(badge(t, "muted"));
            continue;
        }
        if let Some(name) = status_section(t) {
            area = Some(name);
            known = true;
            tree.push(LensTreeItem {
                label: name.to_owned(),
                detail: String::new(),
                tone: section_tone(name).into(),
                children: Vec::new(),
            });
            continue;
        }
        if t.starts_with("nothing to commit") {
            clean = true;
            known = true;
            badges.push(badge("czyste", "success"));
            continue;
        }
        if t.starts_with('(') || t.starts_with("no changes added") || t.starts_with("nothing added")
        {
            continue;
        }
        if raw.len() != t.len() {
            if let Some(section) = tree.last_mut() {
                let (label, detail) = split_status_entry(t);
                section.children.push(LensTreeItem {
                    label,
                    detail,
                    tone: section.tone.clone(),
                    children: Vec::new(),
                });
            }
            continue;
        }
        if area.is_none() && !known {
            return None;
        }
    }
    if !known {
        return None;
    }
    if clean && tree.is_empty() {
        return Some(badges_view("git.status", "git status", badges));
    }
    Some(tree_view("git.status", "git status", badges, tree))
}

fn status_section(t: &str) -> Option<&'static str> {
    Some(match t {
        "Changes to be committed:" => "Do commita",
        "Changes not staged for commit:" => "Niestage'owane",
        "Unmerged paths:" => "Konflikty",
        "Untracked files:" => "Nieśledzone",
        "Ignored files:" => "Ignorowane",
        _ => return None,
    })
}

fn section_tone(name: &str) -> &'static str {
    match name {
        "Do commita" => "success",
        "Niestage'owane" => "warning",
        "Konflikty" => "error",
        _ => "muted",
    }
}

fn split_status_entry(t: &str) -> (String, String) {
    if let Some((change, path)) = t.split_once(':') {
        (path.trim().to_owned(), change.trim().to_owned())
    } else {
        (t.to_owned(), String::new())
    }
}

fn git_diff(text: &str) -> Option<LensView> {
    if text.trim().is_empty() {
        return Some(badges_view(
            "git.diff",
            "git diff",
            vec![badge("brak zmian", "muted")],
        ));
    }
    if !text.contains("diff --git ") && !text.starts_with("--- ") {
        return None;
    }
    let mut tree = Vec::new();
    let mut current: Option<LensTreeItem> = None;
    let mut added = 0u32;
    let mut removed = 0u32;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(file) = current.take() {
                tree.push(file);
            }
            let name = rest
                .split_whitespace()
                .nth(1)
                .unwrap_or(rest)
                .trim_start_matches("b/")
                .to_owned();
            current = Some(LensTreeItem {
                label: name,
                detail: String::new(),
                tone: "info".into(),
                children: Vec::new(),
            });
            continue;
        }
        if line.starts_with("+++ ") || line.starts_with("--- ") || line.starts_with("index ") {
            continue;
        }
        if let Some(file) = current.as_mut() {
            if line.starts_with("@@") {
                file.children.push(tree_item(line, "", "muted"));
            } else if line.starts_with('+') {
                added += 1;
                file.children.push(tree_item(line, "", "success"));
            } else if line.starts_with('-') {
                removed += 1;
                file.children.push(tree_item(line, "", "error"));
            } else if line.starts_with(' ') || line.starts_with('\\') {
                file.children.push(tree_item(line, "", "muted"));
            }
        }
    }
    if let Some(file) = current {
        tree.push(file);
    }
    if tree.is_empty() {
        return None;
    }
    Some(tree_view(
        "git.diff",
        "git diff",
        vec![
            badge(&format!("+{added}"), "success"),
            badge(&format!("-{removed}"), "error"),
        ],
        tree,
    ))
}

fn git_log(cmd: &Command, text: &str) -> Option<LensView> {
    if cmd.flag(&["-p", "--stat", "--graph"]) {
        return None;
    }
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return None;
    }
    if cmd.flag(&["--oneline"]) || lines.iter().all(|l| oneline_commit(l)) {
        let mut rows = Vec::new();
        for line in &lines {
            let (hash, subject) = line.split_once(' ')?;
            if !hash.chars().all(|c| c.is_ascii_hexdigit()) || hash.len() < 4 {
                return None;
            }
            rows.push(vec![hash.to_owned(), subject.to_owned()]);
        }
        return Some(table(
            "git.log",
            "git log",
            vec![badge(&format!("{} commitów", rows.len()), "info")],
            vec!["Commit".into(), "Opis".into()],
            rows,
        ));
    }
    let mut rows = Vec::new();
    let mut hash = String::new();
    let mut author = String::new();
    let mut subject = String::new();
    let flush = |rows: &mut Vec<Vec<String>>, hash: &str, author: &str, subject: &str| {
        if !hash.is_empty() {
            rows.push(vec![hash.to_owned(), author.to_owned(), subject.to_owned()]);
        }
    };
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("commit ") {
            flush(&mut rows, &hash, &author, &subject);
            hash = rest.split_whitespace().next().unwrap_or(rest).to_owned();
            if !hash.chars().all(|c| c.is_ascii_hexdigit()) {
                return None;
            }
            author.clear();
            subject.clear();
        } else if let Some(rest) = line.strip_prefix("Author:") {
            author = rest.trim().to_owned();
        } else if line.starts_with("Date:") || line.starts_with("Merge:") {
            continue;
        } else if subject.is_empty() && line.starts_with("    ") {
            subject = line.trim().to_owned();
        }
    }
    flush(&mut rows, &hash, &author, &subject);
    if rows.is_empty() {
        return None;
    }
    Some(table(
        "git.log",
        "git log",
        vec![badge(&format!("{} commitów", rows.len()), "info")],
        vec!["Commit".into(), "Autor".into(), "Opis".into()],
        rows,
    ))
}

fn oneline_commit(line: &str) -> bool {
    line.split_once(' ')
        .is_some_and(|(h, _)| h.len() >= 4 && h.chars().all(|c| c.is_ascii_hexdigit()))
}

fn git_branch(cmd: &Command, text: &str) -> Option<LensView> {
    if cmd.flag(&[
        "-d", "-D", "--delete", "-m", "-M", "--move", "--show-current", "--format",
    ]) {
        return None;
    }
    let mut rows = Vec::new();
    for line in text.lines() {
        let t = line.trim_end();
        if t.is_empty() {
            continue;
        }
        let (marker, name) = t.split_at_checked(2)?;
        if !matches!(marker, "* " | "  " | "+ ") {
            return None;
        }
        let current = if marker == "* " { "tak" } else { "" };
        rows.push(vec![current.into(), name.trim().to_owned()]);
    }
    if rows.is_empty() {
        return None;
    }
    Some(table(
        "git.branch",
        "git branch",
        Vec::new(),
        vec!["Bieżąca".into(), "Gałąź".into()],
        rows,
    ))
}

fn cargo_view(cmd: &Command, text: &str) -> Option<LensView> {
    if cmd.flag(&["-h", "--help", "-V", "--version"])
        || cmd.args.iter().any(|a| a.starts_with("--message-format=json") || a == "--message-format")
    {
        return None;
    }
    let sub = cmd.sub(&[
        "--color",
        "--config",
        "-C",
        "-Z",
        "--manifest-path",
        "--target-dir",
        "-p",
        "--package",
        "--profile",
    ])?;
    match sub {
        "build" | "b" | "check" | "c" | "clippy" => cargo_build(text),
        "test" | "t" => cargo_test(text),
        _ => None,
    }
}

fn cargo_build(text: &str) -> Option<LensView> {
    let mut tree = Vec::new();
    let mut finished = None;
    let mut errors = 0u32;
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Some(rest) = t.strip_prefix("Compiling ") {
            tree.push(tree_item(rest, "compile", "info"));
        } else if let Some(rest) = t.strip_prefix("Checking ") {
            tree.push(tree_item(rest, "check", "info"));
        } else if t.starts_with("Finished ") {
            finished = Some(t.to_owned());
        } else if t.starts_with("error") || t.starts_with("error:") {
            errors += 1;
            tree.push(tree_item(t, "", "error"));
        } else if t.starts_with("warning:") {
            tree.push(tree_item(t, "", "warning"));
        } else if t.starts_with("Building ") {
            continue;
        } else if t.starts_with("Fresh ") {
            tree.push(tree_item(t.trim_start_matches("Fresh ").trim(), "fresh", "muted"));
        }
    }
    let finished = finished?;
    let mut badges = vec![badge(&finished, if errors == 0 { "success" } else { "error" })];
    if errors > 0 {
        badges.push(badge(&format!("{errors} błędów"), "error"));
    }
    Some(tree_view("cargo.build", "cargo build", badges, tree))
}

fn cargo_test(text: &str) -> Option<LensView> {
    let mut rows = Vec::new();
    let mut summary = None;
    for line in text.lines() {
        let t = line.trim();
        // `test result:` also starts with `test `, so the summary is matched first.
        if t.starts_with("test result:") {
            summary = Some(t.to_owned());
        } else if let Some(rest) = t.strip_prefix("test ") {
            if let Some((name, outcome)) = rest.rsplit_once(" ... ") {
                rows.push(vec![name.to_owned(), outcome.to_owned()]);
            }
        }
    }
    let summary = summary?;
    if rows.is_empty() && !summary.contains("0 passed") {
        return None;
    }
    let tone = if summary.contains("FAILED") || summary.contains("failed") && !summary.contains("0 failed")
    {
        "error"
    } else {
        "success"
    };
    Some(table(
        "cargo.test",
        "cargo test",
        vec![badge(&summary, tone)],
        vec!["Test".into(), "Wynik".into()],
        rows,
    ))
}

fn js_test_view(cmd: &Command, text: &str) -> Option<LensView> {
    let sub = cmd.sub(&["-C", "--dir", "--filter", "-F", "--prefix", "-C", "--workspace", "-w"])?;
    if sub != "test" && sub != "t" {
        // `pnpm test` is `pnpm test`; `npm test` too. `pnpm run test` also.
        if !(sub == "run" && cmd.rest(&["-C", "--dir", "--filter", "-F", "--prefix"]).first().map(String::as_str) == Some("test"))
        {
            return None;
        }
    }
    js_test(cmd.program.as_str(), text)
}

fn js_test(program: &str, text: &str) -> Option<LensView> {
    let mut rows = Vec::new();
    let mut pass = None;
    let mut fail = None;
    for line in text.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("✔ ").or_else(|| t.strip_prefix("✓ ")) {
            let name = rest.split(" (").next().unwrap_or(rest);
            rows.push(vec![name.to_owned(), "pass".into()]);
        } else if let Some(rest) = t.strip_prefix("✖ ").or_else(|| t.strip_prefix("× ")).or_else(|| t.strip_prefix("✗ "))
        {
            let name = rest.split(" (").next().unwrap_or(rest);
            rows.push(vec![name.to_owned(), "fail".into()]);
        } else if let Some(n) = t.strip_prefix("ℹ pass ") {
            pass = n.trim().parse().ok();
        } else if let Some(n) = t.strip_prefix("ℹ fail ") {
            fail = n.trim().parse().ok();
        } else if t.contains("Tests ") && (t.contains("passed") || t.contains("failed")) {
            // vitest summary, kept as a badge below
            pass = pass.or(Some(0));
        }
    }
    if rows.is_empty() && pass.is_none() {
        return None;
    }
    let fail_n = fail.unwrap_or(0);
    let pass_n = pass.unwrap_or(rows.iter().filter(|r| r[1] == "pass").count() as u32);
    let tone = if fail_n > 0 { "error" } else { "success" };
    Some(table(
        &format!("{program}.test"),
        &format!("{program} test"),
        vec![
            badge(&format!("{pass_n} pass"), tone),
            badge(&format!("{fail_n} fail"), if fail_n > 0 { "error" } else { "muted" }),
        ],
        vec!["Test".into(), "Wynik".into()],
        rows,
    ))
}

fn docker_view(cmd: &Command, text: &str) -> Option<LensView> {
    let sub = cmd.sub(&["-H", "--host", "--context", "-c", "--config", "-l", "--log-level"])?;
    if sub != "ps" {
        return None;
    }
    if cmd.flag(&["-q", "--quiet"]) {
        return None;
    }
    aligned_table("docker.ps", "docker ps", text, &["CONTAINER ID", "NAMES"])
}

fn kubectl_view(cmd: &Command, text: &str) -> Option<LensView> {
    let sub = cmd.sub(&[
        "-n",
        "--namespace",
        "--context",
        "--cluster",
        "--user",
        "--kubeconfig",
        "-s",
        "--server",
    ])?;
    if sub != "get" {
        return None;
    }
    if cmd.args.iter().any(|a| a == "-o" || a.starts_with("-o") || a.starts_with("--output")) {
        let out = cmd
            .args
            .iter()
            .position(|a| a == "-o" || a == "--output")
            .and_then(|i| cmd.args.get(i + 1).map(String::as_str))
            .or_else(|| {
                cmd.args.iter().find_map(|a| {
                    a.strip_prefix("-o=").or_else(|| a.strip_prefix("--output="))
                })
            });
        if !matches!(out, None | Some("wide")) {
            return None;
        }
    }
    if text.lines().any(|l| l.starts_with("No resources found")) {
        return Some(badges_view(
            "kubectl.get",
            "kubectl get",
            vec![badge("brak zasobów", "muted")],
        ));
    }
    aligned_table("kubectl.get", "kubectl get", text, &["NAME"])
}

fn terraform_view(cmd: &Command, text: &str) -> Option<LensView> {
    if cmd.args.iter().any(|a| a == "-json" || a == "--json") {
        return None;
    }
    if cmd.sub(&[])? != "plan" {
        return None;
    }
    if text.contains("No changes.") {
        return Some(badges_view(
            "terraform.plan",
            "terraform plan",
            vec![badge("No changes", "success")],
        ));
    }
    let mut tree = Vec::new();
    let mut current: Option<LensTreeItem> = None;
    let mut plan_line = None;
    for line in text.lines() {
        let t = line.trim_end();
        if let Some(rest) = t.trim().strip_prefix("# ") {
            if let Some(item) = current.take() {
                tree.push(item);
            }
            let tone = if rest.contains("created") {
                "success"
            } else if rest.contains("destroyed") {
                "error"
            } else if rest.contains("updated") || rest.contains("replaced") {
                "warning"
            } else {
                "info"
            };
            current = Some(LensTreeItem {
                label: rest.to_owned(),
                detail: String::new(),
                tone: tone.into(),
                children: Vec::new(),
            });
            continue;
        }
        if t.trim().starts_with("Plan:") {
            plan_line = Some(t.trim().to_owned());
        }
        if let Some(item) = current.as_mut() {
            let trimmed = t.trim();
            if trimmed.starts_with('+')
                || trimmed.starts_with('-')
                || trimmed.starts_with('~')
                || trimmed.contains(" = ")
            {
                item.children.push(tree_item(trimmed, "", "muted"));
            }
        }
    }
    if let Some(item) = current {
        tree.push(item);
    }
    let plan_line = plan_line?;
    if tree.is_empty() {
        return None;
    }
    Some(tree_view(
        "terraform.plan",
        "terraform plan",
        vec![badge(&plan_line, "info")],
        tree,
    ))
}

fn ls_view(cmd: &Command, text: &str) -> Option<LensView> {
    if cmd.flag(&["--help", "--version"]) || cmd.args.iter().any(|a| a == "--zero") {
        return None;
    }
    if text.lines().any(|l| l.starts_with("ls:")) {
        return None;
    }
    let long = cmd.flag(&["-l", "-n", "-o", "-g"])
        || cmd.args.iter().any(|a| a == "--format=long" || a == "--format=verbose");
    if long || text.lines().any(|l| l.starts_with("total ")) {
        return ls_long(text);
    }
    ls_names(text)
}

fn ls_long(text: &str) -> Option<LensView> {
    let mut rows = Vec::new();
    for line in text.lines() {
        let t = line.trim_end();
        if t.is_empty() || t.starts_with("total ") {
            continue;
        }
        let parts: Vec<&str> = t.split_whitespace().collect();
        if parts.len() < 8 {
            return None;
        }
        let mode = parts[0];
        if !mode.starts_with(['-', 'd', 'l', 'b', 'c', 'p', 's']) {
            return None;
        }
        let name = parts[8..].join(" ");
        rows.push(vec![
            mode.to_owned(),
            parts[2].to_owned(),
            parts[4].to_owned(),
            name,
        ]);
    }
    if rows.is_empty() {
        return None;
    }
    Some(table(
        "files.ls",
        "ls",
        vec![badge(&format!("{} pozycji", rows.len()), "info")],
        vec!["Tryb".into(), "Właściciel".into(), "Rozmiar".into(), "Nazwa".into()],
        rows,
    ))
}

fn ls_names(text: &str) -> Option<LensView> {
    let mut rows = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if t.contains('\0') {
            return None;
        }
        for name in t.split_whitespace() {
            rows.push(vec![name.to_owned()]);
        }
    }
    if rows.is_empty() {
        return None;
    }
    Some(table(
        "files.ls",
        "ls",
        vec![badge(&format!("{} pozycji", rows.len()), "info")],
        vec!["Nazwa".into()],
        rows,
    ))
}

fn aligned_table(id: &str, title: &str, text: &str, required: &[&str]) -> Option<LensView> {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let header = *lines.first()?;
    for need in required {
        if !header.contains(need) {
            return None;
        }
    }
    let starts = column_starts(header)?;
    if starts.len() < 2 {
        return None;
    }
    let columns = slice_cols(header, &starts);
    let mut rows = Vec::new();
    for line in lines.iter().skip(1) {
        if line.starts_with("Error ") || line.starts_with("error:") {
            return None;
        }
        rows.push(slice_cols(line, &starts));
    }
    Some(table(id, title, Vec::new(), columns, rows))
}

fn column_starts(header: &str) -> Option<Vec<usize>> {
    let chars: Vec<char> = header.chars().collect();
    let mut starts = vec![0];
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == ' ' {
            let mut j = i;
            while j < chars.len() && chars[j] == ' ' {
                j += 1;
            }
            if j - i >= 2 && j < chars.len() {
                starts.push(j);
            }
            i = j;
        } else {
            i += 1;
        }
    }
    (starts.len() >= 2).then_some(starts)
}

fn slice_cols(line: &str, starts: &[usize]) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    starts
        .iter()
        .enumerate()
        .map(|(i, &start)| {
            let end = starts.get(i + 1).copied().unwrap_or(chars.len());
            let start = start.min(chars.len());
            let end = end.min(chars.len()).max(start);
            chars[start..end].iter().collect::<String>().trim().to_owned()
        })
        .collect()
}

fn table(
    id: &str,
    title: &str,
    badges: Vec<LensBadge>,
    columns: Vec<String>,
    mut rows: Vec<Vec<String>>,
) -> LensView {
    rows.truncate(MAX_ROWS);
    LensView {
        id: id.into(),
        kind: "table".into(),
        title: title.into(),
        badges,
        columns,
        rows,
        tree: Vec::new(),
        raw: String::new(),
    }
}

fn tree_view(id: &str, title: &str, badges: Vec<LensBadge>, mut tree: Vec<LensTreeItem>) -> LensView {
    tree.truncate(MAX_ROWS);
    LensView {
        id: id.into(),
        kind: "tree".into(),
        title: title.into(),
        badges,
        columns: Vec::new(),
        rows: Vec::new(),
        tree,
        raw: String::new(),
    }
}

fn badges_view(id: &str, title: &str, badges: Vec<LensBadge>) -> LensView {
    LensView {
        id: id.into(),
        kind: "badges".into(),
        title: title.into(),
        badges,
        columns: Vec::new(),
        rows: Vec::new(),
        tree: Vec::new(),
        raw: String::new(),
    }
}

fn badge(text: &str, tone: &str) -> LensBadge {
    LensBadge {
        text: text.into(),
        tone: tone.into(),
    }
}

fn tree_item(label: &str, detail: &str, tone: &str) -> LensTreeItem {
    LensTreeItem {
        label: label.into(),
        detail: detail.into(),
        tone: tone.into(),
        children: Vec::new(),
    }
}

fn wrapper_values(name: &str) -> &'static [&'static str] {
    match name {
        "sudo" => &["-u", "-g", "-p", "-C", "-D", "-r", "-t", "-U", "-R", "-T"],
        "doas" => &["-u", "-C"],
        "nice" => &["-n"],
        "env" => &["-u", "-C", "--unset", "--chdir"],
        "time" => &["-f", "-o", "--format", "--output"],
        "caffeinate" => &["-t", "-w"],
        "exec" => &["-a"],
        "npx" | "pnpx" | "bunx" => &["-p", "--package", "-c", "--call"],
        "uvx" => &["--from", "--with", "-p", "--python"],
        "pipx" => &["--spec", "--python"],
        _ => &[],
    }
}

fn program_index(words: &[&str]) -> usize {
    let mut i = 0;
    while words.get(i).is_some_and(|w| assignment(w).is_some()) {
        i += 1;
    }
    let mut last_wrapper = None;
    while let Some(&word) = words.get(i) {
        let name = basename(word);
        let lookup = matches!(name, "command" | "builtin")
            && words.get(i + 1).is_some_and(|w| matches!(*w, "-v" | "-V"));
        if !WRAPPERS.contains(&name) || lookup {
            break;
        }
        last_wrapper = Some(i);
        let valued = wrapper_values(name);
        i += 1;
        while let Some(&word) = words.get(i) {
            if word == "--" {
                i += 1;
                break;
            }
            if is_option(word) {
                i += if valued.contains(&word) { 2 } else { 1 };
            } else if name == "env" && assignment(word).is_some() {
                i += 1;
            } else if name == "pipx" && word == "run" {
                i += 1;
            } else {
                break;
            }
        }
    }
    match last_wrapper {
        Some(wrapper) if i >= words.len() => wrapper,
        _ => i,
    }
}

fn basename(word: &str) -> &str {
    word.rsplit(['/', '\\']).next().unwrap_or(word)
}

fn assignment(word: &str) -> Option<(&str, &str)> {
    let (name, value) = word.split_once('=')?;
    let mut chars = name.chars();
    let first = chars.next()?;
    ((first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_'))
    .then_some((name, value))
}

fn is_option(arg: &str) -> bool {
    arg.len() > 1 && arg.starts_with('-')
}

fn matches_flag(arg: &str, flag: &str) -> bool {
    if arg == flag {
        return true;
    }
    if flag.starts_with("--") {
        return arg.strip_prefix(flag).is_some_and(|rest| rest.starts_with('='));
    }
    if flag.len() != 2 || arg.starts_with("--") || !arg.starts_with('-') {
        return false;
    }
    let letter = &flag[1..];
    arg[1..].chars().all(|c| c.is_ascii_alphabetic()) && arg[1..].contains(letter)
}

#[derive(Default)]
struct Word {
    text: String,
    quoted: bool,
    subst: bool,
}

struct Lexer {
    chars: Vec<char>,
    at: usize,
}

impl Lexer {
    fn new(line: &str) -> Self {
        Self {
            chars: line.trim_end().chars().collect(),
            at: 0,
        }
    }

    fn peek(&self, n: usize) -> Option<char> {
        self.chars.get(self.at + n).copied()
    }

    fn bump(&mut self) -> Option<char> {
        let c = self.peek(0)?;
        self.at += 1;
        Some(c)
    }

    fn words(mut self) -> Option<Vec<Word>> {
        let mut out = Vec::new();
        loop {
            self.skip_blanks();
            let Some(c) = self.peek(0) else { break };
            match c {
                '#' => break,
                '>' | '<' => {
                    self.redirect(None)?;
                    continue;
                }
                '|' | ';' | '&' | '(' | ')' | '\n' => return None,
                _ => {}
            }
            let word = self.word()?;
            if matches!(self.peek(0), Some('>' | '<'))
                && !word.quoted
                && !word.text.is_empty()
                && word.text.bytes().all(|b| b.is_ascii_digit())
            {
                self.redirect(word.text.parse().ok())?;
                continue;
            }
            out.push(word);
        }
        Some(out)
    }

    fn skip_blanks(&mut self) {
        while let Some(c) = self.peek(0) {
            if c == '\\' && self.peek(1) == Some('\n') {
                self.at += 2;
            } else if c.is_whitespace() && c != '\n' {
                self.at += 1;
            } else {
                break;
            }
        }
    }

    fn redirect(&mut self, fd: Option<u32>) -> Option<()> {
        if self.bump()? == '<' {
            match self.peek(0) {
                Some('<' | '(') => return None,
                Some('&') => {
                    self.at += 1;
                    self.skip_fd();
                    return Some(());
                }
                Some('>') => self.at += 1,
                _ => {}
            }
        } else {
            if fd.is_none_or(|fd| fd == 1) {
                return None;
            }
            match self.peek(0) {
                Some('(') => return None,
                Some('>' | '|') => self.at += 1,
                _ => {}
            }
            if self.peek(0) == Some('&') {
                self.at += 1;
                self.skip_fd();
                return Some(());
            }
        }
        self.skip_blanks();
        match self.peek(0) {
            Some(c) if !matches!(c, '|' | ';' | '&' | '(' | ')' | '<' | '>' | '\n') => {
                self.word().map(drop)
            }
            _ => None,
        }
    }

    fn skip_fd(&mut self) {
        while self.peek(0).is_some_and(|c| c.is_ascii_digit() || c == '-') {
            self.at += 1;
        }
    }

    fn word(&mut self) -> Option<Word> {
        let mut w = Word::default();
        while let Some(c) = self.peek(0) {
            match c {
                c if c.is_whitespace() => break,
                '|' | ';' | '&' | '(' | ')' | '<' | '>' | '\n' => break,
                '\'' => {
                    self.at += 1;
                    w.quoted = true;
                    self.single(&mut w.text)?;
                }
                '"' => {
                    self.at += 1;
                    w.quoted = true;
                    self.double(&mut w)?;
                }
                '\\' => {
                    self.at += 1;
                    w.quoted = true;
                    if let Some(c) = self.bump() {
                        if c != '\n' {
                            w.text.push(c);
                        }
                    }
                }
                '$' if self.peek(1) == Some('(') => {
                    w.subst = true;
                    return None;
                }
                '`' => {
                    w.subst = true;
                    return None;
                }
                _ => {
                    w.text.push(c);
                    self.at += 1;
                }
            }
        }
        Some(w)
    }

    fn single(&mut self, out: &mut String) -> Option<()> {
        loop {
            match self.bump() {
                Some('\'') => return Some(()),
                Some(c) => out.push(c),
                None => return None,
            }
        }
    }

    fn double(&mut self, w: &mut Word) -> Option<()> {
        loop {
            let c = self.bump()?;
            match c {
                '"' => return Some(()),
                '\\' => match self.peek(0) {
                    Some(n @ ('$' | '`' | '"' | '\\')) => {
                        self.at += 1;
                        w.text.push(n);
                    }
                    _ => w.text.push('\\'),
                },
                '$' if self.peek(0) == Some('(') => return None,
                '`' => return None,
                _ => w.text.push(c),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> String {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/lenses_fixtures")
            .join(name);
        std::fs::read_to_string(path).unwrap()
    }

    fn view(cmd: &str, fixture_name: &str) -> LensView {
        try_lens(cmd, &fixture(fixture_name)).unwrap_or_else(|| panic!("lens declined {cmd}"))
    }

    #[test]
    fn declines_pipelines_lists_and_stdout_redirects() {
        assert!(Command::parse("git status | cat").is_none());
        assert!(Command::parse("git status && ls").is_none());
        assert!(Command::parse("git status > out.txt").is_none());
        assert!(Command::parse("git status").is_some());
        let cmd = Command::parse("sudo -u root git -C repo status").unwrap();
        assert_eq!(cmd.program, "git");
        assert_eq!(cmd.sub(&["-C"]), Some("status"));
    }

    #[test]
    fn git_status_from_recorded_output() {
        let v = view("git status", "git_status_dirty.txt");
        assert_eq!(v.id, "git.status");
        assert_eq!(v.kind, "tree");
        assert!(v.tree.iter().any(|s| s.label.contains("Niestage")));
        assert!(v.raw.contains("modified:"));
        let clean = view("git status", "git_status.txt");
        assert_eq!(clean.id, "git.status");
        let short = view("git status -sb", "git_status_sb.txt");
        assert_eq!(short.kind, "table");
    }

    #[test]
    fn git_log_diff_branch_from_recorded_output() {
        let log = view("git log --oneline -n 8", "git_log_oneline.txt");
        assert_eq!(log.kind, "table");
        assert!(log.rows.len() >= 3);
        let medium = view("git --no-pager log -n 3", "git_log.txt");
        assert_eq!(medium.columns[0], "Commit");
        assert!(!medium.rows.is_empty());
        let diff = view("git diff", "git_diff.txt");
        assert_eq!(diff.kind, "tree");
        assert!(diff.tree.iter().any(|f| f.label.contains("readme.txt")));
        let branch = view("git branch", "git_branch.txt");
        assert!(branch.rows.iter().any(|r| r[0] == "tak"));
    }

    #[test]
    fn cargo_build_and_test_from_recorded_output() {
        let build = view("cargo build", "cargo_build.txt");
        assert_eq!(build.kind, "tree");
        assert!(build.badges.iter().any(|b| b.text.contains("Finished")));
        let test = view("cargo test", "cargo_test.txt");
        assert_eq!(test.kind, "table");
        assert!(test.rows.iter().any(|r| r[0].contains("adds") && r[1] == "ok"));
        assert!(test.rows.iter().all(|r| !r[0].starts_with("result:")));
        assert!(test.badges.iter().any(|b| b.text.contains("test result:")));
    }

    #[test]
    fn pnpm_and_npm_test_from_recorded_output() {
        let pnpm = view("pnpm test", "pnpm_test.txt");
        assert!(pnpm.rows.iter().any(|r| r[0] == "adds"));
        let npm = view("npm test", "npm_test.txt");
        assert!(npm.badges.iter().any(|b| b.text.contains("pass")));
    }

    #[test]
    fn docker_kubectl_terraform_ls_from_recorded_output() {
        let docker = view("docker ps", "docker_ps.txt");
        assert!(docker.columns.iter().any(|c| c.contains("CONTAINER")));
        assert!(docker.rows.len() >= 2);
        let kube = view("kubectl get pods -A", "kubectl_get.txt");
        assert!(kube.columns.iter().any(|c| c == "NAME" || c.contains("NAME")));
        assert!(!kube.rows.is_empty());
        let plan = view("terraform plan", "terraform_plan.txt");
        assert_eq!(plan.kind, "tree");
        assert!(plan.tree.iter().any(|r| r.label.contains("local_file.note")));
        let ls = view("ls", "ls.txt");
        assert!(ls.rows.iter().any(|r| r[0] == "lib"));
        let long = view("ls -la", "ls_long.txt");
        assert!(long.rows.iter().any(|r| r[3] == "lib.rs" || r[3].ends_with("lib.rs")));
    }

    #[test]
    fn garbage_and_mismatched_output_stay_raw() {
        assert!(try_lens("git status", "not a git status\nhello").is_none());
        assert!(try_lens("docker ps", "???\n@@@").is_none());
        assert!(try_lens("kubectl get pods", "random prose without columns").is_none());
        assert!(try_lens("terraform plan", "hello world").is_none());
        assert!(try_lens("ls", "\0\0binary").is_none());
        assert!(try_lens("git status | wc", &fixture("git_status.txt")).is_none());
        assert!(try_lens("unknown-tool --xyz", "whatever").is_none());
        assert!(try_lens("cargo build", "Segmentation fault").is_none());
    }

    #[test]
    fn interactive_output_is_not_lensed() {
        let mut raw = fixture("git_log.txt");
        raw.insert_str(0, "\x1b[?1049h");
        assert!(try_lens("git log", &raw).is_none());
    }

    #[test]
    fn strip_output_applies_cr_and_drops_ansi_without_changing_plain_text() {
        assert_eq!(strip_output("hello\n"), "hello\n");
        assert_eq!(strip_output("aaa\rbbb\n"), "bbb\n");
        assert_eq!(strip_output("\x1b[32mok\x1b[0m\n"), "ok\n");
        // A letter of more than one byte right after ESC is not cut in half.
        assert_eq!(strip_output("a\x1bżb\x1b(żc\x1b[ż1md\x1bż"), "abcd");
    }

    #[test]
    fn ssh_session_output_uses_the_same_parser() {
        // Remote sessions deliver the same command bytes; only the PTY path differs.
        let captured = format!(
            "Last login: today\nuser@remote:~$ git status\n{}",
            fixture("git_status_dirty.txt")
        );
        // The lens sees the command and the command's own output, not the banner.
        let v = try_lens("git status", &fixture("git_status_dirty.txt")).unwrap();
        assert_eq!(v.id, "git.status");
        assert!(try_lens("ssh remote", &captured).is_none());
    }
}
