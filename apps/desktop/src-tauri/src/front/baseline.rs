//! Baseline hashing and safety brake validation for frontend screen-checking start commands.
//! Moved from the removed `proof` module without changing consent or safety-brake behavior.

use crate::brake;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{File, canonicalize};
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// Captures check-relevant digests of all script/config files that define or are invoked by `command`.
pub fn capture_baseline(root: &Path, run_dir: &Path, command: &str, source: &str) -> BTreeMap<String, String> {
    let root_canon = canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let run_canon = canonicalize(run_dir).unwrap_or_else(|_| run_dir.to_path_buf());
    capture_digests_with_reader(
        &root_canon,
        &run_canon,
        command,
        source,
        |path, invoked| read_disk_file_for_digest(path, command, invoked),
        |path| path.is_file(),
    )
}

enum ReadOutcome {
    Digest(String),
    Unverifiable(&'static str),
}

fn read_disk_file_for_digest(
    path: &Path,
    command: &str,
    invoked_scripts: Option<&BTreeSet<String>>,
) -> ReadOutcome {
    let Ok(resolved) = canonicalize(path) else {
        return ReadOutcome::Unverifiable("missing");
    };
    let mut opts = File::options();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let Ok(mut file) = opts.open(&resolved) else {
        return ReadOutcome::Unverifiable("unreadable");
    };
    let Ok(meta) = file.metadata() else {
        return ReadOutcome::Unverifiable("unreadable");
    };
    if !meta.is_file() {
        return ReadOutcome::Unverifiable("not-file");
    }
    let file_name = resolved.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if meta.len() <= MAX_FILE_BYTES {
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        if (&mut file).take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).is_err() {
            return ReadOutcome::Unverifiable("unreadable");
        }
        return ReadOutcome::Digest(digest_check_bytes(file_name, &bytes, command, invoked_scripts));
    }
    let mut hash = Sha256::new();
    if std::io::copy(&mut file, &mut hash).is_err() {
        return ReadOutcome::Unverifiable("unreadable");
    }
    ReadOutcome::Digest(format!("{:x}", hash.finalize()))
}

fn digest_check_bytes(
    file_name: &str,
    bytes: &[u8],
    command: &str,
    invoked_scripts: Option<&BTreeSet<String>>,
) -> String {
    if file_name == "package.json"
        && bytes.len() as u64 <= MAX_FILE_BYTES
        && let Ok(val) = serde_json::from_slice::<serde_json::Value>(bytes)
    {
        let extracted = extract_package_json_check_parts(&val, command, invoked_scripts);
        if let Ok(encoded) = serde_json::to_vec(&extracted) {
            return format!("{:x}", Sha256::digest(&encoded));
        }
    }
    // Normalize CRLF -> LF on UTF-8 text scripts/configs so Windows checkouts match git LF blobs.
    if let Ok(text) = std::str::from_utf8(bytes)
        && text.contains("\r\n")
    {
        let normalized = text.replace("\r\n", "\n");
        return format!("{:x}", Sha256::digest(normalized.as_bytes()));
    }
    format!("{:x}", Sha256::digest(bytes))
}

fn primary_package_script_name(command: &str) -> Option<String> {
    let words = shell_words::split(command).ok()?;
    let (prog, args) = words.split_first()?;
    let stem = Path::new(prog).file_stem().and_then(|s| s.to_str()).unwrap_or(prog);
    if !matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
        return None;
    }
    match args {
        [run, name, ..] if matches!(run.as_str(), "run" | "run-script") => Some(name.clone()),
        [name, ..] if !name.starts_with('-') => Some(name.clone()),
        _ => None,
    }
}

fn extract_package_json_check_parts(
    val: &serde_json::Value,
    command: &str,
    invoked_scripts: Option<&BTreeSet<String>>,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Some(scripts) = val.get("scripts").and_then(|s| s.as_object()) else {
        return out;
    };
    let mut queue: Vec<String> = Vec::new();
    if let Some(names) = invoked_scripts.filter(|s| !s.is_empty()) {
        queue.extend(names.iter().cloned());
    } else if let Some(primary) = primary_package_script_name(command) {
        queue.push(primary);
    } else {
        for name in scripts.keys() {
            queue.push(name.clone());
        }
    }
    let mut visited = BTreeSet::new();
    while let Some(name) = queue.pop() {
        for candidate in [format!("pre{name}"), name.clone(), format!("post{name}")] {
            if !visited.insert(candidate.clone()) {
                continue;
            }
            if let Some(body) = scripts.get(&candidate).and_then(|v| v.as_str()) {
                out.insert(candidate, body.to_string());
                let separated = separate_operators(body);
                if let Ok(words) = shell_words::split(&separated) {
                    for clause in words.split(|t| matches!(t.as_str(), "&&" | "||" | ";" | "|" | "&")) {
                        if let Some((prog, args)) = clause.split_first() {
                            let stem = Path::new(prog).file_stem().and_then(|s| s.to_str()).unwrap_or(prog);
                            if matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
                                let sub = match args {
                                    [run, n, ..] if matches!(run.as_str(), "run" | "run-script") => Some(n.as_str()),
                                    [n, ..] if !n.starts_with('-') => Some(n.as_str()),
                                    _ => None,
                                };
                                if let Some(sub_name) = sub {
                                    queue.push(sub_name.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

fn capture_digests_with_reader(
    root: &Path,
    run_dir: &Path,
    command: &str,
    source: &str,
    read_digest: impl Fn(&Path, Option<&BTreeSet<String>>) -> ReadOutcome,
    is_file: impl Fn(&Path) -> bool,
) -> BTreeMap<String, String> {
    let mut files = BTreeSet::new();
    let mut js_dirs = BTreeSet::new();
    js_dirs.insert(run_dir.to_path_buf());

    if source == "package.json" {
        let candidate = run_dir.join(source);
        if is_file(&candidate) {
            files.insert(candidate);
        } else if is_file(&root.join(source)) {
            files.insert(root.join(source));
        }
    }

    let mut seen_scripts = BTreeSet::new();
    let mut clauses = Vec::new();
    discover_command_files_disk(
        command,
        run_dir,
        &mut files,
        &mut seen_scripts,
        &mut clauses,
        &mut js_dirs,
    );

    let mut pkg_scripts: HashMap<PathBuf, BTreeSet<String>> = HashMap::new();
    for (pkg_path, script_name) in &seen_scripts {
        pkg_scripts
            .entry(pkg_path.clone())
            .or_default()
            .insert(script_name.clone());
    }

    let mut out = BTreeMap::new();
    for path in files {
        let rel = path
            .strip_prefix(root)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| path.to_string_lossy().replace('\\', "/"));
        let invoked = pkg_scripts.get(&path);
        let val = match read_digest(&path, invoked) {
            ReadOutcome::Digest(d) => d,
            ReadOutcome::Unverifiable(tag) => tag.to_string(),
        };
        out.insert(rel, val);
    }
    out
}

fn extract_pm_script_name(args: &[String]) -> (bool, Option<&str>) {
    let has_recursive = args
        .iter()
        .any(|a| matches!(a.as_str(), "-r" | "--recursive" | "--workspaces"));
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if matches!(a, "--filter" | "-F" | "--dir" | "-C" | "--workspace" | "-w") {
            i += 2;
            continue;
        }
        if a.starts_with('-') {
            i += 1;
            continue;
        }
        if matches!(a, "run" | "run-script") {
            for next in &args[i + 1..] {
                if !next.starts_with('-') {
                    return (has_recursive, Some(next.as_str()));
                }
            }
            return (has_recursive, None);
        }
        if matches!(a, "exec" | "dlx" | "install" | "add" | "remove" | "ci") {
            return (has_recursive, None);
        }
        return (has_recursive, Some(a));
    }
    (has_recursive, None)
}

fn discover_command_files_disk(
    command: &str,
    cwd: &Path,
    files: &mut BTreeSet<PathBuf>,
    seen_scripts: &mut BTreeSet<(PathBuf, String)>,
    clauses_out: &mut Vec<(String, String)>,
    js_dirs: &mut BTreeSet<PathBuf>,
) {
    let separated = separate_operators(command);
    let Ok(words) = shell_words::split(&separated) else { return };
    let mut cur = cwd.to_path_buf();
    for clause in words.split(|t| matches!(t.as_str(), "&&" | "||" | ";" | "|" | "&")) {
        let Some((program, args)) = clause.split_first() else { continue };
        if program == "cd" && args.len() == 1 {
            let next = cur.join(&args[0]);
            cur = canonicalize(&next).unwrap_or(next);
            continue;
        }
        if !program.starts_with('-') && (program.contains('/') || (cfg!(windows) && program.contains('\\'))) {
            let p = cur.join(program);
            files.insert(canonicalize(&p).unwrap_or(p));
        }
        let stem = Path::new(program).file_stem().and_then(|s| s.to_str()).unwrap_or(program);
        let interp = matches!(stem, "sh" | "bash" | "zsh" | "node" | "tsx" | "python" | "python3" | "ruby");
        if interp && let Some(script) = args.first().filter(|a| !a.starts_with('-')) {
            let p = cur.join(script);
            files.insert(canonicalize(&p).unwrap_or(p));
        }
        for arg in args {
            if !arg.starts_with('-') && (arg.contains(".config.") || arg.ends_with(".mjs") || arg.ends_with(".sh")) {
                let p = cur.join(arg);
                if p.exists() {
                    files.insert(canonicalize(&p).unwrap_or(p));
                }
            }
        }
        let mut expanded_pkg_script = false;
        if matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
            let (has_recursive, script_name) = extract_pm_script_name(args);
            if let Some(name) = script_name {
                if has_recursive {
                    for sub_pkg in find_subpackage_jsons(&cur) {
                        let sub_dir = sub_pkg.parent().unwrap_or(&cur);
                        if let Ok(text) = std::fs::read_to_string(&sub_pkg)
                            && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
                        {
                            if val["scripts"].get(name).is_some() {
                                files.insert(sub_pkg.clone());
                                js_dirs.insert(canonicalize(sub_dir).unwrap_or_else(|_| sub_dir.to_path_buf()));
                                expanded_pkg_script = true;
                            }
                            for sname in [format!("pre{name}"), name.to_string(), format!("post{name}")] {
                                if let Some(cmd) = val["scripts"][&sname].as_str()
                                    && seen_scripts.insert((sub_pkg.clone(), sname))
                                {
                                    discover_command_files_disk(
                                        cmd,
                                        sub_dir,
                                        files,
                                        seen_scripts,
                                        clauses_out,
                                        js_dirs,
                                    );
                                }
                            }
                        }
                    }
                    if !expanded_pkg_script {
                        clauses_out.push((cur.display().to_string(), clause.join(" ")));
                    }
                    continue;
                }
                for ancestor in cur.ancestors() {
                    let pkg = ancestor.join("package.json");
                    if pkg.is_file() {
                        let pkg_canon = canonicalize(&pkg).unwrap_or(pkg);
                        files.insert(pkg_canon.clone());
                        js_dirs.insert(canonicalize(ancestor).unwrap_or_else(|_| ancestor.to_path_buf()));
                        if let Ok(text) = std::fs::read_to_string(&pkg_canon)
                            && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
                        {
                            if val["scripts"].get(name).and_then(|v| v.as_str()).is_some() {
                                expanded_pkg_script = true;
                            }
                            for sname in [format!("pre{name}"), name.to_string(), format!("post{name}")] {
                                if let Some(cmd) = val["scripts"][&sname].as_str()
                                    && seen_scripts.insert((pkg_canon.clone(), sname))
                                {
                                    discover_command_files_disk(
                                        cmd,
                                        ancestor,
                                        files,
                                        seen_scripts,
                                        clauses_out,
                                        js_dirs,
                                    );
                                }
                            }
                        }
                        break;
                    }
                }
            }
        }
        if !expanded_pkg_script {
            clauses_out.push((cur.display().to_string(), clause.join(" ")));
        }
    }
}

fn find_subpackage_jsons(root: &Path) -> Vec<PathBuf> {
    fn walk(base: &Path, dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        if depth > 3 || out.len() >= 64 {
            return;
        }
        if dir != base && dir.join("package.json").is_file() {
            let p = dir.join("package.json");
            out.push(canonicalize(&p).unwrap_or(p));
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| {
                e.file_type().is_ok_and(|t| t.is_dir())
                    && e.file_name().to_str().is_some_and(|n| {
                        !n.starts_with('.')
                            && !matches!(n, "node_modules" | "target" | "dist" | "build" | "vendor" | "__pycache__")
                    })
            })
            .map(|e| e.path())
            .collect();
        dirs.sort();
        for sub in dirs {
            walk(base, &sub, depth + 1, out);
        }
    }
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    out
}

fn separate_operators(command: &str) -> String {
    let mut out = String::with_capacity(command.len());
    let mut chars = command.chars().peekable();
    let mut quote = None;
    while let Some(c) = chars.next() {
        match c {
            '\\' if quote != Some('\'') => {
                out.push(c);
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            }
            '\'' | '"' if quote.is_none() || quote == Some(c) => {
                quote = if quote.is_none() { Some(c) } else { None };
                out.push(c);
            }
            ';' | '\n' | '&' | '|' if quote.is_none() => {
                out.push(' ');
                out.push(if c == '\n' { ';' } else { c });
                if matches!(c, '&' | '|') && chars.peek() == Some(&c) {
                    out.push(chars.next().unwrap());
                }
                out.push(' ');
            }
            _ => out.push(c),
        }
    }
    out
}

/// Builds a `brake::target::Place` for validating a front start command with the exact same
/// safety brake rules that govern agent commands.
pub fn brake_place(project_root: &Path, run_dir: &Path, support_dir: &Path) -> brake::target::Place {
    let home = crate::env::home();
    let repo = brake::target::Repo::find(run_dir, &home);
    let owners = repo.as_ref().map(|r| r.remotes(&home).owners()).unwrap_or_default();
    let hosts: Vec<String> = owners
        .iter()
        .filter_map(|o| o.split('/').next().map(String::from))
        .collect();
    brake::target::Place {
        cwd: run_dir.to_path_buf(),
        root: project_root.to_path_buf(),
        home,
        owners,
        hosts,
        guarded: vec![crate::env::runtime_dir(support_dir).join("brake")],
        temporary: brake::target::temporary(),
        trash: brake::target::Trash::here(),
        project_rules: Vec::new(),
    }
}

/// Checks `command` against the safety brake. Returns a plain human-readable explanation if blocked.
pub fn check_brake(command: &str, place: &brake::target::Place) -> Option<String> {
    match brake::check("Bash", &json!({ "command": command }), place) {
        None => None,
        Some(brake::Stop::Ask(hits)) => {
            let lines: Vec<String> = hits.iter().map(brake::Hit::line).collect();
            let what = lines.join("; ");
            Some(tr!(
                format!(
                    "Hamulec zatrzymał to sprawdzenie ({what}). Sprawdzenia działają w tle bez pytań o zgodę — usuń ten krok ze skryptu albo uruchom polecenie ręcznie w terminalu."
                ),
                format!(
                    "The safety brake stopped this check ({what}). Checks run in the background without approval prompts — remove this step from the script or run the command yourself in a terminal."
                )
            ))
        }
        Some(brake::Stop::Refuse(reason)) => Some(human_refusal_message(&reason)),
    }
}

fn human_refusal_message(reason: &str) -> String {
    if reason.contains("outside the project, or the whole project") {
        tr!(
            "Hamulec zatrzymał to sprawdzenie, bo polecenie usuwa pliki poza projektem albo cały folder projektu. Zmień skrypt tak, by czyścił tylko pliki robocze wewnątrz projektu.",
            "The safety brake stopped this check because the command deletes files outside the project or the whole project folder. Update the script to clean only build files inside the project."
        )
        .into()
    } else if reason.contains("deletes a whole folder, and the command does not show which one") {
        tr!(
            "Hamulec zatrzymał to sprawdzenie, bo polecenie usuwa folder o nieznanej ścieżce. Zapisz w skrypcie dokładną ścieżkę wewnątrz projektu.",
            "The safety brake stopped this check because the command deletes a folder whose path is unknown. Write out the exact path inside the project in the script."
        )
        .into()
    } else if reason.contains("belong to Desk") {
        tr!(
            "Hamulec zatrzymał to sprawdzenie, bo polecenie dotyka wewnętrznych plików Deska. Usuń odwołanie do katalogu Deska ze skryptu.",
            "The safety brake stopped this check because the command touches Desk's internal files. Remove references to Desk's runtime folder from the script."
        )
        .into()
    } else {
        tr!(
            "Hamulec zatrzymał to sprawdzenie, bo polecenie powłoki jest zbyt złożone lub niejednoznaczne, by bezpiecznie je sprawdzić. Uprość skrypt albo uruchom polecenie ręcznie w terminalu.",
            "The safety brake stopped this check because the shell command is too complex or ambiguous to verify safely. Simplify the script or run the command yourself in a terminal."
        )
        .into()
    }
}
