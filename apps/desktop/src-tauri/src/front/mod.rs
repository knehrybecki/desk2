//! Desk core integration for frontend screen checking (`front-check`).
//!
//! Submodules:
//! - `storage`: 0700/0600 atomic storage in Desk's data folder, same-volume APFS copy placement
//!   via `worktree_disk`, screenshot path validation, 2 GB LRU disk budget, 5 GB min-free check,
//!   worktree map inheritance & removal cleanup.
//! - `baseline`: script/config baseline hashing and safety brake validation for start commands.
//! - `consent`: fast discovery cache, owner consent with script/config SHA-256 tamper detection,
//!   safety brake enforcement on start commands.
//! - `process`: `process_guard` + pipe-EOF SIGKILL watchdog and startup orphan cleanup.
//! - `sanitize`: untrusted page/log sanitization, `<<<DATA ... DATA>>>` framing, prompt builders.
//! - `engine`: Tauri-free `FrontEngine` with `Host` and `Runner` traits for deterministic testing.

pub mod baseline;
pub mod consent;
pub mod engine;
pub mod process;
pub mod sanitize;
pub mod storage;
#[cfg(test)]
mod tests;

pub use engine::{
    DispatchTarget, EngineConfig, FrontEngine, Host, PhoneFrontEventsPage, PhoneFrontProblem,
    PhoneFrontState, RealRunner, RunOutput, RunRequest, Runner, canonical_session_slug,
    crop_problem_image,
};

use front_check::{
    FrontEvent, FrontKind, FrontProject, FrontRunScope, FrontSnapshot, FrontText, SandboxKind,
    SandboxStatus, detect_sandbox_status,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

pub const FRONT_EVENT: &str = "front://event";

/// OS process sandbox availability reported to the UI before the first run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontSandboxInfo {
    pub kind: SandboxKind,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<FrontText>,
}

impl FrontSandboxInfo {
    pub fn from_status(status: SandboxStatus) -> Self {
        let warning = (status.kind == SandboxKind::Unsupported).then(|| FrontText {
            pl: "Ten system nie ma zapory procesu (sandbox-exec ani bwrap). Desk uruchomi serwer projektu na osobnej kopii bez sekretów, ale bez zapory systemu — potwierdź, czy chcesz uruchomić ten projekt.".into(),
            en: "This system has no process sandbox (sandbox-exec or bwrap). Desk will run the project server on a separate copy without secrets, but without an OS process sandbox — confirm before starting this project.".into(),
        });
        Self {
            kind: status.kind,
            detail: status.detail,
            warning,
        }
    }

    pub fn detect() -> Self {
        Self::from_status(detect_sandbox_status())
    }
}

/// Details shown when consent expired because the start command, package.json scripts,
/// or server configuration changed since the owner approved it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontConsentChange {
    pub files: Vec<String>,
    pub diff: String,
    pub previous_start: String,
    pub current_start: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontAutoFixRecord {
    pub problem_id: String,
    pub title: FrontText,
    pub kind: FrontKind,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontAutoFixSummary {
    pub session_id: String,
    pub rounds: u32,
    pub fixed: Vec<FrontAutoFixRecord>,
    pub remaining: usize,
    pub at_ms: u64,
}

/// Desk-side metadata accompanying a `FrontSnapshot` without modifying `packages/protocol/src/front.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<FrontText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_warning: Option<FrontText>,
    pub sandbox: FrontSandboxInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consent_changed: Option<FrontConsentChange>,
    pub auto_fix: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_auto_fix: Option<FrontAutoFixSummary>,
    pub unanswered_requests: usize,
    pub has_mock_config: bool,
    pub preexisting_open_problems: usize,
}

/// Initial state returned by `front_state` and mutating commands.
/// Clients apply `FrontEventBatch` packets with matching `epoch` and `batch.seq > envelope.seq` in order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontStateEnvelope {
    pub epoch: String,
    pub seq: u64,
    pub snapshot: FrontSnapshot,
    pub meta: FrontMeta,
}

/// Ordered ~200 ms event batch emitted on `front://event` to the main window and subscribed phones.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontEventBatch {
    pub epoch: String,
    pub root: String,
    pub dir: String,
    pub seq: u64,
    pub events: Vec<FrontEvent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<FrontMeta>,
}

/// Result of dispatching a fix or mock-preparation task to a session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontFixResult {
    pub session_id: String,
    pub opened_new: bool,
    pub problem_ids: Vec<String>,
}

/// Candidate session with its observed live state, used to select a fix target cleanly (Point 3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SessionCandidate {
    pub slug: String,
    pub state: Option<String>,
    pub instance: u32,
}

/// Pure selector for Point 3:
/// - `ExactOnly(slug)`: accepts ONLY that exact slug when it is open and NOT `"waiting"` for
///   human approval/question. Never falls back to another session.
/// - `FolderOrOpen`: filters out `"waiting"` sessions, prefers `"idle"` / `"error"` / `None`
///   over `"working"` (newest instance first), returning `None` if a new session should be opened.
pub(crate) fn select_dispatch_candidate(
    candidates: &[SessionCandidate],
    target: DispatchTarget<'_>,
) -> Option<String> {
    let is_waiting = |s: &SessionCandidate| s.state.as_deref() == Some("waiting");
    let is_idle_like = |s: &SessionCandidate| {
        matches!(s.state.as_deref(), None | Some("idle") | Some("error"))
    };

    match target {
        DispatchTarget::ExactOnly(want) => {
            let want_slug = canonical_session_slug(want);
            candidates
                .iter()
                .find(|c| c.slug == want_slug && !is_waiting(c))
                .map(|c| c.slug.clone())
        }
        DispatchTarget::FolderOrOpen => {
            let mut eligible: Vec<&SessionCandidate> =
                candidates.iter().filter(|c| !is_waiting(c)).collect();
            eligible.sort_by_key(|c| (usize::from(!is_idle_like(c)), std::cmp::Reverse(c.instance)));
            eligible.into_iter().next().map(|c| c.slug.clone())
        }
    }
}

struct TauriFrontHost {
    app: AppHandle,
}

impl TauriFrontHost {
    fn folder_candidates(&self, cwd_canon: &Path) -> Vec<SessionCandidate> {
        let Some((app_state, chats)) = self
            .app
            .try_state::<crate::App>()
            .zip(self.app.try_state::<crate::chat::Chats>())
        else {
            return Vec::new();
        };
        let hooks = app_state.states(&chats);
        let remote_sessions: Vec<crate::remote::RemoteSession> = app_state
            .tiles(&chats)
            .into_iter()
            .map(|t| t.info)
            .filter(|info| {
                info.agent != "shell"
                    && info.agent != "run"
                    && storage::canonical_path(Path::new(&info.path)) == cwd_canon
            })
            .map(|info| {
                let hook = hooks.iter().find(|h| h.slug == info.slug);
                crate::remote::RemoteSession {
                    state: hook
                        .and_then(|h| serde_json::to_value(h.state).ok()?.as_str().map(Into::into)),
                    last_active_ts: hook.map(|h| h.ts),
                    branch: None,
                    slug: info.slug,
                    path: info.path,
                    agent: info.agent,
                    instance: info.instance,
                }
            })
            .collect();
        if remote_sessions.is_empty() {
            return Vec::new();
        }
        crate::phone_host::with_chat_states(&self.app, remote_sessions)
            .into_iter()
            .map(|s| SessionCandidate {
                slug: s.slug,
                state: s.state,
                instance: s.instance,
            })
            .collect()
    }
}

impl Host for TauriFrontHost {
    fn try_take_slot(&self, id: &str, owner: &str) -> Result<(), crate::heavy::Reason> {
        if let Some(guard) = self.app.try_state::<crate::thermal::Guard>() {
            guard.try_take_desk_test(id, owner)
        } else {
            Ok(())
        }
    }

    fn release_slot(&self, id: &str) {
        if let Some(guard) = self.app.try_state::<crate::thermal::Guard>() {
            guard.release_desk_test(id);
        }
    }

    fn emit(&self, batch: FrontEventBatch) {
        let _ = self.app.emit_to("main", FRONT_EVENT, &batch);
    }

    fn dispatch_to_session(
        &self,
        cwd: &Path,
        target: DispatchTarget<'_>,
        text: &str,
    ) -> Result<(String, bool), String> {
        if self
            .app
            .try_state::<crate::lock::Lock>()
            .is_some_and(|l| l.is_locked())
        {
            return Err(tr!(
                "Desk jest zablokowany — odblokuj go przed wysłaniem zadania.",
                "Desk is locked — unlock it before dispatching a task."
            )
            .into());
        }

        let cwd_canon = storage::canonical_path(cwd);
        let candidates = self.folder_candidates(&cwd_canon);

        match target {
            DispatchTarget::ExactOnly(raw_slug) => {
                let slug = canonical_session_slug(raw_slug);
                let Some(chosen) = select_dispatch_candidate(&candidates, DispatchTarget::ExactOnly(&slug))
                else {
                    return Err(format!(
                        "Target session {slug} is unavailable or waiting for human input"
                    ));
                };
                crate::phone_host::assign(&self.app, &chosen, text)?;
                Ok((chosen, false))
            }
            DispatchTarget::FolderOrOpen => {
                if let Some(chosen) =
                    select_dispatch_candidate(&candidates, DispatchTarget::FolderOrOpen)
                {
                    crate::phone_host::assign(&self.app, &chosen, text)?;
                    return Ok((chosen, false));
                }
                let agent = pick_default_agent(&self.app)?;
                let res = crate::phone_host::start_in(
                    &self.app,
                    cwd_canon.to_string_lossy().into_owned(),
                    agent,
                    Some(text.to_string()),
                    None,
                )?;
                let slug = res["slug"]
                    .as_str()
                    .unwrap_or("new-session")
                    .to_string();
                Ok((slug, true))
            }
        }
    }

    fn ai_limit_exhausted(&self, session_slug: &str) -> bool {
        let slug = canonical_session_slug(session_slug);
        let Some((agent, account)) = crate::phone_host::chat_agent(&self.app, &slug).or_else(|| {
            let app_state = self.app.try_state::<crate::App>()?;
            let chats = self.app.try_state::<crate::chat::Chats>()?;
            app_state
                .tiles(&chats)
                .into_iter()
                .find(|t| t.info.slug == slug)
                .map(|t| (t.info.agent, Some(t.info.account)))
        }) else {
            return false;
        };
        let agent_key = if agent == "antigravity" {
            "agy"
        } else {
            agent.as_str()
        };
        let avail = crate::routing_runtime::current_availability(&[agent_key]);
        crate::routing_runtime::limited(&avail, agent_key, &account.unwrap_or_default(), "-")
            .is_some()
    }
}

fn pick_default_agent(app: &AppHandle) -> Result<String, String> {
    let layout = app
        .try_state::<crate::App>()
        .map(|s| crate::layout::load(&s.layout_path))
        .unwrap_or_default();
    let available = crate::agents::list_available(&layout.agents);
    if !layout.leader_agent.is_empty()
        && available
            .iter()
            .any(|a| a.id == layout.leader_agent && a.installed)
    {
        return Ok(layout.leader_agent);
    }
    for pref in ["claude", "codex", "gemini", "opencode"] {
        if available.iter().any(|a| a.id == pref && a.installed) {
            return Ok(pref.to_string());
        }
    }
    available
        .into_iter()
        .find(|a| a.installed && a.id != "shell")
        .map(|a| a.id)
        .ok_or_else(|| {
            tr!(
                "Brak zainstalowanego agenta do naprawy.",
                "No installed agent is available to fix the issues."
            )
            .into()
        })
}

pub struct AppFront(pub Arc<FrontEngine>);

pub fn setup(app: &AppHandle, support: &Path) {
    let host = Arc::new(TauriFrontHost { app: app.clone() });
    app.manage(AppFront(Arc::new(FrontEngine::new(
        support.to_path_buf(),
        host,
    ))));
}

/// Called whenever Desk removes a git worktree so its front cache, shots, and copies are deleted.
pub fn cleanup_removed_worktree(support_dir: &Path, worktree_cwd: &Path) {
    let _ = storage::cleanup_worktree(support_dir, worktree_cwd);
}

// --------------------------------------------------------- Tauri commands ----

#[tauri::command(async)]
pub fn front_detect(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
) -> Result<Vec<FrontProject>, String> {
    crate::unlocked(&lock)?;
    Ok(front.0.detect(Path::new(&cwd)))
}

#[tauri::command(async)]
pub fn front_state(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<Option<FrontStateEnvelope>, String> {
    crate::unlocked(&lock)?;
    Ok(front.0.state(Path::new(&cwd), dir.as_deref()))
}

#[tauri::command(async)]
pub fn front_allow(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    start_run: Option<bool>,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .allow(Path::new(&cwd), dir.as_deref(), start_run.unwrap_or(true))
}

#[tauri::command(async)]
pub fn front_run(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    scope: FrontRunScope,
    changed_files: Option<Vec<String>>,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    front.0.run(
        Path::new(&cwd),
        dir.as_deref(),
        scope,
        changed_files.unwrap_or_default(),
    )
}

#[tauri::command(async)]
pub fn front_stop(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<bool, String> {
    crate::unlocked(&lock)?;
    Ok(front.0.stop(Path::new(&cwd), dir.as_deref()))
}

#[tauri::command(async)]
pub fn front_keep(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    problem_id: String,
    kept: bool,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .set_kept(Path::new(&cwd), dir.as_deref(), &problem_id, kept)
}

#[tauri::command(async)]
pub fn front_shot(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    name: String,
    thumb: Option<bool>,
) -> Result<String, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .shot(Path::new(&cwd), dir.as_deref(), &name, thumb.unwrap_or(false))
}

#[tauri::command(async)]
pub fn front_fix(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    problem_ids: Vec<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .fix_problems(Path::new(&cwd), dir.as_deref(), &problem_ids)
}

#[tauri::command(async)]
pub fn front_fix_start(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    front.0.fix_start(Path::new(&cwd), dir.as_deref())
}

#[tauri::command(async)]
pub fn front_prepare_mocks(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    front.0.prepare_mocks(Path::new(&cwd), dir.as_deref())
}
