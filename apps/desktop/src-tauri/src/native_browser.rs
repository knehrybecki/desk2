//! Real native embedded multi-tab, multi-session browser inside the Desk window.
//!
//! Uses Tauri child WebViews (`WKWebView` on macOS, `WebView2` on Windows,
//! `WebKitGTK` on Linux) instead of CDP screenshot streaming so scrolling,
//! text selection, video/audio, copy/paste, logins, zoom, and all links
//! (`target="_blank"`, `window.open`, normal navigation) work natively at 60fps.
//!
//! Each Desk session (`desk`, `bot:<id>`, `profile:<id>`) gets its own isolated
//! persistent `WKWebsiteDataStore` / WebView2 profile via `data_store_identifier`,
//! keeping cookies and logins separated per bot just like BrowserOS.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

pub const EVENT_STATE: &str = "native-browser-state";
const DEFAULT_HOME_URL: &str = "https://www.google.com/";
#[cfg(target_os = "macos")]
const MAC_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15";

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 120.0,
            width: 1000.0,
            height: 700.0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTab {
    pub id: String,
    pub session_id: String,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub zoom: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeBrowserSnapshot {
    pub active_session: String,
    pub active_tab_id: Option<String>,
    pub visible: bool,
    pub tabs: Vec<NativeTab>,
    pub session_counts: HashMap<String, usize>,
}

#[derive(Default)]
struct ManagerState {
    next_id: u64,
    active_session: String,
    active_tab_by_session: HashMap<String, String>,
    tabs: Vec<TabRecord>,
    visible: bool,
    bounds: Bounds,
}

#[derive(Clone)]
struct TabRecord {
    id: String,
    label: String,
    session_id: String,
    url: String,
    title: String,
    loading: bool,
    zoom: f64,
}

static STATE: OnceLock<Mutex<ManagerState>> = OnceLock::new();

fn state() -> &'static Mutex<ManagerState> {
    STATE.get_or_init(|| {
        Mutex::new(ManagerState {
            next_id: 1,
            active_session: "desk".into(),
            active_tab_by_session: HashMap::new(),
            tabs: Vec::new(),
            visible: false,
            bounds: Bounds::default(),
        })
    })
}

pub fn sanitize_session_id(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or("desk").trim();
    if trimmed.is_empty() {
        return "desk".into();
    }
    let clean: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
        .take(64)
        .collect();
    if clean.is_empty() {
        "desk".into()
    } else {
        clean
    }
}

/// Deterministic RFC-4122 v4-formatted 16-byte identifier per session so macOS
/// `WKWebsiteDataStore` and Windows WebView2 keep cookies/logins isolated and
/// persistent across restarts.
pub fn store_id_for_session(session_id: &str) -> [u8; 16] {
    let digest = Sha256::digest(format!("desk2.native_browser.session.v1:{session_id}").as_bytes());
    let mut id = [0u8; 16];
    id.copy_from_slice(&digest[..16]);
    id[6] = (id[6] & 0x0f) | 0x40;
    id[8] = (id[8] & 0x3f) | 0x80;
    id
}

/// Turns user address-bar input into a navigable `http(s)` URL or Google search.
pub fn normalize_url_or_search(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return Url::parse(DEFAULT_HOME_URL).map_err(|e| e.to_string());
    }
    if let Ok(parsed) = Url::parse(trimmed) {
        if matches!(parsed.scheme(), "http" | "https") {
            return Ok(parsed);
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    let has_space = trimmed.chars().any(char::is_whitespace);
    if !has_space {
        if lower == "localhost"
            || lower.starts_with("localhost:")
            || lower.starts_with("localhost/")
            || lower.starts_with("127.0.0.1")
            || lower.starts_with("0.0.0.0")
            || lower.starts_with("[::1]")
        {
            if let Ok(u) = Url::parse(&format!("http://{trimmed}")) {
                return Ok(u);
            }
        }
        if trimmed.contains('.') {
            if let Ok(u) = Url::parse(&format!("https://{trimmed}")) {
                if u.host_str().is_some_and(|h| h.contains('.')) {
                    return Ok(u);
                }
            }
        }
    }
    let encoded: String = percent_encoding::utf8_percent_encode(
        trimmed,
        percent_encoding::NON_ALPHANUMERIC,
    )
    .to_string();
    Url::parse(&format!("https://www.google.com/search?q={encoded}")).map_err(|e| e.to_string())
}

fn title_from_url(url: &Url) -> String {
    url.host_str()
        .map(|h| h.trim_start_matches("www.").to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Nowa karta".into())
}

fn is_allowed_in_webview(url: &Url) -> bool {
    matches!(
        url.scheme(),
        "http" | "https" | "about" | "blob" | "data" | "javascript"
    )
}

fn should_open_externally(url: &Url) -> bool {
    matches!(
        url.scheme(),
        "mailto" | "tel" | "sms" | "facetime" | "facetime-audio" | "vscode" | "cursor" | "slack"
            | "discord" | "figma" | "notion" | "zoommtg" | "itms-apps"
    )
}

fn open_external_url(url: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

fn snapshot_locked(st: &ManagerState) -> NativeBrowserSnapshot {
    let active_tab_id = st.active_tab_by_session.get(&st.active_session).cloned();
    let mut session_counts: HashMap<String, usize> = HashMap::new();
    for tab in &st.tabs {
        *session_counts.entry(tab.session_id.clone()).or_insert(0) += 1;
    }
    let tabs = st
        .tabs
        .iter()
        .filter(|t| t.session_id == st.active_session)
        .map(|t| NativeTab {
            id: t.id.clone(),
            session_id: t.session_id.clone(),
            url: t.url.clone(),
            title: t.title.clone(),
            loading: t.loading,
            zoom: t.zoom,
        })
        .collect();
    NativeBrowserSnapshot {
        active_session: st.active_session.clone(),
        active_tab_id,
        visible: st.visible,
        tabs,
        session_counts,
    }
}

fn emit_snapshot(app: &AppHandle) {
    let snap = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        snapshot_locked(&st)
    };
    let _ = app.emit_to("main", EVENT_STATE, snap);
}

fn apply_visibility_and_bounds(app: &AppHandle) {
    let (visible, bounds, active_label, all_labels) = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        let active_id = st.active_tab_by_session.get(&st.active_session).cloned();
        let active_label = active_id
            .as_deref()
            .and_then(|id| st.tabs.iter().find(|t| t.id == id))
            .map(|t| t.label.clone());
        let all_labels: Vec<String> = st.tabs.iter().map(|t| t.label.clone()).collect();
        (st.visible, st.bounds, active_label, all_labels)
    };

    let valid_bounds = bounds.width >= 8.0 && bounds.height >= 8.0;
    for label in all_labels {
        let Some(wv) = app.get_webview(&label) else {
            continue;
        };
        if visible && valid_bounds && active_label.as_deref() == Some(label.as_str()) {
            let _ = wv.set_position(LogicalPosition::new(bounds.x, bounds.y));
            let _ = wv.set_size(LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)));
            let _ = wv.show();
        } else {
            let _ = wv.hide();
        }
    }
}

fn open_tab_internal(
    app: &AppHandle,
    session_id: &str,
    raw_url: &str,
    bounds_override: Option<Bounds>,
    activate: bool,
) -> Result<NativeBrowserSnapshot, String> {
    let url = normalize_url_or_search(raw_url)?;
    let session = sanitize_session_id(Some(session_id));

    let (tab_id, label, bounds, should_show) = {
        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(b) = bounds_override {
            if b.width >= 8.0 && b.height >= 8.0 {
                st.bounds = b;
            }
        }
        let n = st.next_id;
        st.next_id = st.next_id.saturating_add(1);
        let tab_id = format!("t{n}");
        let label = format!("desk-browser-tab-{n}");
        st.tabs.push(TabRecord {
            id: tab_id.clone(),
            label: label.clone(),
            session_id: session.clone(),
            url: url.to_string(),
            title: title_from_url(&url),
            loading: true,
            zoom: 1.0,
        });
        if activate || !st.active_tab_by_session.contains_key(&session) {
            st.active_session = session.clone();
            st.active_tab_by_session.insert(session.clone(), tab_id.clone());
        }
        if bounds_override.is_some() {
            st.visible = true;
        }
        (tab_id, label, st.bounds, st.visible)
    };

    let window = app
        .get_window("main")
        .ok_or_else(|| "Brak głównego okna Desk.".to_string())?;

    let tab_id_nav = tab_id.clone();
    let app_nav = app.clone();
    let tab_id_load = tab_id.clone();
    let app_load = app.clone();
    let tab_id_title = tab_id.clone();
    let app_title = app.clone();
    let app_new_win = app.clone();
    let session_new_win = session.clone();

    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(url.clone()))
        .data_store_identifier(store_id_for_session(&session))
        .zoom_hotkeys_enabled(true)
        .on_navigation(move |u| {
            if is_allowed_in_webview(u) {
                if matches!(u.scheme(), "http" | "https") {
                    let mut changed = false;
                    {
                        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(tab) = st.tabs.iter_mut().find(|t| t.id == tab_id_nav) {
                            let next_url = u.to_string();
                            if tab.url != next_url {
                                tab.url = next_url;
                                changed = true;
                            }
                        }
                    }
                    if changed {
                        emit_snapshot(&app_nav);
                    }
                }
                true
            } else if should_open_externally(u) {
                open_external_url(u.as_str());
                false
            } else {
                false
            }
        })
        .on_new_window(move |target_url, _features| {
            if matches!(target_url.scheme(), "http" | "https") {
                let app_spawn = app_new_win.clone();
                let sess_spawn = session_new_win.clone();
                let url_str = target_url.to_string();
                tauri::async_runtime::spawn(async move {
                    let _ = open_tab_internal(&app_spawn, &sess_spawn, &url_str, None, true);
                });
            } else if should_open_externally(&target_url) {
                open_external_url(target_url.as_str());
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |_wv, payload| {
            let next_url = payload.url().to_string();
            let is_loading = matches!(payload.event(), PageLoadEvent::Started);
            {
                let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
                if let Some(tab) = st.tabs.iter_mut().find(|t| t.id == tab_id_load) {
                    tab.loading = is_loading;
                    if matches!(payload.url().scheme(), "http" | "https") {
                        tab.url = next_url;
                        if tab.title.is_empty() || tab.title == "Nowa karta" {
                            tab.title = title_from_url(payload.url());
                        }
                    }
                }
            }
            emit_snapshot(&app_load);
        })
        .on_document_title_changed(move |_wv, title| {
            let clean = title.trim();
            if clean.is_empty() {
                return;
            }
            {
                let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
                if let Some(tab) = st.tabs.iter_mut().find(|t| t.id == tab_id_title) {
                    tab.title = clean.to_string();
                }
            }
            emit_snapshot(&app_title);
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.user_agent(MAC_USER_AGENT);
    }

    #[cfg(target_os = "linux")]
    {
        let dir = crate::env::support_dir()
            .join("native-browser")
            .join(session.replace(':', "_"));
        let _ = std::fs::create_dir_all(&dir);
        builder = builder.data_directory(dir);
    }

    let child = window
        .add_child(
            builder,
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
        )
        .map_err(|e| format!("Nie udało się otworzyć karty przeglądarki: {e}"))?;

    if !should_show || bounds.width < 8.0 || bounds.height < 8.0 {
        let _ = child.hide();
    }

    apply_visibility_and_bounds(app);
    if should_show && activate {
        let _ = child.set_focus();
    }

    let snap = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        snapshot_locked(&st)
    };
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    Ok(snap)
}

#[tauri::command]
pub fn native_browser_state() -> NativeBrowserSnapshot {
    let st = state().lock().unwrap_or_else(|e| e.into_inner());
    snapshot_locked(&st)
}

#[tauri::command]
pub fn native_browser_open_tab(
    app: AppHandle,
    session_id: Option<String>,
    url: Option<String>,
    bounds: Option<Bounds>,
    activate: Option<bool>,
) -> Result<NativeBrowserSnapshot, String> {
    let sess = sanitize_session_id(session_id.as_deref());
    let target = url.as_deref().unwrap_or(DEFAULT_HOME_URL);
    open_tab_internal(&app, &sess, target, bounds, activate.unwrap_or(true))
}

#[tauri::command]
pub fn native_browser_activate_tab(
    app: AppHandle,
    tab_id: String,
    bounds: Option<Bounds>,
) -> Result<NativeBrowserSnapshot, String> {
    let label = {
        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(b) = bounds {
            if b.width >= 8.0 && b.height >= 8.0 {
                st.bounds = b;
            }
        }
        let tab = st
            .tabs
            .iter()
            .find(|t| t.id == tab_id)
            .cloned()
            .ok_or_else(|| "Karta nie istnieje.".to_string())?;
        st.active_session = tab.session_id.clone();
        st.active_tab_by_session.insert(tab.session_id, tab.id);
        st.visible = true;
        tab.label
    };
    apply_visibility_and_bounds(&app);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.set_focus();
    }
    let snap = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        snapshot_locked(&st)
    };
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    Ok(snap)
}

#[tauri::command]
pub fn native_browser_close_tab(
    app: AppHandle,
    tab_id: String,
) -> Result<NativeBrowserSnapshot, String> {
    let removed_label = {
        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
        let Some(pos) = st.tabs.iter().position(|t| t.id == tab_id) else {
            return Ok(snapshot_locked(&st));
        };
        let removed = st.tabs.remove(pos);
        let sess = removed.session_id.clone();
        if st.active_tab_by_session.get(&sess).map(String::as_str) == Some(tab_id.as_str()) {
            let remaining: Vec<String> = st
                .tabs
                .iter()
                .filter(|t| t.session_id == sess)
                .map(|t| t.id.clone())
                .collect();
            if let Some(next_id) = remaining.last().cloned() {
                st.active_tab_by_session.insert(sess, next_id);
            } else {
                st.active_tab_by_session.remove(&sess);
            }
        }
        removed.label
    };

    if let Some(wv) = app.get_webview(&removed_label) {
        let _ = wv.close();
    }
    apply_visibility_and_bounds(&app);

    let snap = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        snapshot_locked(&st)
    };
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    Ok(snap)
}

#[tauri::command]
pub fn native_browser_select_session(
    app: AppHandle,
    session_id: String,
    bounds: Option<Bounds>,
    default_url: Option<String>,
) -> Result<NativeBrowserSnapshot, String> {
    let sess = sanitize_session_id(Some(&session_id));
    let has_tab = {
        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(b) = bounds {
            if b.width >= 8.0 && b.height >= 8.0 {
                st.bounds = b;
            }
        }
        st.active_session = sess.clone();
        st.visible = true;
        if !st.active_tab_by_session.contains_key(&sess) {
            if let Some(first) = st.tabs.iter().find(|t| t.session_id == sess).map(|t| t.id.clone()) {
                st.active_tab_by_session.insert(sess.clone(), first);
            }
        }
        st.active_tab_by_session.contains_key(&sess)
    };

    if !has_tab {
        if let Some(url) = default_url.filter(|u| !u.trim().is_empty()) {
            return open_tab_internal(&app, &sess, &url, bounds, true);
        }
    }

    apply_visibility_and_bounds(&app);
    let snap = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        snapshot_locked(&st)
    };
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    Ok(snap)
}

#[tauri::command]
pub fn native_browser_navigate(
    app: AppHandle,
    tab_id: String,
    url: String,
) -> Result<NativeBrowserSnapshot, String> {
    let parsed = normalize_url_or_search(&url)?;
    let label = {
        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
        let tab = st
            .tabs
            .iter_mut()
            .find(|t| t.id == tab_id)
            .ok_or_else(|| "Karta nie istnieje.".to_string())?;
        tab.url = parsed.to_string();
        tab.loading = true;
        tab.label.clone()
    };
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| "Widok karty został zamknięty.".to_string())?;
    wv.navigate(parsed).map_err(|e| e.to_string())?;
    let snap = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        snapshot_locked(&st)
    };
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    Ok(snap)
}

#[tauri::command]
pub fn native_browser_action(
    app: AppHandle,
    tab_id: String,
    action: String,
) -> Result<NativeBrowserSnapshot, String> {
    let (label, cur_zoom) = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        let tab = st
            .tabs
            .iter()
            .find(|t| t.id == tab_id)
            .ok_or_else(|| "Karta nie istnieje.".to_string())?;
        (tab.label.clone(), tab.zoom)
    };
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| "Widok karty został zamknięty.".to_string())?;

    match action.as_str() {
        "back" => {
            wv.eval("history.back()").map_err(|e| e.to_string())?;
        }
        "forward" => {
            wv.eval("history.forward()").map_err(|e| e.to_string())?;
        }
        "reload" => {
            wv.eval("location.reload()").map_err(|e| e.to_string())?;
        }
        "stop" => {
            wv.eval("window.stop()").map_err(|e| e.to_string())?;
        }
        "zoom_in" | "zoom_out" | "zoom_reset" => {
            let next_zoom = match action.as_str() {
                "zoom_in" => (cur_zoom + 0.1).min(2.0),
                "zoom_out" => (cur_zoom - 0.1).max(0.5),
                _ => 1.0,
            };
            let rounded = (next_zoom * 10.0).round() / 10.0;
            wv.set_zoom(rounded).map_err(|e| e.to_string())?;
            let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(tab) = st.tabs.iter_mut().find(|t| t.id == tab_id) {
                tab.zoom = rounded;
            }
        }
        "devtools" => {
            #[cfg(debug_assertions)]
            {
                wv.open_devtools();
            }
        }
        other => return Err(format!("Nieznana akcja przeglądarki: {other}")),
    }

    let snap = {
        let st = state().lock().unwrap_or_else(|e| e.into_inner());
        snapshot_locked(&st)
    };
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    Ok(snap)
}

#[tauri::command]
pub fn native_browser_set_bounds(app: AppHandle, bounds: Bounds) {
    if bounds.width < 8.0 || bounds.height < 8.0 {
        return;
    }
    {
        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
        st.bounds = bounds;
    }
    apply_visibility_and_bounds(&app);
}

#[tauri::command]
pub fn native_browser_set_visible(app: AppHandle, visible: bool) {
    {
        let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
        st.visible = visible;
    }
    apply_visibility_and_bounds(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls_localhost_and_search_queries() {
        assert_eq!(
            normalize_url_or_search("https://github.com/org/repo").unwrap().as_str(),
            "https://github.com/org/repo"
        );
        assert_eq!(
            normalize_url_or_search("x.com/home").unwrap().as_str(),
            "https://x.com/home"
        );
        assert_eq!(
            normalize_url_or_search("localhost:3000/app").unwrap().as_str(),
            "http://localhost:3000/app"
        );
        let q = normalize_url_or_search("pogoda warszawa").unwrap();
        assert!(q.as_str().starts_with("https://www.google.com/search?q="));
        assert!(q.as_str().contains("pogoda"));
    }

    #[test]
    fn deterministic_isolated_store_ids_per_session() {
        let desk = store_id_for_session("desk");
        let bot_a = store_id_for_session("bot:dot");
        let bot_b = store_id_for_session("bot:researcher");
        assert_eq!(desk, store_id_for_session("desk"));
        assert_ne!(desk, bot_a);
        assert_ne!(bot_a, bot_b);
        assert_eq!(bot_a[6] >> 4, 4);
        assert_eq!(bot_a[8] >> 6, 2);
    }

    #[test]
    fn blocks_internal_schemes_and_allows_web_navigation() {
        assert!(is_allowed_in_webview(&Url::parse("https://example.com").unwrap()));
        assert!(is_allowed_in_webview(&Url::parse("http://localhost:1420").unwrap()));
        assert!(!is_allowed_in_webview(&Url::parse("file:///etc/passwd").unwrap()));
        assert!(!is_allowed_in_webview(&Url::parse("tauri://localhost").unwrap()));
        assert!(should_open_externally(&Url::parse("mailto:hi@example.com").unwrap()));
    }
}
