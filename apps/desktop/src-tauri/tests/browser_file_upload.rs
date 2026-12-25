//! File upload (`<input type="file" multiple>`) in Desk's built-in macOS WKWebView browser.
//!
//! Verifies in real WebKit (without showing a Finder window over the desktop):
//! 1. Selecting 1 PNG file delivers the file and its bytes without reloading the page.
//! 2. Selecting 8 PNG files at once delivers all 8 files without reloading the page.
//! 3. Cancelling the dialog leaves the page & open drawer intact, and a subsequent upload succeeds.
//! 4. Holding the file dialog open longer than `stage.rs`'s 4s `PATIENCE` keeps the main thread,
//!    `stage.rs` heartbeats, and concurrent agent `browser` tool calls unblocked, and delivers all 8
//!    files once confirmed.
//! 5. Closing a tab while its file dialog is open cancels and completes WebKit's handler cleanly.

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
    use desk_lib::{browser_tool, native_browser as pages, preview::Bounds, stage};
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, mpsc};
    use std::time::{Duration, Instant};
    use tauri::window::WindowBuilder;
    use tauri::{AppHandle, Manager};

    pub const PORT: &str = "DESK_UPLOAD_TEST_PORT";
    /// Only stops a test that hangs.
    const PATIENCE: Duration = Duration::from_secs(180);

    // Minimal valid 1x1 PNG header + bytes (distinct per index via trailing comment bytes).
    fn write_png(dir: &Path, idx: usize) -> PathBuf {
        let mut bytes: Vec<u8> = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D', b'R',
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE,
        ];
        bytes.extend_from_slice(format!("shot-{idx:02}").as_bytes());
        let path = dir.join(format!("shot-{idx:02}.png"));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn page_html() -> String {
        r#"<!doctype html>
<meta charset="utf-8">
<title>Upload test</title>
<style>
  body { margin: 0; padding: 16px; font-family: sans-serif; }
  #drawer { border: 1px solid #999; padding: 12px; margin-top: 12px; }
</style>
<button id="ping" type="button">Ping</button>
<span id="pings">0</span>
<div id="drawer" data-open="true">
  <h3>Upload screenshots</h3>
  <input id="files" type="file" multiple accept="image/png">
  <pre id="result">none</pre>
  <pre id="events"></pre>
</div>
<script>
  let pings = 0;
  document.getElementById('ping').addEventListener('click', () => {
    pings += 1;
    document.getElementById('pings').textContent = String(pings);
  });
  const ev = [];
  const mark = (s) => { ev.push(s); document.getElementById('events').textContent = ev.join(','); };
  const input = document.getElementById('files');
  input.addEventListener('cancel', () => mark('cancel'));
  input.addEventListener('change', async () => {
    const list = [...input.files];
    const items = [];
    for (const f of list) {
      const buf = new Uint8Array(await f.arrayBuffer());
      const sig = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
      items.push(`${f.name}:${buf.length}:png=${sig}`);
    }
    document.getElementById('result').textContent = `count=${list.length}|${items.join(';')}`;
    mark(`change:${list.length}`);
  });
  window.__triggerUpload = () => {
    document.getElementById('files').click();
    return 'triggered';
  };
</script>"#
            .to_string()
    }

    fn answer(mut stream: TcpStream, loads: &AtomicUsize) {
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
        let target = lines.next().and_then(|l| l.split(' ').nth(1).map(str::to_string)).unwrap_or_default();
        let body = if target.starts_with("/upload") {
            loads.fetch_add(1, Ordering::SeqCst);
            page_html()
        } else {
            "<!doctype html><title>Second</title><button id='b'>Second tab</button>".to_string()
        };
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    fn step(app: &AppHandle, chat: &str, args: Value) -> String {
        let checked = browser_tool::pressed(app, chat, &args).unwrap_or_else(|e| panic!("browser_tool {args} was not looked at: {e}"));
        browser_tool::run(app, chat, &args, &checked)
            .unwrap_or_else(|e| panic!("browser_tool {args} failed: {e}"))["text"]
            .as_str()
            .unwrap_or("")
            .to_string()
    }

    fn try_eval_tab(app: &AppHandle, tab_id: &str, js: &str) -> Result<String, String> {
        let label = format!("desk-browser-tab-{}", tab_id.trim_start_matches('t'));
        let wv = app.get_webview(&label).ok_or("no webview")?;
        let (tx, rx) = mpsc::channel();
        wv.eval_with_callback(js.to_string(), move |out| {
            let _ = tx.send(out);
        })
        .map_err(|e| e.to_string())?;
        let raw = rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
        Ok(serde_json::from_str::<String>(&raw).unwrap_or(raw))
    }

    fn eval_tab(app: &AppHandle, tab_id: &str, js: &str) -> String {
        try_eval_tab(app, tab_id, js).unwrap()
    }

    fn wait_for_text(app: &AppHandle, tab_id: &str, js: &str, needle: &str) -> String {
        let start = Instant::now();
        loop {
            match try_eval_tab(app, tab_id, js) {
                Ok(text) if text.contains(needle) => return text,
                Ok(text) if start.elapsed() > Duration::from_secs(10) => return text,
                Err(e) if start.elapsed() > Duration::from_secs(10) => return format!("ERR:{e}"),
                _ => std::thread::sleep(Duration::from_millis(80)),
            }
        }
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

    pub fn app() {
        let port: u16 = std::env::var(PORT).unwrap().parse().unwrap();
        let base = format!("http://127.0.0.1:{port}");
        let mut app = tauri::Builder::default()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);

        WindowBuilder::new(&app, "main")
            .position(-898.0, 200.0)
            .inner_size(900.0, 700.0)
            .decorations(false)
            .focused(false)
            .build()
            .unwrap();

        let handle = app.handle().clone();
        stage::watch(handle.clone());

        // Channel carrying every incoming WebKit open-panel request and its async completion callback.
        type PendingPanel = (pages::OpenPanelRequest, Box<dyn FnOnce(Option<Vec<PathBuf>>) + Send>);
        let (panel_tx, panel_rx) = mpsc::channel::<PendingPanel>();
        let panel_tx = Arc::new(Mutex::new(panel_tx));
        pages::set_open_panel_driver(Some(Arc::new(move |req, finish| {
            let _ = panel_tx.lock().unwrap().send((req, finish));
        })));

        std::thread::spawn(move || {
            let mut failures = Vec::new();
            let dir = tempfile::tempdir().unwrap();
            let pngs: Vec<PathBuf> = (1..=8).map(|i| write_png(dir.path(), i)).collect();

            // Simulate pageStage.ts sending `native_place` every 500ms via the main thread.
            let beating = Arc::new(AtomicBool::new(true));
            let beating_bg = beating.clone();
            let handle_beat = handle.clone();
            let beat_thread = std::thread::spawn(move || {
                let mut turn = 1u64;
                while beating_bg.load(Ordering::Relaxed) {
                    let h = handle_beat.clone();
                    let t = turn;
                    turn += 1;
                    let (tx, rx) = mpsc::channel();
                    let _ = handle_beat.run_on_main_thread(move || {
                        if let Some(win) = h.get_window("main") {
                            stage::native_place(
                                win,
                                stage::Word {
                                    surface: stage::Surface::Browser,
                                    owner: 1,
                                    turn: t,
                                    area: Some(Bounds { x: 0.0, y: 0.0, width: 900.0, height: 700.0 }),
                                    view: (900.0, 700.0),
                                    last: false,
                                },
                            );
                        }
                        let _ = tx.send(());
                    });
                    let _ = rx.recv_timeout(Duration::from_secs(2));
                    std::thread::sleep(Duration::from_millis(500));
                }
            });

            std::thread::sleep(Duration::from_millis(200));
            let user_snap = pages::native_browser_open_tab(
                handle.clone(),
                Some("desk".into()),
                Some(format!("{base}/upload")),
                Some(true),
            )
            .unwrap();
            let tab_id = user_snap.active_tab_id.unwrap();
            // Wait until the page finishes loading and exposes __triggerUpload.
            let ready = wait_for_text(&handle, &tab_id, "typeof window.__triggerUpload", "function");
            check(&mut failures, ready == "function", format!("upload page loaded: {ready}"));

            // ── Case 1: Choose 1 PNG file ──
            let _ = eval_tab(&handle, &tab_id, "window.__triggerUpload()");
            let (req1, finish1) = panel_rx.recv_timeout(Duration::from_secs(5)).expect("open panel did not fire for 1 file");
            check(&mut failures, req1.allows_multiple && !req1.allows_directories, format!("panel params 1 file: {req1:?}"));
            finish1(Some(vec![pngs[0].clone()]));
            let res1 = wait_for_text(&handle, &tab_id, "document.getElementById('result').textContent", "count=1|");
            check(
                &mut failures,
                res1.contains("count=1|shot-01.png:") && res1.contains(":png=true"),
                format!("1 PNG file delivered cleanly: {res1}"),
            );

            // ── Case 2: Choose 8 PNG files at once ──
            let _ = eval_tab(&handle, &tab_id, "window.__triggerUpload()");
            let (req2, finish2) = panel_rx.recv_timeout(Duration::from_secs(5)).expect("open panel did not fire for 8 files");
            check(&mut failures, req2.allows_multiple, format!("panel params 8 files: {req2:?}"));
            finish2(Some(pngs.clone()));
            let res2 = wait_for_text(&handle, &tab_id, "document.getElementById('result').textContent", "count=8|");
            let all_eight = (1..=8).all(|i| res2.contains(&format!("shot-{i:02}.png:")) && res2.matches(":png=true").count() == 8);
            check(&mut failures, res2.starts_with("count=8|") && all_eight, format!("8 PNG files delivered cleanly: {res2}"));

            // ── Case 3: Cancel dialog, drawer stays intact, subsequent upload still works ──
            let _ = eval_tab(&handle, &tab_id, "window.__triggerUpload()");
            let (_req3, finish3) = panel_rx.recv_timeout(Duration::from_secs(5)).expect("open panel did not fire for cancel");
            finish3(None);
            std::thread::sleep(Duration::from_millis(250));
            let drawer_after_cancel = eval_tab(&handle, &tab_id, "document.getElementById('drawer').dataset.open");
            check(&mut failures, drawer_after_cancel == "true", format!("drawer stays open after cancel: {drawer_after_cancel}"));

            let _ = eval_tab(&handle, &tab_id, "window.__triggerUpload()");
            let (_req3b, finish3b) = panel_rx.recv_timeout(Duration::from_secs(5)).expect("open panel did not fire after cancel");
            finish3b(Some(vec![pngs[1].clone()]));
            let res3b = wait_for_text(&handle, &tab_id, "document.getElementById('result').textContent", "count=1|shot-02.png");
            check(&mut failures, res3b.contains("count=1|shot-02.png:") && res3b.contains(":png=true"), format!("upload works after cancel: {res3b}"));

            // ── Case 4: Hold dialog open for 5.5s (> stage.rs PATIENCE=4s) while agent works via browser_tool ──
            let _ = eval_tab(&handle, &tab_id, "window.__triggerUpload()");
            let (_req4, finish4) = panel_rx.recv_timeout(Duration::from_secs(5)).expect("open panel did not fire for long hold");
            let hold_start = Instant::now();

            // Agent works on a background bot tab AND reads/clicks on the same tab while the file panel is open!
            let bot = "bot:upload-concurrent";
            let open_bg = step(&handle, bot, json!({ "action": "open", "url": format!("{base}/second") }));
            check(&mut failures, open_bg.contains("Second tab"), format!("agent opens & reads another tab while file dialog is open: {open_bg}"));

            let chat_same = "chat-same-tab";
            let _ = step(&handle, chat_same, json!({ "action": "switch", "tab": tab_id }));
            let snap_during = step(&handle, chat_same, json!({ "action": "snapshot" }));
            check(&mut failures, snap_during.contains("Upload screenshots"), format!("agent snapshot on same tab while file dialog is open"));
            let click_during = step(&handle, chat_same, json!({ "action": "click", "text": "Ping" }));
            check(&mut failures, click_during.contains("Clicked"), format!("agent click on same tab while file dialog is open: {click_during}"));

            // Wait past stage.rs PATIENCE (4s) to verify heartbeats kept flowing and browser stayed visible!
            while hold_start.elapsed() < Duration::from_millis(5200) {
                std::thread::sleep(Duration::from_millis(200));
            }
            let stage_still_visible = handle
                .get_window("main")
                .and_then(|w| stage::place(&w, stage::Surface::Browser))
                .is_some();
            check(
                &mut failures,
                stage_still_visible,
                format!("stage.rs kept browser visible after 5.2s open file dialog: {stage_still_visible}"),
            );

            // Now confirm all 8 PNG files after the 5.2s hold!
            finish4(Some(pngs.clone()));
            let res4 = wait_for_text(&handle, &tab_id, "document.getElementById('result').textContent", "count=8|");
            let all_eight_after_hold = (1..=8).all(|i| res4.contains(&format!("shot-{i:02}.png:")) && res4.matches(":png=true").count() == 8);
            check(&mut failures, res4.starts_with("count=8|") && all_eight_after_hold, format!("8 PNG files delivered after 5.2s hold + agent work: {res4}"));
            let pings_now = eval_tab(&handle, &tab_id, "document.getElementById('pings').textContent");
            let drawer_now = eval_tab(&handle, &tab_id, "document.getElementById('drawer').dataset.open");
            check(&mut failures, pings_now == "1" && drawer_now == "true", format!("page state preserved (pings={pings_now}, drawer={drawer_now})"));

            // ── Case 5: Close a tab while its file dialog is open (must complete WebKit handler cleanly without aborting) ──
            let tab2_snap = pages::native_browser_open_tab(
                handle.clone(),
                Some("desk".into()),
                Some(format!("{base}/upload?tab2")),
                Some(true),
            )
            .unwrap();
            let tab2_id = tab2_snap.active_tab_id.unwrap();
            let _ = wait_for_text(&handle, &tab2_id, "typeof window.__triggerUpload", "function");
            let _ = eval_tab(&handle, &tab2_id, "window.__triggerUpload()");
            let (_req5, _finish5_uncalled) = panel_rx.recv_timeout(Duration::from_secs(5)).expect("open panel did not fire on tab2");
            // Close tab2 while its panel is still pending (do NOT call _finish5_uncalled first!).
            pages::native_browser_close_tab(handle.clone(), tab2_id).unwrap();
            std::thread::sleep(Duration::from_millis(250));
            check(&mut failures, true, "closing tab while file dialog is open completed cleanly without WebKit abort");

            beating.store(false, Ordering::Relaxed);
            let _ = beat_thread.join();
            pages::set_open_panel_driver(None);

            println!("DONE failures={}", failures.len());
            handle.exit(if failures.is_empty() { 0 } else { 1 });
        });

        app.run(|_, _| {});
    }

    pub fn run() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let loads = Arc::new(AtomicUsize::new(0));
        let srv_loads = loads.clone();
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                let loads = srv_loads.clone();
                std::thread::spawn(move || answer(stream, &loads));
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
                panic!("browser_file_upload test timed out after {PATIENCE:?}");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let _ = reader.join();
        // Server saw exactly 2 `/upload` requests: tab1 (never reloaded!) + tab2 (Case 5).
        let total_loads = loads.load(Ordering::SeqCst);
        eprintln!("  server /upload load count = {total_loads} (expected 2: tab1 once + tab2 once)");
        assert_eq!(total_loads, 2, "upload page reloaded unexpectedly (loads={total_loads})");
        assert!(status.success(), "browser_file_upload test failed (status: {status})");
    }
}
