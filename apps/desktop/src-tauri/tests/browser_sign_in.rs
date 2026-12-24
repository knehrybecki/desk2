//! Signing in through a window that a page opens ("Continue with Google"), in the real browser of Desk.
//!
//! WebKit needs the main thread, so this file has a `main` of its own. It is the server of two made-up
//! sites and starts itself again as a small app with one window for every case. The sites are
//! `127.0.0.1` (the shop) and `localhost` (who signs people in): two different sites for WebKit.
//! All data of the pages stays in a folder that is deleted at the end.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() {
    if std::env::var_os(mac::ADDRESS).is_some() { mac::app() } else { mac::run() }
}

#[cfg(target_os = "macos")]
mod mac {
    use desk_lib::{native_browser as pages, preview::Bounds};
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tauri::AppHandle;
    use tauri::webview::cookie::{Cookie, time::OffsetDateTime};

    pub const ADDRESS: &str = "DESK_TEST_ADDRESS";
    const SESSION: &str = "sign-in-test";
    const PATIENCE: Duration = Duration::from_secs(25);

    // ── The app ─────────────────────────────────────────────────────────────

    /// One window, almost all of it beside the screen. Says every change of its tabs; ends when its input closes.
    pub fn app() {
        let address = std::env::var(ADDRESS).unwrap();
        let mut app = tauri::Builder::default().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        // "away": on no screen at all, like the window of a Desk that works in the background.
        let left = if address.ends_with("?away") { -6000.0 } else { -898.0 };
        tauri::window::WindowBuilder::new(&app, "main")
            .position(left, 200.0)
            .inner_size(900.0, 700.0)
            .decorations(false)
            .focused(false)
            .build()
            .unwrap();
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            pages::stand(&handle, Some(Bounds { x: 0.0, y: 0.0, width: 900.0, height: 700.0 }));
            if !address.is_empty() {
                open(&handle, &address);
            }
            let orders = handle.clone();
            std::thread::spawn(move || {
                for line in std::io::stdin().lines().map_while(Result::ok) {
                    obey(&orders, &line);
                }
                orders.exit(0);
            });
            let mut last = String::new();
            loop {
                let now = pages::native_browser_state();
                let line = now.tabs.iter().map(|t| format!("{}{}", if now.active_tab_id.as_ref() == Some(&t.id) { "*" } else { "" }, t.url)).collect::<Vec<_>>().join(" ");
                if line != last {
                    println!("tabs {line}");
                    last = line;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        app.run(|_, _| {});
    }

    fn open(app: &AppHandle, address: &str) {
        pages::native_browser_open_tab(app.clone(), Some(SESSION.into()), Some(address.into()), Some(true)).unwrap();
    }

    /// What a case tells its app to do.
    fn obey(app: &AppHandle, line: &str) {
        let cookie = |name: &str| {
            let end = OffsetDateTime::now_utc() + Duration::from_secs(9999);
            Cookie::build((name.to_string(), "1")).domain("127.0.0.1").path("/").expires(end).http_only(true).build()
        };
        match line.split_once(' ').unwrap_or((line, "")) {
            ("open", address) => open(app, address),
            ("close", _) => pages::native_browser_state().tabs.into_iter().for_each(|tab| drop(pages::native_browser_close_tab(app.clone(), tab.id))),
            // The sign-ins of a profile. One cookie has no name, which macOS does not accept.
            ("add", _) => pages::fill_session(app, SESSION, false, vec![cookie(""), cookie("signed")]).unwrap(),
            // Another profile, which is not signed in to the shop.
            ("switch", _) => {
                pages::fill_session(app, SESSION, true, vec![cookie("undated")]).unwrap();
                pages::reload_session(app, SESSION);
            }
            other => panic!("{other:?}"),
        }
    }

    // ── The two sites ───────────────────────────────────────────────────────

    #[derive(Clone, Default)]
    struct Log(Arc<Mutex<Vec<String>>>);

    impl Log {
        fn add(&self, line: String) {
            self.0.lock().unwrap().push(line);
        }
        fn all(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
        fn wait(&self, what: &str, found: impl Fn(&[String]) -> bool) {
            let start = Instant::now();
            while !found(&self.all()) {
                assert!(start.elapsed() < PATIENCE, "{what}: it did not happen.\n{}", self.all().join("\n"));
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        fn wait_for(&self, line: &str) {
            self.wait(line, |all| all.iter().any(|l| l == line));
        }
    }

    fn answer(mut stream: TcpStream, port: u16, log: &Log) {
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
        let target = lines.next().and_then(|l| l.split(' ').nth(1).map(str::to_string)).unwrap_or_default();
        let mut cookies = String::new();
        for line in lines.by_ref().take_while(|l| !l.is_empty()) {
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("cookie: ") {
                cookies = value.to_string();
            }
        }
        let has = |name: &str| cookies.split("; ").any(|c| c == format!("{name}=1"));
        let (path, query) = target.split_once('?').unwrap_or((&target, ""));
        let (shop, account) = (format!("http://127.0.0.1:{port}"), format!("http://localhost:{port}"));
        let say = "const say = (line) => navigator.sendBeacon('/say?' + line);";
        let (headers, body) = match path {
            // The shop. `query` is the way it opens the window.
            "/shop" => {
                let open = match query {
                    "blank" => format!("const w = open('about:blank', 'signin', 'width=500,height=600'); if (w) w.location = '{account}/account';"),
                    "tab" => format!("const w = open('{account}/account');"),
                    "link" => format!("const w = true; const a = document.createElement('a'); a.href = '{account}/account'; a.target = '_blank'; document.body.append(a); a.click();"),
                    _ => format!("const w = open('{account}/account', 'signin', 'width=500,height=600');"),
                };
                let body = format!(
                    "<body><script>{say}
                    addEventListener('message', async (e) => {{
                      if (e.origin !== '{account}') return;
                      await fetch('/session?' + e.data);
                      location.href = '/home';
                    }});
                    {open} say('shop got a window: ' + !!w);</script>"
                );
                ("Set-Cookie: visitor=1; Path=/; Max-Age=9999; HttpOnly\r\n", body)
            }
            // Who signs people in: goes through the shop and back first, as real sites do.
            "/account" => ("", format!("<script>location.href = '{shop}/through'</script>")),
            "/through" => {
                log.add(format!("window has the cookies of the shop: {}", has("visitor")));
                ("", format!("<script>location.href = '{account}/consent'</script>"))
            }
            "/consent" => (
                "",
                format!("<script>{say} say('window has an opener: ' + !!opener); if (opener) {{ opener.postMessage('token', '{shop}'); setTimeout(() => close(), 100); }}</script>"),
            ),
            "/session" if query == "token" => ("Set-Cookie: signed=1; Path=/; Max-Age=9999999; HttpOnly\r\nSet-Cookie: undated=1; Path=/; HttpOnly\r\n", String::new()),
            "/home" => {
                log.add(format!("home, signed in: {}, undated: {}", has("signed"), has("undated")));
                ("", "<title>home</title>home".into())
            }
            "/say" => {
                log.add(query.replace("%20", " "));
                ("", String::new())
            }
            _ => ("", String::new()),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nCache-Control: no-store\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    // ── The cases ───────────────────────────────────────────────────────────

    struct Running(Child);

    impl Running {
        fn start(home: &Path, address: &str, log: &Log) -> Self {
            Self::start_file(&std::env::current_exe().unwrap(), home, address, log)
        }

        fn start_file(file: &Path, home: &Path, address: &str, log: &Log) -> Self {
            let mut child = Command::new(file)
                .env(ADDRESS, address)
                // Where WebKit keeps the data of the pages: never the folder of the person.
                .env("CFFIXED_USER_HOME", home)
                .env("HOME", home)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let (out, log) = (child.stdout.take().unwrap(), log.clone());
            std::thread::spawn(move || BufReader::new(out).lines().map_while(Result::ok).for_each(|line| log.add(line)));
            Self(child)
        }

        fn tell(&mut self, order: &str) {
            writeln!(self.0.stdin.as_mut().unwrap(), "{order}").unwrap();
        }

        /// The way a person quits, so WebKit saves what it has.
        fn quit(mut self) {
            drop(self.0.stdin.take());
            let start = Instant::now();
            while self.0.try_wait().unwrap().is_none() {
                assert!(start.elapsed() < PATIENCE, "the app does not quit");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn site() -> (u16, Log) {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let (port, log) = (server.local_addr().unwrap().port(), Log::default());
        let of_server = log.clone();
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                let log = of_server.clone();
                std::thread::spawn(move || answer(stream, port, &log));
            }
        });
        (port, log)
    }

    /// The window has its opener, shares the session, closes by itself, and the page is signed in.
    /// The sign-in is still there in a new tab after Desk was started again.
    fn signs_in(way: &str) {
        let home = tempfile::tempdir().unwrap();
        let (port, log) = site();
        let shop = format!("http://127.0.0.1:{port}");
        let app = Running::start(home.path(), &format!("{shop}/shop?{way}"), &log);
        log.wait_for("shop got a window: true");
        log.wait_for("window has the cookies of the shop: true");
        log.wait_for("window has an opener: true");
        log.wait_for("home, signed in: true, undated: true");
        // Only the shop is left, and it is the tab on screen.
        log.wait("the window closed", |all| all.last().is_some_and(|l| *l == format!("tabs *{shop}/home")));
        app.quit();

        let log_again = Log::default();
        let seen = log.all().len();
        let app = Running::start(home.path(), &format!("{shop}/home"), &log_again);
        log.wait("signed in after a new start", |all| all[seen..].iter().any(|l| l.starts_with("home, signed in: true")));
        app.quit();
        eprintln!("  after a new start: {}", log.all()[seen..].join("; "));
    }

    /// A link to another site gets a tab without an opener, and the tab stays.
    fn a_link_stays_open() {
        let home = tempfile::tempdir().unwrap();
        let (port, log) = site();
        let app = Running::start(home.path(), &format!("http://127.0.0.1:{port}/shop?link"), &log);
        log.wait_for("window has an opener: false");
        let both = format!("tabs http://127.0.0.1:{port}/shop?link *http://localhost:{port}/consent");
        log.wait_for(&both);
        std::thread::sleep(Duration::from_secs(1));
        assert_eq!(log.all().iter().rfind(|l| l.starts_with("tabs ")), Some(&both));
        app.quit();
    }

    /// Orders the app something and waits for the next visit to the page of the shop.
    fn visit(app: &mut Running, log: &Log, orders: &[&str], expected: &str) {
        let seen = log.all().len();
        orders.iter().for_each(|order| app.tell(order));
        log.wait(&format!("{orders:?}: {expected}"), |all| all[seen..].iter().any(|l| l == expected));
    }

    /// The sign-ins of a Chrome profile: put in before any page is open, they last over a closed tab and a new
    /// start, and another profile replaces them.
    fn a_profile_signs_in() {
        const IN: &str = "home, signed in: true, undated: false";
        let home = tempfile::tempdir().unwrap();
        let (port, log) = site();
        let open = format!("open http://127.0.0.1:{port}/home");
        let mut app = Running::start(home.path(), "", &log);
        visit(&mut app, &log, &[&open], "home, signed in: false, undated: false");
        visit(&mut app, &log, &["close", "add", &open], IN);
        visit(&mut app, &log, &["close", &open], IN);
        app.quit();
        let mut app = Running::start(home.path(), "", &log);
        visit(&mut app, &log, &[&open], IN);
        visit(&mut app, &log, &["switch"], "home, signed in: false, undated: true");
        app.quit();
    }

    /// An update puts a new version of the app in the place of the old one.
    fn an_update_keeps_the_sign_in() {
        let home = tempfile::tempdir().unwrap();
        let (port, log) = site();
        let open = format!("open http://127.0.0.1:{port}/home");
        let bundle = home.path().join("Trial.app/Contents");
        for (version, orders) in [("1.0.0", vec!["add", &open]), ("1.0.1", vec![&open])] {
            let _ = std::fs::remove_dir_all(&bundle);
            std::fs::create_dir_all(bundle.join("MacOS")).unwrap();
            let file = bundle.join("MacOS/trial");
            std::fs::copy(std::env::current_exe().unwrap(), &file).unwrap();
            let info = format!(
                "<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>app.desk.trial</string>\
                 <key>CFBundleExecutable</key><string>trial</string><key>CFBundlePackageType</key><string>APPL</string>\
                 <key>CFBundleShortVersionString</key><string>{version}</string><key>CFBundleVersion</key><string>{version}</string></dict></plist>"
            );
            std::fs::write(bundle.join("Info.plist"), info).unwrap();
            let mut app = Running::start_file(&file, home.path(), "", &log);
            visit(&mut app, &log, &orders, "home, signed in: true, undated: false");
            app.quit();
        }
        assert!(home.path().join("Library/WebKit/app.desk.trial").exists(), "WebKit did not take it for an app");
    }

    pub fn run() {
        let cases: [(&str, fn()); 7] = [
            ("the sign-ins of a profile", a_profile_signs_in),
            ("an update of the app", an_update_keeps_the_sign_in),
            ("a Desk window on no screen", || signs_in("away")),
            ("a window with a size", || signs_in("window")),
            ("an empty window that gets its address later", || signs_in("blank")),
            ("a window without a size", || signs_in("tab")),
            ("a link", a_link_stays_open),
        ];
        let running = cases.map(|(name, case)| (name, std::thread::spawn(case)));
        let failed = running.into_iter().map(|(name, case)| (name, case.join().is_ok())).inspect(|(name, ok)| eprintln!("{name}: {}", if *ok { "ok" } else { "FAILED" })).filter(|(_, ok)| !ok).count();
        std::process::exit(i32::from(failed > 0));
    }
}
