//! ⌘S: a project's recent Claude Code conversations, to pick one up again
//! (`claude --resume <id>`), e.g. after its tile was closed or desk lost it.
//! They are the `*.jsonl` transcripts in `~/.claude/projects/<folder>/`, where
//! `<folder>` is the project's path with every other character a dash. Only
//! conversations someone typed in are listed (no `claude -p` or SDK runs),
//! newest first, with the title Claude Code gave them and the first message.
//! Conversations saved under a name (a named tile) are listed however old.

use serde::Serialize;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub mod history;
mod storage;
use storage::Directory;

/// What Desk adds to a message for the agent (project memory, a mode) stands between these, before the person's own words.
pub(crate) const NOTE_START: &str = "<desk-note>";
pub(crate) const NOTE_END: &str = "</desk-note>";

/// A message without what Desk added to it.
pub(crate) fn without_note(text: &str) -> &str {
    let text = text.trim();
    match text.strip_prefix(NOTE_START).and_then(|rest| rest.split_once(NOTE_END)) {
        Some((_, own)) => own.trim_start(),
        None => text,
    }
}

/// What the person typed. None for commands, their output and reminders, which come as <tags>.
fn typed(text: &str) -> Option<&str> {
    let text = without_note(text);
    let skip = text.is_empty() || text.starts_with('<') || text.starts_with("[Request interrupted by user");
    (!skip).then_some(text)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    /// The title from `/rename`, else the one Claude Code gave it.
    pub title: Option<String>,
    /// The first message typed in it, on one line.
    pub prompt: String,
    pub branch: Option<String>,
    /// Last written, Unix milliseconds.
    pub modified_ms: u64,
}

/// Lines read for the first message (hooks and attachments come before it).
const HEAD_LINES: usize = 400;
/// The end of a transcript read for its newest title.
const TAIL_BYTES: u64 = 256 * 1024;
const PROMPT_CHARS: usize = 200;

/// Where Claude Code keeps the transcripts of conversations held in `cwd`.
pub fn folder(claude_projects_dir: &Path, cwd: &Path) -> PathBuf {
    let name: String = cwd
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    claude_projects_dir.join(name)
}

/// The `limit` newest conversations held in `cwd`, and the ones in `keep`
/// (saved under a name) however old.
pub fn recent(
    claude_projects_dir: &Path,
    cwd: &Path,
    limit: usize,
    keep: &[String],
) -> Vec<Conversation> {
    // The existing read-only picker accepts a user-relocated ~/.claude. The
    // account switch below deliberately does not follow directory symlinks.
    let scan = || {
        let path = folder(claude_projects_dir, cwd).canonicalize()?;
        recent_in(&Directory::open(&path)?, cwd, limit, keep)
    };
    scan().unwrap_or_default()
}

fn newest_first(dir: &Directory) -> io::Result<Vec<(u64, String)>> {
    let mut files = dir.candidates()?;
    files.sort_unstable_by(|a, b| b.cmp(a));
    Ok(files)
}

fn recent_in(
    dir: &Directory,
    cwd: &Path,
    limit: usize,
    keep: &[String],
) -> io::Result<Vec<Conversation>> {
    let mut found = Vec::new();
    let mut newest = 0;
    for (modified_ms, id) in newest_first(dir)? {
        let wanted = keep.contains(&id);
        if newest >= limit && !wanted {
            continue;
        }
        // The picker is best-effort and lists only conversations with a typed prompt.
        let Some(mut file) = open_transcript(dir, &id).ok().flatten() else {
            continue;
        };
        let Some((prompt, branch)) = first_prompt(&mut file, cwd) else {
            continue;
        };
        newest += usize::from(!wanted);
        found.push(Conversation {
            title: title(&mut file),
            id,
            prompt,
            branch,
            modified_ms,
        });
    }
    Ok(found)
}

/// Prepare a snapshot of one source transcript, not the account's settings,
/// authentication state, or other project files.
pub(crate) fn prepare_transfer(
    from: &Path,
    to: &Path,
    cwd: &Path,
    resume: Option<&str>,
) -> io::Result<Option<String>> {
    if resume.is_some_and(|id| !is_session_id(id)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected a Claude session UUID",
        ));
    }
    let missing_requested = || {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "the requested Claude transcript is missing or does not match the project and session",
        )
    };
    let source = match Directory::project(from, cwd, false) {
        Ok(source) => source,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return if resume.is_some() {
                Err(missing_requested())
            } else {
                Ok(None)
            };
        }
        Err(e) => return Err(e),
    };
    let (id, mut file) = match resume {
        Some(id) => {
            // A known conversation must never be replaced with a different one.
            let file = transferable(&source, cwd, id)?.ok_or_else(missing_requested)?;
            (id.to_owned(), file)
        }
        None => {
            let Some(chosen) = latest_transferable(&source, cwd)? else {
                return Ok(None);
            };
            chosen
        }
    };
    let target = Directory::project(to, cwd, true)?;
    let name = format!("{id}.jsonl");
    match target.copy_new(&name, &mut file) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            // The chosen account may have newer messages under the same id.
            // Keep them, but never start Claude with an unsafe or foreign file.
            let mut there = transferable(&target, cwd, &id)?.ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidData, "existing transcript is not for this project")
            })?;
            // What an earlier switch left behind: all of it is in the source too, which went on since.
            if goes_on(&mut file, &mut there)? {
                drop(there);
                target.replace(&name, &mut file)?;
            }
        }
        Err(e) => return Err(e),
    }
    Ok(Some(id))
}

/// Whether `longer` holds all of `shorter` and more after it.
fn goes_on(longer: &mut File, shorter: &mut File) -> io::Result<bool> {
    let short = shorter.metadata()?.len();
    if longer.metadata()?.len() <= short {
        return Ok(false);
    }
    longer.seek(SeekFrom::Start(0))?;
    shorter.seek(SeekFrom::Start(0))?;
    let (mut a, mut b) = ([0; 8192], [0; 8192]);
    let mut left = short;
    while left > 0 {
        let take = left.min(a.len() as u64) as usize;
        longer.read_exact(&mut a[..take])?;
        shorter.read_exact(&mut b[..take])?;
        if a[..take] != b[..take] {
            return Ok(false);
        }
        left -= take as u64;
    }
    Ok(true)
}

fn latest_transferable(dir: &Directory, cwd: &Path) -> io::Result<Option<(String, File)>> {
    for (_, id) in newest_first(dir)? {
        if let Some(file) = transferable(dir, cwd, &id)? {
            return Ok(Some((id, file)));
        }
    }
    Ok(None)
}

/// A Claude Code session id (a UUID): the only thing `--resume` is given.
pub fn is_session_id(id: &str) -> bool {
    let parts: Vec<&str> = id.split('-').collect();
    parts.iter().map(|p| p.len()).eq([8, 4, 4, 4, 12])
        && parts
            .iter()
            .all(|p| p.chars().all(|c| c.is_ascii_hexdigit()))
}

fn open_transcript(dir: &Directory, id: &str) -> io::Result<Option<File>> {
    match dir.read(&format!("{id}.jsonl")) {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn transferable(dir: &Directory, cwd: &Path, id: &str) -> io::Result<Option<File>> {
    let Some(mut file) = open_transcript(dir, id)? else {
        return Ok(None);
    };
    // Authorize the file by its origin, not by whether somebody typed a prompt.
    // Later commands may legitimately move cwd; later records must still share the UUID.
    let mut found_origin = false;
    for line in BufReader::new(&mut file).lines().take(HEAD_LINES) {
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(&line?) else {
            continue;
        };
        let session_id = entry.get("sessionId");
        if session_id.is_some_and(|sid| sid.as_str() != Some(id)) {
            return Ok(None);
        }
        if !found_origin && let Some(origin) = entry.get("cwd") {
            if origin.as_str().map(Path::new) != Some(cwd)
                || session_id.is_none()
                || entry
                    .get("entrypoint")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| s.starts_with("sdk"))
            {
                return Ok(None);
            }
            found_origin = true;
        }
    }
    Ok(found_origin.then_some(file))
}

/// The first message typed and the branch it was typed on; None for a
/// conversation held elsewhere, run by a program, or with nothing typed.
fn first_prompt(file: &mut File, cwd: &Path) -> Option<(String, Option<String>)> {
    for line in BufReader::new(file).lines().take(HEAD_LINES) {
        let Ok(line) = line else { continue };
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let text = |k: &str| entry.get(k).and_then(|v| v.as_str());
        let flag = |k: &str| entry.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
        if text("type") != Some("user") || flag("isMeta") || flag("isSidechain") {
            continue;
        }
        if text("entrypoint").is_some_and(|e| e.starts_with("sdk"))
            || text("cwd").is_some_and(|c| Path::new(c) != cwd)
        {
            return None;
        }
        let Some(one_line) = message_text(&entry)
            .as_deref()
            .and_then(typed)
            .map(|said| said.split_whitespace().collect::<Vec<_>>().join(" "))
        else {
            continue;
        };
        let prompt = one_line.chars().take(PROMPT_CHARS).collect();
        return Some((prompt, text("gitBranch").map(str::to_string)));
    }
    None
}

/// A user message's text: a string, or its text parts.
fn message_text(entry: &serde_json::Value) -> Option<String> {
    match entry.get("message")?.get("content")? {
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Array(parts) => {
            let texts: Vec<&str> = parts
                .iter()
                .filter(|p| p.get("type").and_then(|t| t.as_str()) == Some("text"))
                .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                .collect();
            (!texts.is_empty()).then(|| texts.join(" "))
        }
        _ => None,
    }
}

/// Until when the prompt cache of this conversation lives, Unix ms. Every answer renews it; for how long, only the
/// newest write to it tells.
pub(crate) fn cache_expires_ms(transcript: &Path) -> Option<u64> {
    let mut file = File::open(transcript).ok()?;
    let start = file.metadata().ok()?.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut tail = Vec::new();
    file.read_to_end(&mut tail).ok()?;
    let tail = String::from_utf8_lossy(&tail);
    let mut used = None;
    for line in tail.lines().skip(usize::from(start > 0)).collect::<Vec<_>>().into_iter().rev().filter(|l| l.contains("cache_creation")) {
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        if entry["type"] != "assistant" || entry["isSidechain"] == true {
            continue;
        }
        let usage = &entry["message"]["usage"];
        let tokens = |v: &serde_json::Value| v.as_u64().unwrap_or(0) > 0;
        let written = &usage["cache_creation"];
        let (hour, minutes) = (tokens(&written["ephemeral_1h_input_tokens"]), tokens(&written["ephemeral_5m_input_tokens"]));
        if !hour && !minutes && !tokens(&usage["cache_read_input_tokens"]) {
            continue;
        }
        if used.is_none() {
            used = Some(chrono::DateTime::parse_from_rfc3339(entry["timestamp"].as_str()?).ok()?.timestamp_millis());
        }
        if hour || minutes {
            return u64::try_from(used? + if hour { 3_600_000 } else { 300_000 }).ok();
        }
    }
    None
}

/// What the conversation in this transcript is called, if it has a title yet.
pub(crate) fn title_of(transcript: &Path) -> Option<String> {
    title(&mut File::open(transcript).ok()?)
}

/// The newest title near the end of the transcript, `/rename`'s first.
fn title(file: &mut File) -> Option<String> {
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut tail = Vec::new();
    file.read_to_end(&mut tail).ok()?;
    let tail = String::from_utf8_lossy(&tail);
    // Mid-file, the first line is cut.
    let lines = tail.lines().skip(usize::from(start > 0));
    let (mut custom, mut ai) = (None, None);
    for line in lines {
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let field = |k: &str| {
            entry
                .get(k)
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        };
        match entry.get("type").and_then(|t| t.as_str()) {
            Some("custom-title") => custom = field("customTitle").or(custom),
            Some("ai-title") => ai = field("aiTitle").or(ai),
            _ => {}
        }
    }
    custom.or(ai)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, io::Write};
    use std::time::{Duration, SystemTime};

    const A: &str = "0f096eef-0a11-4750-93d4-7f09562dc824";
    const B: &str = "18f4a809-bf1a-49c3-b7a3-ccbc13fbcd9f";
    const C: &str = "e873f5be-20e1-435c-b644-bacf67a3fb73";

    fn write(dir: &Path, id: &str, seconds: u64, lines: &[serde_json::Value]) {
        fs::create_dir_all(dir).unwrap();
        let mut file = File::create(dir.join(format!("{id}.jsonl"))).unwrap();
        for line in lines {
            writeln!(file, "{line}").unwrap();
        }
        file.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(seconds))
            .unwrap();
    }

    fn said(cwd: &Path, entrypoint: &str, content: serde_json::Value) -> serde_json::Value {
        json!({"type": "user", "cwd": cwd, "entrypoint": entrypoint, "gitBranch": "main",
               "message": {"role": "user", "content": content}})
    }

    #[test]
    fn the_folder_is_the_path_with_dashes() {
        let root = Path::new("/h/.claude/projects");
        assert_eq!(
            folder(root, Path::new("/Users/a/Projects/desk.worktrees/my_app")),
            root.join("-Users-a-Projects-desk-worktrees-my-app")
        );
    }

    #[test]
    fn only_session_ids_are_resumed() {
        assert!(is_session_id(A));
        assert!(!is_session_id("0f096eef-0a11-4750-93d4-7f09562dc82"));
        assert!(!is_session_id("0f096eef-0a11-4750-93d4-7f09562dc82; rm"));
        assert!(!is_session_id("--resume"));
        assert!(!is_session_id(""));
    }

    #[test]
    fn lists_typed_conversations_newest_first_with_their_titles() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("projects");
        let cwd = temp.path().join("desk.app");
        let dir = folder(&root, &cwd);
        write(&dir, A, 10, &[
            json!({"type": "queue-operation"}),
            said(&cwd, "cli", json!("<command-name>/clear</command-name>")),
            said(&cwd, "cli", json!([{"type": "text", "text": "odpal mi\n  apke"}])),
            json!({"type": "ai-title", "aiTitle": "Old title"}),
            json!({"type": "ai-title", "aiTitle": "Uruchamianie aplikacji"}),
        ]);
        write(&dir, B, 30, &[
            said(&cwd, "cli", json!("dropdown znika")),
            json!({"type": "ai-title", "aiTitle": "Tryb dropdown"}),
            json!({"type": "custom-title", "customTitle": "Mój tytuł"}),
            json!({"type": "ai-title", "aiTitle": "Later AI title"}),
        ]);
        // A `claude -p` run, one held elsewhere, one with nothing typed.
        write(&dir, C, 40, &[said(&cwd, "sdk-cli", json!("tmux ls"))]);
        write(&dir, "11111111-2222-3333-4444-555555555555", 50, &[said(&temp.path().join("other"), "cli", json!("hej"))]);
        write(&dir, "21111111-2222-3333-4444-555555555555", 60, &[json!({"type": "summary"})]);
        write(&dir, "not-a-session", 70, &[said(&cwd, "cli", json!("x"))]);

        let found = recent(&root, &cwd, 10, &[]);
        assert_eq!(
            found,
            vec![
                Conversation {
                    id: B.into(),
                    title: Some("Mój tytuł".into()),
                    prompt: "dropdown znika".into(),
                    branch: Some("main".into()),
                    modified_ms: 30_000,
                },
                Conversation {
                    id: A.into(),
                    title: Some("Uruchamianie aplikacji".into()),
                    prompt: "odpal mi apke".into(),
                    branch: Some("main".into()),
                    modified_ms: 10_000,
                },
            ]
        );
        assert_eq!(recent(&root, &cwd, 1, &[]).len(), 1);
        assert!(recent(&root, &temp.path().join("nowhere"), 10, &[]).is_empty());
    }

    #[test]
    fn saved_conversations_are_listed_however_old() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("projects");
        let cwd = temp.path().join("crm");
        let dir = folder(&root, &cwd);
        write(&dir, A, 10, &[said(&cwd, "cli", json!("sso"))]);
        write(&dir, B, 20, &[said(&cwd, "cli", json!("tickety"))]);
        write(&dir, C, 30, &[said(&cwd, "cli", json!("webhook"))]);
        let ids = |found: Vec<Conversation>| found.into_iter().map(|c| c.id).collect::<Vec<_>>();
        // The limit counts the newest ones only; a saved one comes on top of it, in its place by date.
        assert_eq!(ids(recent(&root, &cwd, 1, &[A.into()])), vec![C.to_string(), A.to_string()]);
        assert_eq!(ids(recent(&root, &cwd, 1, &[C.into()])), vec![C.to_string(), B.to_string()]);
        // Saved but gone (transcript deleted): nothing to resume, not listed.
        let gone = "31111111-2222-3333-4444-555555555555".to_string();
        assert_eq!(ids(recent(&root, &cwd, 0, &[gone])), Vec::<String>::new());
    }

    fn transfer_prompt(cwd: &Path, id: &str) -> serde_json::Value {
        let mut line = said(cwd, "cli", json!("Fikcyjna rozmowa o projekcie"));
        line["sessionId"] = json!(id);
        line
    }

    fn transfer_dirs(root: &Path) -> (PathBuf, PathBuf, PathBuf) {
        let from = root.join("source");
        let to = root.join("target");
        let cwd = root.join("fixture project");
        for dir in [&from, &to, &cwd] {
            fs::create_dir(dir).unwrap();
        }
        (from, to, cwd)
    }

    #[test]
    fn transfer_accepts_owned_metadata_without_cwd_before_the_first_prompt() {
        for resume in [Some(A), None] {
            for cwdless_user in [false, true] {
                let tmp = tempfile::tempdir().unwrap();
                let (from, to, cwd) = transfer_dirs(&tmp.path().canonicalize().unwrap());
                let source = folder(&from.join("projects"), &cwd);
                let mut lines = ["last-prompt", "mode", "permission-mode", "session-owner"]
                    .into_iter()
                    .map(|kind| json!({"type": kind, "sessionId": A}))
                    .collect::<Vec<_>>();
                if cwdless_user {
                    // Not enough to bind this record to a project, even though
                    // it has the same UUID and looks like a user message.
                    lines.push(json!({"type":"user","sessionId":A,"message":{"role":"user","content":"Wcześniejszy wpis bez cwd"}}));
                }
                lines.push(transfer_prompt(&cwd, A));
                write(&source, A, 10, &lines);

                assert_eq!(
                    prepare_transfer(&from, &to, &cwd, resume)
                        .unwrap()
                        .as_deref(),
                    Some(A),
                    "resume={resume:?}, cwdless_user={cwdless_user}",
                );
                let name = format!("{A}.jsonl");
                let target = folder(&to.join("projects"), &cwd).join(&name);
                assert_eq!(
                    fs::read(target).unwrap(),
                    fs::read(source.join(name)).unwrap()
                );
            }
        }
    }

    #[test]
    fn transfer_rejects_foreign_session_id_in_metadata_even_without_cwd() {
        let tmp = tempfile::tempdir().unwrap();
        let (from, to, cwd) = transfer_dirs(&tmp.path().canonicalize().unwrap());
        write(
            &folder(&from.join("projects"), &cwd),
            A,
            10,
            &[
                json!({"type":"last-prompt","sessionId":A}),
                json!({"type":"mode","sessionId":B}),
                transfer_prompt(&cwd, A),
            ],
        );
        assert!(prepare_transfer(&from, &to, &cwd, Some(A)).is_err());
        assert_eq!(prepare_transfer(&from, &to, &cwd, None).unwrap(), None);
        assert!(!to.join("projects").exists());
    }

    #[test]
    fn transfer_needs_origin_project_and_session_id_but_picker_does_not() {
        let tmp = tempfile::tempdir().unwrap();
        let (from, to, cwd) = transfer_dirs(&tmp.path().canonicalize().unwrap());
        let projects = from.join("projects");
        write(
            &folder(&projects, &cwd),
            A,
            10,
            &[
                json!({"type":"last-prompt","sessionId":A}),
                said(&cwd, "cli", json!("Wpis bez identyfikatora sesji")),
            ],
        );
        assert_eq!(recent(&projects, &cwd, 1, &[])[0].id, A);
        assert!(prepare_transfer(&from, &to, &cwd, Some(A)).is_err());
        assert!(!to.join("projects").exists());
    }

    #[test]
    fn transfer_uses_origin_not_prompt_or_later_working_directory() {
        for resume in [Some(A), None] {
            for typed_prompt in [true, false] {
                let tmp = tempfile::tempdir().unwrap();
                let (from, to, cwd) = transfer_dirs(&tmp.path().canonicalize().unwrap());
                let projects = from.join("projects");
                let dir = folder(&projects, &cwd);
                let sub = cwd.join("subfolder");
                let mut slash = transfer_prompt(&cwd, A);
                slash["message"]["content"] = json!("<command-name>/effort</command-name>");
                let lines = [
                    slash,
                    json!({"type":"user","cwd":cwd,"sessionId":A,"message":{"role":"user","content":[
                        {"type":"tool_result","tool_use_id":"fixture-tool","content":"cd subfolder"}
                    ]}}),
                    transfer_prompt(&sub, A),
                ];
                write(&dir, A, 10, &lines[..if typed_prompt { 3 } else { 2 }]);

                assert_eq!(
                    prepare_transfer(&from, &to, &cwd, resume)
                        .unwrap()
                        .as_deref(),
                    Some(A),
                    "resume={resume:?}, typed_prompt={typed_prompt}",
                );
                let name = format!("{A}.jsonl");
                let target = folder(&to.join("projects"), &cwd).join(&name);
                assert_eq!(fs::read(target).unwrap(), fs::read(dir.join(name)).unwrap());
                assert!(recent(&projects, &cwd, 1, &[]).is_empty());
            }
        }
    }

    #[test]
    fn transfer_never_substitutes_a_known_ineligible_or_missing_id() {
        let tmp = tempfile::tempdir().unwrap();
        let (from, to, cwd) = transfer_dirs(&tmp.path().canonicalize().unwrap());
        let dir = folder(&from.join("projects"), &cwd);
        write(
            &dir,
            A,
            20,
            &[
                transfer_prompt(&cwd, A),
                json!({"type":"mode","sessionId":C}),
            ],
        );
        write(&dir, B, 10, &[transfer_prompt(&cwd, B)]);

        assert!(prepare_transfer(&from, &to, &cwd, Some(A)).is_err());
        assert!(prepare_transfer(&from, &to, &cwd, Some(C)).is_err());
        assert!(!to.join("projects").exists());
        assert_eq!(
            prepare_transfer(&from, &to, &cwd, None).unwrap().as_deref(),
            Some(B)
        );
    }

    #[test]
    fn transfer_checks_the_first_record_with_cwd_and_excludes_sdk() {
        let tmp = tempfile::tempdir().unwrap();
        let (from, to, cwd) = transfer_dirs(&tmp.path().canonicalize().unwrap());
        let dir = folder(&from.join("projects"), &cwd);
        let mut sdk = transfer_prompt(&cwd, A);
        sdk["entrypoint"] = json!("sdk-cli");
        for first in [
            transfer_prompt(&cwd.join("foreign"), A),
            said(&cwd, "cli", json!("Brak identyfikatora")),
            sdk,
        ] {
            write(&dir, A, 10, &[first, transfer_prompt(&cwd, A)]);
            assert_eq!(prepare_transfer(&from, &to, &cwd, None).unwrap(), None);
            assert!(!to.join("projects").exists());
        }
    }

    #[test]
    fn the_life_of_the_prompt_cache_comes_from_its_newest_write() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("t.jsonl");
        let row = |second: u32, hour: u64, minutes: u64, read: u64| json!({"type":"assistant","timestamp":format!("2026-12-22T20:00:{second:02}.000Z"),
            "message":{"usage":{"cache_read_input_tokens":read,"cache_creation":{"ephemeral_1h_input_tokens":hour,"ephemeral_5m_input_tokens":minutes}}}});
        let at = |second: i64| chrono::DateTime::parse_from_rfc3339("2026-12-22T20:00:00Z").unwrap().timestamp_millis() + second * 1000;
        let expires = |rows: &[serde_json::Value]| {
            fs::write(&path, rows.iter().map(|r| format!("{r}\n")).collect::<String>()).unwrap();
            cache_expires_ms(&path).map(|ms| ms as i64)
        };
        assert_eq!(expires(&[row(1, 9, 0, 0)]), Some(at(1) + 3_600_000));
        assert_eq!(expires(&[row(1, 9, 0, 0), row(2, 0, 9, 5)]), Some(at(2) + 300_000));
        // An answer that only read it renews it.
        assert_eq!(expires(&[row(1, 9, 0, 0), row(7, 0, 0, 5)]), Some(at(7) + 3_600_000));
        // Not known, and a sub-agent has a cache of its own.
        assert_eq!(expires(&[row(1, 0, 0, 5)]), None);
        assert_eq!(expires(&[json!({"type":"assistant","timestamp":"2026-12-22T20:00:01Z","message":{"usage":{"cache_creation_input_tokens":5}}})]), None);
        let mut side = row(3, 0, 9, 0);
        side["isSidechain"] = json!(true);
        assert_eq!(expires(&[row(1, 9, 0, 0), side]), Some(at(1) + 3_600_000));
        assert_eq!(cache_expires_ms(&tmp.path().join("none")), None);
    }

    #[test]
    fn the_title_is_read_from_the_end_of_a_long_transcript() {
        let temp = tempfile::tempdir().unwrap();
        let cwd = temp.path().to_path_buf();
        let filler = json!({"type": "assistant", "text": "x".repeat(1000)});
        let mut lines = vec![said(&cwd, "cli", json!("first"))];
        lines.extend(std::iter::repeat_n(filler, 400));
        lines.push(json!({"type": "ai-title", "aiTitle": "Na końcu"}));
        write(temp.path(), A, 1, &lines);
        let mut file = File::open(temp.path().join(format!("{A}.jsonl"))).unwrap();
        assert_eq!(title(&mut file).as_deref(), Some("Na końcu"));
    }
}
