//! Signing in to a site in a normal Chrome or Brave window, for sites that refuse the built-in browser (Google).
//!
//! Only the person starts it. The window has no DevTools, so sites see an ordinary browser, and it has a folder
//! of its own for every browser session of Desk. When the person is done, the window closes and a hidden start
//! of the same folder reads the cookies of that one site, which go to the session that asked.
//! Cookie values are never logged and never reach Desk's page.

use super::{Running, cdp, ensure_agent_browser_path, find_embed_browser, process, reserve};
use crate::browser::{self, Browser};
use crate::{env, layout, native_browser};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri::webview::cookie::{Cookie, SameSite, time::OffsetDateTime};
use url::Url;

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Idle,
    Open,
    Done,
    Cancelled,
}

static STEP: Mutex<Step> = Mutex::new(Step::Idle);

fn step() -> MutexGuard<'static, Step> {
    STEP.lock().unwrap_or_else(|e| e.into_inner())
}

/// One sign-in at a time. Over when this is dropped.
struct Turn;

impl Turn {
    fn take() -> Result<Self, String> {
        let mut step = step();
        if *step != Step::Idle {
            return Err(tr!("Okno logowania jest już otwarte.", "The sign-in window is already open.").into());
        }
        *step = Step::Open;
        Ok(Self)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        *step() = Step::Idle;
    }
}

fn is_google(url: &Url) -> bool {
    url.host_str().is_some_and(|h| h == "google.com" || h.ends_with(".google.com"))
}

/// Where the window opens. A step in the middle of a Google sign-in belongs to the browser that began it.
fn start_address(url: &Url) -> String {
    if url.host_str() == Some("accounts.google.com") { "https://accounts.google.com/".into() } else { url.to_string() }
}

/// The page to show after the sign-in: "this browser is not secure" would only say the same again.
fn next_address(url: &Url) -> String {
    if url.host_str() != Some("accounts.google.com") || !url.path().contains("rejected") {
        return url.to_string();
    }
    // Any page can link to this address, so it may lead only to Google itself.
    url.query_pairs()
        .filter(|(key, _)| key == "continue")
        .find_map(|(_, value)| Url::parse(&value).ok().filter(|to| to.scheme() == "https" && is_google(to)))
        .map_or_else(|| "https://myaccount.google.com/".into(), String::from)
}

/// The cookies that a browser would send to these addresses are taken, nothing else.
fn cookie_addresses(url: &Url) -> Vec<String> {
    let mut out = vec![url.to_string()];
    if let Ok(root) = url.join("/") {
        out.push(root.to_string());
    }
    if is_google(url) {
        out.extend(["https://accounts.google.com/", "https://www.google.com/", "https://myaccount.google.com/"].map(String::from));
    }
    out
}

/// A cookie as Chromium's DevTools describes it. None for one that the built-in browser cannot keep.
pub(super) fn cookie(raw: &Value) -> Option<Cookie<'static>> {
    let text = |key: &str| raw[key].as_str().filter(|s| !s.contains(char::is_control)).map(str::to_string);
    let (name, value, domain, path) = (text("name")?, text("value")?, text("domain")?, text("path")?);
    if name.is_empty() || domain.trim_matches('.').is_empty() || !path.starts_with('/') || !raw["partitionKey"].is_null() {
        return None;
    }
    // The leading dot means "subdomains too". The library drops one dot, and the cookie would stay on one host.
    let domain = if domain.starts_with('.') { format!(".{domain}") } else { domain };
    let mut cookie = Cookie::build((name, value)).domain(domain).path(path);
    // On a Mac even "secure: no" makes a cookie secure, so a flag is set only when it is on.
    if raw["secure"] == true {
        cookie = cookie.secure(true);
    }
    if raw["httpOnly"] == true {
        cookie = cookie.http_only(true);
    }
    cookie = match raw["sameSite"].as_str() {
        Some("Strict") => cookie.same_site(SameSite::Strict),
        Some("Lax") => cookie.same_site(SameSite::Lax),
        _ => cookie,
    };
    if let Some(at) = raw["expires"].as_f64().filter(|at| *at > 0.0) {
        cookie = cookie.expires(OffsetDateTime::from_unix_timestamp(at as i64).ok()?);
    }
    Some(cookie.build())
}

/// The folder of the window. Each session of the built-in browser has its own, so logins of bots do not mix.
fn folder(support: &Path, browser: &Browser, session: &str) -> Result<PathBuf, String> {
    let name = format!("{}-{}", browser::id_of(browser), session.replace(':', "_"));
    let dir = ensure_agent_browser_path(support, &["login", &name]).map_err(|e| e.to_string())?;
    std::path::absolute(dir).map_err(|e| e.to_string())
}

/// A hidden start of the folder, only to read the cookies for `addresses`.
fn read(browser: Browser, profile: &Path, addresses: &[String]) -> Result<Vec<Cookie<'static>>, String> {
    let port = reserve(0)?.local_addr().map_err(|e| e.to_string())?.port();
    let running = Running::start_to_read(browser, profile, port)?;
    let list = ask(running, port, "Network.getCookies", json!({ "urls": addresses }))?;
    Ok(list.iter().filter_map(cookie).collect())
}

/// Asks a hidden browser for cookies, as its DevTools describe them, and closes it.
pub(super) fn ask(mut running: Running, port: u16, method: &str, params: Value) -> Result<Vec<Value>, String> {
    let found = (|| {
        let start = Instant::now();
        let ws = loop {
            match cdp::list_tabs_with_ws(port)?.into_iter().next() {
                Some((_, ws)) => break ws,
                None if start.elapsed() > Duration::from_secs(5) => return Err("no page".to_string()),
                None => std::thread::sleep(Duration::from_millis(100)),
            }
        };
        tauri::async_runtime::block_on(cdp::cdp_call_batch(port, &ws, vec![(method, params)]))
    })();
    let stopped = running.stop();
    let found = found?;
    stopped?;
    Ok(found.first().and_then(|r| r["cookies"].as_array()).cloned().unwrap_or_default())
}

/// Deletes what the sign-in windows of a session keep, so the next one starts signed out.
pub(super) fn forget(support: &Path, session: &str) -> Result<(), String> {
    let _turn = Turn::take()?;
    let session = session.replace(':', "_");
    let root = ensure_agent_browser_path(support, &["login"]).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(root).map_err(|e| e.to_string())?.flatten() {
        // "<browser>-<session>", see `folder`. A link is not a folder here, so it is left alone.
        let ours = entry.file_name().to_str().and_then(|name| name.split_once('-')).is_some_and(|(_, of)| of == session);
        if ours && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            std::fs::remove_dir_all(entry.path()).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Returns when the person is done (true) or gave up (false).
fn wait(running: &mut Running) -> Result<bool, String> {
    loop {
        if !running.alive()? {
            return Ok(true);
        }
        let now = *step();
        if now != Step::Open {
            running.quit()?;
            return Ok(now == Step::Done);
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn sign_in(app: &AppHandle, tab: &str) -> Result<bool, String> {
    let (session, address) = native_browser::address(tab)?;
    let url = Url::parse(&address).map_err(|e| e.to_string())?;
    let _turn = Turn::take()?;
    let support = env::support_dir();
    let pref = layout::load(&layout::desk2_path(&support)).browser;
    let browser = find_embed_browser(&pref).or_else(browser::find_any_chromium).ok_or_else(|| {
        tr!("Do logowania potrzebna jest przeglądarka Chrome albo Brave.", "Signing in needs Chrome or Brave.").to_string()
    })?;
    let profile = folder(&support, &browser, &session)?;
    let mut running = Running::start_page(browser.clone(), &profile, &start_address(&url))?;
    if !wait(&mut running)? {
        return Ok(false);
    }
    let cookies = read(browser, &profile, &cookie_addresses(&url))?;
    if cookies.is_empty() {
        return Err(tr!("Ta strona nie zapisała logowania. Spróbuj jeszcze raz.", "The site saved no sign-in. Try again.").into());
    }
    native_browser::add_cookies(app, tab, cookies)?;
    native_browser::navigate(app, tab, &next_address(&url))?;
    Ok(true)
}

/// Opens the page of a tab in Chrome or Brave and waits there for the person. True: the tab is signed in now.
#[tauri::command]
pub(crate) async fn browser_login(app: AppHandle, tab_id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || sign_in(&app, &tab_id)).await.map_err(|e| e.to_string())?
}

/// The person is done in the window, or gives up (`ok: false`).
#[tauri::command]
pub(crate) fn browser_login_end(ok: bool) {
    let mut step = step();
    if *step == Step::Open {
        *step = if ok { Step::Done } else { Step::Cancelled };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn a_cookie_keeps_its_reach_and_only_the_flags_that_are_on() {
        let raw = json!({"name": "SID", "value": "a=b", "domain": ".google.com", "path": "/", "expires": 2000000000.5, "secure": true, "httpOnly": true, "sameSite": "Lax"});
        let wide = cookie(&raw).unwrap();
        // What the web view gets: with the dot, so for every subdomain.
        assert_eq!((wide.domain(), wide.value(), wide.path()), (Some(".google.com"), "a=b", Some("/")));
        assert_eq!((wide.secure(), wide.http_only(), wide.same_site()), (Some(true), Some(true), Some(SameSite::Lax)));
        assert_eq!(wide.expires_datetime().unwrap().unix_timestamp(), 2000000000);

        let one = cookie(&json!({"name": "s", "value": "", "domain": "shop.example", "path": "/", "expires": -1, "secure": false, "httpOnly": false})).unwrap();
        assert_eq!((one.domain(), one.secure(), one.http_only(), one.expires()), (Some("shop.example"), None, None, None));
    }

    #[test]
    fn a_cookie_the_web_view_cannot_keep_is_left_out() {
        let good = json!({"name": "s", "value": "1", "domain": "shop.example", "path": "/"});
        assert!(cookie(&good).is_some());
        for (key, bad) in [("name", json!("")), ("domain", json!(".")), ("path", json!("x")), ("value", json!("a\nb")), ("partitionKey", json!({"topLevelSite": "https://a.example"}))] {
            let mut raw = good.clone();
            raw[key] = bad;
            assert!(cookie(&raw).is_none(), "{key}");
        }
    }

    #[test]
    fn only_the_site_of_the_page_is_asked_for() {
        assert_eq!(cookie_addresses(&url("https://shop.example/a/b?c=1")), ["https://shop.example/a/b?c=1", "https://shop.example/"]);
        assert!(cookie_addresses(&url("https://mail.google.com/")).contains(&"https://accounts.google.com/".to_string()));
        assert!(!is_google(&url("https://notgoogle.com/")));
        assert!(!is_google(&url("https://google.com.shop.example/")));
    }

    #[test]
    fn a_refused_google_sign_in_goes_on_to_the_page_it_was_for() {
        let refused = url("https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fmail.google.com%2Fmail&rrk=46");
        assert_eq!(start_address(&refused), "https://accounts.google.com/");
        assert_eq!(next_address(&refused), "https://mail.google.com/mail");
        for bad in ["javascript:1", "https://evil.example/", "https://google.com@evil.example/", "http://mail.google.com/"] {
            let refused = url(&format!("https://accounts.google.com/v3/signin/rejected?continue={bad}"));
            assert_eq!(next_address(&refused), "https://myaccount.google.com/", "{bad}");
        }
        let consent = url("https://accounts.google.com/o/oauth2/auth?client_id=1");
        assert_eq!(next_address(&consent), consent.as_str());
        let shop = url("https://shop.example/login");
        assert_eq!((start_address(&shop), next_address(&shop)), (shop.to_string(), shop.to_string()));
    }

    #[test]
    fn signing_out_forgets_the_windows_of_that_session_only() {
        let t = tempfile::tempdir().unwrap();
        let root = ensure_agent_browser_path(t.path(), &["login"]).unwrap();
        for name in ["chrome-desk", "brave-desk", "chrome-bot_my-desk"] {
            std::fs::create_dir(root.join(name)).unwrap();
        }
        // Another test may hold the only turn for a moment.
        while forget(t.path(), "desk").is_err() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let left: Vec<_> = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["chrome-bot_my-desk"]);
    }

    #[test]
    fn one_sign_in_at_a_time() {
        let turn = loop {
            match Turn::take() {
                Ok(turn) => break turn,
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        };
        assert!(Turn::take().is_err());
        browser_login_end(false);
        assert!(*step() == Step::Cancelled);
        browser_login_end(true);
        assert!(*step() == Step::Cancelled, "the first answer counts");
        drop(turn);
        browser_login_end(true);
        assert!(*step() == Step::Idle);
    }

    /// Needs Chrome or Brave. Runs hidden, on a site of this test and in a folder of this test.
    #[test]
    #[ignore = "starts the installed browser"]
    fn cookies_survive_the_window_also_those_without_a_date() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let site = format!("http://127.0.0.1:{}/login", server.local_addr().unwrap().port());
        std::thread::spawn(move || {
            for stream in server.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 4096]);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nSet-Cookie: kept=1; Max-Age=9999; HttpOnly\r\nSet-Cookie: visit=2; Path=/\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let browser = browser::find_any_chromium().unwrap();
        let mut window = Running::start_page_hidden(browser.clone(), dir.path(), &site).unwrap();
        std::thread::sleep(Duration::from_secs(4));
        window.quit().unwrap();
        let mut found: Vec<_> = read(browser, dir.path(), &cookie_addresses(&url(&site))).unwrap().iter().map(|c| (c.name().to_string(), c.value().to_string(), c.http_only())).collect();
        found.sort();
        assert_eq!(found, [("kept".into(), "1".into(), Some(true)), ("visit".into(), "2".into(), None)]);
        assert!(process::devtools_active_port(dir.path()).is_none_or(|(port, _)| process::endpoint(port).is_none()));
    }
}
