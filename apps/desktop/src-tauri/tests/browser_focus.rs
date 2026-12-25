//! Keyboard focus isolation for the built-in browser (native_browser.rs + browser_tool.rs).
//!
//! Runs a small offscreen macOS Accessory app with Desk's `main` webview and real child `WKWebView`
//! browser tabs, without activating the app or touching the owner's mouse/keyboard.
//! Verifies:
//! 1. While the user writes in Desk (`main` webview) or in another browser tab, agent actions
//!    (open, click, type, press, select, scroll, switch, close) and page autofocus/window.focus()
//!    never steal `NSWindow.firstResponder` and never activate the background app.
//! 2. Agent actions still work end-to-end (text typed, focus/blur/input/change events fired,
//!    select chosen, form submitted, scrolled).
//! 3. Explicit user actions (opening a tab, activating a tab, clicking inside a tab) still move
//!    `firstResponder` into the tab.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() {
    if std::env::var_os(mac::PORT).is_some() {
        mac::app();
    } else {
        mac::run();
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use desk_lib::{browser_tool, native_browser as pages, preview::Bounds};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags, NSEventType};
    use objc2_foundation::{NSPoint, NSString};
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};
    use tauri::webview::WebviewBuilder;
    use tauri::window::WindowBuilder;

    pub const PORT: &str = "DESK_FOCUS_TEST_PORT";
    /// Only stops a test that hangs.
    const PATIENCE: Duration = Duration::from_secs(180);

    // ── Local test server ───────────────────────────────────────────────────

    fn answer(mut stream: TcpStream) {
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
        let target = lines.next().and_then(|l| l.split(' ').nth(1).map(str::to_string)).unwrap_or_default();
        let (path, _) = target.split_once('?').unwrap_or((&target, ""));
        let body = match path {
            "/desk" => r#"<!doctype html><meta charset="utf-8"><title>Desk</title>
                <textarea id="chat" placeholder="Write here"></textarea>
                <script>
                  const c = document.getElementById('chat');
                  c.focus();
                </script>"#
                .to_string(),
            "/dialog-page" => r#"<!doctype html><meta charset="utf-8"><title>Dialog page</title>
                <style>
                  body { margin: 0; padding: 16px; font-family: sans-serif; }
                  dialog { padding: 16px; border: 1px solid #888; }
                </style>
                <button id="open-menu" type="button" aria-haspopup="menu">Menu</button>
                <div id="site-menu" role="menu" hidden>
                  <button id="mi-search" type="button" role="menuitem">Szukaj w ustawieniach</button>
                </div>
                <dialog id="search-dlg">
                  <form id="dlg-form" method="dialog">
                    <label for="dlg-search">Szukaj</label>
                    <input id="dlg-search" type="search" autofocus placeholder="Szukaj">
                    <button id="dlg-go" type="submit">Zastosuj</button>
                  </form>
                </dialog>
                <pre id="dlg-log"></pre>
                <script>
                  const dlog = [];
                  const dmark = (s) => { dlog.push(s); document.getElementById('dlg-log').textContent = dlog.join(','); };
                  const dlg = document.getElementById('search-dlg');
                  const inp = document.getElementById('dlg-search');
                  inp.addEventListener('focus', () => dmark('dlg:focus'));
                  inp.addEventListener('input', () => dmark('dlg:input:' + inp.value));
                  document.getElementById('dlg-form').addEventListener('submit', (e) => {
                    e.preventDefault();
                    dmark('dlg:submit:' + inp.value);
                  });
                  dlg.addEventListener('close', () => dmark('dlg:closed'));
                  document.getElementById('open-menu').addEventListener('click', () => {
                    document.getElementById('site-menu').hidden = false;
                    dmark('menu:opened');
                  });
                  document.getElementById('mi-search').addEventListener('click', () => {
                    document.getElementById('site-menu').hidden = true;
                    dlg.showModal();
                    inp.focus();
                    setTimeout(() => inp.focus(), 40);
                    dmark('dlg:opened');
                  });
                </script>"#
                .to_string(),
            "/plain" => r#"<!doctype html><meta charset="utf-8"><title>Plain</title>
                <button id="plain-btn" type="button">Plain button</button>"#
                .to_string(),
            "/form" => r#"<!doctype html><meta charset="utf-8"><title>Form</title>
                <style>body{height:2400px;margin:0;padding:16px;font-family:sans-serif}</style>
                <input id="auto" autofocus placeholder="Auto">
                <form id="f">
                  <label for="name">Name</label><input id="name" type="text">
                  <label for="note">Note</label><textarea id="note"></textarea>
                  <div id="ce" contenteditable="true" role="textbox" aria-label="Rich"></div>
                  <label for="color">Color</label>
                  <select id="color"><option value="r">Red</option><option value="b">Blue</option></select>
                  <label for="q">Query</label><input id="q" type="text">
                  <button id="send" type="submit">Send</button>
                </form>
                <button id="plain" type="button">Plain click</button>
                <button id="menu-btn" type="button">Open menu</button>
                <div id="menu" hidden><input id="menu-input" placeholder="Filter"></div>
                <button id="win-focus" type="button">Focus window</button>
                <pre id="events"></pre>
                <script>
                  const ev = [];
                  const mark = (s) => { ev.push(s); document.getElementById('events').textContent = ev.join(','); };
                  for (const id of ['name', 'note', 'q', 'menu-input']) {
                    const el = document.getElementById(id);
                    for (const t of ['focus', 'blur', 'input', 'change']) {
                      el.addEventListener(t, () => mark(id + ':' + t));
                    }
                  }
                  document.getElementById('color').addEventListener('change', (e) => mark('color:' + e.target.value));
                  document.getElementById('f').addEventListener('submit', (e) => {
                    e.preventDefault();
                    mark('submitted:' + document.getElementById('q').value);
                  });
                  document.getElementById('plain').addEventListener('click', () => mark('plain:clicked'));
                  document.getElementById('menu-btn').addEventListener('click', () => {
                    document.getElementById('menu').hidden = false;
                    document.getElementById('menu-input').focus();
                    mark('menu:open');
                  });
                  document.getElementById('win-focus').addEventListener('click', () => {
                    window.focus();
                    mark('win:focus');
                  });
                </script>"#
                .to_string(),
            "/other" => r#"<!doctype html><meta charset="utf-8"><title>Other</title>
                <input id="other-field" autofocus placeholder="Other">
                <button id="other-btn" type="button">Other action</button>"#
                .to_string(),
            _ => "<!doctype html><title>Empty</title><p>ok</p>".to_string(),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    // ── AppKit helpers (main thread) ────────────────────────────────────────

    /// Which Tauri webview label currently owns `NSWindow.firstResponder`, whether the app is active,
    /// and whether the window is key.
    fn focus_snapshot(app: &AppHandle) -> (String, bool, bool) {
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let ns_app_active = unsafe {
                let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
                let active: Bool = msg_send![&*ns_app, isActive];
                active.as_bool()
            };
            let Some(window) = handle.get_window("main") else {
                let _ = tx.send(("no-window".into(), ns_app_active, false));
                return;
            };
            let Ok(ns_win) = window.ns_window() else {
                let _ = tx.send(("no-nswindow".into(), ns_app_active, false));
                return;
            };
            let (fr_wv_ptr, is_key): (usize, bool) = unsafe {
                let win = ns_win.cast::<AnyObject>().as_ref().unwrap();
                let key: Bool = msg_send![win, isKeyWindow];
                let mut cur: Option<Retained<AnyObject>> = msg_send![win, firstResponder];
                let mut found = 0usize;
                while let Some(at) = cur {
                    let is_wk: Bool = msg_send![&*at, isKindOfClass: class!(WKWebView)];
                    if is_wk.as_bool() {
                        found = Retained::as_ptr(&at) as usize;
                        break;
                    }
                    let is_view: Bool = msg_send![&*at, isKindOfClass: class!(NSView)];
                    cur = if is_view.as_bool() { msg_send![&*at, superview] } else { None };
                }
                (found, key.as_bool())
            };
            let mut who = if fr_wv_ptr == 0 { "none".to_string() } else { format!("unknown:{fr_wv_ptr:#x}") };
            for (label, wv) in handle.webviews() {
                let (ptx, prx) = mpsc::channel();
                if wv.with_webview(move |v| { let _ = ptx.send(v.inner() as usize); }).is_ok() {
                    if prx.try_recv().ok() == Some(fr_wv_ptr) {
                        who = label;
                        break;
                    }
                }
            }
            let _ = tx.send((who, ns_app_active, is_key));
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap()
    }

    fn deactivate_test_app(app: &AppHandle) {
        let (tx, rx) = mpsc::channel();
        app.run_on_main_thread(move || {
            unsafe {
                let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
                let _: () = msg_send![&*ns_app, deactivate];
            }
            let _ = tx.send(());
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    fn eval_main(app: &AppHandle, script: &str) -> String {
        let wv = app.get_webview("main").unwrap();
        let (tx, rx) = mpsc::channel();
        wv.eval_with_callback(script.to_string(), move |out| {
            let _ = tx.send(out);
        })
        .unwrap();
        let raw = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        serde_json::from_str::<String>(&raw).unwrap_or(raw)
    }

    /// Type `text` as real AppKit `KeyDown` events routed through our offscreen `NSWindow` to its current
    /// `firstResponder` (never touching system HID or activating the app).
    fn type_keys_into_window(app: &AppHandle, text: &str) {
        let chars: Vec<char> = text.chars().collect();
        for ch in chars {
            let (tx, rx) = mpsc::channel();
            let handle = app.clone();
            app.run_on_main_thread(move || {
                let window = handle.get_window("main").unwrap();
                let ns_win = window.ns_window().unwrap();
                unsafe {
                    let win = ns_win.cast::<AnyObject>().as_ref().unwrap();
                    let win_num: isize = msg_send![win, windowNumber];
                    let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
                    let mode = NSString::from_str("kCFRunLoopDefaultMode");
                    let s = NSString::from_str(&ch.to_string());
                    let down: Retained<NSEvent> = msg_send![
                        class!(NSEvent),
                        keyEventWithType: NSEventType::KeyDown,
                        location: NSPoint::new(0.0, 0.0),
                        modifierFlags: NSEventModifierFlags::empty(),
                        timestamp: 0.0f64,
                        windowNumber: win_num,
                        context: std::ptr::null::<AnyObject>(),
                        characters: &*s,
                        charactersIgnoringModifiers: &*s,
                        isARepeat: Bool::NO,
                        keyCode: 0u16
                    ];
                    let _: () = msg_send![&*ns_app, postEvent: &*down, atStart: Bool::YES];
                    let _: Option<Retained<NSEvent>> = msg_send![
                        &*ns_app,
                        nextEventMatchingMask: NSEventMask::KeyDown,
                        untilDate: std::ptr::null::<AnyObject>(),
                        inMode: &*mode,
                        dequeue: Bool::YES
                    ];
                    let _: () = msg_send![win, sendEvent: &*down];
                }
                let _ = tx.send(());
            })
            .unwrap();
            rx.recv_timeout(Duration::from_secs(5)).unwrap();
            std::thread::sleep(Duration::from_millis(12));
        }
    }

    fn focus_main(app: &AppHandle) {
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            if let Some(main_wv) = handle.get_webview("main") {
                let _ = main_wv.set_focus();
            }
            let _ = tx.send(());
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    /// Post and dequeue a LeftMouseDown on our offscreen window (so AppKit updates `[NSApp currentEvent]`
    /// without activating the app), then ask the window to make `target_label` first responder (as
    /// `NSWindow.sendEvent:` does on a click in a key window), then dequeue LeftMouseUp.
    fn click_tab_in_window(app: &AppHandle, target_label: &str, x: f64, y: f64) {
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        let target_label = target_label.to_string();
        app.run_on_main_thread(move || {
            let window = handle.get_window("main").unwrap();
            let ns_win = window.ns_window().unwrap();
            let tab_wv = handle.get_webview(&target_label).unwrap();
            let (ptx, prx) = mpsc::channel();
            tab_wv.with_webview(move |v| { let _ = ptx.send(v.inner() as usize); }).unwrap();
            let tab_ptr = prx.try_recv().unwrap() as *const AnyObject;
            unsafe {
                let win = ns_win.cast::<AnyObject>().as_ref().unwrap();
                let win_num: isize = msg_send![win, windowNumber];
                let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
                let mode = NSString::from_str("kCFRunLoopDefaultMode");
                let down: Retained<NSEvent> = msg_send![
                    class!(NSEvent),
                    mouseEventWithType: NSEventType::LeftMouseDown,
                    location: NSPoint::new(x, y),
                    modifierFlags: NSEventModifierFlags::empty(),
                    timestamp: 0.0f64,
                    windowNumber: win_num,
                    context: std::ptr::null::<AnyObject>(),
                    eventNumber: 1isize,
                    clickCount: 1isize,
                    pressure: 1.0f32
                ];
                let _: () = msg_send![&*ns_app, postEvent: &*down, atStart: Bool::YES];
                let _: Option<Retained<NSEvent>> = msg_send![
                    &*ns_app,
                    nextEventMatchingMask: NSEventMask::LeftMouseDown,
                    untilDate: std::ptr::null::<AnyObject>(),
                    inMode: &*mode,
                    dequeue: Bool::YES
                ];
                let _: Bool = msg_send![win, makeFirstResponder: tab_ptr];
                let up: Retained<NSEvent> = msg_send![
                    class!(NSEvent),
                    mouseEventWithType: NSEventType::LeftMouseUp,
                    location: NSPoint::new(x, y),
                    modifierFlags: NSEventModifierFlags::empty(),
                    timestamp: 0.0f64,
                    windowNumber: win_num,
                    context: std::ptr::null::<AnyObject>(),
                    eventNumber: 2isize,
                    clickCount: 1isize,
                    pressure: 0.0f32
                ];
                let _: () = msg_send![&*ns_app, postEvent: &*up, atStart: Bool::YES];
                let _: Option<Retained<NSEvent>> = msg_send![
                    &*ns_app,
                    nextEventMatchingMask: NSEventMask::LeftMouseUp,
                    untilDate: std::ptr::null::<AnyObject>(),
                    inMode: &*mode,
                    dequeue: Bool::YES
                ];
            }
            let _ = tx.send(());
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    fn check(failures: &mut Vec<String>, cond: bool, msg: impl Into<String>) {
        let msg = msg.into();
        if cond {
            println!("PASS {msg}");
        } else {
            println!("FAIL {msg}");
            failures.push(msg);
        }
    }

    fn assert_stays(failures: &mut Vec<String>, app: &AppHandle, expected_fr: &str, was_active: bool, step: &str) {
        // Give async WebKit UIProcess IPC a brief moment to settle too.
        std::thread::sleep(Duration::from_millis(120));
        let (who, active, is_key) = focus_snapshot(app);
        let activated = !was_active && active;
        check(
            failures,
            who == expected_fr && !activated && !is_key,
            format!("{step}: firstResponder={who} (expected {expected_fr}), activated={activated}, keyWindow={is_key}"),
        );
    }

    fn is_active(app: &AppHandle) -> bool {
        focus_snapshot(app).1
    }

    fn step(app: &AppHandle, chat: &str, args: Value) -> String {
        let checked = browser_tool::pressed(app, chat, &args).unwrap_or_else(|e| panic!("browser_tool {args} was not looked at: {e}"));
        let res = browser_tool::run(app, chat, &args, &checked).unwrap_or_else(|e| panic!("browser_tool {args} failed: {e}"));
        res["text"].as_str().unwrap_or("").to_string()
    }

    // ── The subprocess app ──────────────────────────────────────────────────

    pub fn app() {
        let port: u16 = std::env::var(PORT).unwrap().parse().unwrap();
        let base = format!("http://127.0.0.1:{port}");
        let mut app = tauri::Builder::default()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);

        let window = WindowBuilder::new(&app, "main")
            .position(-898.0, 200.0)
            .inner_size(900.0, 700.0)
            .decorations(false)
            .focused(false)
            .build()
            .unwrap();
        let main_builder = WebviewBuilder::new("main", WebviewUrl::External(Url::parse(&format!("{base}/desk")).unwrap()))
            .focused(false);
        window
            .add_child(main_builder, LogicalPosition::new(0.0, 0.0), LogicalSize::new(450.0, 700.0))
            .unwrap();

        let handle = app.handle().clone();
        std::thread::spawn(move || {
            let mut failures = Vec::new();
            std::thread::sleep(Duration::from_millis(300));
            deactivate_test_app(&handle);
            let wait_bg = Instant::now();
            while focus_snapshot(&handle).1 && wait_bg.elapsed() < Duration::from_millis(500) {
                std::thread::sleep(Duration::from_millis(50));
            }
            let was = is_active(&handle);
            focus_main(&handle);
            assert_stays(&mut failures, &handle, "main", was, "initial main focus");

            // Browser pane occupies the right half of the window (x: 450..900, y: 0..700).
            pages::stand(&handle, Some(Bounds { x: 450.0, y: 0.0, width: 450.0, height: 700.0 }));

            // ── Scenario 1: Bot works in visible pane while user types in Desk (`main`) ──
            let bot = "bot:focus-test";
            pages::native_browser_select_session(handle.clone(), bot.into(), None).unwrap();

            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "open", "url": format!("{base}/plain") }));
            assert_stays(&mut failures, &handle, "main", was, "agent open plain tab");

            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "open", "url": format!("{base}/form") }));
            assert_stays(&mut failures, &handle, "main", was, "agent open tab with autofocus");

            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "click", "text": "Plain click" }));
            assert_stays(&mut failures, &handle, "main", was, "agent click plain button");

            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "click", "text": "Open menu" }));
            assert_stays(&mut failures, &handle, "main", was, "agent click button that focuses input");

            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "click", "text": "Focus window" }));
            assert_stays(&mut failures, &handle, "main", was, "agent click button calling window.focus()");

            let snap = step(&handle, bot, json!({ "action": "snapshot" }));
            let ref_of = |snap: &str, needle: &str| -> String {
                snap.lines()
                    .find(|l| l.contains(needle))
                    .and_then(|l| l.split('[').nth(1)?.split(']').next())
                    .unwrap_or_else(|| panic!("no ref for {needle} in:\n{snap}"))
                    .to_string()
            };
            let r_name = ref_of(&snap, "\"Name\"");
            let r_note = ref_of(&snap, "\"Note\"");
            let r_rich = ref_of(&snap, "\"Rich\"");
            let r_color = ref_of(&snap, "\"Color\"");
            let r_q = ref_of(&snap, "\"Query\"");

            focus_main(&handle);
            let was = is_active(&handle);
            let out_name = step(&handle, bot, json!({ "action": "type", "ref": r_name, "text": "Tester" }));
            assert_stays(&mut failures, &handle, "main", was, "agent type into input");
            check(&mut failures, out_name.contains("Typed into"), format!("type input result: {out_name}"));

            focus_main(&handle);
            let was = is_active(&handle);
            let out_note = step(&handle, bot, json!({ "action": "type", "ref": r_note, "text": "Line one" }));
            assert_stays(&mut failures, &handle, "main", was, "agent type into textarea (blurs previous)");
            check(&mut failures, out_note.contains("Typed into"), format!("type textarea result: {out_note}"));

            focus_main(&handle);
            let was = is_active(&handle);
            let out_rich = step(&handle, bot, json!({ "action": "type", "ref": r_rich, "text": "Editable text" }));
            assert_stays(&mut failures, &handle, "main", was, "agent type into contenteditable");
            check(&mut failures, out_rich.contains("Typed into"), format!("type contenteditable result: {out_rich}"));

            focus_main(&handle);
            let was = is_active(&handle);
            let out_sel = step(&handle, bot, json!({ "action": "select", "ref": r_color, "value": "Blue" }));
            assert_stays(&mut failures, &handle, "main", was, "agent select option");
            check(&mut failures, out_sel.contains("Blue"), format!("select result: {out_sel}"));

            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "press", "key": "Tab" }));
            assert_stays(&mut failures, &handle, "main", was, "agent press Tab");

            focus_main(&handle);
            let was = is_active(&handle);
            let out_sub = step(&handle, bot, json!({ "action": "type", "ref": r_q, "text": "hello", "submit": true }));
            assert_stays(&mut failures, &handle, "main", was, "agent type with submit");
            check(&mut failures, out_sub.contains("submitted:hello"), format!("form submit observed: {out_sub}"));

            let events_text = step(&handle, bot, json!({ "action": "read" }));
            for expected in ["plain:clicked", "name:focus", "name:blur", "name:input", "name:change", "note:focus", "color:b", "menu:open", "menu-input:focus", "submitted:hello"] {
                check(&mut failures, events_text.contains(expected), format!("DOM event recorded: {expected}"));
            }

            focus_main(&handle);
            let was = is_active(&handle);
            let out_scroll = step(&handle, bot, json!({ "action": "scroll", "to": "down" }));
            assert_stays(&mut failures, &handle, "main", was, "agent scroll");
            check(&mut failures, out_scroll.contains("Scrolled down"), format!("scroll result: {out_scroll}"));

            // Agent opens a second tab, switches back, and closes it.
            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "open", "url": format!("{base}/other"), "newTab": true }));
            assert_stays(&mut failures, &handle, "main", was, "agent open second tab");
            let tabs = pages::native_browser_state().tabs;
            let first_tab = tabs.first().unwrap().id.clone();
            let second_tab = tabs.last().unwrap().id.clone();
            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "switch", "tab": first_tab }));
            assert_stays(&mut failures, &handle, "main", was, "agent switch tab");
            focus_main(&handle);
            let was = is_active(&handle);
            step(&handle, bot, json!({ "action": "close", "tab": second_tab }));
            assert_stays(&mut failures, &handle, "main", was, "agent close tab");

            // ── Scenario 2: User writes in their own browser tab while another agent works in a parked tab ──
            let user_snap = pages::native_browser_open_tab(
                handle.clone(),
                Some("desk".into()),
                Some(format!("{base}/other")),
                Some(true),
            )
            .unwrap();
            let user_tab_id = user_snap.active_tab_id.clone().unwrap();
            let user_label = format!("desk-browser-tab-{}", user_tab_id.trim_start_matches('t'));
            std::thread::sleep(Duration::from_millis(250));
            let (who_after_user_open, _, _) = focus_snapshot(&handle);
            check(
                &mut failures,
                who_after_user_open == user_label,
                format!("user open tab focuses tab: firstResponder={who_after_user_open} (expected {user_label})"),
            );

            // Background bot works in its own parked tab while user is in `user_label`!
            let bg_bot = "bot:bg-worker";
            let was = is_active(&handle);
            step(&handle, bg_bot, json!({ "action": "open", "url": format!("{base}/form") }));
            assert_stays(&mut failures, &handle, &user_label, was, "parked bot open while user types in another tab");
            let was = is_active(&handle);
            step(&handle, bg_bot, json!({ "action": "click", "text": "Open menu" }));
            assert_stays(&mut failures, &handle, &user_label, was, "parked bot click while user types in another tab");
            let bg_snap = step(&handle, bg_bot, json!({ "action": "snapshot" }));
            let bg_name = ref_of(&bg_snap, "\"Name\"");
            let was = is_active(&handle);
            step(&handle, bg_bot, json!({ "action": "type", "ref": bg_name, "text": "Quiet" }));
            assert_stays(&mut failures, &handle, &user_label, was, "parked bot type while user types in another tab");
            let was = is_active(&handle);
            step(&handle, bg_bot, json!({ "action": "press", "key": "Tab" }));
            assert_stays(&mut failures, &handle, &user_label, was, "parked bot press Tab while user types in another tab");
            let was = is_active(&handle);
            step(&handle, bg_bot, json!({ "action": "close" }));
            assert_stays(&mut failures, &handle, &user_label, was, "parked bot close while user types in another tab");

            // ── Scenario 3: User explicitly clicks the page or activates a tab -> focus moves to page ──
            let was = is_active(&handle);
            focus_main(&handle);
            assert_stays(&mut failures, &handle, "main", was, "reset focus to main before user activate");
            pages::native_browser_activate_tab(handle.clone(), user_tab_id.clone()).unwrap();
            std::thread::sleep(Duration::from_millis(120));
            let (who_after_activate, _, _) = focus_snapshot(&handle);
            check(
                &mut failures,
                who_after_activate == user_label,
                format!("user activate tab focuses tab: firstResponder={who_after_activate} (expected {user_label})"),
            );

            let was = is_active(&handle);
            focus_main(&handle);
            assert_stays(&mut failures, &handle, "main", was, "reset focus to main before user mouse click");
            // A click in Desk's left chat pane (x=100, y=350) must NOT allow the right-hand tab to take focus.
            click_tab_in_window(&handle, &user_label, 100.0, 350.0);
            std::thread::sleep(Duration::from_millis(120));
            let (who_after_chat_click, _, _) = focus_snapshot(&handle);
            check(
                &mut failures,
                who_after_chat_click == "main",
                format!("click outside page does not focus tab: firstResponder={who_after_chat_click} (expected main)"),
            );
            // Click in the middle of the right-hand browser pane (x=675, y=350 in 900x700 window).
            click_tab_in_window(&handle, &user_label, 675.0, 350.0);
            std::thread::sleep(Duration::from_millis(120));
            let (who_after_click, _, _) = focus_snapshot(&handle);
            check(
                &mut failures,
                who_after_click == user_label,
                format!("user mouse click inside page focuses tab: firstResponder={who_after_click} (expected {user_label})"),
            );

            // ── Scenario 4: Live 25.12 regression — user actively typing in Desk chat while a Desk chat agent
            // clicks a menu item opening a `<dialog>` with autofocus + deferred `input.focus()`.
            let chat = "chat-live-dialog";
            pages::native_browser_select_session(handle.clone(), "desk".into(), None).unwrap();
            // Close user's own tab first so follow_tab shows the agent's tab beside the chat.
            pages::native_browser_close_tab(handle.clone(), user_tab_id).unwrap();
            focus_main(&handle);
            eval_main(&handle, "(() => { const c = document.getElementById('chat'); c.value = ''; c.focus(); return 'ok'; })()");

            let was = is_active(&handle);
            step(&handle, chat, json!({ "action": "open", "url": format!("{base}/dialog-page") }));
            let agent_tab_id = pages::native_browser_state().tabs.last().unwrap().id.clone();
            let agent_tab_label = format!("desk-browser-tab-{}", agent_tab_id.trim_start_matches('t'));
            let _ = pages::native_browser_follow_tab(handle.clone(), agent_tab_id);
            assert_stays(&mut failures, &handle, "main", was, "dialog scenario: agent open + follow_tab");

            // User starts typing in Desk's chat input.
            type_keys_into_window(&handle, "jes");
            // Agent clicks menu button, then menu item that opens `<dialog>.showModal()` with autofocus + setTimeout focus().
            let was = is_active(&handle);
            step(&handle, chat, json!({ "action": "click", "text": "Menu" }));
            assert_stays(&mut failures, &handle, "main", was, "dialog scenario: agent clicks Menu");

            let was = is_active(&handle);
            step(&handle, chat, json!({ "action": "click", "text": "Szukaj w ustawieniach" }));
            // Wait past the page's 40ms deferred `setTimeout(() => inp.focus(), 40)` while user keeps typing!
            type_keys_into_window(&handle, "zcze ");
            std::thread::sleep(Duration::from_millis(80));
            type_keys_into_window(&handle, "pisze w Desku");
            assert_stays(&mut failures, &handle, "main", was, "dialog scenario: dialog autofocus + deferred focus() during live typing");

            // Verify EVERY typed character landed in Desk's chat textarea and ZERO characters leaked to the dialog search input!
            let chat_val = eval_main(&handle, "document.getElementById('chat').value");
            check(
                &mut failures,
                chat_val == "jeszcze pisze w Desku",
                format!("Desk chat received all typed characters without loss: {chat_val:?}"),
            );
            let dlg_snap = step(&handle, chat, json!({ "action": "snapshot" }));
            check(
                &mut failures,
                !dlg_snap.contains("jes") && !dlg_snap.contains("pisze"),
                format!("dialog search input received zero leaked owner characters:\n{dlg_snap}"),
            );

            // Agent can still type into the autofocused dialog input, submit it, and close the dialog with Escape!
            let was = is_active(&handle);
            let out_dlg_type = step(&handle, chat, json!({ "action": "type", "text": "bezpieczenstwo", "submit": true }));
            assert_stays(&mut failures, &handle, "main", was, "dialog scenario: agent types & submits inside dialog");
            check(
                &mut failures,
                out_dlg_type.contains("dlg:submit:bezpieczenstwo"),
                format!("agent typed & submitted dialog form: {out_dlg_type}"),
            );
            let was = is_active(&handle);
            step(&handle, chat, json!({ "action": "press", "key": "Escape" }));
            assert_stays(&mut failures, &handle, "main", was, "dialog scenario: agent closes dialog with Escape");
            let dlg_read = step(&handle, chat, json!({ "action": "read" }));
            check(
                &mut failures,
                dlg_read.contains("dlg:closed") && dlg_read.contains("dlg:focus"),
                format!("dialog fired focus and closed on Escape: {dlg_read}"),
            );
            let chat_val_after = eval_main(&handle, "document.getElementById('chat').value");
            check(
                &mut failures,
                chat_val_after == "jeszcze pisze w Desku",
                format!("Desk chat text stayed untouched after agent dialog actions: {chat_val_after:?}"),
            );

            // When the owner clicks the page themselves, the keyboard moves to the page and typing lands there.
            step(&handle, chat, json!({ "action": "click", "text": "Menu" }));
            step(&handle, chat, json!({ "action": "click", "text": "Szukaj w ustawieniach" }));
            click_tab_in_window(&handle, &agent_tab_label, 675.0, 350.0);
            std::thread::sleep(Duration::from_millis(120));
            let (who_user_clicked, _, _) = focus_snapshot(&handle);
            check(
                &mut failures,
                who_user_clicked == agent_tab_label,
                format!("dialog scenario: owner clicking page moves keyboard to page: {who_user_clicked} (expected {agent_tab_label})"),
            );
            type_keys_into_window(&handle, "abc");
            std::thread::sleep(Duration::from_millis(80));
            let dlg_after_owner_type = step(&handle, chat, json!({ "action": "snapshot" }));
            check(
                &mut failures,
                dlg_after_owner_type.contains("abc"),
                format!("dialog scenario: owner typing after clicking page lands in page input:\n{dlg_after_owner_type}"),
            );
            let chat_val_final = eval_main(&handle, "document.getElementById('chat').value");
            check(
                &mut failures,
                chat_val_final == "jeszcze pisze w Desku",
                format!("dialog scenario: owner typing on page does not go into Desk chat: {chat_val_final:?}"),
            );

            println!("DONE failures={}", failures.len());
            handle.exit(if failures.is_empty() { 0 } else { 1 });
        });

        app.run(|_, _| {});
    }

    pub fn run() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                std::thread::spawn(move || answer(stream));
            }
        });

        let home = tempfile::tempdir().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .env(PORT, port.to_string())
            .env("CFFIXED_USER_HOME", home.path())
            .env("HOME", home.path())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();

        let out = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                eprintln!("  {line}");
            }
        });

        let start = Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if start.elapsed() > PATIENCE {
                let _ = child.kill();
                let _ = child.wait();
                panic!("browser_focus test timed out after {PATIENCE:?}");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let _ = reader.join();
        assert!(status.success(), "browser_focus test failed (status: {status})");
    }
}
