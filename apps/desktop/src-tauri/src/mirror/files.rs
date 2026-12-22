//! Resolve a pane's identity, never "the latest file". Only inspect transcript
//! names in the account's own storage, and verify ids inside the file as well.
use super::{ChatPane, HookState};
use crate::conversations::is_session_id;
use chrono::{DateTime, Local};
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Selector {
    Waiting,
    Id(String),
    LegacyStart,
}

impl Selector {
    pub fn for_pane(pane: &ChatPane, title: &str, hook: Option<&HookState>) -> Self {
        if pane.selector == "title" {
            // The title may carry a status mark next to the id; exactly one id counts.
            let ids: Vec<&str> = title.split(|c: char| c.is_whitespace() || "[]()|·".contains(c))
                .filter(|w| is_session_id(w)
                    // The CLI shortens a 36-character thread id to 29 characters and "...".
                    || (pane.agent == "codex" && w.strip_suffix("...").or_else(|| w.strip_suffix('…'))
                        .is_some_and(|p| p.len() == 29 && is_session_id(&format!("{p}0000000")))))
                .collect();
            if let [id] = ids.as_slice() {
                return Self::Id(id.trim_end_matches("...").trim_end_matches('…').into());
            }
        }
        if pane.agent == "gemini" && is_session_id(&pane.selector) {
            return Self::Id(pane.selector.clone());
        }
        if let Some(id) = hook.filter(|h| h.ts >= pane.created as u64)
            .and_then(|h| h.session_id.as_ref()).filter(|id| is_session_id(id)) {
            return Self::Id(id.clone());
        }
        if pane.agent == "codex" && pane.selector.is_empty() {
            return Self::LegacyStart;
        }
        Self::Waiting
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Transcript {
    pub path: PathBuf,
    pub id: String,
}

fn entries(dir: &Path, dirs: bool) -> impl Iterator<Item = PathBuf> + use<> {
    fs::read_dir(dir).into_iter().flatten().flatten().filter_map(move |e| {
        let kind = e.file_type().ok()?;
        (if dirs { kind.is_dir() } else { kind.is_file() }).then(|| e.path())
    })
}

fn header(path: &Path) -> Option<Value> {
    let file = fs::File::open(path).ok()?;
    let mut line = String::new();
    BufReader::new(file).take(4 * 1024 * 1024).read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || a.canonicalize().is_ok_and(|x| b.canonicalize().is_ok_and(|y| x == y))
}

pub(crate) fn codex_rollout_in_dir(path: &Path, cwd: &Path) -> bool {
    header(path).is_some_and(|meta| {
        meta["type"] == "session_meta"
            && meta["payload"]["cwd"].as_str().is_some_and(|path| same_dir(Path::new(path), cwd))
    })
}

fn codex(path: PathBuf, pane: &ChatPane, selector: &Selector) -> Option<Transcript> {
    let name = path.file_name()?.to_str()?.strip_prefix("rollout-")?.strip_suffix(".jsonl")?;
    if let Selector::Id(id) = selector && !name.contains(id) { return None; }
    let h = header(&path)?;
    let p = &h["payload"];
    let id = p["id"].as_str()?;
    if h["type"] != "session_meta" || !is_session_id(id) || !name.ends_with(id)
        || !same_dir(Path::new(p["cwd"].as_str()?), &pane.cwd)
        || !p["parent_thread_id"].is_null() || !p["agent_path"].is_null()
        || (!p["source"].is_null() && p["source"] != "cli") {
        return None;
    }
    match selector {
        Selector::Id(want) if id.starts_with(want) => {}
        Selector::LegacyStart => {
            let start = DateTime::parse_from_rfc3339(p["timestamp"].as_str()?).ok()?.timestamp();
            if !(0..=5).contains(&(start - pane.created)) { return None; }
        }
        _ => return None,
    }
    Some(Transcript { path, id: id.into() })
}

fn gemini(path: PathBuf, id: &str) -> Option<Transcript> {
    let name = path.file_name()?.to_str()?;
    if !name.starts_with("session-") || !name.contains(&id[..8])
        || !matches!(path.extension()?.to_str()?, "json" | "jsonl") { return None; }
    let h = if name.ends_with(".json") {
        serde_json::from_reader(BufReader::new(fs::File::open(&path).ok()?)).ok()?
    } else {
        header(&path)?
    };
    (h["sessionId"] == id && h["kind"] != "subagent").then(|| Transcript { path, id: id.into() })
}

/// A second matching file is ambiguous. Never use timestamps to break a tie.
pub(super) fn find(pane: &ChatPane, selector: &Selector) -> Result<Option<Transcript>, ()> {
    let root = &pane.root;
    if matches!(selector, Selector::Waiting) { return Ok(None); }
    let mut hits = match (pane.agent.as_str(), selector) {
        ("codex", _) => {
            let days = entries(root, true).flat_map(|year| entries(&year, true))
                .flat_map(|month| entries(&month, true))
                .filter(|day| {
                    if *selector != Selector::LegacyStart { return true; }
                    [pane.created, pane.created + 5].into_iter().any(|t| {
                        DateTime::from_timestamp(t, 0).is_some_and(|time|
                            day.ends_with(time.with_timezone(&Local).format("%Y/%m/%d").to_string())
                            || day.ends_with(time.format("%Y/%m/%d").to_string()))
                    })
                });
            days.flat_map(|d| entries(&d, false)).filter_map(|p| codex(p, pane, selector)).take(2).collect::<Vec<_>>()
        }
        ("gemini", Selector::Id(id)) if is_session_id(id) => {
            entries(root, true).flat_map(|dir| entries(&dir.join("chats"), false))
                .filter_map(|p| gemini(p, id)).take(2).collect()
        }
        ("agy" | "antigravity", Selector::Id(id)) if is_session_id(id) => {
            let logs = root.join(id).join(".system_generated/logs");
            // Both hold the same steps. The shorter one has long answers and edits cut.
            let found = ["transcript_full.jsonl", "transcript.jsonl"].map(|name| logs.join(name)).into_iter()
                .find(|path| path.symlink_metadata().is_ok_and(|m| m.is_file()));
            found.filter(|path| root.canonicalize().is_ok_and(|base| path.canonicalize().is_ok_and(|p| p.starts_with(base.join(id)))))
                .map(|path| Transcript { path, id: id.clone() }).into_iter().collect()
        }
        _ => return Err(()),
    };
    if hits.len() > 1 { return Err(()); }
    Ok(hits.pop())
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "019b0000-0000-7000-8000-00000000000a";
    const B: &str = "019bffff-0000-7000-8000-00000000000b";

    fn rollout(root: &Path, id: &str, cwd: &Path) -> PathBuf {
        let day = root.join("2026/12/20");
        fs::create_dir_all(&day).unwrap();
        let path = day.join(format!("rollout-2026-12-20T10-00-00-{id}.jsonl"));
        let meta = serde_json::json!({"type":"session_meta","payload":{"id":id,"cwd":cwd,"timestamp":"2026-12-20T10:00:00Z","source":"cli"}});
        fs::write(&path, format!("{meta}\n")).unwrap();
        path
    }

    fn pane(root: &Path, cwd: &Path) -> ChatPane {
        ChatPane { id: "%1".into(), pid: 1, agent: "codex".into(), cwd: cwd.into(), created: 0, selector: "title".into(), root: root.into() }
    }

    #[test]
    fn codex_uses_only_the_rollout_named_in_the_pane_title() {
        let dir = tempfile::tempdir().unwrap();
        let (root, cwd) = (dir.path().join("sessions"), dir.path().join("proj"));
        fs::create_dir_all(&cwd).unwrap();
        let mine = rollout(&root, A, &cwd);
        rollout(&root, B, &cwd); // another session in the same folder, written later
        let p = pane(&root, &cwd);
        let sel = Selector::for_pane(&p, A, None);
        assert_eq!(find(&p, &sel), Ok(Some(Transcript { path: mine, id: A.into() })));
        // A shortened title ("first 29 characters...") still names one file.
        let short = format!("{}...", &A[..29]);
        assert_eq!(find(&p, &Selector::for_pane(&p, &short, None)).unwrap().unwrap().id, A);
        assert_eq!(Selector::for_pane(&p, &format!("⠋ {A}"), None), Selector::Id(A.into()));
        assert_eq!(Selector::for_pane(&p, &format!("{A} {B}"), None), Selector::Waiting);
    }

    #[test]
    fn two_rollouts_behind_one_shortened_title_are_ambiguous() {
        let dir = tempfile::tempdir().unwrap();
        let (root, cwd) = (dir.path().join("sessions"), dir.path().join("proj"));
        fs::create_dir_all(&cwd).unwrap();
        rollout(&root, A, &cwd);
        rollout(&root, "019b0000-0000-7000-8000-00000000000c", &cwd);
        let p = pane(&root, &cwd);
        let short = format!("{}...", &A[..29]);
        assert_eq!(find(&p, &Selector::for_pane(&p, &short, None)), Err(()));
    }

    #[test]
    fn codex_never_takes_a_rollout_of_another_folder_or_without_an_id() {
        let dir = tempfile::tempdir().unwrap();
        let (root, cwd) = (dir.path().join("sessions"), dir.path().join("proj"));
        fs::create_dir_all(&cwd).unwrap();
        rollout(&root, A, &dir.path().join("other"));
        let p = pane(&root, &cwd);
        assert_eq!(find(&p, &Selector::for_pane(&p, A, None)), Ok(None));
        // No id in the title yet: wait, never pick "the latest file".
        assert_eq!(Selector::for_pane(&p, "codex", None), Selector::Waiting);
        assert_eq!(find(&p, &Selector::Waiting), Ok(None));
    }
}
