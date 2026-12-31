//! Linux X11 adapter for `computer_control` (AT-SPI2 element tree + X11 window capture + XTest/AT-SPI actions).
//! Wayland is safely refused as read-only with a clear explanation.
use super::*;
use crate::screen::{
    Button, keys,
    linux::{
        FIND, ONE_CONTROL, ONE_PROGRAM, accessible, atspi_available, atspi_invoke_at,
        bus_pid, capture_window_png, check_pid_allowed, current_session, extents,
        find_atspi_window, map_role, on_wayland, process_name, require_unlocked_screen, within,
        x11,
    },
    linux_logic::{
        AtspiRole, LinuxSession, map_atspi_role, match_linux_app_id, wayland_read_only_reason,
    },
    programs,
};
use atspi::{
    AccessibilityConnection, Interface, Role, State,
    proxy::{accessible::ObjectRefExt, component::ComponentProxy},
};
use std::collections::VecDeque;

const OBSERVE_LIMIT: Duration = Duration::from_secs(3);
const MAX_OBSERVE_NODES: usize = 600;
const MAX_OBSERVE_DEPTH: usize = 16;
const PRESS_LIMIT: Duration = Duration::from_secs(2);

struct NodeRef {
    bus: String,
    path: String,
    secure: bool,
}

fn ensure_x11() -> Result<(), String> {
    if on_wayland() {
        return Err(wayland_read_only_reason());
    }
    if current_session() != LinuxSession::X11 {
        return Err(tr!(
            "Nie wykryto sesji graficznej X11. Sterowanie komputerem na Linuksie wymaga X11.",
            "No X11 graphical session was detected. Computer control on Linux requires X11."
        )
        .into());
    }
    Ok(())
}

fn app_disallowed(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty() && (native::protected_app(trimmed) || programs::closed(trimmed))
}

fn protected_err() -> String {
    tr!(
        "Ta aplikacja jest wyłączona ze sterowania (dane poufne, uprawnienia lub terminal).",
        "This application is excluded from control (sensitive data, privileges, or terminal)."
    )
    .into()
}

pub fn permissions() -> Permissions {
    if current_session() != LinuxSession::X11 {
        return Permissions {
            supported: false,
            accessibility: false,
            screen_recording: false,
        };
    }
    let x11_ok = x11::x11_available();
    let xtest_ok = x11_ok && x11::xtest_available();
    let atspi_ok = atspi_available();
    Permissions {
        supported: true,
        accessibility: atspi_ok && xtest_ok,
        screen_recording: x11_ok,
    }
}

pub fn target(id: &str) -> Result<Target, String> {
    ensure_x11()?;
    require_unlocked_screen()?;
    if native::protected_app(id) || programs::closed(id) {
        return Err(protected_err());
    }
    let self_pid = std::process::id();

    // 1. Check X11 managed client windows (active window first, then stacking topmost first).
    let mut windows = x11::list_client_windows()?;
    if let Ok((active_win, _, _)) = x11::front_window_raw()
        && let Some(pos) = windows.iter().position(|w| w.window == active_win)
    {
        let active = windows.remove(pos);
        windows.insert(0, active);
    }
    for w in &windows {
        if w.pid == 0 || w.pid == self_pid {
            continue;
        }
        let proc_name = process_name(w.pid);
        let wm_pair = w.wm_class.as_ref().map(|(a, b)| (a.as_str(), b.as_str()));
        if !match_linux_app_id(id, w.gtk_app_id.as_deref(), wm_pair, &proc_name, None) {
            continue;
        }
        // Refuse if any identifier of this process is protected, Desk, secret, or root/elevated.
        if app_disallowed(&proc_name)
            || w.gtk_app_id.as_deref().is_some_and(app_disallowed)
            || w.wm_class
                .as_ref()
                .is_some_and(|(a, b)| app_disallowed(a) || app_disallowed(b))
        {
            return Err(protected_err());
        }
        let pid = check_pid_allowed(w.pid)?;
        let name = if !w.title.trim().is_empty() {
            w.title.clone()
        } else if !proc_name.is_empty() {
            proc_name
        } else {
            id.to_string()
        };
        return Ok(Target {
            app: id.into(),
            name,
            pid: pid as i32,
        });
    }

    // 2. Fallback: match AT-SPI registered applications by app name or /proc/<pid>/comm.
    let want = id.to_string();
    let found = within(FIND, async move {
        let a11y = AccessibilityConnection::new().await.ok()?;
        let conn = a11y.connection();
        let root = a11y.root_accessible_on_registry().await.ok()?;
        let apps = root.get_children().await.ok()?;
        for app_ref in apps {
            let Some(bus) = app_ref.name_as_str().filter(|_| !app_ref.is_null()) else {
                continue;
            };
            let Some(pid) = bus_pid(conn, bus)
                .await
                .filter(|&p| p != 0 && p != self_pid)
            else {
                continue;
            };
            let proc_name = process_name(pid);
            let atspi_name = tokio::time::timeout(ONE_PROGRAM, async {
                let proxy = app_ref.as_accessible_proxy(conn).await.ok()?;
                proxy.name().await.ok()
            })
            .await
            .ok()
            .flatten();
            if match_linux_app_id(&want, None, None, &proc_name, atspi_name.as_deref()) {
                return Some((pid, proc_name, atspi_name.unwrap_or_default()));
            }
        }
        None
    })
    .flatten();

    if let Some((pid, proc_name, atspi_name)) = found {
        if app_disallowed(&proc_name) || app_disallowed(&atspi_name) {
            return Err(protected_err());
        }
        let pid = check_pid_allowed(pid)?;
        let name = if !atspi_name.trim().is_empty() {
            atspi_name
        } else if !proc_name.is_empty() {
            proc_name
        } else {
            id.to_string()
        };
        return Ok(Target {
            app: id.into(),
            name,
            pid: pid as i32,
        });
    }

    Err("Aplikacja nie jest otwarta. Poproś o akcję open z jej identyfikatorem.".into())
}

fn verify_target(target: &Target) -> Result<u32, String> {
    ensure_x11()?;
    require_unlocked_screen()?;
    if native::protected_app(&target.app) || programs::closed(&target.app) {
        return Err(protected_err());
    }
    let pid = u32::try_from(target.pid)
        .ok()
        .filter(|&p| p > 0)
        .ok_or("Nieprawidłowy identyfikator procesu docelowego.")?;
    let pid = check_pid_allowed(pid)?;
    let proc_name = process_name(pid);
    if app_disallowed(&proc_name) {
        return Err(protected_err());
    }
    Ok(pid)
}

fn is_exposed_role(role: &str) -> bool {
    matches!(
        role,
        "AXButton"
            | "AXLink"
            | "AXTextField"
            | "AXTextArea"
            | "AXCheckBox"
            | "AXRadioButton"
            | "AXMenuItem"
            | "AXComboBox"
            | "AXTab"
            | "AXScrollArea"
            | "AXStaticText"
            | "AXWebArea"
    )
}

fn tree(target: &Target) -> Result<(Vec<(NodeRef, Element)>, bool), String> {
    let pid = verify_target(target)?;
    // Re-check that the target app is still the same process.
    if self::target(&target.app).map(|t| t.pid) != Ok(target.pid) {
        return Err("Aplikacja zmieniła się. Odczytaj ją ponownie.".into());
    }
    let read = within(FIND + OBSERVE_LIMIT, async move {
        let a11y = AccessibilityConnection::new().await.map_err(|_| {
            tr!(
                "Ułatwienia dostępu AT-SPI są wyłączone — nie można odczytać kontrolek aplikacji.",
                "AT-SPI accessibility is disabled — cannot read application controls."
            )
            .to_string()
        })?;
        let win = find_atspi_window(&a11y, Some(pid), true)
            .await?
            .ok_or("Aplikacja nie udostępnia okna przez Dostępność (AT-SPI).")?;
        let conn = a11y.connection();
        let until = Instant::now() + OBSERVE_LIMIT;
        let mut queue: VecDeque<(String, String, String, usize)> = VecDeque::new();
        queue.push_back((win.bus.clone(), win.path.clone(), "0".into(), 0));
        let mut items = Vec::new();
        let mut secure = false;
        let mut count = 0usize;

        while let Some((bus, path, id, depth)) = queue.pop_front() {
            count += 1;
            let left = until.saturating_duration_since(Instant::now());
            if count > MAX_OBSERVE_NODES || left.is_zero() {
                return Err("Odczyt aplikacji trwa zbyt długo. Spróbuj ponownie.".into());
            }
            let Ok(Ok(proxy)) = tokio::time::timeout(left.min(ONE_CONTROL), accessible(conn, &bus, &path)).await else {
                continue;
            };
            let Ok((role_res, states_res, ifaces_res, name_res, desc_res)) = tokio::time::timeout(
                left.min(ONE_CONTROL),
                async {
                    tokio::join!(
                        proxy.get_role(),
                        proxy.get_state(),
                        proxy.get_interfaces(),
                        proxy.name(),
                        proxy.description(),
                    )
                },
            )
            .await
            else {
                continue;
            };
            let Ok(raw_role) = role_res else { continue };
            let Ok(states) = states_res else { continue };
            if !states.contains(State::Showing) {
                continue;
            }
            let mapped = map_role(raw_role);
            if mapped == AtspiRole::PasswordText || raw_role == Role::PasswordText {
                secure = true;
                continue;
            }
            let enabled = states.contains(State::Enabled) && states.contains(State::Sensitive);
            let ifaces = ifaces_res.unwrap_or_default();
            if enabled
                && let Some(ax_role) = map_atspi_role(mapped)
                && is_exposed_role(ax_role)
                && ifaces.contains(Interface::Component)
                && let Ok(Ok((x, y, w, h))) =
                    tokio::time::timeout(left.min(ONE_CONTROL), extents(conn, &bus, &path)).await
                && w > 0
                && h > 0
            {
                let mut title = name_res.unwrap_or_default().trim().to_string();
                if title.is_empty() {
                    title = desc_res.unwrap_or_default().trim().to_string();
                }
                // Field contents are never collected; only static labels may expose their text.
                items.push((
                    NodeRef {
                        bus: bus.clone(),
                        path: path.clone(),
                        secure: false,
                    },
                    Element {
                        id: id.clone(),
                        role: ax_role.into(),
                        title: title.chars().take(240).collect(),
                        x: f64::from(x),
                        y: f64::from(y),
                        w: f64::from(w),
                        h: f64::from(h),
                    },
                ));
            }
            if depth < MAX_OBSERVE_DEPTH
                && let Ok(Ok(children)) =
                    tokio::time::timeout(left.min(ONE_CONTROL), proxy.get_children()).await
            {
                for (i, child) in children.into_iter().enumerate().take(200) {
                    if child.is_null() {
                        continue;
                    }
                    let Some(cbus) = child.name_as_str() else {
                        continue;
                    };
                    queue.push_back((
                        cbus.to_string(),
                        child.path_as_str().to_string(),
                        format!("{id}.{i}"),
                        depth + 1,
                    ));
                }
            }
        }
        Ok((items, secure))
    });
    read.unwrap_or_else(|| Err("Odczyt aplikacji przekroczył limit czasu. Spróbuj ponownie.".into()))
}

pub fn observe(
    target: &Target,
    screenshot: bool,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(Vec<Element>, Option<String>), String> {
    check()?;
    let pid = verify_target(target)?;
    let (items, secure) = tree(target)?;
    check()?;
    let image = if screenshot {
        if secure {
            return Err("Okno zawiera pole chronione. Zrzut jest zablokowany.".into());
        }
        Some(capture_window_png(pid, check)?)
    } else {
        None
    };
    check()?;
    Ok((items.into_iter().map(|(_, e)| e).collect(), image))
}

fn focus_target_window(pid: u32, check: &dyn Fn() -> Result<(), String>) -> Result<i64, String> {
    check()?;
    require_unlocked_screen()?;
    check_pid_allowed(pid)?;
    let win = match x11::front_window_raw() {
        Ok((w, p, _)) if p == pid => w,
        _ => {
            let found = x11::list_client_windows()?
                .into_iter()
                .find(|w| w.pid == pid && w.viewable)
                .map(|w| w.window)
                .ok_or("Okno aplikacji docelowej nie jest widoczne na ekranie.")?;
            x11::activate_window(found, pid)?;
            found
        }
    };
    check()?;
    Ok(i64::from(win))
}

fn verify_point_owner(at: (f64, f64), expected_pid: u32, expected_win: i64) -> Result<(), String> {
    let (pid, win, _) = x11::receiver_at(at)?;
    if pid as u32 != expected_pid || win != expected_win {
        return Err(tr!(
            "Nad tym elementem leży inne okno. Desk nic nie wykonał.",
            "Another window lies over this element. Desk did nothing."
        )
        .into());
    }
    Ok(())
}

fn element_matches(now: &Element, expected: &Element) -> bool {
    now.id == expected.id
        && now.role == expected.role
        && now.title == expected.title
        && (now.x - expected.x).abs() <= 2.0
        && (now.y - expected.y).abs() <= 2.0
        && (now.w - expected.w).abs() <= 2.0
        && (now.h - expected.h).abs() <= 2.0
}

fn grab_atspi_focus(bus: &str, path: &str) -> bool {
    let bus = bus.to_string();
    let path = path.to_string();
    within(Duration::from_millis(800), async move {
        let a11y = AccessibilityConnection::new().await.ok()?;
        let comp = ComponentProxy::builder(a11y.connection())
            .destination(bus)
            .ok()?
            .path(path)
            .ok()?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await
            .ok()?;
        comp.grab_focus().await.ok()
    })
    .flatten()
    .unwrap_or(false)
}

pub fn act(plan: &Plan, check: &dyn Fn() -> Result<(), String>) -> Result<Value, String> {
    check()?;
    ensure_x11()?;
    require_unlocked_screen()?;

    if let Action::Open { app } = &plan.action {
        if native::protected_app(app) || programs::closed(app) {
            return Err(protected_err());
        }
        if app.starts_with('-') || app.contains('/') || app.contains('\\') || app.contains("..") {
            return Err("Podaj identyfikator aplikacji, nie ścieżkę ani polecenie.".into());
        }
        check()?;
        let status = crate::background::command("gtk-launch")
            .arg(app)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|e| format!("Nie można uruchomić aplikacji ({e})."))?;
        return if status.success() {
            Ok(json!({"ok": true, "via": "gtk-launch", "app": app}))
        } else {
            Err("Nie można otworzyć aplikacji.".into())
        };
    }

    let pid = verify_target(&plan.target)?;
    let (items, _) = tree(&plan.target)?;
    let expected = plan.element.as_ref().ok_or("Brak elementu.")?;
    let (node, current) = items
        .into_iter()
        .find(|(_, e)| element_matches(e, expected))
        .ok_or("Element zmienił się. Odczytaj aplikację ponownie.")?;
    if node.secure {
        return Err(keys::refuse_unless_field(keys::Focus::Secret).unwrap_err());
    }
    check()?;

    let center = (
        (current.x + current.w / 2.0).round(),
        (current.y + current.h / 2.0).round(),
    );

    match &plan.action {
        Action::Click { .. } => {
            // Prefer background AT-SPI action for non-text controls so the cursor is not taken over.
            if !matches!(expected.role.as_str(), "AXTextField" | "AXTextArea") {
                let bus = node.bus.clone();
                let path = node.path.clone();
                if within(PRESS_LIMIT, async move { atspi_invoke_at(&bus, &path).await })
                    .unwrap_or(Ok(false))?
                {
                    return Ok(json!({"ok": true, "via": "accessibility", "app": plan.target.app}));
                }
            }
            let win_id = focus_target_window(pid, check)?;
            verify_point_owner(center, pid, win_id)?;
            x11::click(Some(center.0), Some(center.1), Button::Left, false, Some(win_id), check)?;
            Ok(json!({"ok": true, "via": "x11", "app": plan.target.app}))
        }
        Action::DoubleClick { .. } => {
            let win_id = focus_target_window(pid, check)?;
            verify_point_owner(center, pid, win_id)?;
            x11::click(Some(center.0), Some(center.1), Button::Left, true, Some(win_id), check)?;
            Ok(json!({"ok": true, "via": "x11", "app": plan.target.app}))
        }
        Action::RightClick { .. } => {
            let win_id = focus_target_window(pid, check)?;
            verify_point_owner(center, pid, win_id)?;
            x11::click(Some(center.0), Some(center.1), Button::Right, false, Some(win_id), check)?;
            Ok(json!({"ok": true, "via": "x11", "app": plan.target.app}))
        }
        Action::Focus { .. } => {
            let win_id = focus_target_window(pid, check)?;
            if !grab_atspi_focus(&node.bus, &node.path) {
                verify_point_owner(center, pid, win_id)?;
                x11::click(Some(center.0), Some(center.1), Button::Left, false, Some(win_id), check)?;
            }
            Ok(json!({"ok": true, "via": "focus", "app": plan.target.app}))
        }
        Action::Type { text, .. } => {
            if !matches!(expected.role.as_str(), "AXTextField" | "AXTextArea") {
                return Err("To nie jest zwykłe pole tekstowe.".into());
            }
            let win_id = focus_target_window(pid, check)?;
            if !grab_atspi_focus(&node.bus, &node.path) {
                verify_point_owner(center, pid, win_id)?;
                x11::click(Some(center.0), Some(center.1), Button::Left, false, Some(win_id), check)?;
            } else {
                std::thread::sleep(Duration::from_millis(60));
            }
            check()?;
            // x11::type_text enforces require_unlocked_screen, active window PID, and refuse_unless_field.
            x11::type_text(text, check)?;
            Ok(json!({"ok": true, "via": "x11", "app": plan.target.app}))
        }
        Action::Key { key, .. } => {
            let _ = keys::parse_combo(key)?;
            keys::refuse_stop_key(&keys::key_name(key))?;
            let _win_id = focus_target_window(pid, check)?;
            check()?;
            x11::press_key(key, check)?;
            Ok(json!({"ok": true, "via": "x11", "app": plan.target.app}))
        }
        Action::Scroll { direction, .. } => {
            let win_id = focus_target_window(pid, check)?;
            verify_point_owner(center, pid, win_id)?;
            let btn = match direction {
                Direction::Up => 4u8,
                Direction::Down => 5u8,
                Direction::Left => 6u8,
                Direction::Right => 7u8,
            };
            x11::scroll_at(center.0, center.1, btn, 3, Some(win_id), check)?;
            Ok(json!({"ok": true, "via": "x11", "app": plan.target.app}))
        }
        Action::Observe { .. } | Action::Open { .. } => Err("Nieobsługiwana czynność.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_linux_password_managers_terminals_and_desk() {
        for app in [
            "keepassxc",
            "gnome-secrets",
            "seahorse",
            "polkit-gnome-authentication-agent-1",
            "gnome-terminal",
            "konsole",
            "alacritty",
            "kitty",
            "desk",
            "local.desk2.app",
            "gnome-control-center",
        ] {
            assert!(app_disallowed(app), "expected disallowed: {app}");
        }
        for app in ["org.gnome.TextEditor", "gedit", "firefox", "libreoffice-writer"] {
            assert!(!app_disallowed(app), "expected allowed: {app}");
        }
    }

    #[test]
    fn element_match_accepts_subpixel_jitter_and_rejects_changes() {
        let a = Element {
            id: "0.1".into(),
            role: "AXButton".into(),
            title: "Zapisz".into(),
            x: 100.0,
            y: 50.0,
            w: 80.0,
            h: 32.0,
        };
        assert!(element_matches(&a, &Element { x: 101.0, y: 49.0, ..a.clone() }));
        assert!(!element_matches(&a, &Element { title: "Usuń".into(), ..a.clone() }));
        assert!(!element_matches(&a, &Element { x: 140.0, ..a.clone() }));
        assert!(!element_matches(&a, &Element { id: "0.2".into(), ..a.clone() }));
    }

    /// Live X11 + AT-SPI2 + GTK3 end-to-end trial (run on Linux with Xvfb + openbox + at-spi):
    /// Env vars:
    /// - `DESK_X11_TRIAL_APP`: app id of the GTK3 test window
    /// - `DESK_X11_TRIAL_STATE`: JSON file written by the GTK3 test app on events
    /// - `DESK_X11_TRIAL_CMD`: command file watched by the GTK3 test app (e.g. "show_password")
    /// - `DESK_X11_TRIAL_ROOT_PID`: optional PID of a root-owned X11 window
    /// - `DESK_X11_TRIAL_ROOT_APP`: optional app id of the root-owned X11 window
    #[test]
    #[ignore = "live X11 + AT-SPI trial against a real GTK3 window"]
    fn live_x11_end_to_end() {
        let app_id = std::env::var("DESK_X11_TRIAL_APP").expect("DESK_X11_TRIAL_APP");
        let state_path = std::env::var("DESK_X11_TRIAL_STATE").expect("DESK_X11_TRIAL_STATE");
        let cmd_path = std::env::var("DESK_X11_TRIAL_CMD").expect("DESK_X11_TRIAL_CMD");

        let read_state = || -> serde_json::Value {
            let raw = std::fs::read_to_string(&state_path).unwrap_or_else(|_| "{}".into());
            serde_json::from_str(&raw).unwrap_or_else(|_| json!({}))
        };
        let wait_for = |label: &str, pred: &dyn Fn(&serde_json::Value) -> bool| {
            let until = Instant::now() + Duration::from_secs(5);
            loop {
                let s = read_state();
                if pred(&s) {
                    return s;
                }
                assert!(Instant::now() < until, "timed out waiting for {label}; last state: {s}");
                std::thread::sleep(Duration::from_millis(80));
            }
        };

        // 1. Permissions on live X11
        let cp = permissions();
        assert!(cp.supported && cp.accessibility && cp.screen_recording, "computer perms: {cp:?}");
        let sp = crate::screen::platform::backend().permissions();
        assert!(sp.supported && sp.accessibility && sp.screen_recording && sp.session == Some("x11"), "screen perms: {sp:?}");
        eprintln!("[LIVE] permissions OK: computer={cp:?} screen={sp:?}");

        // 2. Target discovery
        let tgt = target(&app_id).expect("target GTK app");
        assert!(tgt.pid > 0);
        eprintln!("[LIVE] target OK: {tgt:?}");

        // 3. Observe AT-SPI tree + X11 window PNG screenshot
        let (elements, img) = observe(&tgt, true, &|| Ok(())).expect("observe with screenshot");
        assert!(!elements.is_empty(), "expected AT-SPI elements");
        let b64 = img.expect("expected screenshot base64");
        use base64::Engine;
        let png = base64::engine::general_purpose::STANDARD.decode(&b64).expect("valid base64");
        let (pw, ph) = crate::screen::capture::png_size(&png).expect("valid PNG header");
        assert!(pw >= 100 && ph >= 100, "unexpected PNG dimensions: {pw}x{ph}");
        let decoded = image::load_from_memory(&png).expect("decodable PNG").to_rgba8();
        let non_black = decoded.pixels().any(|p| p[0] > 0 || p[1] > 0 || p[2] > 0);
        assert!(non_black, "screenshot PNG must not be all black");
        eprintln!("[LIVE] observe + window PNG OK: {} elements, {}x{} ({} bytes)", elements.len(), pw, ph, png.len());

        // 4. Full screen capture via screen::linux::capture_screen
        let tmp = tempfile::tempdir().unwrap();
        let cap = crate::screen::linux::capture_screen(tmp.path(), false, &|| Ok(())).expect("screen capture");
        assert!(cap.width >= 100 && cap.height >= 100 && !cap.png_base64.is_empty());
        eprintln!("[LIVE] screen capture OK: {}x{}", cap.width, cap.height);

        // 5. Click button ("Zapisz")
        let save_btn = elements
            .iter()
            .find(|e| e.role == "AXButton" && e.title.contains("Zapisz"))
            .unwrap_or_else(|| panic!("Zapisz button not found in {elements:?}"))
            .clone();
        let click_res = act(
            &Plan {
                action: Action::Click { observation: "obs".into(), element: save_btn.id.clone() },
                target: tgt.clone(),
                element: Some(save_btn.clone()),
            },
            &|| Ok(()),
        )
        .expect("click Zapisz");
        let st = wait_for("button click", &|s| s["clicks"].as_u64().unwrap_or(0) >= 1);
        eprintln!("[LIVE] click OK: {click_res} state={st}");

        // 6. Type Polish UTF-8 text "zażółć gęślą jaźń" into text field
        let (elements, _) = observe(&tgt, false, &|| Ok(())).expect("re-observe");
        let entry = elements
            .iter()
            .find(|e| matches!(e.role.as_str(), "AXTextField" | "AXTextArea"))
            .unwrap_or_else(|| panic!("text entry not found in {elements:?}"))
            .clone();
        let polish = "zażółć gęślą jaźń";
        let type_res = act(
            &Plan {
                action: Action::Type { observation: "obs".into(), element: entry.id.clone(), text: polish.into() },
                target: tgt.clone(),
                element: Some(entry.clone()),
            },
            &|| Ok(()),
        )
        .expect("type Polish UTF-8");
        let st = wait_for("Polish text", &|s| s["text"].as_str() == Some(polish));
        eprintln!("[LIVE] type Polish UTF-8 OK: {type_res} text={:?}", st["text"]);

        // 7. Right-click, double-click, scroll, and key shortcut
        let pad_btn = elements
            .iter()
            .find(|e| e.role == "AXButton" && e.title.contains("Obszar"))
            .unwrap_or(&save_btn)
            .clone();
        act(
            &Plan {
                action: Action::RightClick { observation: "obs".into(), element: pad_btn.id.clone() },
                target: tgt.clone(),
                element: Some(pad_btn.clone()),
            },
            &|| Ok(()),
        )
        .expect("right click");
        wait_for("right click", &|s| s["right_clicks"].as_u64().unwrap_or(0) >= 1);

        act(
            &Plan {
                action: Action::DoubleClick { observation: "obs".into(), element: pad_btn.id.clone() },
                target: tgt.clone(),
                element: Some(pad_btn.clone()),
            },
            &|| Ok(()),
        )
        .expect("double click");
        wait_for("double click", &|s| s["double_clicks"].as_u64().unwrap_or(0) >= 1);

        act(
            &Plan {
                action: Action::Scroll { observation: "obs".into(), element: pad_btn.id.clone(), direction: Direction::Down },
                target: tgt.clone(),
                element: Some(pad_btn.clone()),
            },
            &|| Ok(()),
        )
        .expect("scroll down");
        wait_for("scroll", &|s| s["scrolls"].as_u64().unwrap_or(0) >= 1);

        // Key combo (ctrl+a) succeeds; escape is refused
        act(
            &Plan {
                action: Action::Key { observation: "obs".into(), element: entry.id.clone(), key: "ctrl+a".into() },
                target: tgt.clone(),
                element: Some(entry.clone()),
            },
            &|| Ok(()),
        )
        .expect("key ctrl+a");
        assert!(
            Action::Key { observation: "obs".into(), element: entry.id.clone(), key: "escape".into() }
                .validate()
                .is_err(),
            "escape must be refused"
        );
        eprintln!("[LIVE] right-click, double-click, scroll, key OK");

        // 8. Refusal: own Desk process PID
        let self_err = check_pid_allowed(std::process::id()).unwrap_err();
        assert!(self_err.contains("Desk"), "own PID err: {self_err}");
        eprintln!("[LIVE] own Desk window refusal OK: {self_err}");

        // 9. Refusal: protected apps (password manager / terminal / Desk)
        for bad in ["keepassxc", "gnome-terminal", "desk", "1password"] {
            assert!(target(bad).is_err(), "protected app must fail: {bad}");
        }
        eprintln!("[LIVE] protected apps refusal OK");

        // 10. Refusal: root-owned window (if spawned by harness)
        if let Ok(rpid_s) = std::env::var("DESK_X11_TRIAL_ROOT_PID")
            && let Ok(rpid) = rpid_s.parse::<u32>()
        {
            let err = check_pid_allowed(rpid).unwrap_err();
            assert!(err.contains("root") || err.contains("uprawnien"), "root pid err: {err}");
            eprintln!("[LIVE] root window PID refusal OK: {err}");
        }
        if let Ok(rapp) = std::env::var("DESK_X11_TRIAL_ROOT_APP") {
            let err = target(&rapp).unwrap_err();
            assert!(err.contains("root") || err.contains("uprawnien"), "root app err: {err}");
            eprintln!("[LIVE] root window target refusal OK: {err}");
        }

        // 11. Refusal: password field (blocks both screenshot and typing)
        std::fs::write(&cmd_path, "show_password").unwrap();
        wait_for("password field shown", &|s| s["password_shown"].as_bool() == Some(true));
        let pwd_shot_err = observe(&tgt, true, &|| Ok(())).unwrap_err();
        assert!(pwd_shot_err.contains("chronione") || pwd_shot_err.contains("zablokowany"), "pwd shot err: {pwd_shot_err}");
        let pwd_type_err = x11::type_text("tajne123", &|| Ok(())).unwrap_err();
        assert!(pwd_type_err.contains("hasła") || pwd_type_err.contains("password"), "pwd type err: {pwd_type_err}");
        assert_eq!(read_state()["password_text"].as_str().unwrap_or(""), "", "nothing may be typed into password field");
        eprintln!("[LIVE] password field screenshot & typing refusal OK: shot={pwd_shot_err} | type={pwd_type_err}");

        // 12. Refusal: locked screen (harness activates mock org.freedesktop.ScreenSaver on session bus)
        if std::env::var("DESK_X11_TRIAL_LOCK_CMD").is_ok() {
            std::fs::write(&cmd_path, "lock_screen").unwrap();
            let until = Instant::now() + Duration::from_secs(5);
            while !crate::screen::linux::is_screen_locked() {
                assert!(Instant::now() < until, "mock screensaver did not become active");
                std::thread::sleep(Duration::from_millis(80));
            }
            let lock_err = require_unlocked_screen().unwrap_err();
            assert!(lock_err.contains("zablokowany") || lock_err.contains("locked"), "lock err: {lock_err}");
            let act_lock_err = observe(&tgt, false, &|| Ok(())).unwrap_err();
            assert!(act_lock_err.contains("zablokowany") || act_lock_err.contains("locked"), "act lock err: {act_lock_err}");
            eprintln!("[LIVE] locked screen refusal OK: {lock_err}");
        }
    }
}
