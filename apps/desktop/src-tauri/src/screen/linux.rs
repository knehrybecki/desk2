//! Linux screen backend:
//! - Reading windows & controls: AT-SPI2 (`atspi` + `zbus`) on both X11 and Wayland.
//! - Clicking, typing, scrolling & screenshots on X11: `x11rb` + `XTest` + `GetImage`
//!   (pure Rust, Unicode keysyms, secret-window & privilege guards).
//! - Wayland: safely read-only with a clear explanation (global Esc Esc and
//!   window-under-point cannot be verified on Wayland).
use super::{
    Activity, Button, Element, Front, Permissions, Snapshot,
    capture::{self, Capture, Pointed},
    frame::{self, Rect},
    input_target::still_there,
    keys,
    linux_logic::{
        AtspiRole, LinuxSession, RawAtspiNode, allowed_linux_pid, build_view, char_to_keysym,
        check_linux_privilege, clamp_window_rect, decode_x11_zpixmap, detect_session, focused, is_press, lying,
        parse_proc_status_uids, permissions_for_linux, wayland_read_only_reason,
        wayland_unsupported_reason, x11_keysym,
    },
    platform::{Check, ScreenPlatform, WindowRead},
    programs,
};
use atspi::{
    AccessibilityConnection, CoordType, Interface, Role, State,
    proxy::{
        accessible::{AccessibleProxy, ObjectRefExt},
        action::ActionProxy,
        bus::StatusProxy,
        component::ComponentProxy,
        text::TextProxy,
    },
};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    future::Future,
    hash::{DefaultHasher, Hash, Hasher},
    path::Path,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread::sleep,
    time::{Duration, Instant},
};
use tauri::AppHandle;
use x11rb::{
    CURRENT_TIME,
    connection::Connection as X11Conn,
    protocol::{
        randr::ConnectionExt as _,
        screensaver::ConnectionExt as _,
        xproto::{
            self, AtomEnum, ClientMessageEvent, ConnectionExt as _, EventMask, ImageFormat,
            KeyButMask, MapState, Visualtype, BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT,
            KEY_PRESS_EVENT, KEY_RELEASE_EVENT, MOTION_NOTIFY_EVENT,
        },
        xtest::{self, ConnectionExt as _},
    },
    rust_connection::RustConnection,
};

pub(crate) struct LinuxPlatform;
pub(crate) static LINUX: LinuxPlatform = LinuxPlatform;

/// True while Desk itself is injecting synthetic XTest events so the X11 guard
/// monitor does not mistake Desk's own typing/clicks for human takeover.
pub(crate) static DESK_INJECTING: AtomicBool = AtomicBool::new(false);

/// When a paired phone last sent input. What XTest sends reaches GTK later and looks like the person's own.
static PHONE_HAND: Mutex<Option<Instant>> = Mutex::new(None);
const PHONE_ECHO: Duration = Duration::from_secs(2);

pub(crate) fn phone_hand_at_work() {
    *PHONE_HAND.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
}

/// What arrives now may have been sent by Desk, not made by a hand at this computer: it answers nothing for the owner.
pub(crate) fn may_be_desk() -> bool {
    DESK_INJECTING.load(Ordering::SeqCst)
        || PHONE_HAND.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|at| at.elapsed() < PHONE_ECHO)
}

pub(crate) struct InjectGuard;
impl InjectGuard {
    pub(crate) fn enter() -> Self {
        DESK_INJECTING.store(true, Ordering::SeqCst);
        Self
    }
}
impl Drop for InjectGuard {
    fn drop(&mut self) {
        DESK_INJECTING.store(false, Ordering::SeqCst);
    }
}

const MAX_NODES: usize = 4000;
const MAX_AX_ELEMENTS: usize = 150;
const MAX_TYPED: usize = 2000;
const MAX_CAPTURE_BYTES: usize = 16 * 1024 * 1024;
const MAX_EDGE: u32 = 1568;
const WHOLE_EDGE: u32 = 2000;
const STEPS: u32 = 12;
const STEP: Duration = Duration::from_millis(14);
const ARRIVED: Duration = Duration::from_millis(40);
const HELD: Duration = Duration::from_millis(30);
const BETWEEN_CLICKS: Duration = Duration::from_millis(60);
const MOVES_ON: Duration = Duration::from_millis(150);
/// For one program among all, and for one control among those of a window.
pub(crate) const ONE_PROGRAM: Duration = Duration::from_millis(400);
pub(crate) const ONE_CONTROL: Duration = Duration::from_millis(300);
pub(crate) const FIND: Duration = Duration::from_millis(1500);
const FOCUS_LIMIT: Duration = Duration::from_millis(1500);
const PRESS_LIMIT: Duration = Duration::from_millis(2000);
const STATUS_LIMIT: Duration = Duration::from_millis(1500);
const CAPTURE_LIMIT: Duration = Duration::from_secs(5);
const NOT_TOLD: f64 = 1e9;

// X11 modifier keysyms.
const XK_SHIFT_L: u32 = 0xFFE1;
const XK_CONTROL_L: u32 = 0xFFE3;
const XK_ALT_L: u32 = 0xFFE9;

fn taken() -> String {
    tr!(
        "Mysz się poruszyła, więc nic nie kliknięto.",
        "The mouse moved, so nothing was clicked."
    )
    .into()
}

fn runtime() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("linux screen tokio runtime")
    })
}

/// Asks other programs over D-Bus, which has no limit of its own: a program that hangs would hold Desk's hand for ever.
/// None: no answer in time. The work runs on its own runtime, so this may be called from any thread, also of Tauri's.
pub(crate) fn within<T: Send + 'static>(
    limit: Duration,
    work: impl Future<Output = T> + Send + 'static,
) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    let job = runtime().spawn(async move {
        let _ = tx.send(work.await);
    });
    let answer = rx.recv_timeout(limit).ok();
    if answer.is_none() {
        job.abort();
    }
    answer
}

pub(crate) fn no_answer() -> String {
    tr!(
        "Program nie odpowiada. Nic nie wykonano.",
        "The program does not respond. Nothing was done."
    )
    .into()
}

pub(crate) fn current_session() -> LinuxSession {
    detect_session(
        std::env::var("WAYLAND_DISPLAY").ok().as_deref(),
        std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
        std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(),
        std::env::var("DISPLAY").ok().as_deref(),
    )
}

pub(crate) fn on_wayland() -> bool {
    current_session().is_wayland()
}

pub(crate) fn process_name(pid: u32) -> String {
    fs::read_to_string(format!("/proc/{pid}/comm"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

/// Refuses root (UID 0), setuid/elevated processes, processes of other users, and
/// unreadable `/proc/<pid>/status` entries (fail closed).
pub(crate) fn check_pid_privilege(pid: u32) -> Result<(), String> {
    // SAFETY: getuid/geteuid are always safe POSIX syscalls with no pointers.
    let own_uid = unsafe { libc::getuid() };
    let own_euid = unsafe { libc::geteuid() };
    let target_uids = fs::read_to_string(format!("/proc/{pid}/status"))
        .ok()
        .and_then(|s| parse_proc_status_uids(&s));
    check_linux_privilege(own_uid, own_euid, target_uids)
}

/// Full target PID safety check: non-zero, not Desk's own PID, not root/elevated/other user,
/// and not a password manager / consent prompt / another copy of Desk.
pub(crate) fn check_pid_allowed(pid: u32) -> Result<u32, String> {
    let pid = allowed_linux_pid(std::process::id(), pid)?;
    check_pid_privilege(pid)?;
    programs::may_touch(&process_name(pid))?;
    Ok(pid)
}

pub(crate) fn map_role(role: Role) -> AtspiRole {
    match role {
        Role::Button => AtspiRole::Button,
        Role::ToggleButton => AtspiRole::ToggleButton,
        Role::Link => AtspiRole::Link,
        Role::MenuItem => AtspiRole::MenuItem,
        Role::CheckMenuItem => AtspiRole::CheckMenuItem,
        Role::RadioMenuItem => AtspiRole::RadioMenuItem,
        Role::CheckBox => AtspiRole::CheckBox,
        Role::RadioButton => AtspiRole::RadioButton,
        Role::PageTab => AtspiRole::PageTab,
        Role::PageTabList => AtspiRole::PageTabList,
        Role::Entry => AtspiRole::Entry,
        Role::PasswordText => AtspiRole::PasswordText,
        Role::SpinButton => AtspiRole::SpinButton,
        Role::Text => AtspiRole::Text,
        Role::DocumentWeb => AtspiRole::DocumentWeb,
        Role::DocumentText => AtspiRole::DocumentText,
        Role::ComboBox => AtspiRole::ComboBox,
        Role::Label => AtspiRole::Label,
        Role::Static => AtspiRole::Static,
        Role::Heading => AtspiRole::Heading,
        Role::Image => AtspiRole::Image,
        Role::Icon => AtspiRole::Icon,
        Role::Slider => AtspiRole::Slider,
        Role::ListItem => AtspiRole::ListItem,
        Role::TableRow => AtspiRole::TableRow,
        Role::TreeItem => AtspiRole::TreeItem,
        Role::ScrollPane => AtspiRole::ScrollPane,
        _ => AtspiRole::Other,
    }
}

pub(crate) fn node_key(bus: &str, path: &str) -> u64 {
    let mut h = DefaultHasher::new();
    bus.hash(&mut h);
    path.hash(&mut h);
    h.finish()
}

/// Maps the most recently read AT-SPI node keys back to `(bus_name, object_path)`
/// so `invoke_control` can call `org.a11y.atspi.Action.DoAction(0)` directly.
static LAST_NODES: OnceLock<Mutex<HashMap<u64, (String, String)>>> = OnceLock::new();

fn node_cache() -> &'static Mutex<HashMap<u64, (String, String)>> {
    LAST_NODES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) async fn atspi_is_enabled() -> bool {
    let Ok(session) = zbus::Connection::session().await else {
        return false;
    };
    let Ok(status) = StatusProxy::new(&session).await else {
        return false;
    };
    if status.is_enabled().await.unwrap_or(false) {
        return true;
    }
    AccessibilityConnection::new().await.is_ok()
}

pub(crate) fn atspi_available() -> bool {
    within(STATUS_LIMIT, atspi_is_enabled()).unwrap_or(false)
}

pub(crate) async fn bus_pid(conn: &zbus::Connection, bus_name: &str) -> Option<u32> {
    let dbus = zbus::fdo::DBusProxy::new(conn).await.ok()?;
    let name = zbus::names::BusName::try_from(bus_name).ok()?;
    dbus.get_connection_unix_process_id(name).await.ok()
}

pub(crate) struct ActiveAtspiWindow {
    pub app_name: String,
    pub window_title: String,
    pub window_key: u64,
    pub modal: bool,
    pub bus: String,
    pub path: String,
    pub pid: u32,
}

/// The window with the mark "active" of one program (or, when `allow_inactive` is true,
/// the first showing top-level window of that program).
pub(crate) async fn window_of_app(
    conn: &zbus::Connection,
    app_ref: &atspi::ObjectRefOwned,
    pid: u32,
    allow_inactive: bool,
) -> Option<ActiveAtspiWindow> {
    let bus = app_ref.name_as_str()?.to_owned();
    let app = app_ref.as_accessible_proxy(conn).await.ok()?;
    let app_name = app
        .name()
        .await
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| process_name(pid));
    let mut fallback: Option<ActiveAtspiWindow> = None;
    for win_ref in app.get_children().await.ok()? {
        if win_ref.is_null() {
            continue;
        }
        let Ok(win) = win_ref.as_accessible_proxy(conn).await else {
            continue;
        };
        let Ok(states) = win.get_state().await else {
            continue;
        };
        let wbus = win_ref.name_as_str().unwrap_or(&bus).to_string();
        let path = win_ref.path_as_str().to_string();
        let candidate = ActiveAtspiWindow {
            app_name: app_name.clone(),
            window_title: win.name().await.unwrap_or_default(),
            window_key: node_key(&wbus, &path),
            modal: states.contains(State::Modal),
            bus: wbus,
            path,
            pid,
        };
        if states.contains(State::Active) {
            return Some(candidate);
        }
        if allow_inactive
            && fallback.is_none()
            && (states.contains(State::Showing) || states.contains(State::Visible))
        {
            fallback = Some(candidate);
        }
    }
    fallback
}

/// `front`: the process with the active window as X11 tells it; nobody else's window will do then.
pub(crate) async fn find_active_atspi_window(
    a11y: &AccessibilityConnection,
    front: Option<u32>,
) -> Result<Option<ActiveAtspiWindow>, String> {
    find_atspi_window(a11y, front, false).await
}

pub(crate) async fn find_atspi_window(
    a11y: &AccessibilityConnection,
    target_pid: Option<u32>,
    allow_inactive: bool,
) -> Result<Option<ActiveAtspiWindow>, String> {
    let conn = a11y.connection();
    let root = a11y
        .root_accessible_on_registry()
        .await
        .map_err(|e| format!("AT-SPI registry unavailable: {e}"))?;
    let apps = root
        .get_children()
        .await
        .map_err(|e| format!("AT-SPI get_children failed: {e}"))?;
    let self_pid = std::process::id();
    for app_ref in apps {
        let Some(bus) = app_ref.name_as_str().filter(|_| !app_ref.is_null()) else {
            continue;
        };
        // A window whose process nobody knows belongs to nobody that Desk may touch.
        let Some(pid) = bus_pid(conn, bus)
            .await
            .filter(|pid| *pid != 0 && *pid != self_pid)
        else {
            continue;
        };
        if target_pid.is_some_and(|want| want != pid) {
            continue;
        }
        if let Ok(Some(window)) = tokio::time::timeout(
            ONE_PROGRAM,
            window_of_app(conn, &app_ref, pid, allow_inactive),
        )
        .await
        {
            return Ok(Some(window));
        }
    }
    Ok(None)
}

pub(crate) async fn accessible<'a>(
    conn: &'a zbus::Connection,
    bus: &str,
    path: &str,
) -> zbus::Result<AccessibleProxy<'a>> {
    AccessibleProxy::builder(conn)
        .destination(bus.to_string())?
        .path(path.to_string())?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await
}

pub(crate) async fn extents(
    conn: &zbus::Connection,
    bus: &str,
    path: &str,
) -> zbus::Result<(i32, i32, i32, i32)> {
    ComponentProxy::builder(conn)
        .destination(bus.to_string())?
        .path(path.to_string())?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await?
        .get_extents(CoordType::Screen)
        .await
}

/// What stands in a field, only to compare it later.
async fn field_text(conn: &zbus::Connection, bus: &str, path: &str) -> zbus::Result<String> {
    const MOST: i32 = 4096;
    let field = TextProxy::builder(conn)
        .destination(bus.to_string())?
        .path(path.to_string())?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await?;
    let count = field.character_count().await?;
    let text = if count > 0 {
        field.get_text(0, count.min(MOST)).await?
    } else {
        String::new()
    };
    // Of a longer text at least the length has to be the same.
    Ok(if count > MOST {
        format!("{text}\0{count}")
    } else {
        text
    })
}

/// One control and what lies in it. None when it did not say what it is: then the window was not read to the end.
async fn read_node(
    conn: &zbus::Connection,
    bus: &str,
    path: &str,
    parent: Option<usize>,
) -> Option<(RawAtspiNode, Vec<(String, String)>)> {
    let proxy = accessible(conn, bus, path).await.ok()?;
    let (role, states, interfaces, name, description, help, id) = tokio::join!(
        proxy.get_role(),
        proxy.get_state(),
        proxy.get_interfaces(),
        proxy.name(),
        proxy.description(),
        proxy.help_text(),
        proxy.accessible_id(),
    );
    let (role, states) = (map_role(role.ok()?), states.ok()?);
    let mut unread = interfaces.is_err();
    let interfaces = interfaces.unwrap_or_default();
    let password = role == AtspiRole::PasswordText;
    let showing = states.contains(State::Showing);
    let (x, y, w, h) = if showing && interfaces.contains(Interface::Component) {
        let place = extents(conn, bus, path).await;
        unread |= place.is_err();
        place.unwrap_or_default()
    } else {
        (0, 0, 0, 0)
    };
    // A name that was not read may be "Delete".
    unread |= showing && name.is_err();
    // Never inspect text content of password fields.
    let holds_text = matches!(role, AtspiRole::Entry | AtspiRole::Text | AtspiRole::SpinButton);
    let text_value = if !password && showing && holds_text && interfaces.contains(Interface::Text) {
        field_text(conn, bus, path).await.ok()
    } else {
        None
    };
    // Pages of tabs and menus that are not on the screen are left out with all that is in them.
    let children = if password || !showing {
        Vec::new()
    } else {
        proxy
            .get_children()
            .await
            .ok()?
            .iter()
            .filter(|child| !child.is_null())
            .filter_map(|child| {
                Some((
                    child.name_as_str()?.to_string(),
                    child.path_as_str().to_string(),
                ))
            })
            .collect()
    };
    let node = RawAtspiNode {
        key: node_key(bus, path),
        role,
        name: name.unwrap_or_default(),
        description: description.unwrap_or_default(),
        help: help.unwrap_or_default(),
        id: id.unwrap_or_default(),
        rect: Rect {
            x: f64::from(x),
            y: f64::from(y),
            w: f64::from(w),
            h: f64::from(h),
        },
        enabled: states.contains(State::Enabled) && states.contains(State::Sensitive),
        showing,
        focused: states.contains(State::Focused),
        checked: states.contains(State::Checked),
        selected: states.contains(State::Selected),
        indeterminate: states.contains(State::Indeterminate),
        password,
        parent,
        text_value,
        acts: interfaces.contains(Interface::Action),
        unread,
    };
    Some((node, children))
}

async fn read_atspi_window_nodes(
    a11y: &AccessibilityConnection,
    win: &ActiveAtspiWindow,
    limit: Duration,
) -> (Vec<RawAtspiNode>, bool, HashMap<u64, (String, String)>) {
    let conn = a11y.connection();
    let until = Instant::now() + limit;
    let stopped = super::guard::stops_from_now();
    let mut raw = Vec::new();
    let mut places = HashMap::new();
    let mut queue: VecDeque<(String, String, Option<usize>)> = VecDeque::new();
    queue.push_back((win.bus.clone(), win.path.clone(), None));
    let mut complete = true;
    while let Some((bus, path, parent)) = queue.pop_front() {
        let left = until.saturating_duration_since(Instant::now());
        if raw.len() >= MAX_NODES || left.is_zero() || stopped() {
            complete = false;
            break;
        }
        let Ok(Some((node, children))) =
            tokio::time::timeout(left.min(ONE_CONTROL), read_node(conn, &bus, &path, parent)).await
        else {
            complete = false;
            continue;
        };
        let index = raw.len();
        queue.extend(children.into_iter().map(|(bus, path)| (bus, path, Some(index))));
        places.insert(node.key, (bus, path));
        raw.push(node);
    }
    (raw, complete, places)
}

/// Where a control lives: its bus name and path.
pub(crate) type Place = (String, String);

/// What has the keyboard in the window in front. `known`: where it was a moment ago, so that the window need not be read
/// again for every few letters.
pub(crate) fn focus(front: Option<u32>, known: &mut Option<Place>) -> keys::Focus {
    let was = known.take();
    let found = within(FOCUS_LIMIT + FIND, async move {
        let a11y = AccessibilityConnection::new().await.ok()?;
        if let Some((bus, path)) = was
            && let Ok(proxy) = accessible(a11y.connection(), &bus, &path).await
            && let (Ok(role), Ok(states)) = tokio::join!(proxy.get_role(), proxy.get_state())
            && states.contains(State::Focused)
        {
            let focus = if map_role(role) == AtspiRole::PasswordText {
                keys::Focus::Secret
            } else {
                keys::Focus::Field
            };
            return Some((focus, Some((bus, path))));
        }
        let win = find_active_atspi_window(&a11y, front).await.ok()??;
        let (raw, complete, mut places) = read_atspi_window_nodes(&a11y, &win, FOCUS_LIMIT).await;
        let (focus, at) = focused(&raw, complete);
        Some((focus, at.and_then(|key| places.remove(&key))))
    });
    let (focus, place) = found.flatten().unwrap_or((keys::Focus::Unknown, None));
    *known = place;
    focus
}

/// Names of the first action that mean a press, as GTK, Qt, Firefox and Chromium give them.
pub(crate) const PRESSES: &[&str] = &[
    "click",
    "press",
    "activate",
    "jump",
    "toggle",
    "check",
    "uncheck",
    "select",
    "open",
    "dodefault",
    "do default",
];

pub(crate) async fn atspi_invoke_at(bus: &str, path: &str) -> Result<bool, String> {
    let Ok(a11y) = AccessibilityConnection::new().await else {
        return Ok(false);
    };
    let conn = a11y.connection();
    let Ok(control) = accessible(conn, bus, path).await else {
        return Ok(false);
    };
    let (role, states, interfaces) =
        tokio::join!(control.get_role(), control.get_state(), control.get_interfaces());
    let (Ok(role), Ok(states), Ok(interfaces)) = (role, states, interfaces) else {
        return Ok(false);
    };
    if role == Role::PasswordText {
        return keys::refuse_unless_field(keys::Focus::Secret).map(|()| false);
    }
    if !states.contains(State::Enabled)
        || !states.contains(State::Showing)
        || !interfaces.contains(Interface::Action)
    {
        return Ok(false);
    }
    let action = async {
        ActionProxy::builder(conn)
            .destination(bus.to_string())?
            .path(path.to_string())?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await
    };
    let Ok(action) = action.await else {
        return Ok(false);
    };
    // The first action of some controls only shows a menu or moves the keyboard there.
    let name = action.get_name(0).await.unwrap_or_default().to_lowercase();
    if !PRESSES.contains(&name.as_str()) {
        return Ok(false);
    }
    // An error may come after the press, so only a plain "no" lets a real click follow.
    Ok(action.do_action(0).await.unwrap_or(true))
}

/// Whether any action of the control with this key is a press. An error when it did not answer.
async fn atspi_presses(key: u64) -> Result<bool, String> {
    let known = node_cache().lock().unwrap_or_else(|e| e.into_inner()).get(&key).cloned();
    let (bus, path) = known.ok_or_else(no_answer)?;
    let names = async {
        let a11y = AccessibilityConnection::new().await.ok()?;
        let action = ActionProxy::builder(a11y.connection())
            .destination(bus)
            .ok()?
            .path(path)
            .ok()?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await
            .ok()?;
        let mut names = Vec::new();
        for i in 0..action.n_actions().await.ok()? {
            names.push(action.get_name(i).await.ok()?);
        }
        Some(names)
    };
    Ok(names.await.ok_or_else(no_answer)?.iter().any(|name| is_press(name)))
}

async fn atspi_invoke(key: u64) -> Result<bool, String> {
    let known = node_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned();
    let Some((bus, path)) = known else {
        return Ok(false);
    };
    atspi_invoke_at(&bus, &path).await
}

/// The screen is locked by the system: what is typed would go to the field for the password. False when nobody tells.
async fn session_locked() -> bool {
    session_lock_state().await == Some(true)
}

/// None: no service of the desktop and no `logind` answered.
async fn session_lock_state() -> Option<bool> {
    let mut told = None;
    async fn asked(conn: &zbus::Connection, name: &str, path: &str) -> Option<bool> {
        let message = conn
            .call_method(Some(name), path, Some(name), "GetActive", &())
            .await
            .ok()?;
        message.body().deserialize::<bool>().ok()
    }
    if let Ok(session) = zbus::Connection::session().await
        && let Ok(bus) = zbus::fdo::DBusProxy::new(&session).await
    {
        for (name, path) in [
            ("org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver"),
            ("org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"),
            ("org.cinnamon.ScreenSaver", "/org/cinnamon/ScreenSaver"),
            ("org.mate.ScreenSaver", "/org/mate/ScreenSaver"),
            ("org.xfce.ScreenSaver", "/org/xfce/ScreenSaver"),
        ] {
            // Asking a service that does not run would start it.
            let Ok(own) = zbus::names::BusName::try_from(name) else {
                continue;
            };
            if !bus.name_has_owner(own).await.unwrap_or(false) {
                continue;
            }
            match asked(&session, name, path).await {
                Some(true) => return Some(true),
                Some(false) => told = Some(false),
                None => {}
            }
        }
    }
    let hint = async {
        let system = zbus::Connection::system().await?;
        zbus::Proxy::new(
            &system,
            "org.freedesktop.login1",
            "/org/freedesktop/login1/session/auto",
            "org.freedesktop.login1.Session",
        )
        .await?
        .get_property::<bool>("LockedHint")
        .await
    };
    hint.await.ok().or(told)
}

/// For unlocking, where "nobody tells" must not pass for "unlocked".
pub(crate) fn screen_lock_state() -> Option<bool> {
    within(STATUS_LIMIT, session_lock_state()).flatten()
}

pub(crate) fn require_unlocked_screen() -> Result<(), String> {
    if within(STATUS_LIMIT, session_locked()).unwrap_or(false) {
        return Err(tr!(
            "Ekran jest zablokowany. Desk nic nie wykonał.",
            "The screen is locked. Desk did nothing."
        )
        .into());
    }
    Ok(())
}

/// Reports whether the Linux session currently appears locked (used by `screen::computer_locked`).
pub(crate) fn is_screen_locked() -> bool {
    within(STATUS_LIMIT, session_locked()).unwrap_or(false)
}

// ---------------------------------------------------------------------------
// X11 backend (`x11rb` + `XTest` + `GetImage`)
// ---------------------------------------------------------------------------

pub(crate) mod x11 {
    use super::*;

    pub(crate) struct ClientWindow {
        pub window: xproto::Window,
        pub pid: u32,
        pub title: String,
        pub wm_class: Option<(String, String)>,
        pub gtk_app_id: Option<String>,
        pub viewable: bool,
    }

    pub(crate) fn connect() -> Result<(RustConnection, usize, xproto::Window, Rect), String> {
        let (conn, screen_num) = x11rb::connect(None)
            .map_err(|e| format!("Nie udało się połączyć z serwerem X11: {e}"))?;
        let screen = &conn.setup().roots[screen_num];
        let area = Rect {
            x: 0.0,
            y: 0.0,
            w: f64::from(screen.width_in_pixels),
            h: f64::from(screen.height_in_pixels),
        };
        let root = screen.root;
        Ok((conn, screen_num, root, area))
    }

    /// A round trip after input. Each piece of input has a connection of its own, and a busy server drops what it
    /// has not read when that closes: a movement, the last letter, or the release that leaves Ctrl held down.
    pub(crate) fn sync(conn: &RustConnection) -> Result<(), String> {
        conn.get_input_focus().map_err(|e| e.to_string())?.reply().map(|_| ()).map_err(|e| e.to_string())
    }

    pub(crate) fn x11_available() -> bool {
        connect().is_ok()
    }

    pub(crate) fn xtest_available() -> bool {
        let Ok((conn, _, _, _)) = connect() else {
            return false;
        };
        xtest::get_version(&conn, 2, 2)
            .and_then(|c| {
                c.reply()
                    .map_err(|_| x11rb::errors::ConnectionError::UnknownError)
            })
            .is_ok()
    }

    fn intern(conn: &RustConnection, name: &[u8]) -> Result<xproto::Atom, String> {
        Ok(conn
            .intern_atom(false, name)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?
            .atom)
    }

    fn prop_u32(conn: &RustConnection, win: xproto::Window, prop: xproto::Atom) -> Option<u32> {
        let reply = conn
            .get_property(false, win, prop, AtomEnum::ANY, 0, 1)
            .ok()?
            .reply()
            .ok()?;
        reply.value32()?.next()
    }

    fn prop_u32_list(conn: &RustConnection, win: xproto::Window, prop: xproto::Atom) -> Vec<u32> {
        conn.get_property(false, win, prop, AtomEnum::WINDOW, 0, 4096)
            .ok()
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().map(|it| it.collect()))
            .unwrap_or_default()
    }

    fn prop_utf8(conn: &RustConnection, win: xproto::Window, name: &[u8]) -> Option<String> {
        let atom = intern(conn, name).ok()?;
        let utf8 = intern(conn, b"UTF8_STRING").ok()?;
        let reply = conn
            .get_property(false, win, atom, utf8, 0, 1024)
            .ok()?
            .reply()
            .ok()?;
        if !reply.value.is_empty() {
            return Some(
                String::from_utf8_lossy(&reply.value)
                    .trim_matches('\0')
                    .to_string(),
            );
        }
        let reply = conn
            .get_property(false, win, atom, AtomEnum::STRING, 0, 1024)
            .ok()?
            .reply()
            .ok()?;
        (!reply.value.is_empty()).then(|| {
            String::from_utf8_lossy(&reply.value)
                .trim_matches('\0')
                .to_string()
        })
    }

    pub(crate) fn window_wm_class(
        conn: &RustConnection,
        win: xproto::Window,
    ) -> Option<(String, String)> {
        let reply = conn
            .get_property(false, win, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 256)
            .ok()?
            .reply()
            .ok()?;
        if reply.value.is_empty() {
            return None;
        }
        let mut parts = reply
            .value
            .split(|&b| b == 0)
            .filter(|s| !s.is_empty())
            .map(|s| String::from_utf8_lossy(s).into_owned());
        let instance = parts.next()?;
        let class = parts.next().unwrap_or_else(|| instance.clone());
        Some((instance, class))
    }

    pub(crate) fn window_title(conn: &RustConnection, win: xproto::Window) -> String {
        if let Some(name) = prop_utf8(conn, win, b"_NET_WM_NAME")
            && !name.is_empty()
        {
            return name;
        }
        conn.get_property(false, win, AtomEnum::WM_NAME, AtomEnum::STRING, 0, 1024)
            .ok()
            .and_then(|c| c.reply().ok())
            .map(|r| String::from_utf8_lossy(&r.value).into_owned())
            .unwrap_or_default()
    }

    pub(crate) fn window_pid(conn: &RustConnection, win: xproto::Window) -> u32 {
        intern(conn, b"_NET_WM_PID")
            .ok()
            .and_then(|atom| prop_u32(conn, win, atom))
            .unwrap_or(0)
    }

    fn window_viewable(conn: &RustConnection, win: xproto::Window) -> bool {
        conn.get_window_attributes(win)
            .ok()
            .and_then(|c| c.reply().ok())
            .is_some_and(|a| a.map_state == MapState::VIEWABLE)
    }

    /// Lists managed X11 client windows (topmost first). Falls back to direct root children
    /// if the window manager does not populate `_NET_CLIENT_LIST_STACKING` (e.g. minimal WMs).
    pub(crate) fn list_client_windows() -> Result<Vec<ClientWindow>, String> {
        let (conn, _, root, _) = connect()?;
        let mut ids = intern(&conn, b"_NET_CLIENT_LIST_STACKING")
            .map(|a| prop_u32_list(&conn, root, a))
            .unwrap_or_default();
        if ids.is_empty()
            && let Ok(cookie) = conn.query_tree(root)
            && let Ok(tree) = cookie.reply()
        {
            ids = tree.children;
        }
        // Reverse so topmost window comes first.
        ids.reverse();
        let mut out = Vec::with_capacity(ids.len());
        for win in ids {
            let pid = window_pid(&conn, win);
            let title = window_title(&conn, win);
            let wm_class = window_wm_class(&conn, win);
            let gtk_app_id = prop_utf8(&conn, win, b"_GTK_APPLICATION_ID");
            let viewable = window_viewable(&conn, win);
            out.push(ClientWindow {
                window: win,
                pid,
                title,
                wm_class,
                gtk_app_id,
                viewable,
            });
        }
        Ok(out)
    }

    /// True if any currently visible (viewable) X11 window belongs to a password manager or
    /// system secret/consent prompt.
    pub(crate) fn has_visible_secret_window() -> Result<bool, String> {
        for w in list_client_windows()? {
            if !w.viewable {
                continue;
            }
            if w.pid != 0 && programs::keeps_secrets(&process_name(w.pid)) {
                return Ok(true);
            }
            if w.gtk_app_id.as_deref().is_some_and(programs::keeps_secrets) {
                return Ok(true);
            }
            if w.wm_class
                .as_ref()
                .is_some_and(|(i, c)| programs::keeps_secrets(i) || programs::keeps_secrets(c))
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(crate) fn front_window_raw() -> Result<(xproto::Window, u32, String), String> {
        let (conn, _, root, _) = connect()?;
        let active_atom = intern(&conn, b"_NET_ACTIVE_WINDOW")?;
        let win = prop_u32(&conn, root, active_atom).unwrap_or(0);
        if win == 0 {
            return Err(tr!(
                "Nie można ustalić aktywnego okna X11. Nic nie wykonano.",
                "Cannot determine the active X11 window. Nothing was done."
            )
            .into());
        }
        let pid = window_pid(&conn, win);
        let title = window_title(&conn, win);
        Ok((win, pid, title))
    }

    /// Requests the X11 window manager to activate/focus `win` and waits briefly for it to take focus.
    pub(crate) fn activate_window(win: xproto::Window, expected_pid: u32) -> Result<(), String> {
        let (conn, _, root, _) = connect()?;
        let active_atom = intern(&conn, b"_NET_ACTIVE_WINDOW")?;
        let ev = ClientMessageEvent::new(32, win, active_atom, [1, CURRENT_TIME, 0, 0, 0]);
        conn.send_event(
            false,
            root,
            EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
            ev,
        )
        .map_err(|e| e.to_string())?;
        let _ = conn.configure_window(
            win,
            &xproto::ConfigureWindowAux::new().stack_mode(xproto::StackMode::ABOVE),
        );
        sync(&conn)?;
        let until = Instant::now() + Duration::from_millis(600);
        while Instant::now() < until {
            if let Ok((cur, pid, _)) = front_window_raw()
                && (cur == win || pid == expected_pid)
            {
                return Ok(());
            }
            sleep(Duration::from_millis(25));
        }
        // Fallback: direct input focus when no EWMH window manager handled _NET_ACTIVE_WINDOW.
        let _ = conn.set_input_focus(xproto::InputFocus::POINTER_ROOT, win, CURRENT_TIME);
        let _ = sync(&conn);
        sleep(Duration::from_millis(40));
        Ok(())
    }

    /// The process of a window that Desk may touch.
    fn may_touch(pid: u32) -> Result<u32, String> {
        check_pid_allowed(pid)
    }

    pub(crate) fn front() -> Result<Front, String> {
        let (win, pid, title) = front_window_raw()?;
        let pid = may_touch(pid)?;
        Ok(Front {
            app: process_name(pid),
            window: title,
            id: Some(i64::from(win)),
        })
    }

    pub(crate) fn desk_is_frontmost() -> bool {
        front_window_raw()
            .map(|(_, pid, _)| pid == std::process::id())
            .unwrap_or(false)
    }

    /// The process, the number and the title of the window that gets a click at this point. The server itself says what
    /// lies there: the list of windows leaves out menus, notifications and other things that stand above them.
    pub(crate) fn receiver_at(at: (f64, f64)) -> Result<(i32, i64, String), String> {
        let unknown = || -> String {
            tr!(
                "Nie można ustalić okna docelowego. Nic nie wykonano.",
                "Cannot determine the target window. Nothing was done."
            )
            .into()
        };
        let (conn, _, root, _) = connect()?;
        let (x, y) = (at.0.round() as i16, at.1.round() as i16);
        // From the frame of the window manager down to the smallest part.
        let mut inside: Vec<xproto::Window> = Vec::new();
        while inside.len() < 16 {
            let outer = inside.last().copied().unwrap_or(root);
            let found = conn
                .translate_coordinates(root, outer, x, y)
                .map_err(|e| e.to_string())?
                .reply()
                .map_err(|_| unknown())?;
            if found.child == x11rb::NONE {
                break;
            }
            inside.push(found.child);
        }
        let stacking = intern(&conn, b"_NET_CLIENT_LIST_STACKING")?;
        let managed = prop_u32_list(&conn, root, stacking);
        if let Some(&win) = inside.iter().find(|win| managed.contains(win)) {
            let pid = may_touch(window_pid(&conn, win))?;
            return Ok((pid as i32, i64::from(win), window_title(&conn, win)));
        }
        // Fallback when window manager has no _NET_CLIENT_LIST_STACKING or for popups/menus of the front app.
        let &popup = inside.first().ok_or_else(unknown)?;
        let owner = inside
            .iter()
            .map(|&win| window_pid(&conn, win))
            .find(|&pid| pid != 0)
            .ok_or_else(unknown)?;
        if !managed.is_empty() {
            let (_, front, _) = front_window_raw()?;
            if owner != front {
                return Err(unknown());
            }
        }
        Ok((
            may_touch(owner)? as i32,
            i64::from(popup),
            window_title(&conn, popup),
        ))
    }

    pub(crate) fn window_at(x: f64, y: f64) -> Result<Front, String> {
        let (_, _, _, area) = connect()?;
        let at = frame::on_desktop(x, y, &[area])?;
        let (pid, id, title) = receiver_at(at)?;
        Ok(Front {
            app: process_name(pid as u32),
            window: title,
            id: Some(id),
        })
    }

    pub(crate) fn cursor_pos() -> Result<(f64, f64, bool), String> {
        let (conn, _, root, _) = connect()?;
        let reply = conn
            .query_pointer(root)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let held = reply.mask.contains(KeyButMask::BUTTON1)
            || reply.mask.contains(KeyButMask::BUTTON2)
            || reply.mask.contains(KeyButMask::BUTTON3);
        Ok((f64::from(reply.root_x), f64::from(reply.root_y), held))
    }

    /// Since the last input of anyone; what Desk sends counts too. None when the server does not tell.
    pub(crate) fn idle_ms() -> Option<u32> {
        let (conn, _, root, _) = connect().ok()?;
        Some(
            conn.screensaver_query_info(root)
                .ok()?
                .reply()
                .ok()?
                .ms_since_user_input,
        )
    }

    fn find_visual(
        conn: &RustConnection,
        screen_num: usize,
        visual_id: xproto::Visualid,
    ) -> Option<Visualtype> {
        let screen = &conn.setup().roots[screen_num];
        for depth in &screen.allowed_depths {
            for vis in &depth.visuals {
                if vis.visual_id == visual_id {
                    return Some(*vis);
                }
            }
        }
        None
    }

    fn bpp_for_depth(conn: &RustConnection, depth: u8) -> u8 {
        conn.setup()
            .pixmap_formats
            .iter()
            .find(|f| f.depth == depth)
            .map(|f| f.bits_per_pixel)
            .unwrap_or(if depth >= 24 { 32 } else { depth })
    }

    /// Captures a clamped region of the X11 root window as an `image::RgbaImage`.
    pub(crate) fn capture_region_rgba(
        x: i32,
        y: i32,
        w: u32,
        h: u32,
    ) -> Result<(image::RgbaImage, Rect), String> {
        let (conn, screen_num, root, _) = connect()?;
        let screen = &conn.setup().roots[screen_num];
        let Some((cx, cy, cw, ch)) =
            clamp_window_rect(x, y, w, h, screen.width_in_pixels, screen.height_in_pixels)
        else {
            return Err("Okno znajduje się poza ekranem.".into());
        };
        if u64::from(cw) * u64::from(ch) * 4 > (MAX_CAPTURE_BYTES * 4) as u64 {
            return Err("Obraz okna jest za duży.".into());
        }
        let reply = conn
            .get_image(ImageFormat::Z_PIXMAP, root, cx, cy, cw, ch, !0u32)
            .map_err(|e| format!("Błąd żądania obrazu X11: {e}"))?
            .reply()
            .map_err(|e| format!("Nie udało się pobrać obrazu z X11: {e}"))?;
        let bpp = bpp_for_depth(&conn, reply.depth);
        let lsb_first = conn.setup().image_byte_order == xproto::ImageOrder::LSB_FIRST;
        let vis = find_visual(&conn, screen_num, reply.visual)
            .or_else(|| find_visual(&conn, screen_num, screen.root_visual));
        let (rm, gm, bm) = vis
            .map(|v| (v.red_mask, v.green_mask, v.blue_mask))
            .unwrap_or((0x00FF_0000, 0x0000_FF00, 0x0000_00FF));
        let rgba = decode_x11_zpixmap(
            &reply.data,
            u32::from(cw),
            u32::from(ch),
            bpp,
            lsb_first,
            rm,
            gm,
            bm,
        )?;
        let img = image::RgbaImage::from_raw(u32::from(cw), u32::from(ch), rgba)
            .ok_or("Nieprawidłowy bufor obrazu X11.")?;
        let rect = Rect {
            x: f64::from(cx),
            y: f64::from(cy),
            w: f64::from(cw),
            h: f64::from(ch),
        };
        Ok((img, rect))
    }

    /// Returns root-relative bounds `(x, y, w, h)` of a specific X11 window.
    pub(crate) fn window_bounds(win: xproto::Window) -> Result<(i32, i32, u32, u32), String> {
        let (conn, _, root, _) = connect()?;
        let geom = conn
            .get_geometry(win)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let pos = conn
            .translate_coordinates(win, root, 0, 0)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        Ok((
            i32::from(pos.dst_x),
            i32::from(pos.dst_y),
            u32::from(geom.width),
            u32::from(geom.height),
        ))
    }

    pub(crate) fn warp(conn: &RustConnection, root: xproto::Window, to: (f64, f64)) -> Result<(), String> {
        let _guard = InjectGuard::enter();
        conn.xtest_fake_input(
            MOTION_NOTIFY_EVENT,
            0,
            CURRENT_TIME,
            root,
            to.0.round() as i16,
            to.1.round() as i16,
            0,
        )
        .map_err(|e| e.to_string())?;
        sync(conn)
    }

    fn glide(to: (f64, f64), check: Check) -> Result<(), String> {
        let (conn, _, root, area) = connect()?;
        let (cx, cy, _) = cursor_pos()?;
        let mut placed = (cx, cy);
        for step in frame::path(placed, to, STEPS, &[area]) {
            check()?;
            let (nx, ny, _) = cursor_pos()?;
            if frame::moved_away(placed, (nx, ny)) {
                return Err(taken());
            }
            warp(&conn, root, step)?;
            placed = step;
            sleep(STEP);
        }
        sleep(ARRIVED);
        Ok(())
    }

    pub(crate) fn move_to(x: f64, y: f64, check: Check) -> Result<(), String> {
        let (_, _, _, area) = connect()?;
        let to = frame::on_desktop(x, y, &[area])?;
        glide(to, check)
    }

    pub(crate) fn click(
        x: Option<f64>,
        y: Option<f64>,
        button: Button,
        double: bool,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String> {
        require_unlocked_screen()?;
        let (conn, _, root, area) = connect()?;
        let at = match (x, y) {
            (Some(x), Some(y)) => frame::on_desktop(x, y, &[area])?,
            (None, None) => {
                let (cx, cy, _) = cursor_pos()?;
                (cx, cy)
            }
            _ => return Err("Specify both x and y, or neither".into()),
        };
        let meant_full = receiver_at(at)?;
        let meant = (meant_full.0, meant_full.1);
        glide(at, check)?;
        let btn = match button {
            Button::Left => 1u8,
            Button::Right => 3u8,
        };
        for _ in 0..if double { 2 } else { 1 } {
            check()?;
            let (nx, ny, _) = cursor_pos()?;
            if frame::moved_away(at, (nx, ny)) {
                return Err(taken());
            }
            let now = receiver_at(at)?;
            still_there(meant, agreed, (now.0, now.1))?;
            {
                let _guard = InjectGuard::enter();
                conn.xtest_fake_input(BUTTON_PRESS_EVENT, btn, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
                conn.flush().map_err(|e| e.to_string())?;
                sleep(HELD);
                conn.xtest_fake_input(BUTTON_RELEASE_EVENT, btn, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
                sync(&conn)?;
            }
            sleep(BETWEEN_CLICKS);
        }
        Ok(())
    }

    /// Sends X11 mouse wheel scroll clicks (`btn`: 4=up, 5=down, 6=left, 7=right) at `(x, y)`
    /// after verifying window ownership and target window identity.
    pub(crate) fn scroll_at(
        x: f64,
        y: f64,
        x11_button: u8,
        notches: u8,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String> {
        require_unlocked_screen()?;
        let (conn, _, root, area) = connect()?;
        let at = frame::on_desktop(x, y, &[area])?;
        let meant_full = receiver_at(at)?;
        let meant = (meant_full.0, meant_full.1);
        glide(at, check)?;
        for _ in 0..notches {
            check()?;
            let (nx, ny, _) = cursor_pos()?;
            if frame::moved_away(at, (nx, ny)) {
                return Err(taken());
            }
            let now = receiver_at(at)?;
            still_there(meant, agreed, (now.0, now.1))?;
            {
                let _guard = InjectGuard::enter();
                conn.xtest_fake_input(BUTTON_PRESS_EVENT, x11_button, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
                conn.xtest_fake_input(
                    BUTTON_RELEASE_EVENT,
                    x11_button,
                    CURRENT_TIME,
                    root,
                    0,
                    0,
                    0,
                )
                .map_err(|e| e.to_string())?;
                sync(&conn)?;
            }
            sleep(Duration::from_millis(25));
        }
        Ok(())
    }

    /// For the programs to notice another meaning of a key.
    const REMAPPED: Duration = Duration::from_millis(20);

    fn find_keycode(
        min_kc: u8,
        per_kc: usize,
        keysyms: &[u32],
        target: u32,
    ) -> Option<(u8, bool)> {
        if per_kc == 0 {
            return None;
        }
        for (i, chunk) in keysyms.chunks(per_kc).enumerate() {
            let kc = min_kc.saturating_add(i as u8);
            if chunk.first().copied() == Some(target) {
                return Some((kc, false));
            }
            if chunk.get(1).copied() == Some(target) {
                return Some((kc, true));
            }
        }
        None
    }

    fn find_unused_keycode(min_kc: u8, per_kc: usize, keysyms: &[u32]) -> Option<u8> {
        if per_kc == 0 {
            return None;
        }
        for (i, chunk) in keysyms.chunks(per_kc).enumerate().rev() {
            if chunk.iter().all(|&s| s == 0) {
                return Some(min_kc.saturating_add(i as u8));
            }
        }
        None
    }

    pub(crate) fn send_keysym(conn: &RustConnection, root: xproto::Window, keysym: u32) -> Result<(), String> {
        let _guard = InjectGuard::enter();
        let min_kc = conn.setup().min_keycode;
        let max_kc = conn.setup().max_keycode;
        let count = max_kc.saturating_sub(min_kc).saturating_add(1);
        let map = conn
            .get_keyboard_mapping(min_kc, count)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let per = map.keysyms_per_keycode as usize;
        let shift_kc = find_keycode(min_kc, per, &map.keysyms, XK_SHIFT_L).map(|(kc, _)| kc);

        if let Some((kc, needs_shift)) = find_keycode(min_kc, per, &map.keysyms, keysym) {
            if needs_shift
                && let Some(sk) = shift_kc
            {
                conn.xtest_fake_input(KEY_PRESS_EVENT, sk, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
            }
            conn.xtest_fake_input(KEY_PRESS_EVENT, kc, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            conn.xtest_fake_input(KEY_RELEASE_EVENT, kc, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            if needs_shift
                && let Some(sk) = shift_kc
            {
                conn.xtest_fake_input(KEY_RELEASE_EVENT, sk, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
            }
            return sync(conn);
        }

        // Temporarily bind an unused keycode to this Unicode keysym (e.g. Polish diacritics).
        let Some(temp_kc) = find_unused_keycode(min_kc, per, &map.keysyms) else {
            return Err(tr!(
                "Nie udało się zmapować znaku Unicode na serwerze X11.",
                "Could not map the Unicode character on the X11 server."
            )
            .into());
        };
        let press = || -> Result<(), String> {
            conn.change_keyboard_mapping(1, temp_kc, 2, &[keysym, keysym])
                .map_err(|e| e.to_string())?;
            conn.flush().map_err(|e| e.to_string())?;
            sleep(REMAPPED);
            conn.xtest_fake_input(KEY_PRESS_EVENT, temp_kc, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            conn.xtest_fake_input(KEY_RELEASE_EVENT, temp_kc, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            conn.flush().map_err(|e| e.to_string())
        };
        let pressed = press();
        // The program looks the letter up when it gets the key, not when the key is sent.
        sleep(REMAPPED);
        let _ = conn.change_keyboard_mapping(1, temp_kc, 2, &[0, 0]);
        let _ = sync(conn);
        pressed
    }

    pub(crate) fn type_text(text: &str, check: Check) -> Result<(), String> {
        if text.chars().count() > MAX_TYPED {
            return Err("Text is too long".into());
        }
        require_unlocked_screen()?;
        let (conn, _, root, _) = connect()?;
        let (win, pid, _) = front_window_raw()?;
        let pid = may_touch(pid)?;
        let mut place = None;
        for part in keys::parts(text) {
            // This may take a moment, so whether to go on and the window are looked at after it.
            keys::refuse_unless_field(focus(Some(pid), &mut place))?;
            check()?;
            let (now_win, now_pid, _) = front_window_raw()?;
            if now_win != win || now_pid != pid {
                return Err(tr!(
                    "Aktywne okno się zmieniło. Nic więcej nie wpisano.",
                    "The active window changed. Nothing more was typed."
                )
                .into());
            }
            for ch in part.chars() {
                check()?;
                send_keysym(&conn, root, char_to_keysym(ch))?;
            }
            if part.ends_with(['\t', '\n', '\r']) {
                sleep(MOVES_ON);
            }
        }
        Ok(())
    }

    pub(crate) fn press_key(combo: &str, check: Check) -> Result<(), String> {
        let (code, mods) = keys::parse_combo(combo)?;
        let mods = keys::for_pc(mods);
        let name = keys::key_name(combo);
        keys::refuse_stop_key(&name)?;
        let sym = x11_keysym(&name).ok_or_else(|| format!("Unknown key: {name}"))?;
        require_unlocked_screen()?;
        let (conn, _, root, _) = connect()?;
        let (win, pid, _) = front_window_raw()?;
        let pid = may_touch(pid)?;
        check()?;
        let (now_win, now_pid, _) = front_window_raw()?;
        if now_win != win || now_pid != pid {
            return Err(tr!(
                "Aktywne okno się zmieniło. Nic nie wykonano.",
                "The active window changed. Nothing was done."
            )
            .into());
        }
        let writes_paste = mods.ctrl && name == "v";
        if keys::writes(code, mods) || writes_paste {
            keys::refuse_unless_field(focus(Some(pid), &mut None))?;
        }
        send_combo(&conn, root, sym, mods)
    }

    /// The monitors of the desktop, which X11 shows as one large screen.
    pub(crate) fn monitors() -> Vec<Rect> {
        let Ok((conn, _, root, area)) = connect() else {
            return Vec::new();
        };
        let found: Vec<Rect> = conn
            .randr_get_monitors(root, true)
            .ok()
            .and_then(|cookie| cookie.reply().ok())
            .map(|reply| {
                reply
                    .monitors
                    .iter()
                    .map(|m| Rect { x: f64::from(m.x), y: f64::from(m.y), w: f64::from(m.width), h: f64::from(m.height) })
                    .filter(|m| m.w > 0. && m.h > 0.)
                    .collect()
            })
            .unwrap_or_default();
        if found.is_empty() { vec![area] } else { found }
    }

    /// Text of a phone is meant as written: Caps Lock is off while it is typed.
    pub(crate) fn without_caps_lock(
        conn: &RustConnection,
        root: xproto::Window,
        work: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        const XK_CAPS_LOCK: u32 = 0xFFE5;
        let on = conn
            .query_pointer(root)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?
            .mask
            .contains(KeyButMask::LOCK);
        if on {
            send_keysym(conn, root, XK_CAPS_LOCK)?;
        }
        let done = work();
        if on {
            send_keysym(conn, root, XK_CAPS_LOCK)?;
        }
        done
    }

    /// Presses a key with its modifiers, and lets all of them go.
    pub(crate) fn send_combo(
        conn: &RustConnection,
        root: xproto::Window,
        sym: u32,
        mods: keys::Modifiers,
    ) -> Result<(), String> {
        let min_kc = conn.setup().min_keycode;
        let max_kc = conn.setup().max_keycode;
        let count = max_kc.saturating_sub(min_kc).saturating_add(1);
        let map = conn
            .get_keyboard_mapping(min_kc, count)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let per = map.keysyms_per_keycode as usize;

        let mut mod_kcs = Vec::new();
        for (enabled, msym) in [
            (mods.ctrl, XK_CONTROL_L),
            (mods.shift, XK_SHIFT_L),
            (mods.alt, XK_ALT_L),
        ] {
            if enabled {
                // Without its modifier the key would mean something else.
                let (kc, _) = find_keycode(min_kc, per, &map.keysyms, msym)
                    .ok_or("This keyboard has no such modifier key")?;
                mod_kcs.push(kc);
            }
        }
        let _guard = InjectGuard::enter();
        let press = || -> Result<(), String> {
            for &kc in &mod_kcs {
                conn.xtest_fake_input(KEY_PRESS_EVENT, kc, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
            }
            send_keysym(conn, root, sym)
        };
        let pressed = press();
        // Whatever went wrong, no modifier stays pressed.
        for &kc in mod_kcs.iter().rev() {
            let _ = conn.xtest_fake_input(KEY_RELEASE_EVENT, kc, CURRENT_TIME, root, 0, 0, 0);
        }
        sync(conn)?;
        pressed
    }
}

// ---------------------------------------------------------------------------
// X11 Screenshots (screen_capture, look_under_pointer, and computer_control)
// ---------------------------------------------------------------------------

fn encode_png_scaled(img: image::RgbaImage, max_edge: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let dyn_img = image::DynamicImage::ImageRgba8(img);
    let scaled = if dyn_img.width() > max_edge || dyn_img.height() > max_edge {
        dyn_img.thumbnail(max_edge, max_edge)
    } else {
        dyn_img
    };
    let w = scaled.width();
    let h = scaled.height();
    let mut out = std::io::Cursor::new(Vec::new());
    scaled
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let bytes = out.into_inner();
    if bytes.len() > MAX_CAPTURE_BYTES {
        return Err("Obraz ekranu jest za duży.".into());
    }
    Ok((bytes, w, h))
}

fn secret_on_screen_err() -> String {
    tr!(
        "Na ekranie jest menedżer haseł, więc Desk nie robi zdjęcia.",
        "A password manager is on the screen, so Desk takes no picture."
    )
    .into()
}

/// Captures a specific window belonging to `pid` on X11, scaled to `<= 1568px` and base64-encoded PNG.
/// Enforces unlock, timeout, size limits, and secret-window refusal.
pub(crate) fn capture_window_png(pid: u32, check: Check) -> Result<String, String> {
    if on_wayland() {
        return Err(wayland_unsupported_reason("capture"));
    }
    check()?;
    require_unlocked_screen()?;
    check_pid_allowed(pid)?;
    if x11::has_visible_secret_window()? {
        return Err(secret_on_screen_err());
    }
    let started = Instant::now();
    // Pick the active window if it belongs to `pid`, otherwise the topmost viewable client window of `pid`.
    let win = match x11::front_window_raw() {
        Ok((w, p, _)) if p == pid => w,
        _ => x11::list_client_windows()?
            .into_iter()
            .find(|w| w.pid == pid && w.viewable)
            .map(|w| w.window)
            .ok_or("Nie można jednoznacznie wskazać okna do zrzutu.")?,
    };
    let (wx, wy, ww, wh) = x11::window_bounds(win)?;
    check()?;
    if started.elapsed() > CAPTURE_LIMIT {
        return Err("Zrzut okna przekroczył limit czasu.".into());
    }
    let (img, _) = x11::capture_region_rgba(wx, wy, ww, wh)?;
    check()?;
    if x11::has_visible_secret_window()? {
        return Err(secret_on_screen_err());
    }
    let (png, _, _) = encode_png_scaled(img, MAX_EDGE)?;
    check()?;
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(png))
}

/// Captures the X11 screen for `screen::look` / `screen_capture`.
pub(crate) fn capture_screen(support: &Path, whole: bool, check: Check) -> Result<Capture, String> {
    if on_wayland() {
        return Err(wayland_unsupported_reason("capture"));
    }
    require_unlocked_screen()?;
    let edge = if whole { WHOLE_EDGE } else { MAX_EDGE };
    capture::run_capture_with_fence(support, check, |path| {
        check()?;
        if x11::has_visible_secret_window()? {
            return Err(secret_on_screen_err());
        }
        let (_, _, _, screen_rect) = x11::connect()?;
        let front = x11::front_window_raw().ok();
        let front_bounds = front
            .as_ref()
            .and_then(|(w, _, _)| x11::window_bounds(*w).ok())
            .map(|(x, y, w, h)| Rect {
                x: f64::from(x),
                y: f64::from(y),
                w: f64::from(w),
                h: f64::from(h),
            });
        let (_, area) = if whole {
            frame::whole(front_bounds, &[screen_rect])
        } else {
            frame::view(front_bounds, &[screen_rect])
        }
        .ok_or("Brak ekranu X11.")?;
        let (img, captured) = x11::capture_region_rgba(
            area.x.round() as i32,
            area.y.round() as i32,
            area.w.round().max(1.0) as u32,
            area.h.round().max(1.0) as u32,
        )?;
        check()?;
        if x11::has_visible_secret_window()? {
            return Err(secret_on_screen_err());
        }
        let (png, width, height) = encode_png_scaled(img, edge)?;
        fs::write(path, &png).map_err(|e| e.to_string())?;
        let (target_app, target_window, target_id) = match front {
            Some((w, p, title)) if p != 0 => (Some(process_name(p)), Some(title), Some(i64::from(w))),
            _ => (None, None, None),
        };
        use base64::Engine;
        Ok(Capture {
            path: path.display().to_string(),
            width,
            height,
            screen_x: captured.x,
            screen_y: captured.y,
            screen_width: captured.w,
            screen_height: captured.h,
            png_base64: base64::engine::general_purpose::STANDARD.encode(&png),
            target_app,
            target_window,
            target_id,
        })
    })
}

/// Captures the X11 screen in memory around what the pointer is pointing at.
pub(crate) fn capture_under_pointer(check: Check) -> Result<Pointed, String> {
    if on_wayland() {
        return Err(wayland_unsupported_reason("capture"));
    }
    check()?;
    require_unlocked_screen()?;
    if x11::has_visible_secret_window()? {
        return Err(secret_on_screen_err());
    }
    let (px, py, _) = x11::cursor_pos()?;
    let (_, _, _, area) = x11::connect()?;
    let (img, captured) = x11::capture_region_rgba(
        area.x.round() as i32,
        area.y.round() as i32,
        area.w.round().max(1.0) as u32,
        area.h.round().max(1.0) as u32,
    )?;
    check()?;
    if x11::has_visible_secret_window()? {
        return Err(secret_on_screen_err());
    }
    let scaled = image::DynamicImage::ImageRgba8(img)
        .thumbnail(MAX_EDGE, MAX_EDGE)
        .to_rgb8();
    let mut jpeg = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(scaled)
        .write_to(&mut jpeg, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    let (app, window) = match x11::window_at(px, py) {
        Ok(f) => (f.app, f.window),
        Err(_) => (String::new(), String::new()),
    };
    Ok(Pointed {
        jpeg: jpeg.into_inner(),
        app,
        window,
        pointer: (
            ((px - captured.x) / captured.w.max(1.0)).clamp(0.0, 1.0),
            ((py - captured.y) / captured.h.max(1.0)).clamp(0.0, 1.0),
        ),
    })
}

fn front_via_atspi() -> Result<Front, String> {
    within(FIND, async {
        let a11y = AccessibilityConnection::new().await.map_err(|_| {
            tr!(
                "Ułatwienia dostępu AT-SPI są wyłączone — Desk nie widzi aktywnego okna.",
                "AT-SPI accessibility is disabled — Desk cannot see the active window."
            )
            .to_string()
        })?;
        let Some(win) = find_active_atspi_window(&a11y, None).await? else {
            return Err(tr!(
                "Nie można ustalić aktywnego okna. Nic nie wykonano.",
                "Cannot determine the active window. Nothing was done."
            )
            .into());
        };
        let pid = check_pid_allowed(win.pid)?;
        programs::may_touch(&win.app_name)?;
        Ok(Front {
            app: if win.app_name.is_empty() {
                process_name(pid)
            } else {
                win.app_name
            },
            window: win.window_title,
            id: Some(win.window_key as i64),
        })
    })
    .unwrap_or_else(|| Err(no_answer()))
}

impl ScreenPlatform for LinuxPlatform {
    fn supported(&self) -> bool {
        current_session() != LinuxSession::Unknown
    }

    fn permissions(&self) -> Permissions {
        let session = current_session();
        let atspi_ok = atspi_available();
        let x11_ok = session == LinuxSession::X11 && x11::x11_available();
        let xtest_ok = x11_ok && x11::xtest_available();
        permissions_for_linux(session, atspi_ok, xtest_ok, x11_ok)
    }

    fn require_access(&self) -> Result<(), String> {
        // To read. What presses and types is held by the guard (`guard::escape_is_heard`) and by X11 itself.
        let perms = self.permissions();
        if perms.capabilities.as_ref().is_some_and(|can| can.read) {
            return Ok(());
        }
        Err(perms.reason.unwrap_or_else(|| {
            tr!(
                "Brak wymaganych uprawnień na Linuksie.",
                "Required Linux screen permissions are missing."
            )
            .into()
        }))
    }

    fn front(&self) -> Result<Front, String> {
        match current_session() {
            LinuxSession::X11 => x11::front(),
            s if s.is_wayland() => front_via_atspi(),
            _ => Err(wayland_unsupported_reason("front")),
        }
    }

    fn window_box(&self, window: i64) -> Result<Option<Rect>, String> {
        if current_session() != LinuxSession::X11 {
            return Err(wayland_unsupported_reason("window_at"));
        }
        // A window that is gone is an error of the server.
        let bounds = u32::try_from(window).ok().and_then(|window| x11::window_bounds(window).ok());
        Ok(bounds.map(|(x, y, w, h)| Rect { x: f64::from(x), y: f64::from(y), w: f64::from(w), h: f64::from(h) }))
    }

    fn window_at(&self, _app: &AppHandle, x: f64, y: f64) -> Result<Front, String> {
        match current_session() {
            LinuxSession::X11 => x11::window_at(x, y),
            s if s.is_wayland() => Err(wayland_unsupported_reason("window_at")),
            _ => Err(wayland_unsupported_reason("window_at")),
        }
    }

    fn bring_forward(&self, window: Option<u64>) -> Result<bool, String> {
        if current_session() != LinuxSession::X11 {
            return Ok(false);
        }
        let Some(target) = window.and_then(|id| u32::try_from(id).ok()) else {
            // Find topmost viewable non-Desk window.
            for w in x11::list_client_windows()? {
                if w.viewable && check_pid_allowed(w.pid).is_ok() && !programs::closed(&process_name(w.pid)) {
                    x11::activate_window(w.window, w.pid)?;
                    return Ok(true);
                }
            }
            return Ok(false);
        };
        let (conn, _, _, _) = x11::connect()?;
        let pid = x11::window_pid(&conn, target);
        if check_pid_allowed(pid).is_err() || programs::closed(&process_name(pid)) {
            return Ok(false);
        }
        x11::activate_window(target, pid)?;
        Ok(true)
    }

    fn read_front_window(
        &self,
        limit: Duration,
        skip_app: Option<&str>,
    ) -> Result<Option<WindowRead>, String> {
        let x11 = current_session() == LinuxSession::X11;
        let front = if x11 {
            match x11::front_window_raw() {
                Ok((window, pid, _)) if pid != 0 && pid != std::process::id() => {
                    check_pid_privilege(pid)?;
                    Some((window, pid))
                }
                _ => return Ok(None),
            }
        } else {
            None
        };
        let skip = skip_app.map(str::to_owned);
        let read = within(FIND + limit, async move {
            let Ok(a11y) = AccessibilityConnection::new().await else {
                return Err(tr!(
                    "Ułatwienia dostępu AT-SPI są wyłączone, więc Desk nie może odczytać przycisków okna.",
                    "AT-SPI accessibility is disabled, so Desk cannot read window controls."
                )
                .to_string());
            };
            let Some(mut win) =
                find_active_atspi_window(&a11y, front.map(|(_, pid)| pid)).await?
            else {
                return Ok(None);
            };
            check_pid_privilege(win.pid)?;
            // A program may call itself anything, so the name of its file counts too.
            if programs::closed(&win.app_name) || programs::closed(&process_name(win.pid)) {
                return Ok(None);
            }
            if skip.as_deref() == Some(win.app_name.as_str()) {
                return Ok(None);
            }
            // A click is bound to the number that X11 gives the window, so the plan has to know that one.
            if let Some((window, _)) = front {
                win.window_key = u64::from(window);
            }
            let (raw, complete, places) = read_atspi_window_nodes(&a11y, &win, limit).await;
            Ok(Some((win, raw, complete, places)))
        });
        let Some((win, raw, complete, places)) = read.unwrap_or_else(|| Err(no_answer()))? else {
            return Ok(None);
        };
        // Another window has come to the front meanwhile.
        if front.is_some_and(|(window, _)| x11::front_window_raw().map(|now| now.0) != Ok(window)) {
            return Ok(None);
        }
        *node_cache().lock().unwrap_or_else(|e| e.into_inner()) = places;
        Ok(Some(WindowRead {
            app: win.app_name,
            view: build_view(win.window_key, win.window_title, win.modal, &raw, complete),
            lying: complete.then(|| lying(&raw)).flatten(),
        }))
    }

    fn ax_snapshot(&self) -> Result<Snapshot, String> {
        let Some(read) = self.read_front_window(Duration::from_secs(2), None)? else {
            return Err(tr!(
                "Nie można ustalić aktywnego okna. Nic nie wykonano.",
                "Cannot determine the active window. Nothing was done."
            )
            .into());
        };
        let title = read
            .view
            .windows
            .first()
            .map(|w| w.title.clone())
            .unwrap_or_default();
        let elements = read
            .view
            .things
            .iter()
            .filter(|t| !t.secure && t.role != "AXTabGroup" && t.rect.w > 0.0 && t.rect.h > 0.0)
            .take(MAX_AX_ELEMENTS)
            .enumerate()
            .map(|(i, t)| Element {
                id: format!("e{}", i + 1),
                role: t.role.clone(),
                title: t.names.first().cloned().unwrap_or_default(),
                x: t.rect.x,
                y: t.rect.y,
                w: t.rect.w,
                h: t.rect.h,
            })
            .collect();
        Ok(Snapshot {
            app: read.app,
            window: title,
            elements,
        })
    }

    fn move_to(&self, x: f64, y: f64, check: Check) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::move_to(x, y, check),
            _ => Err(wayland_read_only_reason()),
        }
    }

    fn click(
        &self,
        _app: &AppHandle,
        x: Option<f64>,
        y: Option<f64>,
        button: Button,
        double: bool,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::click(x, y, button, double, agreed, check),
            _ => Err(wayland_read_only_reason()),
        }
    }

    fn invoke_control(
        &self,
        _app: &AppHandle,
        key: u64,
        _center: (f64, f64),
        check: Check,
    ) -> Result<bool, String> {
        // Without the number of the window the click itself has to find out who gets it.
        if current_session() != LinuxSession::X11 {
            return Ok(false);
        }
        require_unlocked_screen()?;
        x11::front()?;
        check()?;
        // After a press nobody answered: it may have worked, so it is not repeated.
        within(PRESS_LIMIT, atspi_invoke(key)).unwrap_or(Ok(true))
    }

    fn presses(&self, key: u64) -> Result<bool, String> {
        within(PRESS_LIMIT, atspi_presses(key)).unwrap_or_else(|| Err(no_answer()))
    }

    fn type_text(&self, text: &str, check: Check) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::type_text(text, check),
            _ => Err(wayland_read_only_reason()),
        }
    }

    fn press_key(&self, combo: &str, check: Check) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::press_key(combo, check),
            _ => Err(wayland_read_only_reason()),
        }
    }

    fn desk_is_frontmost(&self) -> bool {
        match current_session() {
            LinuxSession::X11 => x11::desk_is_frontmost(),
            s if s.is_wayland() => within(FIND, async {
                let a11y = AccessibilityConnection::new().await.ok()?;
                find_active_atspi_window(&a11y, None).await.ok()
            })
            .flatten()
            .is_some_and(|window| window.is_none()),
            _ => false,
        }
    }

    fn activity(&self) -> Result<Activity, String> {
        match current_session() {
            LinuxSession::X11 => {
                let (x, y, held) = x11::cursor_pos()?;
                // Zero would mean that the person has just touched something, all the time. Unknown: only the pointer tells.
                let idle = x11::idle_ms().map_or(NOT_TOLD, |ms| f64::from(ms) / 1000.0);
                Ok(Activity {
                    x,
                    y,
                    key_idle_secs: idle,
                    click_idle_secs: idle,
                    scroll_idle_secs: idle,
                    held,
                })
            }
            _ => Err(wayland_unsupported_reason("activity")),
        }
    }

    fn idle_secs(&self) -> u64 {
        if current_session() != LinuxSession::X11 {
            return 0;
        }
        x11::idle_ms().map_or(0, |ms| u64::from(ms) / 1000)
    }
}
