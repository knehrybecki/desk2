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
//!
//! The person and the agents share these tabs. Only the UI commands decide which session is on
//! screen; an agent (browser_tool.rs) and the pages themselves change tabs inside their session.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, mpsc};
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

pub const EVENT_STATE: &str = "native-browser-state";
pub const EVENT_DOWNLOAD: &str = "native-browser-download";
const DEFAULT_HOME_URL: &str = "https://www.google.com/";
/// How long the page of a working agent keeps running after its last step.
const AWAKE: Duration = Duration::from_secs(180);
/// Where such a page waits when nobody looks at it. A hidden page stops: its scripts do not start,
/// so consent windows and shops never react. A page outside the window goes on.
const PARKED_X: f64 = 20_000.0;

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    fn usable(&self) -> bool {
        self.width >= 8.0 && self.height >= 8.0
    }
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
    /// Nothing opened: no such address or no connection.
    pub failed: bool,
    /// An agent works in this tab now.
    pub agent: bool,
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

struct ManagerState {
    next_id: u64,
    active_session: String,
    active_tab_by_session: HashMap<String, String>,
    tabs: Vec<TabRecord>,
    downloads: Vec<Download>,
    visible: bool,
    bounds: Bounds,
}

#[derive(Clone, Default)]
struct TabRecord {
    id: String,
    label: String,
    session_id: String,
    url: String,
    title: String,
    loading: bool,
    failed: bool,
    zoom: f64,
    /// Documents shown so far. Scripts wait for the first one.
    page: u64,
    /// An address was asked for and no document came yet.
    asked: bool,
    /// Someone already looks for the end of the load.
    watched: bool,
    /// The tab whose link opened this one.
    opener: Option<String>,
    awake_until: Option<Instant>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    pub session_id: String,
    pub tab_id: String,
    #[serde(skip)]
    url: String,
    pub path: PathBuf,
    /// None while it runs.
    pub ok: Option<bool>,
    #[serde(skip)]
    pub at: Option<Instant>,
}

impl ManagerState {
    fn find(&self, id: &str) -> Option<&TabRecord> {
        self.tabs.iter().find(|t| t.id == id)
    }
    fn find_mut(&mut self, id: &str) -> Option<&mut TabRecord> {
        self.tabs.iter_mut().find(|t| t.id == id)
    }
    fn active(&self, session: &str) -> Option<&TabRecord> {
        self.find(self.active_tab_by_session.get(session)?)
    }
    /// The tab the person sees.
    fn on_screen(&self) -> Option<&TabRecord> {
        (self.visible && self.bounds.usable()).then(|| self.active(&self.active_session)).flatten()
    }
    /// Make the tab the current one of its session, unless the person reads a page of their own there now.
    fn follow(&mut self, id: &str) -> Result<bool, String> {
        let session = self.find(id).ok_or_else(no_tab)?.session_id.clone();
        if self.on_screen().is_some_and(|t| t.session_id == session && t.id != id && t.awake_until.is_none()) {
            return Ok(false);
        }
        self.active_tab_by_session.insert(session, id.to_string());
        Ok(true)
    }
    fn use_bounds(&mut self, bounds: Option<Bounds>) {
        if let Some(b) = bounds.filter(Bounds::usable) {
            self.bounds = b;
        }
    }
}

static STATE: OnceLock<Mutex<ManagerState>> = OnceLock::new();

fn lock() -> MutexGuard<'static, ManagerState> {
    STATE
        .get_or_init(|| {
            Mutex::new(ManagerState {
                next_id: 1,
                active_session: "desk".into(),
                active_tab_by_session: HashMap::new(),
                tabs: Vec::new(),
                downloads: Vec::new(),
                visible: false,
                bounds: Bounds::default(),
            })
        })
        .lock()
        .unwrap_or_else(|e| e.into_inner())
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

/// `lower`: a path on the disk, or an address with a scheme that is not for the web.
fn is_local_address(lower: &str) -> bool {
    let drive = lower.as_bytes().get(..3).is_some_and(|b| b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/'));
    drive
        || lower.starts_with(['/', '\\'])
        || lower.starts_with("~/")
        || ["file:", "data:", "javascript:", "blob:", "view-source:"].iter().any(|scheme| lower.starts_with(scheme))
        || lower.split_once("://").is_some_and(|(scheme, _)| !scheme.is_empty() && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b)))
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
    // A file of this computer must not become a search: the search engine would get its path.
    if is_local_address(&lower) {
        return Err(tr!(
            "Przeglądarka Deska nie otwiera plików z dysku. Uruchom lokalny serwer i podaj adres http://127.0.0.1:…",
            "Desk's browser does not open files from the disk. Start a local server and give its http://127.0.0.1:… address"
        )
        .into());
    }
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
        .unwrap_or_else(|| tr!("Nowa karta", "New tab").into())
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

/// The signature of the Safari on this Mac, which has the same engine: sites turn away old and
/// unknown browsers (Google refuses to sign in).
#[cfg(target_os = "macos")]
fn user_agent() -> &'static str {
    static AGENT: OnceLock<String> = OnceLock::new();
    AGENT.get_or_init(|| {
        let version = mac::safari_version().unwrap_or_else(|| "26.0".into());
        format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15")
    })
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
            failed: t.failed,
            agent: t.awake_until.is_some(),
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

fn emit_snapshot(app: &AppHandle) -> NativeBrowserSnapshot {
    let snap = snapshot_locked(&lock());
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    snap
}

#[derive(Debug, PartialEq, Clone, Copy)]
enum Place {
    Shown,
    Parked,
    Hidden,
}

fn places(st: &ManagerState, now: Instant) -> Vec<(String, Place)> {
    let shown = st.on_screen().map(|t| t.id.clone());
    st.tabs
        .iter()
        .map(|t| {
            let place = if shown.as_deref() == Some(t.id.as_str()) {
                Place::Shown
            } else if t.awake_until.is_some_and(|until| until > now) {
                Place::Parked
            } else {
                Place::Hidden
            };
            (t.label.clone(), place)
        })
        .collect()
}

fn apply_visibility_and_bounds(app: &AppHandle) {
    let (bounds, places) = {
        let st = lock();
        (st.bounds, places(&st, Instant::now()))
    };
    for (label, place) in places {
        let Some(wv) = app.get_webview(&label) else {
            continue;
        };
        if place == Place::Hidden {
            let _ = wv.hide();
            continue;
        }
        let x = if place == Place::Shown { bounds.x } else { PARKED_X };
        // A page parked while the pane was narrow would show its phone layout to the agent.
        let width = if place == Place::Shown { bounds.width } else { bounds.width.max(900.0) };
        let _ = wv.set_position(LogicalPosition::new(x, bounds.y));
        let _ = wv.set_size(LogicalSize::new(width.max(1.0), bounds.height.max(1.0)));
        let _ = wv.show();
    }
}

struct NewTab<'a> {
    session: &'a str,
    url: &'a str,
    bounds: Option<Bounds>,
    /// The tab becomes the current one of its session.
    activate: bool,
    /// The person asked for it: its session goes on screen.
    foreground: bool,
    opener: Option<String>,
}

fn open_tab_internal(app: &AppHandle, new: NewTab) -> Result<String, String> {
    let url = normalize_url_or_search(new.url)?;
    let session = sanitize_session_id(Some(new.session));
    let window = app
        .get_window("main")
        .ok_or_else(|| tr!("Brak głównego okna Desk.", "The Desk window is closed.").to_string())?;

    let (tab_id, label, bounds, should_show) = {
        let mut st = lock();
        st.use_bounds(new.bounds);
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
            asked: true,
            zoom: 1.0,
            opener: new.opener.clone(),
            ..Default::default()
        });
        if new.activate || !st.active_tab_by_session.contains_key(&session) {
            st.active_tab_by_session.insert(session.clone(), tab_id.clone());
        }
        if new.foreground {
            st.active_session = session.clone();
            st.visible |= new.bounds.is_some();
        }
        let shown = st.on_screen().is_some_and(|t| t.id == tab_id);
        (tab_id, label, st.bounds, shown)
    };

    let app_new_win = app.clone();
    let session_new_win = session.clone();
    let opener = tab_id.clone();
    let tab_id_load = tab_id.clone();
    let app_load = app.clone();
    let tab_id_title = tab_id.clone();
    let app_title = app.clone();
    let app_file = app.clone();
    let tab_id_file = tab_id.clone();
    let session_file = session.clone();

    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(url.clone()))
        .data_store_identifier(store_id_for_session(&session))
        .zoom_hotkeys_enabled(true)
        // Frames ask here too (ads, consent windows), so the address of the tab is not taken from it.
        .on_navigation(move |u| {
            if is_allowed_in_webview(u) {
                true
            } else {
                if should_open_externally(u) {
                    open_external_url(u.as_str());
                }
                false
            }
        })
        .on_new_window(move |target_url, _features| {
            if matches!(target_url.scheme(), "http" | "https") {
                let app = app_new_win.clone();
                let session = session_new_win.clone();
                let opener = opener.clone();
                let url = target_url.to_string();
                tauri::async_runtime::spawn(async move {
                    let _ = open_tab_internal(
                        &app,
                        NewTab { session: &session, url: &url, bounds: None, activate: true, foreground: false, opener: Some(opener) },
                    );
                });
            } else if should_open_externally(&target_url) {
                open_external_url(target_url.as_str());
            }
            NewWindowResponse::Deny
        })
        // Without an answer here every page would get the camera and the microphone. macOS asks the person.
        .on_permission_request(|_wv, _kind| PermissionResponse::Default)
        .on_download(move |_wv, event| {
            let download = match event {
                DownloadEvent::Requested { url, destination } => {
                    let download = Download {
                        session_id: session_file.clone(),
                        tab_id: tab_id_file.clone(),
                        url: url.to_string(),
                        path: destination.clone(),
                        ok: None,
                        at: Some(Instant::now()),
                    };
                    let mut st = lock();
                    let extra = (st.downloads.len() + 1).saturating_sub(50);
                    st.downloads.drain(..extra);
                    st.downloads.push(download.clone());
                    if let Some(tab) = st.find_mut(&tab_id_file) {
                        tab.asked = false;
                    }
                    Some(download)
                }
                DownloadEvent::Finished { url, success, .. } => {
                    let mut st = lock();
                    st.downloads.iter_mut().rev().find(|d| d.ok.is_none() && d.url == url.as_str()).map(|d| {
                        d.ok = Some(success);
                        d.clone()
                    })
                }
                _ => None,
            };
            if let Some(download) = download {
                let _ = app_file.emit_to("main", EVENT_DOWNLOAD, download);
            }
            true
        })
        .on_page_load(move |_wv, payload| {
            let started = matches!(payload.event(), PageLoadEvent::Started);
            {
                let mut st = lock();
                if let Some(tab) = st.find_mut(&tab_id_load) {
                    tab.loading = started;
                    tab.failed = false;
                    tab.asked = false;
                    if started {
                        tab.page += 1;
                    }
                    if matches!(payload.url().scheme(), "http" | "https") {
                        tab.url = payload.url().to_string();
                        if started {
                            tab.title = title_from_url(payload.url());
                        }
                    }
                }
            }
            if started {
                watch_load(&app_load, &tab_id_load);
            }
            emit_snapshot(&app_load);
        })
        .on_document_title_changed(move |_wv, title| {
            let clean = title.trim();
            if clean.is_empty() {
                return;
            }
            if let Some(tab) = lock().find_mut(&tab_id_title) {
                tab.title = clean.to_string();
            }
            emit_snapshot(&app_title);
            // Many apps change the address without loading a page; the title changes with it.
            let (app, id) = (app_title.clone(), tab_id_title.clone());
            tauri::async_runtime::spawn_blocking(move || refresh_url(&app, &id));
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.user_agent(user_agent());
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
            LogicalPosition::new(if should_show { bounds.x } else { PARKED_X }, bounds.y),
            LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
        )
        .map_err(|e| {
            let mut st = lock();
            st.tabs.retain(|t| t.id != tab_id);
            if st.active_tab_by_session.get(&session) == Some(&tab_id) {
                st.active_tab_by_session.remove(&session);
            }
            format!("{}: {e}", tr!("Nie udało się otworzyć karty przeglądarki", "The browser tab could not be opened"))
        })?;

    apply_visibility_and_bounds(app);
    watch_load(app, &tab_id);
    // A link of the page the person reads takes the keyboard with it, an agent's link does not.
    let by_agent = new.opener.is_some_and(|id| lock().find(&id).is_some_and(|t| t.awake_until.is_some()));
    if should_show && new.activate && !by_agent {
        let _ = child.set_focus();
    }
    emit_snapshot(app);
    Ok(tab_id)
}

/// The address the page shows now, also after a change without a load.
pub(crate) fn refresh_url(app: &AppHandle, tab_id: &str) {
    #[cfg(target_os = "macos")]
    {
        let Some(label) = lock().find(tab_id).map(|t| t.label.clone()) else { return };
        let Some((_, Some(url))) = mac::load_state(app, &label) else { return };
        {
            let mut st = lock();
            let Some(tab) = st.find_mut(tab_id).filter(|t| !t.asked && t.url != url && url.starts_with("http")) else { return };
            tab.url = url;
        }
        emit_snapshot(app);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, tab_id);
}

/// WebKit does not say when a page cannot be opened or when loading stops halfway: look until it rests.
fn watch_load(app: &AppHandle, tab_id: &str) {
    #[cfg(target_os = "macos")]
    {
        {
            let mut st = lock();
            let Some(tab) = st.find_mut(tab_id).filter(|t| !t.watched) else { return };
            tab.watched = true;
        }
        let (app, id) = (app.clone(), tab_id.to_string());
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(300));
                let Some(label) = lock().find(&id).map(|t| t.label.clone()) else { return };
                let state = mac::load_state(&app, &label);
                if state.as_ref().is_some_and(|(loading, _)| *loading) {
                    continue;
                }
                let mut st = lock();
                let Some(tab) = st.find_mut(&id) else { return };
                tab.watched = false;
                tab.loading = false;
                // At rest without a document: a part of the same page ("#menu"), or a failure.
                let there = state.and_then(|(_, url)| url).is_some_and(|url| url == tab.url);
                tab.failed = tab.asked && !there;
                tab.asked = false;
                drop(st);
                emit_snapshot(&app);
                return;
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, tab_id);
}

fn go(app: &AppHandle, tab_id: &str, url: &str) -> Result<(), String> {
    let parsed = normalize_url_or_search(url)?;
    let label = {
        let mut st = lock();
        let tab = st.find_mut(tab_id).ok_or_else(no_tab)?;
        tab.url = parsed.to_string();
        tab.loading = true;
        tab.failed = false;
        tab.asked = true;
        tab.label.clone()
    };
    app.get_webview(&label)
        .ok_or_else(no_tab)?
        .navigate(parsed)
        .map_err(|e| e.to_string())?;
    watch_load(app, tab_id);
    Ok(())
}

fn no_tab() -> String {
    tr!("Tej karty już nie ma.", "This tab is closed.").into()
}

/// The session of a tab and the address it shows.
pub(crate) fn address(tab_id: &str) -> Result<(String, String), String> {
    lock().find(tab_id).map(|t| (t.session_id.clone(), t.url.clone())).ok_or_else(no_tab)
}

/// Cookies for the whole session of a tab. A page opened after this has them.
pub(crate) fn add_cookies(app: &AppHandle, tab_id: &str, cookies: Vec<tauri::webview::Cookie<'static>>) -> Result<(), String> {
    let label = lock().find(tab_id).map(|t| t.label.clone()).ok_or_else(no_tab)?;
    let view = app.get_webview(&label).ok_or_else(no_tab)?;
    cookies.into_iter().try_for_each(|cookie| view.set_cookie(cookie)).map_err(|e| e.to_string())
}

// ── For the agents (browser_tool.rs) ────────────────────────────────────────

#[derive(Debug, Clone)]
pub(crate) struct Tab {
    pub id: String,
    pub url: String,
    pub title: String,
    pub page: u64,
    pub loading: bool,
    pub failed: bool,
    pub opener: Option<String>,
    pub current: bool,
}

pub(crate) fn tabs(session: &str) -> Vec<Tab> {
    let st = lock();
    let current = st.active_tab_by_session.get(session);
    st.tabs
        .iter()
        .filter(|t| t.session_id == session)
        .map(|t| Tab {
            id: t.id.clone(),
            url: t.url.clone(),
            title: t.title.clone(),
            page: t.page,
            loading: t.loading,
            failed: t.failed,
            opener: t.opener.clone(),
            current: current == Some(&t.id),
        })
        .collect()
}

/// A tab of `session` without changing which session is on screen.
pub(crate) fn open_in(app: &AppHandle, session: &str, url: &str, activate: bool) -> Result<String, String> {
    open_tab_internal(app, NewTab { session, url, bounds: None, activate, foreground: false, opener: None })
}

pub(crate) fn navigate(app: &AppHandle, tab_id: &str, url: &str) -> Result<(), String> {
    go(app, tab_id, url)?;
    emit_snapshot(app);
    Ok(())
}

/// Make the tab the current one of its session.
pub(crate) fn activate(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    {
        let mut st = lock();
        let session = st.find(tab_id).ok_or_else(no_tab)?.session_id.clone();
        st.active_tab_by_session.insert(session, tab_id.to_string());
    }
    apply_visibility_and_bounds(app);
    emit_snapshot(app);
    Ok(())
}

pub(crate) fn close(app: &AppHandle, tab_id: &str) {
    let removed = {
        let mut st = lock();
        let Some(pos) = st.tabs.iter().position(|t| t.id == tab_id) else { return };
        let removed = st.tabs.remove(pos);
        if st.active_tab_by_session.get(&removed.session_id).is_some_and(|id| id == tab_id) {
            // Back to the page this one was opened from, else to the last tab.
            let next = removed
                .opener
                .as_ref()
                .filter(|id| st.find(id).is_some_and(|t| t.session_id == removed.session_id))
                .cloned()
                .or_else(|| st.tabs.iter().rfind(|t| t.session_id == removed.session_id).map(|t| t.id.clone()));
            match next {
                Some(id) => st.active_tab_by_session.insert(removed.session_id.clone(), id),
                None => st.active_tab_by_session.remove(&removed.session_id),
            };
        }
        removed
    };
    if let Some(wv) = app.get_webview(&removed.label) {
        let _ = wv.close();
    }
    apply_visibility_and_bounds(app);
    emit_snapshot(app);
}

/// Run a script and return the text it evaluates to.
pub(crate) fn evaluate(app: &AppHandle, tab_id: &str, script: String, timeout: Duration) -> Result<String, String> {
    let label = lock().find(tab_id).filter(|t| t.page > 0).map(|t| t.label.clone()).ok_or("The page is not open yet.")?;
    let wv = app.get_webview(&label).ok_or_else(no_tab)?;
    let (tx, rx) = mpsc::channel();
    wv.eval_with_callback(script, move |out| {
        let _ = tx.send(out);
    })
    .map_err(|e| e.to_string())?;
    let raw = rx.recv_timeout(timeout).map_err(|_| "The page does not respond.")?;
    serde_json::from_str::<String>(&raw).map_err(|_| "The page changed meanwhile.".into())
}

pub(crate) fn is_loading(app: &AppHandle, tab: &Tab) -> bool {
    #[cfg(target_os = "macos")]
    if let Some((loading, _)) = lock().find(&tab.id).map(|t| t.label.clone()).and_then(|label| mac::load_state(app, &label)) {
        return loading;
    }
    let _ = app;
    tab.loading
}

/// Files the tab saved since `since`.
pub(crate) fn downloads(tab_id: &str, since: Instant) -> Vec<Download> {
    lock().downloads.iter().filter(|d| d.tab_id == tab_id && d.at.is_some_and(|at| at >= since)).cloned().collect()
}

/// Keep the page running while an agent works in it, also when nobody looks at it.
pub(crate) fn keep_awake(app: &AppHandle, tab_id: &str) {
    let label = {
        let mut st = lock();
        let Some(tab) = st.find_mut(tab_id) else { return };
        if tab.awake_until.replace(Instant::now() + AWAKE).is_some() {
            return;
        }
        tab.label.clone()
    };
    #[cfg(target_os = "macos")]
    mac::watch_occlusion(app, &label, false);
    apply_visibility_and_bounds(app);
    emit_snapshot(app);
    let (app, id) = (app.clone(), tab_id.to_string());
    tauri::async_runtime::spawn(async move {
        loop {
            let left = {
                let mut st = lock();
                let Some(tab) = st.find_mut(&id) else { return };
                let left = tab.awake_until.map(|until| until.saturating_duration_since(Instant::now())).unwrap_or_default();
                if left.is_zero() {
                    tab.awake_until = None;
                }
                left
            };
            if left.is_zero() {
                break;
            }
            tokio::time::sleep(left).await;
        }
        #[cfg(target_os = "macos")]
        mac::watch_occlusion(&app, &label, true);
        apply_visibility_and_bounds(&app);
        emit_snapshot(&app);
    });
}

/// What the tab shows, as a JPEG at most `width` pixels wide.
pub(crate) fn picture(app: &AppHandle, tab_id: &str, width: f64) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    {
        let label = lock().find(tab_id).map(|t| t.label.clone()).ok_or_else(no_tab)?;
        mac::picture(app, &label, width)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, tab_id, width);
        Err("Pictures of a page are available on macOS only. Use snapshot or read.".into())
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSData, NSRect, NSString, NSURL};

    /// Runs `f` with the page's WKWebView on the main thread and waits for what it sends.
    fn with_view<T: Send + 'static>(
        app: &AppHandle,
        label: &str,
        timeout: Duration,
        f: impl FnOnce(&AnyObject, mpsc::Sender<T>) + Send + 'static,
    ) -> Option<T> {
        let (tx, rx) = mpsc::channel();
        app.get_webview(label)?
            .with_webview(move |view| {
                // SAFETY: Tauri hands over the live WKWebView of this tab, on the main thread.
                if let Some(view) = unsafe { view.inner().cast::<AnyObject>().as_ref() } {
                    f(view, tx);
                }
            })
            .ok()?;
        rx.recv_timeout(timeout).ok()
    }

    /// Is the page loading, and the address it shows.
    pub fn load_state(app: &AppHandle, label: &str) -> Option<(bool, Option<String>)> {
        with_view(app, label, Duration::from_secs(3), |view, tx| {
            // SAFETY: two getters of WKWebView with these types.
            let (loading, url): (Bool, Option<Retained<NSURL>>) = unsafe { (msg_send![view, isLoading], msg_send![view, URL]) };
            let _ = tx.send((loading.as_bool(), url.and_then(|u| u.absoluteString()).map(|s| s.to_string())));
        })
    }

    /// WebKit also stops a page when other windows cover the whole Desk window.
    pub fn watch_occlusion(app: &AppHandle, label: &str, on: bool) {
        with_view(app, label, Duration::from_secs(3), move |view, tx: mpsc::Sender<()>| {
            let setter = sel!(_setWindowOcclusionDetectionEnabled:);
            // SAFETY: a private setter with one BOOL; called only where this WebKit has it.
            unsafe {
                let known: Bool = msg_send![view, respondsToSelector: setter];
                if known.as_bool() {
                    let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: Bool::new(on)];
                }
            }
            let _ = tx.send(());
        });
    }

    pub fn picture(app: &AppHandle, label: &str, width: f64) -> Result<Vec<u8>, String> {
        with_view(app, label, Duration::from_secs(10), move |view, tx: mpsc::Sender<Option<Vec<u8>>>| {
            // SAFETY: WebKit's own snapshot call; the block is copied by WebKit and called once on the main thread.
            unsafe {
                let bounds: NSRect = msg_send![view, bounds];
                let window: Option<Retained<AnyObject>> = msg_send![view, window];
                let scale: f64 = window.map_or(1.0, |w| msg_send![&*w, backingScaleFactor]);
                let points = bounds.size.width.min(width / scale.max(1.0));
                let config: Retained<AnyObject> = msg_send![class!(WKSnapshotConfiguration), new];
                let number: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithDouble: points];
                let _: () = msg_send![&*config, setSnapshotWidth: &*number];
                let done = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
                    let _ = tx.send(image.as_ref().and_then(|image| jpeg(image)));
                });
                let _: () = msg_send![view, takeSnapshotWithConfiguration: &*config, completionHandler: &*done];
            }
        })
        .flatten()
        .ok_or_else(|| "The page could not be pictured.".into())
    }

    fn jpeg(image: &AnyObject) -> Option<Vec<u8>> {
        // SAFETY: NSImage -> TIFF -> bitmap -> JPEG (type 3), each with its documented types.
        unsafe {
            let tiff: Option<Retained<NSData>> = msg_send![image, TIFFRepresentation];
            let bitmap: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff?];
            let quality: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithDouble: 0.8f64];
            let options: Retained<AnyObject> =
                msg_send![class!(NSDictionary), dictionaryWithObject: &*quality, forKey: &*NSString::from_str("NSImageCompressionFactor")];
            let data: Option<Retained<NSData>> = msg_send![&*bitmap?, representationUsingType: 3usize, properties: &*options];
            Some(data?.to_vec())
        }
    }

    pub fn safari_version() -> Option<String> {
        // SAFETY: reads one text of the Info.plist of Safari.
        let version: Option<Retained<AnyObject>> = unsafe {
            let bundle: Option<Retained<AnyObject>> =
                msg_send![class!(NSBundle), bundleWithPath: &*NSString::from_str("/Applications/Safari.app")];
            msg_send![&*bundle?, objectForInfoDictionaryKey: &*NSString::from_str("CFBundleShortVersionString")]
        };
        let version = version?.downcast_ref::<NSString>()?.to_string();
        (!version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.')).then_some(version)
    }
}

// ── Commands of the UI ──────────────────────────────────────────────────────

#[tauri::command]
pub fn native_browser_state() -> NativeBrowserSnapshot {
    snapshot_locked(&lock())
}

#[tauri::command]
pub fn native_browser_open_tab(
    app: AppHandle,
    session_id: Option<String>,
    url: Option<String>,
    bounds: Option<Bounds>,
    activate: Option<bool>,
) -> Result<NativeBrowserSnapshot, String> {
    let activate = activate.unwrap_or(true);
    open_tab_internal(
        &app,
        NewTab {
            session: session_id.as_deref().unwrap_or("desk"),
            url: url.as_deref().unwrap_or(DEFAULT_HOME_URL),
            bounds,
            activate,
            foreground: activate,
            opener: None,
        },
    )?;
    Ok(native_browser_state())
}

#[tauri::command]
pub fn native_browser_activate_tab(
    app: AppHandle,
    tab_id: String,
    bounds: Option<Bounds>,
) -> Result<NativeBrowserSnapshot, String> {
    let label = {
        let mut st = lock();
        st.use_bounds(bounds);
        let tab = st.find(&tab_id).cloned().ok_or_else(no_tab)?;
        st.active_session = tab.session_id.clone();
        st.active_tab_by_session.insert(tab.session_id, tab.id);
        st.visible = true;
        tab.label
    };
    apply_visibility_and_bounds(&app);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.set_focus();
    }
    Ok(emit_snapshot(&app))
}

/// The chat of an agent is on screen and the agent opened this tab.
#[tauri::command]
pub fn native_browser_follow_tab(app: AppHandle, tab_id: String) -> Result<NativeBrowserSnapshot, String> {
    if lock().follow(&tab_id)? {
        apply_visibility_and_bounds(&app);
    }
    Ok(emit_snapshot(&app))
}

#[tauri::command]
pub fn native_browser_close_tab(
    app: AppHandle,
    tab_id: String,
) -> Result<NativeBrowserSnapshot, String> {
    close(&app, &tab_id);
    Ok(native_browser_state())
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
        let mut st = lock();
        st.use_bounds(bounds);
        st.active_session = sess.clone();
        st.visible = true;
        if st.active(&sess).is_none() {
            if let Some(first) = st.tabs.iter().find(|t| t.session_id == sess).map(|t| t.id.clone()) {
                st.active_tab_by_session.insert(sess.clone(), first);
            }
        }
        st.active(&sess).is_some()
    };

    if !has_tab {
        if let Some(url) = default_url.filter(|u| !u.trim().is_empty()) {
            open_tab_internal(&app, NewTab { session: &sess, url: &url, bounds, activate: true, foreground: true, opener: None })?;
            return Ok(native_browser_state());
        }
    }

    apply_visibility_and_bounds(&app);
    Ok(emit_snapshot(&app))
}

#[tauri::command]
pub fn native_browser_navigate(
    app: AppHandle,
    tab_id: String,
    url: String,
) -> Result<NativeBrowserSnapshot, String> {
    go(&app, &tab_id, &url)?;
    Ok(emit_snapshot(&app))
}

#[tauri::command]
pub fn native_browser_action(
    app: AppHandle,
    tab_id: String,
    action: String,
) -> Result<NativeBrowserSnapshot, String> {
    let tab = lock().find(&tab_id).cloned().ok_or_else(no_tab)?;
    // There is no document to reload when the address did not open.
    if action == "reload" && (tab.failed || tab.page == 0) {
        go(&app, &tab_id, &tab.url)?;
        return Ok(emit_snapshot(&app));
    }
    let wv = app.get_webview(&tab.label).ok_or_else(no_tab)?;

    match action.as_str() {
        // The address did not open, so the page before is still there.
        "back" if tab.failed && tab.page > 0 => {
            if let Some(tab) = lock().find_mut(&tab_id) {
                tab.failed = false;
            }
            let (app, id) = (app.clone(), tab_id.clone());
            tauri::async_runtime::spawn_blocking(move || refresh_url(&app, &id));
        }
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
                "zoom_in" => (tab.zoom + 0.1).min(2.0),
                "zoom_out" => (tab.zoom - 0.1).max(0.5),
                _ => 1.0,
            };
            let rounded = (next_zoom * 10.0).round() / 10.0;
            wv.set_zoom(rounded).map_err(|e| e.to_string())?;
            if let Some(tab) = lock().find_mut(&tab_id) {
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
    Ok(emit_snapshot(&app))
}

#[tauri::command]
pub fn native_browser_set_bounds(app: AppHandle, bounds: Bounds) {
    if !bounds.usable() {
        return;
    }
    lock().bounds = bounds;
    apply_visibility_and_bounds(&app);
}

#[tauri::command]
pub fn native_browser_set_visible(app: AppHandle, visible: bool) {
    lock().visible = visible;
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
        assert!(normalize_url_or_search("site:example.com cennik").unwrap().as_str().contains("google.com/search"));
    }

    #[test]
    fn a_file_of_this_computer_never_becomes_a_search() {
        for address in [
            "file:///Users/jan/projekt/makieta.html", "FILE:///etc/passwd", "/Users/jan/projekt/makieta.html", "~/projekt/makieta.html",
            "C:\\Users\\jan\\makieta.html", "\\\\serwer\\plik", "data:text/html,hej", "javascript:alert(1)", "chrome://settings",
            "file:///Users/jan/moje pliki/makieta.html",
        ] {
            assert!(normalize_url_or_search(address).is_err(), "{address}");
        }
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

    #[test]
    fn an_agents_page_keeps_running_out_of_sight_and_never_replaces_the_one_on_screen() {
        let now = Instant::now();
        let tab = |id: &str, session: &str, awake: bool| TabRecord {
            id: id.into(),
            label: format!("l-{id}"),
            session_id: session.into(),
            awake_until: awake.then(|| now + AWAKE),
            ..Default::default()
        };
        let mut st = ManagerState {
            next_id: 9,
            active_session: "desk".into(),
            active_tab_by_session: HashMap::from([("desk".into(), "t1".into()), ("bot:a".into(), "t3".into())]),
            tabs: vec![tab("t1", "desk", false), tab("t2", "desk", false), tab("t3", "bot:a", true)],
            downloads: Vec::new(),
            visible: true,
            bounds: Bounds::default(),
        };
        let at = |st: &ManagerState, now| places(st, now).into_iter().map(|(_, place)| place).collect::<Vec<_>>();
        assert_eq!(at(&st, now), [Place::Shown, Place::Hidden, Place::Parked]);
        st.visible = false;
        assert_eq!(at(&st, now), [Place::Hidden, Place::Hidden, Place::Parked]);
        // The bot's chat is open: the person watches the same page.
        (st.visible, st.active_session) = (true, "bot:a".into());
        assert_eq!(at(&st, now), [Place::Hidden, Place::Hidden, Place::Shown]);
        st.visible = false;
        assert_eq!(at(&st, now + AWAKE), [Place::Hidden; 3]);

        // The agent of a chat on screen opened t2, while the person reads their own t1.
        (st.visible, st.active_session) = (true, "desk".into());
        st.find_mut("t2").unwrap().awake_until = Some(now + AWAKE);
        assert_eq!(st.follow("t2"), Ok(false));
        assert_eq!(st.on_screen().unwrap().id, "t1");
        // The pane is closed, or shows a page of an agent: the new page takes its place.
        st.visible = false;
        assert_eq!(st.follow("t2"), Ok(true));
        assert_eq!(st.active("desk").unwrap().id, "t2");
        st.visible = true;
        assert_eq!(st.follow("t1"), Ok(true));
        assert!(st.follow("gone").is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn signs_as_the_safari_of_this_mac() {
        let version = mac::safari_version().expect("Safari comes with macOS");
        assert!(user_agent().ends_with(&format!("Version/{version} Safari/605.1.15")));
    }
}
