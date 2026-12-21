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
}

impl Tile {
    pub fn terminal(info: SessionInfo, state: &Path) -> Self {
        let session_id = terminal_id(state, &info);
        Self {
            info,
            view: View::Term,
            session_id,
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

#[derive(Default)]
pub(crate) struct Tiles {
    // Terminals are enumerated by the backend, including inherited panes.
    pub chats: BTreeMap<String, Tile>,
}

impl Tiles {
    pub fn list(
        &self,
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
            if let Some(id) = chats.session_id(&format!("tile:{}", tile.info.slug)) {
                tile.session_id = Some(id);
            }
            tiles.push(tile);
        }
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
