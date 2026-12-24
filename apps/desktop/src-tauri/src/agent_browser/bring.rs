//! The sign-ins of a Chrome (Brave, Edge…) profile for the built-in browser.
//!
//! The person picks the profile, and only that one is read. Its cookie files are copied to a private folder,
//! the browser they belong to starts hidden on the copy, without any network, and says what they hold.
//! The cookies go straight to the browser session that asked and the copy is deleted. Passwords are never read.
//! Cookie values are never logged and never reach Desk's page; only which profile was used, and when, is saved.

use super::login::{self, cookie};
use super::process::Running;
use super::profiles::{self, SourceRecord, cookie_store_files, discover_sources, ensure_agent_browser_path, now_ms, private_dir};
use super::reserve;
use crate::accounts::{with_store_lock, write_atomic};
use crate::browser::{self, Browser};
use crate::{env, native_browser};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::time::{Duration, SystemTime};
use tauri::AppHandle;
use tauri::webview::cookie::{Cookie, time::OffsetDateTime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

/// A sign-in without a date ends when the browser closes, but Chrome had kept it on the disk. It lives this long in Desk.
const UNDATED: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Which profile a browser session uses.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Used {
    source_id: String,
    name: String,
    at: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    source_id: String,
    name: String,
    email: Option<String>,
    browser_name: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Profiles {
    /// Only WebKit on a Mac takes the cookies now.
    supported: bool,
    profiles: Vec<Choice>,
    used: Option<Used>,
}

fn state_path(support: &Path) -> PathBuf {
    support.join("agent-browser").join("used-profiles.json")
}

fn all_used(support: &Path) -> BTreeMap<String, Used> {
    fs::read(state_path(support)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn save_used(support: &Path, session: &str, used: Option<Used>) -> Result<(), String> {
    let dir = ensure_agent_browser_path(support, &[]).map_err(|e| e.to_string())?;
    with_store_lock(&dir, "used-profiles.lock", || {
        let mut all = all_used(support);
        match used {
            Some(used) => all.insert(session.to_string(), used),
            None => all.remove(session),
        };
        write_atomic(&state_path(support), &serde_json::to_vec(&all).map_err(|e| e.to_string())?)
    })
}

fn state(session: &str) -> Profiles {
    let supported = cfg!(target_os = "macos");
    let sources = if supported { discover_sources(&env::home()) } else { Vec::new() };
    Profiles {
        supported,
        profiles: sources
            .into_iter()
            .map(|s| Choice { source_id: s.source_id, name: s.name, email: s.email, browser_name: s.browser_name })
            .collect(),
        used: all_used(&env::support_dir()).remove(session),
    }
}

/// One move of sign-ins at a time: they share the folder of the copy.
fn turn() -> Result<MutexGuard<'static, ()>, String> {
    static TURN: Mutex<()> = Mutex::new(());
    match TURN.try_lock() {
        Ok(turn) => Ok(turn),
        Err(TryLockError::Poisoned(e)) => Ok(e.into_inner()),
        Err(TryLockError::WouldBlock) => Err(tr!("Desk już przenosi logowania. Poczekaj chwilę.", "Desk is already moving sign-ins. Wait a moment.").into()),
    }
}

/// The private folder of the copy. Gone when this is dropped; what a crash left goes at the next start.
struct Copy(PathBuf);

impl Copy {
    fn new(support: &Path) -> Result<Self, String> {
        let dir = ensure_agent_browser_path(support, &["bring"]).map_err(|e| e.to_string())?;
        fs::remove_dir_all(&dir).and_then(|()| private_dir(&dir)).map_err(|e| e.to_string())?;
        std::path::absolute(dir).map(Self).map_err(|e| e.to_string())
    }
}

impl Drop for Copy {
    fn drop(&mut self) {
        // The browser may still write its last file.
        for _ in 0..20 {
            if fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

type Stamp = Vec<(PathBuf, u64, SystemTime)>;

/// The cookie files of a profile and when they changed. "-shm" is only a memory of running programs.
fn stamp(profile: &Path) -> std::io::Result<Stamp> {
    // Says "not allowed" when macOS guards the folder; a list of files would just be empty.
    fs::read_dir(profile)?;
    cookie_store_files(profile)
        .into_iter()
        .filter(|file| !file.to_string_lossy().ends_with("-shm"))
        .map(|file| {
            let meta = fs::metadata(profile.join(&file))?;
            Ok((file, meta.len(), meta.modified()?))
        })
        .collect()
}

/// Copies the cookie files of `profile` to `to`. The browser may be running: the copy counts only when
/// nothing changed meanwhile, so the database and its journal belong together.
fn copy_files(profile: &Path, to: &Path, mut copied: impl FnMut()) -> std::io::Result<bool> {
    for _ in 0..20 {
        let before = match stamp(profile) {
            // A journal comes and goes with every save.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && profile.exists() => continue,
            other => other?,
        };
        if before.is_empty() {
            return Ok(false);
        }
        if to.exists() {
            fs::remove_dir_all(to)?;
        }
        private_dir(to)?;
        let done = before.iter().try_for_each(|(file, ..)| {
            let target = to.join(file);
            target.parent().map_or(Ok(()), private_dir)?;
            profiles::copy_file_private(&profile.join(file), &target)
        });
        copied();
        if done.is_ok() && stamp(profile).is_ok_and(|after| after == before) {
            return Ok(true);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err(std::io::ErrorKind::ResourceBusy.into())
}

/// Every cookie of a profile that the built-in browser can keep.
fn read(support: &Path, browser: Browser, profile: &Path) -> Result<Vec<Cookie<'static>>, String> {
    let copy = Copy::new(support)?;
    let name = browser.name;
    let some = copy_files(profile, &copy.0.join("Default"), || {}).map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => tr!(
            format!("macOS nie pozwala Deskowi czytać profilu {name}. Włącz Deska w Ustawieniach systemowych: Prywatność i ochrona, Pełny dostęp do dysku."),
            format!("macOS does not let Desk read the {name} profile. Turn Desk on in System Settings: Privacy & Security, Full Disk Access.")
        ),
        std::io::ErrorKind::ResourceBusy => tr!(
            format!("{name} właśnie zapisuje dane. Spróbuj jeszcze raz za chwilę."),
            format!("{name} is saving its data now. Try again in a moment.")
        ),
        _ => tr!(format!("Nie udało się skopiować logowań z {name}. {e}"), format!("Could not copy the sign-ins from {name}. {e}")),
    })?;
    if !some {
        return Ok(Vec::new());
    }
    // A profile without this file is a new one, and Chromium drops the cookies without a date there.
    fs::write(copy.0.join("Default/Preferences"), r#"{"profile":{"exit_type":"Normal"},"session":{"restore_on_startup":1}}"#).map_err(|e| e.to_string())?;
    let port = reserve(0)?.local_addr().map_err(|e| e.to_string())?.port();
    let running = Running::start_copy(browser, &copy.0, port)?;
    let all = login::ask(running, port, "Storage.getCookies", json!({}))?;
    Ok(all.iter().filter_map(cookie).collect())
}

fn dated(mut cookies: Vec<Cookie<'static>>, now: OffsetDateTime) -> Vec<Cookie<'static>> {
    for cookie in cookies.iter_mut().filter(|c| c.expires_datetime().is_none()) {
        cookie.set_expires(now + UNDATED);
    }
    cookies
}

fn find(source_id: &str) -> Result<(SourceRecord, Browser), String> {
    discover_sources(&env::home())
        .into_iter()
        .find(|s| s.source_id == source_id)
        .and_then(|s| browser::find_exact_for_source(&s.browser, Some(&s.source_dir)).map(|browser| (s, browser)))
        .ok_or_else(|| tr!("Nie ma już tego profilu.", "This profile is gone.").into())
}

fn agreed(app: &AppHandle, question: String) -> bool {
    app.dialog().message(question).buttons(MessageDialogButtons::OkCancel).blocking_show()
}

fn use_profile(app: &AppHandle, session: &str, source_id: &str) -> Result<(), String> {
    let _turn = turn()?;
    let support = env::support_dir();
    let (source, browser) = find(source_id)?;
    // Sign-ins of two people must not mix, so another profile starts with an empty browser.
    let other = all_used(&support).remove(session).is_some_and(|used| used.source_id != source_id);
    let name = &source.name;
    if other
        && !agreed(app, tr!(
            format!("Przejść na profil {name}? Desk wyloguje się ze stron, na których jest teraz, i weźmie logowania z tego profilu."),
            format!("Switch to the profile {name}? Desk signs out of the sites it is signed in to now and takes the sign-ins of this profile.")
        ))
    {
        return Ok(());
    }
    let cookies = read(&support, browser, &source.source_dir.join(&source.folder))?;
    if cookies.is_empty() {
        return Err(tr!(
            format!("W profilu {name} nie ma zapisanych logowań."),
            format!("The profile {name} has no saved sign-ins.")
        ));
    }
    native_browser::fill_session(app, session, other, dated(cookies, OffsetDateTime::now_utc()))?;
    save_used(&support, session, Some(Used { source_id: source.source_id, name: source.name, at: now_ms() }))?;
    native_browser::reload_session(app, session);
    Ok(())
}

fn sign_out(app: &AppHandle, session: &str) -> Result<(), String> {
    let _turn = turn()?;
    if !agreed(app, tr!(
        "Wylogować Deska ze wszystkich stron w tej przeglądarce? W Chrome nic się nie zmieni.",
        "Sign Desk out of all sites in this browser? Nothing changes in Chrome."
    ).into()) {
        return Ok(());
    }
    let support = env::support_dir();
    login::forget(&support, session)?;
    native_browser::fill_session(app, session, true, Vec::new())?;
    save_used(&support, session, None)?;
    native_browser::reload_session(app, session);
    Ok(())
}

async fn then_state(session: String, act: impl FnOnce(&str) -> Result<(), String> + Send + 'static) -> Result<Profiles, String> {
    let session = native_browser::sanitize_session_id(Some(&session));
    tauri::async_runtime::spawn_blocking(move || act(&session).map(|()| state(&session))).await.map_err(|e| e.to_string())?
}

/// The profiles of the browsers on this computer, and the one this browser session uses.
#[tauri::command]
pub(crate) async fn browser_profiles(session_id: String) -> Result<Profiles, String> {
    then_state(session_id, |_| Ok(())).await
}

/// Takes the sign-ins of a profile, for the first time or again.
#[tauri::command]
pub(crate) async fn browser_profile_use(app: AppHandle, session_id: String, source_id: String) -> Result<Profiles, String> {
    then_state(session_id, move |session| use_profile(&app, session, &source_id)).await
}

#[tauri::command]
pub(crate) async fn browser_sign_out(app: AppHandle, session_id: String) -> Result<Profiles, String> {
    then_state(session_id, move |session| sign_out(&app, session)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn a_copy_counts_only_when_the_browser_saved_nothing_meanwhile() {
        let t = tempdir().unwrap();
        let (from, to) = (t.path().join("Profile 1"), t.path().join("copy"));
        fs::create_dir_all(from.join("Network")).unwrap();
        fs::write(from.join("Network/Cookies"), "1").unwrap();
        fs::write(from.join("Network/Cookies-shm"), "x").unwrap();
        fs::write(from.join("Login Data"), "passwords").unwrap();
        let mut times = 0;
        let done = copy_files(&from, &to, || {
            times += 1;
            if times == 1 {
                fs::write(from.join("Network/Cookies"), "22").unwrap();
                fs::write(from.join("Network/Cookies-journal"), "j").unwrap();
            }
        });
        assert!(done.unwrap());
        assert_eq!(times, 2);
        assert_eq!(fs::read_to_string(to.join("Network/Cookies")).unwrap(), "22");
        assert!(to.join("Network/Cookies-journal").exists());
        assert!(!to.join("Network/Cookies-shm").exists() && !to.join("Login Data").exists(), "cookies only");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(to.join("Network/Cookies")).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn a_profile_without_cookies_is_empty_and_a_missing_one_is_an_error() {
        let t = tempdir().unwrap();
        assert!(!copy_files(t.path(), &t.path().join("copy"), || {}).unwrap());
        assert!(copy_files(&t.path().join("gone"), &t.path().join("copy"), || {}).is_err());
    }

    #[test]
    fn each_browser_session_remembers_its_own_profile() {
        let t = tempdir().unwrap();
        let used = |name: &str| Used { source_id: format!("chrome:1:{name}"), name: name.into(), at: 5 };
        save_used(t.path(), "desk", Some(used("Jan"))).unwrap();
        save_used(t.path(), "bot:a", Some(used("Praca"))).unwrap();
        save_used(t.path(), "desk", None).unwrap();
        assert_eq!(all_used(t.path()), BTreeMap::from([("bot:a".to_string(), used("Praca"))]));
    }

    #[test]
    fn a_sign_in_without_a_date_gets_one_and_the_others_keep_theirs() {
        let now = OffsetDateTime::from_unix_timestamp(1_000).unwrap();
        let date = OffsetDateTime::from_unix_timestamp(9_000).unwrap();
        let out = dated(vec![Cookie::new("a", "1"), Cookie::build(("b", "2")).expires(date).build()], now);
        assert_eq!(out[0].expires_datetime(), Some(now + UNDATED));
        assert_eq!(out[1].expires_datetime(), Some(date));
    }

    /// Needs Chrome or Brave. Runs hidden, on a site of this test and with a made-up profile of this test.
    #[test]
    #[ignore = "starts the installed browser"]
    fn the_sign_ins_of_a_running_browser_come_over_without_a_visit_to_any_site() {
        use std::io::{Read, Write};
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let visits = Arc::new(AtomicUsize::new(0));
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let site = format!("http://127.0.0.1:{}/", server.local_addr().unwrap().port());
        let count = visits.clone();
        std::thread::spawn(move || {
            for stream in server.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 4096]);
                count.fetch_add(1, Ordering::SeqCst);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nSet-Cookie: kept=1; Max-Age=9999; HttpOnly\r\nSet-Cookie: visit=2; Path=/\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
            }
        });
        let (person, support) = (tempdir().unwrap(), tempdir().unwrap());
        let browser = browser::find_any_chromium().unwrap();
        let mut window = Running::start_page_hidden(browser.clone(), person.path(), &site).unwrap();
        // Chromium saves its cookies every 30 seconds.
        let start = std::time::Instant::now();
        let found = loop {
            std::thread::sleep(Duration::from_secs(3));
            let found = read(support.path(), browser.clone(), &person.path().join("Default")).unwrap_or_default();
            if found.len() >= 2 {
                break found;
            }
            assert!(start.elapsed() < Duration::from_secs(60), "found only {}", found.len());
        };
        assert!(window.alive().unwrap(), "the browser of the person goes on");
        window.quit().unwrap();
        let mut names: Vec<_> = found.iter().map(|c| (c.name(), c.value(), c.expires_datetime().is_some())).collect();
        names.sort();
        assert_eq!(names, [("kept", "1", true), ("visit", "2", false)]);
        assert!(!support.path().join("agent-browser/bring").exists(), "the copy is deleted");

        // Nobody else can visit the site now, and the hidden start cannot even when it is told to.
        let seen = visits.load(Ordering::SeqCst);
        let port = reserve(0).unwrap().local_addr().unwrap().port();
        let hidden = Running::start_copy(browser, support.path(), port).unwrap();
        login::ask(hidden, port, "Page.navigate", json!({ "url": site })).unwrap();
        assert_eq!(visits.load(Ordering::SeqCst), seen, "the hidden start has a network");
    }
}
