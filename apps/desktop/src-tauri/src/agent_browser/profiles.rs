//! Discovery and private, file-level copying of Chromium browser profiles.
//! Never reads, decrypts, logs or transmits cookie or password values.
//! Only `Local State` metadata under `profile.info_cache` is parsed for display.

use crate::browser::{self, SOURCE_BROWSERS};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Pure cache subdirectories skipped when copying a browser profile to save disk.
const SKIP_CACHE_DIRS: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "GrShaderCache",
    "ShaderCache",
    "DawnCache",
    "DawnWebGPUCache",
    "DawnGraphiteCache",
    "GraphiteDawnCache",
    "Media Cache",
    "CacheStorage",
    "ScriptCache",
    "Crashpad",
    "blob_storage",
];

/// Process-lock and Desk-marker files that must never be copied from a source profile.
const SKIP_FILES: &[&str] = &[
    "SingletonLock",
    "SingletonCookie",
    "SingletonSocket",
    "lockfile",
    "RunningChromeVersion",
    "DevToolsActivePort",
    ".desk-access",
];

/// Cookie SQLite store files (and sidecar WAL/SHM/journal files), relative to a profile folder.
const COOKIE_STORE_FILES: &[&str] = &[
    "Network/Cookies",
    "Network/Cookies-journal",
    "Network/Cookies-wal",
    "Network/Cookies-shm",
    "Cookies",
    "Cookies-journal",
    "Cookies-wal",
    "Cookies-shm",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct LocalStateEntry {
    pub folder: String,
    pub name: String,
    pub email: Option<String>,
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredProfile {
    pub id: String,
    pub name: String,
    /// Canonical source browser id (`chrome`, `brave`, `browseros`, `arc`, `edge`, ...).
    pub browser: String,
    /// Source profile directory name inside `source_dir` (`Default`, `Profile 1`, ...).
    pub folder: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
    /// Server-side source user-data directory; never supplied by the webview.
    pub source_dir: PathBuf,
    /// Dedicated loopback DevTools port used when this profile is not the default.
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub extension_count: usize,
    #[serde(default)]
    pub last_refresh_ms: u64,
    #[serde(default)]
    pub cookies_only: bool,
}

/// Persistent isolated browser session owned by a specific Desk bot.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct BotBrowserSession {
    /// Canonical session id: `"bot:<safe_bot_id>"`.
    pub id: String,
    /// Sanitized bot folder slug under `<support>/agent-browser/bots/<bot_id>/`.
    pub bot_id: String,
    pub name: String,
    /// Pinned Chromium browser id so cookie encryption keys stay consistent across restarts.
    #[serde(default)]
    pub browser: Option<String>,
    /// Dedicated loopback DevTools port on `127.0.0.1`.
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub created_ms: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveredProfile {
    pub source_id: String,
    pub browser: String,
    pub browser_name: String,
    pub folder: String,
    pub name: String,
    pub email: Option<String>,
    pub avatar: Option<String>,
    pub extension_count: usize,
    pub browser_installed: bool,
    pub locked: bool,
    pub already_imported: bool,
    #[serde(default)]
    pub access_blocked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeskProfileView {
    pub id: String,
    pub name: String,
    pub browser: String,
    pub browser_name: &'static str,
    pub folder: String,
    pub email: Option<String>,
    pub avatar: Option<String>,
    pub extension_count: usize,
    pub last_refresh_ms: u64,
    pub is_default: bool,
    pub active: bool,
    pub available: bool,
    pub unavailable_reason: Option<String>,
    pub cookies_only: bool,
}

/// Internal discovery record retaining the real filesystem directory path.
#[derive(Debug, Clone)]
pub(super) struct SourceRecord {
    pub source_id: String,
    pub browser: String,
    pub browser_name: &'static str,
    pub source_dir: PathBuf,
    pub folder: String,
    pub name: String,
    pub email: Option<String>,
    pub avatar: Option<String>,
    pub extension_count: usize,
    pub browser_installed: bool,
    pub locked: bool,
    pub access_blocked: bool,
}

pub(super) fn platform_id() -> &'static str {
    match browser::current_os() {
        browser::Os::Macos => "macos",
        browser::Os::Windows => "windows",
        browser::Os::Linux => "linux",
    }
}

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn fnv1a_32(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0x811c9dc5u32, |h, b| {
        (h ^ u32::from(*b)).wrapping_mul(0x01000193)
    })
}

pub(super) fn make_source_id(browser: &str, source_dir: &Path, folder: &str) -> String {
    let key = source_dir.to_string_lossy();
    format!("{browser}:{:08x}:{folder}", fnv1a_32(key.as_bytes()))
}

pub(super) fn safe_folder_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && name != "System Profile"
        && name != "Guest Profile"
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
}

pub(super) fn is_desk_profile_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('-')
        && !id.ends_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub(super) fn is_safe_bot_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 64
        && slug != "."
        && slug != ".."
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// Sanitize a bot id (with or without `"bot:"` prefix) into a safe filesystem slug
/// under `<support>/agent-browser/bots/<slug>/`.
pub(super) fn sanitize_bot_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix("bot:").unwrap_or(trimmed).trim();
    if stripped.is_empty()
        || stripped == "."
        || stripped == ".."
        || stripped.contains("..")
        || stripped.contains('/')
        || stripped.contains('\\')
        || stripped.contains('\0')
    {
        return Err(tr!(
            "Nieprawidłowy identyfikator sesji bota.",
            "Invalid bot browser session id."
        )
        .into());
    }
    let mut slug = String::new();
    let mut prev_sep = true;
    for ch in stripped.chars() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        let mapped = match lower {
            'ą' => 'a',
            'ć' => 'c',
            'ę' => 'e',
            'ł' => 'l',
            'ń' => 'n',
            'ó' => 'o',
            'ś' => 's',
            'ź' | 'ż' => 'z',
            c if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' => c,
            _ => '-',
        };
        if mapped == '-' {
            if !prev_sep && slug.len() < 64 {
                slug.push('-');
                prev_sep = true;
            }
        } else if slug.len() < 64 {
            slug.push(mapped);
            prev_sep = false;
        }
    }
    let clean = slug.trim_matches('-').to_string();
    if !is_safe_bot_slug(&clean) {
        return Err(tr!(
            "Nieprawidłowy identyfikator sesji bota.",
            "Invalid bot browser session id."
        )
        .into());
    }
    Ok(clean)
}

/// Return `(canonical_id = "bot:<safe>", safe_bot_id)`.
pub(super) fn canonical_bot_profile_id(raw: &str) -> Result<(String, String), String> {
    let safe = sanitize_bot_id(raw)?;
    Ok((format!("bot:{safe}"), safe))
}

pub(super) fn bots_root(support: &Path) -> PathBuf {
    support.join("agent-browser").join("bots")
}

pub(super) fn bot_profile_dir(support: &Path, safe_bot_id: &str) -> Result<PathBuf, String> {
    if !is_safe_bot_slug(safe_bot_id) {
        return Err(tr!(
            "Nieprawidłowy identyfikator sesji bota.",
            "Invalid bot browser session id."
        )
        .into());
    }
    Ok(bots_root(support).join(safe_bot_id))
}

pub(super) fn prepare_bot_profile(support: &Path, safe_bot_id: &str) -> Result<PathBuf, String> {
    let target = bot_profile_dir(support, safe_bot_id)?;
    let default_dir = ensure_agent_browser_path(support, &["bots", safe_bot_id, "Default"]).map_err(|e| {
        tr!(
            format!("Nie można utworzyć izolowanego profilu przeglądarki bota. {e}"),
            format!("Cannot create isolated bot browser profile. {e}")
        )
    })?;
    let profile = default_dir
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or(target);
    std::path::absolute(profile).map_err(|e| e.to_string())
}

pub(super) fn unique_profile_id(
    browser: &str,
    label: &str,
    folder: &str,
    existing: &[StoredProfile],
) -> String {
    let raw = if label.trim().is_empty() { folder } else { label };
    let mut slug = String::new();
    let mut prev_dash = true;
    for ch in raw.chars() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        let mapped = match lower {
            'ą' => 'a',
            'ć' => 'c',
            'ę' => 'e',
            'ł' => 'l',
            'ń' => 'n',
            'ó' => 'o',
            'ś' => 's',
            'ź' | 'ż' => 'z',
            c if c.is_ascii_lowercase() || c.is_ascii_digit() => c,
            _ => '-',
        };
        if mapped == '-' {
            if !prev_dash && slug.len() < 36 {
                slug.push('-');
                prev_dash = true;
            }
        } else if slug.len() < 36 {
            slug.push(mapped);
            prev_dash = false;
        }
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "profile" } else { slug };
    let base = format!("{browser}-{slug}");
    let mut candidate = base.clone();
    let mut n = 2u32;
    while existing.iter().any(|p| p.id == candidate) {
        candidate = format!("{base}-{n}");
        n += 1;
    }
    candidate
}

pub(crate) fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
    }
    #[cfg(not(windows))]
    {
        meta.is_symlink()
    }
}

pub(crate) fn reject_link(path: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if is_link(&meta) => Err(std::io::ErrorKind::InvalidInput.into()),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

pub(crate) fn private_dir(path: &Path) -> std::io::Result<()> {
    reject_link(path)?;
    #[cfg(unix)]
    let created = {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    };
    #[cfg(not(unix))]
    let created = fs::create_dir(path);
    match created {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let metadata = fs::symlink_metadata(path)?;
    if is_link(&metadata) || !metadata.is_dir() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Reject symlinks on `support`, `support/agent-browser`, and every subdirectory
/// in `subdirs` BEFORE calling `create_dir_all` or `create_dir`.
pub(crate) fn ensure_agent_browser_path(support: &Path, subdirs: &[&str]) -> std::io::Result<PathBuf> {
    reject_link(support)?;
    let ab = support.join("agent-browser");
    reject_link(&ab)?;
    let mut check = ab.clone();
    for sub in subdirs {
        check.push(sub);
        reject_link(&check)?;
    }
    fs::create_dir_all(support)?;
    private_dir(&ab)?;
    let mut cur = ab;
    for sub in subdirs {
        cur.push(sub);
        private_dir(&cur)?;
    }
    Ok(cur)
}

/// Validate that neither `agent-browser`, any intermediate directory under it,
/// nor `dest_user_data_dir` itself is a symlink before creating missing parents.
fn ensure_dest_parent(dest_user_data_dir: &Path) -> std::io::Result<()> {
    let parent = dest_user_data_dir
        .parent()
        .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    reject_link(dest_user_data_dir)?;
    let mut rel_tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = Some(parent);
    let mut ab_dir: Option<PathBuf> = None;
    while let Some(dir) = cur {
        if dir.file_name().is_some_and(|n| n == "agent-browser") {
            ab_dir = Some(dir.to_path_buf());
            break;
        }
        if let Some(name) = dir.file_name() {
            rel_tail.push(name.to_os_string());
        }
        cur = dir.parent();
    }
    if let Some(ab) = ab_dir {
        if let Some(support) = ab.parent()
            && !support.as_os_str().is_empty()
        {
            reject_link(support)?;
        }
        reject_link(&ab)?;
        let mut check = ab.clone();
        for seg in rel_tail.iter().rev() {
            check.push(seg);
            reject_link(&check)?;
        }
        if let Some(support) = ab.parent()
            && !support.as_os_str().is_empty()
        {
            fs::create_dir_all(support)?;
        }
        private_dir(&ab)?;
        let mut build = ab;
        for seg in rel_tail.iter().rev() {
            build.push(seg);
            private_dir(&build)?;
        }
        Ok(())
    } else {
        reject_link(parent)?;
        fs::create_dir_all(parent)?;
        private_dir(parent)
    }
}

pub(super) fn profiles_root(support: &Path) -> PathBuf {
    support.join("agent-browser").join("profiles")
}

pub(super) fn desk_profile_dir(support: &Path, id: &str) -> Result<PathBuf, String> {
    if !is_desk_profile_id(id) {
        return Err(tr!("Nieprawidłowy identyfikator profilu Desk.", "Invalid Desk profile id.").into());
    }
    Ok(profiles_root(support).join(id))
}

/// Parse only `profile.info_cache` metadata from a Chromium `Local State` file.
/// Never reads or exposes `os_crypt` or any secret field.
pub(super) fn parse_local_state(bytes: &[u8]) -> Result<Vec<LocalStateEntry>, String> {
    let root: Value = serde_json::from_slice(bytes)
        .map_err(|_| tr!("Nieprawidłowy plik Local State przeglądarki.", "Invalid browser Local State file.").to_string())?;
    let Some(cache) = root
        .get("profile")
        .and_then(|p| p.get("info_cache"))
        .and_then(Value::as_object)
    else {
        return Ok(Vec::new());
    };
    let clean = |v: Option<&Value>| -> Option<String> {
        v.and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let mut entries = Vec::new();
    for (folder, info) in cache {
        if !safe_folder_name(folder) || !info.is_object() {
            continue;
        }
        let name = clean(info.get("name"))
            .or_else(|| clean(info.get("shortcut_name")))
            .or_else(|| clean(info.get("gaia_name")))
            .unwrap_or_else(|| folder.clone());
        let email = clean(info.get("user_name"));
        let avatar = clean(info.get("avatar_icon"))
            .or_else(|| clean(info.get("gaia_picture_file_name")));
        entries.push(LocalStateEntry {
            folder: folder.clone(),
            name,
            email,
            avatar,
        });
    }
    entries.sort_by(|a, b| {
        let rank = |f: &str| if f == "Default" { 0u8 } else { 1u8 };
        (rank(&a.folder), a.name.to_lowercase(), a.folder.to_lowercase()).cmp(&(
            rank(&b.folder),
            b.name.to_lowercase(),
            b.folder.to_lowercase(),
        ))
    });
    Ok(entries)
}

/// Count installed Chromium extensions (valid 32-char `a..=p` ID subdirectories).
pub(super) fn count_extensions(profile_dir: &Path) -> usize {
    let Ok(entries) = fs::read_dir(profile_dir.join("Extensions")) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|entry| {
            let Ok(ft) = entry.file_type() else {
                return false;
            };
            if !ft.is_dir() {
                return false;
            }
            let name = entry.file_name();
            let Some(id) = name.to_str() else {
                return false;
            };
            id.len() == 32 && id.bytes().all(|b| matches!(b, b'a'..=b'p'))
        })
        .count()
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileExtension {
    pub id: String,
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileBookmark {
    pub label: String,
    pub url: String,
}

fn resolve_ext_message(version_dir: &Path, raw_name: &str, default_locale: Option<&str>) -> String {
    let Some(inner) = raw_name.strip_prefix("__MSG_").and_then(|s| s.strip_suffix("__")) else {
        return raw_name.to_string();
    };
    let mut locales: Vec<&str> = vec!["pl", "en", "en_US", "en_GB"];
    if let Some(dl) = default_locale
        && !dl.trim().is_empty()
    {
        locales.insert(1, dl.trim());
    }
    let key_lower = inner.to_ascii_lowercase();
    for loc in locales {
        let path = version_dir.join("_locales").join(loc).join("messages.json");
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        let Some(obj) = val.as_object() else {
            continue;
        };
        if let Some(msg) = obj
            .get(inner)
            .or_else(|| {
                obj.iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(&key_lower))
                    .map(|(_, v)| v)
            })
            .and_then(|v| v.get("message"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return msg.to_string();
        }
    }
    raw_name.to_string()
}

/// Inspect installed Chromium extensions (`Extensions/<32-char-id>/<version>/manifest.json`).
pub(super) fn list_profile_extensions(profile_dir: &Path) -> Vec<ProfileExtension> {
    let Ok(entries) = fs::read_dir(profile_dir.join("Extensions")) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        if id.len() != 32 || !id.bytes().all(|b| matches!(b, b'a'..=b'p')) {
            continue;
        }
        let mut versions: Vec<PathBuf> = fs::read_dir(entry.path())
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir() && p.join("manifest.json").is_file())
            .collect();
        versions.sort();
        let Some(latest_dir) = versions.pop() else {
            continue;
        };
        let version = latest_dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let name = fs::read(latest_dir.join("manifest.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .map(|m| {
                let raw = m
                    .get("short_name")
                    .or_else(|| m.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or(&id);
                let dl = m.get("default_locale").and_then(Value::as_str);
                resolve_ext_message(&latest_dir, raw, dl)
            })
            .unwrap_or_else(|| id.clone());
        out.push(ProfileExtension { id, name, version });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

fn collect_bookmarks_node(node: &Value, out: &mut Vec<ProfileBookmark>, limit: usize) {
    if out.len() >= limit {
        return;
    }
    if node.get("type").and_then(Value::as_str) == Some("url") {
        if let Some(url) = node.get("url").and_then(Value::as_str).map(str::trim)
            && (url.starts_with("http://") || url.starts_with("https://"))
        {
            let label = node
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(url);
            if !out.iter().any(|b| b.url == url) {
                out.push(ProfileBookmark {
                    label: label.chars().take(36).collect(),
                    url: url.to_string(),
                });
            }
        }
        return;
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_bookmarks_node(child, out, limit);
            if out.len() >= limit {
                break;
            }
        }
    }
}

/// Read top bookmarks from a copied Chromium profile's `Bookmarks` JSON file.
pub(super) fn list_profile_bookmarks(profile_dir: &Path, limit: usize) -> Vec<ProfileBookmark> {
    let Ok(bytes) = fs::read(profile_dir.join("Bookmarks")) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(roots) = val.get("roots").and_then(Value::as_object) {
        for key in ["bookmark_bar", "other", "synced"] {
            if let Some(node) = roots.get(key) {
                collect_bookmarks_node(node, &mut out, limit);
            }
        }
    }
    out
}

/// Carry over installed Chromium extensions (without cookies/logins) from an imported
/// profile into a secondary Desk or bot Chromium profile when the destination has no
/// extensions yet.
pub(super) fn sync_extensions_into_profile(src_profile_dir: &Path, dst_profile_dir: &Path) {
    if count_extensions(dst_profile_dir) > 0 || count_extensions(src_profile_dir) == 0 {
        return;
    }
    for subdir in [
        "Extensions",
        "Local Extension Settings",
        "Sync Extension Settings",
        "Extension Rules",
        "Extension Scripts",
        "Extension State",
        "Managed Extension Settings",
    ] {
        let src = src_profile_dir.join(subdir);
        if src.is_dir() && fs::symlink_metadata(&src).is_ok_and(|m| !is_link(&m)) {
            let _ = copy_dir_filtered(&src, &dst_profile_dir.join(subdir));
        }
    }
    let src_prefs_path = src_profile_dir.join("Preferences");
    let dst_prefs_path = dst_profile_dir.join("Preferences");
    if let Ok(src_bytes) = fs::read(&src_prefs_path)
        && let Ok(src_json) = serde_json::from_slice::<Value>(&src_bytes)
        && let Some(ext_section) = src_json.get("extensions").cloned()
    {
        let mut dst_json = fs::read(&dst_prefs_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({}));
        if let Some(map) = dst_json.as_object_mut() {
            map.insert("extensions".to_string(), ext_section);
            if let Ok(bytes) = serde_json::to_vec(&dst_json) {
                let _ = fs::write(&dst_prefs_path, bytes);
            }
        }
    }
}

fn is_permission_denied(err: &std::io::Error) -> bool {
    if err.kind() == std::io::ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(unix)]
    {
        matches!(err.raw_os_error(), Some(libc::EPERM) | Some(libc::EACCES))
    }
    #[cfg(not(unix))]
    {
        false
    }
}

fn blocked_profile_name(browser_name: &str) -> String {
    tr!(
        format!("{browser_name} (wymaga dostępu macOS)"),
        format!("{browser_name} (requires macOS access)")
    )
}

fn make_blocked_record(
    browser_id: &str,
    browser_name: &'static str,
    dir: &Path,
    folder: &str,
    name: Option<String>,
) -> SourceRecord {
    SourceRecord {
        source_id: make_source_id(browser_id, dir, folder),
        browser: browser_id.to_string(),
        browser_name,
        source_dir: dir.to_path_buf(),
        folder: folder.to_string(),
        name: name.unwrap_or_else(|| blocked_profile_name(browser_name)),
        email: None,
        avatar: None,
        extension_count: 0,
        browser_installed: true,
        locked: false,
        access_blocked: true,
    }
}

fn looks_like_profile_dir(dir: &Path) -> bool {
    dir.join("Preferences").is_file() || !cookie_store_files(dir).is_empty()
}

/// Inspect one installed browser's user-data directory. Emits an `access_blocked`
/// record when macOS TCC blocks reading the directory or `Local State`.
pub(super) fn discover_installed_dir(
    browser_id: &str,
    browser_name: &'static str,
    dir: &Path,
    out: &mut Vec<SourceRecord>,
) {
    match fs::metadata(dir) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return,
        Err(e) if is_permission_denied(&e) => {
            out.push(make_blocked_record(browser_id, browser_name, dir, "Default", None));
            return;
        }
        Err(_) => return,
    }

    let local_state = dir.join("Local State");
    let entries = match fs::read(&local_state) {
        Ok(bytes) => {
            let mut parsed = parse_local_state(&bytes).unwrap_or_default();
            if parsed.is_empty() {
                let default_dir = dir.join("Default");
                if let Ok(meta) = fs::symlink_metadata(&default_dir)
                    && !is_link(&meta)
                    && meta.is_dir()
                    && looks_like_profile_dir(&default_dir)
                {
                    parsed.push(LocalStateEntry {
                        folder: "Default".to_string(),
                        name: browser_name.to_string(),
                        email: None,
                        avatar: None,
                    });
                }
            }
            parsed
        }
        Err(e) if is_permission_denied(&e) => {
            out.push(make_blocked_record(browser_id, browser_name, dir, "Default", None));
            return;
        }
        Err(_) => match fs::read_dir(dir) {
            Err(e) if is_permission_denied(&e) => {
                out.push(make_blocked_record(browser_id, browser_name, dir, "Default", None));
                return;
            }
            Err(_) => return,
            Ok(_) => {
                let default_dir = dir.join("Default");
                match fs::read_dir(&default_dir) {
                    Err(e) if is_permission_denied(&e) => {
                        out.push(make_blocked_record(browser_id, browser_name, dir, "Default", None));
                        return;
                    }
                    Ok(_) => {
                        if fs::symlink_metadata(&default_dir)
                            .is_ok_and(|m| !is_link(&m) && m.is_dir())
                            && looks_like_profile_dir(&default_dir)
                        {
                            vec![LocalStateEntry {
                                folder: "Default".to_string(),
                                name: browser_name.to_string(),
                                email: None,
                                avatar: None,
                            }]
                        } else {
                            return;
                        }
                    }
                    Err(_) => return,
                }
            }
        },
    };

    for entry in entries {
        let profile_dir = dir.join(&entry.folder);
        match fs::symlink_metadata(&profile_dir) {
            Err(e) if is_permission_denied(&e) => {
                out.push(make_blocked_record(
                    browser_id,
                    browser_name,
                    dir,
                    &entry.folder,
                    None,
                ));
                continue;
            }
            Err(_) => continue,
            Ok(meta) if is_link(&meta) || !meta.is_dir() => continue,
            Ok(_) => {}
        }
        if let Err(e) = fs::read_dir(&profile_dir) {
            if is_permission_denied(&e) {
                out.push(make_blocked_record(
                    browser_id,
                    browser_name,
                    dir,
                    &entry.folder,
                    None,
                ));
            }
            continue;
        }
        let locked = check_source_unlocked(dir, &entry.folder, browser_name).is_err();
        out.push(SourceRecord {
            source_id: make_source_id(browser_id, dir, &entry.folder),
            browser: browser_id.to_string(),
            browser_name,
            source_dir: dir.to_path_buf(),
            folder: entry.folder,
            name: entry.name,
            email: entry.email,
            avatar: entry.avatar,
            extension_count: count_extensions(&profile_dir),
            browser_installed: true,
            locked,
            access_blocked: false,
        });
    }
}

/// Inspect a user-picked folder (either a Chromium user-data root containing `Local State`
/// or a specific profile directory like `Default` / `Profile 1`). Used for native folder
/// picking, which grants macOS TCC access without requiring Full Disk Access.
pub(super) fn inspect_manual_source_folder(
    browser_id: &str,
    picked_dir: &Path,
) -> Result<Vec<SourceRecord>, String> {
    if !SOURCE_BROWSERS.contains(&browser_id) {
        return Err(tr!(
            format!("Nieobsługiwana przeglądarka źródłowa: {browser_id}."),
            format!("Unsupported source browser: {browser_id}.")
        ));
    }
    reject_link(picked_dir).map_err(|_| {
        tr!(
            "Wybrany folder nie może być dowiązaniem symbolicznym.",
            "Selected folder cannot be a symlink."
        )
        .to_string()
    })?;
    let meta = fs::metadata(picked_dir).map_err(|e| {
        tr!(
            format!("Nie można odczytać wybranego folderu. {e}"),
            format!("Cannot read the selected folder. {e}")
        )
    })?;
    if !meta.is_dir() {
        return Err(tr!(
            "Wybrana ścieżka nie jest folderem.",
            "Selected path is not a directory."
        )
        .into());
    }

    // Case 1: User picked the browser's user-data root (contains Local State or Default/).
    let browser_name_root = browser::display_name_for_source(browser_id, Some(picked_dir));
    let mut from_root = Vec::new();
    discover_installed_dir(browser_id, browser_name_root, picked_dir, &mut from_root);
    let readable_root: Vec<SourceRecord> = from_root
        .into_iter()
        .filter(|r| !r.access_blocked)
        .collect();
    if !readable_root.is_empty() {
        return Ok(readable_root);
    }

    // Case 2: User picked an individual profile folder (e.g. `.../Google/Chrome/Default`).
    if looks_like_profile_dir(picked_dir)
        && let Some(parent) = picked_dir.parent()
        && let Some(folder) = picked_dir.file_name().and_then(|n| n.to_str())
        && safe_folder_name(folder)
    {
        let bname = browser::display_name_for_source(browser_id, Some(parent));
        let entry = fs::read(parent.join("Local State"))
            .ok()
            .and_then(|bytes| parse_local_state(&bytes).ok())
            .and_then(|list| list.into_iter().find(|e| e.folder == folder));
        let locked = check_source_unlocked(parent, folder, bname).is_err();
        return Ok(vec![SourceRecord {
            source_id: make_source_id(browser_id, parent, folder),
            browser: browser_id.to_string(),
            browser_name: bname,
            source_dir: parent.to_path_buf(),
            folder: folder.to_string(),
            name: entry
                .as_ref()
                .map(|e| e.name.clone())
                .unwrap_or_else(|| format!("{bname} · {folder}")),
            email: entry.as_ref().and_then(|e| e.email.clone()),
            avatar: entry.as_ref().and_then(|e| e.avatar.clone()),
            extension_count: count_extensions(picked_dir),
            browser_installed: true,
            locked,
            access_blocked: false,
        }]);
    }

    Err(tr!(
        "Wybrany folder nie zawiera profilu przeglądarki Chromium (brak pliku Local State ani Preferences).",
        "Selected folder does not contain a Chromium browser profile (missing Local State or Preferences)."
    )
    .into())
}

/// Scan user-data directories for ALL installed Chromium browsers on this machine.
/// Never emits entries for uninstalled browsers; emits `access_blocked: true`
/// entries when macOS TCC blocks reading an installed browser's profile data.
pub(super) fn discover_sources(home: &Path) -> Vec<SourceRecord> {
    let mut out = Vec::new();
    for browser_id in SOURCE_BROWSERS {
        for dir in browser::user_data_dirs(browser_id, home) {
            // Hide uninstalled browsers completely (and enforce exact BrowserOS variant matching).
            let installed = browser::find_exact_for_source(browser_id, Some(&dir)).is_some();
            if !installed {
                continue;
            }
            let browser_name = browser::display_name_for_source(browser_id, Some(&dir));
            discover_installed_dir(browser_id, browser_name, &dir, &mut out);
        }
    }
    out
}

pub(super) fn should_skip_dir_name(name: &str) -> bool {
    SKIP_CACHE_DIRS.contains(&name)
}

pub(super) fn should_skip_file_name(name: &str) -> bool {
    SKIP_FILES.contains(&name)
}

/// Return existing regular cookie-store files (relative to `profile_dir`).
pub(super) fn cookie_store_files(profile_dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for rel in COOKIE_STORE_FILES {
        let mut path = profile_dir.to_path_buf();
        for part in rel.split('/') {
            path.push(part);
        }
        if let Ok(meta) = fs::symlink_metadata(&path)
            && meta.is_file()
            && !is_link(&meta)
        {
            let mut rel_path = PathBuf::new();
            for part in rel.split('/') {
                rel_path.push(part);
            }
            found.push(rel_path);
        }
    }
    found
}

#[cfg(unix)]
fn parse_singleton_pid(target: &str) -> Option<i32> {
    target
        .rsplit_once('-')?
        .1
        .parse::<i32>()
        .ok()
        .filter(|&pid| pid > 0)
}

#[cfg(unix)]
pub(super) fn singleton_lock_pid(user_data_dir: &Path) -> Option<i32> {
    let lock = user_data_dir.join("SingletonLock");
    let meta = fs::symlink_metadata(&lock).ok()?;
    if !meta.file_type().is_symlink() {
        return None;
    }
    let target = fs::read_link(&lock).ok()?;
    parse_singleton_pid(&target.to_string_lossy())
}

#[cfg(unix)]
fn pid_alive(pid: i32) -> bool {
    // SAFETY: signal 0 checks process existence without delivering a signal.
    let rc = unsafe { libc::kill(pid, 0) };
    if rc == 0 {
        return true;
    }
    matches!(
        std::io::Error::last_os_error().raw_os_error(),
        Some(libc::EPERM)
    )
}

/// Check that the source browser is not actively holding its SQLite stores open.
/// On Unix, Chromium writes a `SingletonLock` symlink pointing to `<host>-<pid>`;
/// stale locks from a dead PID are ignored. On Windows, SQLite files and `lockfile`
/// are probed with exclusive sharing mode without reading any bytes.
pub(super) fn check_source_unlocked(
    source_user_data_dir: &Path,
    profile_folder: &str,
    browser_name: &str,
) -> Result<(), String> {
    let locked_err = || {
        tr!(
            format!(
                "Przeglądarka {browser_name} jest uruchomiona (bazy SQLite są zablokowane). Zamknij wszystkie jej okna i spróbuj ponownie."
            ),
            format!(
                "{browser_name} is currently running (SQLite stores are locked). Close all its windows and try again."
            )
        )
    };
    #[cfg(unix)]
    {
        let lock = source_user_data_dir.join("SingletonLock");
        match fs::symlink_metadata(&lock) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(locked_err()),
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    if let Ok(target) = fs::read_link(&lock) {
                        let text = target.to_string_lossy();
                        if let Some(pid) = parse_singleton_pid(&text) {
                            if pid_alive(pid) {
                                return Err(locked_err());
                            }
                        } else {
                            return Err(locked_err());
                        }
                    } else {
                        return Err(locked_err());
                    }
                } else {
                    return Err(locked_err());
                }
            }
        }
        // Also ensure key lock files in Unix aren't unreadable/erroring; profile folder itself stays untouched.
        let _ = profile_folder;
        Ok(())
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let profile = source_user_data_dir.join(profile_folder);
        for candidate in [
            source_user_data_dir.join("lockfile"),
            profile.join("Network").join("Cookies"),
            profile.join("Cookies"),
            profile.join("Login Data"),
        ] {
            if !candidate.exists() {
                continue;
            }
            match fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&candidate)
            {
                Ok(_) => {}
                Err(e) if matches!(e.raw_os_error(), Some(32) | Some(33)) => {
                    return Err(locked_err());
                }
                Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                    return Err(locked_err());
                }
                Err(_) => {}
            }
        }
        Ok(())
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (source_user_data_dir, profile_folder, browser_name);
        Ok(())
    }
}

pub(super) fn copy_file_private(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::copy(src, dst)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dst, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn copy_local_state_verbatim(source_user_data_dir: &Path, dest_user_data_dir: &Path) -> std::io::Result<()> {
    let src = source_user_data_dir.join("Local State");
    let Ok(meta) = fs::symlink_metadata(&src) else {
        return Ok(());
    };
    if meta.is_file() && !is_link(&meta) {
        // Copied verbatim so Windows DPAPI `os_crypt` stays intact without parsing values.
        copy_file_private(&src, &dest_user_data_dir.join("Local State"))?;
    }
    Ok(())
}

fn copy_dir_filtered(src: &Path, dst: &Path) -> std::io::Result<()> {
    private_dir(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let src_path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&src_path) else {
            continue;
        };
        if is_link(&meta) {
            continue;
        }
        let dst_path = dst.join(&name);
        if meta.is_dir() {
            if should_skip_dir_name(&name_str) {
                continue;
            }
            copy_dir_filtered(&src_path, &dst_path)?;
        } else if meta.is_file() {
            if should_skip_file_name(&name_str) {
                continue;
            }
            copy_file_private(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

fn swap_staged_dir(staging: &Path, dest_user_data_dir: &Path) -> Result<(), String> {
    let parent = dest_user_data_dir
        .parent()
        .ok_or_else(|| "invalid destination path".to_string())?;
    let name = dest_user_data_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("profile");
    let nonce: u64 = rand::random();
    let pid = std::process::id();
    let backup = parent.join(format!(".bak-{name}-{pid}-{nonce:016x}"));
    let had_dest = fs::symlink_metadata(dest_user_data_dir).is_ok();
    if had_dest && let Err(e) = fs::rename(dest_user_data_dir, &backup) {
        let _ = fs::remove_dir_all(staging);
        return Err(e.to_string());
    }
    if let Err(e) = fs::rename(staging, dest_user_data_dir) {
        if had_dest {
            let _ = fs::rename(&backup, dest_user_data_dir);
        }
        let _ = fs::remove_dir_all(staging);
        return Err(e.to_string());
    }
    if had_dest {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

/// Atomically copy only the cookie store files (and root `Local State` verbatim)
/// into a private Desk profile folder via a sibling staging directory, re-checking
/// the source lock after copying before swapping over the old store.
/// Never reads, decrypts, logs or sends values.
pub(super) fn copy_cookie_store(
    source_user_data_dir: &Path,
    profile_folder: &str,
    dest_user_data_dir: &Path,
    browser_name: &str,
) -> Result<usize, String> {
    copy_cookie_store_inner(
        source_user_data_dir,
        profile_folder,
        dest_user_data_dir,
        browser_name,
        || Ok(()),
    )
}

fn copy_cookie_store_inner(
    source_user_data_dir: &Path,
    profile_folder: &str,
    dest_user_data_dir: &Path,
    browser_name: &str,
    before_recheck: impl FnOnce() -> Result<(), String>,
) -> Result<usize, String> {
    if !safe_folder_name(profile_folder) {
        return Err(tr!("Nieprawidłowa nazwa folderu profilu.", "Invalid profile folder name.").into());
    }
    let src_profile = source_user_data_dir.join(profile_folder);
    let src_meta = fs::symlink_metadata(&src_profile).map_err(|_| {
        tr!(
            format!("Nie znaleziono folderu profilu {browser_name}."),
            format!("Could not find the {browser_name} profile folder.")
        )
    })?;
    if is_link(&src_meta) || !src_meta.is_dir() {
        return Err(tr!(
            "Folder profilu źródłowego nie jest zwykłym katalogiem.",
            "Source profile folder is not a regular directory."
        )
        .into());
    }
    check_source_unlocked(source_user_data_dir, profile_folder, browser_name)?;
    let files = cookie_store_files(&src_profile);
    if files.is_empty() {
        return Err(tr!(
            format!("Nie znaleziono pliku ciasteczek w profilu {browser_name}."),
            format!("No cookie store found in the {browser_name} profile.")
        ));
    }
    ensure_dest_parent(dest_user_data_dir).map_err(|e| {
        tr!(
            format!("Nie można utworzyć prywatnego profilu Desk. {e}"),
            format!("Cannot create a private Desk profile. {e}")
        )
    })?;
    let parent = dest_user_data_dir
        .parent()
        .ok_or_else(|| "invalid destination path".to_string())?;
    let name = dest_user_data_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("profile");
    let nonce: u64 = rand::random();
    let pid = std::process::id();
    let staging = parent.join(format!(".staging-{name}-{pid}-{nonce:016x}"));

    let copy_res = (|| -> std::io::Result<usize> {
        private_dir(&staging)?;
        let staged_profile = staging.join(profile_folder);
        private_dir(&staged_profile)?;
        for rel in &files {
            let src = src_profile.join(rel);
            let dst = staged_profile.join(rel);
            if let Some(dir) = dst.parent() {
                private_dir(dir)?;
            }
            copy_file_private(&src, &dst)?;
        }
        copy_local_state_verbatim(source_user_data_dir, &staging)?;
        Ok(files.len())
    })();
    let copied = match copy_res {
        Ok(n) => n,
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(tr!(
                format!("Nie udało się skopiować bazy ciasteczek {browser_name}. {e}"),
                format!("Could not copy the {browser_name} cookie store. {e}")
            ));
        }
    };
    if let Err(e) = before_recheck().and_then(|_| {
        check_source_unlocked(source_user_data_dir, profile_folder, browser_name)
    }) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    swap_staged_dir(&staging, dest_user_data_dir)?;
    Ok(copied)
}

/// Atomically copy a whole Chromium profile (cookies, saved passwords store,
/// extensions + settings/local storage, preferences) into a private Desk folder,
/// skipping caches and lock files, re-checking the source lock before swapping.
/// Returns the copied extension count.
pub(super) fn copy_profile_atomic(
    source_user_data_dir: &Path,
    profile_folder: &str,
    dest_user_data_dir: &Path,
    browser_name: &str,
) -> Result<usize, String> {
    copy_profile_atomic_inner(
        source_user_data_dir,
        profile_folder,
        dest_user_data_dir,
        browser_name,
        || Ok(()),
    )
}

fn copy_profile_atomic_inner(
    source_user_data_dir: &Path,
    profile_folder: &str,
    dest_user_data_dir: &Path,
    browser_name: &str,
    before_recheck: impl FnOnce() -> Result<(), String>,
) -> Result<usize, String> {
    if !safe_folder_name(profile_folder) {
        return Err(tr!("Nieprawidłowa nazwa folderu profilu.", "Invalid profile folder name.").into());
    }
    let src_profile = source_user_data_dir.join(profile_folder);
    let src_meta = fs::symlink_metadata(&src_profile).map_err(|_| {
        tr!(
            format!("Nie znaleziono profilu źródłowego {browser_name}."),
            format!("Could not find the source {browser_name} profile.")
        )
    })?;
    if is_link(&src_meta) || !src_meta.is_dir() {
        return Err(tr!(
            "Folder profilu źródłowego nie jest zwykłym katalogiem.",
            "Source profile folder is not a regular directory."
        )
        .into());
    }
    check_source_unlocked(source_user_data_dir, profile_folder, browser_name)?;

    ensure_dest_parent(dest_user_data_dir).map_err(|e| {
        tr!(
            format!("Nie można użyć przekierowanego folderu profilu Desk. {e}"),
            format!("Refusing to use a redirected Desk profile folder. {e}")
        )
    })?;
    let parent = dest_user_data_dir
        .parent()
        .ok_or_else(|| "invalid destination path".to_string())?;
    let name = dest_user_data_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("profile");
    let nonce: u64 = rand::random();
    let pid = std::process::id();
    let staging = parent.join(format!(".staging-{name}-{pid}-{nonce:016x}"));

    let copy_res = (|| -> std::io::Result<usize> {
        private_dir(&staging)?;
        copy_local_state_verbatim(source_user_data_dir, &staging)?;
        copy_dir_filtered(&src_profile, &staging.join(profile_folder))?;
        Ok(count_extensions(&staging.join(profile_folder)))
    })();
    let ext_count = match copy_res {
        Ok(n) => n,
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(tr!(
                format!("Nie udało się skopiować profilu {browser_name}. {e}"),
                format!("Could not copy the {browser_name} profile. {e}")
            ));
        }
    };
    if let Err(e) = before_recheck().and_then(|_| {
        check_source_unlocked(source_user_data_dir, profile_folder, browser_name)
    }) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    swap_staged_dir(&staging, dest_user_data_dir)?;
    Ok(ext_count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parses_local_state_info_cache_without_reading_os_crypt() {
        let json = serde_json::json!({
            "os_crypt": { "encrypted_key": "DO-NOT-EXPOSURE-TEST" },
            "profile": {
                "info_cache": {
                    "Profile 2": { "name": "Praca", "user_name": "adam@firm.pl", "avatar_icon": "chrome://theme/IDR_PROFILE_AVATAR_3" },
                    "Default": { "name": "Osobisty", "gaia_picture_file_name": "Google Profile Picture.png" },
                    "System Profile": { "name": "System" },
                    "../escape": { "name": "Bad" }
                }
            }
        });
        let entries = parse_local_state(&serde_json::to_vec(&json).unwrap()).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].folder, "Default");
        assert_eq!(entries[0].name, "Osobisty");
        assert_eq!(entries[0].email, None);
        assert_eq!(entries[0].avatar.as_deref(), Some("Google Profile Picture.png"));
        assert_eq!(entries[1].folder, "Profile 2");
        assert_eq!(entries[1].name, "Praca");
        assert_eq!(entries[1].email.as_deref(), Some("adam@firm.pl"));
        assert_eq!(entries[1].avatar.as_deref(), Some("chrome://theme/IDR_PROFILE_AVATAR_3"));
        assert!(parse_local_state(b"{broken").is_err());
    }

    #[test]
    fn selects_only_cookie_store_files_for_cookie_import() {
        let t = tempdir().unwrap();
        let profile = t.path().join("Default");
        fs::create_dir_all(profile.join("Network")).unwrap();
        fs::create_dir_all(profile.join("Cache")).unwrap();
        fs::write(profile.join("Network").join("Cookies"), "fake-db").unwrap();
        fs::write(profile.join("Network").join("Cookies-wal"), "fake-wal").unwrap();
        fs::write(profile.join("Cookies"), "legacy-db").unwrap();
        fs::write(profile.join("History"), "ignore-me").unwrap();
        fs::write(profile.join("Login Data"), "not-cookies-only").unwrap();
        fs::write(profile.join("Cache").join("data_0"), "ignore-cache").unwrap();

        let files = cookie_store_files(&profile);
        let names: Vec<String> = files
            .iter()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect();
        assert_eq!(names, ["Network/Cookies", "Network/Cookies-wal", "Cookies"]);
    }

    #[test]
    fn copies_profile_with_extensions_and_skips_caches_and_locks() {
        let t = tempdir().unwrap();
        let src_root = t.path().join("src");
        let src_prof = src_root.join("Profile 1");
        let ext_id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let ext_dir = src_prof.join("Extensions").join(ext_id).join("1.0");
        fs::create_dir_all(&ext_dir).unwrap();
        fs::create_dir_all(src_prof.join("Network")).unwrap();
        fs::create_dir_all(src_prof.join("Local Extension Settings").join(ext_id)).unwrap();
        fs::create_dir_all(src_prof.join("Cache")).unwrap();
        fs::create_dir_all(src_prof.join("Code Cache")).unwrap();
        fs::create_dir_all(src_prof.join("GPUCache")).unwrap();
        fs::create_dir_all(src_prof.join("Service Worker").join("CacheStorage")).unwrap();
        fs::create_dir_all(src_prof.join("Service Worker").join("Database")).unwrap();
        fs::create_dir_all(src_prof.join("Extensions").join("Temp")).unwrap();

        fs::write(src_root.join("Local State"), r#"{"os_crypt":{}}"#).unwrap();
        fs::write(src_prof.join("Network").join("Cookies"), "fake-cookie-bytes").unwrap();
        fs::write(src_prof.join("Login Data"), "fake-login-store").unwrap();
        fs::write(src_prof.join("Preferences"), r#"{"intl":{}}"#).unwrap();
        fs::write(ext_dir.join("manifest.json"), "{}").unwrap();
        fs::write(src_prof.join("Local Extension Settings").join(ext_id).join("000003.log"), "ext-data").unwrap();
        fs::write(src_prof.join("Cache").join("big"), "skip").unwrap();
        fs::write(src_prof.join("Code Cache").join("js"), "skip").unwrap();
        fs::write(src_prof.join("GPUCache").join("index"), "skip").unwrap();
        fs::write(src_prof.join("Service Worker").join("CacheStorage").join("blob"), "skip").unwrap();
        fs::write(src_prof.join("Service Worker").join("Database").join("LOG"), "keep").unwrap();
        fs::write(src_prof.join(".desk-access"), "shared").unwrap();
        fs::write(src_prof.join("DevToolsActivePort"), "9222").unwrap();

        let dest = t.path().join("support").join("agent-browser").join("profiles").join("chrome-work");
        let count = copy_profile_atomic(&src_root, "Profile 1", &dest, "Chrome").unwrap();
        assert_eq!(count, 1);

        let dp = dest.join("Profile 1");
        assert!(dest.join("Local State").is_file());
        assert!(dp.join("Network").join("Cookies").is_file());
        assert!(dp.join("Login Data").is_file());
        assert!(dp.join("Preferences").is_file());
        assert!(dp.join("Extensions").join(ext_id).join("1.0").join("manifest.json").is_file());
        assert!(dp.join("Local Extension Settings").join(ext_id).join("000003.log").is_file());
        assert!(dp.join("Service Worker").join("Database").join("LOG").is_file());

        assert!(!dp.join("Cache").exists());
        assert!(!dp.join("Code Cache").exists());
        assert!(!dp.join("GPUCache").exists());
        assert!(!dp.join("Service Worker").join("CacheStorage").exists());
        assert!(!dp.join(".desk-access").exists());
        assert!(!dp.join("DevToolsActivePort").exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(dest.metadata().unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(dp.metadata().unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(
                dp.join("Network").join("Cookies").metadata().unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn unique_ids_transliterate_and_avoid_collisions() {
        let first = unique_profile_id("brave", "Łódź / Praca", "Default", &[]);
        assert_eq!(first, "brave-lodz-praca");
        assert!(is_desk_profile_id(&first));
        let stored = vec![StoredProfile {
            id: first.clone(),
            name: "Łódź / Praca".into(),
            browser: "brave".into(),
            folder: "Default".into(),
            email: None,
            avatar: None,
            source_dir: PathBuf::new(),
            port: 0,
            extension_count: 0,
            last_refresh_ms: 0,
            cookies_only: false,
        }];
        let second = unique_profile_id("brave", "Łódź / Praca", "Profile 1", &stored);
        assert_eq!(second, "brave-lodz-praca-2");
    }

    #[test]
    fn copies_only_cookie_store_and_local_state_without_touching_history() {
        let t = tempdir().unwrap();
        let src_root = t.path().join("src");
        let src_prof = src_root.join("Default");
        fs::create_dir_all(src_prof.join("Network")).unwrap();
        fs::write(src_root.join("Local State"), r#"{"os_crypt":{}}"#).unwrap();
        fs::write(src_prof.join("Network").join("Cookies"), "fake-cookie").unwrap();
        fs::write(src_prof.join("History"), "fake-history").unwrap();
        fs::write(src_prof.join("Login Data"), "fake-login").unwrap();

        let dest = t.path().join("support").join("agent-browser").join("profiles").join("chrome-default");
        // Pre-seed a stale WAL file in dest to verify cleanup.
        fs::create_dir_all(dest.join("Default").join("Network")).unwrap();
        fs::write(dest.join("Default").join("Network").join("Cookies-wal"), "stale").unwrap();

        let count = copy_cookie_store(&src_root, "Default", &dest, "Chrome").unwrap();
        assert_eq!(count, 1);
        assert!(dest.join("Local State").is_file());
        assert!(dest.join("Default").join("Network").join("Cookies").is_file());
        assert!(!dest.join("Default").join("Network").join("Cookies-wal").exists());
        assert!(!dest.join("Default").join("History").exists());
        assert!(!dest.join("Default").join("Login Data").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(dest.metadata().unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(
                dest.join("Default").join("Network").join("Cookies").metadata().unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn detects_live_singleton_lock_and_ignores_stale_pid() {
        let t = tempdir().unwrap();
        let lock = t.path().join("SingletonLock");
        assert_eq!(parse_singleton_pid("MacBook-Pro.local-12345"), Some(12345));
        assert_eq!(parse_singleton_pid("bad"), None);

        let self_pid = std::process::id();
        std::os::unix::fs::symlink(format!("host-{self_pid}"), &lock).unwrap();
        assert!(check_source_unlocked(t.path(), "Default", "Chrome").is_err());

        fs::remove_file(&lock).unwrap();
        std::os::unix::fs::symlink(format!("host-{}", i32::MAX), &lock).unwrap();
        assert!(check_source_unlocked(t.path(), "Default", "Chrome").is_ok());
    }

    #[test]
    fn atomic_cookie_and_profile_copies_preserve_previous_store_on_post_copy_error() {
        let t = tempdir().unwrap();
        let src_root = t.path().join("src");
        let src_prof = src_root.join("Default");
        fs::create_dir_all(src_prof.join("Network")).unwrap();
        fs::write(src_root.join("Local State"), r#"{"os_crypt":{}}"#).unwrap();
        fs::write(src_prof.join("Network").join("Cookies"), "new-cookie").unwrap();
        fs::write(src_prof.join("Preferences"), r#"{"new":true}"#).unwrap();

        let dest = t
            .path()
            .join("support")
            .join("agent-browser")
            .join("profiles")
            .join("chrome-default");
        fs::create_dir_all(dest.join("Default").join("Network")).unwrap();
        fs::write(dest.join("Default").join("Network").join("Cookies"), "old-cookie").unwrap();
        fs::write(dest.join("Default").join("Network").join("Cookies-wal"), "old-wal").unwrap();
        fs::write(dest.join("Default").join("Preferences"), r#"{"old":true}"#).unwrap();

        // Simulate source browser opening mid-copy for cookie-only copy.
        let err = copy_cookie_store_inner(&src_root, "Default", &dest, "Chrome", || {
            Err("source locked mid-copy".into())
        });
        assert!(err.is_err());
        assert_eq!(
            fs::read_to_string(dest.join("Default").join("Network").join("Cookies")).unwrap(),
            "old-cookie"
        );
        assert_eq!(
            fs::read_to_string(dest.join("Default").join("Network").join("Cookies-wal")).unwrap(),
            "old-wal"
        );

        // Simulate source browser opening mid-copy for full profile copy.
        let err = copy_profile_atomic_inner(&src_root, "Default", &dest, "Chrome", || {
            Err("source locked mid-copy".into())
        });
        assert!(err.is_err());
        assert_eq!(
            fs::read_to_string(dest.join("Default").join("Network").join("Cookies")).unwrap(),
            "old-cookie"
        );
        assert_eq!(
            fs::read_to_string(dest.join("Default").join("Preferences")).unwrap(),
            r#"{"old":true}"#
        );

        // Ensure no staging or backup directories were left behind.
        let leftovers: Vec<_> = fs::read_dir(dest.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                n.starts_with(".staging-") || n.starts_with(".bak-")
            })
            .collect();
        assert!(leftovers.is_empty());

        // On Unix also exercise the real SingletonLock symlink written during copy.
        #[cfg(unix)]
        {
            let lock = src_root.join("SingletonLock");
            let self_pid = std::process::id();
            let err = copy_cookie_store_inner(&src_root, "Default", &dest, "Chrome", || {
                std::os::unix::fs::symlink(format!("host-{self_pid}"), &lock)
                    .map_err(|e| e.to_string())
            });
            assert!(err.is_err());
            assert_eq!(
                fs::read_to_string(dest.join("Default").join("Network").join("Cookies")).unwrap(),
                "old-cookie"
            );
            assert_eq!(
                fs::read_to_string(dest.join("Default").join("Network").join("Cookies-wal")).unwrap(),
                "old-wal"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_agent_browser_root_is_rejected_before_create_dir_all() {
        let t = tempdir().unwrap();
        let support = t.path().join("support");
        let outside = t.path().join("outside");
        fs::create_dir_all(&support).unwrap();
        fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, support.join("agent-browser")).unwrap();

        assert!(ensure_agent_browser_path(&support, &["profiles", "brave-a"]).is_err());
        assert!(!outside.join("profiles").exists());

        let dest = desk_profile_dir(&support, "brave-a").unwrap();
        assert!(ensure_dest_parent(&dest).is_err());
        assert!(!outside.join("profiles").exists());
    }

    #[test]
    fn bot_session_ids_and_private_folders_are_sanitized_and_isolated() {
        let t = tempdir().unwrap();
        let support = t.path().join("support");
        assert_eq!(
            canonical_bot_profile_id("chatgpt-dot").unwrap(),
            ("bot:chatgpt-dot".into(), "chatgpt-dot".into())
        );
        assert_eq!(
            canonical_bot_profile_id("bot:My_Bot-1").unwrap(),
            ("bot:my_bot-1".into(), "my_bot-1".into())
        );
        assert!(canonical_bot_profile_id("../escape").is_err());
        assert!(canonical_bot_profile_id("bot:a/b").is_err());
        assert!(canonical_bot_profile_id("").is_err());

        let dir = prepare_bot_profile(&support, "chatgpt-dot").unwrap();
        assert_eq!(dir, support.join("agent-browser").join("bots").join("chatgpt-dot"));
        assert!(dir.join("Default").is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn discover_installed_dir_reports_access_blocked_on_permission_denied() {
        use std::os::unix::fs::PermissionsExt;
        let t = tempdir().unwrap();
        let dir = t.path().join("Chrome");
        fs::create_dir_all(dir.join("Default")).unwrap();
        fs::write(dir.join("Local State"), r#"{"profile":{"info_cache":{"Default":{"name":"Me"}}}}"#).unwrap();

        // Restrict permissions to simulate macOS TCC PermissionDenied (only meaningful for non-root).
        if unsafe { libc::geteuid() } != 0 {
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o000)).unwrap();
            let mut out = Vec::new();
            discover_installed_dir("chrome", "Chrome", &dir, &mut out);
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();

            assert_eq!(out.len(), 1);
            assert!(out[0].access_blocked);
            assert!(out[0].browser_installed);
            assert_eq!(out[0].folder, "Default");
            assert!(out[0].name.contains("Chrome"));
        }
    }

    #[test]
    fn inspect_manual_source_folder_accepts_root_or_profile_folder() {
        let t = tempdir().unwrap();
        let root = t.path().join("Chrome");
        let prof = root.join("Profile 1");
        fs::create_dir_all(prof.join("Network")).unwrap();
        fs::write(
            root.join("Local State"),
            r#"{"profile":{"info_cache":{"Profile 1":{"name":"Praca","user_name":"a@b.com"}}}}"#,
        )
        .unwrap();
        fs::write(prof.join("Preferences"), "{}").unwrap();
        fs::write(prof.join("Network").join("Cookies"), "db").unwrap();

        let from_root = inspect_manual_source_folder("chrome", &root).unwrap();
        assert_eq!(from_root.len(), 1);
        assert_eq!(from_root[0].folder, "Profile 1");
        assert_eq!(from_root[0].name, "Praca");
        assert!(!from_root[0].access_blocked);

        let from_prof = inspect_manual_source_folder("chrome", &prof).unwrap();
        assert_eq!(from_prof.len(), 1);
        assert_eq!(from_prof[0].folder, "Profile 1");
        assert_eq!(from_prof[0].source_dir, root);
        assert_eq!(from_prof[0].name, "Praca");
    }

    #[test]
    fn lists_localized_extensions_bookmarks_and_syncs_extensions_without_cookies() {
        let t = tempdir().unwrap();
        let src = t.path().join("src_default");
        let ext_id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let ext_dir = src.join("Extensions").join(ext_id).join("1.2.3_0");
        fs::create_dir_all(ext_dir.join("_locales").join("pl")).unwrap();
        fs::write(
            ext_dir.join("manifest.json"),
            r#"{"name":"__MSG_extName__","default_locale":"en"}"#,
        )
        .unwrap();
        fs::write(
            ext_dir.join("_locales").join("pl").join("messages.json"),
            r#"{"extName":{"message":"Moja Wtyczka"}}"#,
        )
        .unwrap();
        fs::write(
            src.join("Preferences"),
            r#"{"extensions":{"settings":{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":{"state":1}}}}"#,
        )
        .unwrap();
        fs::write(src.join("Cookies"), "secret-cookies-never-copied").unwrap();
        fs::write(
            src.join("Bookmarks"),
            r#"{"roots":{"bookmark_bar":{"children":[{"type":"url","name":"GitHub","url":"https://github.com/"}]}}}"#,
        )
        .unwrap();

        let exts = list_profile_extensions(&src);
        assert_eq!(exts.len(), 1);
        assert_eq!(exts[0].name, "Moja Wtyczka");
        assert_eq!(exts[0].version, "1.2.3_0");

        let bms = list_profile_bookmarks(&src, 10);
        assert_eq!(bms.len(), 1);
        assert_eq!(bms[0].label, "GitHub");

        let dst = t.path().join("bot_default");
        fs::create_dir_all(&dst).unwrap();
        sync_extensions_into_profile(&src, &dst);
        assert_eq!(count_extensions(&dst), 1);
        assert!(!dst.join("Cookies").exists());
        let dst_prefs: Value = serde_json::from_slice(&fs::read(dst.join("Preferences")).unwrap()).unwrap();
        assert!(dst_prefs["extensions"]["settings"][ext_id].is_object());
    }
}
