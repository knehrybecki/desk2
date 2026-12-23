//! A tile has one owner. The application's open lock covers checking the
//! owner, stopping it, and publishing its replacement (including failures).
use crate::{accounts, chat, hooks, tmux::SessionInfo};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum View {
    Chat,
    Term,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Tile {
    #[serde(flatten)]
    pub info: SessionInfo,
    pub view: View,
    pub session_id: Option<String>,
    /// The tile whose agent handed this one its task.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// How many sessions stood above it when it was given its work.
    pub depth: u32,
    /// When it began: tells it from an earlier or later session with its slug.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub born: Option<i64>,
    /// Its terminal is gone, but the agent of its chat still runs: shown, so that it can be opened or ended.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub orphan: bool,
    /// What the conversation in the terminal is called (terminal_state.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

impl Tile {
    pub fn terminal(info: SessionInfo, state: &Path) -> Self {
        let session_id = terminal_id(state, &info);
        let parent = parent_of(state, &info.slug);
        let depth = depth(state, &info.slug);
        let born = born(state, &info.slug);
        Self {
            info,
            view: View::Term,
            session_id,
            parent,
            depth,
            born,
            orphan: false,
            title: None,
        }
    }

    /// The caller can change the model, never the identity, project or
    /// account of an existing tile. No user-supplied environment crosses IPC.
    pub fn bind(&self, cfg: &mut chat::Config, support: &Path, home: &Path) -> Result<(), String> {
        if self.view != View::Chat
            || agent(&self.info.agent)? != cfg.agent
            || cfg.acp.as_ref().is_some_and(|acp| acp.id != self.info.agent)
            || Path::new(&self.info.path)
                .canonicalize()
                .map_err(|e| e.to_string())?
                != cfg.cwd
        {
            return Err("Chat does not match the session tile".into());
        }
        let account = (!self.info.account.is_empty()).then_some(self.info.account.as_str());
        cfg.env = accounts::env_for(support, home, &self.info.agent, account)?;
        Ok(())
    }
}

fn agent(name: &str) -> Result<chat::Agent, String> {
    // Any other agent that speaks ACP chats through the generic kind.
    if crate::agents::speaks_acp(name) {
        return Ok(chat::Agent::Acp);
    }
    serde_json::from_value(serde_json::Value::String(name.into())).map_err(|_| {
        tr!(
            "Czat niedostępny dla tego agenta",
            "Chat is unavailable for this agent"
        )
        .into()
    })
}

pub(crate) fn new_session_id() -> String {
    let mut bytes: [u8; 16] = rand::random();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = format!("{:032x}", u128::from_be_bytes(bytes));
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

pub(crate) fn resume_command(name: &str, id: &str) -> Result<String, String> {
    if !chat::valid_session(id)
        || (name == "claude" && !crate::conversations::is_session_id(id))
        || (name == "gemini" && (id == "latest" || id.bytes().all(|c| c.is_ascii_digit())))
    {
        return Err("Invalid agent session id".into());
    }
    let prefix = match agent(name)? {
        chat::Agent::Claude => "claude --resume",
        chat::Agent::Codex => "codex resume",
        chat::Agent::Gemini => "gemini --resume",
        chat::Agent::Opencode => "opencode --session",
        chat::Agent::Acp => return Err("Invalid agent session id".into()),
    };
    Ok(format!("{prefix} {id}"))
}

// Only Desk's private, slug-specific marker or the live Claude hook can
// identify a terminal conversation. Never guess from the newest file in cwd.
fn marker(state: &Path, slug: &str) -> Option<std::path::PathBuf> {
    if slug.is_empty() || slug.contains(['/', '\\']) || slug.starts_with('.') {
        return None;
    }
    Some(state.join(format!("{slug}.thread")))
}

/// Whether a delegated session can be closed without leaving its work behind:
/// its folder is committed and another branch holds its commits. In the parent's
/// own folder the files are the parent's already.
pub(crate) fn work_taken_over(child: &Path, parent: &Path) -> Result<(), String> {
    use crate::orchestrator::git;
    let real = child.canonicalize().map_err(|e| e.to_string())?;
    if parent.canonicalize().is_ok_and(|parent| parent == real) {
        return Ok(());
    }
    if let Err(e) = git(child, &["rev-parse", "--git-dir"]) {
        // Only a folder that really has no repository has nothing to check.
        return if real.ancestors().any(|dir| dir.join(".git").exists()) { Err(e) } else { Ok(()) };
    }
    if !git(child, &["status", "--porcelain"])?.trim().is_empty() {
        return Err("the session has uncommitted changes: commit them there and merge its branch first".into());
    }
    let own = git(child, &["symbolic-ref", "-q", "HEAD"]).unwrap_or_default();
    let holders = git(child, &["for-each-ref", "--contains", "HEAD", "--format=%(refname)", "refs/heads"])?;
    if holders.lines().all(|branch| branch == own.trim()) {
        return Err("the session's commits are not merged yet: merge its branch into yours first".into());
    }
    Ok(())
}

pub(crate) fn parent_of(state: &Path, slug: &str) -> Option<String> {
    let path = marker(state, slug)?.with_extension("parent");
    std::fs::read_to_string(path).ok().filter(|parent| !parent.is_empty())
}

/// Kept in a file so the tree survives a restart of Desk. `None` forgets it:
/// a slug is used again, and its next session is nobody's child.
pub(crate) fn remember_parent(state: &Path, slug: &str, parent: Option<&str>) -> Result<(), String> {
    let marker = marker(state, slug).ok_or("Invalid tile id")?;
    let (path, level) = (marker.with_extension("parent"), marker.with_extension("depth"));
    let gone = |path| std::fs::remove_file(path).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) });
    let done = match parent {
        // The depth first: a child is never on the list without it.
        Some(parent) => std::fs::write(level, depth(state, parent).saturating_add(1).to_string()).and_then(|()| std::fs::write(path, parent)),
        None => gone(path).and_then(|()| gone(level)),
    };
    done.map_err(|e| e.to_string())
}

/// The session that had the slug `was` and began at `began` goes on under `slug`. What a later session left under this
/// name is not its own.
pub(crate) fn goes_on(state: &Path, slug: &str, was: &str, began: Option<i64>) -> Result<(), String> {
    if slug == was && born(state, slug) == began {
        return Ok(());
    }
    forget_children(state, slug)?;
    remember_parent(state, slug, None)?;
    let path = marker(state, slug).ok_or("Invalid tile id")?.with_extension("born");
    std::fs::write(path, began.unwrap_or_else(|| chrono::Utc::now().timestamp_millis()).to_string()).map_err(|e| e.to_string())
}

/// Puts a session that opens again where it was in the tree, also when the ones above it are not there now. `parent`:
/// its slug and when it began. A stranger that has the slug since gets no session of others, and no say over it.
pub(crate) fn place(state: &Path, slug: &str, parent: Option<(&str, Option<i64>)>, depth: u32) -> Result<(), String> {
    let parent = parent.filter(|(parent, began)| *parent != slug && born(state, parent) == *began).map(|(parent, _)| parent);
    remember_parent(state, slug, parent)?;
    if depth > 0 {
        let level = marker(state, slug).ok_or("Invalid tile id")?.with_extension("depth");
        std::fs::write(level, depth.to_string()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Every session that has a parent, with it.
pub(crate) fn parents(state: &Path) -> Vec<(String, String)> {
    std::fs::read_dir(state).into_iter().flatten().flatten().filter_map(|entry| {
        let path = entry.path();
        let child = path.extension().is_some_and(|e| e == "parent").then(|| path.file_stem()?.to_str())??.to_string();
        let parent = parent_of(state, &child)?;
        Some((child, parent))
    }).collect()
}

/// Writes down that a new session begins under this slug, which others may have had before.
pub(crate) fn begins(state: &Path, slug: &str, resumes: Option<&str>) -> Result<(), String> {
    let marker = marker(state, slug).ok_or("Invalid tile id")?;
    // The conversation this very tile had goes on.
    if resumes.is_some_and(|id| std::fs::read_to_string(&marker).is_ok_and(|was| was == id) || hooks::last_conversation(state, slug).as_deref() == Some(id)) {
        return Ok(());
    }
    std::fs::write(marker.with_extension("born"), chrono::Utc::now().timestamp_millis().to_string()).map_err(|e| e.to_string())
}

/// When the session of this slug began; `None`: before Desk wrote it down.
pub(crate) fn born(state: &Path, slug: &str) -> Option<i64> {
    std::fs::read_to_string(marker(state, slug)?.with_extension("born")).ok()?.trim().parse().ok()
}

/// How many sessions stood above this one when it was given its work. Kept apart from the tree: closing one of them
/// must not let those below open more. One that cannot be read counts as very deep.
pub(crate) fn depth(state: &Path, slug: &str) -> u32 {
    let Some(marker) = marker(state, slug) else { return 0 };
    match std::fs::read_to_string(marker.with_extension("depth")) {
        Ok(level) => level.trim().parse().unwrap_or(u32::MAX),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => u32::from(parent_of(state, slug).is_some()),
        Err(_) => u32::MAX,
    }
}

/// A new session under a used slug did not open what the old one did, so it may not close it either.
pub(crate) fn forget_children(state: &Path, parent: &str) -> Result<(), String> {
    for entry in std::fs::read_dir(state).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "parent") && std::fs::read_to_string(&path).is_ok_and(|p| p == parent) {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub(crate) fn remember(state: &Path, slug: &str, id: Option<&str>) -> Result<(), String> {
    let path = marker(state, slug).ok_or("Invalid tile id")?;
    if id.is_some_and(|id| !chat::valid_session(id)) {
        return Err("Invalid agent session id".into());
    }
    // Even a new terminal with no id needs a boundary. A previous instance
    // of this slug may have left a perfectly valid but unrelated hook file.
    let f = tempfile::NamedTempFile::new_in(state).map_err(|e| e.to_string())?;
    std::fs::write(f.path(), id.unwrap_or_default()).map_err(|e| e.to_string())?;
    f.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn terminal_id(state: &Path, info: &SessionInfo) -> Option<String> {
    let path = marker(state, &info.slug)?;
    let modified = |path| std::fs::metadata(path).and_then(|m| m.modified()).ok();
    if info.agent == "claude"
        && modified(state.join(format!("{}.json", info.slug))) > modified(path.clone())
        && let Some(id) = hooks::last_conversation(state, &info.slug)
    {
        return Some(id);
    }
    std::fs::read_to_string(path).ok().filter(|id| resume_command(&info.agent, id).is_ok())
}

/// The conversation of a terminal known only by its slug.
pub(crate) fn conversation(state: &Path, slug: &str) -> Option<String> {
    hooks::last_conversation(state, slug)
        .or_else(|| std::fs::read_to_string(marker(state, slug)?).ok().filter(|id| chat::valid_session(id)))
}

#[derive(Default)]
pub(crate) struct Tiles {
    // Terminals are enumerated by the backend, including inherited panes.
    pub chats: BTreeMap<String, Tile>,
    /// The tiles seen last: what an agent left without its terminal belongs to.
    pub seen: BTreeMap<String, SessionInfo>,
}

impl Tiles {
    pub fn list(
        &mut self,
        terminals: Vec<SessionInfo>,
        state: &Path,
        chats: &chat::Chats,
    ) -> Vec<Tile> {
        let mut tiles: Vec<_> = terminals
            .into_iter()
            .map(|s| Tile::terminal(s, state))
            .collect();
        for tile in self.chats.values() {
            let mut tile = tile.clone();
            // Also after a delegated tile was switched to its chat.
            tile.parent = parent_of(state, &tile.info.slug);
            tile.depth = depth(state, &tile.info.slug);
            tile.born = born(state, &tile.info.slug);
            if let Some(id) = chats.session_id(&format!("tile:{}", tile.info.slug)) {
                tile.session_id = Some(id);
            }
            tiles.push(tile);
        }
        let mut seen: BTreeMap<_, _> = tiles.iter().map(|t| (t.info.slug.clone(), t.info.clone())).collect();
        for (slug, session_id) in chats.of_tiles() {
            if seen.contains_key(&slug) {
                continue;
            }
            let Some(info) = self.seen.get(&slug).cloned() else { continue };
            seen.insert(slug.clone(), info.clone());
            tiles.push(Tile { info, view: View::Chat, session_id, parent: parent_of(state, &slug), depth: depth(state, &slug), born: born(state, &slug), orphan: true, title: None });
        }
        self.seen = seen;
        tiles
    }

    pub fn open(
        &mut self,
        info: SessionInfo,
        view: View,
        session_id: Option<String>,
        start_terminal: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        if view == View::Term {
            return start_terminal();
        }
        agent(&info.agent)?;
        if let Some(id) = &session_id {
            resume_command(&info.agent, id)?;
        }
        self.chats.insert(
            info.slug.clone(),
            Tile {
                info,
                view,
                session_id,
                parent: None,
                depth: 0,
                born: None,
                orphan: false,
                title: None,
            },
        );
        Ok(())
    }

    pub fn close_chat(&mut self, slug: &str, chats: &chat::Chats) {
        if let Some(id) = chats.close_and_resume(&format!("tile:{slug}"))
            && let Some(tile) = self.chats.get_mut(slug)
        {
            tile.session_id = Some(id);
        }
    }

    pub fn to_terminal(
        &mut self,
        slug: &str,
        chats: &chat::Chats,
        state: &Path,
        start: impl FnOnce(&SessionInfo, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        self.close_chat(slug, chats);
        let tile = self.chats.get(slug).ok_or("No such chat tile")?;
        let command = match &tile.session_id {
            Some(id) => resume_command(&tile.info.agent, id)?,
            None => crate::agents::command_for(&tile.info.agent, &[]).ok_or("Unknown agent")?,
        };
        // Keep ownership and the resume id if starting the terminal fails.
        remember(state, slug, tile.session_id.as_deref())?;
        start(&tile.info, &command)?;
        self.chats.remove(slug);
        Ok(())
    }

    pub fn to_chat(
        &mut self,
        info: SessionInfo,
        state: &Path,
        stop: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        agent(&info.agent)?;
        let before = terminal_id(state, &info);
        stop()?;
        let id = terminal_id(state, &info).or(before);
        self.open(info, View::Chat, id, || unreachable!())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::git;

    #[test]
    fn a_new_session_under_a_used_name_has_its_own_beginning() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(born(tmp.path(), "a"), None);
        begins(tmp.path(), "a", None).unwrap();
        let first = born(tmp.path(), "a").unwrap();
        // The same conversation goes on; another one does not.
        let (own, other) = ("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222");
        remember(tmp.path(), "a", Some(own)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        begins(tmp.path(), "a", Some(own)).unwrap();
        assert_eq!(born(tmp.path(), "a"), Some(first));
        begins(tmp.path(), "a", Some(other)).unwrap();
        assert!(born(tmp.path(), "a").unwrap() > first);
        assert!(begins(tmp.path(), "../a", None).is_err() && born(tmp.path(), "../a").is_none());
    }

    #[test]
    fn a_delegated_session_is_closed_only_when_its_work_is_taken_over() {
        let tmp = tempfile::tempdir().unwrap();
        let lead = tmp.path().join("lead");
        let kid = tmp.path().join("kid");
        std::fs::create_dir(&lead).unwrap();
        let commit = |dir: &Path, name: &str| {
            std::fs::write(dir.join(name), name).unwrap();
            git(dir, &["add", name]).unwrap();
            git(dir, &["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", name]).unwrap();
        };
        git(&lead, &["init", "-q", "-b", "main"]).unwrap();
        commit(&lead, "base");
        git(&lead, &["worktree", "add", "-q", "-b", "kid", "--", kid.to_str().unwrap()]).unwrap();
        // Nothing done yet, and the parent's own folder: nothing to lose.
        assert!(work_taken_over(&kid, &lead).is_ok());
        assert!(work_taken_over(&lead, &lead).is_ok());
        std::fs::write(kid.join("new"), "x").unwrap();
        assert!(work_taken_over(&kid, &lead).unwrap_err().contains("uncommitted"));
        commit(&kid, "new");
        assert!(work_taken_over(&kid, &lead).unwrap_err().contains("not merged"));
        git(&lead, &["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "merge", "-q", "--no-ff", "-m", "m", "kid"]).unwrap();
        assert!(work_taken_over(&kid, &lead).is_ok());
        // A folder without a repository has nothing to lose; a broken one is not known to.
        let plain = tmp.path().join("plain");
        std::fs::create_dir(&plain).unwrap();
        assert!(work_taken_over(&plain, &lead).is_ok());
        std::fs::write(plain.join(".git"), "gitdir: /nowhere").unwrap();
        assert!(work_taken_over(&plain, &lead).is_err());
        assert!(work_taken_over(&tmp.path().join("gone"), &lead).is_err());
    }

    #[test]
    fn the_depth_of_a_session_is_the_number_of_those_above_it() {
        let tmp = tempfile::tempdir().unwrap();
        for (kid, lead) in [("b", "a"), ("c", "b")] {
            remember_parent(tmp.path(), kid, Some(lead)).unwrap();
        }
        let depths = || ["a", "b", "c"].map(|slug| depth(tmp.path(), slug));
        assert_eq!(depths(), [0, 1, 2]);
        // The one in the middle is closed, and its slug opened again: the last one gains nothing.
        remember_parent(tmp.path(), "b", None).unwrap();
        forget_children(tmp.path(), "b").unwrap();
        assert_eq!(depths(), [0, 0, 2]);
        std::fs::write(marker(tmp.path(), "c").unwrap().with_extension("depth"), "?").unwrap();
        assert_eq!(depth(tmp.path(), "c"), u32::MAX);
    }

    #[test]
    fn a_session_that_opens_again_is_back_in_its_place() {
        let tmp = tempfile::tempdir().unwrap();
        // Its lead has another slug now, and the one above the lead is not open.
        place(tmp.path(), "lead-2", None, 1).unwrap();
        place(tmp.path(), "kid", Some(("lead-2", None)), 2).unwrap();
        assert_eq!((depth(tmp.path(), "lead-2"), depth(tmp.path(), "kid")), (1, 2));
        assert_eq!(parents(tmp.path()), [("kid".to_string(), "lead-2".to_string())]);
    }

    #[test]
    fn a_session_that_took_the_name_since_gets_nothing_of_the_one_that_opens_again() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path();
        begins(state, "lead", None).unwrap();
        let first = born(state, "lead");
        place(state, "kid", Some(("lead", first)), 1).unwrap();
        // Closed and opened again: the same session with its own.
        goes_on(state, "lead", "lead", first).unwrap();
        assert_eq!(parent_of(state, "kid").as_deref(), Some("lead"));

        std::thread::sleep(std::time::Duration::from_millis(5));
        begins(state, "lead", None).unwrap();
        place(state, "kid", Some(("lead", first)), 1).unwrap();
        assert_eq!((parent_of(state, "kid"), depth(state, "kid")), (None, 1), "the new lead is a stranger to it");
        // The stranger opened one too. It belongs to nobody once the first lead is back under its name.
        place(state, "other", Some(("lead", born(state, "lead"))), 1).unwrap();
        goes_on(state, "lead", "lead", first).unwrap();
        assert_eq!((parent_of(state, "other"), born(state, "lead")), (None, first));
        // Under another name it is still the same session.
        goes_on(state, "lead-2", "lead", first).unwrap();
        place(state, "kid", Some(("lead-2", first)), 1).unwrap();
        assert_eq!(parent_of(state, "kid").as_deref(), Some("lead-2"));
        place(state, "kid", Some(("kid", None)), 1).unwrap();
        assert_eq!(parent_of(state, "kid"), None);
    }

    #[test]
    fn an_agent_without_its_terminal_stays_on_the_list_until_it_ends() {
        let tmp = tempfile::tempdir().unwrap();
        let info = |slug: &str| SessionInfo { slug: slug.into(), path: "/p".into(), agent: "claude".into(), instance: 0, account: String::new() };
        let chats = chat::Chats::default();
        for id in ["seschat:a", "seschat:never-seen", "chat-1"] {
            chats.open_for_test(id, "11111111-1111-4111-8111-111111111111");
        }
        let mut tiles = Tiles::default();
        let mut shown = |terminals: Vec<SessionInfo>| tiles.list(terminals, tmp.path(), &chats).into_iter().map(|t| (t.info.slug, t.orphan)).collect::<Vec<_>>();
        assert_eq!(shown(vec![info("a"), info("b")]), [("a".into(), false), ("b".into(), false)]);
        // Both terminals are gone; only one of them had an agent of its own.
        assert_eq!(shown(vec![]), [("a".into(), true)]);
        assert_eq!(shown(vec![]), [("a".into(), true)]);
        assert_eq!(chats.tile_of_session("11111111-1111-4111-8111-111111111111").is_some(), true);
        // Tiles only, by slug: not the chats of Rozmowy.
        let mut held: Vec<_> = chats.tile_conversations().into_keys().collect();
        held.sort();
        assert_eq!(held, ["a", "never-seen"]);
        chats.close("seschat:a");
        assert!(!chats.tile_conversations().contains_key("a"));
        assert_eq!(shown(vec![]), []);
    }

    #[test]
    fn a_new_session_does_not_inherit_the_children_of_its_slug() {
        let tmp = tempfile::tempdir().unwrap();
        for (kid, lead) in [("a", "lead"), ("b", "other")] {
            remember_parent(tmp.path(), kid, Some(lead)).unwrap();
        }
        forget_children(tmp.path(), "lead").unwrap();
        assert_eq!((parent_of(tmp.path(), "a"), parent_of(tmp.path(), "b").as_deref()), (None, Some("other")));
    }
}
