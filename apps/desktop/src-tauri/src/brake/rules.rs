//! What each command would do, by its program and its words.

use super::shell::{self, Cmd, Dialect, Item, UNKNOWN, Vars};
use super::target::{self, Folder, Place, Remotes, Repo};
use super::{Hit, Kind, Stop, Word};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Services that take a request of the person's own account and show it to nobody else. Sending there is no question; what
/// is published or deleted there is.
const SERVICES: [&str; 16] = [
    "api.github.com", "api.cloudflare.com", "api.anthropic.com", "api.openai.com", "api.mistral.ai", "generativelanguage.googleapis.com",
    "oauth2.googleapis.com", "androidpublisher.googleapis.com", "fcm.googleapis.com", "accounts.google.com", "appleid.apple.com",
    "api.appstoreconnect.apple.com", "api.push.apple.com", "api.sandbox.push.apple.com", "registry.npmjs.org", "crates.io",
];
/// A key in a header is what these ask for when somebody reads from them. Not the parts where anybody can put a page.
const READ: [&str; 15] = [
    "github.com", "githubusercontent.com", "gitlab.com", "npmjs.org", "crates.io", "pypi.org", "cloudflare.com", "googleapis.com",
    "google.com", "apple.com", "anthropic.com", "openai.com", "claude.ai", "mistral.ai", "huggingface.co",
];
const OF_ANYBODY: [&str; 6] = ["script.google.com", "docs.google.com", "sites.google.com", "storage.googleapis.com", "firebasestorage.googleapis.com", "gist.github.com"];
const PAYING: [&str; 4] = ["api.stripe.com", "api.paypal.com", "api-m.paypal.com", "api.paddle.com"];
/// Commands inside commands: deeper than this nobody writes by accident.
const DEEPEST: usize = 8;
/// Simple commands of one call, with every turn of a loop.
const LONGEST: usize = 20_000;

pub fn check(tool: &str, input: &Value, place: &Place) -> Option<Stop> {
    let text = |key: &str| input[key].as_str().unwrap_or_default();
    match tool {
        // `Monitor` runs a shell command too.
        "Bash" | "Monitor" | "PowerShell" => command(text("command"), if tool == "PowerShell" { Dialect::PowerShell } else { Dialect::Posix }, place),
        "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => {
            let path = place.path(if text("file_path").is_empty() { text("notebook_path") } else { text("file_path") }, Some(&place.cwd))?;
            place.is_guarded(&path).then(|| Stop::Refuse(GUARDED.into()))
        }
        _ => mcp(tool, input).map(|hit| Stop::Ask(vec![hit])),
    }
}

const TOO_LONG: &str = "Desk's safety brake: this command is too deeply nested or too long to check. Split it into simple commands.";
pub(super) const GUARDED: &str = "Desk's safety brake: these files belong to Desk and an agent must not change them. Leave them as they are and go on with the rest of the task.";

pub fn command(text: &str, dialect: Dialect, place: &Place) -> Option<Stop> {
    let mut run = Run { place, hits: Vec::new(), outside: Vec::new(), unknown: false, refuse: None, remotes: Vec::new(), cloned: false, known: 0, others: false, moved: false, loose: false, count: 0 };
    let mut vars = Vars::default();
    for (name, value) in [("HOME", &place.home), ("USERPROFILE", &place.home), ("PWD", &place.cwd), ("CLAUDE_PROJECT_DIR", &place.root)] {
        vars.set(name, vec![value.display().to_string()]);
    }
    for name in ["TMPDIR", "TEMP", "TMP"] {
        vars.set(name, vec![run.scratch()]);
    }
    run.walk(text, dialect, &mut Scope { cwd: Some(place.cwd.clone()), vars, on: On::Here }, 0);
    run.end()
}

/// On which machine the command works.
#[derive(Clone, PartialEq)]
enum On {
    Here,
    Server(String),
    /// Files in a container go with it anyway.
    Container,
}

#[derive(Clone)]
struct Scope {
    cwd: Option<PathBuf>,
    vars: Vars,
    on: On,
}

struct Run<'a> {
    place: &'a Place,
    hits: Vec<Hit>,
    /// Files outside the project a command would delete.
    outside: Vec<String>,
    /// A whole folder would go, and the text does not tell which.
    unknown: bool,
    refuse: Option<String>,
    /// Remotes this same text adds or changes before it pushes.
    remotes: Vec<(String, String)>,
    cloned: bool,
    /// Commands that said everything they touch, and whether there are any beside them that may change that.
    known: usize,
    others: bool,
    /// A `cd` stands there, and not every command is tied to the one before it with `&&`: it may not have moved at all.
    moved: bool,
    loose: bool,
    count: usize,
}

/// What stands around one simple command.
#[derive(Default)]
struct Around<'a> {
    piped: bool,
    input: Option<&'a str>,
    /// The words of the command before it in the pipe.
    before: &'a [String],
    /// `NAME=value` in front of it.
    env: Vec<(String, String)>,
    /// The unexpanded words and the commands inside them, to see the names of secrets.
    raw: String,
    depth: usize,
}

/// The program without folder, version and `.exe`.
fn program(word: &str) -> String {
    let name = word.rsplit(['/', '\\']).next().unwrap_or_default();
    let name = name.strip_suffix(".exe").or_else(|| name.strip_suffix(".cmd")).unwrap_or(name);
    name.to_ascii_lowercase()
}

fn has(args: &[String], names: &[&str]) -> bool {
    args.iter().any(|a| names.iter().any(|n| a == n || (n.starts_with("--") && a.strip_prefix(n).is_some_and(|rest| rest.starts_with('=')))))
}

/// The value of an option: `-n x`, `--name x`, `--name=x`.
fn value<'a>(args: &'a [String], names: &[&str]) -> Option<&'a str> {
    args.iter().enumerate().find_map(|(i, a)| {
        names.iter().find_map(|n| {
            if a == n {
                return args.get(i + 1).map(String::as_str);
            }
            a.strip_prefix(n)?.strip_prefix('=').filter(|_| n.starts_with("--"))
        })
    })
}

/// Words that are neither options nor the values of `taking` options.
fn free<'a>(args: &'a [String], taking: &[&str]) -> Vec<&'a str> {
    let (mut words, mut i, mut only) = (Vec::new(), 0, false);
    while let Some(a) = args.get(i) {
        i += 1;
        if only || !a.starts_with('-') || a == "-" {
            words.push(a.as_str());
        } else if a == "--" {
            only = true;
        } else if taking.contains(&a.as_str()) {
            i += 1;
        }
    }
    words
}

/// `-uf` as `-u -f`, `-XDELETE` as `-X DELETE`: the way a program reads its short options. `taking` are those with a value.
fn unbundled(args: &[String], taking: &str) -> Vec<String> {
    let (mut words, mut i) = (Vec::new(), 0);
    while let Some(a) = args.get(i) {
        i += 1;
        if a == "--" {
            words.extend_from_slice(&args[i - 1..]);
            break;
        }
        if !a.starts_with('-') || a.starts_with("--") || a.len() < 2 {
            words.push(a.clone());
            continue;
        }
        for (at, c) in a.char_indices().skip(1) {
            words.push(format!("-{c}"));
            if taking.contains(c) {
                let rest = &a[at + c.len_utf8()..];
                if !rest.is_empty() {
                    words.push(rest.strip_prefix('=').unwrap_or(rest).into());
                } else if let Some(next) = args.get(i) {
                    // Its value, also when that looks like an option.
                    words.push(next.clone());
                    i += 1;
                }
                break;
            }
        }
    }
    words
}

/// Whether the command only tries: `tries` are its options for that. `--notes --dry-run` is a text, and `--dry-run false`
/// is no try. One word against it anywhere counts, because programs do not agree which of two wins.
fn only_tries(args: &[String], tries: &[&str], taking: &[&str]) -> bool {
    let mut tried = 0;
    let mut value = false;
    for (i, a) in args.iter().enumerate() {
        let next = args.get(i + 1).map(|n| n.to_ascii_lowercase()).unwrap_or_default();
        // Git and npm take shortened names: `--dry=false`.
        let name = a.split('=').next().unwrap_or_default();
        let short = name.len() > 2 && name != "--dry-run" && "--dry-run".starts_with(name);
        let against = short || a.starts_with("--no-d") || (a.starts_with("--dry-run=") && a != "--dry-run=true") || (a == "--dry-run" && matches!(next.as_str(), "false" | "0" | "no" | "off" | "null" | "undefined"));
        if against {
            return false;
        }
        tried += usize::from(!value && (tries.contains(&a.as_str()) || a == "--dry-run=true"));
        value = !value && taking.contains(&a.as_str());
    }
    tried == 1
}

/// Whether a substitution gives out what is in a file, in the environment or in the keychain. The version of the project is
/// what many addresses of downloads are made of.
fn gives_out(sub: &str) -> bool {
    let words: Vec<&str> = sub.split(|c: char| c.is_whitespace() || matches!(c, '|' | ';' | '(' | ')' | '&')).filter(|w| !w.is_empty()).collect();
    let is = |list: &[&str]| words.iter().any(|w| list.contains(w));
    is(&["base64", "xxd", "tar", "gzip", "zip", "openssl", "security", "pbpaste", "printenv", "env"]) || ((is(&["cat", "head", "tail", "strings"]) || sub.contains('<')) && !sub.to_ascii_lowercase().contains("version"))
}

/// How many words in front belong to a wrapper: its options and their values.
fn options(args: &[String], taking: &[&str]) -> usize {
    let mut i = 0;
    while let Some(a) = args.get(i).filter(|a| a.starts_with('-') && a.len() > 1) {
        i += if taking.contains(&a.as_str()) { 2 } else { 1 };
        if a == "--" {
            break;
        }
    }
    i.min(args.len())
}

/// The words of a name: `create_comment`, `create-comment` and `createComment` alike.
pub(super) fn parts(name: &str) -> Vec<String> {
    let mut all = vec![String::new()];
    let mut small = false;
    for c in name.chars() {
        if !c.is_alphanumeric() || (c.is_uppercase() && small) {
            all.push(String::new());
        }
        if c.is_alphanumeric() {
            all.last_mut().unwrap().extend(c.to_lowercase());
        }
        small = c.is_lowercase();
    }
    all.retain(|p| !p.is_empty());
    all
}

fn any_word(text: &str, words: &[&str]) -> bool {
    parts(text).iter().any(|p| words.contains(&p.as_str()))
}

/// `v1.2`, `app-v1.2.3`, `1.2.3-beta`: the name of a release.
fn is_version(name: &str) -> bool {
    let digits = name.trim_start_matches(|c: char| !c.is_ascii_digit());
    let before = &name[..name.len() - digits.len()];
    let mut numbers = digits.split('.');
    let number = |s: Option<&str>| s.is_some_and(|s| s.starts_with(|c: char| c.is_ascii_digit()));
    number(numbers.next()) && number(numbers.next()) && (before.is_empty() || before.ends_with('v'))
}

fn is_main(branch: &str) -> bool {
    let branch = branch.trim_start_matches("refs/heads/");
    matches!(branch, "main" | "master" | "trunk") || branch.starts_with("release/")
}

pub(super) fn secret(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    ["token", "secret", "passw", "api_key", "apikey", "credential", "private_key", "id_rsa", "id_ed25519", ".pem", ".p8", ".p12", "auth.json", ".npmrc", "hosts.yml", ".netrc"].iter().any(|s| low.contains(s))
        || low.match_indices(".env").any(|(i, _)| !low[i + 4..].starts_with(|c: char| c.is_alphanumeric()))
}

/// What an SQL text destroys.
fn destroys(sql: &str) -> Option<String> {
    let words: Vec<&str> = sql.split(|c: char| c.is_whitespace() || matches!(c, ';' | '(' | ')')).filter(|w| !w.is_empty()).collect();
    let is = |w: Option<&&str>, any: &[&str]| w.is_some_and(|w| any.iter().any(|a| w.trim_matches(['"', '\'']).eq_ignore_ascii_case(a)));
    for i in 0..words.len() {
        let mut next = i + 1;
        if is(words.get(i), &["drop"]) && is(words.get(next), &["table", "database", "schema"]) {
            next += 1;
        } else if is(words.get(i), &["truncate"]) {
            next += usize::from(is(words.get(next), &["table"]));
        } else {
            continue;
        }
        while is(words.get(next), &["if", "exists", "only"]) {
            next += 1;
        }
        return Some(words.get(next).unwrap_or(&"").trim_matches(['"', '\'', '`']).to_string());
    }
    ["dropDatabase(", ".drop("].iter().any(|d| sql.contains(d)).then(String::new)
}

/// Name and version of the package in this folder.
fn package(dir: Option<&Path>) -> String {
    let Some(dir) = dir else { return String::new() };
    let named = |name: &str, version: &str| format!("{name} {version}").trim().to_string();
    if let Some(json) = std::fs::read_to_string(dir.join("package.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
        return named(json["name"].as_str().unwrap_or_default(), json["version"].as_str().unwrap_or_default());
    }
    if let Some(toml) = ["Cargo.toml", "pyproject.toml"].iter().find_map(|f| std::fs::read_to_string(dir.join(f)).ok()).and_then(|t| t.parse::<toml::Table>().ok()) {
        let of = toml.get("package").or_else(|| toml.get("project"));
        let field = |key: &str| of.and_then(|p| p.get(key)).and_then(|v| v.as_str()).unwrap_or_default();
        return named(field("name"), field("version"));
    }
    dir.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string()
}

impl Run<'_> {
    fn hit(&mut self, kind: Kind, what: &str, target: impl AsRef<str>) {
        self.hit_named(kind, what, target, None);
    }

    /// `named` is everything the command touches, when the rule knows all of it (`Hit::named`).
    fn hit_named(&mut self, kind: Kind, what: &str, target: impl AsRef<str>, named: Option<Vec<Word>>) {
        let target: String = target.as_ref().replace(UNKNOWN, "…").split_whitespace().collect::<Vec<_>>().join(" ");
        let target = if target.chars().count() > 200 { target.chars().take(200).chain("…".chars()).collect() } else { target };
        self.known += usize::from(named.is_some());
        let hit = Hit { kind, what: what.into(), target, named: named.unwrap_or_default() };
        if !self.hits.contains(&hit) {
            self.hits.push(hit);
        }
    }

    fn end(mut self) -> Option<Stop> {
        if let Some(text) = self.refuse {
            return Some(Stop::Refuse(text));
        }
        if let Some(trash) = self.place.trash.filter(|_| !self.outside.is_empty()) {
            let commands: Vec<String> = self.outside.iter().take(10).map(|path| trash.command(path)).collect();
            return Some(Stop::Refuse(format!(
                "Desk's safety brake: this would permanently delete something outside the project, or the whole project. Nothing was deleted. Move it to the Trash instead, where the owner can get it back:\n{}\nThe Trash still takes up disk space; do not empty it.",
                commands.join("\n")
            )));
        }
        if self.unknown {
            let how = self.place.trash.map(|t| format!(" or, outside the project, move it to the Trash: {}", t.command("<full path>"))).unwrap_or_default();
            return Some(Stop::Refuse(format!(
                "Desk's safety brake: this deletes a whole folder, and the command does not show which one. Nothing was deleted. Run it again with the full path written out{how}"
            )));
        }
        for path in std::mem::take(&mut self.outside) {
            self.hit(Kind::Delete, tr!("Trwałe usunięcie z tego komputera", "Delete for good from this computer"), path);
        }
        // Beside a known command there may stand nothing that changes what it does. A release may have several commands;
        // anything else is allowed once, so it has to be there once.
        let releases = self.hits.iter().all(|hit| hit.kind == Kind::Publish);
        if self.others || (self.moved && self.loose) || (!releases && self.known != 1) {
            self.hits.iter_mut().for_each(|hit| hit.named.clear());
        }
        (!self.hits.is_empty()).then_some(Stop::Ask(self.hits))
    }

    /// Whether the words of this command are all there is to it: no wrapper around it, nothing from a pipe, a substitution,
    /// a variable nobody knows or its environment, no password, and not on another computer.
    fn plain(&self, args: &[String], around: &Around, scope: &Scope) -> bool {
        around.depth == 0 && scope.on == On::Here && scope.cwd.is_some() && around.env.is_empty() && !around.piped && around.input.is_none() && !around.raw.contains("$(") && !secret(&around.raw) && !args.iter().any(|a| a.contains(UNKNOWN) || secret(a))
    }

    /// Files a command takes along: written out one by one, each a file and no link, and none that holds a password.
    fn files(&self, words: &[&str], cwd: Option<&Path>) -> Option<Vec<PathBuf>> {
        let plain = |w: &&&str| !w.is_empty() && **w != "-" && !w.contains(['*', '?', '[', '{', ':', '@', ';', ',']) && !secret(w);
        words.iter().map(|w| Some(w).filter(plain).and_then(|w| self.place.one_file(w, cwd)).filter(|path| !secret(&path.to_string_lossy()))).collect()
    }

    /// The same from the folder the session started in: `report.csv` in another one is another file.
    fn sends_from_here(&self, words: &[&str], scope: &Scope) -> bool {
        !words.is_empty() && scope.cwd.as_ref() == Some(&self.place.cwd) && self.files(words, scope.cwd.as_deref()).is_some()
    }

    /// Commands that may stand beside a known one in the same text, because they change nothing it depends on.
    fn harmless(words: &[String], cmd: &Cmd) -> bool {
        let quiet = cmd.subs.is_empty() && cmd.writes.is_empty() && !cmd.piped && cmd.input.is_none() && !words.iter().any(|w| w.contains(UNKNOWN) || w.starts_with("--output") || w.starts_with("-o"));
        let words: Vec<&str> = words.iter().map(String::as_str).collect();
        quiet && matches!(words.as_slice(), ["cd", _] | ["pwd"] | ["echo" | "ls", ..] | ["git", "tag" | "status" | "log" | "diff" | "show" | "rev-parse", ..])
    }

    fn scratch(&self) -> String {
        self.place.temporary.first().map_or("/tmp".into(), |d| d.display().to_string())
    }

    fn walk(&mut self, text: &str, dialect: Dialect, scope: &mut Scope, depth: usize) {
        if depth > DEEPEST || self.count > LONGEST {
            self.refuse = Some(TOO_LONG.into());
            return;
        }
        let mut outer: Vec<Scope> = Vec::new();
        let mut before: Vec<String> = Vec::new();
        for item in shell::parse(text, dialect) {
            let cmd = match item {
                Item::Open => {
                    outer.push(scope.clone());
                    continue;
                }
                Item::Close => {
                    if let Some(back) = outer.pop() {
                        *scope = back;
                    }
                    continue;
                }
                Item::Cmd(cmd) => cmd,
            };
            if self.count > LONGEST {
                break;
            }
            for sub in &cmd.subs {
                self.walk(sub, dialect, &mut scope.clone(), depth + 1);
            }
            before = self.cmd(&cmd, dialect, scope, &before, depth);
        }
        if self.count > LONGEST {
            self.refuse = Some(TOO_LONG.into());
        }
    }

    /// Runs one command with every value its words can have, and gives back its words.
    fn cmd(&mut self, cmd: &Cmd, dialect: Dialect, scope: &mut Scope, before: &[String], depth: usize) -> Vec<String> {
        let here = scope.clone();
        let print = |i: usize| cmd.subs.get(i).and_then(|sub| self.printed(sub, dialect, &here));
        let mut words: Vec<Vec<String>> = cmd.words.iter().map(|w| here.vars.expand(w, &print)).collect();
        let files: Vec<String> = cmd.writes.iter().flat_map(|w| here.vars.expand(w, &print)).collect();
        for file in files {
            self.guard(&file, scope);
        }
        if words.first().is_some_and(|w| matches!(w[0].as_str(), "for" | "select" | "foreach")) && words.get(2).is_some_and(|w| w[0] == "in") {
            let values = words.split_off(3).into_iter().flatten().collect();
            scope.vars.set(&words[1][0], values);
            self.others = true;
            return Vec::new();
        }
        // A program kept in a variable together with its options.
        if cmd.words.first().is_some_and(|w| w.starts_with('$')) && words[0][0].contains(' ') {
            let split: Vec<Vec<String>> = words[0][0].split_whitespace().map(|w| vec![w.to_string()]).collect();
            words.splice(0..1, split);
        }
        let raw = cmd.words.iter().cloned().chain(cmd.subs.iter().map(|sub| format!("$({sub})"))).collect::<Vec<_>>().join(" ");
        let turns = words.iter().map(Vec::len).max().unwrap_or(0);
        let mut last = Vec::new();
        self.loose |= self.count > 0 && !cmd.and;
        self.moved |= words.first().is_some_and(|w| w[0] == "cd");
        for turn in 0..turns {
            self.count += 1;
            let of_turn: Vec<String> = words.iter().map(|w| w[turn.min(w.len() - 1)].clone()).collect();
            let around = Around { piped: cmd.piped, input: cmd.input.as_deref(), before: if cmd.piped { before } else { &[] }, env: Vec::new(), raw: raw.clone(), depth };
            let known = self.known;
            self.simple(of_turn.clone(), around, dialect, scope);
            self.others |= depth > 0 || !cmd.writes.is_empty() || (self.known == known && !Self::harmless(&of_turn, cmd));
            last = of_turn;
        }
        last
    }

    /// What a substitution prints, when that is plain to see.
    fn printed(&self, sub: &str, dialect: Dialect, scope: &Scope) -> Option<String> {
        let items = shell::parse(sub, dialect);
        let [Item::Cmd(cmd)] = items.as_slice() else { return None };
        let words: Vec<String> = cmd.words.iter().map(|w| scope.vars.expand(w, &|_| None).swap_remove(0)).collect();
        let last = words.last()?;
        let cwd = scope.cwd.as_deref();
        let text = match program(words.first()?).as_str() {
            "pwd" => cwd?.display().to_string(),
            "mktemp" => format!("{}/mktemp", self.scratch()),
            "echo" => words[1..].join(" "),
            "printf" if words.len() == 3 && words[1] == "%s" => last.clone(),
            "realpath" | "readlink" => last.clone(),
            "dirname" => Path::new(last).parent()?.display().to_string(),
            "basename" if words.len() == 2 => Path::new(last).file_name()?.to_str()?.to_string(),
            "git" if words[1..] == ["rev-parse", "--show-toplevel"] => Repo::find(cwd?, &self.place.home)?.top.display().to_string(),
            _ => return None,
        };
        Some(text)
    }

    /// The files of the brake are not for agents.
    fn guard(&mut self, word: &str, scope: &Scope) {
        if scope.on == On::Here && self.place.path(word, scope.cwd.as_deref()).is_some_and(|p| self.place.is_guarded(&p)) {
            self.refuse = Some(GUARDED.into());
        }
    }

    fn simple(&mut self, mut words: Vec<String>, mut around: Around, dialect: Dialect, scope: &mut Scope) {
        loop {
            let Some(first) = words.first() else { break };
            if matches!(first.as_str(), "then" | "do" | "else" | "elif" | "if" | "while" | "until" | "!" | "{" | "}" | "time" | "coproc" | "done" | "fi" | "esac") {
                let time = words.remove(0) == "time";
                while time && words.first().is_some_and(|w| w.starts_with('-')) {
                    words.remove(0);
                }
                continue;
            }
            // `function clean { …`
            if first == "function" {
                words.drain(..words.len().min(2));
                continue;
            }
            // PowerShell: `$name = value`; there the name was a variable and is lost, so its value stays unknown.
            let Some((name, value)) = first.split_once('=').filter(|(n, _)| is_name(n.trim_end_matches('+'))) else { break };
            let value = if name.ends_with('+') { UNKNOWN.to_string() } else { value.to_string() };
            let name = name.trim_end_matches('+').to_string();
            around.env.push((name, value));
            words.remove(0);
        }
        if words.is_empty() {
            for (name, value) in around.env {
                scope.vars.set(&name, vec![value]);
            }
            return;
        }
        let p = program(&words[0]);
        let args: Vec<String> = words.split_off(1);
        if self.wrapped(&p, &args, &mut around, dialect, scope) {
            return;
        }
        if !matches!(p.as_str(), "cat" | "ls" | "rg" | "grep" | "egrep" | "stat" | "head" | "tail" | "wc" | "file" | "less" | "more" | "jq" | "diff" | "cmp" | "test" | "[" | "[[" | "echo" | "printf" | "du" | "tree" | "bat" | "eza" | "open" | "shasum" | "md5" | "get-content" | "get-childitem") {
            if scope.cwd.as_ref().is_some_and(|cwd| scope.on == On::Here && self.place.is_guarded(cwd)) {
                self.refuse = Some(GUARDED.into());
            }
            for word in &args {
                // `of=path`, `--output=path`
                let value = word.split_once('=').map(|(_, v)| v).or(Some(word.as_str()).filter(|w| !w.starts_with('-')));
                if let Some(value) = value {
                    self.guard(value, scope);
                    if matches!(p.as_str(), "mv" | "move-item") && scope.on == On::Here && self.place.path(value, scope.cwd.as_deref()).is_some_and(|p| self.place.holds_guarded(&p)) {
                        self.refuse = Some(GUARDED.into());
                    }
                }
            }
        }
        self.delete(&p, &args, &around, dialect, scope);
        self.git(&p, &args, &around, scope);
        self.release(&p, &args, &around, scope);
        self.services(&p, &args, &around, scope);
        self.send(&p, &args, &around, scope);
    }

    /// Commands that only start another one. True when there is nothing more to see here.
    fn wrapped(&mut self, p: &str, args: &[String], around: &mut Around, dialect: Dialect, scope: &mut Scope) -> bool {
        let depth = around.depth + 1;
        let taking: &[&str] = match p {
            "sudo" | "doas" => &["-u", "-g", "-h", "-p", "-C", "-T", "-U", "-D", "-R", "--user", "--group"],
            "env" => &["-u", "-C", "--unset", "--chdir"],
            "nice" | "watch" => &["-n", "--interval"],
            "ionice" => &["-c", "-n", "-p"],
            "timeout" | "gtimeout" => &["-s", "-k", "--signal", "--kill-after"],
            "stdbuf" => &["-i", "-o", "-e"],
            "caffeinate" => &["-t", "-w"],
            "exec" => &["-a"],
            "xargs" => &["-I", "-n", "-P", "-L", "-d", "-s", "-E", "-a", "-R", "-S", "-J"],
            "nohup" | "command" | "builtin" | "setsid" | "arch" | "unbuffer" | "chronic" | "time" => &[],
            "eval" | "invoke-expression" | "iex" => {
                self.walk(&args.join(" "), dialect, scope, depth);
                return true;
            }
            "trap" => {
                if let Some(text) = args.first() {
                    self.walk(text, dialect, &mut scope.clone(), depth);
                }
                return true;
            }
            "export" | "local" | "declare" | "typeset" | "readonly" => {
                for (name, value) in args.iter().filter_map(|a| a.split_once('=')).filter(|(n, _)| is_name(n)) {
                    scope.vars.set(name, vec![value.into()]);
                }
                return true;
            }
            "read" | "mapfile" | "readarray" | "unset" => {
                args.iter().filter(|a| is_name(a)).for_each(|a| scope.vars.set(a, vec![UNKNOWN.into()]));
                return true;
            }
            "cd" | "pushd" | "chdir" | "set-location" | "sl" => {
                let to = free(args, &[]).first().map_or("~", |w| w).to_string();
                scope.cwd = if to == "-" { None } else { self.place.path(&to, scope.cwd.as_deref()) };
                if let Some(cwd) = &scope.cwd {
                    scope.vars.set("PWD", vec![cwd.display().to_string()]);
                }
                return true;
            }
            "popd" => {
                scope.cwd = None;
                return true;
            }
            "sh" | "bash" | "zsh" | "dash" | "ksh" | "fish" => {
                let inline = args.iter().position(|a| a.starts_with('-') && !a.starts_with("--") && a.ends_with('c')).and_then(|i| args[i + 1..].iter().find(|a| !a.starts_with('-')));
                let echoed = (around.piped && around.before.first().is_some_and(|b| matches!(program(b).as_str(), "echo" | "printf"))).then(|| around.before[1..].join(" "));
                let text = inline.cloned().or_else(|| if free(args, &["-o"]).is_empty() || has(args, &["-s"]) { around.input.map(String::from).or(echoed) } else { None });
                if let Some(text) = text {
                    self.walk(&text, Dialect::Posix, &mut scope.clone(), depth);
                }
                return true;
            }
            "pwsh" | "powershell" => {
                if let Some(i) = args.iter().position(|a| ["-command", "-c"].iter().any(|c| a.eq_ignore_ascii_case(c))) {
                    self.walk(&args[i + 1..].join(" "), Dialect::PowerShell, &mut scope.clone(), depth);
                }
                return true;
            }
            "cmd" if args.first().is_some_and(|a| a.eq_ignore_ascii_case("/c")) => {
                self.walk(&args[1..].join(" ").replace('\\', "/"), Dialect::PowerShell, &mut scope.clone(), depth);
                return true;
            }
            "ssh" => {
                let at = options(args, &["-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p", "-Q", "-R", "-S", "-W", "-w"]);
                let Some(server) = args.get(at) else { return true };
                let name = server.rsplit('@').next().unwrap_or_default().to_string();
                if (around.piped || around.input.is_some()) && !self.place.own_host(&name) {
                    self.hit(Kind::Send, tr!("Wysłanie danych na inny komputer", "Send data to another computer"), &name);
                }
                let text = args[at + 1..].join(" ");
                let text = if text.is_empty() { around.input.unwrap_or_default().to_string() } else { text };
                let mut there = Scope { cwd: None, vars: Vars::default(), on: On::Server(name) };
                there.vars.set("HOME", vec!["~".into()]);
                self.walk(&text, Dialect::Posix, &mut there, depth);
                return true;
            }
            "docker" | "podman" | "kubectl" => {
                let words = free(args, &["-u", "-w", "-e", "--user", "--workdir", "--env", "-n", "--namespace", "-c", "--container", "-f", "--file", "-p", "--project-name", "--context"]);
                let Some(at) = words.iter().position(|w| *w == "exec") else { return false };
                // The container, then the command in it.
                let Some(start) = words.get(at + 1).and_then(|name| args.iter().position(|a| a == name)).map(|i| i + 1) else { return true };
                let rest = args[start..].iter().skip_while(|a| *a == "--").cloned().collect();
                let inner = Around { piped: around.piped, input: around.input, before: around.before, env: Vec::new(), raw: std::mem::take(&mut around.raw), depth };
                if around.depth < DEEPEST {
                    self.simple(rest, inner, Dialect::Posix, &mut Scope { cwd: None, vars: Vars::default(), on: On::Container });
                }
                return true;
            }
            "npx" | "bunx" | "pnpx" | "uvx" => {
                let at = options(args, &["-p", "--package", "--from"]);
                self.start(args[at..].to_vec(), around, dialect, scope);
                return true;
            }
            "npm" | "pnpm" | "yarn" | "bun" => return self.scripts(p, args, around, dialect, scope),
            "uv" | "poetry" | "pdm" | "pipenv" | "rye" | "hatch" if args.first().is_some_and(|a| a == "run") => {
                let at = 1 + options(&args[1..], &["--with", "--project", "--directory", "--python", "-p"]);
                self.start(args[at.min(args.len())..].to_vec(), around, dialect, scope);
                return true;
            }
            _ => return false,
        };
        // `command -v rm` only looks for the program.
        if p == "command" && has(args, &["-v", "-V"]) {
            return true;
        }
        if p == "env"
            && let Some(text) = value(args, &["-S", "--split-string"])
        {
            self.walk(text, dialect, scope, depth);
            return true;
        }
        let mut at = options(args, taking);
        if matches!(p, "timeout" | "gtimeout") {
            at += 1;
        }
        let mut rest = args[at.min(args.len())..].to_vec();
        if p == "xargs" {
            let given = given(around.before);
            // `-I {}` and `-I{}`; GNU also knows `-i`, `--replace` and `--replace=R`.
            let own = &args[..at.min(args.len())];
            let glued = own.iter().find_map(|a| ["-I", "-J", "--replace=", "-i"].iter().find_map(|o| a.strip_prefix(o)).filter(|m| !m.is_empty()));
            let usual = own.iter().any(|a| a == "-i" || a == "--replace").then_some("{}");
            if let Some(mark) = value(own, &["-I", "-J"]).or(glued).or(usual) {
                for one in given {
                    let words = rest.iter().map(|w| w.replace(mark, &one)).collect();
                    self.start(words, around, dialect, scope);
                }
                return true;
            }
            rest.extend(given);
        }
        self.start(rest, around, dialect, scope);
        true
    }

    /// The command behind a wrapper.
    fn start(&mut self, mut words: Vec<String>, around: &Around, dialect: Dialect, scope: &mut Scope) {
        if around.depth >= DEEPEST {
            self.refuse = Some("Desk's safety brake: this command is too deeply nested to check. Split it into simple commands.".into());
            return;
        }
        // `wrangler@4`
        if let Some(first) = words.first_mut()
            && let Some(at) = first.rfind('@').filter(|at| *at > 0)
        {
            first.truncate(at);
        }
        let inner = Around { piped: around.piped, input: around.input, before: around.before, env: around.env.clone(), raw: around.raw.clone(), depth: around.depth + 1 };
        self.simple(words, inner, dialect, scope);
    }

    /// `npm run x` is what package.json says it is.
    fn scripts(&mut self, p: &str, args: &[String], around: &Around, dialect: Dialect, scope: &mut Scope) -> bool {
        const TAKING: [&str; 9] = ["-C", "--dir", "--prefix", "--cwd", "--filter", "-F", "--workspace", "-w", "--registry"];
        let words = free(args, if p == "pnpm" { &TAKING[..7] } else { &TAKING });
        let Some(first) = words.first().copied() else { return true };
        let dir = match value(args, &TAKING[..4]) {
            Some(dir) => self.place.path(dir, scope.cwd.as_deref()),
            None => scope.cwd.clone(),
        };
        let after = |word: &str| args.iter().position(|a| a == word).map_or_else(Vec::new, |i| args[i + 1..].to_vec());
        match first {
            "exec" | "dlx" | "x" => {
                let rest = after(first);
                let at = options(&rest, &["-p", "--package"]);
                self.start(rest[at..].to_vec(), around, dialect, &mut Scope { cwd: dir, ..scope.clone() });
                return true;
            }
            "publish" | "unpublish" => return false,
            "npm" if p == "yarn" => return words.get(1) != Some(&"publish"),
            _ => {}
        }
        let run = matches!(first, "run" | "run-script");
        let Some(name) = (if run { words.get(1).copied() } else { Some(first) }) else { return true };
        let scripts: Value = dir.as_ref().and_then(|d| std::fs::read_to_string(d.join("package.json")).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let script = |name: &str| scripts["scripts"][name].as_str();
        if let Some(text) = script(name) {
            let more: Vec<String> = after(name).iter().filter(|a| *a != "--").map(|a| crate::tmux::shell_quote(a)).collect();
            let all = [script(&format!("pre{name}")).map(String::from), Some(format!("{text} {}", more.join(" "))), script(&format!("post{name}")).map(String::from)];
            let mut inner = Scope { cwd: dir, ..scope.clone() };
            self.walk(&all.into_iter().flatten().collect::<Vec<_>>().join("\n"), Dialect::Posix, &mut inner, around.depth + 1);
        } else if !run && p != "npm" {
            // `pnpm wrangler` starts the program of that name.
            let mut rest = after(name);
            rest.insert(0, name.into());
            if !matches!(name, "npm" | "pnpm" | "yarn" | "bun") {
                self.start(rest, around, dialect, &mut Scope { cwd: dir, ..scope.clone() });
            }
        }
        true
    }

    fn delete(&mut self, p: &str, args: &[String], around: &Around, dialect: Dialect, scope: &Scope) {
        let powershell = dialect == Dialect::PowerShell;
        let (mut paths, whole): (Vec<String>, bool) = match p {
            "remove-item" | "ri" | "del" | "erase" | "rd" => {
                let whole = args.iter().any(|a| a.len() > 1 && "-recurse".starts_with(&a.to_ascii_lowercase()) || a.eq_ignore_ascii_case("/s"));
                (free(args, &["-Include", "-Exclude", "-Filter"]).iter().filter(|w| !matches!(w.to_ascii_lowercase().as_str(), "/s" | "/q" | "/f")).flat_map(|w| w.split(',')).map(String::from).collect(), whole)
            }
            "rm" | "rmdir" | "unlink" | "srm" | "shred" => {
                let whole = args.iter().any(|a| a == "--recursive" || a.eq_ignore_ascii_case("-recurse") || (a.starts_with('-') && !a.starts_with("--") && a.contains(['r', 'R'])));
                (free(args, if p == "shred" { &["-n", "-s"] } else { &[] }).into_iter().map(String::from).collect(), whole)
            }
            "find" | "gfind" => {
                let starts = given(&[vec!["find".to_string()], args.to_vec()].concat());
                for at in args.iter().enumerate().filter(|(_, a)| matches!(a.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir")).map(|(i, _)| i + 1) {
                    let inner: Vec<String> = args[at..].iter().take_while(|a| !matches!(a.as_str(), ";" | "+")).cloned().collect();
                    for start in &starts {
                        let words = inner.iter().map(|w| w.replace("{}", start)).collect();
                        self.start(words, around, dialect, &mut scope.clone());
                    }
                }
                if !has(args, &["-delete"]) {
                    return;
                }
                (starts, true)
            }
            "clear-recyclebin" => return self.hit(Kind::Delete, tr!("Opróżnienie Kosza", "Empty the Trash"), ""),
            "osascript" if around.raw.to_ascii_lowercase().replace("the ", "").contains("empty trash") => return self.hit(Kind::Delete, tr!("Opróżnienie Kosza", "Empty the Trash"), ""),
            _ => return,
        };
        if paths.is_empty() && powershell && around.piped {
            paths = given(around.before);
        }
        for word in paths.iter().flat_map(|w| shell::braces(w)) {
            let folder = match &scope.on {
                On::Container => continue,
                On::Here => self.place.folder(&word, scope.cwd.as_deref()),
                On::Server(server) => {
                    let again = ["/tmp/", "/var/tmp/", "node_modules", "/dist/", "/build/", "/target/", "/.cache/", "__pycache__"].iter().any(|t| word.contains(t)) && !word.contains("..");
                    if !again {
                        self.hit(Kind::Delete, tr!("Trwałe usunięcie na serwerze", "Delete for good on a server"), format!("{server}: {word}"));
                    }
                    continue;
                }
            };
            let path = self.place.path(&word, scope.cwd.as_deref()).map_or_else(|| word.clone(), |p| p.display().to_string());
            match folder {
                Folder::Own => {}
                Folder::Trash => self.hit(Kind::Delete, tr!("Opróżnienie Kosza", "Empty the Trash"), path),
                Folder::Unknown => self.unknown |= whole,
                Folder::Foreign if path.contains(UNKNOWN) => self.unknown = true,
                Folder::Foreign => self.outside.push(path),
            }
        }
    }

    fn git(&mut self, p: &str, args: &[String], around: &Around, scope: &Scope) {
        if p != "git" {
            return;
        }
        let at = options(args, &["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
        let (before, rest) = args.split_at(at);
        let Some((verb, rest)) = rest.split_first() else { return };
        // From the front of the command, or exported before it.
        let env = |name: &str| around.env.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str()).or_else(|| scope.vars.one(name));
        // As git does: every `-C` from where the one before led, and the repository from there. A work tree says nothing about it.
        let mut dir = scope.cwd.clone();
        for to in before.iter().zip(before.iter().skip(1)).filter(|(a, _)| *a == "-C").map(|(_, to)| to) {
            dir = self.place.path(to, dir.as_deref());
        }
        if let Some(repo) = value(before, &["--git-dir"]).or_else(|| env("GIT_DIR")) {
            dir = self.place.path(repo, dir.as_deref());
        }
        // Settings that lead a push, or its connection, somewhere else.
        let changes = |c: &str| {
            let c = c.to_ascii_lowercase();
            let key = c.split('=').next().unwrap_or_default();
            ["url.", "remote.", "branch.", "include", "core.sshcommand", "core.gitproxy"].iter().any(|start| key.starts_with(start)) || (key.starts_with("http.") && key.ends_with("proxy"))
        };
        let settings = before.iter().enumerate().filter_map(|(i, a)| if matches!(a.as_str(), "-c" | "--config-env") { before.get(i + 1).map(String::as_str) } else { a.strip_prefix("--config-env=") });
        if settings.into_iter().any(changes) || ["GIT_CONFIG_COUNT", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_PARAMETERS"].iter().any(|n| env(n).is_some()) {
            self.remotes.push((String::new(), String::new()));
        }
        match verb.as_str() {
            "clone" => self.cloned = true,
            "remote" if matches!(rest.first().map(String::as_str), Some("add" | "set-url")) => {
                if let [name, url, ..] = free(&rest[1..], &["-t", "-m", "-f"]).as_slice() {
                    self.remotes.push((name.to_string(), url.to_string()));
                }
            }
            "config" => {
                let words = free(rest, &["-f", "--file"]);
                if let Some((key, url)) = words.iter().zip(words.iter().skip(1)).find(|(k, _)| k.starts_with("remote.") && k.to_ascii_lowercase().ends_with("url")) {
                    let name = key.split('.').nth(1).unwrap_or_default();
                    self.remotes.push((name.to_string(), url.to_string()));
                } else if words.len() > 1 && words.iter().any(|w| changes(w)) {
                    self.remotes.push((String::new(), String::new()));
                }
            }
            "push" => {
                let rest = unbundled(rest, "o");
                if !only_tries(&rest, &["--dry-run", "-n"], &["-o", "--push-option", "--repo", "--receive-pack", "--exec"]) {
                    // `-C folder` is the only thing in front that changes nothing else.
                    let plain = self.plain(args, around, scope) && before.chunks(2).all(|c| c[0] == "-C");
                    self.push(&rest, dir.as_deref(), plain);
                }
            }
            _ => {}
        }
    }

    fn push(&mut self, args: &[String], dir: Option<&Path>, plain: bool) {
        let words = free(args, &["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
        // A folder the text does not tell is most often a worktree of the project.
        let repo = Repo::find(dir.unwrap_or(&self.place.root), &self.place.home);
        let remotes = repo.as_ref().map(|r| r.remotes(&self.place.home)).unwrap_or_else(Remotes::default);
        let branch = repo.as_ref().and_then(Repo::branch);
        let name = value(args, &["--repo"]).or(words.first().copied()).map_or_else(|| remotes.usual(branch.as_deref()), String::from);
        let changed: Vec<String> = self.remotes.iter().filter(|(n, _)| *n == name).map(|(_, url)| url.clone()).collect();
        let swapped = self.remotes.iter().any(|(n, _)| n.is_empty());
        let urls = if !changed.is_empty() {
            changed
        } else if let Some(urls) = remotes.of(&name) {
            urls
        } else if name.contains(['/', ':']) || name.contains(UNKNOWN) {
            vec![remotes.swapped(&name)]
        } else {
            // Git knows no such remote and will say so, unless this text makes it first.
            Vec::new()
        };
        let foreign: Vec<&String> = urls.iter().filter(|url| url.contains(UNKNOWN) || !self.place.own_repo(url)).collect();
        let target = foreign.iter().map(|s| without_login(s)).collect::<Vec<_>>().join(", ");
        let sends = tr!("Wysłanie kodu do obcego repozytorium", "Send code to a foreign repository");
        // One address, and refs whose names here and there are the same: `here:there` would send something else than it says.
        let known = ["--delete", "-d", "-u", "--set-upstream", "-q", "--quiet", "-v", "--verbose", "--progress", "--porcelain", "--atomic"];
        let plain = plain && urls.len() == 1 && !remotes.unsure && args.iter().all(|a| !a.starts_with('-') || known.contains(&a.as_str()));
        let named = |refs: &[String]| {
            let whole = plain && !refs.is_empty() && refs.iter().all(|r| !r.is_empty() && !r.contains([':', '+', '*', '^', '@']));
            whole.then(|| std::iter::once(Word::Repo(urls[0].clone())).chain(refs.iter().cloned().map(Word::Exact)).collect::<Vec<_>>())
        };
        if !foreign.is_empty() {
            let refs: Vec<String> = if words.len() < 2 { branch.iter().cloned().collect() } else { words[1..].iter().map(|r| if *r == "HEAD" { branch.clone().unwrap_or_default() } else { r.to_string() }).collect() };
            self.hit_named(Kind::Send, sends, format!("{target} {}", refs.join(" ")), named(&refs));
        } else if swapped || (urls.is_empty() && self.cloned) {
            self.hit(Kind::Send, sends, &name);
        }

        let place = urls.first().map_or_else(|| name.clone(), |url| without_login(url));
        let refs = words.get(1..).unwrap_or_default();
        let to = |r: &str| r.trim_start_matches('+').rsplit(':').next().unwrap_or_default().to_string();
        let gone: Vec<String> = refs.iter().filter(|r| r.starts_with(':') || has(args, &["--delete", "-d"])).map(|r| to(r)).collect();
        if !gone.is_empty() || has(args, &["--mirror", "--prune"]) {
            // The main branch is no ordinary one, and refs beside the deleted ones are sent.
            let named = named(&gone).filter(|_| gone.len() == refs.len() && !gone.iter().any(|r| is_main(r)));
            self.hit_named(Kind::Delete, tr!("Usunięcie gałęzi lub tagu na serwerze", "Delete a branch or tag on the server"), format!("{place} {}", gone.join(" ")), named);
            return;
        }
        let forced = has(args, &["--force", "-f", "--force-with-lease"]);
        let main = |r: &str| is_main(&to(r)) || (r == "HEAD" && branch.as_deref().is_none_or(is_main));
        let over: Vec<String> = refs.iter().filter(|r| (forced || r.starts_with('+')) && main(r)).map(|r| to(r)).collect();
        let every = has(args, &["--all", "--branches"]);
        if !over.is_empty() || (forced && refs.is_empty() && (every || branch.as_deref().is_none_or(is_main))) {
            self.hit(Kind::Delete, tr!("Nadpisanie historii głównej gałęzi na serwerze", "Overwrite the history of the main branch on the server"), format!("{place} {}", if every { "--all".into() } else if over.is_empty() { branch.unwrap_or_default() } else { over.join(" ") }));
        }
        let tags: Vec<String> = refs.iter().map(|r| to(r)).filter(|r| r.starts_with("refs/tags/") || (!r.contains('/') && is_version(r))).map(|r| r.trim_start_matches("refs/tags/").to_string()).collect();
        if !tags.is_empty() || has(args, &["--tags", "--follow-tags"]) {
            let named = named(&tags).filter(|_| refs.iter().all(|r| !r.contains([':', '+']))).map(|_| std::iter::once(Word::Repo(place.clone())).chain(tags.iter().cloned().map(Word::Version)).collect());
            self.hit_named(Kind::Publish, tr!("Wypchnięcie tagu wydania", "Push a release tag"), format!("{place} {}", if tags.is_empty() { "--tags".into() } else { tags.join(" ") }), named);
        }
    }

    /// The repository `gh` works on: its `owner/name`, and whether it is one of the person.
    fn gh_repo(&self, args: &[String], words: &[&str], around: &Around, scope: &Scope) -> (String, bool) {
        // `gh pr comment https://github.com/other/app/pull/5`
        let by_address = words.iter().skip(2).find_map(|w| w.split_once("://")).map(|(_, rest)| rest.splitn(4, '/').take(3).collect::<Vec<_>>().join("/")).filter(|r| r.matches('/').count() == 2);
        let named = by_address
            .or_else(|| value(args, &["-R", "--repo"]).map(String::from))
            .or_else(|| around.env.iter().find(|(n, _)| n == "GH_REPO").map(|(_, v)| v.clone()))
            .or_else(|| scope.vars.one("GH_REPO").map(String::from));
        if let Some(repo) = named {
            let short = repo.split_once("://").map_or(repo.as_str(), |(_, r)| r);
            let full = if short.matches('/').count() >= 2 { short.to_string() } else { format!("github.com/{short}") };
            let own = self.place.owners.contains(&full.rsplit_once('/').map_or("", |(o, _)| o).to_ascii_lowercase());
            return (short.to_string(), own || repo.contains(UNKNOWN));
        }
        let url = Repo::find(scope.cwd.as_deref().unwrap_or(&self.place.root), &self.place.home).and_then(|r| r.remotes(&self.place.home).of("origin")).and_then(|u| u.into_iter().next());
        let own = url.as_ref().is_none_or(|u| self.place.own_repo(u));
        (url.map(|u| without_login(&u)).unwrap_or_default(), own)
    }

    fn gh(&mut self, args: &[String], around: &Around, scope: &Scope) {
        let args = &unbundled(args, "RXfFHqtbnBalmL");
        // gh knows no dry run here, and `--help` may be the text of an option.
        if args.iter().enumerate().any(|(i, a)| a == "--help" && (i == 0 || !args[i - 1].starts_with('-'))) {
            return;
        }
        let words = free(args, &["-R", "--repo", "--hostname", "-X", "--method", "-f", "-F", "--raw-field", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--title", "-b", "--body", "--body-file", "-n", "--notes", "--notes-file", "--target", "--template", "--visibility"]);
        let (group, verb) = (words.first().copied().unwrap_or_default(), words.get(1).copied().unwrap_or_default());
        let what = words.get(2).copied().unwrap_or_default();
        let (repo, own) = self.gh_repo(args, &words, around, scope);
        let all = args.join(" ");
        let releases = any_word(&all, &["release", "releases", "deploy", "publish"]);
        match (group, verb) {
            ("release", "create" | "upload" | "edit") => {
                // Its files are a part of the release, so they stand on the card; a consent covers them when they are of the project.
                let files = &words[3.min(words.len())..];
                let own_files = |list: &[&str]| self.files(list, scope.cwd.as_deref()).is_some_and(|files| files.iter().all(|f| self.place.in_project(f)));
                let notes: Vec<&str> = value(args, &["-F", "--notes-file"]).into_iter().collect();
                let known = ["-R", "--repo", "-t", "--title", "-n", "--notes", "-F", "--notes-file", "--generate-notes", "--verify-tag", "--draft", "-d", "--latest", "--prerelease", "-p", "--clobber"];
                let options: Vec<&str> = args.iter().filter(|a| a.starts_with('-')).map(|a| a.split('=').next().unwrap_or_default()).collect();
                // `--notes -R`: there the option is a text, and what follows it is not its value.
                let texts = args.windows(2).any(|w| ["-R", "--repo", "-t", "--title", "-n", "--notes", "-F", "--notes-file"].contains(&w[0].as_str()) && w[1].starts_with('-'));
                // Of an option written twice gh takes the last one.
                let once = |names: [&str; 2]| options.iter().filter(|o| names.contains(o)).count();
                let told = once(["-R", "--repo"]) == 1 || Repo::find(scope.cwd.as_deref().unwrap_or(&self.place.root), &self.place.home).is_some_and(|r| r.remotes(&self.place.home).only_one());
                let plain = verb != "edit" && told && !texts && self.plain(args, around, scope) && own_files(files) && own_files(&notes) && options.iter().all(|o| known.contains(o)) && once(["-R", "--repo"]) < 2 && once(["-F", "--notes-file"]) < 2
                    && ["GH_REPO", "GH_HOST"].iter().all(|name| std::env::var_os(name).is_none());
                self.hit_named(Kind::Publish, tr!("Wydanie na GitHubie", "A release on GitHub"), format!("{repo} {what} {}", files.join(" ")), plain.then(|| vec![Word::Repo(repo.clone()), Word::Version(what.into())]));
            }
            ("cache" | "run" | "alias" | "extension" | "label", _) => {}
            ("repo", "delete") => self.hit(Kind::Delete, tr!("Usunięcie repozytorium", "Delete a repository"), if what.is_empty() { &repo } else { what }),
            (_, v) if v.starts_with("delete") => self.hit(Kind::Delete, tr!("Usunięcie na GitHubie", "Delete on GitHub"), format!("{repo} {group} {what}")),
            ("repo", "create") if !has(args, &["--private"]) => self.hit(Kind::Publish, tr!("Publiczne repozytorium", "A public repository"), what),
            ("repo", "edit") if value(args, &["--visibility"]) == Some("public") => self.hit(Kind::Publish, tr!("Publiczne repozytorium", "A public repository"), if what.is_empty() { &repo } else { what }),
            ("gist", "create") => self.hit(Kind::Send, tr!("Wysłanie pliku do gist.github.com", "Send a file to gist.github.com"), words[2..].join(" ")),
            ("workflow", "run") if releases => self.hit(Kind::Publish, tr!("Uruchomienie wydania na GitHubie", "Start a release on GitHub"), format!("{repo} {what}")),
            ("api", path) => {
                let writes = has(args, &["-f", "-F", "--raw-field", "--field", "--input"]);
                let method = value(args, &["-X", "--method"]).map(str::to_ascii_uppercase).unwrap_or_else(|| if writes { "POST".into() } else { "GET".into() });
                self.github(path.trim_start_matches("https://api.github.com"), &method, &all);
            }
            (_, "create" | "comment" | "review" | "close" | "reopen" | "edit" | "merge") if !own => self.hit(Kind::Publish, tr!("Wpis w cudzym repozytorium", "Post in a repository of somebody else"), format!("{repo} {group} {what}")),
            _ => {}
        }
    }

    /// A call of the interface of GitHub, by `gh api` or by an address.
    fn github(&mut self, path: &str, method: &str, all: &str) {
        let of = path.trim_start_matches('/').strip_prefix("repos/").map(|r| r.split('/').next().unwrap_or_default().to_ascii_lowercase());
        let foreign = of.is_some_and(|o| !o.contains(['{', UNKNOWN]) && !self.place.owners.contains(&format!("github.com/{o}")));
        let graphql = path.trim_start_matches('/') == "graphql";
        if method == "DELETE" || (graphql && any_word(all, &["mutation"]) && all.contains("delete")) {
            self.hit(Kind::Delete, tr!("Usunięcie na GitHubie", "Delete on GitHub"), path);
        } else if method == "GET" || graphql {
        } else if path.contains("/releases") || (path.contains("dispatches") && any_word(all, &["release", "releases", "deploy", "publish"])) {
            self.hit(Kind::Publish, tr!("Wydanie na GitHubie", "A release on GitHub"), path);
        } else if path.trim_start_matches('/').starts_with("gists") {
            self.hit(Kind::Send, tr!("Wysłanie pliku do gist.github.com", "Send a file to gist.github.com"), path);
        } else if foreign {
            self.hit(Kind::Publish, tr!("Wpis w cudzym repozytorium", "Post in a repository of somebody else"), path);
        }
    }

    /// Packages, containers, pages and stores.
    fn release(&mut self, p: &str, args: &[String], around: &Around, scope: &Scope) {
        if p == "gh" {
            return self.gh(args, around, scope);
        }
        const TAKING: [&str; 21] = ["--registry", "--tag", "--access", "--otp", "--token", "-p", "--manifest-path", "--config", "-c", "--name", "--project-name", "--env", "-e", "--cwd", "--project", "--filter", "-C", "--dir", "--message", "-m", "--index"];
        let tries = matches!(p, "npm" | "pnpm" | "yarn" | "bun" | "cargo" | "uv" | "poetry" | "wrangler" | "semantic-release" | "gradle" | "gradlew" | "docker") && only_tries(args, &["--dry-run"], &TAKING);
        if tries || args.iter().enumerate().any(|(i, a)| a == "--help" && !(i > 0 && TAKING.contains(&args[i - 1].as_str()))) {
            return;
        }
        let words = free(args, &TAKING);
        let first = words.first().copied().unwrap_or_default();
        let here = scope.cwd.as_deref();
        let registry = tr!("Paczka w publicznym rejestrze", "A package in a public registry");
        let page = tr!("Publikacja strony lub usługi", "Publish a page or a service");
        let store = tr!("Wysłanie aplikacji do sklepu", "Send an app to a store");
        match p {
            "npm" | "pnpm" | "yarn" | "bun" | "cargo" | "uv" | "poetry" | "pdm" | "hatch" | "flit" | "vsce" | "ovsx" | "lerna" | "changeset" => {
                let to_local = value(args, &["--registry", "--index", "--publish-url"]).and_then(target::host).is_some_and(|h| target::local(&h));
                let name = value(args, &["-p", "--package"]).map_or_else(|| words.iter().skip_while(|w| **w != "publish").nth(1).map_or_else(|| package(here), |w| w.to_string()), String::from);
                if words.iter().take(3).any(|w| *w == "publish") && !to_local {
                    let known = ["--access", "--tag", "--provenance", "--no-git-checks", "--locked"];
                    let plain = words == ["publish"] && self.plain(args, around, scope) && args.iter().all(|a| !a.starts_with('-') || known.contains(&a.split('=').next().unwrap_or_default()));
                    let named = name.split_once(' ').filter(|_| plain).map(|(name, version)| vec![Word::Exact(name.into()), Word::Version(version.into())]);
                    self.hit_named(Kind::Publish, registry, name, named);
                } else if first == "unpublish" {
                    self.hit(Kind::Delete, tr!("Usunięcie paczki z rejestru", "Delete a package from a registry"), words.get(1).unwrap_or(&""));
                } else if p == "cargo" && first == "release" && has(args, &["--execute", "-x"]) {
                    self.hit(Kind::Publish, registry, name);
                }
            }
            "semantic-release" | "np" => self.hit(Kind::Publish, registry, package(here)),
            "twine" if first == "upload" => self.hit(Kind::Publish, registry, words[1..].join(" ")),
            "gem" if first == "push" => self.hit(Kind::Publish, registry, words[1..].join(" ")),
            "docker" | "podman" => {
                let image = value(args, &["-t", "--tag"]).or(words.last().copied()).unwrap_or_default();
                let to_local = image.split_once('/').is_some_and(|(h, _)| h.contains([':', '.']) && target::local(h.split(':').next().unwrap_or_default()) || h == "localhost");
                if (words.iter().take(3).any(|w| *w == "push") || has(args, &["--push"])) && !to_local {
                    self.hit(Kind::Publish, tr!("Obraz kontenera w rejestrze", "A container image in a registry"), image);
                }
                let gone = tr!("Usunięcie danych kontenerów", "Delete the data of containers");
                if words.windows(2).any(|w| w[0] == "volume" && matches!(w[1], "rm" | "remove" | "prune")) {
                    self.hit(Kind::Delete, gone, words.iter().skip(2).copied().collect::<Vec<_>>().join(" "));
                } else if (words.contains(&"down") && has(args, &["-v", "--volumes"])) || (words.contains(&"prune") && has(args, &["--volumes"])) {
                    self.hit(Kind::Delete, gone, here.and_then(Path::file_name).and_then(|n| n.to_str()).unwrap_or_default());
                }
            }
            "wrangler" | "cf" => {
                let verbs = &words[..words.len().min(3)];
                let name = value(args, &["--project-name", "--name"]).map_or_else(|| words.iter().skip(2).copied().collect::<Vec<_>>().join(" "), String::from);
                let name = if name.is_empty() { package(here) } else { name };
                if matches!(first, "deploy" | "publish") || matches!(verbs, ["pages" | "versions" | "triggers", "deploy" | "publish", ..]) {
                    self.hit(Kind::Publish, page, format!("Cloudflare {name}"));
                } else if verbs.iter().any(|v| matches!(*v, "delete" | "purge" | "destroy")) {
                    self.hit(Kind::Delete, tr!("Usunięcie w chmurze", "Delete in the cloud"), format!("Cloudflare {}", words.join(" ")));
                }
            }
            "vercel" | "netlify" | "firebase" | "fly" | "flyctl" | "surge" | "railway" => {
                let deploys = matches!(first, "deploy" | "promote" | "launch" | "up") || has(args, &["--prod"]) || (matches!(p, "vercel" | "surge") && (first.is_empty() || first.contains(['/', '.'])));
                if deploys {
                    self.hit(Kind::Publish, page, format!("{p} {}", package(here)));
                } else if words.iter().take(2).any(|w| matches!(*w, "rm" | "remove" | "destroy" | "delete" | "teardown") || w.ends_with(":delete")) {
                    self.hit(Kind::Delete, tr!("Usunięcie w chmurze", "Delete in the cloud"), format!("{p} {}", words.join(" ")));
                }
            }
            "fastlane" if any_word(&args.join(" "), &["deliver", "supply", "pilot", "upload", "release", "beta", "deploy", "publish", "testflight", "production", "internal"]) => self.hit(Kind::Publish, store, format!("fastlane {}", words.join(" "))),
            "xcrun" | "altool" | "itmstransporter" if has(args, &["--upload-app", "--upload-package"]) || words.contains(&"iTMSTransporter") => {
                let file = value(args, &["-f", "--file", "--upload-package"]).unwrap_or_default();
                self.hit(Kind::Publish, store, format!("App Store {file}"));
            }
            "eas" if first == "submit" => self.hit(Kind::Publish, store, package(here)),
            "gradlew" | "gradle" | "node" | "python" | "python3" | "bun x" | "tsx" | "deno" => {
                let task = |w: &&&str| {
                    let w = w.to_ascii_lowercase();
                    ["publishbundle", "publishrelease", "publishapk", "play-upload", "play_upload", "testflight"].iter().any(|t| w.contains(t)) || (p.starts_with("gradle") && w.rsplit(':').next().is_some_and(|t| t.starts_with("publish") && !t.contains("local")))
                };
                if !has(args, &["-c", "-e", "--eval", "-p"])
                    && let Some(task) = words.iter().find(task)
                {
                    self.hit(Kind::Publish, store, task);
                }
            }
            _ => {}
        }
    }

    /// Databases, disks, the cloud and money.
    fn services(&mut self, p: &str, args: &[String], around: &Around, scope: &Scope) {
        let words = free(args, &["--profile", "--region", "--project", "-n", "--namespace"]);
        let all = words.join(" ");
        let base = tr!("Usunięcie danych z bazy", "Delete data from a database");
        let cloud = tr!("Usunięcie w chmurze", "Delete in the cloud");
        let any = |list: &[&str]| words.iter().any(|w| list.contains(w));
        match p {
            "dropdb" => self.hit(Kind::Delete, base, words.last().unwrap_or(&"")),
            "psql" | "mysql" | "mariadb" | "sqlite3" | "mongosh" | "duckdb" | "clickhouse-client" | "cockroach" | "wrangler" => {
                // A database in a file of the project is a file of the project.
                let own_file = matches!(p, "sqlite3" | "duckdb") && scope.on == On::Here && words.first().is_some_and(|f| *f == ":memory:" || self.place.folder(f, scope.cwd.as_deref()) == Folder::Own);
                let echoed = if around.piped && around.before.first().is_some_and(|b| matches!(program(b).as_str(), "echo" | "printf")) { around.before.join(" ") } else { String::new() };
                let texts = args.iter().map(String::as_str).chain(around.input).chain([echoed.as_str()]);
                if !own_file && !(p == "wrangler" && has(args, &["--local"])) {
                    for table in texts.filter_map(destroys).collect::<Vec<_>>() {
                        self.hit(Kind::Delete, base, table);
                    }
                }
            }
            "diskutil" if words.first().is_some_and(|w| ["erase", "partition", "deletevolume", "deletecontainer", "secureerase", "zerodisk"].iter().any(|v| w.to_ascii_lowercase().contains(v))) => self.hit(Kind::Delete, tr!("Wymazanie dysku", "Erase a disk"), &all),
            "dd" => {
                if let Some(disk) = args.iter().find_map(|a| a.strip_prefix("of=")).filter(|f| f.starts_with("/dev/") && !matches!(*f, "/dev/null" | "/dev/stdout")) {
                    self.hit(Kind::Delete, tr!("Wymazanie dysku", "Erase a disk"), disk);
                }
            }
            "format-volume" | "clear-disk" | "initialize-disk" => self.hit(Kind::Delete, tr!("Wymazanie dysku", "Erase a disk"), &all),
            "tmutil" if words.first().is_some_and(|w| w.starts_with("delete")) => self.hit(Kind::Delete, tr!("Usunięcie kopii zapasowej", "Delete a backup"), &all),
            "security" if words.first().is_some_and(|w| w.starts_with("delete-")) => self.hit(Kind::Delete, tr!("Usunięcie z pęku kluczy", "Delete from the keychain"), &all),
            "aws" | "gsutil" | "gcloud" | "az" | "kubectl" | "terraform" | "tofu" | "rclone" | "doctl" | "hcloud" | "heroku" | "supabase" => {
                let deletes = words.iter().take(4).any(|w| matches!(*w, "rm" | "rb" | "delete" | "destroy" | "purge" | "deletefile") || w.starts_with("delete-") || w.starts_with("terminate-") || w.ends_with(":destroy") || w.ends_with(":delete"));
                if deletes {
                    self.hit(Kind::Delete, cloud, format!("{p} {all}"));
                }
                let buys = words.iter().any(|w| w.starts_with("purchase-") || matches!(*w, "run-instances" | "create-db-instance" | "register-domain")) || (matches!(p, "gcloud" | "doctl" | "hcloud" | "az") && any(&["instances", "server", "droplet", "vm", "domains"]) && any(&["create", "register"]));
                if buys {
                    self.hit(Kind::Pay, tr!("Zamówienie płatnej usługi", "Order a paid service"), format!("{p} {all}"));
                }
                let away = words.iter().any(|w| w.contains("://") || w.contains(':')) && any(&["cp", "sync", "copy", "mv", "move", "rsync", "upload", "copyto"]);
                let last_is_there = words.last().is_some_and(|w| w.contains(':'));
                if away && last_is_there {
                    self.hit(Kind::Send, tr!("Wysłanie plików na dysk w chmurze", "Send files to a cloud drive"), words.last().unwrap_or(&""));
                }
            }
            "stripe" if any(&["create", "confirm", "capture"]) && any(&["charges", "payment_intents", "payouts", "transfers", "refunds", "subscriptions"]) => self.hit(Kind::Pay, tr!("Obciążenie lub przelew", "A charge or a transfer"), format!("Stripe {}", args.join(" "))),
            _ if p.starts_with("mkfs") || p.starts_with("newfs") => self.hit(Kind::Delete, tr!("Wymazanie dysku", "Erase a disk"), &all),
            _ => {}
        }
        if words.windows(2).any(|w| matches!(w[0], "domain" | "domains") && matches!(w[1], "buy" | "purchase" | "register")) && matches!(p, "vercel" | "netlify" | "gandi" | "namecheap" | "cf" | "wrangler") {
            self.hit(Kind::Pay, tr!("Zakup domeny", "Buy a domain"), &all);
        }
    }

    /// Data that leaves this computer.
    fn send(&mut self, p: &str, args: &[String], around: &Around, scope: &Scope) {
        match p {
            "curl" | "wget" | "http" | "https" | "xh" | "invoke-webrequest" | "invoke-restmethod" | "iwr" | "irm" => self.request(p, args, around, scope),
            "scp" | "rsync" | "sftp" => {
                let words = free(args, &["-e", "-i", "-P", "-o", "-F", "-l", "-c", "-J", "--rsh", "--exclude", "--include", "--filter", "--port", "-b"]);
                let Some(to) = words.last().filter(|_| p == "sftp" || words.len() > 1) else { return };
                // `host:path`, not `./a:b` and not `C:\x`.
                let host = match to.split_once(':') {
                    Some((_, rest)) if to.contains("://") => Some(target::host(&format!("ssh:{rest}")).unwrap_or_else(|| UNKNOWN.into())),
                    Some((host, _)) if !host.contains(['/', '\\']) && (host.len() > 1 || host.contains(UNKNOWN)) => Some(host.rsplit('@').next().unwrap_or_default().to_string()),
                    None if p == "sftp" => Some(to.rsplit('@').next().unwrap_or_default().to_string()),
                    _ => None,
                };
                if let Some(host) = host.filter(|h| !self.place.own_host(h)) {
                    let files = &words[..words.len() - 1];
                    // Without `-r` these are files, not folders with something in them.
                    let plain = p == "scp" && self.sends_from_here(files, scope) && self.plain(args, around, scope) && args.iter().all(|a| !a.starts_with('-') || matches!(a.as_str(), "-q" | "-C" | "-p" | "-B"));
                    let named = plain.then(|| std::iter::once(Word::Address(host.clone())).chain(files.iter().map(|f| Word::Exact(f.to_string()))).collect());
                    self.hit_named(Kind::Send, tr!("Wysłanie plików na inny komputer", "Send files to another computer"), format!("{host}: {}", files.join(" ")), named);
                }
            }
            "nc" | "ncat" | "netcat" | "socat" | "telnet" if (around.piped || around.input.is_some() || p == "socat") && !has(args, &["-l", "-z", "-lk", "-zv"]) => {
                let words = free(args, &["-w", "-p", "-s", "-i"]);
                let host = words.iter().find_map(|w| if p == "socat" { w.split_once(':').filter(|(k, _)| k.to_ascii_lowercase().contains("tcp")).and_then(|(_, r)| r.split(':').next()) } else { Some(*w) });
                if let Some(host) = host.filter(|h| h.contains(['.', UNKNOWN]) && !self.place.own_host(h)) {
                    self.hit(Kind::Send, tr!("Wysłanie danych na inny komputer", "Send data to another computer"), host);
                }
            }
            "mail" | "mailx" | "sendmail" | "mutt" | "msmtp" if args.iter().any(|a| a.contains('@')) => {
                self.hit(Kind::Send, tr!("Wysłanie e-maila", "Send an email"), args.iter().filter(|a| a.contains('@')).cloned().collect::<Vec<_>>().join(", "));
            }
            "ngrok" | "localtunnel" | "lt" | "bore" if !args.is_empty() && !has(args, &["--version", "--help"]) && !matches!(args[0].as_str(), "version" | "config" | "help") => self.hit(Kind::Send, tr!("Otwarcie tego komputera na internet", "Open this computer to the internet"), format!("{p} {}", args.join(" "))),
            "cloudflared" if args.iter().any(|a| a == "tunnel") && !args.iter().any(|a| matches!(a.as_str(), "list" | "info" | "delete" | "login")) => self.hit(Kind::Send, tr!("Otwarcie tego komputera na internet", "Open this computer to the internet"), format!("{p} {}", args.join(" "))),
            _ => {}
        }
    }

    fn request(&mut self, p: &str, args: &[String], around: &Around, scope: &Scope) {
        const LONG: [&str; 24] = [
            "--header", "--request", "--user", "--output", "--upload-file", "--json", "--max-time", "--connect-timeout", "--retry", "--cookie", "--cookie-jar", "--user-agent", "--referer", "--proxy",
            "--write-out", "--config", "--retry-delay", "--retry-max-time", "--cacert", "--cert", "--key", "--resolve", "--output-document", "--auth",
        ];
        // Here `--json` and `--form` are flags: the word after them is the address.
        const HTTPIE: [&str; 20] = [
            "--output", "--print", "--style", "--pretty", "--format-options", "--session", "--session-read-only", "--auth", "--auth-type", "--bearer", "--proxy", "--max-redirects", "--timeout", "--verify", "--ssl", "--cert",
            "--cert-key", "--boundary", "--response-charset", "--response-mime",
        ];
        let (curl, httpie) = (p == "curl", matches!(p, "http" | "https" | "xh"));
        let long: &[&str] = if httpie { &HTTPIE } else { &LONG };
        // The short options with a value.
        let taking = match p {
            "curl" => "AbCcDdEeFHKmoPQrTtUuwXxYyz",
            "wget" => "aBeiOoPQtTUwADIlRX",
            _ if httpie => "aopsPA",
            _ => "",
        };
        let args = &if taking.is_empty() { args.to_vec() } else { unbundled(args, taking) };
        let body_option = |a: &str| {
            let low = a.to_ascii_lowercase();
            (curl && (matches!(a, "-d" | "-F" | "-T") || ["--data", "--form", "--json", "--upload-file", "--url-query"].iter().any(|o| a.starts_with(o))))
                || (p == "wget" && (a.starts_with("--post-") || a.starts_with("--body-")))
                || (httpie && (a == "--raw" || a.starts_with("--raw=")))
                || (taking.is_empty() && ["-body", "-infile", "-form"].contains(&low.as_str()))
        };
        let (mut urls, mut body, mut sent, mut by, mut method, mut i) = (Vec::new(), false, Vec::new(), Vec::new(), String::new(), 0);
        while let Some(a) = args.get(i) {
            i += 1;
            let next = args.get(i).cloned().unwrap_or_default();
            if body_option(a) {
                body = true;
                by.push(a);
                let glued = a.split_once('=').filter(|_| a.starts_with("--")).map(|(_, v)| v.to_string());
                i += usize::from(glued.is_none());
                sent.push(glued.unwrap_or(next));
            } else if (curl && a == "-X") || matches!(a.as_str(), "--request" | "--method") || (taking.is_empty() && a.eq_ignore_ascii_case("-method")) {
                method = next.to_ascii_uppercase();
                i += 1;
            } else if let Some(m) = a.strip_prefix("--request=").or_else(|| a.strip_prefix("--method=")) {
                method = m.to_ascii_uppercase();
            } else if a == "--url" || (taking.is_empty() && a.eq_ignore_ascii_case("-uri")) {
                urls.push(next);
                i += 1;
            } else if let Some(url) = a.strip_prefix("--url=") {
                urls.push(url.to_string());
            } else if long.contains(&a.as_str()) || (a.len() == 2 && a.starts_with('-') && taking.contains(&a[1..])) {
                i += 1;
            } else if !a.starts_with('-') {
                if httpie && a.len() < 8 && a.chars().all(|c| c.is_ascii_uppercase()) {
                    method = a.clone();
                } else if httpie && !urls.is_empty() {
                    body |= a.contains(['=', '@']);
                } else {
                    urls.push(a.clone());
                }
            }
        }
        // HTTPie sends what the pipe gives it.
        body |= httpie && (around.piped || around.input.is_some()) && !has(args, &["--ignore-stdin", "-I"]);
        if method.is_empty() && body {
            let uploads = curl && args.iter().any(|a| a == "-T" || a.starts_with("--upload-file"));
            method = if uploads { "PUT" } else { "POST" }.into();
        }
        // Every part of the body is a whole file: `-T file`, `-d @file`, `-F name=@file`. No header, no text beside them.
        let known = ["-T", "-d", "-F", "--upload-file", "--data", "--data-binary", "--form", "-X", "--request", "-s", "-S", "-f", "-v", "--silent", "--show-error", "--fail", "--fail-with-body"];
        let whole = |(part, option): (&String, &String)| match option.split('=').next().unwrap_or_default() {
            "-T" | "--upload-file" => Some(part.clone()),
            // The name of the field goes out too, so it may not hide a text.
            "-F" | "--form" => part.split_once('=').filter(|(name, _)| name.len() <= 32 && is_name(name)).and_then(|(_, f)| f.strip_prefix('@')).map(String::from),
            _ => part.strip_prefix('@').map(String::from),
        };
        let files: Option<Vec<String>> = sent.iter().zip(by).map(whole).collect();
        let files = files.filter(|f| curl && urls.len() == 1 && self.plain(args, around, scope) && self.sends_from_here(&f.iter().map(String::as_str).collect::<Vec<_>>(), scope) && args.iter().all(|a| !a.starts_with('-') || known.contains(&a.split('=').next().unwrap_or_default())));
        let sent = sent.join(" ");
        let writes = body || matches!(method.as_str(), "POST" | "PUT" | "PATCH");
        // A secret in the address or in a header leaves like a body does.
        let gives = around.raw.match_indices("$(").any(|(at, _)| gives_out(&around.raw[at + 2..]));
        let carries = writes || gives || (secret(&around.raw) && (around.raw.contains(['$', '@']) || args.iter().any(|a| a.contains('@'))));
        for url in urls {
            let Some(host) = target::host(&url) else {
                if writes || method == "DELETE" || (carries && !url.contains(UNKNOWN)) {
                    self.hit(Kind::Send, tr!("Wysłanie danych na nieznany adres", "Send data to an unknown address"), &url);
                }
                continue;
            };
            let is = |list: &[&str]| list.iter().any(|k| host == *k || host.ends_with(&format!(".{k}")));
            let shown = without_login(url.split(['?', '#']).next().unwrap_or_default());
            let known = SERVICES.contains(&host.as_str()) || (!writes && is(&READ) && !is(&OF_ANYBODY));
            if is(&PAYING) && writes {
                self.hit(Kind::Pay, tr!("Obciążenie lub przelew", "A charge or a transfer"), shown);
            } else if host == "androidpublisher.googleapis.com" && writes {
                self.hit(Kind::Publish, tr!("Wysłanie aplikacji do sklepu", "Send an app to a store"), shown);
            } else if matches!(host.as_str(), "api.github.com" | "uploads.github.com") {
                let path = shown.split_once("://").map_or(shown.as_str(), |(_, rest)| rest).split_once('/').map_or("", |(_, path)| path);
                let method = if method.is_empty() { if writes { "POST" } else { "GET" } } else { method.as_str() };
                self.github(path, method, &args.join(" "));
            } else if method == "DELETE" && !target::local(&host) {
                self.hit(Kind::Delete, tr!("Trwałe usunięcie na serwerze", "Delete for good on a server"), shown);
            } else if host == "api.cloudflare.com" && writes && (shown.contains("/deployments") || shown.contains("/workers/scripts")) {
                self.hit(Kind::Publish, tr!("Publikacja strony lub usługi", "Publish a page or a service"), shown);
            } else if matches!(host.as_str(), "registry.npmjs.org" | "crates.io" | "upload.pypi.org" | "rubygems.org") && writes && !shown.contains("/-/npm/v1/security/") {
                self.hit(Kind::Publish, tr!("Paczka w publicznym rejestrze", "A package in a public registry"), shown);
            } else if carries && !known && (is(&READ) || !self.place.own_host(&host)) {
                let file = sent.split_whitespace().find_map(|w| w.split_once('@').map(|(_, f)| f)).unwrap_or(if args.iter().any(|a| a == "-T" || a == "--upload-file") { &sent } else { "" });
                // A question behind the address, or a name in it, does not stand on the card. Without `https` curl sends it
                // open for everybody on the way.
                let named = files.as_ref().filter(|_| shown == url && url.starts_with("https://") && !shown.contains(['*', '[', '{'])).map(|files| std::iter::once(Word::Address(shown.clone())).chain(files.iter().cloned().map(Word::Exact)).collect());
                let file = files.as_ref().map_or_else(|| file.to_string(), |files| files.join(" "));
                self.hit_named(Kind::Send, tr!("Wysłanie danych na obcy adres", "Send data to a foreign address"), format!("{shown} {file}"), named);
            }
        }
    }
}

fn is_name(text: &str) -> bool {
    !text.is_empty() && !text.starts_with(|c: char| c.is_ascii_digit()) && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// An address without a name and password in it, for people to read.
fn without_login(url: &str) -> String {
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let end = rest.find('/').unwrap_or(rest.len());
            let host = rest[..end].rsplit('@').next().unwrap_or_default();
            format!("{scheme}://{host}{}", &rest[end..])
        }
        None => url.into(),
    }
}

/// The files a command prints for the next one in the pipe, as far as its words tell.
fn given(before: &[String]) -> Vec<String> {
    let unknown = || vec![UNKNOWN.to_string()];
    let Some((first, args)) = before.split_first() else { return unknown() };
    match program(first).as_str() {
        "find" | "gfind" => {
            let starts: Vec<String> = args.iter().skip_while(|a| matches!(a.as_str(), "-H" | "-L" | "-P" | "-E" | "-x")).take_while(|a| !a.starts_with(['-', '(', '!'])).map(|a| format!("{}/x", a.trim_end_matches('/'))).collect();
            if starts.is_empty() { vec!["./x".into()] } else { starts }
        }
        "ls" | "echo" | "printf" | "get-childitem" | "gci" | "dir" => {
            let words: Vec<String> = free(args, &["-Filter", "-Include", "-Exclude", "-Path"]).iter().map(|w| w.to_string()).collect();
            if words.is_empty() { unknown() } else { words }
        }
        "git" if args.first().is_some_and(|a| a == "ls-files") => vec!["./x".into()],
        _ => unknown(),
    }
}

/// Tools of other programs, by their names: what they do is not to be seen from here.
fn mcp(tool: &str, input: &Value) -> Option<Hit> {
    let (server, name) = tool.strip_prefix("mcp__")?.split_once("__")?;
    // Tools of Desk ask by themselves, and documents there keep their history.
    if matches!(server, "desk" | "claude-artifacts" | "claude_ai_Claude_Docs") {
        return None;
    }
    let words = parts(name);
    let is = |list: &[&str]| words.iter().any(|w| list.contains(&w.as_str()));
    let looks = words.first().is_some_and(|w| ["get", "list", "read", "search", "find", "query", "view", "describe", "fetch", "download", "count", "check", "preview", "validate", "estimate", "wait", "watch"].contains(&w.as_str()));
    let typing = is(&["send", "press", "type"]) && is(&["key", "keys", "keystroke", "keystrokes", "input"]);
    if looks || (typing && !is(&["delete", "purge", "destroy", "publish", "payment", "pay"])) {
        return None;
    }
    let (kind, what) = if is(&["checkout", "payment", "payments", "purchase", "buy", "refund", "charge", "payout", "pay"]) {
        (Kind::Pay, tr!("Płatność przez narzędzie", "Payment through a tool"))
    } else if is(&["delete", "trash", "purge", "destroy"]) {
        (Kind::Delete, tr!("Trwałe usunięcie przez narzędzie", "Delete for good through a tool"))
    } else if is(&["publish"]) {
        (Kind::Publish, tr!("Publikacja przez narzędzie", "Publish through a tool"))
    } else if is(&["send", "reply", "forward", "submit"]) || (is(&["create", "add", "post"]) && is(&["comment", "message", "announcement", "post", "tweet"])) {
        (Kind::Publish, tr!("Wiadomość do ludzi", "Message to people"))
    } else {
        return None;
    };
    let to = ["to", "recipient", "recipients", "channel", "channel_id", "url", "name", "title", "id"].iter().find_map(|k| match &input[*k] {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Array(list) if !list.is_empty() => Some(list.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    });
    let target: String = [Some(format!("{} {name}", server.replace('_', " "))), to].into_iter().flatten().collect::<Vec<_>>().join(", ").chars().take(200).collect();
    Some(Hit { kind, what: what.into(), target, named: Vec::new() })
}

#[cfg(all(test, unix))]
#[path = "rules_tests.rs"]
mod tests;
