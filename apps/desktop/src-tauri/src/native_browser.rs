//! Real native embedded multi-tab, multi-session browser inside the Desk window.
//!
//! Uses Tauri child WebViews (`WKWebView` on macOS, `WebView2` on Windows,
//! `WebKitGTK` on Linux) instead of CDP screenshot streaming so scrolling,
//! text selection, video/audio, copy/paste, logins, zoom, and all links
//! (`target="_blank"`, `window.open`, normal navigation) work natively at 60fps.
//!
//! Regular owner sessions share one persistent browser data store (`desk`) so
//! sign-ins work across sessions and restarts, while bots (`bot:<id>`) and
//! explicit profiles (`profile:<id>`) keep isolated persistent stores.
//!
//! The person and the agents share these tabs. Only the UI commands decide which session is on
//! screen; an agent (browser_tool.rs) and the pages themselves change tabs inside their session.
//! Whether a tab is seen at all, and where, says stage.rs: nothing here shows one by itself.

use crate::preview::{Bounds, FIRST_SIZE, OUT_OF_SIGHT};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::webview::{DownloadEvent, PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl};

pub const EVENT_STATE: &str = "native-browser-state";
pub const EVENT_DOWNLOAD: &str = "native-browser-download";
pub const OWNER_SESSION: &str = "desk";
const DEFAULT_HOME_URL: &str = "https://www.google.com/";
/// How long the page of a working agent keeps running after its last step.
const AWAKE: Duration = Duration::from_secs(180);
/// How long session-only cookies (without Expires / Max-Age) are kept across restarts.
const SESSION_COOKIE_TTL_SECS: f64 = 30.0 * 24.0 * 60.0 * 60.0;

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
    /// Extensions work on this page.
    pub extended: bool,
    pub zoom: f64,
}

impl TabRecord {
    /// WebKit does not load a page of an extension in a tab of the web. Should it ever, the address tells.
    fn hidden_from_agents(&self) -> bool {
        self.extension.is_some() || Url::parse(&self.url).is_ok_and(|u| u.scheme() == crate::browser_extensions::SCHEME)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeBrowserSnapshot {
    pub active_session: String,
    pub active_tab_id: Option<String>,
    pub visible: bool,
    pub devtools: bool,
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
    /// An agent opened it, or a page that an agent opened, or it is in the browser of a bot. Stays so for good.
    by_agent: bool,
    /// Extensions work on this page (browser_extensions.rs).
    extended: bool,
    /// The page belongs to this extension: its vault, for example. Agents never see it.
    extension: Option<String>,
    /// Still blank: it waits until the extensions run.
    held: bool,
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
    fn tab(&self, t: &TabRecord) -> Tab {
        Tab {
            id: t.id.clone(),
            url: t.url.clone(),
            title: t.title.clone(),
            page: t.page,
            loading: t.loading,
            failed: t.failed,
            opener: t.opener.clone(),
            current: self.active_tab_by_session.get(&t.session_id) == Some(&t.id),
        }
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

#[cfg(target_os = "macos")]
pub(crate) fn tab_on_screen() -> bool {
    STATE.get().and_then(|state| state.try_lock().ok()).is_some_and(|s| s.on_screen().is_some())
}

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

fn fnv1a32(s: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in s.as_bytes() {
        h ^= u32::from(*b);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

pub fn sanitize_session_id(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or("desk").trim();
    if trimmed.is_empty() {
        return "desk".into();
    }
    let clean: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
        .collect();
    if clean.is_empty() {
        "desk".into()
    } else if clean.len() <= 64 {
        clean
    } else {
        // Keep the prefix (including `bot:` / `profile:` / `session:`) and add a deterministic
        // hash suffix so long project/session names never collide when capped to 64 chars.
        format!("{}-{:08x}", &clean[..55], fnv1a32(&clean))
    }
}

/// True for sessions that must stay isolated from the owner's shared sign-ins.
pub fn is_isolated_session(session_id: &str) -> bool {
    session_id.starts_with("bot:") || session_id.starts_with("profile:")
}

/// Canonical storage key for browser cookies and site data.
/// All regular owner sessions share `"desk"`; bots (`bot:…`) and explicit profiles (`profile:…`) stay isolated.
pub fn storage_session(session_id: &str) -> String {
    let clean = sanitize_session_id(Some(session_id));
    if is_isolated_session(&clean) {
        clean
    } else {
        OWNER_SESSION.to_string()
    }
}

/// The identifier of the `WKWebsiteDataStore` of a session: always the same 16 bytes, formatted as a v4 UUID.
/// The sessions of the owner share one store (`desk`); bots (`bot:…`) and explicit profiles have their own.
pub fn store_id_for_session(session_id: &str) -> [u8; 16] {
    let digest = Sha256::digest(format!("desk2.native_browser.session.v1:{}", storage_session(session_id)).as_bytes());
    let mut id = [0u8; 16];
    id.copy_from_slice(&digest[..16]);
    id[6] = (id[6] & 0x0f) | 0x40;
    id[8] = (id[8] & 0x3f) | 0x80;
    id
}

/// Persistent browser data directory on Windows (WebView2) and Linux (WebKitGTK).
/// Regular owner sessions share `native-browser/desk`; bots and explicit profiles stay isolated.
pub fn data_dir_for_session(support: &Path, session_id: &str) -> PathBuf {
    support
        .join("native-browser")
        .join(storage_session(session_id).replace(':', "_"))
}

static TOUCHED_STORES: OnceLock<Mutex<HashSet<[u8; 16]>>> = OnceLock::new();

fn mark_store_touched(store_id: [u8; 16]) {
    TOUCHED_STORES
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(store_id);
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
        let _ = crate::background::command("open").arg(url).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = crate::background::command("cmd")
            .args(["/C", "start", "", url])
            .spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = crate::background::command("xdg-open").arg(url).spawn();
    }
}

/// The signature of the Safari on this Mac, which has the same engine: sites turn away old and
/// unknown browsers (Google refuses to sign in).
#[cfg(target_os = "macos")]
pub(crate) fn user_agent() -> &'static str {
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
            extended: t.extended,
            zoom: t.zoom,
        })
        .collect();
    NativeBrowserSnapshot {
        active_session: st.active_session.clone(),
        active_tab_id,
        visible: st.place.is_some(),
        devtools: cfg!(debug_assertions),
        tabs,
        session_counts,
    }
}

fn emit_snapshot(app: &AppHandle) -> NativeBrowserSnapshot {
    let snap = snapshot_locked(&lock());
    let _ = app.emit_to("main", EVENT_STATE, snap.clone());
    #[cfg(target_os = "macos")]
    crate::browser_extensions::tabs_changed(app);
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

/// What a new page is made from.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum Made {
    /// Nothing special.
    Plain,
    /// The same tab gets a new page, because extensions can be given to a page only when it is made.
    Again(String),
    /// What WebKit gives for a window that a page opens. A page made from it has its `window.opener`, and the engine
    /// itself loads the address once the page is handed over to it.
    #[cfg(target_os = "macos")]
    FromPage(mac::WindowConfig),
    /// A page of the extension with this id.
    #[cfg(target_os = "macos")]
    OfExtension(String, mac::WindowConfig),
}

/// Whose a new page is, and what can work on it.
struct Kind {
    by_agent: bool,
    extended: bool,
    extension: Option<String>,
}

impl Kind {
    fn of(made: &Made, new: &NewTab) -> Self {
        let before = |id: Option<&str>| id.and_then(|id| lock().find(id).cloned()).unwrap_or_default();
        let plain = |by_agent: bool| {
            let extended = crate::browser_extensions::supported() && (!by_agent || crate::browser_extensions::agents_have_them());
            Self { by_agent, extended, extension: None }
        };
        match made {
            // Everything in the browser of a bot is there for the bot.
            Made::Plain => plain(new.agent || new.session.starts_with("bot:")),
            Made::Again(id) => plain(before(Some(id)).by_agent),
            // WebKit makes both pages the same way, so the new one is like the one that opens it.
            #[cfg(target_os = "macos")]
            Made::FromPage(_) => {
                let opener = before(new.opener.as_deref());
                Self { by_agent: opener.by_agent, extended: opener.extended, extension: opener.extension }
            }
            #[cfg(target_os = "macos")]
            Made::OfExtension(id, _) => Self { by_agent: false, extended: true, extension: Some(id.clone()) },
        }
    }
}

fn open_tab_internal(app: &AppHandle, new: NewTab) -> Result<String, String> {
    let url = normalize_url_or_search(new.url)?;
    open_tab(app, new, url, Made::Plain)
}

fn open_tab(app: &AppHandle, new: NewTab, url: Url, made: Made) -> Result<String, String> {
    let blank = url.scheme() == "about";
    let kind = Kind::of(&made, &new);
    #[cfg(target_os = "macos")]
    let from_page = matches!(made, Made::FromPage(_));
    #[cfg(not(target_os = "macos"))]
    let from_page = false;
    let of_web = matches!(made, Made::Plain | Made::Again(_));
    // Extensions do not work on a page that was there before them, so the first page waits.
    let held = of_web && !blank && kind.extended && crate::browser_extensions::starting(app);
    let session = sanitize_session_id(Some(new.session));
    let window = app
        .get_window("main")
        .ok_or_else(|| tr!("Brak głównego okna Desk.", "The Desk window is closed.").to_string())?;

    let (tab_id, label) = {
        let mut st = lock();
        let n = st.next_id;
        st.next_id = st.next_id.saturating_add(1);
        let label = format!("desk-browser-tab-{n}");
        let tab_id = if let Made::Again(id) = &made { id.clone() } else { format!("t{n}") };
        let record = TabRecord {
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
            by_agent: kind.by_agent,
            extended: kind.extended,
            extension: kind.extension.clone(),
            held,
            ..Default::default()
        };
        match st.find_mut(&tab_id) {
            // The tab stays where it is, and an agent goes on working in it.
            Some(tab) => {
                *tab = TabRecord { title: tab.title.clone(), page: tab.page, awake_until: tab.awake_until, awake_task: tab.awake_task, ..record };
            }
            None => st.tabs.push(record),
        }
        let keep_owner = new.agent
            && st
                .on_screen()
                .is_some_and(|t| t.session_id == session && t.awake_until.is_none());
        if (new.activate && !keep_owner) || !st.active_tab_by_session.contains_key(&session) {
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

    let store_id = store_id_for_session(&session);
    mark_store_touched(store_id);

    let later = held.then(|| url.clone());
    let first = if from_page || held { Url::parse("about:blank").map_err(|e| e.to_string())? } else { url };
    let extended = kind.extended;
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(first))
        // Never activate the app or steal focus on creation (wry defaults to focused: true).
        // Explicit user opens/activations focus the tab below via `focus_tab`.
        .focused(false)
        .data_store_identifier(store_id)
        .zoom_hotkeys_enabled(true)
        // Tauri keeps dropped files for the app by default, and the page never hears of them.
        .disable_drag_drop_handler()
        // Frames ask here too (ads, consent windows), so the address of the tab is not taken from it.
        .on_navigation(move |u| {
            // WebKit itself says which pages of an extension a site may show in a frame.
            if is_allowed_in_webview(u) || (extended && u.scheme() == crate::browser_extensions::SCHEME) {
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
                    if matches!(payload.url().scheme(), "http" | "https" | crate::browser_extensions::SCHEME) {
                        tab.url = payload.url().to_string();
                        if started {
                            tab.title = title_from_url(payload.url());
                        }
                    }
                }
            }
            if started {
                watch_load(&app_load, &tab_id_load);
            } else {
                #[cfg(target_os = "macos")]
                mac::promote_session_cookies_async(&app_load, store_id);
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
        let config = match made {
            Made::FromPage(config) | Made::OfExtension(_, config) => Some(config),
            _ if extended => crate::browser_extensions::configuration(app, store_id),
            _ => None,
        };
        if let Some(config) = config {
            builder = builder.with_webview_configuration(config.into_inner());
        }
    }

    // On a Mac `mac::watch_windows` answers instead.
    #[cfg(not(target_os = "macos"))]
    {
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

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        let dir = data_dir_for_session(&crate::env::support_dir(), &session);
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
    #[cfg(target_os = "linux")]
    crate::linux_webview::attach_child(&window, &child);
    #[cfg(target_os = "macos")]
    {
        mac::watch_windows(app, &child, &tab_id);
        if extended {
            crate::browser_extensions::opened(app, &child, &tab_id);
        }
    }

    apply_places(app);
    if let Some(url) = later {
        load_later(app, &tab_id, url);
    } else if !blank {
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

/// Opens `url` in a tab that is `held`, once the extensions run. Late ones do not keep the page away.
fn load_later(app: &AppHandle, tab_id: &str, url: Url) {
    let (app, id) = (app.clone(), tab_id.to_string());
    std::thread::spawn(move || {
        crate::browser_extensions::wait_for_start(Duration::from_secs(5));
        let label = {
            let mut st = lock();
            // The person may have typed another address meanwhile.
            let Some(tab) = st.find_mut(&id).filter(|t| t.held) else { return };
            tab.held = false;
            tab.label.clone()
        };
        // Tauri loads nothing for "about:blank", so this is the first page of the tab and "back" leads nowhere.
        if let Some(view) = app.get_webview(&label) {
            let _ = view.navigate(url);
            watch_load(&app, &id);
        }
    });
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
        tab.held = false;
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
#[cfg(not(target_os = "macos"))]
pub(crate) fn add_cookies(app: &AppHandle, tab_id: &str, cookies: Vec<tauri::webview::Cookie<'static>>) -> Result<(), String> {
    let label = lock().find(tab_id).map(|t| t.label.clone()).ok_or_else(no_tab)?;
    let view = app.get_webview(&label).ok_or_else(no_tab)?;
    cookies.into_iter().try_for_each(|cookie| view.set_cookie(cookie)).map_err(|e| e.to_string())
}

/// Puts cookies into a session, also one without an open page. `fresh`: first goes everything that the sites of
/// this session saved. Returns how many cookies macOS accepted. Not on the main thread.
pub fn fill_session(app: &AppHandle, session: &str, fresh: bool, cookies: Vec<tauri::webview::Cookie<'static>>) -> Result<usize, String> {
    #[cfg(target_os = "macos")]
    {
        let store_id = store_id_for_session(session);
        mark_store_touched(store_id);
        mac::fill(app, store_id, fresh, cookies)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, session, fresh, cookies);
        Err(tr!("Profile przeglądarek działają na razie tylko na Macu.", "Browser profiles work only on a Mac for now.").into())
    }
}

/// Persists session-only cookies (without Expires / Max-Age) for all active browser stores before exit.
/// Must be called on the main thread (e.g. from `RunEvent::Exit`).
pub fn persist_session_cookies_on_exit() {
    #[cfg(target_os = "macos")]
    {
        let stores: Vec<[u8; 16]> = TOUCHED_STORES
            .get_or_init(|| Mutex::new(HashSet::new()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .copied()
            .collect();
        mac::persist_session_cookies_on_exit(&stores);
    }
}

/// Loads the open pages sharing `session`'s cookie store again, for example after its sign-ins changed.
pub fn reload_session(app: &AppHandle, session: &str) {
    let target_store = storage_session(session);
    let open: Vec<_> = lock()
        .tabs
        .iter()
        .filter(|t| storage_session(&t.session_id) == target_store && t.url.starts_with("http"))
        .map(|t| (t.id.clone(), t.url.clone()))
        .collect();
    for (id, url) in open {
        let _ = go(app, &id, &url);
    }
    emit_snapshot(app);
}

// ── For the extensions (browser_extensions.rs) ──────────────────────────────

/// The pages with extensions, and the one of them that the person looks at.
#[cfg(target_os = "macos")]
pub(crate) fn extended_tabs() -> (Vec<Tab>, Option<String>) {
    let st = lock();
    let current = st.active(&st.active_session).filter(|t| t.extended).map(|t| t.id.clone());
    (st.tabs.iter().filter(|t| t.extended).map(|t| st.tab(t)).collect(), current)
}

/// The extension that a page belongs to.
#[cfg(target_os = "macos")]
pub(crate) fn extension_of(tab_id: &str) -> Option<String> {
    lock().find(tab_id)?.extension.clone()
}

/// Pages that agents opened get extensions, or lose them. Such a page loads again, because WebKit decides this
/// only when a page is made.
pub(crate) fn extend_agent_tabs(app: &AppHandle, on: bool) {
    let other: Vec<TabRecord> = lock().tabs.iter().filter(|t| t.by_agent && t.extended != on && t.extension.is_none()).cloned().collect();
    for old in other {
        let Ok(url) = Url::parse(&old.url) else { continue };
        #[cfg(target_os = "macos")]
        {
            mac::cancel_open_panels(app, &old.id);
            crate::browser_extensions::closed(app, &old.id);
        }
        let new = NewTab { session: &old.session_id, url: &old.url, activate: false, foreground: false, agent: old.awake_until.is_some(), opener: old.opener.clone(), scripted: old.scripted };
        // When the new page cannot be made, the tab closes: a page with the wrong extensions must not stay.
        let _ = open_tab(app, new, url, Made::Again(old.id.clone()));
        #[cfg(target_os = "macos")]
        {
            // On its own line: the lock must be free before the main thread is asked.
            let awake = lock().find(&old.id).filter(|t| t.awake_task).map(|t| t.label.clone());
            if let Some(label) = awake {
                mac::watch_occlusion(app, &label, false);
            }
        }
        if let Some(view) = app.get_webview(&old.label) {
            let _ = view.close();
        }
        apply_places(app);
        emit_snapshot(app);
    }
}

/// An extension opens a page of the web, or with `own` one of its own. On the main thread the tab is there at once.
#[cfg(target_os = "macos")]
pub(crate) fn open_for_extension(app: &AppHandle, url: &str, own: Option<(String, WindowConfig)>, front: bool) -> Result<String, String> {
    let session = lock().active_session.clone();
    let new = NewTab { session: &session, url, activate: front, foreground: front, agent: false, opener: None, scripted: false };
    match own {
        Some((id, config)) => open_tab(app, new, Url::parse(url).map_err(|e| e.to_string())?, Made::OfExtension(id, config)),
        None => open_tab_internal(app, new),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn close_extension_tabs(app: &AppHandle, extension: &str) {
    let own: Vec<String> = lock().tabs.iter().filter(|t| t.extension.as_deref() == Some(extension)).map(|t| t.id.clone()).collect();
    own.iter().for_each(|id| close(app, id));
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
    // An extension's own page can be an open vault.
    st.tabs.iter().filter(|t| t.session_id == session && !t.hidden_from_agents()).map(|t| st.tab(t)).collect()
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

/// Make the tab the current one of its session, unless the person is reading a page of their own
/// or actively typing in another tab on screen. Never changes `active_session` or steals keyboard focus.
pub(crate) fn follow(app: &AppHandle, tab_id: &str) -> Result<bool, String> {
    let on_screen_label = lock().on_screen().filter(|t| t.id != tab_id).map(|t| t.label.clone());
    let screen_has_keys = on_screen_label.as_deref().is_some_and(|l| tab_has_keys(app, l, false));
    let moved = lock().follow(tab_id, screen_has_keys)?;
    if moved {
        apply_places(app);
        emit_snapshot(app);
    }
    Ok(moved)
}

/// Brings a tab to the front (for an extension popup or a browser replay). Not over a page the person types in.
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
    {
        mac::promote_session_cookies_async(app, store_id_for_session(&removed.session_id));
        mac::cancel_open_panels(app, tab_id);
        crate::browser_extensions::closed(app, tab_id);
    }
    if let Some(wv) = app.get_webview(&removed.label) {
        let _ = wv.close();
    }
    apply_places(app);
    emit_snapshot(app);
}

/// Closes what agents opened in this session. Returns the ids of the tabs.
pub(crate) fn close_of_agents(app: &AppHandle, session: &str) -> Vec<String> {
    let ids: Vec<String> = lock().tabs.iter().filter(|t| t.session_id == session && t.by_agent).map(|t| t.id.clone()).collect();
    ids.iter().for_each(|id| close(app, id));
    ids
}

/// A bot is gone: its tabs and everything the sites kept in its browser go too. Not on the main thread.
pub fn forget_bot(app: &AppHandle, bot: &str) -> Result<(), String> {
    let session = sanitize_session_id(Some(&format!("bot:{bot}")));
    let ids: Vec<String> = lock().tabs.iter().filter(|t| t.session_id == session).map(|t| t.id.clone()).collect();
    ids.iter().for_each(|id| close(app, id));
    #[cfg(target_os = "macos")]
    return fill_session(app, &session, true, Vec::new()).map(drop);
    #[cfg(not(target_os = "macos"))]
    match std::fs::remove_dir_all(data_dir_for_session(&crate::env::support_dir(), &session)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Run a script and return the text it evaluates to.
pub(crate) fn evaluate(app: &AppHandle, tab_id: &str, script: String, timeout: Duration) -> Result<String, String> {
    let label = lock().find(tab_id).filter(|t| t.page > 0 && !t.hidden_from_agents()).map(|t| t.label.clone()).ok_or("The page is not open yet.")?;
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
        // Not the label from before: `extend_agent_tabs` gives a tab a new page.
        #[cfg(target_os = "macos")]
        {
            let label = lock().find(&id).map(|t| t.label.clone());
            if let Some(label) = label {
                mac::watch_occlusion(&app, &label, true);
            }
        }
        apply_places(&app);
        emit_snapshot(&app);
    });
}

/// What the tab shows, as a JPEG at most `width` pixels wide.
pub(crate) fn picture(app: &AppHandle, tab_id: &str, width: f64) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    {
        let label = lock().find(tab_id).filter(|t| !t.hidden_from_agents()).map(|t| t.label.clone()).ok_or_else(no_tab)?;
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
pub(crate) use mac::WindowConfig;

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

    /// The `WKWebViewConfiguration` of a window that a page opens, or of a page with extensions.
    pub struct WindowConfig(Retained<AnyObject>);

    impl WindowConfig {
        pub fn new(config: Retained<AnyObject>) -> Self {
            Self(config)
        }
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
        let id = open_tab(app, new, url, Made::FromPage(config)).ok()?;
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
        /// The stores that `fill` wrote to, one for a store at most. Only on the main thread.
        static HELD: std::cell::RefCell<Vec<Retained<AnyObject>>> = const { std::cell::RefCell::new(Vec::new()) };
        /// The stores in the order they were emptied. What was read from one before that must not be written back.
        static EMPTIED: RefCell<Vec<[u8; 16]>> = const { RefCell::new(Vec::new()) };
    }

    /// How many times this store was emptied. Only on the main thread.
    fn times_emptied(store_id: [u8; 16]) -> usize {
        EMPTIED.with_borrow(|all| all.iter().filter(|id| **id == store_id).count())
    }

    unsafe fn store_for_id(store_id: [u8; 16]) -> Retained<AnyObject> {
        unsafe {
            let of_id: Bool = msg_send![class!(WKWebsiteDataStore), respondsToSelector: sel!(dataStoreForIdentifier:)];
            let store: Retained<AnyObject> = if of_id.as_bool() {
                msg_send![class!(WKWebsiteDataStore), dataStoreForIdentifier: &*NSUUID::from_bytes(store_id)]
            } else {
                msg_send![class!(WKWebsiteDataStore), defaultDataStore]
            };
            HELD.with_borrow_mut(|held| {
                if !held.iter().any(|one| Retained::as_ptr(one) == Retained::as_ptr(&store)) {
                    held.push(store.clone());
                }
            });
            store
        }
    }

    /// Sets `cookies` into `jar` in bounded batches on the main thread so large profiles do not flood WebKit XPC.
    unsafe fn set_cookies_batched(
        jar: Retained<AnyObject>,
        cookies: Rc<Vec<Retained<NSHTTPCookie>>>,
        offset: usize,
        go_on: Rc<dyn Fn() -> bool>,
        done_all: Rc<dyn Fn()>,
    ) {
        const BATCH: usize = 64;
        if offset >= cookies.len() || !go_on() {
            done_all();
            return;
        }
        let end = (offset + BATCH).min(cookies.len());
        let left = Rc::new(Cell::new(end - offset));
        for idx in offset..end {
            let cookie = &cookies[idx];
            let jar_next = jar.clone();
            let cookies_next = cookies.clone();
            let go_on_next = go_on.clone();
            let done_next = done_all.clone();
            let left_next = left.clone();
            let one = RcBlock::new(move || {
                let rem = left_next.get().saturating_sub(1);
                left_next.set(rem);
                if rem == 0 {
                    // SAFETY: main thread, valid jar and cookies.
                    unsafe {
                        set_cookies_batched(jar_next.clone(), cookies_next.clone(), end, go_on_next.clone(), done_next.clone());
                    }
                }
            });
            // SAFETY: WKHTTPCookieStore::setCookie:completionHandler: on the main thread.
            unsafe {
                let _: () = msg_send![&*jar, setCookie: &**cookie, completionHandler: &*one];
            }
        }
    }

    /// Copies a session-only `NSHTTPCookie` into a persistent one expiring in `SESSION_COOKIE_TTL_SECS`.
    unsafe fn persist_session_cookie(cookie: &AnyObject, expires_ts: f64) -> Option<Retained<NSHTTPCookie>> {
        unsafe {
            let session_only: Bool = msg_send![cookie, isSessionOnly];
            if !session_only.as_bool() {
                return None;
            }
            let props: Option<Retained<AnyObject>> = msg_send![cookie, properties];
            let mutable: Retained<AnyObject> = msg_send![&*props?, mutableCopy];
            let _: () = msg_send![&*mutable, removeObjectForKey: &*NSString::from_str("Discard")];
            let exp = NSDate::dateWithTimeIntervalSince1970(expires_ts);
            let _: () = msg_send![&*mutable, setObject: &*exp, forKey: &*NSString::from_str("Expires")];
            msg_send![class!(NSHTTPCookie), cookieWithProperties: &*mutable]
        }
    }

    fn future_session_expiry() -> f64 {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64());
        now + SESSION_COOKIE_TTL_SECS
    }

    /// Promotes any session-only cookies in `store_id` on the main thread, invoking `on_done` when finished.
    unsafe fn promote_store_on_main(store_id: [u8; 16], on_done: Rc<dyn Fn()>) {
        unsafe {
            let store = store_for_id(store_id);
            let jar: Retained<AnyObject> = msg_send![&*store, httpCookieStore];
            let jar_for_get = jar.clone();
            let before = times_emptied(store_id);
            let block = RcBlock::new(move |arr: *const AnyObject| {
                if arr.is_null() {
                    on_done();
                    return;
                }
                let count: usize = msg_send![arr, count];
                let expires_ts = future_session_expiry();
                let mut promoted = Vec::new();
                for i in 0..count {
                    let item: Retained<AnyObject> = msg_send![arr, objectAtIndex: i];
                    if let Some(next) = persist_session_cookie(&item, expires_ts) {
                        promoted.push(next);
                    }
                }
                if promoted.is_empty() {
                    on_done();
                } else {
                    set_cookies_batched(
                        jar_for_get.clone(),
                        Rc::new(promoted),
                        0,
                        Rc::new(move || times_emptied(store_id) == before),
                        on_done.clone(),
                    );
                }
            });
            let _: () = msg_send![&*jar, getAllCookies: &*block];
        }
    }

    /// Non-blocking promotion of session-only cookies after page load or tab close.
    pub fn promote_session_cookies_async(app: &AppHandle, store_id: [u8; 16]) {
        let _ = app.run_on_main_thread(move || {
            // SAFETY: runs on main thread.
            unsafe {
                promote_store_on_main(store_id, Rc::new(|| {}));
            }
        });
    }

    /// Main-thread synchronous flush of session-only cookies right before app exit.
    pub fn persist_session_cookies_on_exit(stores: &[[u8; 16]]) {
        if stores.is_empty() {
            return;
        }
        let pending = Rc::new(Cell::new(stores.len()));
        for &store_id in stores {
            let pending_next = pending.clone();
            // SAFETY: called on the main thread from RunEvent::Exit.
            unsafe {
                promote_store_on_main(
                    store_id,
                    Rc::new(move || pending_next.set(pending_next.get().saturating_sub(1))),
                );
            }
        }
        // Pump the main NSRunLoop briefly so WebKit's cookie callbacks finish before exit.
        let deadline = Instant::now() + Duration::from_millis(800);
        unsafe {
            let run_loop: Retained<AnyObject> = msg_send![class!(NSRunLoop), currentRunLoop];
            while pending.get() > 0 && Instant::now() < deadline {
                let until: Retained<NSDate> = msg_send![class!(NSDate), dateWithTimeIntervalSinceNow: 0.02f64];
                let _: () = msg_send![&*run_loop, runUntilDate: &*until];
            }
        }
    }

    /// See `fill_session`. Goes to the store itself, so it needs no page, and a cookie that macOS refuses is
    /// left out (the way over the page would end the whole app).
    pub fn fill(app: &AppHandle, store_id: [u8; 16], fresh: bool, cookies: Vec<Cookie<'static>>) -> Result<usize, String> {
        let (tx, rx) = mpsc::channel::<usize>();
        app.run_on_main_thread(move || {
            // SAFETY: on the main thread; documented calls of WKWebsiteDataStore and WKHTTPCookieStore. WebKit copies the blocks.
            unsafe {
                let store = store_for_id(store_id);
                let jar: Retained<AnyObject> = msg_send![&*store, httpCookieStore];
                let put = RcBlock::new(move || {
                    let native: Vec<_> = cookies.iter().filter_map(native_cookie).collect();
                    let accepted = native.len();
                    let tx_done = tx.clone();
                    set_cookies_batched(
                        jar.clone(),
                        Rc::new(native),
                        0,
                        Rc::new(|| true),
                        Rc::new(move || {
                            let _ = tx_done.send(accepted);
                        }),
                    );
                });
                if fresh {
                    EMPTIED.with_borrow_mut(|all| all.push(store_id));
                    let all: Retained<AnyObject> = msg_send![class!(WKWebsiteDataStore), allWebsiteDataTypes];
                    let start = NSDate::dateWithTimeIntervalSince1970(0.0);
                    let _: () = msg_send![&*store, removeDataOfTypes: &*all, modifiedSince: &*start, completionHandler: &*put];
                } else {
                    put.call(());
                }
            }
        })
        .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(60))
            .map_err(|_| tr!("Przeglądarka nie zapisała logowań na czas.", "The browser did not save the sign-ins in time.").into())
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

/// Select All in a frame of Desk's window that Desk's page cannot reach into, such as a mockup of an agent.
#[tauri::command]
pub fn native_select_all(app: AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.clone().run_on_main_thread(move || crate::mac_keys::select_all(&app));
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[tauri::command]
pub fn native_browser_state() -> NativeBrowserSnapshot {
    snapshot_locked(&lock())
}

#[tauri::command(async)]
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
    follow(&app, &tab_id)?;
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

#[tauri::command(async)]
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

#[tauri::command(async)]
pub fn native_browser_navigate(
    app: AppHandle,
    tab_id: String,
    url: String,
) -> Result<NativeBrowserSnapshot, String> {
    let own = lock().find(&tab_id).filter(|t| t.extension.is_some()).map(|t| t.session_id.clone());
    if let Some(session) = own {
        // The page of an extension is made for it alone: a site gets a page of its own.
        open_tab_internal(&app, NewTab { session: &session, url: &url, activate: true, foreground: true, agent: false, opener: None, scripted: false })?;
        close(&app, &tab_id);
        return Ok(emit_snapshot(&app));
    }
    go(&app, &tab_id, &url)?;
    let focus_label = {
        let st = lock();
        st.takes_keys(&tab_id, true, None, false)
            .then(|| st.find(&tab_id).map(|t| t.label.clone()))
            .flatten()
    };
    if let Some(wv) = focus_label.and_then(|label| app.get_webview(&label)) {
        focus_tab(&wv);
    }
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
    fn regular_sessions_share_the_owner_store_while_bots_and_profiles_stay_isolated() {
        let desk = store_id_for_session("desk");
        assert_eq!(store_id_for_session("session-a"), desk);
        assert_eq!(store_id_for_session("session:proj-claude-0"), desk);
        assert_eq!(store_id_for_session("session:proj-claude-1"), desk);
        assert_eq!(store_id_for_session("session:proj-lead"), desk);
        assert_eq!(store_id_for_session("session:proj-worker-1"), desk);
        assert_eq!(store_id_for_session("chat-42"), desk);
        assert_eq!(store_id_for_session(""), desk);
        assert_ne!(store_id_for_session("bot:helper"), desk);
        assert_ne!(store_id_for_session("profile:work"), desk);
        assert_ne!(store_id_for_session("bot:helper"), store_id_for_session("profile:work"));

        let support = Path::new("/tmp/desk-support");
        assert_eq!(data_dir_for_session(support, "desk"), support.join("native-browser").join("desk"));
        assert_eq!(data_dir_for_session(support, "session-a"), support.join("native-browser").join("desk"));
        assert_eq!(data_dir_for_session(support, "session:proj-claude-0"), support.join("native-browser").join("desk"));
        assert_eq!(data_dir_for_session(support, "bot:helper"), support.join("native-browser").join("bot_helper"));
        assert_eq!(data_dir_for_session(support, "profile:work"), support.join("native-browser").join("profile_work"));
    }

    #[test]
    fn long_session_ids_stay_bounded_and_distinct() {
        let base = "session:very-long-project-name-with-many-segments-for-testing-alpha";
        let a = sanitize_session_id(Some(&format!("{base}-claude-0")));
        let b = sanitize_session_id(Some(&format!("{base}-claude-1")));
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert!(a.starts_with("session:"));
        assert!(b.starts_with("session:"));
        assert_ne!(a, b);
        assert_eq!(a, sanitize_session_id(Some(&format!("{base}-claude-0"))));
        assert_eq!(store_id_for_session(&a), store_id_for_session("desk"));
        assert_eq!(store_id_for_session(&b), store_id_for_session("desk"));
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
