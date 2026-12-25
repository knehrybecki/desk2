//! Attach Desk's local MCP server to headless Rozmowa chats, and the host
//! actions those chats request: create a project, hand the conversation to a
//! session, and switch the Desk view.

use crate::discovery::Project;
use crate::mcp::{HandoffRequest, HandoffResult};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const FOCUS_EVENT: &str = "desk://focus-session";
/// A session that has nothing to do with one that had the same slug before.
pub const OPENED_EVENT: &str = "desk://session-opened";
/// A session that an agent or the phone closed, not the window.
pub const CLOSED_EVENT: &str = "desk://session-closed";
pub const HANDOFF_EVENT: &str = "desk://handoff";
pub const PROJECTS_EVENT: &str = "desk://projects-changed";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusSessionEvent {
    pub slug: String,
    pub project_path: String,
    pub from_chat: String,
    pub project_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffRecord {
    pub slug: String,
    pub project_path: String,
    pub project_name: String,
    pub from_chat: String,
    pub title: String,
}

pub fn projects_parent(app: &AppHandle) -> PathBuf {
    let layout_path = app.state::<crate::App>().layout_path.clone();
    crate::layout::load(&layout_path)
        .projects_dir
        .filter(|p| !p.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::new_project::default_parent(&crate::env::home()))
}

pub fn create_project(app: &AppHandle, name: &str) -> Result<Project, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("desk is locked".into());
    }
    let parent = projects_parent(app);
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let path = crate::new_project::create(&parent, name, true)?;
    let path = crate::discovery::strip_verbatim_on_windows(
        path.canonicalize().unwrap_or(path),
    );
    register_folder(app, &path)?;
    let _ = app.emit_to("main", PROJECTS_EVENT, path.display().to_string());
    Ok(Project {
        path: path.display().to_string(),
        name: name.trim().to_string(),
        last_active_ms: 0,
        is_git: true,
        worktree_of: None,
        claude_sessions: 0,
    })
}

fn register_folder(app: &AppHandle, path: &Path) -> Result<(), String> {
    let layout_path = app.state::<crate::App>().layout_path.clone();
    let mut layout = crate::layout::load(&layout_path);
    let shown = path.display().to_string();
    if !layout.extra_folders.iter().any(|p| p == &shown) {
        layout.extra_folders.push(shown);
        crate::layout::save(&layout_path, &layout.normalized()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn handoff_conversation(app: &AppHandle, req: HandoffRequest) -> Result<HandoffResult, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("desk is locked".into());
    }
    let instance = next_instance(app, &req.project_path, &req.agent);
    let slug = crate::open_session_inner(
        app,
        req.project_path.clone(),
        req.agent.clone(),
        instance,
        None,
        None,
        false,
        None,
        0,
        crate::tiles::View::Term,
    )?;
    let dir = PathBuf::from(&req.project_path).join(".desk");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let transcript_path = dir.join(format!("handoff-{slug}.md"));
    let body = if req.transcript.trim().is_empty() {
        req.summary.clone()
    } else {
        req.transcript.clone()
    };
    std::fs::write(&transcript_path, body).map_err(|e| e.to_string())?;
    let prompt = crate::mcp::build_handoff_prompt(
        &req.summary,
        &req.last_messages,
        &transcript_path.display().to_string(),
    );
    paste_when_ready(app, &slug, &prompt);
    let project_name = Path::new(&req.project_path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| req.project_path.clone());
    let record = HandoffRecord {
        slug: slug.clone(),
        project_path: req.project_path.clone(),
        project_name: project_name.clone(),
        from_chat: req.from_chat.clone(),
        title: req.summary.chars().take(80).collect(),
    };
    save_handoff(app, &record)?;
    let _ = app.emit_to("main", HANDOFF_EVENT, record.clone());
    focus_session(
        app,
        &slug,
        &req.project_path,
        &req.from_chat,
        &project_name,
    )?;
    Ok(HandoffResult {
        slug,
        prompt,
        transcript_path: transcript_path.display().to_string(),
        project_path: req.project_path,
    })
}

pub(crate) fn next_instance(app: &AppHandle, project_path: &str, agent: &str) -> u32 {
    // Also a session whose terminal is gone while its agent still works.
    let live = app.state::<crate::App>().tiles(&app.state::<crate::chat::Chats>());
    let mut instance = 0u32;
    while live
        .iter()
        .map(|tile| &tile.info)
        .any(|s| s.path == project_path && s.agent == agent && s.instance == instance)
    {
        instance = instance.saturating_add(1);
        if instance > 64 {
            break;
        }
    }
    instance
}

fn paste_when_ready(app: &AppHandle, slug: &str, prompt: &str) {
    let sessions = &app.state::<crate::App>().sessions;
    for _ in 0..25 {
        if sessions.paste_text(slug, prompt).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(120));
    }
}

pub fn focus_session(
    app: &AppHandle,
    slug: &str,
    project_path: &str,
    from_chat: &str,
    project_name: &str,
) -> Result<(), String> {
    if slug.trim().is_empty() {
        return Err("slug is required".into());
    }
    let known = app
        .state::<crate::App>()
        .sessions
        .list()
        .into_iter()
        .find(|s| s.slug == slug);
    let path = if project_path.is_empty() {
        known.as_ref().map(|s| s.path.clone()).unwrap_or_default()
    } else {
        project_path.to_string()
    };
    let name = if project_name.is_empty() {
        Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    } else {
        project_name.to_string()
    };
    let _ = app.emit_to(
        "main",
        FOCUS_EVENT,
        FocusSessionEvent {
            slug: slug.to_string(),
            project_path: path,
            from_chat: from_chat.to_string(),
            project_name: name,
        },
    );
    Ok(())
}

fn handoffs_path(app: &AppHandle) -> PathBuf {
    let _ = app;
    crate::env::support_dir().join("handoffs.json")
}

fn load_handoffs(app: &AppHandle) -> Vec<HandoffRecord> {
    let Ok(text) = std::fs::read_to_string(handoffs_path(app)) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_handoff(app: &AppHandle, record: &HandoffRecord) -> Result<(), String> {
    let mut items = load_handoffs(app);
    items.retain(|h| h.slug != record.slug);
    items.push(record.clone());
    let text = serde_json::to_string_pretty(&items).map_err(|e| e.to_string())?;
    crate::accounts::write_atomic(&handoffs_path(app), text.as_bytes())
}

pub fn handoff_for_session(app: &AppHandle, slug: &str) -> Option<HandoffRecord> {
    load_handoffs(app).into_iter().find(|h| h.slug == slug)
}

pub fn write_chat_instructions(dir: &Path) -> Result<(), String> {
    let md = dir.join("CLAUDE.md");
    if !md.exists() {
        std::fs::write(&md, crate::CHAT_MD).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn temp_chat_create(id: String) -> Result<crate::temp_chat::CreatedTempChat, String> {
    let created = crate::temp_chat::create(&crate::env::support_dir(), &id)?;
    write_chat_instructions(Path::new(&created.cwd))?;
    Ok(created)
}

#[tauri::command]
pub fn temp_chat_keep(chats: tauri::State<crate::chat::Chats>, id: String) -> Result<(), String> {
    let support = crate::env::support_dir();
    crate::temp_chat::keep(&support, &id)?;
    chats.background_kept(&id);
    // From now on it is a conversation like any other, also when nothing more is said in it.
    if let Some(session) = chats.session_id(&id) {
        crate::conversations::history::remember(&support, &session, &id).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn temp_chat_close(id: String) -> Result<(), String> {
    crate::temp_chat::close(&crate::env::support_dir(), &crate::env::home(), &id)
}

#[tauri::command]
pub fn temp_chat_list() -> Vec<crate::temp_chat::TempChat> {
    crate::temp_chat::list(&crate::env::support_dir())
}

#[tauri::command]
pub fn handoff_for_session_cmd(handle: AppHandle, slug: String) -> Option<HandoffRecord> {
    handoff_for_session(&handle, &slug)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::McpEngine;
    use std::time::Duration;

    #[test]
    fn loose_chat_registration_issues_a_desk_mcp_token_and_claude_config() {
        let tmp = tempfile::tempdir().unwrap();
        let support = tmp.path().join("support");
        let home = tmp.path().join("home");
        let cwd = support.join("rozmowa");
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let host = crate::mcp::test_host(tmp.path());
        let engine = McpEngine::with_timeout(support.clone(), host, true, 50, Duration::from_secs(5));
        let _ = engine.bind_loopback().unwrap();

        let (attached, lease) = engine.register_chat_session(
            "loose-9", "claude", &cwd.to_string_lossy(), &home, &[], crate::chat::Permission::Yolo,
        )
            .unwrap()
            .unwrap();
        assert!(attached.env.iter().any(|(k, _)| k == "DESK_MCP_TOKEN"));
        let cfg = attached.args[0].strip_prefix("--mcp-config=").expect("claude mcp config");
        let text = std::fs::read_to_string(&cfg).unwrap();
        assert!(text.contains("\"desk\""), "{text}");
        assert!(engine.status().active_sessions >= 1);

        drop(lease);
        assert!(!Path::new(cfg).exists());
        assert_eq!(engine.status().active_sessions, 0);
        engine.shutdown();
    }
}
