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
//! Whether a tab is seen at all, and where, says stage.rs: nothing here shows one by itself.

use crate::preview::{Bounds, FIRST_SIZE, OUT_OF_SIGHT};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, mpsc};
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl};

pub const EVENT_STATE: &str = "native-browser-state";
pub const EVENT_DOWNLOAD: &str = "native-browser-download";
const DEFAULT_HOME_URL: &str = "https://www.google.com/";
/// How long the page of a working agent keeps running after its last step.
const AWAKE: Duration = Duration::from_secs(180);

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
    /// Where the current tab stands now; None hides it.
    place: Option<Bounds>,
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
    /// Opened by a script and not by a link: a sign-in window, for example. Its opener waits for an answer.
    scripted: bool,
    awake_until: Option<Instant>,
    /// True while the background timer for `awake_until` (and occlusion override) is running.
    awake_task: bool,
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
        self.place.and_then(|_| self.active(&self.active_session))
    }
    /// The page opened a window, which may still send it an answer. A stopped page would not get it.
    fn waits_for_window(&self, id: &str) -> bool {
        self.tabs.iter().any(|t| t.scripted && t.opener.as_deref() == Some(id))
    }
    /// Make the tab the current one of its session, unless the person reads a page of their own there now
    /// (or actively has the keyboard in the tab on screen).
    fn follow(&mut self, id: &str, screen_has_keys: bool) -> Result<bool, String> {
        let session = self.find(id).ok_or_else(no_tab)?.session_id.clone();
        if self.on_screen().is_some_and(|t| t.session_id == session && t.id != id && (t.awake_until.is_none() || screen_has_keys)) {
            return Ok(false);
        }
        self.active_tab_by_session.insert(session, id.to_string());
        Ok(true)
    }
    /// May the tab take the keyboard? Only when the person asked for it, or follows a link in a page
    /// of their own that actually holds the keyboard.
    fn takes_keys(&self, id: &str, asked: bool, opener: Option<&str>, opener_has_keys: bool) -> bool {
        self.on_screen().is_some_and(|t| t.id == id)
            && (asked
                || (opener_has_keys && opener.and_then(|id| self.find(id)).is_some_and(|t| t.awake_until.is_none())))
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
                place: None,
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
        visible: st.place.is_some(),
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
    /// Outside the window. A hidden page stops: its scripts do not start, so consent windows and
    /// shops never react. A page out of sight goes on.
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
            } else if t.awake_until.is_some_and(|until| until > now) || st.waits_for_window(&t.id) {
                Place::Parked
            } else {
                Place::Hidden
            };
            (t.label.clone(), place)
        })
        .collect()
}

fn apply_places(app: &AppHandle) {
    let (at, places) = {
        let st = lock();
        (st.place, places(&st, Instant::now()))
    };
    // A page parked in the size of a narrow pane would show its phone layout to the agent.
    let parked = Bounds { x: OUT_OF_SIGHT.x, y: OUT_OF_SIGHT.y, width: FIRST_SIZE.width, height: FIRST_SIZE.height };
    for (label, place) in places {
        let Some(wv) = app.get_webview(&label) else {
            continue;
        };
        match (place, at) {
            (Place::Shown, Some(at)) => at.show(&wv),
            (Place::Parked, _) => parked.show(&wv),
            _ => {
                let _ = wv.hide();
            }
        }
    }
}

/// stage.rs has a new place for the current tab, or none.
pub fn stand(app: &AppHandle, place: Option<Bounds>) {
    lock().place = place;
    apply_places(app);
}

struct NewTab<'a> {
    session: &'a str,
    url: &'a str,
    /// The tab becomes the current one of its session.
    activate: bool,
    /// The person asked for it: its session goes on screen.
    foreground: bool,
    /// Opened by an agent (or by an agent's page): starts awake so it never counts as the person's own.
    agent: bool,
    opener: Option<String>,
    /// See `TabRecord::scripted`.
    scripted: bool,
}

/// What WebKit gives for a window that a page opens. A page made from it has its `window.opener`.
#[cfg(target_os = "macos")]
type FromPage = mac::WindowConfig;
#[cfg(not(target_os = "macos"))]
type FromPage = std::convert::Infallible;

fn open_tab_internal(app: &AppHandle, new: NewTab) -> Result<String, String> {
    let url = normalize_url_or_search(new.url)?;
    open_tab(app, new, url, None)
}

/// With `from_page` the engine itself loads `url`, once the new page is handed over to it.
fn open_tab(app: &AppHandle, new: NewTab, url: Url, from_page: Option<FromPage>) -> Result<String, String> {
    let blank = url.scheme() == "about";
    let session = sanitize_session_id(Some(new.session));
    let window = app
        .get_window("main")
        .ok_or_else(|| tr!("Brak głównego okna Desk.", "The Desk window is closed.").to_string())?;

    let (tab_id, label) = {
        let mut st = lock();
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
            // An empty window has nothing to wait for: its page writes into it, or gives it an address later.
            loading: !blank,
            asked: !blank,
            zoom: 1.0,
            opener: new.opener.clone(),
            scripted: new.scripted,
            awake_until: new.agent.then(|| Instant::now() + AWAKE),
            ..Default::default()
        });
        if new.activate || !st.active_tab_by_session.contains_key(&session) {
            st.active_tab_by_session.insert(session.clone(), tab_id.clone());
        }
        if new.foreground {
            st.active_session = session.clone();
        }
        (tab_id, label)
    };

    let tab_id_load = tab_id.clone();
    let app_load = app.clone();
    let tab_id_title = tab_id.clone();
    let app_title = app.clone();
    let app_file = app.clone();
    let tab_id_file = tab_id.clone();
    let session_file = session.clone();

    let first = if from_page.is_some() { Url::parse("about:blank").map_err(|e| e.to_string())? } else { url };
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(first))
        // Never activate the app or steal focus on creation (wry defaults to focused: true).
        // Explicit user opens/activations focus the tab below via `focus_tab`.
        .focused(false)
        .data_store_identifier(store_id_for_session(&session))
        .zoom_hotkeys_enabled(true)
        // Tauri keeps dropped files for the app by default, and the page never hears of them.
        .disable_drag_drop_handler()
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
        if let Some(config) = from_page {
            builder = builder.with_webview_configuration(config.into_inner());
        }
    }

    // On a Mac `mac::watch_windows` answers instead.
    #[cfg(not(target_os = "macos"))]
    {
        let _ = from_page;
        let (app, session, opener) = (app.clone(), session.clone(), tab_id.clone());
        builder = builder.on_new_window(move |target_url, _features| {
            if matches!(target_url.scheme(), "http" | "https") {
                let app = app.clone();
                let session = session.clone();
                let opener = opener.clone();
                let url = target_url.to_string();
                let agent = lock().find(&opener).is_some_and(|t| t.awake_until.is_some());
                tauri::async_runtime::spawn(async move {
                    let _ = open_tab_internal(
                        &app,
                        NewTab { session: &session, url: &url, activate: true, foreground: false, agent, opener: Some(opener), scripted: false },
                    );
                });
            } else if should_open_externally(&target_url) {
                open_external_url(target_url.as_str());
            }
            tauri::webview::NewWindowResponse::Deny
        });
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
        .add_child(builder, OUT_OF_SIGHT, FIRST_SIZE)
        .map_err(|e| {
            let mut st = lock();
            st.tabs.retain(|t| t.id != tab_id);
            if st.active_tab_by_session.get(&session) == Some(&tab_id) {
                st.active_tab_by_session.remove(&session);
            }
            format!("{}: {e}", tr!("Nie udało się otworzyć karty przeglądarki", "The browser tab could not be opened"))
        })?;
    #[cfg(target_os = "macos")]
    mac::watch_windows(app, &child, &tab_id);

    apply_places(app);
    if !blank {
        watch_load(app, &tab_id);
    }
    let opener_label = new.opener.as_deref().and_then(|id| lock().find(id).map(|t| t.label.clone()));
    let opener_has_keys = opener_label.as_deref().is_some_and(|l| tab_has_keys(app, l, true));
    let takes_keys = lock().takes_keys(&tab_id, new.foreground, new.opener.as_deref(), opener_has_keys);
    if takes_keys {
        focus_tab(&child);
    }
    emit_snapshot(app);
    Ok(tab_id)
}

fn focus_tab(page: &tauri::Webview) {
    #[cfg(target_os = "macos")]
    mac::focus_tab(page);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = page.set_focus();
    }
}

fn tab_has_keys(app: &AppHandle, label: &str, non_macos_fallback: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        let _ = non_macos_fallback;
        mac::has_keys(app, label)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, label);
        non_macos_fallback
    }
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

/// Puts cookies into a session, also one without an open page. `fresh`: first goes everything that the sites of
/// this session saved. Not on the main thread.
pub fn fill_session(app: &AppHandle, session: &str, fresh: bool, cookies: Vec<tauri::webview::Cookie<'static>>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::fill(app, store_id_for_session(session), fresh, cookies)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, session, fresh, cookies);
        Err(tr!("Profile przeglądarek działają na razie tylko na Macu.", "Browser profiles work only on a Mac for now.").into())
    }
}

/// Loads the open pages of a session again, for example after its sign-ins changed.
pub fn reload_session(app: &AppHandle, session: &str) {
    let open: Vec<_> = lock().tabs.iter().filter(|t| t.session_id == session && t.url.starts_with("http")).map(|t| (t.id.clone(), t.url.clone())).collect();
    for (id, url) in open {
        let _ = go(app, &id, &url);
    }
    emit_snapshot(app);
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
    open_tab_internal(app, NewTab { session, url, activate, foreground: false, agent: true, opener: None, scripted: false })
}

pub(crate) fn navigate(app: &AppHandle, tab_id: &str, url: &str) -> Result<(), String> {
    go(app, tab_id, url)?;
    emit_snapshot(app);
    Ok(())
}

/// Make the tab the current one of its session, unless the person is actively typing in another tab on screen.
pub(crate) fn activate(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    let on_screen_label = lock().on_screen().filter(|t| t.id != tab_id).map(|t| t.label.clone());
    let screen_has_keys = on_screen_label.as_deref().is_some_and(|l| tab_has_keys(app, l, false));
    {
        let mut st = lock();
        let session = st.find(tab_id).ok_or_else(no_tab)?.session_id.clone();
        if screen_has_keys && st.on_screen().is_some_and(|t| t.session_id == session && t.id != tab_id) {
            return Ok(());
        }
        st.active_tab_by_session.insert(session, tab_id.to_string());
    }
    apply_places(app);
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
    #[cfg(target_os = "macos")]
    mac::cancel_open_panels(app, tab_id);
    if let Some(wv) = app.get_webview(&removed.label) {
        let _ = wv.close();
    }
    apply_places(app);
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
        tab.awake_until = Some(Instant::now() + AWAKE);
        if tab.awake_task {
            return;
        }
        tab.awake_task = true;
        tab.label.clone()
    };
    #[cfg(target_os = "macos")]
    mac::watch_occlusion(app, &label, false);
    apply_places(app);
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
                    tab.awake_task = false;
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
        apply_places(&app);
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
#[doc(hidden)]
pub use mac::{OpenPanelDriver, OpenPanelRequest, set_open_panel_driver};

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, Sel};
    use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, Message, class, define_class, msg_send, sel};
    use objc2_app_kit::{NSEvent, NSEventType, NSModalResponseOK};
    use objc2_foundation::{NSData, NSDate, NSHTTPCookie, NSMutableDictionary, NSPoint, NSRect, NSString, NSURL, NSUUID};
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use tauri::webview::cookie::{Cookie, SameSite};

    /// Request parameters forwarded from WebKit's `WKOpenPanelParameters` (used by tests to drive
    /// file selection without popping a real Finder dialog over the desktop).
    #[doc(hidden)]
    #[derive(Debug, Clone)]
    pub struct OpenPanelRequest {
        pub tab: String,
        pub allows_multiple: bool,
        pub allows_directories: bool,
    }

    #[doc(hidden)]
    pub type OpenPanelDriver =
        Arc<dyn Fn(OpenPanelRequest, Box<dyn FnOnce(Option<Vec<PathBuf>>) + Send>) + Send + Sync>;

    use std::sync::Arc;

    static OPEN_PANEL_DRIVER: Mutex<Option<OpenPanelDriver>> = Mutex::new(None);
    static NEXT_PANEL_ID: AtomicU64 = AtomicU64::new(1);

    /// Install a test-only driver for `webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:`.
    #[doc(hidden)]
    pub fn set_open_panel_driver(driver: Option<OpenPanelDriver>) {
        *OPEN_PANEL_DRIVER.lock().unwrap_or_else(|e| e.into_inner()) = driver;
    }

    fn current_open_panel_driver() -> Option<OpenPanelDriver> {
        OPEN_PANEL_DRIVER.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Guarantees WebKit's open-panel completionHandler is called on the main thread at most once,
    /// and falls back to `null` (cancel) on Drop so WebKit never aborts on an uncalled handler.
    struct OpenPanelAnswer {
        handler: Cell<Option<RcBlock<dyn Fn(*const AnyObject)>>>,
    }

    impl OpenPanelAnswer {
        fn new(handler: &block2::Block<dyn Fn(*const AnyObject)>) -> Self {
            Self { handler: Cell::new(Some(handler.copy())) }
        }
        fn finish_raw(&self, urls: *const AnyObject) {
            if let Some(block) = self.handler.take() {
                block.call((urls,));
            }
        }
        fn finish_paths(&self, paths: Option<&[PathBuf]>) {
            let Some(block) = self.handler.take() else { return };
            // SAFETY: NSMutableArray and NSURL fileURLWithPath: on the main thread.
            unsafe {
                match paths {
                    Some(list) => {
                        let arr: Retained<AnyObject> = msg_send![class!(NSMutableArray), arrayWithCapacity: list.len()];
                        for path in list {
                            let s = NSString::from_str(&path.to_string_lossy());
                            let url: Retained<NSURL> = msg_send![class!(NSURL), fileURLWithPath: &*s];
                            let _: () = msg_send![&*arr, addObject: &*url];
                        }
                        block.call((Retained::as_ptr(&arr),));
                    }
                    None => block.call((std::ptr::null(),)),
                }
            }
        }
    }

    impl Drop for OpenPanelAnswer {
        fn drop(&mut self) {
            self.finish_raw(std::ptr::null());
        }
    }

    struct ActivePanel {
        id: u64,
        tab: String,
        panel: Option<Retained<AnyObject>>,
        answer: Rc<OpenPanelAnswer>,
    }

    thread_local! {
        /// Open file-upload panels currently active on the main thread, tracked so closing a tab
        /// cancels its panel and completes WebKit's handler cleanly.
        static OPEN_PANELS: RefCell<Vec<ActivePanel>> = const { RefCell::new(Vec::new()) };
    }

    fn take_panel(id: u64) -> Option<ActivePanel> {
        OPEN_PANELS.with_borrow_mut(|list| list.iter().position(|p| p.id == id).map(|pos| list.remove(pos)))
    }

    /// Cancel and complete any open file-upload panel belonging to `tab` before closing its webview.
    pub fn cancel_open_panels(app: &AppHandle, tab: &str) {
        let tab = tab.to_string();
        let _ = app.run_on_main_thread(move || {
            let doomed: Vec<ActivePanel> = OPEN_PANELS.with_borrow_mut(|list| {
                let mut taken = Vec::new();
                let mut i = 0;
                while i < list.len() {
                    if list[i].tab == tab {
                        taken.push(list.remove(i));
                    } else {
                        i += 1;
                    }
                }
                taken
            });
            for item in doomed {
                if let Some(panel) = item.panel {
                    // SAFETY: NSOpenPanel responds to cancel: on the main thread.
                    unsafe {
                        let _: () = msg_send![&*panel, cancel: std::ptr::null::<AnyObject>()];
                    }
                }
                item.answer.finish_raw(std::ptr::null());
            }
        });
    }

    /// Associated-object key marking every WKWebView managed by `native_browser.rs`.
    /// Its value is the retained `PageWindows` delegate, so it lives exactly as long as the view.
    static PAGE_GUARD: u8 = 0;

    /// Original `-[NSWindow makeFirstResponder:]` IMP, saved once on the main thread.
    static ORIG_MAKE_FR: AtomicUsize = AtomicUsize::new(0);

    thread_local! {
        /// Pointer to a guarded WKWebView that Desk explicitly asked to focus (user open/activate).
        static ALLOW_FOCUS: Cell<usize> = const { Cell::new(0) };
        /// Objective-C window classes already patched with our `makeFirstResponder:` guard.
        static GUARDED_CLASSES: RefCell<Vec<usize>> = const { RefCell::new(Vec::new()) };
    }

    /// If `responder` is a guarded browser tab WKWebView (or a subview of one), returns that tab view.
    /// Main thread only.
    unsafe fn guarded_tab_of(responder: *const AnyObject) -> Option<*const AnyObject> {
        if responder.is_null() {
            return None;
        }
        unsafe {
            let mut cur: Option<Retained<AnyObject>> = Retained::retain(responder.cast_mut());
            while let Some(at) = cur {
                let ptr = Retained::as_ptr(&at);
                if !objc2::ffi::objc_getAssociatedObject(ptr.cast(), std::ptr::from_ref(&PAGE_GUARD).cast()).is_null() {
                    return Some(ptr);
                }
                let is_view: Bool = msg_send![&*at, isKindOfClass: class!(NSView)];
                cur = if is_view.as_bool() { msg_send![&*at, superview] } else { None };
            }
            None
        }
    }

    /// True when `window.firstResponder` is `view` or a subview inside `view`. Main thread only.
    unsafe fn view_is_first_responder(view: &AnyObject) -> bool {
        unsafe {
            let Some(window): Option<Retained<AnyObject>> = msg_send![view, window] else { return false };
            let target = std::ptr::from_ref(view);
            let mut cur: Option<Retained<AnyObject>> = msg_send![&*window, firstResponder];
            while let Some(at) = cur {
                if Retained::as_ptr(&at) == target {
                    return true;
                }
                let is_view: Bool = msg_send![&*at, isKindOfClass: class!(NSView)];
                cur = if is_view.as_bool() { msg_send![&*at, superview] } else { None };
            }
            false
        }
    }

    /// True when the person is currently clicking inside this visible `view` in its window. Main thread only.
    unsafe fn user_clicking_view(view: &AnyObject) -> bool {
        unsafe {
            let hidden: Bool = msg_send![view, isHiddenOrHasHiddenAncestor];
            if hidden.as_bool() {
                return false;
            }
            let Some(window): Option<Retained<AnyObject>> = msg_send![view, window] else { return false };
            let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
            let Some(event): Option<Retained<NSEvent>> = msg_send![&*ns_app, currentEvent] else { return false };
            if !matches!(
                event.r#type(),
                NSEventType::LeftMouseDown | NSEventType::RightMouseDown | NSEventType::OtherMouseDown
            ) {
                return false;
            }
            let ev_win: Option<Retained<AnyObject>> = msg_send![&*event, window];
            if !ev_win.is_some_and(|w| Retained::as_ptr(&w) == Retained::as_ptr(&window)) {
                return false;
            }
            let loc: NSPoint = event.locationInWindow();
            let pt: NSPoint = msg_send![view, convertPoint: loc, fromView: std::ptr::null::<AnyObject>()];
            let bounds: NSRect = msg_send![view, bounds];
            pt.x >= bounds.origin.x
                && pt.x <= bounds.origin.x + bounds.size.width
                && pt.y >= bounds.origin.y
                && pt.y <= bounds.origin.y + bounds.size.height
        }
    }

    /// Replacement for `-[NSWindow makeFirstResponder:]`.
    /// Untouched for Desk's `main` webview, native controls and previews. For browser tabs (and any
    /// subview inside one), refuses unsolicited focus requests from WebKit (`el.focus()`, `autofocus`,
    /// `window.focus()`, agent clicks) before `resignFirstResponder` is ever called on the current field,
    /// unless Desk explicitly focused the tab, the tab already holds focus, or the person clicked it.
    unsafe extern "C-unwind" fn make_first_responder(this: &AnyObject, cmd: Sel, responder: *const AnyObject) -> Bool {
        unsafe {
            if let Some(tab_ptr) = guarded_tab_of(responder) {
                let tab = &*tab_ptr;
                let allowed = ALLOW_FOCUS.with(|p| p.get()) == tab_ptr as usize
                    || view_is_first_responder(tab)
                    || user_clicking_view(tab);
                if !allowed {
                    return Bool::NO;
                }
            }
            let orig = ORIG_MAKE_FR.load(Ordering::Acquire);
            if orig != 0 {
                let func: unsafe extern "C-unwind" fn(&AnyObject, Sel, *const AnyObject) -> Bool = std::mem::transmute(orig);
                func(this, cmd, responder)
            } else {
                Bool::NO
            }
        }
    }

    /// Installs the `makeFirstResponder:` guard once on the tab's hosting `NSWindow` class. Main thread only.
    unsafe fn install_focus_guard(view: &AnyObject) {
        unsafe {
            let Some(window): Option<Retained<AnyObject>> = msg_send![view, window] else { return };
            let cls: *const AnyClass = msg_send![&*window, class];
            if cls.is_null() {
                return;
            }
            let cls_addr = cls as usize;
            let already = GUARDED_CLASSES.with_borrow(|list| list.contains(&cls_addr));
            if already {
                return;
            }
            let sel = sel!(makeFirstResponder:);
            let method = objc2::ffi::class_getInstanceMethod(cls.cast(), sel);
            if method.is_null() {
                return;
            }
            let Some(orig_imp) = objc2::ffi::method_getImplementation(method) else { return };
            let encoding = objc2::ffi::method_getTypeEncoding(method);
            let _ = ORIG_MAKE_FR.compare_exchange(0, orig_imp as usize, Ordering::Release, Ordering::Relaxed);
            let new_imp: objc2::runtime::Imp = std::mem::transmute(
                make_first_responder as unsafe extern "C-unwind" fn(&AnyObject, Sel, *const AnyObject) -> Bool,
            );
            let added = objc2::ffi::class_addMethod(cls.cast_mut().cast(), sel, new_imp, encoding);
            if !added.as_bool() {
                let _ = objc2::ffi::method_setImplementation(method.cast_mut(), new_imp);
            }
            GUARDED_CLASSES.with_borrow_mut(|list| list.push(cls_addr));
        }
    }

    /// Explicitly move keyboard focus into a browser tab (user open/activate or link from focused tab).
    pub fn focus_tab(page: &tauri::Webview) {
        let _ = page.with_webview(|view| {
            // SAFETY: live WKWebView on the main thread.
            unsafe {
                let Some(view) = view.inner().cast::<AnyObject>().as_ref() else { return };
                let Some(window): Option<Retained<AnyObject>> = msg_send![view, window] else { return };
                let prev = ALLOW_FOCUS.with(|p| p.replace(std::ptr::from_ref(view) as usize));
                let _: Bool = msg_send![&*window, makeFirstResponder: view];
                ALLOW_FOCUS.with(|p| p.set(prev));
            }
        });
    }

    /// True if `label`'s WKWebView currently owns `NSWindow.firstResponder`.
    pub fn has_keys(app: &AppHandle, label: &str) -> bool {
        with_view(app, label, Duration::from_secs(2), |view, tx| {
            // SAFETY: live WKWebView on the main thread.
            let _ = tx.send(unsafe { view_is_first_responder(view) });
        })
        .unwrap_or(false)
    }

    /// The `WKWebViewConfiguration` of a window that a page opens.
    pub struct WindowConfig(Retained<AnyObject>);

    impl WindowConfig {
        pub fn into_inner<T: Message>(self) -> Retained<T> {
            // SAFETY: Tauri asks for its type of the same class, which this always is.
            unsafe { Retained::cast_unchecked(self.0) }
        }
    }

    struct Windows {
        app: AppHandle,
        tab: String,
        /// The delegate that wry gave the page: the file picker, the camera and the rest.
        wry: Retained<AnyObject>,
    }

    define_class!(
        // SAFETY: NSObject has no requirements for subclasses and there is no Drop.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "DeskPageWindows"]
        #[ivars = Windows]
        /// The windows a page opens and closes. Everything else goes on to the delegate of wry, which
        /// can open a window only outside of Desk, never closes it, and ends the whole app when
        /// Desk's window is on no screen.
        struct PageWindows;

        impl PageWindows {
            #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
            fn open(&self, _view: &AnyObject, config: &AnyObject, action: &AnyObject, _features: &AnyObject) -> Option<Retained<AnyObject>> {
                let Windows { app, tab, .. } = self.ivars();
                // SAFETY: getters of WKNavigationAction and NSURLRequest with these types.
                let (url, kind): (Option<Retained<NSURL>>, isize) = unsafe {
                    let request: Retained<AnyObject> = msg_send![action, request];
                    (msg_send![&*request, URL], msg_send![action, navigationType])
                };
                let address = url.and_then(|u| u.absoluteString()).map(|s| s.to_string()).unwrap_or_default();
                let link = kind == 0; // WKNavigationTypeLinkActivated
                open_from_page(app, tab, &address, !link, WindowConfig(config.retain()))
            }

            /// `window.close()`. WebKit asks only for windows that a page may close.
            #[unsafe(method(webViewDidClose:))]
            fn closed(&self, _view: &AnyObject) {
                let (app, tab) = (self.ivars().app.clone(), self.ivars().tab.clone());
                // Not at once: the script of the page still runs.
                tauri::async_runtime::spawn(async move {
                    if lock().find(&tab).is_some_and(|t| t.opener.is_some()) {
                        close(&app, &tab);
                    }
                });
            }

            /// `window.focus()`. Never pull Desk to the front or steal keyboard focus from the person.
            #[unsafe(method(_webViewFocus:))]
            fn focus_window(&self, _view: &AnyObject) {}

            /// File upload dialog (`<input type="file">`). Replaces wry's blocking `NSOpenPanel::runModal()`
            /// with an asynchronous sheet/panel so the main thread, `stage.rs` heartbeats, and `browser`
            /// tool calls never freeze while the person picks files.
            #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
            fn open_panel(
                &self,
                view: &AnyObject,
                params: &AnyObject,
                _frame: &AnyObject,
                handler: &block2::Block<dyn Fn(*const AnyObject)>,
            ) {
                let tab = self.ivars().tab.clone();
                let app = self.ivars().app.clone();
                // SAFETY: documented BOOL getters of WKOpenPanelParameters on the main thread.
                let (allow_multi, allow_dir): (Bool, Bool) = unsafe {
                    (msg_send![params, allowsMultipleSelection], msg_send![params, allowsDirectories])
                };
                let id = NEXT_PANEL_ID.fetch_add(1, Ordering::Relaxed);
                let answer = Rc::new(OpenPanelAnswer::new(handler));

                if let Some(driver) = current_open_panel_driver() {
                    OPEN_PANELS.with_borrow_mut(|list| {
                        list.push(ActivePanel { id, tab: tab.clone(), panel: None, answer });
                    });
                    let finish: Box<dyn FnOnce(Option<Vec<PathBuf>>) + Send> = Box::new(move |paths| {
                        let _ = app.run_on_main_thread(move || {
                            if let Some(item) = take_panel(id) {
                                item.answer.finish_paths(paths.as_deref());
                            }
                        });
                    });
                    driver(
                        OpenPanelRequest {
                            tab,
                            allows_multiple: allow_multi.as_bool(),
                            allows_directories: allow_dir.as_bool(),
                        },
                        finish,
                    );
                    return;
                }

                // SAFETY: NSOpenPanel configured and presented asynchronously on the main thread.
                unsafe {
                    let panel: Retained<AnyObject> = msg_send![class!(NSOpenPanel), openPanel];
                    let _: () = msg_send![&*panel, setCanChooseFiles: Bool::YES];
                    let _: () = msg_send![&*panel, setAllowsMultipleSelection: allow_multi];
                    let _: () = msg_send![&*panel, setCanChooseDirectories: allow_dir];
                    OPEN_PANELS.with_borrow_mut(|list| {
                        list.push(ActivePanel { id, tab, panel: Some(panel.clone()), answer });
                    });
                    let panel_for_done = panel.clone();
                    let done = RcBlock::new(move |response: isize| {
                        let Some(item) = take_panel(id) else { return };
                        if response == NSModalResponseOK {
                            let urls: Retained<AnyObject> = msg_send![&*panel_for_done, URLs];
                            item.answer.finish_raw(Retained::as_ptr(&urls));
                        } else {
                            item.answer.finish_raw(std::ptr::null());
                        }
                    });
                    let window: Option<Retained<AnyObject>> = msg_send![view, window];
                    if let Some(window) = window {
                        let _: () = msg_send![&*panel, beginSheetModalForWindow: &*window, completionHandler: &*done];
                    } else {
                        let _: () = msg_send![&*panel, beginWithCompletionHandler: &*done];
                    }
                }
            }

            #[unsafe(method(respondsToSelector:))]
            fn responds(&self, selector: Sel) -> Bool {
                // SAFETY: every object has this method; `wry` is alive as long as `self`.
                unsafe {
                    let own: Bool = msg_send![super(self), respondsToSelector: selector];
                    if own.as_bool() { own } else { msg_send![&*self.ivars().wry, respondsToSelector: selector] }
                }
            }

            #[unsafe(method(forwardingTargetForSelector:))]
            fn forward(&self, _selector: Sel) -> *const AnyObject {
                Retained::as_ptr(&self.ivars().wry)
            }
        }
    );

    fn open_from_page(app: &AppHandle, tab: &str, address: &str, scripted: bool, config: WindowConfig) -> Option<Retained<AnyObject>> {
        let url = Url::parse(if address.is_empty() { "about:blank" } else { address }).ok()?;
        if !matches!(url.scheme(), "http" | "https" | "about" | "blob") {
            if should_open_externally(&url) {
                open_external_url(url.as_str());
            }
            return None;
        }
        let (session, agent) = {
            let st = lock();
            let t = st.find(tab)?;
            (t.session_id.clone(), t.awake_until.is_some())
        };
        let new = NewTab { session: &session, url: address, activate: true, foreground: false, agent, opener: Some(tab.into()), scripted };
        let id = open_tab(app, new, url, Some(config)).ok()?;
        let label = lock().find(&id)?.label.clone();
        let (tx, rx) = mpsc::channel();
        // On the main thread Tauri runs this at once.
        app.get_webview(&label)?
            .with_webview(move |view| {
                let _ = tx.send(view.inner() as usize);
            })
            .ok()?;
        let view = rx.try_recv().ok()? as *mut AnyObject;
        // SAFETY: the WKWebView of the new tab; nothing on the main thread could close it since.
        unsafe { Retained::retain(view) }
    }

    /// Desk answers when this page opens or closes a window, and guards it from stealing keyboard focus.
    pub fn watch_windows(app: &AppHandle, page: &tauri::Webview, tab: &str) {
        let (app, tab) = (app.clone(), tab.to_string());
        let _ = page.with_webview(move |view| {
            // SAFETY: the live WKWebView of this tab, on the main thread. It holds its delegate only weakly,
            // so ours is tied to it for as long as it lives.
            unsafe {
                let Some(view) = view.inner().cast::<AnyObject>().as_ref() else { return };
                install_focus_guard(view);
                let (Some(main), Some(wry)) = (MainThreadMarker::new(), msg_send![view, UIDelegate]) else { return };
                let ours = PageWindows::alloc(main).set_ivars(Windows { app, tab, wry });
                let ours: Retained<PageWindows> = msg_send![super(ours), init];
                objc2::ffi::objc_setAssociatedObject(
                    std::ptr::from_ref(view).cast_mut(),
                    std::ptr::from_ref(&PAGE_GUARD).cast(),
                    Retained::as_ptr(&ours).cast_mut().cast(),
                    objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
                );
                let _: () = msg_send![view, setUIDelegate: &*ours];
            }
        });
    }

    /// None for a cookie that macOS does not accept.
    fn native_cookie(cookie: &Cookie<'_>) -> Option<Retained<NSHTTPCookie>> {
        let all = NSMutableDictionary::<NSString, AnyObject>::new();
        let put = |key: &str, value: &AnyObject| all.insert(&*NSString::from_str(key), value);
        let text = |key: &str, value: &str| put(key, &NSString::from_str(value));
        text("Name", cookie.name());
        text("Value", cookie.value());
        text("Domain", cookie.domain()?);
        text("Path", cookie.path()?);
        if let Some(at) = cookie.expires_datetime() {
            put("Expires", &NSDate::dateWithTimeIntervalSince1970(at.unix_timestamp() as f64));
        }
        // On a Mac even "secure: no" makes a cookie secure, so a flag is set only when it is on.
        if cookie.secure() == Some(true) {
            text("Secure", "TRUE");
        }
        if cookie.http_only() == Some(true) {
            text("HttpOnly", "TRUE");
        }
        match cookie.same_site() {
            Some(SameSite::Lax) => text("SameSite", "lax"),
            Some(SameSite::Strict) => text("SameSite", "strict"),
            _ => {}
        }
        // SAFETY: the documented keys, each with a value of its type.
        unsafe { NSHTTPCookie::cookieWithProperties(&all) }
    }

    thread_local! {
        /// The stores that `fill` wrote to, one for a session at most. Only on the main thread.
        static HELD: std::cell::RefCell<Vec<Retained<AnyObject>>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    /// See `fill_session`. Goes to the store itself, so it needs no page, and a cookie that macOS refuses is
    /// left out (the way over the page would end the whole app).
    pub fn fill(app: &AppHandle, store: [u8; 16], fresh: bool, cookies: Vec<Cookie<'static>>) -> Result<(), String> {
        // Some: how many cookies go in. None: one of them is in.
        let (tx, rx) = mpsc::channel::<Option<usize>>();
        app.run_on_main_thread(move || {
            // SAFETY: on the main thread; documented calls of WKWebsiteDataStore and WKHTTPCookieStore. WebKit copies the blocks.
            unsafe {
                let of_id: Bool = msg_send![class!(WKWebsiteDataStore), respondsToSelector: sel!(dataStoreForIdentifier:)];
                // The same choice as wry makes for the pages.
                let store: Retained<AnyObject> = if of_id.as_bool() {
                    msg_send![class!(WKWebsiteDataStore), dataStoreForIdentifier: &*NSUUID::from_bytes(store)]
                } else {
                    msg_send![class!(WKWebsiteDataStore), defaultDataStore]
                };
                let jar: Retained<AnyObject> = msg_send![&*store, httpCookieStore];
                // Without a page nobody else holds the store, and WebKit drops new cookies together with it.
                HELD.with_borrow_mut(|held| {
                    if !held.iter().any(|one| Retained::as_ptr(one) == Retained::as_ptr(&store)) {
                        held.push(store.clone());
                    }
                });
                let put = RcBlock::new(move || {
                    let native: Vec<_> = cookies.iter().filter_map(native_cookie).collect();
                    let _ = tx.send(Some(native.len()));
                    for cookie in native {
                        let tx = tx.clone();
                        let done = RcBlock::new(move || {
                            let _ = tx.send(None);
                        });
                        let _: () = msg_send![&*jar, setCookie: &*cookie, completionHandler: &*done];
                    }
                });
                if fresh {
                    let all: Retained<AnyObject> = msg_send![class!(WKWebsiteDataStore), allWebsiteDataTypes];
                    let start = NSDate::dateWithTimeIntervalSince1970(0.0);
                    let _: () = msg_send![&*store, removeDataOfTypes: &*all, modifiedSince: &*start, completionHandler: &*put];
                } else {
                    put.call(());
                }
            }
        })
        .map_err(|e| e.to_string())?;
        let end = Instant::now() + Duration::from_secs(60);
        let (mut left, mut told) = (0isize, false);
        while !told || left > 0 {
            match rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(Some(count)) => (left, told) = (left + count as isize, true),
                Ok(None) => left -= 1,
                Err(_) => return Err(tr!("Przeglądarka nie zapisała logowań na czas.", "The browser did not save the sign-ins in time.").into()),
            }
        }
        Ok(())
    }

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
    activate: Option<bool>,
) -> Result<NativeBrowserSnapshot, String> {
    let activate = activate.unwrap_or(true);
    open_tab_internal(
        &app,
        NewTab {
            session: session_id.as_deref().unwrap_or("desk"),
            url: url.as_deref().unwrap_or(DEFAULT_HOME_URL),
            activate,
            foreground: activate,
            agent: false,
            opener: None,
            scripted: false,
        },
    )?;
    Ok(native_browser_state())
}

#[tauri::command]
pub fn native_browser_activate_tab(
    app: AppHandle,
    tab_id: String,
) -> Result<NativeBrowserSnapshot, String> {
    let (label, takes_keys) = {
        let mut st = lock();
        let tab = st.find(&tab_id).cloned().ok_or_else(no_tab)?;
        st.active_session = tab.session_id.clone();
        st.active_tab_by_session.insert(tab.session_id, tab.id);
        (tab.label, st.takes_keys(&tab_id, true, None, false))
    };
    apply_places(&app);
    if let Some(wv) = app.get_webview(&label).filter(|_| takes_keys) {
        focus_tab(&wv);
    }
    Ok(emit_snapshot(&app))
}

/// The chat of an agent is on screen and the agent opened this tab.
#[tauri::command]
pub fn native_browser_follow_tab(app: AppHandle, tab_id: String) -> Result<NativeBrowserSnapshot, String> {
    let on_screen_label = lock().on_screen().filter(|t| t.id != tab_id).map(|t| t.label.clone());
    let screen_has_keys = on_screen_label.as_deref().is_some_and(|l| tab_has_keys(&app, l, false));
    if lock().follow(&tab_id, screen_has_keys)? {
        apply_places(&app);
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
    default_url: Option<String>,
) -> Result<NativeBrowserSnapshot, String> {
    let sess = sanitize_session_id(Some(&session_id));
    let has_tab = {
        let mut st = lock();
        st.active_session = sess.clone();
        if st.active(&sess).is_none() {
            if let Some(first) = st.tabs.iter().find(|t| t.session_id == sess).map(|t| t.id.clone()) {
                st.active_tab_by_session.insert(sess.clone(), first);
            }
        }
        st.active(&sess).is_some()
    };

    if !has_tab {
        if let Some(url) = default_url.filter(|u| !u.trim().is_empty()) {
            open_tab_internal(&app, NewTab { session: &sess, url: &url, activate: true, foreground: true, agent: false, opener: None, scripted: false })?;
            return Ok(native_browser_state());
        }
    }

    apply_places(&app);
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
        let here = Some(Bounds { x: 700.0, y: 90.0, width: 500.0, height: 700.0 });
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
            place: here,
        };
        let at = |st: &ManagerState, now| places(st, now).into_iter().map(|(_, place)| place).collect::<Vec<_>>();
        assert_eq!(at(&st, now), [Place::Shown, Place::Hidden, Place::Parked]);
        // No place: nothing is seen, whatever tab is the current one.
        st.place = None;
        assert_eq!(at(&st, now), [Place::Hidden, Place::Hidden, Place::Parked]);
        // The bot's chat is open: the person watches the same page.
        (st.place, st.active_session) = (here, "bot:a".into());
        assert_eq!(at(&st, now), [Place::Hidden, Place::Hidden, Place::Shown]);
        st.place = None;
        assert_eq!(at(&st, now + AWAKE), [Place::Hidden; 3]);

        // The agent of a chat on screen opened t2, while the person reads their own t1.
        (st.place, st.active_session) = (here, "desk".into());
        st.find_mut("t2").unwrap().awake_until = Some(now + AWAKE);
        assert_eq!(st.follow("t2", false), Ok(false));
        assert_eq!(st.on_screen().unwrap().id, "t1");
        // The pane is closed, or shows a page of an agent: the new page takes its place.
        st.place = None;
        assert_eq!(st.follow("t2", false), Ok(true));
        assert_eq!(st.active("desk").unwrap().id, "t2");
        st.place = here;
        // Even an agent's tab stays on screen while the person actively has keyboard focus in it.
        assert_eq!(st.follow("t1", true), Ok(false));
        assert_eq!(st.on_screen().unwrap().id, "t2");
        // The person writes in the chat: a page an agent opened, or a link of one, leaves the keyboard there.
        assert!(!st.takes_keys("t2", false, None, false));
        assert!(!st.takes_keys("t2", false, Some("t2"), true));
        assert!(!st.takes_keys("t2", false, Some("t1"), false), "opener does not have keyboard");
        assert!(st.takes_keys("t2", false, Some("t1"), true), "a link in the person's own focused page");
        assert!(st.takes_keys("t2", true, None, false), "asked for by the person");
        assert!(!st.takes_keys("t1", true, None, false), "not on screen");
        assert_eq!(st.follow("t1", false), Ok(true));
        assert!(st.follow("gone", false).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn signs_as_the_safari_of_this_mac() {
        let version = mac::safari_version().expect("Safari comes with macOS");
        assert!(user_agent().ends_with(&format!("Version/{version} Safari/605.1.15")));
    }
}
