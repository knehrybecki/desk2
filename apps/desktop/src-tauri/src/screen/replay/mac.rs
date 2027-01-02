//! macOS backend for "Pokaż raz, Desk powtórzy":
//! - `MacHands`: real implementation of `play::Hands` using Accessibility (`quick::tree`, `ax::Node`),
//!   `input::press_key`, and `quick::risk::typed`.
//! - `read_site`: reads browser page origin ONLY from `AXDocument` / top-level `AXWebArea.AXURL`,
//!   never from page content or address bar text.
//! - `MacRecorder`: background worker receiving non-character events from `guard.rs` while recording,
//!   handling hover pre-read (disappearing window race), field flush on leave, optional button crops,
//!   and immediate stop on lock / `Esc Esc` / 10-minute idle.
use super::{
    play::Hands,
    record::{
        ClickOutcome, FieldRead, FocusInfo, HoveredControl, RawEvent, RecordDraft, RecordStatus,
        Recorder, StopReason,
    },
    sensitive::{
        is_forbidden_app, is_password_field_name, resolve_site, wipe_bytes, wipe_string,
    },
    target::{Looked, Site, Target},
};
use crate::screen::{
    ax::{self, Node},
    desktop,
    frame::{self, Rect},
    guard, input, input_target, keys, picture,
    quick::{
        apps,
        judge::{self, Kind, Value},
        risk,
        tree::{self, Held, Tree},
    },
};
use core_foundation::{
    base::TCFType, boolean::CFBoolean, string::CFString, url::CFURL,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, SyncSender},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const READ_LIMIT: Duration = Duration::from_millis(1500);
const HOVER_READ_LIMIT: Duration = Duration::from_millis(600);
/// Pointer must rest at least this long before hover pre-read queries Accessibility.
const HOVER_DWELL: Duration = Duration::from_millis(120);
/// Periodic wake interval on the recorder thread to check locks, screen lock, hover dwell, and idle timeout.
const WORKER_TICK: Duration = Duration::from_millis(120);
/// Short settle wait after a click to inspect checkbox/tab state and whether anything visibly changed.
const CLICK_SETTLE: Duration = Duration::from_millis(140);

/// Reads an accessibility URL attribute (`AXDocument` or `AXURL`), which may be `CFString` or `CFURL`.
fn url_attr(node: &Node, key: &str) -> Option<String> {
    let val = node.get(key)?;
    if let Some(s) = ax::string(&val) {
        return Some(s);
    }
    val.downcast::<CFURL>()
        .map(|u| u.get_string().to_string())
        .filter(|s| !s.trim().is_empty())
}

/// Reads the page origin of the front window directly from browser Accessibility metadata
/// (`AXWindow.AXDocument` and top-level `AXWebArea.AXURL`), NEVER from page text or address bars.
pub(crate) fn read_site(bundle_id: &str, tree: &Tree) -> Site {
    let front_win = judge::front_window(&tree.view);
    let mut win_indices = Vec::with_capacity(2);
    if front_win < tree.windows.len() {
        win_indices.push(front_win);
        if tree.view.windows.get(front_win).is_some_and(|w| w.modal)
            && let Some(main_win) = tree.view.windows.iter().position(|w| !w.modal)
            && main_win != front_win
        {
            win_indices.push(main_win);
        }
    }
    let mut doc_urls = Vec::new();
    for &w in &win_indices {
        if let Some(win) = tree.windows.get(w)
            && let Some(url) = url_attr(&win.0, "AXDocument")
        {
            doc_urls.push(url);
        }
    }
    let mut web_urls = Vec::new();
    for (i, thing) in tree.view.things.iter().enumerate() {
        if thing.role == "AXWebArea"
            && win_indices.contains(&thing.window)
            && thing.parent.is_none_or(|p| !tree.view.things[p].web)
            && let Some(node) = tree.nodes.get(i)
            && let Some(url) = url_attr(&node.0, "AXURL")
        {
            web_urls.push(url);
        }
    }
    let has_web = tree.view.things.iter().any(|t| t.web || t.role == "AXWebArea");
    resolve_site(apps::is_browser(bundle_id), tree.view.complete, has_web, &doc_urls, &web_urls)
}

/// Real macOS `Hands` driving `replay::play::Play`.
pub(crate) struct MacHands<'a> {
    started: Instant,
    check: &'a dyn Fn() -> Result<(), String>,
    last_tree: Option<(String, i32, Tree)>,
    /// Pointer position when playback began or last checked, for human mouse-takeover detection.
    last_pointer: Option<(f64, f64)>,
}

impl<'a> MacHands<'a> {
    pub(crate) fn new(check: &'a dyn Fn() -> Result<(), String>) -> Self {
        Self {
            started: Instant::now(),
            check,
            last_tree: None,
            last_pointer: input::pointer().ok(),
        }
    }

    fn verify_pointer_still(&mut self) -> Result<(), String> {
        let Ok(now) = input::pointer() else {
            return Ok(());
        };
        if let Some(prev) = self.last_pointer
            && frame::moved_away(prev, now)
        {
            return Err(
                tr!(
                    "Mysz się poruszyła, więc powtórka została zatrzymana.",
                    "The mouse moved, so the replay stopped."
                )
                .into(),
            );
        }
        self.last_pointer = Some(now);
        Ok(())
    }

    fn matching_node(&self, on: &Looked, i: usize) -> Result<(i32, &Tree, &Node), String> {
        let (app, pid, tree) = self
            .last_tree
            .as_ref()
            .filter(|(app, _, _)| app == &on.app)
            .ok_or_else(|| "Ekran się zmienił. Nic nie wykonano.".to_string())?;
        let _ = app;
        let expected_key = on.view.things.get(i).map(|t| t.key);
        let actual_key = tree.view.things.get(i).map(|t| t.key);
        if expected_key.is_none() || expected_key != actual_key {
            return Err("Element zmienił się przed wykonaniem kroku.".into());
        }
        let front = apps::front().filter(|f| f.pid == *pid && f.id == on.app).ok_or_else(|| {
            "Zmieniła się aktywna aplikacja. Nic nie wykonano.".to_string()
        })?;
        if is_forbidden_app(&front.id, &front.name) {
            return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
        }
        let node = tree
            .nodes
            .get(i)
            .map(|h| &h.0)
            .ok_or_else(|| "Brak elementu dostępności.".to_string())?;
        Ok((*pid, tree, node))
    }
}

impl Hands for MacHands<'_> {
    fn now(&self) -> Duration {
        self.started.elapsed()
    }

    fn wait(&mut self, time: Duration) {
        std::thread::sleep(time);
    }

    fn read(&mut self) -> Result<Option<Looked>, String> {
        input::require_access()?;
        self.verify_pointer_still()?;
        let Some(front) = apps::front() else {
            self.last_tree = None;
            return Ok(None);
        };
        if input_target::allowed_owner(std::process::id() as i32, front.pid, Some(&front.id)).is_err()
            || is_forbidden_app(&front.id, &front.name)
        {
            self.last_tree = None;
            return Ok(None);
        }
        let Some(app_node) = Node::application(front.pid).map(|n| n.answer_within(0.5)) else {
            self.last_tree = None;
            return Ok(None);
        };
        let tree = tree::read(&app_node, READ_LIMIT);
        let site = read_site(&front.id, &tree);
        // Guard against app switch during the accessibility read.
        if !apps::front().is_some_and(|now| now.pid == front.pid && now.id == front.id) {
            self.last_tree = None;
            return Ok(None);
        }
        let looked = Looked { app: front.id.clone(), site, view: tree.view.clone() };
        self.last_tree = Some((front.id, front.pid, tree));
        Ok(Some(looked))
    }

    fn open(&mut self, app: &str) -> Result<(), String> {
        if is_forbidden_app(app, app) {
            return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
        }
        self.verify_pointer_still()?;
        let ok = if app.contains('.') {
            crate::background::command("/usr/bin/open")
                .args(["-b", app])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        } else {
            false
        };
        if ok {
            return Ok(());
        }
        if let Some(path) = apps::find(app)
            && apps::open(&path)
        {
            return Ok(());
        }
        Err(format!("Nie udało się otworzyć aplikacji „{app}”."))
    }

    fn press(&mut self, on: &Looked, i: usize) -> Result<(), String> {
        self.verify_pointer_still()?;
        let (_pid, tree, node) = self.matching_node(on, i)?;
        let thing = &tree.view.things[i];
        if thing.secure || node.secret() {
            return Err(input::password_refusal());
        }
        let node = node.clone().answer_within(0.8);
        let done = if judge::is_field(thing) {
            node.set("AXFocused", CFBoolean::true_value().as_CFType())
        } else {
            node.press()
        };
        if !done {
            return Err("Nie udało się nacisnąć elementu przez dostępność.".into());
        }
        Ok(())
    }

    fn holds(&mut self, on: &Looked, i: usize, text: &str) -> bool {
        let Ok((_pid, tree, node)) = self.matching_node(on, i) else {
            return false;
        };
        if tree.view.things[i].secure || node.secret() {
            return false;
        }
        tree.text(i) == Some(text)
    }

    fn write(&mut self, on: &Looked, i: usize, text: &str) -> Result<(), String> {
        self.verify_pointer_still()?;
        let (pid, tree, node) = self.matching_node(on, i)?;
        let thing = &tree.view.things[i];
        if !judge::is_field(thing) || thing.secure || node.secret() || is_password_field_name(&thing.names) {
            return Err(input::password_refusal());
        }
        input::refuse_password(pid)?;
        let node = node.clone().answer_within(0.6);
        let before_utf16 = tree.text(i).map_or(0, |t| t.encode_utf16().count());
        let _ = node.set("AXFocused", CFBoolean::true_value().as_CFType());
        input::refuse_password(pid)?;
        if node.set("AXValue", CFString::new(text).as_CFType()) {
            return Ok(());
        }
        if node.select((0, before_utf16)) && node.set("AXSelectedText", CFString::new(text).as_CFType()) {
            return Ok(());
        }
        Err("Aplikacja nie pozwoliła wpisać tekstu do pola przez dostępność.".into())
    }

    fn keys(&mut self, combo: &str) -> Result<(), String> {
        self.verify_pointer_still()?;
        let front = apps::front().ok_or("Brak aktywnej aplikacji.")?;
        if is_forbidden_app(&front.id, &front.name) {
            return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
        }
        input::press_key(combo, self.check)
    }

    fn key_risk(&mut self, combo: &str) -> Result<Option<(Kind, String)>, String> {
        let front = apps::front().ok_or("Brak aktywnej aplikacji.")?;
        if is_forbidden_app(&front.id, &front.name) {
            return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
        }
        match risk::typed(front.pid, &front.id, &risk::Act::Key { key: combo.into() })? {
            Some(risk::Assessment::Risk(r)) => Ok(Some((r.kind, r.label))),
            _ => Ok(None),
        }
    }
}

// ---------------------------------------------------------------------------
// macOS live recording controller & background worker
// ---------------------------------------------------------------------------

enum ControlMsg {
    Event(RawEvent),
    Finish { cancel: bool, reply: mpsc::Sender<RecordDraft> },
    StopReason(StopReason),
}

struct ActiveSession {
    tx: SyncSender<ControlMsg>,
    stopping: Arc<AtomicBool>,
}

static SESSION: Mutex<Option<ActiveSession>> = Mutex::new(None);
/// Shared snapshot for `replay_record_state` and saving button thumbnails once recording finishes.
static LAST_STATUS: Mutex<Option<RecordStatus>> = Mutex::new(None);
static PENDING_IMAGES: std::sync::LazyLock<Mutex<HashMap<usize, Vec<u8>>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

/// Called from `guard.rs` macOS global monitor callback — non-blocking, NEVER reads characters!
pub(crate) fn push_raw_event(event: RawEvent) {
    let tx = SESSION
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .filter(|s| !s.stopping.load(Ordering::Relaxed))
        .map(|s| s.tx.clone());
    if let Some(tx) = tx {
        let _ = tx.try_send(ControlMsg::Event(event));
    }
}

pub(crate) fn start_recording(app: &AppHandle) -> Result<RecordStatus, String> {
    let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
    input::require_access()?;
    if !guard::input_monitoring_available() {
        return Err(
            tr!(
                "Włącz Monitorowanie wprowadzania dla Desk w ustawieniach prywatności macOS.",
                "Enable Input Monitoring for Desk in macOS Privacy & Security."
            )
            .into(),
        );
    }
    {
        let slot = SESSION.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return Err(tr!("Nagrywanie już trwa.", "Recording is already running.").into());
        }
    }
    clear_pending_images();
    guard::set_recording(app, true)?;

    let (tx, rx) = mpsc::sync_channel::<ControlMsg>(128);
    let stopping = Arc::new(AtomicBool::new(false));
    {
        let mut slot = SESSION.lock().unwrap_or_else(|e| e.into_inner());
        *slot = Some(ActiveSession { tx, stopping: stopping.clone() });
    }
    let initial = RecordStatus {
        active: true,
        step_count: 0,
        steps: Vec::new(),
        last_notice: None,
        stopped_reason: None,
    };
    *LAST_STATUS.lock().unwrap_or_else(|e| e.into_inner()) = Some(initial.clone());
    emit_status(app, &initial);

    let handle = app.clone();
    std::thread::Builder::new()
        .name("desk-replay-rec".into())
        .spawn(move || run_worker(handle, epoch, rx, stopping))
        .map_err(|e| {
            let _ = guard::set_recording(app, false);
            *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
            e.to_string()
        })?;

    Ok(initial)
}

pub(crate) fn stop_recording(app: &AppHandle, cancel: bool) -> Result<RecordDraft, String> {
    let session = SESSION.lock().unwrap_or_else(|e| e.into_inner()).take();
    let _ = guard::set_recording(app, false);
    let Some(session) = session else {
        if cancel {
            clear_pending_images();
        }
        return Ok(RecordDraft {
            steps: Vec::new(),
            stopped_reason: Some(if cancel { StopReason::Cancelled } else { StopReason::Finished }),
            last_notice: None,
        });
    };
    session.stopping.store(true, Ordering::SeqCst);
    let (reply_tx, reply_rx) = mpsc::channel();
    let _ = session.tx.send(ControlMsg::Finish { cancel, reply: reply_tx });
    let draft = reply_rx.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| RecordDraft {
        steps: Vec::new(),
        stopped_reason: Some(if cancel { StopReason::Cancelled } else { StopReason::Finished }),
        last_notice: None,
    });
    Ok(draft)
}

pub(crate) fn stop_recording_with_reason(app: &AppHandle, reason: StopReason) {
    let session = SESSION.lock().unwrap_or_else(|e| e.into_inner()).take();
    let _ = guard::set_recording(app, false);
    if matches!(reason, StopReason::Cancelled | StopReason::DeskLocked | StopReason::ScreenLocked) {
        clear_pending_images();
    }
    if let Some(session) = session {
        session.stopping.store(true, Ordering::SeqCst);
        let _ = session.tx.try_send(ControlMsg::StopReason(reason));
    }
}

pub(crate) fn current_status() -> RecordStatus {
    LAST_STATUS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or(RecordStatus {
            active: false,
            step_count: 0,
            steps: Vec::new(),
            last_notice: None,
            stopped_reason: None,
        })
}

pub(crate) fn take_pending_images() -> HashMap<usize, Vec<u8>> {
    std::mem::take(&mut *PENDING_IMAGES.lock().unwrap_or_else(|e| e.into_inner()))
}

pub(crate) fn clear_pending_images() {
    let mut map = PENDING_IMAGES.lock().unwrap_or_else(|e| e.into_inner());
    for (_, mut png) in map.drain() {
        wipe_bytes(&mut png);
    }
}

fn emit_status(app: &AppHandle, status: &RecordStatus) {
    *LAST_STATUS.lock().unwrap_or_else(|e| e.into_inner()) = Some(status.clone());
    crate::freefall::emit_ui(app, "replay://state", status.clone());
}

struct ActiveFieldHandle {
    pid: i32,
    bundle: String,
    node: Held,
}

struct PendingClick {
    at: (f64, f64),
    app: String,
    app_name: String,
    pid: i32,
    pre: Option<ResolvedPoint>,
    before_view: Option<judge::View>,
    before_index: Option<usize>,
    rect: Option<Rect>,
}

struct ResolvedPoint {
    target: Option<Target>,
    is_field: bool,
    secret: bool,
    had_text: bool,
    initial_field: Option<(u64, usize)>,
    rect: Rect,
    node: Option<Held>,
    reason: Option<String>,
}

fn is_interactive_role(thing: &judge::Thing) -> bool {
    judge::is_field(thing)
        || judge::is_tab(thing)
        || matches!(
            thing.role.as_str(),
            "AXButton"
                | "AXLink"
                | "AXMenuItem"
                | "AXMenuButton"
                | "AXPopUpButton"
                | "AXCheckBox"
                | "AXRadioButton"
                | "AXSwitch"
                | "AXDisclosureTriangle"
                | "AXRow"
        )
}

fn point_in_desk_or_bar(app: &AppHandle, (x, y): (f64, f64)) -> bool {
    let Ok(win) = crate::screen::hit(app, (x, y)) else {
        return true;
    };
    if win <= 0 || crate::freefall::is_bar(win) {
        return true;
    }
    let Ok(windows) = desktop::windows() else {
        return true;
    };
    let own_pid = std::process::id() as i32;
    windows.iter().any(|w| w.number == win && w.pid == own_pid)
}

fn inspect_point(
    pid: i32,
    bundle: &str,
    (x, y): (f64, f64),
    limit: Duration,
) -> Option<(Tree, Site, Option<usize>, ResolvedPoint)> {
    let ax_app = Node::application(pid)?.answer_within(0.4);
    let mut hit_keys = Vec::with_capacity(10);
    let mut next = ax_app.at(x, y);
    for _ in 0..10 {
        let Some(node) = next.take() else { break };
        let node = node.answer_within(0.15);
        hit_keys.push(node.key());
        let role = node.text("AXRole");
        if matches!(role.as_str(), "AXWindow" | "AXApplication") {
            break;
        }
        next = node.node("AXParent");
    }
    let tree = tree::read(&ax_app, limit);
    let site = read_site(bundle, &tree);
    let idx = hit_keys.iter().find_map(|k| {
        tree.view
            .things
            .iter()
            .position(|t| t.key == *k && is_interactive_role(t))
    });
    let Some(idx) = idx else {
        return Some((
            tree,
            site,
            None,
            ResolvedPoint {
                target: None,
                is_field: false,
                secret: false,
                had_text: false,
                initial_field: None,
                rect: Rect { x, y, w: 0., h: 0. },
                node: None,
                reason: Some(tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()),
            },
        ));
    };
    let thing = &tree.view.things[idx];
    let is_field = judge::is_field(thing);
    let node_ref = &tree.nodes[idx].0;
    let node_secret = node_ref.secret();
    let sec_in = input::secure_input(pid);
    let focus_kind = if node_secret || thing.secure {
        keys::Focus::Secret
    } else if is_field {
        keys::Focus::Field
    } else {
        keys::Focus::Unknown
    };
    let is_secret = thing.secure
        || node_secret
        || (is_field && keys::password_field(focus_kind, sec_in))
        || (is_field && is_password_field_name(&thing.names));

    let looked = Looked { app: bundle.to_string(), site: site.clone(), view: tree.view.clone() };
    let target = if is_secret {
        Target::of_secret(&looked, idx)
    } else {
        Target::of(&looked, idx)
    };
    let reason = if target.is_none() {
        Some(if (thing.web || tree.view.windows[thing.window].modal) && !site.known() {
            tr!("Nie wiadomo, jaka to strona — pokaż cel jeszcze raz.", "Unknown page — show target again.").into()
        } else if thing.names.is_empty() {
            tr!("Ten przycisk nie ma nazwy — nie powtórzę go bez wskazania.", "This button has no name — cannot repeat without a target.").into()
        } else {
            tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()
        })
    } else {
        None
    };
    let (had_text, initial_field) = if is_field && !is_secret {
        match thing.value {
            Value::Field { hash, len } => (len > 0, Some((hash, len))),
            _ => (false, None),
        }
    } else {
        (false, None)
    };
    let rect = thing.rect;
    let held = is_field.then(|| Held(node_ref.clone()));
    Some((
        tree,
        site,
        Some(idx),
        ResolvedPoint {
            target,
            is_field,
            secret: is_secret,
            had_text,
            initial_field,
            rect,
            node: held,
            reason,
        },
    ))
}

fn inspect_focused_field(pid: i32, bundle: &str, app_name: &str) -> Option<(FocusInfo, Option<ActiveFieldHandle>)> {
    if is_forbidden_app(bundle, app_name) {
        return None;
    }
    let ax_app = Node::application(pid)?.answer_within(0.4);
    let focused = ax_app.node("AXFocusedUIElement")?.answer_within(0.25);
    let role = focused.text("AXRole");
    let is_field = matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField")
        || role == "AXSecureTextField";
    let node_secret = focused.secret();
    let sec_in = input::secure_input(pid);
    let focus_kind = if node_secret {
        keys::Focus::Secret
    } else if is_field {
        keys::Focus::Field
    } else {
        keys::Focus::Unknown
    };
    let tree = tree::read(&ax_app, HOVER_READ_LIMIT);
    let site = read_site(bundle, &tree);
    let idx = tree.view.focused.or_else(|| {
        let key = focused.key();
        tree.view.things.iter().position(|t| t.key == key)
    });
    let name_secret = idx
        .and_then(|i| tree.view.things.get(i))
        .is_some_and(|t| t.secure || is_password_field_name(&t.names));
    let is_secret = node_secret || name_secret || keys::password_field(focus_kind, sec_in);

    let looked = Looked { app: bundle.to_string(), site, view: tree.view.clone() };
    let target = idx.and_then(|i| {
        if is_secret {
            Target::of_secret(&looked, i)
        } else {
            Target::of(&looked, i)
        }
    });
    let (had_text, initial_field) = if is_field && !is_secret {
        match idx.and_then(|i| tree.view.things.get(i)).map(|t| &t.value) {
            Some(Value::Field { hash, len }) => (*len > 0, Some((*hash, *len))),
            _ => (false, None),
        }
    } else {
        (false, None)
    };
    let handle = (is_field && !is_secret).then(|| ActiveFieldHandle {
        pid,
        bundle: bundle.to_string(),
        node: Held(focused),
    });
    Some((
        FocusInfo {
            app: bundle.to_string(),
            app_name: app_name.to_string(),
            target,
            is_field,
            secret: is_secret,
            had_text,
            initial_field,
        },
        handle,
    ))
}

/// Reads the field's text ONLY when leaving a non-secret field; Rules 2-4 fail closed to `FieldRead::Secret`.
fn read_leaving_field(handle: Option<ActiveFieldHandle>, already_secret: bool) -> Option<FieldRead> {
    if already_secret {
        return Some(FieldRead::Secret);
    }
    let handle = handle?;
    if is_forbidden_app(&handle.bundle, "") {
        return Some(FieldRead::Secret);
    }
    if handle.node.0.secret() {
        return Some(FieldRead::Secret);
    }
    if input::secure_input(handle.pid) == keys::SecureInput::Here {
        return Some(FieldRead::Secret);
    }
    // Rule 3: no answer / error -> FieldRead::Secret (never empty!).
    match tree::field_text(&handle.node.0) {
        Some(text) => Some(FieldRead::Text(text)),
        None => Some(FieldRead::Secret),
    }
}

/// Rule 7: optional cropped PNG ONLY for a non-field, non-secret button when Screen Recording is allowed.
fn capture_button_crop(rect: Rect, pid: i32) -> Option<Vec<u8>> {
    if rect.w < 4. || rect.h < 4. || !objc2_core_graphics::CGPreflightScreenCaptureAccess() {
        return None;
    }
    if input::secure_input(pid) != keys::SecureInput::Off {
        return None;
    }
    let pad = 12.0;
    let padded = Rect {
        x: rect.x - pad,
        y: rect.y - pad,
        w: rect.w + pad * 2.0,
        h: rect.h + pad * 2.0,
    };
    let displays = desktop::displays();
    let cx = rect.x + rect.w / 2.0;
    let cy = rect.y + rect.h / 2.0;
    let display = displays.iter().find(|d| {
        cx >= d.bounds.x && cx < d.bounds.x + d.bounds.w && cy >= d.bounds.y && cy < d.bounds.y + d.bounds.h
    })?;
    let x1 = padded.x.max(display.bounds.x);
    let y1 = padded.y.max(display.bounds.y);
    let x2 = (padded.x + padded.w).min(display.bounds.x + display.bounds.w);
    let y2 = (padded.y + padded.h).min(display.bounds.y + display.bounds.h);
    let crop = Rect { x: x1, y: y1, w: (x2 - x1).max(0.0), h: (y2 - y1).max(0.0) };
    if crop.w < 4. || crop.h < 4. {
        return None;
    }
    let secret_before = desktop::secret_windows().ok()?;
    let own = crate::freefall::own_windows();
    let hidden = [own, secret_before.clone()].concat();
    let size = frame::picture_size(crop, display.pixels_per_point, 320.0);
    let png = picture::take(display, crop, size, &hidden)?;
    // Verify no password manager appeared during capture.
    if desktop::secret_windows().ok().is_none_or(|now| now.iter().any(|id| !secret_before.contains(id))) {
        let mut png = png;
        wipe_bytes(&mut png);
        return None;
    }
    Some(png)
}

fn flush_active_field(
    rec: &mut Recorder,
    active_node: &mut Option<ActiveFieldHandle>,
    now: Duration,
) {
    if !rec.has_active_field() {
        *active_node = None;
        return;
    }
    let read = read_leaving_field(active_node.take(), rec.active_field_is_secret());
    rec.flush_field(read, now);
}

fn run_worker(
    app: AppHandle,
    epoch: u64,
    rx: mpsc::Receiver<ControlMsg>,
    stopping: Arc<AtomicBool>,
) {
    let started = Instant::now();
    let mut rec = Recorder::new();
    rec.start(Duration::ZERO);
    let mut active_node: Option<ActiveFieldHandle> = None;
    let mut pending_click: Option<PendingClick> = None;
    let mut last_pointer: Option<(f64, f64, Instant, bool)> = None; // x, y, moved_at, hovered_read

    let finish_with = |rec: &mut Recorder,
                       active_node: &mut Option<ActiveFieldHandle>,
                       reason: StopReason,
                       started: Instant|
     -> RecordDraft {
        let now = started.elapsed();
        if matches!(reason, StopReason::Finished | StopReason::Escape | StopReason::IdleTimeout) {
            flush_active_field(rec, active_node, now);
        } else {
            *active_node = None;
        }
        let draft = rec.stop(reason);
        if matches!(reason, StopReason::Finished | StopReason::Escape | StopReason::IdleTimeout) {
            *PENDING_IMAGES.lock().unwrap_or_else(|e| e.into_inner()) = rec.take_images();
        } else {
            clear_pending_images();
        }
        let status = rec.status();
        // Wipe all in-memory step texts and working buffers from the recorder immediately.
        rec.clear_and_wipe();
        emit_status(&app, &status);
        let _ = guard::set_recording(&app, false);
        *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
        stopping.store(true, Ordering::SeqCst);
        draft
    };

    loop {
        match rx.recv_timeout(WORKER_TICK) {
            Ok(ControlMsg::Finish { cancel, reply }) => {
                let reason = if cancel { StopReason::Cancelled } else { StopReason::Finished };
                let draft = finish_with(&mut rec, &mut active_node, reason, started);
                let _ = reply.send(draft);
                return;
            }
            Ok(ControlMsg::StopReason(reason)) => {
                let _ = finish_with(&mut rec, &mut active_node, reason, started);
                return;
            }
            Ok(ControlMsg::Event(event)) => {
                if app.state::<crate::lock::Lock>().still_unlocked(epoch).is_err() {
                    let _ = finish_with(&mut rec, &mut active_node, StopReason::DeskLocked, started);
                    return;
                }
                if crate::screen::computer_locked() {
                    let _ = finish_with(&mut rec, &mut active_node, StopReason::ScreenLocked, started);
                    return;
                }
                let now = started.elapsed();
                match event {
                    RawEvent::PointerMoved { x, y } => {
                        last_pointer = Some((x, y, Instant::now(), false));
                    }
                    RawEvent::MouseDown { x, y } => {
                        if point_in_desk_or_bar(&app, (x, y)) {
                            pending_click = None;
                            continue;
                        }
                        let Some(front) = apps::front() else { continue };
                        if input_target::allowed_owner(std::process::id() as i32, front.pid, Some(&front.id)).is_err()
                            || is_forbidden_app(&front.id, &front.name)
                        {
                            // Leaving an allowed app for a forbidden one: flush the allowed field safely first.
                            flush_active_field(&mut rec, &mut active_node, now);
                            pending_click = None;
                            continue;
                        }
                        // Clicking elsewhere flushes any active field before the click takes effect.
                        flush_active_field(&mut rec, &mut active_node, now);
                        rec.on_mouse_down(x, y);

                        // Prefer the fresh hover pre-read (solves disappearing dialog race!), else read now.
                        let (pre, before_view, before_index, rect) =
                            if let Some(h) = rec.match_hover(&front.id, x, y, now) {
                                let before = Node::application(front.pid)
                                    .map(|n| tree::read(&n.answer_within(0.3), HOVER_READ_LIMIT).view);
                                (
                                    Some(ResolvedPoint {
                                        target: h.target,
                                        is_field: h.is_field,
                                        secret: h.secret,
                                        had_text: h.had_text,
                                        initial_field: h.initial_field,
                                        rect: h.rect,
                                        node: None,
                                        reason: None,
                                    }),
                                    before,
                                    None,
                                    Some(h.rect),
                                )
                            } else if let Some((tree, _site, idx, rp)) =
                                inspect_point(front.pid, &front.id, (x, y), HOVER_READ_LIMIT)
                            {
                                let r = rp.rect;
                                (Some(rp), Some(tree.view), idx, Some(r))
                            } else {
                                (None, None, None, None)
                            };
                        pending_click = Some(PendingClick {
                            at: (x, y),
                            app: front.id,
                            app_name: front.name,
                            pid: front.pid,
                            pre,
                            before_view,
                            before_index,
                            rect,
                        });
                    }
                    RawEvent::MouseDragged { x, y } => {
                        rec.on_mouse_dragged(x, y);
                    }
                    RawEvent::MouseUp { x, y } => {
                        let dragged = rec.finish_drag_check(x, y);
                        let Some(click) = pending_click.take() else {
                            if dragged {
                                emit_status(&app, &rec.status());
                            }
                            continue;
                        };
                        if dragged {
                            emit_status(&app, &rec.status());
                            continue;
                        }
                        let mut pre = click.pre.unwrap_or(ResolvedPoint {
                            target: None,
                            is_field: false,
                            secret: false,
                            had_text: false,
                            initial_field: None,
                            rect: Rect { x: click.at.0, y: click.at.1, w: 0., h: 0. },
                            node: None,
                            reason: Some(tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()),
                        });
                        // If a field was clicked via hover cache, grab its live focused node after click.
                        if pre.is_field && !pre.secret && pre.node.is_none() {
                            if let Some(ax_app) = Node::application(click.pid)
                                && let Some(focused) = ax_app.answer_within(0.3).node("AXFocusedUIElement")
                            {
                                if focused.secret() {
                                    pre.secret = true;
                                } else {
                                    pre.node = Some(Held(focused));
                                }
                            }
                        }
                        let mut to = None;
                        let mut quiet = false;
                        if !pre.is_field && !pre.secret && pre.target.is_some() {
                            std::thread::sleep(CLICK_SETTLE);
                            if let Some(before) = click.before_view.as_ref()
                                && let Some(ax_app) = Node::application(click.pid)
                            {
                                let after = tree::read(&ax_app.answer_within(0.3), HOVER_READ_LIMIT).view;
                                let seen = judge::seen(before, &after, click.before_index, &HashSet::new());
                                quiet = !seen.effect && seen.dialog.is_none() && seen.problem.is_none();
                                if let Some(t) = pre.target.as_ref()
                                    && matches!(t.role.as_str(), "AXCheckBox" | "AXSwitch" | "AXRadioButton" | "AXTab")
                                    && let Some(now_thing) = after.things.iter().find(|x| {
                                        x.role == t.role && x.names.first() == t.names.first()
                                    })
                                    && let Value::State(state) = now_thing.value
                                {
                                    to = Some(state);
                                }
                            }
                        }
                        // Rule 7: button crop ONLY for non-field, non-secret buttons.
                        let button_png = if !pre.is_field && !pre.secret && pre.target.is_some() {
                            click.rect.and_then(|r| capture_button_crop(r, click.pid))
                        } else {
                            None
                        };
                        if pre.is_field {
                            active_node = pre.node.take().map(|node| ActiveFieldHandle {
                                pid: click.pid,
                                bundle: click.app.clone(),
                                node,
                            });
                        }
                        rec.on_click_resolved(
                            ClickOutcome {
                                app: click.app,
                                app_name: click.app_name,
                                target: pre.target,
                                is_field: pre.is_field,
                                secret: pre.secret,
                                had_text: pre.had_text,
                                initial_field: pre.initial_field,
                                to,
                                quiet,
                                button_png,
                                reason: pre.reason,
                            },
                            now,
                        );
                        emit_status(&app, &rec.status());
                    }
                    RawEvent::TypingActivity => {
                        let Some(front) = apps::front() else { continue };
                        if input_target::allowed_owner(std::process::id() as i32, front.pid, Some(&front.id)).is_err()
                            || is_forbidden_app(&front.id, &front.name)
                        {
                            continue;
                        }
                        if rec.has_active_field() {
                            // Still in the same field: only mark typing activity without re-reading AXValue!
                            if let Some(ref handle) = active_node
                                && (handle.node.0.secret() || input::secure_input(handle.pid) == keys::SecureInput::Here)
                            {
                                active_node = None;
                                rec.on_typing(
                                    Some(FocusInfo {
                                        app: front.id,
                                        app_name: front.name,
                                        target: None,
                                        is_field: true,
                                        secret: true,
                                        had_text: false,
                                        initial_field: None,
                                    }),
                                    now,
                                );
                                continue;
                            }
                        }
                        if let Some((focus, handle)) = inspect_focused_field(front.pid, &front.id, &front.name) {
                            if active_node.is_none() {
                                active_node = handle;
                            }
                            rec.on_typing(Some(focus), now);
                        }
                    }
                    RawEvent::KeyCombo(combo) => {
                        let Some(front) = apps::front() else { continue };
                        if input_target::allowed_owner(std::process::id() as i32, front.pid, Some(&front.id)).is_err()
                            || is_forbidden_app(&front.id, &front.name)
                        {
                            flush_active_field(&mut rec, &mut active_node, now);
                            continue;
                        }
                        let leaves_field = matches!(combo.as_str(), "tab" | "shift+tab" | "return");
                        if leaves_field || rec.has_active_field() {
                            flush_active_field(&mut rec, &mut active_node, now);
                        }
                        let target = Node::application(front.pid).and_then(|ax_app| {
                            let tree = tree::read(&ax_app.answer_within(0.4), HOVER_READ_LIMIT);
                            let site = read_site(&front.id, &tree);
                            let looked = Looked { app: front.id.clone(), site, view: tree.view };
                            Target::of_keys(&looked)
                        });
                        // Copy/paste and navigation shortcuts often produce no visible AX tree diff.
                        let quiet = matches!(combo.as_str(), "cmd+c" | "cmd+a" | "tab" | "shift+tab");
                        rec.on_key_combo(combo, &front.id, &front.name, target, quiet, now);
                        emit_status(&app, &rec.status());
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if app.state::<crate::lock::Lock>().still_unlocked(epoch).is_err() {
                    let _ = finish_with(&mut rec, &mut active_node, StopReason::DeskLocked, started);
                    return;
                }
                if crate::screen::computer_locked() {
                    let _ = finish_with(&mut rec, &mut active_node, StopReason::ScreenLocked, started);
                    return;
                }
                let now = started.elapsed();
                if let Some(reason) = rec.check_timeout(now) {
                    let _ = finish_with(&mut rec, &mut active_node, reason, started);
                    return;
                }
                // Hover pre-read when the pointer slows down over a control (disappearing window race).
                if let Some((x, y, moved_at, read_done)) = last_pointer.as_mut()
                    && !*read_done
                    && moved_at.elapsed() >= HOVER_DWELL
                {
                    *read_done = true;
                    let (hx, hy) = (*x, *y);
                    if !point_in_desk_or_bar(&app, (hx, hy))
                        && let Some(front) = apps::front()
                        && input_target::allowed_owner(std::process::id() as i32, front.pid, Some(&front.id)).is_ok()
                        && !is_forbidden_app(&front.id, &front.name)
                        && let Some((_tree, _site, _idx, rp)) =
                            inspect_point(front.pid, &front.id, (hx, hy), HOVER_READ_LIMIT)
                    {
                        rec.on_hover(HoveredControl {
                            app: front.id,
                            app_name: front.name,
                            rect: rp.rect,
                            target: rp.target,
                            is_field: rp.is_field,
                            secret: rp.secret,
                            had_text: rp.had_text,
                            initial_field: rp.initial_field,
                            at: started.elapsed(),
                        });
                    }
                }
            }
            Err(RecvTimeoutError::Disconnected) => {
                let _ = finish_with(&mut rec, &mut active_node, StopReason::Cancelled, started);
                return;
            }
        }
    }
}

/// Ensures `wipe_string` stays referenced cleanly on macOS as well.
#[allow(dead_code)]
fn _keep_wipe(s: &mut String) {
    wipe_string(s);
}
