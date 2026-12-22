//! Desk's agent browser has private profiles (blank or copied from installed
//! Chromium browsers) and stable local DevTools ports bound only to 127.0.0.1.
//! The webview never supplies paths, executable names or URLs.

pub(crate) mod cdp;
pub(crate) mod login;
mod process;
pub(crate) mod profiles;

use crate::accounts::{browser_mcp, with_store_lock, write_atomic};
use crate::browser::{self, Browser};
use crate::{agents, env, layout};
use process::{Running, TrackedBrowser, reserve};
use profiles::{
    BotBrowserSession, DeskProfileView, DiscoveredProfile, StoredProfile, canonical_bot_profile_id,
    copy_cookie_store, copy_profile_atomic, desk_profile_dir, discover_sources,
    ensure_agent_browser_path, inspect_manual_source_folder, now_ms, platform_id,
    prepare_bot_profile, reject_link, sanitize_bot_id, unique_profile_id,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const STORE_LOCK: &str = "agent-browser.json";
const SOURCE_PROBE_TTL_WINDOWS: Duration = Duration::from_secs(30);

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Settings {
    enabled: bool,
    /// Dedicated loopback DevTools port for the manual blank profile only.
    port: u16,
    default_profile: Option<String>,
    profiles: Vec<StoredProfile>,
    /// Dedicated isolated browser sessions for Desk bots (`bot:<botId>`).
    bot_sessions: Vec<BotBrowserSession>,
    /// Browsers launched by Desk GUI or CLI (pid + ws + profile + user-data-dir).
    launched: Vec<TrackedBrowser>,
}

impl Settings {
    fn load(support: &Path) -> Result<Self, String> {
        let path = support.join(STORE_LOCK);
        reject_link(&path).map_err(|e| e.to_string())?;
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn save(&self, support: &Path) -> Result<(), String> {
        let path = support.join(STORE_LOCK);
        reject_link(&path).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        write_atomic(&path, &bytes)
    }

    fn allocate_port(&self) -> Result<u16, String> {
        let used: HashSet<u16> = std::iter::once(self.port)
            .chain(self.profiles.iter().map(|p| p.port))
            .chain(self.bot_sessions.iter().map(|b| b.port))
            .filter(|&p| p != 0)
            .collect();
        for _ in 0..16 {
            let candidate = reserve(0)?.local_addr().map_err(|e| e.to_string())?.port();
            if !used.contains(&candidate) {
                return Ok(candidate);
            }
        }
        Err(tr!(
            "Nie udało się przydzielić wolnego portu na 127.0.0.1.",
            "Could not allocate a free port on 127.0.0.1."
        )
        .into())
    }

    fn ensure_port(&mut self) -> Result<(u16, bool), String> {
        if self.port == 0 {
            self.port = self.allocate_port()?;
            return Ok((self.port, true));
        }
        Ok((self.port, false))
    }

    fn ensure_profile_port(&mut self, profile_id: &str) -> Result<(u16, bool), String> {
        let current = self
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .map(|p| p.port)
            .ok_or_else(|| {
                tr!(
                    "Nie znaleziono wybranego profilu Desk.",
                    "Selected Desk profile was not found."
                )
                .to_string()
            })?;
        let collision = current == 0
            || current == self.port
            || self
                .profiles
                .iter()
                .any(|p| p.id != profile_id && p.port == current)
            || self.bot_sessions.iter().any(|b| b.port == current);
        if !collision {
            return Ok((current, false));
        }
        let port = self.allocate_port()?;
        if let Some(p) = self.profiles.iter_mut().find(|p| p.id == profile_id) {
            p.port = port;
        }
        Ok((port, true))
    }

    fn ensure_bot_session(
        &mut self,
        raw_bot_id: &str,
        bot_name: Option<&str>,
    ) -> Result<(BotBrowserSession, bool), String> {
        let (canonical_id, safe_bot_id) = canonical_bot_profile_id(raw_bot_id)?;
        let clean_name = bot_name.map(str::trim).filter(|s| !s.is_empty());
        if let Some(idx) = self.bot_sessions.iter().position(|b| b.id == canonical_id) {
            let current_port = self.bot_sessions[idx].port;
            let collision = current_port == 0
                || current_port == self.port
                || self.profiles.iter().any(|p| p.port == current_port)
                || self
                    .bot_sessions
                    .iter()
                    .enumerate()
                    .any(|(i, b)| i != idx && b.port == current_port);
            let mut dirty = false;
            if collision {
                let port = self.allocate_port()?;
                self.bot_sessions[idx].port = port;
                dirty = true;
            }
            if let Some(name) = clean_name
                && self.bot_sessions[idx].name != name
            {
                self.bot_sessions[idx].name = name.to_string();
                dirty = true;
            }
            return Ok((self.bot_sessions[idx].clone(), dirty));
        }
        let port = self.allocate_port()?;
        let created = BotBrowserSession {
            id: canonical_id,
            bot_id: safe_bot_id.clone(),
            name: clean_name
                .map(str::to_string)
                .unwrap_or_else(|| safe_bot_id.clone()),
            browser: None,
            port,
            created_ms: now_ms(),
        };
        self.bot_sessions.push(created.clone());
        Ok((created, true))
    }

    fn find_bot_session_by_any_id(&self, raw: &str) -> Option<&BotBrowserSession> {
        if let Some(rest) = raw.strip_prefix("bot:")
            && let Ok(safe) = sanitize_bot_id(rest)
        {
            let cid = format!("bot:{safe}");
            return self.bot_sessions.iter().find(|b| b.id == cid);
        }
        if let Some(rest) = raw.strip_prefix("bot-")
            && let Ok(safe) = sanitize_bot_id(rest)
        {
            let cid = format!("bot:{safe}");
            return self.bot_sessions.iter().find(|b| b.id == cid);
        }
        None
    }

    fn upsert_launched(&mut self, entry: TrackedBrowser) {
        self.launched.retain(|l| l.profile_id != entry.profile_id);
        self.launched.push(entry);
    }
}

/// Serialize every load-modify-save of `agent-browser.json` across GUI threads
/// and CLI processes. Never nest another `with_store_lock` call inside `f`.
fn with_settings_lock<T>(
    support: &Path,
    f: impl FnOnce(&mut Settings) -> Result<(T, bool), String>,
) -> Result<T, String> {
    with_store_lock(support, STORE_LOCK, || {
        let mut settings = Settings::load(support)?;
        let (value, dirty) = f(&mut settings)?;
        if dirty {
            settings.save(support)?;
        }
        Ok(value)
    })
}

fn load_settings_locked(support: &Path) -> Result<Settings, String> {
    with_store_lock(support, STORE_LOCK, || Settings::load(support))
}

/// Every imported profile (including the default) always keeps its own port;
/// `settings.port` is reserved exclusively for the unimported blank profile.
fn effective_port(settings: &mut Settings, profile_id: Option<&str>) -> Result<(u16, bool), String> {
    match profile_id {
        None => settings.ensure_port(),
        Some(id) => settings.ensure_profile_port(id),
    }
}

fn resolve_desk_exe_for(
    is_linux: bool,
    appimage_env: Option<&OsStr>,
    current_exe: Option<PathBuf>,
) -> Option<PathBuf> {
    if is_linux
        && let Some(raw) = appimage_env.filter(|v| !v.is_empty())
    {
        let path = PathBuf::from(raw);
        // On Linux AppImage, `current_exe()` points under `/tmp/.mount_*`, which vanishes on exit.
        if path.is_absolute() && path.is_file() {
            return Some(path);
        }
    }
    current_exe
}

fn desk_exe() -> Option<PathBuf> {
    let appimage = std::env::var_os("APPIMAGE");
    resolve_desk_exe_for(
        cfg!(target_os = "linux"),
        appimage.as_deref(),
        std::env::current_exe().ok(),
    )
}

fn should_probe_sources(is_windows: bool, force: bool, cache_age: Option<Duration>) -> bool {
    if force || !is_windows {
        return true;
    }
    cache_age.is_none_or(|age| age >= SOURCE_PROBE_TTL_WINDOWS)
}

fn name(browser: &Browser) -> &'static str {
    // browser::find also accepts Chromium as the Chrome fallback on Linux.
    if cfg!(target_os = "linux")
        && browser
            .path
            .file_name()
            .is_some_and(|p| p.to_string_lossy().starts_with("chromium"))
    {
        "Chromium"
    } else {
        browser.name
    }
}

fn profile_path(support: &Path, browser: &Browser) -> PathBuf {
    support
        .join("agent-browser")
        .join(name(browser).to_ascii_lowercase())
}

fn prepare_profile(support: &Path, browser: &Browser) -> Result<PathBuf, String> {
    let sub = name(browser).to_ascii_lowercase();
    let default_dir = ensure_agent_browser_path(support, &[&sub, "Default"]).map_err(|e| {
        tr!(
            format!("Nie można utworzyć prywatnego profilu Desk. {e}"),
            format!("Cannot create a private Desk profile. {e}")
        )
    })?;
    let profile = default_dir
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| profile_path(support, browser));
    std::path::absolute(profile).map_err(|e| e.to_string())
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Profile {
    Empty,
    SigningIn,
    Incomplete,
    Pending,
    Shared,
}

// This records permission to use a manually prepared blank profile. It makes no
// claim about any website session. Never inspect a browser's cookie store here
// (only `login.rs` reads cookies: of one site, when the person signs in there).
fn marker(profile: &Path) -> PathBuf {
    profile.join("Default").join(".desk-access")
}

fn profile_state(profile: &Path) -> Result<Profile, String> {
    let path = marker(profile);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Profile::Empty),
        Err(e) => return Err(e.to_string()),
        Ok(meta) if !meta.is_file() || meta.len() > 7 => return Ok(Profile::Incomplete),
        Ok(_) => {}
    }
    if !profile.join("Default").join("Preferences").is_file() {
        return Ok(Profile::Incomplete);
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    Ok(if bytes == b"shared" {
        Profile::Shared
    } else {
        Profile::Pending
    })
}

fn unavailable_reason(browser_id: &str, source_dir: Option<&Path>, profile_name: &str) -> String {
    let bname = browser::display_name_for_source(browser_id, source_dir);
    tr!(
        format!(
            "Profil „{profile_name}” wymaga przeglądarki {bname}, która nie jest zainstalowana (klucz szyfrowania należy do tej przeglądarki)."
        ),
        format!(
            "Profile “{profile_name}” requires {bname}, which is not installed (its encryption key belongs to that browser)."
        )
    )
}

fn stored_profile_available(support: &Path, p: &StoredProfile) -> bool {
    browser::find_exact_for_source(&p.browser, Some(&p.source_dir)).is_some()
        && desk_profile_dir(support, &p.id).is_ok_and(|d| reject_link(&d).is_ok() && d.is_dir())
}

/// Target session addressed by the embedded multi-session Desk Browser.
#[derive(Debug, Clone, PartialEq, Eq)]
enum EmbedTarget {
    /// Built-in blank Desk profile (`id = "desk"`, tracked key `None`).
    Desk,
    /// Imported browser profile from `settings.profiles`.
    Imported(String),
    /// Per-bot isolated browser session (`id = "bot:<safe_bot_id>"`).
    Bot { id: String, safe_bot_id: String },
}

impl EmbedTarget {
    fn tracked_key(&self) -> Option<String> {
        match self {
            Self::Desk => None,
            Self::Imported(id) => Some(id.clone()),
            Self::Bot { id, .. } => Some(id.clone()),
        }
    }

    fn session_id(&self) -> String {
        match self {
            Self::Desk => "desk".to_string(),
            Self::Imported(id) => id.clone(),
            Self::Bot { id, .. } => id.clone(),
        }
    }
}

fn resolve_embed_target(settings: &Settings, profile_id: Option<&str>) -> Result<EmbedTarget, String> {
    let raw = profile_id.map(str::trim).filter(|s| !s.is_empty());
    match raw {
        None => match settings.default_profile.as_deref() {
            Some(id) => Ok(EmbedTarget::Imported(id.to_string())),
            None => Ok(EmbedTarget::Desk),
        },
        Some("desk") => Ok(EmbedTarget::Desk),
        Some(r) if r.starts_with("bot:") => {
            let (id, safe_bot_id) = canonical_bot_profile_id(r)?;
            Ok(EmbedTarget::Bot { id, safe_bot_id })
        }
        Some(r) => {
            if settings.profiles.iter().any(|p| p.id == r) {
                return Ok(EmbedTarget::Imported(r.to_string()));
            }
            if let Some(bot) = settings.find_bot_session_by_any_id(r) {
                return Ok(EmbedTarget::Bot {
                    id: bot.id.clone(),
                    safe_bot_id: bot.bot_id.clone(),
                });
            }
            Err(tr!(
                "Nie znaleziono wybranego profilu Desk.",
                "Selected Desk profile was not found."
            )
            .into())
        }
    }
}

fn find_embed_browser(pref: &str) -> Option<Browser> {
    if pref.is_empty() || pref == "auto" {
        browser::find_any_chromium().or_else(|| browser::find(pref))
    } else {
        browser::find(pref)
    }
}

fn find_bot_browser(pinned: Option<&str>, pref: &str) -> Option<Browser> {
    if let Some(b) = pinned.and_then(browser::find_exact) {
        return Some(b);
    }
    if !pref.is_empty() && pref != "auto" && pref != "system" {
        if let Some(b) = browser::find(pref) {
            return Some(b);
        }
    }
    browser::find_any_chromium()
}

/// Resolve the browser, user-data dir, profile directory name and Desk profile id.
/// Imported profiles enforce the exact same-browser rule and never fall back.
fn resolve_launch_target(
    support: &Path,
    settings: &Settings,
    pref: &str,
    explicit_id: Option<&str>,
) -> Result<(Browser, PathBuf, String, Option<String>), String> {
    let target_id = explicit_id.or(settings.default_profile.as_deref());
    if let Some(id) = target_id {
        let stored = settings.profiles.iter().find(|p| p.id == id).ok_or_else(|| {
            tr!(
                "Nie znaleziono wybranego profilu Desk.",
                "Selected Desk profile was not found."
            )
            .to_string()
        })?;
        let browser = browser::find_exact_for_source(&stored.browser, Some(&stored.source_dir))
            .ok_or_else(|| unavailable_reason(&stored.browser, Some(&stored.source_dir), &stored.name))?;
        let dir = desk_profile_dir(support, &stored.id)?;
        reject_link(&dir).map_err(|e| {
            tr!(
                format!("Nie można użyć przekierowanego folderu profilu Desk. {e}"),
                format!("Refusing to use a redirected Desk profile folder. {e}")
            )
        })?;
        ensure_agent_browser_path(support, &["profiles", &stored.id, &stored.folder]).map_err(|e| {
            tr!(
                format!("Nie można otworzyć prywatnego profilu Desk. {e}"),
                format!("Cannot open the private Desk profile. {e}")
            )
        })?;
        let abs = std::path::absolute(dir).map_err(|e| e.to_string())?;
        return Ok((browser, abs, stored.folder.clone(), Some(stored.id.clone())));
    }
    // When no specific profile or browser preference is pinned, prefer standard
    // Chrome/Brave/Chromium for Desk's built-in headless engine so Desk never
    // unexpectedly spawns the standalone BrowserOS desktop app.
    let browser = find_embed_browser(pref).ok_or_else(|| {
        tr!(
            "Nie znaleziono wybranej przeglądarki. Zainstaluj Chrome, Brave, Edge, Arc lub BrowserOS.",
            "Selected browser unavailable. Install Chrome, Brave, Edge, Arc or BrowserOS."
        )
        .to_string()
    })?;
    let profile = prepare_profile(support, &browser)?;
    Ok((browser, profile, "Default".to_string(), None))
}

/// Use the latest explicitly shared and installed profiles (plus bot isolated
/// browser sessions when enabled or running) when a new tile opens, instead of
/// registering app-bundle paths in every CLI's user config.
pub(crate) fn tile_mcp_specs(support: &Path) -> Vec<crate::claude_import::McpSpec> {
    let Ok(settings) = Settings::load(support) else {
        return Vec::new();
    };
    if !browser_mcp::package_ready(support) {
        return Vec::new();
    }
    let Some(exe) = desk_exe().filter(|p| p.is_absolute() && p.is_file()) else {
        return Vec::new();
    };
    let mut profiles: Vec<browser_mcp::ProfileMcpTarget> = Vec::new();
    let default_available = if settings.enabled {
        profiles.extend(
            settings
                .profiles
                .iter()
                .filter(|p| stored_profile_available(support, p))
                .map(|p| browser_mcp::ProfileMcpTarget {
                    id: p.id.clone(),
                    exe: exe.clone(),
                }),
        );
        match settings.default_profile.as_deref() {
            Some(id) => profiles.iter().any(|p| p.id == id),
            // The unimported browser is only shareable when already Desk-launched.
            None => settings
                .launched
                .iter()
                .any(|track| track.profile_id.is_none() && !track.ws.is_empty()),
        }
    } else {
        false
    };

    let any_chromium = browser::find_any_chromium().is_some();
    for bot in &settings.bot_sessions {
        let bot_running = settings.launched.iter().any(|l| {
            l.profile_id.as_deref() == Some(bot.id.as_str()) && !l.ws.is_empty() && l.port != 0
        });
        if !settings.enabled && !bot_running {
            continue;
        }
        let bot_available = bot
            .browser
            .as_deref()
            .and_then(browser::find_exact)
            .is_some()
            || any_chromium;
        if bot_available {
            profiles.push(browser_mcp::ProfileMcpTarget {
                id: format!("bot-{}", bot.bot_id),
                exe: exe.clone(),
            });
        }
    }

    if !default_available && profiles.is_empty() {
        return Vec::new();
    }
    browser_mcp::session_specs(&exe, default_available, &profiles)
}

fn profile_views(
    settings: &Settings,
    running: &HashMap<Option<String>, Running>,
) -> Vec<DeskProfileView> {
    settings
        .profiles
        .iter()
        .map(|p| {
            let available = browser::find_exact_for_source(&p.browser, Some(&p.source_dir)).is_some();
            let active = running.contains_key(&Some(p.id.clone()))
                || settings
                    .launched
                    .iter()
                    .any(|l| l.profile_id.as_deref() == Some(p.id.as_str()));
            DeskProfileView {
                id: p.id.clone(),
                name: p.name.clone(),
                browser: p.browser.clone(),
                browser_name: browser::display_name_for_source(&p.browser, Some(&p.source_dir)),
                folder: p.folder.clone(),
                email: p.email.clone(),
                avatar: p.avatar.clone(),
                extension_count: p.extension_count,
                last_refresh_ms: p.last_refresh_ms,
                is_default: settings.default_profile.as_deref() == Some(p.id.as_str()),
                active,
                available,
                unavailable_reason: (!available)
                    .then(|| unavailable_reason(&p.browser, Some(&p.source_dir), &p.name)),
                cookies_only: p.cookies_only,
            }
        })
        .collect()
}

fn map_discovered_views(
    records: &[profiles::SourceRecord],
    settings: &Settings,
) -> Vec<DiscoveredProfile> {
    records
        .iter()
        .map(|r| {
            let already_imported = !r.access_blocked
                && settings.profiles.iter().any(|p| {
                    p.browser == r.browser && p.source_dir == r.source_dir && p.folder == r.folder
                });
            DiscoveredProfile {
                source_id: r.source_id.clone(),
                browser: r.browser.clone(),
                browser_name: r.browser_name.to_string(),
                folder: r.folder.clone(),
                name: r.name.clone(),
                email: r.email.clone(),
                avatar: r.avatar.clone(),
                extension_count: r.extension_count,
                browser_installed: r.browser_installed,
                locked: r.locked,
                already_imported,
                access_blocked: r.access_blocked,
            }
        })
        .collect()
}

fn first_available_fallback(settings: &Settings) -> Option<String> {
    settings
        .profiles
        .iter()
        .find(|p| browser::find_exact_for_source(&p.browser, Some(&p.source_dir)).is_some())
        .map(|p| p.id.clone())
}

#[derive(Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Enable,
    Disable,
    Install,
    SignIn,
    Share,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    browser: Option<&'static str>,
    browser_use: bool,
    agents: browser_mcp::Installed,
    npx_available: bool,
    profile: Profile,
    cookies_ready: bool,
    platform: &'static str,
    default_profile: Option<String>,
    profiles: Vec<DeskProfileView>,
    source_profiles: Vec<DiscoveredProfile>,
    issue: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActionOutcome {
    status: Status,
    changed: bool,
    message: Option<String>,
}

#[derive(Default)]
struct Session {
    /// Active Desk-owned browser processes keyed by tracked profile id:
    /// `None` = main Desk blank profile, `Some("<id>")` = imported profile,
    /// `Some("bot:<safe_bot_id>")` = isolated bot browser session.
    running: HashMap<Option<String>, Running>,
    issue: Option<String>,
    exiting: bool,
    cached_sources: Option<(Instant, Vec<profiles::SourceRecord>)>,
}

impl Session {
    fn reap(&mut self, support: &Path) -> Result<(), String> {
        let mut dead_keys: Vec<(Option<String>, u32, bool)> = Vec::new();
        for (key, running) in self.running.iter_mut() {
            if !running.alive()? {
                dead_keys.push((key.clone(), running.pid(), !running.private()));
            }
        }
        for (key, _, _) in &dead_keys {
            self.running.remove(key);
        }
        let still_running_gui = self.running.values().any(|r| !r.private());
        let snapshot = with_settings_lock(support, |settings| {
            let mut dirty = false;
            if !dead_keys.is_empty() {
                for (_, pid, _) in &dead_keys {
                    let before = settings.launched.len();
                    settings.launched.retain(|l| l.pid != *pid);
                    if settings.launched.len() != before {
                        dirty = true;
                    }
                }
                let any_turn_off = dead_keys.iter().any(|(_, _, turn_off)| *turn_off);
                let any_other_live = still_running_gui
                    || settings.launched.iter().any(|l| !l.ws.is_empty() && l.port != 0);
                // A manual quit of the last shared browser turns off restoration.
                // Desk's own exit calls stop_all_browsers(..., false, false) and preserves `enabled`.
                if any_turn_off && !any_other_live && settings.enabled {
                    settings.enabled = false;
                    dirty = true;
                }
            }
            Ok((settings.launched.clone(), dirty))
        })?;
        if snapshot.is_empty() {
            return Ok(());
        }
        let dead: Vec<(u32, u16, String)> = snapshot
            .into_iter()
            .filter(|entry| !process::is_tracked_alive(entry))
            .map(|e| (e.pid, e.port, e.ws))
            .collect();
        if !dead.is_empty() {
            with_settings_lock(support, |settings| {
                let before = settings.launched.len();
                settings
                    .launched
                    .retain(|l| !dead.iter().any(|(pid, port, ws)| l.pid == *pid && l.port == *port && l.ws == *ws));
                Ok(((), settings.launched.len() != before))
            })?;
        }
        Ok(())
    }

    fn stop_all_browsers(
        &mut self,
        support: &Path,
        disable: bool,
        stop_private: bool,
    ) -> Result<(), String> {
        let keys_to_take: Vec<Option<String>> = self
            .running
            .iter()
            .filter(|(_, r)| stop_private || !r.private())
            .map(|(k, _)| k.clone())
            .collect();
        let mut taken: Vec<Running> = Vec::with_capacity(keys_to_take.len());
        for k in keys_to_take {
            if let Some(r) = self.running.remove(&k) {
                taken.push(r);
            }
        }
        let launched = with_settings_lock(support, |settings| {
            let dirty = disable && settings.enabled;
            if disable {
                settings.enabled = false;
            }
            let list: Vec<TrackedBrowser> = settings
                .launched
                .iter()
                .filter(|l| stop_private || !l.ws.is_empty())
                .cloned()
                .collect();
            Ok((list, dirty))
        })?;

        let mut first_err: Option<String> = None;
        for mut running in taken {
            let pid = running.pid();
            let res = if stop_private {
                running.stop_any()
            } else {
                running.stop()
            };
            if let Err(e) = res {
                if first_err.is_none() {
                    first_err = Some(e);
                }
            } else {
                let _ = with_settings_lock(support, |settings| {
                    let before = settings.launched.len();
                    settings.launched.retain(|l| l.pid != pid);
                    Ok(((), settings.launched.len() != before))
                });
            }
        }
        let mut stopped: Vec<(u32, u16, String)> = Vec::new();
        for entry in launched {
            match process::stop_tracked(&entry) {
                Ok(()) => stopped.push((entry.pid, entry.port, entry.ws)),
                Err(e) if first_err.is_none() => first_err = Some(e),
                Err(_) => {}
            }
        }
        if !stopped.is_empty() {
            with_settings_lock(support, |settings| {
                let before = settings.launched.len();
                settings.launched.retain(|l| {
                    !stopped
                        .iter()
                        .any(|(pid, port, ws)| l.pid == *pid && l.port == *port && l.ws == *ws)
                });
                Ok(((), settings.launched.len() != before))
            })?;
        }
        match first_err {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    fn stop_profile_browsers(
        &mut self,
        support: &Path,
        profile_id: Option<&str>,
        disable_if_default: bool,
    ) -> Result<bool, String> {
        let key = profile_id.map(str::to_string);
        let mut taken = self.running.remove(&key);
        let launched = with_settings_lock(support, |settings| {
            let list: Vec<TrackedBrowser> = settings
                .launched
                .iter()
                .filter(|l| l.profile_id.as_deref() == profile_id)
                .cloned()
                .collect();
            Ok((list, false))
        })?;
        let mut stopped_any = false;
        let mut stopped: Vec<(u32, u16, String)> = Vec::new();
        if let Some(mut running) = taken.take() {
            running.stop_any()?;
            stopped_any = true;
        }
        for entry in launched {
            if process::is_tracked_alive(&entry) {
                stopped_any = true;
            }
            process::stop_tracked(&entry)?;
            stopped.push((entry.pid, entry.port, entry.ws));
        }
        if !stopped.is_empty() || (disable_if_default && stopped_any) {
            let has_other_running = !self.running.is_empty();
            with_settings_lock(support, |settings| {
                let mut dirty = false;
                if !stopped.is_empty() {
                    let before = settings.launched.len();
                    settings.launched.retain(|l| {
                        !stopped
                            .iter()
                            .any(|(pid, port, ws)| l.pid == *pid && l.port == *port && l.ws == *ws)
                    });
                    if settings.launched.len() != before {
                        dirty = true;
                    }
                }
                if disable_if_default
                    && stopped_any
                    && !has_other_running
                    && settings.default_profile.as_deref() == profile_id
                    && settings.enabled
                {
                    settings.enabled = false;
                    dirty = true;
                }
                Ok(((), dirty))
            })?;
        }
        Ok(stopped_any)
    }

    fn apply(&mut self, support: &Path, _home: &Path, pref: &str, action: Action) -> Result<(), String> {
        self.reap(support)?;
        self.cached_sources = None;
        if action == Action::Disable {
            self.stop_all_browsers(support, true, true)?;
            self.issue = None;
            return Ok(());
        }
        if action == Action::Install {
            return with_settings_lock(support, |settings| {
                let (_, changed) = settings.ensure_port()?;
                Ok(((), changed))
            });
        }
        if self.exiting {
            return Err(tr!("Najpierw zamknij przeglądarkę Desk.", "Close the Desk browser first.").into());
        }
        let (browser, profile, folder, target_id, port) = with_settings_lock(support, |settings| {
            let (browser, profile, folder, target_id) =
                resolve_launch_target(support, settings, pref, None)?;
            if action == Action::SignIn {
                // Disable restart before opening a profile with no debugging.
                settings.enabled = false;
                Ok(((browser, profile, folder, target_id, 0u16), true))
            } else {
                let (port, dirty) = effective_port(settings, target_id.as_deref())?;
                Ok(((browser, profile, folder, target_id, port), dirty))
            }
        })?;
        if self.running.contains_key(&target_id) {
            return Err(tr!("Najpierw zamknij przeglądarkę Desk.", "Close the Desk browser first.").into());
        }

        if action == Action::SignIn {
            // Ensure no leftover CLI browser holds the same profile open.
            self.stop_profile_browsers(support, target_id.as_deref(), false)?;
            if target_id.is_none() {
                write_atomic(&marker(&profile), b"pending")?;
            }
            let running = Running::start(browser, &profile, &folder, None)?;
            let tracked = TrackedBrowser {
                profile_id: target_id.clone(),
                user_data_dir: profile,
                pid: running.pid(),
                port: 0,
                ws: String::new(),
            };
            if let Err(e) = with_settings_lock(support, |settings| {
                settings.enabled = false;
                settings.upsert_launched(tracked);
                Ok(((), true))
            }) {
                let mut r = running;
                let _ = r.stop_any();
                return Err(e);
            }
            self.running.insert(target_id, running);
        } else {
            let pending = if target_id.is_none() {
                let state = profile_state(&profile)?;
                if state == Profile::Incomplete {
                    return Err(tr!(
                        "Brak zapisanego profilu Desk. Otwórz profil i zamknij przeglądarkę po zalogowaniu.",
                        "No saved Desk profile. Open the profile and quit the browser after signing in."
                    )
                    .into());
                }
                let p = state == Profile::Pending;
                if p != (action == Action::Share) {
                    return Err(tr!(
                        "Sprawdź profil Desk i potwierdź udostępnienie w kroku 2.",
                        "Check the Desk profile and confirm sharing in step 2."
                    )
                    .into());
                }
                p
            } else {
                if action == Action::Share {
                    return Err(tr!(
                        "Wybrany profil Desk jest już gotowy do użycia.",
                        "The selected Desk profile is already ready to use."
                    )
                    .into());
                }
                false
            };
            // Stop any detached CLI browser on this profile before starting Desk's owned child.
            self.stop_profile_browsers(support, target_id.as_deref(), false)?;
            let mut running = Running::start_headless(browser, &profile, &folder, port)?;
            let ws = running
                .debugger_info()
                .map(|(_, ws)| ws.to_string())
                .unwrap_or_default();
            let tracked = TrackedBrowser {
                profile_id: target_id.clone(),
                user_data_dir: profile.clone(),
                pid: running.pid(),
                port,
                ws,
            };
            let persist = with_settings_lock(support, |settings| {
                if pending {
                    write_atomic(&marker(&profile), b"shared")?;
                }
                settings.enabled = true;
                settings.upsert_launched(tracked);
                Ok(((), true))
            });
            if let Err(e) = persist {
                running.stop()?;
                return Err(e);
            }
            self.running.insert(target_id, running);
        }
        self.issue = None;
        Ok(())
    }

    fn import_cookies(
        &mut self,
        support: &Path,
        home: &Path,
        pref: &str,
        source_id: Option<&str>,
    ) -> Result<String, String> {
        self.reap(support)?;
        self.cached_sources = None;
        let sources = discover_sources(home);
        let picked = match source_id.filter(|s| !s.is_empty()) {
            Some(id) => sources.into_iter().find(|r| r.source_id == id),
            None => {
                let preferred = browser::find(pref).map(|b| browser::id_of(&b));
                let found = preferred.and_then(|bid| {
                    sources
                        .iter()
                        .find(|r| r.browser == bid && r.browser_installed && r.folder == "Default")
                        .cloned()
                });
                match found {
                    Some(r) => Some(r),
                    None => sources
                        .into_iter()
                        .find(|r| r.browser_installed && r.folder == "Default"),
                }
            }
        }
        .ok_or_else(|| {
            tr!(
                "Nie znaleziono profilu źródłowego (Chrome, Brave lub BrowserOS). Zamknij przeglądarkę albo zaloguj się ręcznie w profilu Desk.",
                "Could not find a source profile (Chrome, Brave or BrowserOS). Close the browser or sign in manually in the Desk profile."
            )
            .to_string()
        })?;
        if !picked.browser_installed {
            return Err(unavailable_reason(&picked.browser, Some(&picked.source_dir), &picked.name));
        }
        let id = with_settings_lock(support, |settings| {
            let existing = settings.profiles.iter().find(|p| {
                p.cookies_only
                    && p.browser == picked.browser
                    && p.source_dir == picked.source_dir
                    && p.folder == picked.folder
            });
            let id = match existing {
                Some(p) => p.id.clone(),
                None => unique_profile_id(&picked.browser, &picked.name, &picked.folder, &settings.profiles),
            };
            Ok((id, false))
        })?;
        // Shut down any running/tracked copy of this profile before replacing it.
        self.stop_profile_browsers(support, Some(&id), true)?;
        let dest = desk_profile_dir(support, &id)?;
        copy_cookie_store(&picked.source_dir, &picked.folder, &dest, picked.browser_name)?;
        let ext_count = profiles::count_extensions(&dest.join(&picked.folder));
        let became_default = with_settings_lock(support, |settings| {
            if let Some(p) = settings.profiles.iter_mut().find(|p| p.id == id) {
                p.name = picked.name.clone();
                p.email = picked.email.clone();
                p.avatar = picked.avatar.clone();
                p.extension_count = ext_count;
                p.last_refresh_ms = now_ms();
            } else {
                let port = settings.allocate_port()?;
                settings.profiles.push(StoredProfile {
                    id: id.clone(),
                    name: picked.name.clone(),
                    browser: picked.browser.clone(),
                    folder: picked.folder.clone(),
                    email: picked.email.clone(),
                    avatar: picked.avatar.clone(),
                    source_dir: picked.source_dir.clone(),
                    port,
                    extension_count: ext_count,
                    last_refresh_ms: now_ms(),
                    cookies_only: true,
                });
            }
            // Imports never flip `settings.enabled` on.
            let became_default = settings.default_profile.is_none();
            if became_default {
                settings.default_profile = Some(id.clone());
            }
            Ok((became_default, true))
        })?;
        let stopped_blank = if became_default {
            let stopped = self.stop_profile_browsers(support, None, false)?;
            if stopped {
                with_settings_lock(support, |settings| {
                    let dirty = settings.enabled;
                    settings.enabled = false;
                    Ok(((), dirty))
                })?;
            }
            stopped
        } else {
            false
        };
        self.issue = None;
        let mut message = tr!(
            format!(
                "Skopiowano ciasteczka z profilu „{}” ({}). Pamiętaj: wartości nie są odczytywane ani wysyłane.",
                picked.name, picked.browser_name
            ),
            format!(
                "Copied cookies from profile “{}” ({}). Values are never read or sent.",
                picked.name, picked.browser_name
            )
        );
        if stopped_blank {
            message.push(' ');
            message.push_str(tr!(
                "Zatrzymano działający pusty profil Desk — włącz przeglądarkę ponownie, aby użyć zaimportowanego profilu.",
                "Stopped the running blank Desk profile — turn the browser back on to use the imported profile."
            ));
        }
        Ok(message)
    }

    fn import_profiles(
        &mut self,
        support: &Path,
        home: &Path,
        source_ids: &[String],
    ) -> Result<String, String> {
        self.reap(support)?;
        self.cached_sources = None;
        let mut seen = HashSet::new();
        let wanted: Vec<&str> = source_ids
            .iter()
            .map(String::as_str)
            .filter(|id| !id.is_empty() && seen.insert(*id))
            .collect();
        if wanted.is_empty() {
            return Err(tr!(
                "Wybierz co najmniej jeden profil do zaimportowania.",
                "Select at least one profile to import."
            )
            .into());
        }
        let sources = discover_sources(home);
        let mut picked = Vec::with_capacity(wanted.len());
        for id in &wanted {
            let record = sources.iter().find(|r| r.source_id == *id).ok_or_else(|| {
                tr!(
                    "Jeden z wybranych profili źródłowych nie jest już dostępny.",
                    "One of the selected source profiles is no longer available."
                )
                .to_string()
            })?;
            if record.access_blocked {
                return Err(tr!(
                    format!(
                        "macOS blokuje odczyt profilu {}. Otwórz Pełny dostęp do dysku lub wybierz folder profilu ręcznie.",
                        record.browser_name
                    ),
                    format!(
                        "macOS is blocking access to {}. Open Full Disk Access or pick the profile folder manually.",
                        record.browser_name
                    )
                ));
            }
            if !record.browser_installed {
                return Err(unavailable_reason(&record.browser, Some(&record.source_dir), &record.name));
            }
            profiles::check_source_unlocked(&record.source_dir, &record.folder, record.browser_name)?;
            picked.push(record.clone());
        }
        self.import_picked_profiles(support, home, picked)
    }

    fn import_folder(
        &mut self,
        support: &Path,
        home: &Path,
        browser_id: &str,
        picked_dir: &Path,
    ) -> Result<String, String> {
        self.reap(support)?;
        self.cached_sources = None;
        let records = inspect_manual_source_folder(browser_id, picked_dir)?;
        for record in &records {
            if browser::find_exact_for_source(&record.browser, Some(&record.source_dir)).is_none() {
                return Err(unavailable_reason(
                    &record.browser,
                    Some(&record.source_dir),
                    &record.name,
                ));
            }
            profiles::check_source_unlocked(&record.source_dir, &record.folder, record.browser_name)?;
        }
        self.import_picked_profiles(support, home, records)
    }

    fn import_picked_profiles(
        &mut self,
        support: &Path,
        _home: &Path,
        picked: Vec<profiles::SourceRecord>,
    ) -> Result<String, String> {
        self.cached_sources = None;
        let mut imported = 0usize;
        let mut became_default = false;
        for record in picked {
            let id = with_settings_lock(support, |settings| {
                let existing = settings.profiles.iter().find(|p| {
                    p.browser == record.browser
                        && p.source_dir == record.source_dir
                        && p.folder == record.folder
                });
                let id = match existing {
                    Some(p) => p.id.clone(),
                    None => unique_profile_id(&record.browser, &record.name, &record.folder, &settings.profiles),
                };
                Ok((id, false))
            })?;
            // Shut down any running/tracked copy of this profile before overwriting it.
            self.stop_profile_browsers(support, Some(&id), true)?;
            let dest = desk_profile_dir(support, &id)?;
            let ext_count = copy_profile_atomic(&record.source_dir, &record.folder, &dest, record.browser_name)?;
            let set_default_now = with_settings_lock(support, |settings| {
                if let Some(p) = settings.profiles.iter_mut().find(|p| p.id == id) {
                    p.name = record.name.clone();
                    p.email = record.email.clone();
                    p.avatar = record.avatar.clone();
                    p.extension_count = ext_count;
                    p.last_refresh_ms = now_ms();
                    p.cookies_only = false;
                } else {
                    let port = settings.allocate_port()?;
                    settings.profiles.push(StoredProfile {
                        id: id.clone(),
                        name: record.name.clone(),
                        browser: record.browser.clone(),
                        folder: record.folder.clone(),
                        email: record.email.clone(),
                        avatar: record.avatar.clone(),
                        source_dir: record.source_dir.clone(),
                        port,
                        extension_count: ext_count,
                        last_refresh_ms: now_ms(),
                        cookies_only: false,
                    });
                }
                // Imports never flip `settings.enabled` on.
                let set_def = settings.default_profile.is_none();
                if set_def {
                    settings.default_profile = Some(id.clone());
                }
                Ok((set_def, true))
            })?;
            if set_default_now {
                became_default = true;
            }
            imported += 1;
        }
        let stopped_blank = if became_default {
            let stopped = self.stop_profile_browsers(support, None, false)?;
            if stopped {
                with_settings_lock(support, |settings| {
                    let dirty = settings.enabled;
                    settings.enabled = false;
                    Ok(((), dirty))
                })?;
            }
            stopped
        } else {
            false
        };
        self.issue = None;
        let mut message = tr!(
            format!("Zaimportowano profile Desk: {imported}."),
            format!("Imported Desk profiles: {imported}.")
        );
        if stopped_blank {
            message.push(' ');
            message.push_str(tr!(
                "Zatrzymano działający pusty profil Desk — włącz przeglądarkę ponownie, aby użyć zaimportowanego profilu.",
                "Stopped the running blank Desk profile — turn the browser back on to use the imported profile."
            ));
        }
        Ok(message)
    }

    fn refresh_profile(&mut self, support: &Path, profile_id: &str) -> Result<String, String> {
        self.reap(support)?;
        self.cached_sources = None;
        let p = with_settings_lock(support, |settings| {
            let p = settings
                .profiles
                .iter()
                .find(|p| p.id == profile_id)
                .cloned()
                .ok_or_else(|| {
                    tr!(
                        "Nie znaleziono wybranego profilu Desk.",
                        "Selected Desk profile was not found."
                    )
                    .to_string()
                })?;
            Ok((p, false))
        })?;
        // Always shut down any Desk/CLI browser running this profile first.
        self.stop_profile_browsers(support, Some(profile_id), true)?;
        // Enforce same-browser availability before refreshing from source.
        if browser::find_exact_for_source(&p.browser, Some(&p.source_dir)).is_none() {
            return Err(unavailable_reason(&p.browser, Some(&p.source_dir), &p.name));
        }
        let bname = browser::display_name_for_source(&p.browser, Some(&p.source_dir));
        let dest = desk_profile_dir(support, &p.id)?;
        let ext_count = if p.cookies_only {
            copy_cookie_store(&p.source_dir, &p.folder, &dest, bname)?;
            profiles::count_extensions(&dest.join(&p.folder))
        } else {
            copy_profile_atomic(&p.source_dir, &p.folder, &dest, bname)?
        };
        with_settings_lock(support, |settings| {
            let stored = settings
                .profiles
                .iter_mut()
                .find(|x| x.id == profile_id)
                .ok_or_else(|| {
                    tr!(
                        "Nie znaleziono wybranego profilu Desk.",
                        "Selected Desk profile was not found."
                    )
                    .to_string()
                })?;
            stored.extension_count = ext_count;
            stored.last_refresh_ms = now_ms();
            Ok(((), true))
        })?;
        self.issue = None;
        Ok(tr!(
            format!("Odświeżono profil „{}” ({bname}).", p.name),
            format!("Refreshed profile “{}” ({bname}).", p.name)
        ))
    }

    fn set_default_profile(
        &mut self,
        support: &Path,
        _home: &Path,
        profile_id: Option<&str>,
    ) -> Result<String, String> {
        self.reap(support)?;
        self.cached_sources = None;
        let normalized = profile_id.filter(|s| !s.is_empty());
        let (target_name, old_default, has_other_launched) = with_settings_lock(support, |settings| {
            let old_default = settings.default_profile.clone();
            let target_name = match normalized {
                Some(id) => {
                    let stored = settings.profiles.iter().find(|p| p.id == id).ok_or_else(|| {
                        tr!(
                            "Nie znaleziono wybranego profilu Desk.",
                            "Selected Desk profile was not found."
                        )
                        .to_string()
                    })?;
                    if browser::find_exact_for_source(&stored.browser, Some(&stored.source_dir))
                        .is_none()
                    {
                        return Err(unavailable_reason(
                            &stored.browser,
                            Some(&stored.source_dir),
                            &stored.name,
                        ));
                    }
                    settings.default_profile = Some(id.to_string());
                    Some(stored.name.clone())
                }
                None => {
                    settings.default_profile = None;
                    None
                }
            };
            let has_other_launched = settings
                .launched
                .iter()
                .any(|l| l.profile_id.as_deref() != normalized);
            Ok(((target_name, old_default, has_other_launched), true))
        })?;

        let old_key = old_default.clone();
        let need_stop = old_default.as_deref() != normalized
            && (self.running.contains_key(&old_key) || has_other_launched);
        let stopped = if need_stop {
            self.stop_profile_browsers(support, old_default.as_deref(), false)?;
            with_settings_lock(support, |settings| {
                let dirty = settings.enabled && self.running.is_empty();
                if dirty {
                    settings.enabled = false;
                }
                Ok(((), dirty))
            })?;
            true
        } else {
            false
        };

        self.issue = None;
        let message = match (target_name, stopped) {
            (Some(name), true) => tr!(
                format!("Domyślny profil: „{name}”. Przeglądarka Desk została zatrzymana — włącz ją ponownie."),
                format!("Default profile: “{name}”. Desk browser was stopped — turn it back on.")
            ),
            (Some(name), false) => tr!(
                format!("Domyślny profil: „{name}”."),
                format!("Default profile: “{name}”.")
            ),
            (None, _) => tr!(
                "Przywrócono pusty profil Desk jako domyślny.",
                "Reset the default to the blank Desk profile."
            )
            .into(),
        };
        Ok(message)
    }

    fn remove_profile(
        &mut self,
        support: &Path,
        _home: &Path,
        profile_id: &str,
    ) -> Result<String, String> {
        self.reap(support)?;
        self.cached_sources = None;
        let dir = desk_profile_dir(support, profile_id)?;
        reject_link(&dir).map_err(|e| e.to_string())?;
        let key = Some(profile_id.to_string());
        let gui_matches = self.running.contains_key(&key);

        // Save settings BEFORE shutting down / deleting the folder so metadata stays consistent.
        let (removed, launched_to_stop) = with_settings_lock(support, |settings| {
            let pos = settings
                .profiles
                .iter()
                .position(|p| p.id == profile_id)
                .ok_or_else(|| {
                    tr!(
                        "Nie znaleziono wybranego profilu Desk.",
                        "Selected Desk profile was not found."
                    )
                    .to_string()
                })?;
            let removed = settings.profiles.remove(pos);
            let launched_to_stop: Vec<TrackedBrowser> = settings
                .launched
                .iter()
                .filter(|l| l.profile_id.as_deref() == Some(profile_id))
                .cloned()
                .collect();
            let was_active = gui_matches || !launched_to_stop.is_empty();
            if settings.default_profile.as_deref() == Some(profile_id) {
                settings.default_profile = first_available_fallback(settings);
                if was_active {
                    settings.enabled = false;
                }
            }
            Ok(((removed, launched_to_stop), true))
        })?;

        let mut stop_err: Option<String> = None;
        if let Some(mut running) = self.running.remove(&key) {
            if let Err(e) = running.stop_any() {
                stop_err = Some(e);
            }
        }
        let mut stopped: Vec<(u32, u16, String)> = Vec::new();
        for entry in launched_to_stop {
            match process::stop_tracked(&entry) {
                Ok(()) => stopped.push((entry.pid, entry.port, entry.ws)),
                Err(e) if stop_err.is_none() => stop_err = Some(e),
                Err(_) => {}
            }
        }
        if !stopped.is_empty() || gui_matches {
            let _ = with_settings_lock(support, |settings| {
                let before = settings.launched.len();
                settings.launched.retain(|l| {
                    l.profile_id.as_deref() != Some(profile_id)
                        && !stopped
                            .iter()
                            .any(|(pid, port, ws)| l.pid == *pid && l.port == *port && l.ws == *ws)
                });
                Ok(((), settings.launched.len() != before))
            });
        }

        let rm_res = reject_link(&dir)
            .map_err(|e| e.to_string())
            .and_then(|()| {
                if dir.is_dir() {
                    fs::remove_dir_all(&dir).map_err(|e| e.to_string())
                } else {
                    Ok(())
                }
            });
        if let Some(e) = stop_err {
            return Err(e);
        }
        rm_res?;
        self.issue = None;
        let message = tr!(
            format!("Usunięto profil Desk „{}”.", removed.name),
            format!("Removed Desk profile “{}”.", removed.name)
        );
        Ok(message)
    }

    fn status(
        &mut self,
        support: &Path,
        home: &Path,
        pref: &str,
        force_probe: bool,
    ) -> Result<Status, String> {
        self.reap(support)?;
        // A broken settings file must never take away the off switch.
        let mut issue = self.issue.clone();
        let settings = match load_settings_locked(support) {
            Ok(s) => s,
            Err(e) => {
                issue = Some(e);
                Settings::default()
            }
        };
        let agents = browser_mcp::installed(support);
        let default_key = settings.default_profile.clone();
        let current = self.running.get(&default_key);
        let default_stored = settings
            .default_profile
            .as_deref()
            .and_then(|id| settings.profiles.iter().find(|p| p.id == id));
        let default_available =
            default_stored.is_some_and(|p| stored_profile_available(support, p));
        let selected = if let Some(r) = current {
            Some(r.browser.clone())
        } else if let Some(p) = default_stored {
            let found = if default_available {
                browser::find_exact_for_source(&p.browser, Some(&p.source_dir))
            } else {
                None
            };
            if found.is_none() && issue.is_none() {
                issue = Some(unavailable_reason(
                    &p.browser,
                    Some(&p.source_dir),
                    &p.name,
                ));
            }
            found
        } else {
            browser::find(pref)
        };
        let profile = if current.is_some_and(Running::private) {
            Profile::SigningIn
        } else if default_stored.is_some() {
            if default_available {
                Profile::Shared
            } else {
                Profile::Incomplete
            }
        } else {
            match &selected {
                Some(b) => profile_state(&profile_path(support, b)).unwrap_or_else(|e| {
                    issue = Some(e);
                    Profile::Incomplete
                }),
                None => Profile::Empty,
            }
        };
        let browser_use = current.is_some_and(|r| !r.private())
            || settings
                .launched
                .iter()
                .any(|l| !l.ws.is_empty() && l.profile_id == settings.default_profile);
        if current.is_some_and(|r| !r.private()) && !current.is_some_and(Running::reachable) {
            issue = Some(
                tr!(
                    "DevTools nie odpowiada. Wyłącz i ponownie włącz przeglądarkę Desk.",
                    "DevTools is not responding. Turn the Desk browser off and back on."
                )
                .into(),
            );
        }
        let profiles = profile_views(&settings, &self.running);
        // Step 2 and sharing-allowed are true only when the default profile can actually launch.
        let cookies_ready = profile == Profile::Shared && selected.is_some();

        let age = self.cached_sources.as_ref().map(|(at, _)| at.elapsed());
        if should_probe_sources(cfg!(windows), force_probe, age) {
            self.cached_sources = Some((Instant::now(), discover_sources(home)));
        }
        let source_profiles = self
            .cached_sources
            .as_ref()
            .map(|(_, records)| map_discovered_views(records, &settings))
            .unwrap_or_default();

        Ok(Status {
            browser: selected.as_ref().map(name),
            browser_use,
            agents,
            npx_available: agents::which("npx").is_some(),
            profile,
            cookies_ready,
            platform: platform_id(),
            default_profile: settings.default_profile,
            profiles,
            source_profiles,
            issue,
        })
    }

    fn live_port_for_key(&self, settings: &Settings, key: &Option<String>) -> Option<u16> {
        if let Some((port, _)) = self.running.get(key).and_then(Running::debugger_info) {
            return Some(port);
        }
        settings
            .launched
            .iter()
            .find(|l| l.profile_id == *key && l.port != 0 && !l.ws.is_empty() && process::is_tracked_alive(l))
            .map(|l| l.port)
    }

    fn active_cdp_port_for(
        &mut self,
        support: &Path,
        profile_id: Option<&str>,
    ) -> Result<Option<u16>, String> {
        self.reap(support)?;
        let settings = load_settings_locked(support)?;
        let target = resolve_embed_target(&settings, profile_id)?;
        let key = target.tracked_key();
        Ok(self.live_port_for_key(&settings, &key))
    }

    fn build_session_summaries(
        &self,
        settings: &Settings,
        pref: &str,
    ) -> Vec<cdp::EmbedSessionSummary> {
        let mut sessions = Vec::with_capacity(1 + settings.profiles.len() + settings.bot_sessions.len());
        let fallback_browser = find_embed_browser(pref)
            .or_else(browser::find_any_chromium)
            .map(|b| name(&b).to_string())
            .unwrap_or_else(|| "Chromium".to_string());

        // 1. Built-in main Desk Browser session.
        let desk_port = self.live_port_for_key(settings, &None);
        let desk_browser = self
            .running
            .get(&None)
            .map(|r| name(&r.browser).to_string())
            .unwrap_or_else(|| fallback_browser.clone());
        sessions.push(cdp::EmbedSessionSummary {
            id: "desk".to_string(),
            name: tr!("Desk (główna)", "Desk (main)").to_string(),
            kind: "desk".to_string(),
            browser_name: desk_browser,
            running: desk_port.is_some(),
            port: desk_port.unwrap_or(settings.port),
            tab_count: desk_port.map(cdp::quick_tab_count).unwrap_or(0),
        });

        // 2. Imported browser profiles.
        for p in &settings.profiles {
            let key = Some(p.id.clone());
            let live_port = self.live_port_for_key(settings, &key);
            let bname = self
                .running
                .get(&key)
                .map(|r| name(&r.browser).to_string())
                .unwrap_or_else(|| {
                    browser::display_name_for_source(&p.browser, Some(&p.source_dir)).to_string()
                });
            sessions.push(cdp::EmbedSessionSummary {
                id: p.id.clone(),
                name: p.name.clone(),
                kind: "imported".to_string(),
                browser_name: bname,
                running: live_port.is_some(),
                port: live_port.unwrap_or(p.port),
                tab_count: live_port.map(cdp::quick_tab_count).unwrap_or(0),
            });
        }

        // 3. Per-bot isolated browser sessions.
        for bot in &settings.bot_sessions {
            let key = Some(bot.id.clone());
            let live_port = self.live_port_for_key(settings, &key);
            let bname = self
                .running
                .get(&key)
                .map(|r| name(&r.browser).to_string())
                .or_else(|| {
                    bot.browser
                        .as_deref()
                        .map(|id| browser::display_name(id).to_string())
                })
                .unwrap_or_else(|| fallback_browser.clone());
            sessions.push(cdp::EmbedSessionSummary {
                id: bot.id.clone(),
                name: bot.name.clone(),
                kind: "bot".to_string(),
                browser_name: bname,
                running: live_port.is_some(),
                port: live_port.unwrap_or(bot.port),
                tab_count: live_port.map(cdp::quick_tab_count).unwrap_or(0),
            });
        }

        sessions
    }

    fn ensure_bot_session_summary(
        &mut self,
        support: &Path,
        pref: &str,
        bot_id: &str,
        bot_name: Option<&str>,
    ) -> Result<cdp::EmbedSessionSummary, String> {
        self.reap(support)?;
        let (bot, settings) = with_settings_lock(support, |settings| {
            let (bot, dirty) = settings.ensure_bot_session(bot_id, bot_name)?;
            Ok(((bot, settings.bot_sessions.clone()), dirty))
        })?;
        let _ = settings;
        prepare_bot_profile(support, &bot.bot_id)?;
        let latest = load_settings_locked(support).unwrap_or_default();
        self.build_session_summaries(&latest, pref)
            .into_iter()
            .find(|s| s.id == bot.id)
            .ok_or_else(|| "Bot session summary missing.".to_string())
    }

    fn embed_status(
        &mut self,
        support: &Path,
        pref: &str,
        profile_id: Option<&str>,
    ) -> Result<cdp::EmbedBrowserState, String> {
        self.reap(support)?;
        // If the caller explicitly asked for a bot session (`bot:<id>`), ensure it is registered
        // with its own dedicated loopback port so it appears in `sessions` immediately.
        if let Some(raw) = profile_id.map(str::trim).filter(|s| s.starts_with("bot:")) {
            let _ = with_settings_lock(support, |settings| {
                let (_, dirty) = settings.ensure_bot_session(raw, None)?;
                Ok(((), dirty))
            });
        }
        let settings = load_settings_locked(support).unwrap_or_default();
        let target = resolve_embed_target(&settings, profile_id).unwrap_or(EmbedTarget::Desk);
        let key = target.tracked_key();
        let port = self.live_port_for_key(&settings, &key);
        let running_entry = self.running.get(&key);

        let (browser_name, profile_name) = match &target {
            EmbedTarget::Desk => {
                let bname = running_entry
                    .map(|r| name(&r.browser).to_string())
                    .or_else(|| find_embed_browser(pref).map(|b| name(&b).to_string()))
                    .or_else(|| browser::find_any_chromium().map(|b| name(&b).to_string()));
                (bname, tr!("Desk (główna)", "Desk (main)").to_string())
            }
            EmbedTarget::Imported(id) => {
                let stored = settings.profiles.iter().find(|p| p.id == *id);
                let bname = running_entry
                    .map(|r| name(&r.browser).to_string())
                    .or_else(|| {
                        stored.map(|p| {
                            browser::display_name_for_source(&p.browser, Some(&p.source_dir))
                                .to_string()
                        })
                    });
                let pname = stored
                    .map(|p| p.name.clone())
                    .unwrap_or_else(|| id.clone());
                (bname, pname)
            }
            EmbedTarget::Bot { id, safe_bot_id } => {
                let bot = settings.bot_sessions.iter().find(|b| b.id == *id);
                let bname = running_entry
                    .map(|r| name(&r.browser).to_string())
                    .or_else(|| {
                        bot.and_then(|b| b.browser.as_deref())
                            .map(|bid| browser::display_name(bid).to_string())
                    })
                    .or_else(|| find_bot_browser(None, pref).map(|b| name(&b).to_string()));
                let pname = bot
                    .map(|b| b.name.clone())
                    .unwrap_or_else(|| safe_bot_id.clone());
                (bname, pname)
            }
        };

        let window_mode = match running_entry {
            Some(r) if r.is_headless() => "embedded",
            Some(_) => "window",
            None => "embedded",
        };
        let sessions = self.build_session_summaries(&settings, pref);

        Ok(cdp::EmbedBrowserState {
            running: port.is_some(),
            port: port.unwrap_or(0),
            browser_name,
            profile_name,
            window_mode,
            mcp_ready: browser_mcp::package_ready(support),
            issue: self.issue.clone(),
            active_profile_id: Some(target.session_id()),
            sessions,
        })
    }

    fn embed_start(
        &mut self,
        support: &Path,
        pref: &str,
        visible_window: bool,
        profile_id: Option<&str>,
    ) -> Result<cdp::EmbedBrowserState, String> {
        self.reap(support)?;
        if self.exiting {
            return Err("Desk is exiting.".into());
        }

        // Resolve target (auto-registering bot session metadata if `bot:<id>`).
        let target = with_settings_lock(support, |settings| {
            if let Some(raw) = profile_id.map(str::trim).filter(|s| s.starts_with("bot:")) {
                let (bot, dirty) = settings.ensure_bot_session(raw, None)?;
                return Ok((
                    EmbedTarget::Bot {
                        id: bot.id,
                        safe_bot_id: bot.bot_id,
                    },
                    dirty,
                ));
            }
            let target = resolve_embed_target(settings, profile_id)?;
            Ok((target, false))
        })?;
        let key = target.tracked_key();

        // Check ONLY this target's running state — never stop other concurrent sessions!
        if let Some(r) = self.running.get(&key)
            && r.debugger_info().is_some()
        {
            if r.is_headless() == !visible_window {
                return self.embed_status(support, pref, profile_id);
            }
            // Switching between embedded canvas and visible native window for THIS session only.
            self.stop_profile_browsers(support, key.as_deref(), false)?;
        } else if !visible_window {
            let settings = load_settings_locked(support).unwrap_or_default();
            if self.live_port_for_key(&settings, &key).is_some() {
                return self.embed_status(support, pref, profile_id);
            }
        } else if self.running.contains_key(&key) {
            self.stop_profile_browsers(support, key.as_deref(), false)?;
        }

        let default_ext_source = |settings: &Settings, browser_id: &str| -> Option<PathBuf> {
            let candidate = settings
                .default_profile
                .as_deref()
                .and_then(|id| settings.profiles.iter().find(|p| p.id == id && p.browser == browser_id))
                .or_else(|| settings.profiles.iter().find(|p| p.browser == browser_id))
                .or_else(|| settings.profiles.first());
            candidate.and_then(|p| {
                desk_profile_dir(support, &p.id)
                    .ok()
                    .map(|d| d.join(&p.folder))
            })
        };
        let (browser, profile, folder, target_id, port, ext_source_profile) = with_settings_lock(support, |settings| {
            match &target {
                EmbedTarget::Desk => {
                    let browser = find_embed_browser(pref)
                        .or_else(browser::find_any_chromium)
                        .ok_or_else(|| {
                            tr!(
                                "Nie znaleziono przeglądarki Chromium. Zainstaluj Chrome, Brave, Edge, Arc lub BrowserOS.",
                                "No Chromium browser found. Install Chrome, Brave, Edge, Arc or BrowserOS."
                            )
                            .to_string()
                        })?;
                    let ext_src = default_ext_source(settings, browser::id_of(&browser));
                    let dir = prepare_profile(support, &browser)?;
                    let (port, dirty) = settings.ensure_port()?;
                    Ok(((browser, dir, "Default".to_string(), None, port, ext_src), dirty))
                }
                EmbedTarget::Imported(id) => {
                    let (browser, dir, folder, target_id) =
                        resolve_launch_target(support, settings, pref, Some(id))?;
                    let (port, dirty) = settings.ensure_profile_port(id)?;
                    Ok(((browser, dir, folder, target_id, port, None), dirty))
                }
                EmbedTarget::Bot { id, safe_bot_id } => {
                    let (bot, mut dirty) = settings.ensure_bot_session(safe_bot_id, None)?;
                    let browser = find_bot_browser(bot.browser.as_deref(), pref).ok_or_else(|| {
                        tr!(
                            "Nie znaleziono przeglądarki Chromium do uruchomienia sesji bota. Zainstaluj Chrome, Brave, Edge lub BrowserOS.",
                            "No Chromium browser found to launch bot session. Install Chrome, Brave, Edge or BrowserOS."
                        )
                        .to_string()
                    })?;
                    let chosen_id = browser::id_of(&browser).to_string();
                    let ext_src = default_ext_source(settings, &chosen_id);
                    if let Some(entry) = settings.bot_sessions.iter_mut().find(|b| b.id == *id)
                        && entry.browser.as_deref() != Some(chosen_id.as_str())
                    {
                        entry.browser = Some(chosen_id);
                        dirty = true;
                    }
                    let dir = prepare_bot_profile(support, safe_bot_id)?;
                    Ok(((browser, dir, "Default".to_string(), Some(id.clone()), bot.port, ext_src), dirty))
                }
            }
        })?;

        if let Some(src_ext_dir) = ext_source_profile {
            profiles::sync_extensions_into_profile(&src_ext_dir, &profile.join(&folder));
        }

        self.stop_profile_browsers(support, target_id.as_deref(), false)?;
        let mut running = if visible_window {
            Running::start(browser, &profile, &folder, Some(port))?
        } else {
            Running::start_headless(browser, &profile, &folder, port)?
        };
        let ws = running
            .debugger_info()
            .map(|(_, ws)| ws.to_string())
            .unwrap_or_default();
        let tracked = TrackedBrowser {
            profile_id: target_id.clone(),
            user_data_dir: profile.clone(),
            pid: running.pid(),
            port,
            ws,
        };
        let persist = with_settings_lock(support, |settings| {
            if target_id.is_none() {
                write_atomic(&marker(&profile), b"shared")?;
            }
            settings.enabled = true;
            settings.upsert_launched(tracked);
            Ok(((), true))
        });
        if let Err(e) = persist {
            let _ = running.stop();
            return Err(e);
        }
        self.running.insert(target_id, running);
        self.issue = None;
        self.embed_status(support, pref, profile_id)
    }

    fn embed_stop(
        &mut self,
        support: &Path,
        pref: &str,
        profile_id: Option<&str>,
    ) -> Result<cdp::EmbedBrowserState, String> {
        self.reap(support)?;
        let raw = profile_id.map(str::trim).filter(|s| !s.is_empty());
        if let Some(pid) = raw {
            let settings = load_settings_locked(support).unwrap_or_default();
            let target = resolve_embed_target(&settings, Some(pid))?;
            let key = target.tracked_key();
            self.stop_profile_browsers(support, key.as_deref(), true)?;
        } else {
            self.stop_all_browsers(support, true, true)?;
        }
        self.issue = None;
        self.embed_status(support, pref, profile_id)
    }
}

/// Start the selected (or default) Desk profile and return its
/// `http://127.0.0.1:<port>` DevTools URL. Called by `--desk-browser-start`.
pub fn cli_start(profile_id: Option<&str>) -> Result<String, String> {
    env::init_cli();
    let support = env::support_dir();
    let saved_layout = layout::load(&layout::desk2_path(&support));
    crate::i18n::set(&saved_layout.language);
    let port = ensure_cli_profile_running(&support, &saved_layout.browser, profile_id)?;
    Ok(format!("http://127.0.0.1:{port}"))
}

/// Start the selected (or default) Desk profile if enabled and imported, then run
/// `chrome-devtools-mcp` from Desk's owned prefix directory over inherited stdio.
/// Called by `--desk-browser-mcp`.
pub fn cli_mcp(profile_id: Option<&str>) -> Result<i32, String> {
    env::init_cli();
    let support = env::support_dir();
    let saved_layout = layout::load(&layout::desk2_path(&support));
    crate::i18n::set(&saved_layout.language);
    let port = ensure_cli_profile_running(&support, &saved_layout.browser, profile_id)?;
    let mcp_dir = ensure_agent_browser_path(&support, &["mcp"]).map_err(|e| {
        tr!(
            format!("Nie można otworzyć katalogu MCP Desk. {e}"),
            format!("Cannot open Desk's MCP directory. {e}")
        )
    })?;
    if !browser_mcp::lockfile_pins_version(&mcp_dir, browser_mcp::PACKAGE_VERSION) {
        return Err(tr!(
            "Serwer MCP przeglądarki nie jest zainstalowany w katalogu Desk. Kliknij „Zainstaluj” w Opcjach.",
            "The browser MCP server is not installed in Desk's folder. Click “Install” in Options."
        )
        .into());
    }
    let mut cmd = browser_mcp::build_mcp_command(&mcp_dir, port, agents::which)?;
    let status = cmd
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()
        .map_err(|e| {
            tr!(
                format!("Nie udało się uruchomić serwera MCP ({}). {e}", browser_mcp::PACKAGE),
                format!("Could not start MCP server ({}). {e}", browser_mcp::PACKAGE)
            )
        })?;
    Ok(status.code().unwrap_or(1))
}

fn ensure_cli_profile_running(
    support: &Path,
    pref: &str,
    profile_id: Option<&str>,
) -> Result<u16, String> {
    let lock_name = match profile_id {
        Some(id) if id.starts_with("bot:") || id.starts_with("bot-") => {
            let raw = id
                .strip_prefix("bot:")
                .or_else(|| id.strip_prefix("bot-"))
                .unwrap_or(id);
            let safe = sanitize_bot_id(raw)?;
            format!("launch-bot-{safe}")
        }
        Some(id) if profiles::is_desk_profile_id(id) => format!("launch-{id}"),
        None => "launch-default".to_string(),
        Some(_) => {
            return Err(tr!(
                "Nieprawidłowy identyfikator profilu Desk.",
                "Invalid Desk profile id."
            )
            .into());
        }
    };
    let locks_dir = ensure_agent_browser_path(support, &["locks"]).map_err(|e| e.to_string())?;
    // Lock order: per-profile launch lock (in `agent-browser/locks`) -> `agent-browser.json` store lock.
    with_store_lock(&locks_dir, &lock_name, || {
        let plan = with_settings_lock(support, |settings| {
            // Check if caller requested a bot session (`bot:<id>` or `bot-<id>`).
            if let Some(raw_id) = profile_id
                && let Some(bot) = settings.find_bot_session_by_any_id(raw_id).cloned()
            {
                let recorded = settings
                    .launched
                    .iter()
                    .find(|l| l.profile_id.as_deref() == Some(bot.id.as_str()))
                    .cloned();
                let bot_live = recorded
                    .as_ref()
                    .is_some_and(|l| !l.ws.is_empty() && l.port != 0);
                if !settings.enabled && !bot_live {
                    return Err(tr!(
                        "Przeglądarka agenta jest wyłączona. Włącz ją w Opcjach lub uruchom sesję bota w Desk.",
                        "The agent browser is disabled. Enable it in Options or start the bot session in Desk."
                    )
                    .into());
                }
                let browser = find_bot_browser(bot.browser.as_deref(), pref).ok_or_else(|| {
                    tr!(
                        "Nie znaleziono przeglądarki Chromium do uruchomienia sesji bota.",
                        "No Chromium browser found to launch bot session."
                    )
                    .to_string()
                })?;
                let (ensured, mut dirty) = settings.ensure_bot_session(&bot.bot_id, None)?;
                let chosen_id = browser::id_of(&browser).to_string();
                if let Some(entry) = settings.bot_sessions.iter_mut().find(|b| b.id == ensured.id)
                    && entry.browser.as_deref() != Some(chosen_id.as_str())
                {
                    entry.browser = Some(chosen_id);
                    dirty = true;
                }
                let dir = prepare_bot_profile(support, &ensured.bot_id)?;
                return Ok((
                    (
                        Some(ensured.id),
                        Some(browser),
                        dir,
                        "Default".to_string(),
                        ensured.port,
                        recorded,
                        true,
                    ),
                    dirty,
                ));
            }

            if !settings.enabled {
                return Err(tr!(
                    "Przeglądarka agenta jest wyłączona. Włącz ją w Opcjach.",
                    "The agent browser is disabled. Enable it in Options."
                )
                .into());
            }
            let target_id = profile_id
                .or(settings.default_profile.as_deref())
                .map(str::to_string);
            match target_id {
                None => {
                    // Never start an unimported/blank profile from the CLI path; only
                    // attach to an already-running, verified Desk-launched blank browser.
                    let recorded = settings
                        .launched
                        .iter()
                        .find(|l| l.profile_id.is_none() && !l.ws.is_empty() && l.port != 0)
                        .cloned()
                        .ok_or_else(|| {
                            tr!(
                                "Aby uruchomić przeglądarkę przez CLI/MCP, zaimportuj profil w Opcjach i włącz przeglądarkę agenta.",
                                "To launch the browser from CLI/MCP, import a profile in Options and enable the agent browser."
                            )
                            .to_string()
                        })?;
                    Ok((
                        (
                            None,
                            None,
                            recorded.user_data_dir.clone(),
                            "Default".to_string(),
                            recorded.port,
                            Some(recorded),
                            false,
                        ),
                        false,
                    ))
                }
                Some(id) => {
                    let (browser, dir, folder, _) =
                        resolve_launch_target(support, settings, pref, Some(&id))?;
                    let (port, dirty) = effective_port(settings, Some(&id))?;
                    let recorded = settings
                        .launched
                        .iter()
                        .find(|l| l.profile_id.as_deref() == Some(id.as_str()))
                        .cloned();
                    Ok((
                        (Some(id), Some(browser), dir, folder, port, recorded, false),
                        dirty,
                    ))
                }
            }
        })?;

        let (target_id, maybe_browser, dir, folder, port, recorded, is_bot) = plan;
        let Some(id) = target_id else {
            let ws = process::endpoint(port).ok_or_else(|| {
                tr!(
                    "Przeglądarka Desk nie jest uruchomiona. Włącz ją w Opcjach.",
                    "The Desk browser is not running. Enable it in Options."
                )
                .to_string()
            })?;
            if !process::verify_profile_endpoint(&dir, port, &ws, recorded.as_ref()) {
                return Err(tr!(
                    format!(
                        "Port 127.0.0.1:{port} nie należy do aktywnego profilu Desk. Odmówiono podłączenia."
                    ),
                    format!(
                        "Port 127.0.0.1:{port} does not belong to the active Desk profile. Refusing to attach."
                    )
                ));
            }
            return Ok(port);
        };

        let browser = maybe_browser.ok_or("missing browser")?;
        let detached = Running::start_detached(&browser, &dir, &folder, port, recorded.as_ref())?;
        let pid_opt = detached.pid;
        let new_entry = pid_opt.map(|pid| TrackedBrowser {
            profile_id: Some(id.clone()),
            user_data_dir: dir,
            pid,
            port,
            ws: detached.ws,
        });

        let recheck = with_settings_lock(support, |settings| {
            let exists = if is_bot {
                settings.bot_sessions.iter().any(|b| b.id == id)
            } else {
                settings.profiles.iter().any(|p| p.id == id)
            };
            let allowed = settings.enabled || (is_bot && detached.reused);
            if !allowed || !exists {
                return Ok((false, false));
            }
            if let Some(entry) = new_entry.clone() {
                settings.upsert_launched(entry);
                return Ok((true, true));
            }
            Ok((true, false))
        })?;

        if !recheck {
            if !detached.reused
                && let Some(entry) = new_entry.as_ref()
            {
                let _ = process::stop_tracked(entry);
            }
            return Err(tr!(
                "Przeglądarka agenta została wyłączona lub profil został usunięty w trakcie uruchamiania.",
                "The agent browser was disabled or the profile was removed while launching."
            )
            .into());
        }
        Ok(port)
    })
}

/// Serialize process changes, restoration, and checks off the UI thread.
#[derive(Clone, Default)]
pub(crate) struct AgentBrowser {
    session: Arc<Mutex<Session>>,
    viewports: Arc<Mutex<std::collections::HashMap<String, (u32, u32)>>>,
}

impl AgentBrowser {
    pub fn restore(&self, support: PathBuf, _pref: String) {
        // Never auto-spawn an external browser window on Desk startup.
        // Only reap stale tracked entries; Desk's built-in browser starts
        // lazily in headless embedded mode when opened or requested via MCP.
        let state = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut session = state.session.lock().unwrap_or_else(|e| e.into_inner());
            if !session.exiting {
                let _ = session.reap(&support);
            }
        });
    }

    pub fn shutdown(&self) {
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        session.exiting = true;
        let support = env::support_dir();
        let _ = session.reap(&support);
        let _ = session.stop_all_browsers(&support, false, false);
    }

    fn status(&self, force_probe: bool) -> Result<Status, String> {
        let support = env::support_dir();
        let home = env::home();
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        session.status(&support, &home, &pref, force_probe)
    }

    fn run(&self, action: Option<Action>) -> Result<Status, String> {
        let support = env::support_dir();
        let home = env::home();
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        if let Some(action) = action {
            session.apply(&support, &home, &pref, action)?;
        }
        session.status(&support, &home, &pref, action.is_some())
    }

    fn run_with<F>(&self, f: F) -> Result<ActionOutcome, String>
    where
        F: FnOnce(&mut Session, &Path, &Path, &str) -> Result<String, String>,
    {
        let support = env::support_dir();
        let home = env::home();
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        let message = f(&mut session, &support, &home, &pref)?;
        let status = session.status(&support, &home, &pref, true)?;
        Ok(ActionOutcome {
            status,
            changed: true,
            message: Some(message),
        })
    }

    fn unchanged(&self) -> Result<ActionOutcome, String> {
        Ok(ActionOutcome {
            status: self.status(false)?,
            changed: false,
            message: None,
        })
    }

    fn active_port_for(&self, profile_id: Option<&str>) -> Result<u16, String> {
        let support = env::support_dir();
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        session
            .active_cdp_port_for(&support, profile_id)?
            .ok_or_else(|| {
                tr!(
                    "Przeglądarka agenta nie jest uruchomiona.",
                    "The agent browser is not running."
                )
                .to_string()
            })
    }

    fn needs_viewport_update(&self, profile_id: Option<&str>, tab_id: &str, w: u32, h: u32) -> bool {
        let key = format!("{}::{tab_id}", profile_id.unwrap_or(""));
        let mut map = self.viewports.lock().unwrap_or_else(|e| e.into_inner());
        match map.get(&key).copied() {
            Some(prev) if prev == (w, h) => false,
            _ => {
                map.insert(key, (w, h));
                true
            }
        }
    }

    fn clear_viewports(&self, profile_id: Option<&str>) {
        let mut map = self.viewports.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(pid) = profile_id {
            let prefix = format!("{pid}::");
            map.retain(|k, _| !k.starts_with(&prefix));
        } else {
            map.clear();
        }
    }
}

#[tauri::command]
pub(crate) async fn agent_browser_status(
    state: State<'_, AgentBrowser>,
    refresh_sources: Option<bool>,
) -> Result<Status, String> {
    let browser = state.inner().clone();
    let force = refresh_sources.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || browser.status(force))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn agent_browser_apply(
    app: AppHandle,
    state: State<'_, AgentBrowser>,
    action: Action,
) -> Result<Status, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if action == Action::Share && !app.dialog().message(tr!(
            "Udostępnić agentom profil Desk? Agenci i inne programy lokalne będą mogli działać w otwartych kartach i korzystać z Twoich sesji w tym profilu.",
            "Share the Desk profile? Agents and other local programs will be able to control its tabs and use its signed-in sessions."
        )).buttons(MessageDialogButtons::OkCancel).blocking_show() {
            return browser.status(false);
        }
        if action == Action::Install {
            // Install only in Desk's owned prefix. New tiles get session-only MCP options.
            browser_mcp::ensure_mcp_installed(&env::support_dir())?;
        }
        browser.run(Some(action))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn agent_browser_import_cookies(
    app: AppHandle,
    state: State<'_, AgentBrowser>,
    source_id: Option<String>,
) -> Result<ActionOutcome, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let confirmed = app
            .dialog()
            .message(tr!(
                "Skopiować pliki ciasteczek z wybranego profilu do prywatnego profilu Desk? Desk nie odczytuje ani nie wysyła wartości ciasteczek — kopiuje wyłącznie pliki. Po włączeniu przeglądarki agenci będą mogli korzystać z zalogowanych sesji.",
                "Copy the cookie store files from the selected profile into a private Desk profile? Desk never reads or sends cookie values — it only copies the files. When the browser is enabled, agents can use those signed-in sessions."
            ))
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if !confirmed {
            return browser.unchanged();
        }
        browser.run_with(|session, support, home, pref| {
            session.import_cookies(support, home, pref, source_id.as_deref())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn agent_browser_import_profiles(
    app: AppHandle,
    state: State<'_, AgentBrowser>,
    source_ids: Vec<String>,
) -> Result<ActionOutcome, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let count = source_ids.len();
        let confirmed = app
            .dialog()
            .message(tr!(
                format!(
                    "Zaimportować wybrane profile ({count}) jako osobne profile Desk? Skopiowane zostaną ciasteczka, baza haseł, wtyczki z ustawieniami oraz preferencje (bez cache). Wartości nie są odczytywane ani wysyłane. Każdy profil otworzy się w swojej macierzystej przeglądarce."
                ),
                format!(
                    "Import the selected profiles ({count}) as separate Desk profiles? Cookies, saved passwords store, extensions with settings and preferences will be copied (caches skipped). Values are never read or sent. Each profile launches in its source browser."
                )
            ))
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if !confirmed {
            return browser.unchanged();
        }
        browser.run_with(|session, support, home, _pref| {
            session.import_profiles(support, home, &source_ids)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn agent_browser_refresh_profile(
    app: AppHandle,
    state: State<'_, AgentBrowser>,
    profile_id: String,
) -> Result<ActionOutcome, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let confirmed = app
            .dialog()
            .message(tr!(
                "Odświeżyć ten profil Desk z przeglądarki źródłowej? Aktualna kopia profilu Desk zostanie nadpisana. Przeglądarka źródłowa powinna być zamknięta, aby bazy SQLite były spójne.",
                "Refresh this Desk profile from the source browser? The current Desk copy will be overwritten. The source browser should be closed so SQLite stores stay consistent."
            ))
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if !confirmed {
            return browser.unchanged();
        }
        browser.run_with(|session, support, _home, _pref| {
            session.refresh_profile(support, &profile_id)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn agent_browser_set_default_profile(
    state: State<'_, AgentBrowser>,
    profile_id: Option<String>,
) -> Result<ActionOutcome, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        browser.run_with(|session, support, home, _pref| {
            session.set_default_profile(support, home, profile_id.as_deref())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn agent_browser_remove_profile(
    app: AppHandle,
    state: State<'_, AgentBrowser>,
    profile_id: String,
) -> Result<ActionOutcome, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let confirmed = app
            .dialog()
            .message(tr!(
                "Usunąć tę kopię profilu Desk? Twój oryginalny profil w przeglądarce pozostanie nietknięty.",
                "Remove this Desk profile copy? Your original browser profile remains untouched."
            ))
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if !confirmed {
            return browser.unchanged();
        }
        browser.run_with(|session, support, home, _pref| {
            session.remove_profile(support, home, &profile_id)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileDetails {
    pub id: String,
    pub name: String,
    pub email: Option<String>,
    pub browser: String,
    pub browser_name: String,
    pub running: bool,
    pub extensions: Vec<profiles::ProfileExtension>,
    pub bookmarks: Vec<profiles::ProfileBookmark>,
}

#[tauri::command]
pub(crate) async fn agent_browser_profile_details(
    state: State<'_, AgentBrowser>,
    profile_id: String,
) -> Result<ProfileDetails, String> {
    let mgr = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let support = env::support_dir();
        let settings = load_settings_locked(&support)?;
        let stored = settings
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .cloned()
            .ok_or_else(|| {
                tr!(
                    "Nie znaleziono wybranego profilu Desk.",
                    "Selected Desk profile was not found."
                )
                .to_string()
            })?;
        let profile_dir = desk_profile_dir(&support, &stored.id)?.join(&stored.folder);
        let extensions = profiles::list_profile_extensions(&profile_dir);
        let bookmarks = profiles::list_profile_bookmarks(&profile_dir, 24);
        let session = mgr.session.lock().unwrap_or_else(|e| e.into_inner());
        let running = session
            .live_port_for_key(&settings, &Some(stored.id.clone()))
            .is_some();
        Ok(ProfileDetails {
            id: stored.id,
            name: stored.name,
            email: stored.email,
            browser_name: browser::display_name_for_source(&stored.browser, Some(&stored.source_dir))
                .to_string(),
            browser: stored.browser,
            running,
            extensions,
            bookmarks,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn agent_browser_open_fda() -> Result<(), String> {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        // Reveal the running .app bundle in Finder so the user can drag it straight into Full Disk Access.
        if let Ok(exe) = std::env::current_exe() {
            if let Some(app_bundle) = exe
                .ancestors()
                .find(|p| p.extension().is_some_and(|e| e == "app"))
            {
                let _ = std::process::Command::new("/usr/bin/open")
                    .arg("-R")
                    .arg(app_bundle)
                    .spawn();
            }
        }
        let status = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err(tr!(
                "Nie udało się otworzyć Ustawień systemowych (Pełny dostęp do dysku).",
                "Could not open System Settings (Full Disk Access)."
            )
            .into())
        }
    }
    #[cfg(any(not(target_os = "macos"), test))]
    {
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn agent_browser_import_folder(
    app: AppHandle,
    state: State<'_, AgentBrowser>,
    browser: String,
    folder_path: Option<String>,
) -> Result<ActionOutcome, String> {
    let mgr = state.inner().clone();
    let browser_id = browser.trim().to_ascii_lowercase();
    tauri::async_runtime::spawn_blocking(move || {
        if !browser::SOURCE_BROWSERS.contains(&browser_id.as_str()) {
            return Err(tr!(
                format!("Nieobsługiwana przeglądarka: {browser_id}."),
                format!("Unsupported browser: {browser_id}.")
            ));
        }
        let home = env::home();
        let bname = browser::display_name(&browser_id);
        let picked_path = match folder_path.filter(|p| !p.trim().is_empty()) {
            Some(p) => PathBuf::from(p),
            None => {
                let mut picker = app.dialog().file().set_title(tr!(
                    format!("Wybierz folder profilu przeglądarki {bname}"),
                    format!("Select {bname} profile folder")
                ));
                if let Some(hint_dir) = browser::user_data_dirs(&browser_id, &home)
                    .into_iter()
                    .find_map(|d| {
                        if d.exists() {
                            Some(d)
                        } else {
                            d.parent().filter(|p| p.exists()).map(Path::to_path_buf)
                        }
                    })
                {
                    picker = picker.set_directory(hint_dir);
                }
                let Some(file_path) = picker.blocking_pick_folder() else {
                    return mgr.unchanged();
                };
                file_path.into_path().map_err(|e| e.to_string())?
            }
        };
        mgr.run_with(|session, support, home, _pref| {
            session.import_folder(support, home, &browser_id, &picked_path)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_ensure_bot_session(
    state: State<'_, AgentBrowser>,
    bot_id: String,
    bot_name: Option<String>,
) -> Result<cdp::EmbedSessionSummary, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let support = env::support_dir();
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        let mut session = browser.session.lock().unwrap_or_else(|e| e.into_inner());
        session.ensure_bot_session_summary(&support, &pref, &bot_id, bot_name.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_status(
    state: State<'_, AgentBrowser>,
    profile_id: Option<String>,
) -> Result<cdp::EmbedBrowserState, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let support = env::support_dir();
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        let mut session = browser.session.lock().unwrap_or_else(|e| e.into_inner());
        session.embed_status(&support, &pref, profile_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_start(
    state: State<'_, AgentBrowser>,
    visible_window: Option<bool>,
    initial_url: Option<String>,
    profile_id: Option<String>,
) -> Result<cdp::EmbedBrowserState, String> {
    let browser = state.inner().clone();
    let visible = visible_window.unwrap_or(false);
    let st = tauri::async_runtime::spawn_blocking(move || {
        browser.clear_viewports(profile_id.as_deref());
        let support = env::support_dir();
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        let mut session = browser.session.lock().unwrap_or_else(|e| e.into_inner());
        session.embed_start(&support, &pref, visible, profile_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())??;

    if let Some(url) = initial_url.filter(|u| !u.trim().is_empty())
        && st.running
        && st.port != 0
    {
        let port = st.port;
        if let Ok(tabs) = tauri::async_runtime::spawn_blocking(move || cdp::list_tabs(port))
            .await
            .map_err(|e| e.to_string())?
        {
            if let Some(first) = tabs
                .iter()
                .find(|t| t.url == "about:blank" || t.url.is_empty())
            {
                let _ = cdp::navigate_tab(port, &first.id, &url).await;
            } else {
                let target_url = url.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || cdp::new_tab(port, Some(&target_url))).await;
            }
        }
    }
    Ok(st)
}

#[tauri::command]
pub(crate) async fn browser_embed_stop(
    state: State<'_, AgentBrowser>,
    profile_id: Option<String>,
) -> Result<cdp::EmbedBrowserState, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        browser.clear_viewports(profile_id.as_deref());
        let support = env::support_dir();
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        let mut session = browser.session.lock().unwrap_or_else(|e| e.into_inner());
        session.embed_stop(&support, &pref, profile_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_tabs(
    state: State<'_, AgentBrowser>,
    profile_id: Option<String>,
) -> Result<Vec<cdp::EmbedTab>, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let port = browser.active_port_for(profile_id.as_deref())?;
        cdp::list_tabs(port)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_new_tab(
    state: State<'_, AgentBrowser>,
    url: Option<String>,
    profile_id: Option<String>,
) -> Result<cdp::EmbedTab, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let port = browser.active_port_for(profile_id.as_deref())?;
        cdp::new_tab(port, url.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_close_tab(
    state: State<'_, AgentBrowser>,
    tab_id: String,
    profile_id: Option<String>,
) -> Result<(), String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let port = browser.active_port_for(profile_id.as_deref())?;
        cdp::close_tab(port, &tab_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_activate_tab(
    state: State<'_, AgentBrowser>,
    tab_id: String,
    profile_id: Option<String>,
) -> Result<(), String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let port = browser.active_port_for(profile_id.as_deref())?;
        cdp::activate_tab(port, &tab_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_embed_navigate(
    state: State<'_, AgentBrowser>,
    tab_id: String,
    url: String,
    profile_id: Option<String>,
) -> Result<String, String> {
    let browser = state.inner().clone();
    let port = tauri::async_runtime::spawn_blocking(move || browser.active_port_for(profile_id.as_deref()))
        .await
        .map_err(|e| e.to_string())??;
    cdp::navigate_tab(port, &tab_id, &url).await
}

#[tauri::command]
pub(crate) async fn browser_embed_history(
    state: State<'_, AgentBrowser>,
    tab_id: String,
    direction: String,
    profile_id: Option<String>,
) -> Result<(), String> {
    let browser = state.inner().clone();
    let port = tauri::async_runtime::spawn_blocking(move || browser.active_port_for(profile_id.as_deref()))
        .await
        .map_err(|e| e.to_string())??;
    cdp::history_tab(port, &tab_id, &direction).await
}

#[tauri::command]
pub(crate) async fn browser_embed_frame(
    state: State<'_, AgentBrowser>,
    tab_id: String,
    width: Option<u32>,
    height: Option<u32>,
    quality: Option<u8>,
    profile_id: Option<String>,
) -> Result<cdp::EmbedFrame, String> {
    let browser = state.inner().clone();
    let w = width.unwrap_or(1280).clamp(360, 2560);
    let h = height.unwrap_or(820).clamp(240, 1600);
    let q = quality.unwrap_or(72);
    let apply_viewport = browser.needs_viewport_update(profile_id.as_deref(), &tab_id, w, h);
    let port = tauri::async_runtime::spawn_blocking(move || browser.active_port_for(profile_id.as_deref()))
        .await
        .map_err(|e| e.to_string())??;
    cdp::capture_frame(port, &tab_id, w, h, q, apply_viewport).await
}

#[tauri::command]
pub(crate) async fn browser_embed_input(
    state: State<'_, AgentBrowser>,
    tab_id: String,
    event: cdp::EmbedInputEvent,
    profile_id: Option<String>,
) -> Result<(), String> {
    let browser = state.inner().clone();
    let port = tauri::async_runtime::spawn_blocking(move || browser.active_port_for(profile_id.as_deref()))
        .await
        .map_err(|e| e.to_string())??;
    cdp::dispatch_input(port, &tab_id, event).await
}

#[tauri::command]
pub(crate) async fn browser_embed_install_mcp(
    state: State<'_, AgentBrowser>,
    profile_id: Option<String>,
) -> Result<cdp::EmbedBrowserState, String> {
    let browser = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let support = env::support_dir();
        browser_mcp::ensure_mcp_installed(&support)?;
        let pref = layout::load(&layout::desk2_path(&support)).browser;
        let mut session = browser.session.lock().unwrap_or_else(|e| e.into_inner());
        session.embed_status(&support, &pref, profile_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn fake_browser(root: &Path, name: &'static str) -> Browser {
        Browser {
            name,
            path: root.join(format!("{name}.app")),
        }
    }

    fn make_source_record(browser: &str, browser_name: &'static str, dir: PathBuf, folder: &str, name: &str) -> profiles::SourceRecord {
        profiles::SourceRecord {
            source_id: format!("{browser}:1:{folder}"),
            browser: browser.into(),
            browser_name,
            source_dir: dir,
            folder: folder.into(),
            name: name.into(),
            email: None,
            avatar: None,
            extension_count: 0,
            browser_installed: true,
            locked: false,
            access_blocked: false,
        }
    }

    #[test]
    fn profiles_are_private_separate_and_under_app_support() {
        let root = tempdir().unwrap();
        let support = root.path().join("support with spaces");
        for name in ["Brave", "Chrome"] {
            let profile = prepare_profile(&support, &fake_browser(root.path(), name)).unwrap();
            assert_eq!(profile, support.join("agent-browser").join(name.to_lowercase()));
            assert!(profile.join("Default").is_dir());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                for dir in [support.join("agent-browser"), profile.clone(), profile.join("Default")] {
                    assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o700);
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_redirected_profile_is_rejected_before_launch() {
        let root = tempdir().unwrap();
        let other = tempdir().unwrap();
        let browser = fake_browser(root.path(), "Brave");
        fs::create_dir(root.path().join("agent-browser")).unwrap();
        std::os::unix::fs::symlink(other.path(), profile_path(root.path(), &browser)).unwrap();
        assert!(prepare_profile(root.path(), &browser).is_err());
        assert!(!other.path().join("Default").exists());
    }

    #[test]
    fn sharing_requires_a_saved_desk_profile_and_explicit_consent() {
        let root = tempdir().unwrap();
        let browser = fake_browser(root.path(), "Chrome");
        let profile = prepare_profile(root.path(), &browser).unwrap();
        assert_eq!(profile_state(&profile).unwrap(), Profile::Empty);
        write_atomic(&marker(&profile), b"pending").unwrap();
        assert_eq!(profile_state(&profile).unwrap(), Profile::Incomplete);
        fs::write(profile.join("Default").join("Preferences"), "{}").unwrap();
        assert_eq!(profile_state(&profile).unwrap(), Profile::Pending);
        write_atomic(&marker(&profile), b"shared").unwrap();
        assert_eq!(profile_state(&profile).unwrap(), Profile::Shared);
        fs::remove_file(profile.join("Default").join("Preferences")).unwrap();
        assert_eq!(profile_state(&profile).unwrap(), Profile::Incomplete);
    }

    #[test]
    fn browser_install_preserves_user_configs_after_restart_and_uninstall() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let mut session = Session::default();
        assert!(session.apply(&support, &home, "system", Action::Enable).is_err());
        assert!(!Settings::load(&support).unwrap().enabled);
        fs::create_dir_all(home.join(".codex")).unwrap();
        let claude = home.join(".claude.json");
        let codex = home.join(".codex/config.toml");
        let user_claude = r#"{"mcpServers":{"userTool":{"command":"node","args":["tool.js"]}}}"#;
        let user_codex = "model = 'my-model'\n";
        fs::write(&claude, user_claude).unwrap();
        fs::write(&codex, user_codex).unwrap();
        browser_mcp::install_fixture(&support);
        session.apply(&support, &home, "system", Action::Install).unwrap();
        let mut settings = Settings::load(&support).unwrap();
        assert_ne!(settings.port, 0);
        assert!(!settings.enabled);
        let mut restarted = Session::default();
        let snapshot = restarted.status(&support, &home, "system", true).unwrap();
        assert!(!snapshot.browser_use && snapshot.browser.is_none());
        assert!(snapshot.agents.claude && snapshot.agents.codex && snapshot.agents.gemini);
        assert!(tile_mcp_specs(&support).is_empty()); // Browser not shared.
        assert_eq!(fs::read_to_string(&claude).unwrap(), user_claude);
        assert_eq!(fs::read_to_string(&codex).unwrap(), user_codex);
        settings.enabled = true;
        settings.save(&support).unwrap();
        assert!(Settings::load(&support).unwrap().enabled);
        restarted.apply(&support, &home, "system", Action::Disable).unwrap();
        let saved = Settings::load(&support).unwrap();
        assert!(!saved.enabled);
        assert_eq!(saved.port, settings.port);

        // No shutdown cleanup is required to make the external CLIs work:
        // the executable/package may disappear and their files stay identical.
        fs::remove_dir_all(&support).unwrap();
        assert!(tile_mcp_specs(&support).is_empty());
        assert_eq!(fs::read_to_string(&claude).unwrap(), user_claude);
        assert_eq!(fs::read_to_string(&codex).unwrap(), user_codex);
    }

    #[test]
    fn same_browser_rule_marks_missing_source_browser_unavailable_and_not_ready() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let settings = Settings {
            enabled: false,
            port: 43100,
            default_profile: Some("missing-profile".into()),
            profiles: vec![StoredProfile {
                id: "missing-profile".into(),
                name: "Test".into(),
                browser: "nonexistent-browser-id".into(),
                folder: "Default".into(),
                email: None,
                avatar: None,
                source_dir: root.path().join("src"),
                port: 43101,
                extension_count: 2,
                last_refresh_ms: 123,
                cookies_only: false,
            }],
            bot_sessions: Vec::new(),
            launched: Vec::new(),
        };
        settings.save(&support).unwrap();
        let views = profile_views(&settings, &HashMap::new());
        assert_eq!(views.len(), 1);
        assert!(!views[0].available);
        assert!(views[0].unavailable_reason.is_some());
        assert!(views[0].is_default);
        assert!(resolve_launch_target(&support, &settings, "auto", None).is_err());

        // Step 2 / sharing allowed must be false when default profile cannot launch.
        let mut session = Session::default();
        let st = session.status(&support, &home, "system", true).unwrap();
        assert_ne!(st.profile, Profile::Shared);
        assert!(!st.cookies_ready);
        assert!(st.issue.is_some());
    }

    #[test]
    fn every_profile_including_default_keeps_its_own_port() {
        let mut settings = Settings {
            enabled: false,
            port: 45100,
            default_profile: Some("brave-a".into()),
            profiles: vec![
                StoredProfile {
                    id: "brave-a".into(),
                    name: "A".into(),
                    browser: "brave".into(),
                    folder: "Default".into(),
                    email: None,
                    avatar: None,
                    source_dir: PathBuf::from("a"),
                    port: 45101,
                    extension_count: 0,
                    last_refresh_ms: 0,
                    cookies_only: false,
                },
                StoredProfile {
                    id: "chrome-b".into(),
                    name: "B".into(),
                    browser: "chrome".into(),
                    folder: "Default".into(),
                    email: None,
                    avatar: None,
                    source_dir: PathBuf::from("b"),
                    port: 45100, // Legacy collision with settings.port must re-allocate.
                    extension_count: 0,
                    last_refresh_ms: 0,
                    cookies_only: false,
                },
            ],
            bot_sessions: Vec::new(),
            launched: Vec::new(),
        };
        assert_eq!(effective_port(&mut settings, None).unwrap().0, 45100);
        assert_eq!(effective_port(&mut settings, Some("brave-a")).unwrap().0, 45101);
        let (b_port, b_dirty) = effective_port(&mut settings, Some("chrome-b")).unwrap();
        assert!(b_dirty);
        assert_ne!(b_port, 45100);
        assert_ne!(b_port, 45101);
    }

    #[test]
    fn cli_refuses_when_disabled_or_unimported_and_imports_never_enable() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let src_dir = root.path().join("src");
        fs::create_dir_all(src_dir.join("Default")).unwrap();
        fs::write(src_dir.join("Local State"), r#"{"profile":{"info_cache":{}}}"#).unwrap();
        fs::write(src_dir.join("Default").join("Preferences"), "{}").unwrap();

        // Disabled with no profiles: refused.
        assert!(ensure_cli_profile_running(&support, "auto", None).is_err());

        // Import never flips `enabled` on.
        let mut session = Session::default();
        session
            .import_picked_profiles(
                &support,
                &home,
                vec![make_source_record("brave", "Brave", src_dir, "Default", "Work")],
            )
            .unwrap();
        let saved = Settings::load(&support).unwrap();
        assert!(!saved.enabled);
        let id = saved.profiles[0].id.clone();

        // Disabled with an imported profile: still refused!
        assert!(ensure_cli_profile_running(&support, "auto", Some(&id)).is_err());
        assert!(ensure_cli_profile_running(&support, "auto", None).is_err());

        // Enabled with no imported profiles (blank only, no running GUI browser): refused!
        let blank_settings = Settings {
            enabled: true,
            port: 46100,
            default_profile: None,
            profiles: Vec::new(),
            bot_sessions: Vec::new(),
            launched: Vec::new(),
        };
        blank_settings.save(&support).unwrap();
        assert!(ensure_cli_profile_running(&support, "auto", None).is_err());
        assert!(ensure_cli_profile_running(&support, "auto", Some("brave-missing")).is_err());
    }

    #[test]
    fn disable_shuts_down_tracked_browsers_and_clears_records() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let listener = reserve(0).unwrap();
        let port = listener.local_addr().unwrap().port();
        let ws = format!("ws://127.0.0.1:{port}/devtools/browser/1111-2222");
        let ws_reply = ws.clone();
        let server = std::thread::spawn(move || {
            use std::io::{BufRead, BufReader, Write};
            let body = serde_json::json!({"webSocketDebuggerUrl": ws_reply}).to_string();
            // Serve /json/version for reap + stop_tracked checks, then drop after Browser.close fails quickly.
            for _ in 0..2 {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut lines = BufReader::new(&stream).lines().map(Result::unwrap);
                let req = lines.next().unwrap_or_default();
                for line in lines {
                    if line.is_empty() {
                        break;
                    }
                }
                if req.starts_with("GET /json/version ") {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                } else {
                    break;
                }
            }
        });

        let settings = Settings {
            enabled: true,
            port: 46200,
            default_profile: Some("brave-work".into()),
            profiles: Vec::new(),
            bot_sessions: Vec::new(),
            launched: vec![TrackedBrowser {
                profile_id: Some("brave-work".into()),
                user_data_dir: root.path().join("prof"),
                pid: std::process::id(),
                port,
                ws,
            }],
        };
        settings.save(&support).unwrap();

        let mut session = Session::default();
        session.apply(&support, &home, "system", Action::Disable).unwrap();
        let after = Settings::load(&support).unwrap();
        assert!(!after.enabled);
        assert!(after.launched.is_empty());
        server.join().unwrap();
    }

    #[test]
    fn concurrent_settings_updates_do_not_lose_profiles_or_duplicate_ports() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let count = 8usize;
        std::thread::scope(|s| {
            let handles: Vec<_> = (0..count)
                .map(|i| {
                    let support = &support;
                    s.spawn(move || {
                        with_settings_lock(support, |settings| {
                            let port = settings.allocate_port()?;
                            settings.profiles.push(StoredProfile {
                                id: format!("brave-p{i}"),
                                name: format!("P{i}"),
                                browser: "brave".into(),
                                folder: "Default".into(),
                                email: None,
                                avatar: None,
                                source_dir: PathBuf::from(format!("src-{i}")),
                                port,
                                extension_count: 0,
                                last_refresh_ms: i as u64,
                                cookies_only: false,
                            });
                            Ok(((), true))
                        })
                        .unwrap();
                    })
                })
                .collect();
            for h in handles {
                h.join().unwrap();
            }
        });
        let saved = Settings::load(&support).unwrap();
        assert_eq!(saved.profiles.len(), count);
        let ports: HashSet<u16> = saved.profiles.iter().map(|p| p.port).collect();
        assert_eq!(ports.len(), count);
        for i in 0..count {
            assert!(saved.profiles.iter().any(|p| p.id == format!("brave-p{i}")));
        }
    }

    #[test]
    fn import_picked_profiles_creates_separate_folders_ports_and_default() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let brave_dir = root.path().join("brave-data");
        let chrome_dir = root.path().join("chrome-data");
        let ext_id = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        fs::create_dir_all(brave_dir.join("Default").join("Extensions").join(ext_id)).unwrap();
        fs::create_dir_all(chrome_dir.join("Profile 1").join("Cache")).unwrap();
        fs::write(brave_dir.join("Local State"), r#"{"profile":{"info_cache":{}}}"#).unwrap();
        fs::write(chrome_dir.join("Local State"), r#"{"profile":{"info_cache":{}}}"#).unwrap();
        fs::write(brave_dir.join("Default").join("Preferences"), "{}").unwrap();
        fs::write(chrome_dir.join("Profile 1").join("Preferences"), "{}").unwrap();
        fs::write(chrome_dir.join("Profile 1").join("Cache").join("x"), "skip").unwrap();

        let mut session = Session::default();
        browser_mcp::install_fixture(&support);
        session.apply(&support, &home, "system", Action::Install).unwrap();

        let records = vec![
            profiles::SourceRecord {
                source_id: "brave:1:Default".into(),
                browser: "brave".into(),
                browser_name: "Brave",
                source_dir: brave_dir,
                folder: "Default".into(),
                name: "Praca".into(),
                email: Some("a@example.com".into()),
                avatar: None,
                extension_count: 1,
                browser_installed: true,
                locked: false,
                access_blocked: false,
            },
            profiles::SourceRecord {
                source_id: "chrome:2:Profile 1".into(),
                browser: "chrome".into(),
                browser_name: "Chrome",
                source_dir: chrome_dir,
                folder: "Profile 1".into(),
                name: "Osobisty".into(),
                email: None,
                avatar: None,
                extension_count: 0,
                browser_installed: true,
                locked: false,
                access_blocked: false,
            },
        ];

        session.import_picked_profiles(&support, &home, records).unwrap();
        let saved = Settings::load(&support).unwrap();
        assert!(!saved.enabled);
        assert_eq!(saved.profiles.len(), 2);
        assert_eq!(saved.default_profile.as_deref(), Some(saved.profiles[0].id.as_str()));
        assert_ne!(saved.profiles[0].port, 0);
        assert_ne!(saved.profiles[1].port, 0);
        assert_ne!(saved.profiles[0].port, saved.profiles[1].port);
        assert_eq!(saved.profiles[0].extension_count, 1);
        let d2 = desk_profile_dir(&support, &saved.profiles[1].id).unwrap();
        assert!(!d2.join("Profile 1").join("Cache").exists());

        // Importing profiles doesn't change the installed package.
        let st = session.status(&support, &home, "system", true).unwrap();
        assert!(st.agents.claude && st.agents.codex && st.agents.gemini);
    }

    #[test]
    fn refresh_checks_browser_and_remove_keeps_installed_package() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let src_dir = root.path().join("source");
        fs::create_dir_all(src_dir.join("Default").join("Network")).unwrap();
        fs::write(src_dir.join("Local State"), r#"{"profile":{"info_cache":{}}}"#).unwrap();
        fs::write(src_dir.join("Default").join("Network").join("Cookies"), "v1").unwrap();
        fs::write(src_dir.join("Default").join("Preferences"), "{}").unwrap();

        let id = "missing-work";
        let dest = desk_profile_dir(&support, id).unwrap();
        copy_profile_atomic(&src_dir, "Default", &dest, "Browser").unwrap();
        let settings = Settings {
            enabled: false,
            port: 44100,
            default_profile: Some(id.into()),
            profiles: vec![
                StoredProfile {
                    id: id.into(),
                    name: "Work".into(),
                    browser: "nonexistent-browser-id".into(),
                    folder: "Default".into(),
                    email: None,
                    avatar: None,
                    source_dir: src_dir.clone(),
                    port: 44101,
                    extension_count: 0,
                    last_refresh_ms: 1,
                    cookies_only: false,
                },
                StoredProfile {
                    id: "other-missing".into(),
                    name: "Other".into(),
                    browser: "another-missing-id".into(),
                    folder: "Default".into(),
                    email: None,
                    avatar: None,
                    source_dir: src_dir.clone(),
                    port: 44102,
                    extension_count: 0,
                    last_refresh_ms: 1,
                    cookies_only: false,
                },
            ],
            bot_sessions: Vec::new(),
            launched: Vec::new(),
        };
        settings.save(&support).unwrap();
        browser_mcp::install_fixture(&support);

        let mut session = Session::default();
        session.apply(&support, &home, "system", Action::Install).unwrap();

        // refresh_profile refuses when the source browser is not installed.
        assert!(session.refresh_profile(&support, id).is_err());

        // Removing the default profile skips unavailable fallbacks and picks None.
        session.remove_profile(&support, &home, id).unwrap();
        assert!(!dest.exists());
        assert!(src_dir.join("Default").join("Network").join("Cookies").is_file());
        let saved = Settings::load(&support).unwrap();
        assert_eq!(saved.profiles.len(), 1);
        assert!(saved.default_profile.is_none());

        // Removing a profile doesn't affect the pinned package.
        let st = session.status(&support, &home, "system", true).unwrap();
        assert!(st.agents.claude && st.agents.codex && st.agents.gemini);
    }

    #[test]
    fn linux_appimage_uses_stable_appimage_path_instead_of_mount() {
        let root = tempdir().unwrap();
        let appimage = root.path().join("Desk.AppImage");
        let mount_exe = root.path().join("tmp").join(".mount_xyz").join("desk");
        fs::write(&appimage, "fake-appimage").unwrap();

        let picked = resolve_desk_exe_for(true, Some(appimage.as_os_str()), Some(mount_exe.clone()));
        assert_eq!(picked, Some(appimage.clone()));
        // On non-Linux, APPIMAGE is ignored.
        let non_linux = resolve_desk_exe_for(false, Some(appimage.as_os_str()), Some(mount_exe.clone()));
        assert_eq!(non_linux, Some(mount_exe.clone()));
        // Relative or nonexistent APPIMAGE falls back to current_exe.
        let missing = root.path().join("missing.AppImage");
        assert_eq!(
            resolve_desk_exe_for(true, Some(missing.as_os_str()), Some(mount_exe.clone())),
            Some(mount_exe)
        );
    }

    #[test]
    fn windows_source_probe_is_throttled_unless_forced() {
        assert!(should_probe_sources(true, false, None));
        assert!(!should_probe_sources(true, false, Some(Duration::from_secs(3))));
        assert!(should_probe_sources(true, true, Some(Duration::from_secs(3))));
        assert!(should_probe_sources(true, false, Some(Duration::from_secs(30))));
        assert!(should_probe_sources(false, false, Some(Duration::from_secs(3))));
    }

    #[test]
    fn importing_while_blank_profile_runs_stops_it_and_warns() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let src_dir = root.path().join("brave-data");
        fs::create_dir_all(src_dir.join("Default")).unwrap();
        fs::write(src_dir.join("Local State"), r#"{"profile":{"info_cache":{}}}"#).unwrap();
        fs::write(src_dir.join("Default").join("Preferences"), "{}").unwrap();

        let listener = reserve(0).unwrap();
        let port = listener.local_addr().unwrap().port();
        let ws = format!("ws://127.0.0.1:{port}/devtools/browser/9999-aaaa");
        let ws_reply = ws.clone();
        let server = std::thread::spawn(move || {
            use std::io::{BufRead, BufReader, Write};
            let body = serde_json::json!({"webSocketDebuggerUrl": ws_reply}).to_string();
            for _ in 0..3 {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut lines = BufReader::new(&stream).lines().map(Result::unwrap);
                let req = lines.next().unwrap_or_default();
                for line in lines {
                    if line.is_empty() {
                        break;
                    }
                }
                if req.starts_with("GET /json/version ") {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                } else {
                    break;
                }
            }
        });

        let settings = Settings {
            enabled: true,
            port,
            default_profile: None,
            profiles: Vec::new(),
            bot_sessions: Vec::new(),
            launched: vec![TrackedBrowser {
                profile_id: None,
                user_data_dir: root.path().join("blank"),
                pid: std::process::id(),
                port,
                ws,
            }],
        };
        settings.save(&support).unwrap();

        let mut session = Session::default();
        let msg = session
            .import_picked_profiles(
                &support,
                &home,
                vec![make_source_record("brave", "Brave", src_dir, "Default", "Work")],
            )
            .unwrap();
        assert!(msg.contains("Zatrzymano") || msg.contains("Stopped"), "{msg}");
        let saved = Settings::load(&support).unwrap();
        assert!(!saved.enabled);
        assert!(saved.launched.is_empty());
        assert_eq!(saved.default_profile.as_deref(), Some(saved.profiles[0].id.as_str()));
        server.join().unwrap();
    }

    #[test]
    fn bot_sessions_allocate_isolated_folders_unique_ports_and_summaries() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let mut session = Session::default();

        let s1 = session
            .ensure_bot_session_summary(&support, "auto", "chatgpt-dot", Some("ChatGPT Dot"))
            .unwrap();
        let s2 = session
            .ensure_bot_session_summary(&support, "auto", "bot:my-bot-1", Some("My Bot"))
            .unwrap();

        assert_eq!(s1.id, "bot:chatgpt-dot");
        assert_eq!(s1.name, "ChatGPT Dot");
        assert_eq!(s1.kind, "bot");
        assert_ne!(s1.port, 0);

        assert_eq!(s2.id, "bot:my-bot-1");
        assert_eq!(s2.name, "My Bot");
        assert_eq!(s2.kind, "bot");
        assert_ne!(s2.port, 0);
        assert_ne!(s1.port, s2.port);

        // Dedicated isolated persistent user-data folders exist under <support>/agent-browser/bots/<id>/.
        assert!(support.join("agent-browser").join("bots").join("chatgpt-dot").join("Default").is_dir());
        assert!(support.join("agent-browser").join("bots").join("my-bot-1").join("Default").is_dir());

        // Embed status exposes Desk + both bot sessions and tracks the active profile id.
        let st = session.embed_status(&support, "auto", Some("bot:chatgpt-dot")).unwrap();
        assert_eq!(st.active_profile_id.as_deref(), Some("bot:chatgpt-dot"));
        assert_eq!(st.profile_name, "ChatGPT Dot");
        assert!(st.sessions.iter().any(|s| s.id == "desk" && s.kind == "desk"));
        assert!(st.sessions.iter().any(|s| s.id == "bot:chatgpt-dot" && s.kind == "bot"));
        assert!(st.sessions.iter().any(|s| s.id == "bot:my-bot-1" && s.kind == "bot"));

        // Selecting explicit "desk" stays on Desk even when a default imported profile exists.
        let st_desk = session.embed_status(&support, "auto", Some("desk")).unwrap();
        assert_eq!(st_desk.active_profile_id.as_deref(), Some("desk"));
    }

    #[test]
    fn bot_sessions_expose_mcp_specs_when_enabled_or_running() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        browser_mcp::install_fixture(&support);
        let mut session = Session::default();
        let bot_sum = session
            .ensure_bot_session_summary(&support, "auto", "bot-alpha", Some("Alpha"))
            .unwrap();

        // Disabled and not running: no MCP specs yet.
        assert!(tile_mcp_specs(&support).is_empty());

        // Mark bot running (even while global `enabled` is false) -> exposes bot MCP spec when a Chromium browser is installed on the host.
        with_settings_lock(&support, |settings| {
            settings.upsert_launched(TrackedBrowser {
                profile_id: Some(bot_sum.id.clone()),
                user_data_dir: support.join("agent-browser").join("bots").join("bot-alpha"),
                pid: std::process::id(),
                port: bot_sum.port,
                ws: format!("ws://127.0.0.1:{}/devtools/browser/aaaa-1111", bot_sum.port),
            });
            Ok(((), true))
        })
        .unwrap();

        let specs = tile_mcp_specs(&support);
        if browser::find_any_chromium().is_some() {
            assert!(
                specs.iter().any(|s| s.name == "desk-browser-bot-bot-alpha"),
                "expected bot MCP spec in {specs:?}"
            );
        }
    }

    #[test]
    fn import_folder_rejects_unknown_browser_or_empty_folder() {
        let root = tempdir().unwrap();
        let support = root.path().join("support");
        let home = root.path().join("home");
        let empty = root.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        let mut session = Session::default();
        assert!(session.import_folder(&support, &home, "unknown", &empty).is_err());
        assert!(session.import_folder(&support, &home, "chrome", &empty).is_err());
    }
}