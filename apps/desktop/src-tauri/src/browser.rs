//! Web pages leave the side panel for a real browser: BrowserOS, Brave or
//! Chrome when installed (Options picks which; "auto" tries BrowserOS, then
//! Brave, then Chrome), else the system's default browser.

use std::path::{Path, PathBuf};
use std::process::Command;

/// Supported operating systems for path lookup and cross-OS unit tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Macos,
    Windows,
    Linux,
}

pub fn current_os() -> Os {
    if cfg!(target_os = "macos") {
        Os::Macos
    } else if cfg!(windows) {
        Os::Windows
    } else {
        Os::Linux
    }
}

/// Source browser ids supported for profile discovery and same-browser launch.
pub const SOURCE_BROWSERS: [&str; 10] = [
    "chrome",
    "brave",
    "browseros",
    "arc",
    "edge",
    "vivaldi",
    "opera",
    "chromium",
    "dia",
    "comet",
];

/// Human-readable display name for a canonical source browser id.
pub fn display_name(id: &str) -> &'static str {
    match id {
        "chrome" => "Chrome",
        "brave" => "Brave",
        "browseros" => "BrowserOS",
        "arc" => "Arc",
        "edge" => "Edge",
        "vivaldi" => "Vivaldi",
        "opera" => "Opera",
        "chromium" => "Chromium",
        "dia" => "Dia",
        "comet" => "Comet",
        _ => "Browser",
    }
}

/// True when a BrowserOS user-data directory belongs to BrowserOS neo (`BrowserClaw`).
pub fn is_browseros_neo_dir(dir: &Path) -> bool {
    dir.components().any(|c| {
        c.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case("browserclaw")
    })
}

/// True when a BrowserOS app bundle or binary path belongs to BrowserOS neo (`BrowserClaw`).
pub fn is_browseros_neo_app(path: &Path) -> bool {
    path.components().any(|c| {
        let s = c.as_os_str().to_string_lossy().to_ascii_lowercase();
        s == "browseros neo.app"
            || s == "browseros-neo"
            || s == "browseros-neo.appimage"
            || s == "browserclaw"
    })
}

/// Variant-aware display name (distinguishes `BrowserOS neo` from classic `BrowserOS`).
pub fn display_name_for_source(id: &str, source_dir: Option<&Path>) -> &'static str {
    if id == "browseros" && source_dir.is_some_and(is_browseros_neo_dir) {
        "BrowserOS neo"
    } else {
        display_name(id)
    }
}

/// A browser found on this computer.
#[derive(Debug, Clone, PartialEq)]
pub struct Browser {
    pub name: &'static str,
    /// The `.app` bundle (macOS) or the executable.
    pub path: PathBuf,
}

/// Canonical source browser id for a discovered `Browser`.
pub fn id_of(browser: &Browser) -> &'static str {
    match browser.name {
        "BrowserOS" => "browseros",
        "Brave" => "brave",
        "Arc" => "arc",
        "Edge" => "edge",
        "Vivaldi" => "vivaldi",
        "Opera" => "opera",
        "Dia" => "dia",
        "Comet" => "comet",
        "Chromium" => "chromium",
        _ if cfg!(target_os = "linux")
            && browser
                .path
                .file_name()
                .is_some_and(|p| p.to_string_lossy().to_ascii_lowercase().starts_with("chromium")) =>
        {
            "chromium"
        }
        _ => "chrome",
    }
}

/// BrowserOS, Brave and Chrome, in the order `pref` asks for ("auto",
/// "browseros", "brave", "chrome", "chromium", "arc", "edge", "vivaldi",
/// "opera", "dia", "comet"; "system" = none).
fn wanted(pref: &str) -> &'static [&'static str] {
    match pref {
        "system" => &[],
        "browseros" => &["BrowserOS"],
        "brave" => &["Brave"],
        "chrome" => &["Chrome"],
        "chromium" => &["Chromium"],
        "arc" => &["Arc"],
        "edge" => &["Edge"],
        "vivaldi" => &["Vivaldi"],
        "opera" => &["Opera"],
        "dia" => &["Dia"],
        "comet" => &["Comet"],
        _ => &["BrowserOS", "Brave", "Chrome"],
    }
}

/// Candidate installation paths for `name` on `os`.
pub(crate) fn candidates_for(
    os: Os,
    name: &str,
    home: &Path,
    program_bases: &[PathBuf],
    path_dirs: &[PathBuf],
    exact: bool,
) -> Vec<PathBuf> {
    match os {
        Os::Macos => {
            let apps: &[&str] = match name {
                "BrowserOS" => &["BrowserOS.app", "BrowserOS neo.app"],
                "Brave" => &["Brave Browser.app"],
                "Chromium" => &["Chromium.app"],
                "Arc" => &["Arc.app"],
                "Edge" => &["Microsoft Edge.app"],
                "Vivaldi" => &["Vivaldi.app"],
                "Opera" => &["Opera.app"],
                "Dia" => &["Dia.app"],
                "Comet" => &["Comet.app"],
                _ => &["Google Chrome.app"],
            };
            let mut out = Vec::with_capacity(apps.len() * 2);
            for app in apps {
                out.push(Path::new("/Applications").join(app));
            }
            for app in apps {
                out.push(home.join("Applications").join(app));
            }
            out
        }
        Os::Windows => {
            let rels: &[&str] = match name {
                // BrowserOS upstream docs mention BrowserOS; the inspected macOS
                // BrowserOS neo bundle reports CrProductDirName=BrowserClaw.
                "BrowserOS" => &[
                    r"BrowserOS\Application\browseros.exe",
                    r"BrowserOS\Application\chrome.exe",
                    r"BrowserClaw\Application\chrome.exe",
                    r"BrowserClaw\Application\browseros.exe",
                    r"Programs\BrowserOS\BrowserOS.exe",
                ],
                "Brave" => &[r"BraveSoftware\Brave-Browser\Application\brave.exe"],
                "Chromium" => &[r"Chromium\Application\chrome.exe"],
                "Arc" => &[r"Arc\Application\arc.exe"],
                "Edge" => &[r"Microsoft\Edge\Application\msedge.exe"],
                "Vivaldi" => &[r"Vivaldi\Application\vivaldi.exe"],
                "Opera" => &[
                    r"Programs\Opera\opera.exe",
                    r"Opera\opera.exe",
                    r"Programs\Opera\launcher.exe",
                ],
                "Dia" => &[r"Dia\Application\dia.exe"],
                "Comet" => &[
                    r"Perplexity\Comet\Application\comet.exe",
                    r"Comet\Application\comet.exe",
                ],
                _ => &[r"Google\Chrome\Application\chrome.exe"],
            };
            program_bases
                .iter()
                .flat_map(|base| rels.iter().map(move |rel| base.join(rel)))
                .collect()
        }
        Os::Linux => {
            let bins: &[&str] = match name {
                "BrowserOS" => &["browseros", "browseros-neo", "browser-os"],
                "Brave" => &["brave-browser", "brave", "brave-browser-stable"],
                "Chromium" => &["chromium", "chromium-browser"],
                "Arc" => &["arc", "arc-browser"],
                "Edge" => &["microsoft-edge", "microsoft-edge-stable"],
                "Vivaldi" => &["vivaldi", "vivaldi-stable"],
                "Opera" => &["opera", "opera-stable"],
                "Dia" => &["dia"],
                "Comet" => &["comet"],
                _ if exact => &["google-chrome", "google-chrome-stable"],
                _ => &["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"],
            };
            let mut out: Vec<PathBuf> = path_dirs
                .iter()
                .flat_map(|dir| bins.iter().map(move |b| dir.join(b)))
                .collect();
            if name == "BrowserOS" {
                out.push(Path::new("/opt").join("BrowserOS").join("browseros"));
                out.push(Path::new("/opt").join("BrowserOS").join("chrome"));
                out.push(home.join("Applications").join("BrowserOS.AppImage"));
                out.push(home.join("Applications").join("BrowserOS-neo.AppImage"));
            }
            out
        }
    }
}

/// Candidate user-data directories holding `Local State` and profile folders.
pub(crate) fn user_data_dirs_for(
    os: Os,
    source: &str,
    home: &Path,
    local_app_data: Option<&Path>,
    xdg_config: Option<&Path>,
) -> Vec<PathBuf> {
    match os {
        Os::Macos => {
            let base = home.join("Library").join("Application Support");
            match source {
                // Verified from /Applications/BrowserOS neo.app/Contents/Info.plist
                // (`CrProductDirName = BrowserClaw`); classic builds use `BrowserOS`.
                "browseros" => vec![base.join("BrowserClaw"), base.join("BrowserOS")],
                "brave" => vec![base.join("BraveSoftware").join("Brave-Browser")],
                "chrome" => vec![base.join("Google").join("Chrome")],
                "chromium" => vec![base.join("Chromium")],
                "arc" => vec![base.join("Arc").join("User Data")],
                "edge" => vec![base.join("Microsoft Edge")],
                "vivaldi" => vec![base.join("Vivaldi")],
                "opera" => vec![base.join("com.operasoftware.Opera")],
                "dia" => vec![base.join("Dia").join("User Data")],
                "comet" => vec![base.join("Comet")],
                _ => Vec::new(),
            }
        }
        Os::Windows => {
            let base = local_app_data
                .map(Path::to_path_buf)
                .unwrap_or_else(|| home.join("AppData").join("Local"));
            match source {
                "browseros" => vec![
                    base.join("BrowserClaw").join("User Data"),
                    base.join("BrowserOS").join("User Data"),
                ],
                "brave" => vec![base.join("BraveSoftware").join("Brave-Browser").join("User Data")],
                "chrome" => vec![base.join("Google").join("Chrome").join("User Data")],
                "chromium" => vec![base.join("Chromium").join("User Data")],
                "arc" => vec![
                    base.join("Packages")
                        .join("TheBrowserCompany.Arc_ttt1ap7aakyb4")
                        .join("LocalCache")
                        .join("Local")
                        .join("Arc")
                        .join("User Data"),
                    base.join("Arc").join("User Data"),
                ],
                "edge" => vec![base.join("Microsoft").join("Edge").join("User Data")],
                "vivaldi" => vec![base.join("Vivaldi").join("User Data")],
                "opera" => vec![
                    home.join("AppData")
                        .join("Roaming")
                        .join("Opera Software")
                        .join("Opera Stable"),
                    base.join("Opera Software").join("Opera Stable"),
                ],
                "dia" => vec![base.join("Dia").join("User Data")],
                "comet" => vec![
                    base.join("Perplexity").join("Comet").join("User Data"),
                    base.join("Comet").join("User Data"),
                ],
                _ => Vec::new(),
            }
        }
        Os::Linux => {
            let base = xdg_config
                .map(Path::to_path_buf)
                .unwrap_or_else(|| home.join(".config"));
            match source {
                "browseros" => vec![
                    base.join("BrowserClaw"),
                    base.join("browseros"),
                    base.join("BrowserOS"),
                ],
                "brave" => vec![base.join("BraveSoftware").join("Brave-Browser")],
                "chrome" => vec![base.join("google-chrome")],
                "chromium" => vec![base.join("chromium")],
                "arc" => vec![base.join("arc")],
                "edge" => vec![base.join("microsoft-edge")],
                "vivaldi" => vec![base.join("vivaldi")],
                "opera" => vec![base.join("opera")],
                "dia" => vec![base.join("dia")],
                "comet" => vec![base.join("comet")],
                _ => Vec::new(),
            }
        }
    }
}

/// Real user-data directories to scan for `source` on this machine.
pub(crate) fn user_data_dirs(source: &str, home: &Path) -> Vec<PathBuf> {
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let xdg_config = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    user_data_dirs_for(
        current_os(),
        source,
        home,
        local_app_data.as_deref(),
        xdg_config.as_deref(),
    )
}

fn env_program_bases() -> Vec<PathBuf> {
    if cfg!(windows) {
        ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"]
            .iter()
            .filter_map(std::env::var_os)
            .map(PathBuf::from)
            .collect()
    } else {
        Vec::new()
    }
}

fn env_path_dirs() -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path).collect()
}

/// The browser `pref` asks for, if it is installed.
pub fn find(pref: &str) -> Option<Browser> {
    let home = dirs_home();
    let bases = env_program_bases();
    let path_dirs = env_path_dirs();
    let os = current_os();
    wanted(pref).iter().find_map(|&name| {
        candidates_for(os, name, &home, &bases, &path_dirs, false)
            .into_iter()
            .find(|p| p.exists())
            .map(|path| Browser { name, path })
    })
}

/// Exact browser lookup for the same-browser rule. On Linux, `chrome` does not
/// fall back to `chromium` because their profile encryption keys differ.
pub fn find_exact(source_id: &str) -> Option<Browser> {
    find_exact_for_source(source_id, None)
}

/// Find any installed Chromium-based browser suitable for Desk's headless/embedded
/// engine and isolated per-bot sessions, preferring standard Chromium engines first.
pub fn find_any_chromium() -> Option<Browser> {
    const ORDER: [&str; 10] = [
        "chrome",
        "brave",
        "chromium",
        "edge",
        "vivaldi",
        "arc",
        "opera",
        "dia",
        "comet",
        "browseros",
    ];
    ORDER.iter().find_map(|id| find_exact(id))
}

/// Select the exact installed browser path matching `source_id` (and for
/// BrowserOS, the exact variant: `BrowserOS neo` for `BrowserClaw`, classic
/// `BrowserOS` otherwise). Never falls back between variants.
pub(crate) fn pick_exact_for_source(
    source_id: &str,
    source_dir: Option<&Path>,
    found: &[PathBuf],
) -> Option<PathBuf> {
    if found.is_empty() {
        return None;
    }
    if source_id == "browseros"
        && let Some(dir) = source_dir
    {
        let want_neo = is_browseros_neo_dir(dir);
        return found
            .iter()
            .find(|p| is_browseros_neo_app(p) == want_neo)
            .cloned();
    }
    Some(found[0].clone())
}

/// Like `find_exact`, enforcing the exact BrowserOS variant (`BrowserOS neo`
/// for `BrowserClaw`, classic `BrowserOS` otherwise) with no cross-variant fallback.
pub fn find_exact_for_source(source_id: &str, source_dir: Option<&Path>) -> Option<Browser> {
    let name = match source_id {
        "browseros" => "BrowserOS",
        "brave" => "Brave",
        "chrome" => "Chrome",
        "chromium" => "Chromium",
        "arc" => "Arc",
        "edge" => "Edge",
        "vivaldi" => "Vivaldi",
        "opera" => "Opera",
        "dia" => "Dia",
        "comet" => "Comet",
        _ => return None,
    };
    let home = dirs_home();
    let bases = env_program_bases();
    let path_dirs = env_path_dirs();
    let os = current_os();
    let found: Vec<PathBuf> = candidates_for(os, name, &home, &bases, &path_dirs, true)
        .into_iter()
        .filter(|p| p.exists())
        .collect();
    let path = pick_exact_for_source(source_id, source_dir, &found)?;
    Some(Browser { name, path })
}

/// Extract `CFBundleExecutable` from a macOS `Info.plist` XML string.
fn plist_executable(xml: &str) -> Option<String> {
    let key = "<key>CFBundleExecutable</key>";
    let rest = xml.split_once(key)?.1;
    let after_open = rest.split_once("<string>")?.1;
    let value = after_open.split_once("</string>")?.0.trim();
    if value.is_empty() || value.contains('/') || value.contains('\\') {
        None
    } else {
        Some(value.to_string())
    }
}

/// Actual executable path to spawn (on macOS, reads `CFBundleExecutable` from
/// `Contents/Info.plist` and falls back to the `.app` stem).
pub fn executable(browser: &Browser) -> PathBuf {
    if cfg!(target_os = "macos") {
        let plist = browser.path.join("Contents").join("Info.plist");
        let name = std::fs::read_to_string(&plist)
            .ok()
            .and_then(|xml| plist_executable(&xml))
            .unwrap_or_else(|| {
                browser
                    .path
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            });
        return browser.path.join("Contents").join("MacOS").join(name);
    }
    browser.path.clone()
}

fn dirs_home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// Open an http(s) `url` (already checked by the caller) in `browser`.
pub fn open(browser: &Browser, url: &str) -> Result<(), String> {
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = Command::new("open");
        c.arg("-a").arg(&browser.path);
        c
    } else {
        Command::new(&browser.path)
    };
    cmd.arg(url).spawn().map(|_| ()).map_err(|e| format!("{}: {e}", browser.name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn abs(parts: &[&str]) -> PathBuf {
        let mut p = if cfg!(windows) {
            PathBuf::from(r"C:\")
        } else {
            PathBuf::from("/")
        };
        for part in parts {
            p.push(part);
        }
        p
    }

    #[test]
    fn prefers_browseros_then_brave_then_chrome() {
        assert_eq!(wanted("auto"), ["BrowserOS", "Brave", "Chrome"]);
        assert_eq!(wanted("browseros"), ["BrowserOS"]);
        assert_eq!(wanted("brave"), ["Brave"]);
        assert_eq!(wanted("chrome"), ["Chrome"]);
        assert_eq!(wanted("chromium"), ["Chromium"]);
        assert!(wanted("system").is_empty());
        assert!(find("system").is_none());
    }

    #[test]
    fn detects_browseros_brave_and_chrome_locations_per_os() {
        let home = abs(&["users", "me"]);
        let local_app = home.join("AppData").join("Local");
        let prog = abs(&["Program Files"]);
        let bin_dir = abs(&["usr", "bin"]);

        let mac_bos = candidates_for(Os::Macos, "BrowserOS", &home, &[], &[], false);
        assert!(mac_bos.contains(&Path::new("/Applications").join("BrowserOS.app")));
        assert!(mac_bos.contains(&Path::new("/Applications").join("BrowserOS neo.app")));
        assert!(mac_bos.contains(&home.join("Applications").join("BrowserOS neo.app")));

        let mac_chrome = candidates_for(Os::Macos, "Chrome", &home, &[], &[], false);
        assert_eq!(mac_chrome[1], home.join("Applications").join("Google Chrome.app"));

        let win_bos = candidates_for(
            Os::Windows,
            "BrowserOS",
            &home,
            &[local_app, prog.clone()],
            &[],
            false,
        );
        assert!(win_bos.iter().any(|p| p.ends_with(r"BrowserOS\Application\browseros.exe")));
        assert!(win_bos.iter().any(|p| p.ends_with(r"BrowserClaw\Application\chrome.exe")));
        let win_brave = candidates_for(Os::Windows, "Brave", &home, &[prog], &[], false);
        assert!(win_brave.iter().all(|p| p.ends_with(r"BraveSoftware\Brave-Browser\Application\brave.exe")));

        let linux_bos = candidates_for(Os::Linux, "BrowserOS", &home, &[], &[bin_dir.clone()], false);
        assert!(linux_bos.contains(&bin_dir.join("browseros")));
        assert!(linux_bos.contains(&home.join("Applications").join("BrowserOS.AppImage")));

        let linux_chrome_auto = candidates_for(Os::Linux, "Chrome", &home, &[], &[bin_dir.clone()], false);
        assert!(linux_chrome_auto.contains(&bin_dir.join("chromium")));
        let linux_chrome_exact = candidates_for(Os::Linux, "Chrome", &home, &[], &[bin_dir.clone()], true);
        assert!(linux_chrome_exact.contains(&bin_dir.join("google-chrome")));
        assert!(!linux_chrome_exact.contains(&bin_dir.join("chromium")));
    }

    #[test]
    fn user_data_dirs_cover_all_platforms_and_browserclaw() {
        let home = abs(&["users", "me"]);
        let local = abs(&["users", "me", "AppData", "Local"]);
        let xdg = abs(&["users", "me", "custom-config"]);

        let mac_bos = user_data_dirs_for(Os::Macos, "browseros", &home, None, None);
        assert_eq!(mac_bos[0], home.join("Library").join("Application Support").join("BrowserClaw"));
        assert_eq!(mac_bos[1], home.join("Library").join("Application Support").join("BrowserOS"));
        assert_eq!(
            user_data_dirs_for(Os::Macos, "brave", &home, None, None),
            vec![home.join("Library").join("Application Support").join("BraveSoftware").join("Brave-Browser")]
        );
        assert_eq!(
            user_data_dirs_for(Os::Macos, "chrome", &home, None, None),
            vec![home.join("Library").join("Application Support").join("Google").join("Chrome")]
        );

        let win_bos = user_data_dirs_for(Os::Windows, "browseros", &home, Some(&local), None);
        assert_eq!(win_bos[0], local.join("BrowserClaw").join("User Data"));
        assert_eq!(win_bos[1], local.join("BrowserOS").join("User Data"));
        assert_eq!(
            user_data_dirs_for(Os::Windows, "chrome", &home, Some(&local), None),
            vec![local.join("Google").join("Chrome").join("User Data")]
        );

        let linux_bos = user_data_dirs_for(Os::Linux, "browseros", &home, None, Some(&xdg));
        assert!(linux_bos.contains(&xdg.join("browseros")));
        assert!(linux_bos.contains(&xdg.join("BrowserClaw")));
        assert_eq!(user_data_dirs_for(Os::Linux, "chrome", &home, None, Some(&xdg)), vec![xdg.join("google-chrome")]);
        assert_eq!(user_data_dirs_for(Os::Linux, "chromium", &home, None, Some(&xdg)), vec![xdg.join("chromium")]);
    }

    #[test]
    fn parses_cf_bundle_executable_from_info_plist() {
        let xml = r#"<plist><dict><key>CFBundleExecutable</key><string>BrowserOS neo</string></dict></plist>"#;
        assert_eq!(plist_executable(xml).as_deref(), Some("BrowserOS neo"));
        assert_eq!(plist_executable("<dict><key>Other</key><string>X</string></dict>"), None);
        assert_eq!(plist_executable("<key>CFBundleExecutable</key><string>../bad</string>"), None);
    }

    #[test]
    fn maps_browser_ids_consistently() {
        let root = abs(&["apps"]);
        assert_eq!(id_of(&Browser { name: "BrowserOS", path: root.join("BrowserOS neo.app") }), "browseros");
        assert_eq!(id_of(&Browser { name: "Brave", path: root.join("Brave Browser.app") }), "brave");
        assert_eq!(id_of(&Browser { name: "Chrome", path: root.join("Google Chrome.app") }), "chrome");
        assert_eq!(id_of(&Browser { name: "Chromium", path: root.join("Chromium.app") }), "chromium");
    }

    #[test]
    fn browseros_variants_never_fall_back_to_each_other() {
        let classic_app = abs(&["Applications", "BrowserOS.app"]);
        let neo_app = abs(&["Applications", "BrowserOS neo.app"]);
        let classic_dir = abs(&["users", "neon", "Library", "Application Support", "BrowserOS"]);
        let neo_dir = abs(&["users", "me", "Library", "Application Support", "BrowserClaw"]);

        // Matching variant succeeds.
        assert_eq!(
            pick_exact_for_source("browseros", Some(&classic_dir), &[classic_app.clone()]),
            Some(classic_app.clone())
        );
        assert_eq!(
            pick_exact_for_source("browseros", Some(&neo_dir), &[neo_app.clone()]),
            Some(neo_app.clone())
        );
        // When both exist, each source dir picks only its own bundle.
        let both = [classic_app.clone(), neo_app.clone()];
        assert_eq!(
            pick_exact_for_source("browseros", Some(&classic_dir), &both),
            Some(classic_app.clone())
        );
        assert_eq!(
            pick_exact_for_source("browseros", Some(&neo_dir), &both),
            Some(neo_app.clone())
        );
        // Cross-variant fallback is strictly refused.
        assert_eq!(
            pick_exact_for_source("browseros", Some(&neo_dir), &[classic_app]),
            None
        );
        assert_eq!(
            pick_exact_for_source("browseros", Some(&classic_dir), &[neo_app]),
            None
        );
        // Variant-aware display names.
        assert_eq!(display_name_for_source("browseros", Some(&neo_dir)), "BrowserOS neo");
        assert_eq!(display_name_for_source("browseros", Some(&classic_dir)), "BrowserOS");
        assert_eq!(display_name_for_source("brave", None), "Brave");
        // Home directory containing "neo" does not misclassify classic BrowserOS.
        assert!(!is_browseros_neo_dir(&classic_dir));
        assert!(is_browseros_neo_dir(&neo_dir));

        // Windows and Linux variant paths match accurately as well.
        let win_neo_dir = abs(&["users", "me", "AppData", "Local", "BrowserClaw", "User Data"]);
        let win_classic_exe = abs(&["Program Files", "BrowserOS", "Application", "browseros.exe"]);
        let win_neo_exe = abs(&["users", "me", "AppData", "Local", "BrowserClaw", "Application", "chrome.exe"]);
        assert_eq!(
            pick_exact_for_source("browseros", Some(&win_neo_dir), &[win_classic_exe]),
            None
        );
        assert_eq!(
            pick_exact_for_source("browseros", Some(&win_neo_dir), &[win_neo_exe.clone()]),
            Some(win_neo_exe)
        );
        let linux_neo_bin = abs(&["usr", "bin", "browseros-neo"]);
        let linux_classic_bin = abs(&["usr", "bin", "browseros"]);
        let linux_neo_dir = abs(&["users", "me", ".config", "BrowserClaw"]);
        assert_eq!(
            pick_exact_for_source("browseros", Some(&linux_neo_dir), &[linux_classic_bin]),
            None
        );
        assert_eq!(
            pick_exact_for_source("browseros", Some(&linux_neo_dir), &[linux_neo_bin.clone()]),
            Some(linux_neo_bin)
        );
    }

    #[test]
    fn covers_all_chromium_source_browsers_across_platforms() {
        let home = abs(&["users", "me"]);
        let local = abs(&["users", "me", "AppData", "Local"]);
        let prog = abs(&["Program Files"]);
        let bin_dir = abs(&["usr", "bin"]);
        let xdg = abs(&["users", "me", ".config"]);

        assert_eq!(SOURCE_BROWSERS.len(), 10);
        for id in SOURCE_BROWSERS {
            assert_ne!(display_name(id), "Browser", "missing display name for {id}");
            assert!(!user_data_dirs_for(Os::Macos, id, &home, None, None).is_empty(), "mac user_data_dirs missing for {id}");
            assert!(!user_data_dirs_for(Os::Windows, id, &home, Some(&local), None).is_empty(), "win user_data_dirs missing for {id}");
            assert!(!user_data_dirs_for(Os::Linux, id, &home, None, Some(&xdg)).is_empty(), "linux user_data_dirs missing for {id}");
            let name = display_name(id);
            assert!(!candidates_for(Os::Macos, name, &home, &[], &[], true).is_empty(), "mac candidates missing for {name}");
            assert!(!candidates_for(Os::Windows, name, &home, &[prog.clone()], &[], true).is_empty(), "win candidates missing for {name}");
            assert!(!candidates_for(Os::Linux, name, &home, &[], &[bin_dir.clone()], true).is_empty(), "linux candidates missing for {name}");
            assert_eq!(id_of(&Browser { name, path: abs(&["Applications", "App.app"]) }), id);
        }

        let mac_support = home.join("Library").join("Application Support");
        assert_eq!(
            user_data_dirs_for(Os::Macos, "arc", &home, None, None),
            vec![mac_support.join("Arc").join("User Data")]
        );
        assert_eq!(
            user_data_dirs_for(Os::Macos, "edge", &home, None, None),
            vec![mac_support.join("Microsoft Edge")]
        );
        assert_eq!(
            user_data_dirs_for(Os::Macos, "vivaldi", &home, None, None),
            vec![mac_support.join("Vivaldi")]
        );
        assert_eq!(
            user_data_dirs_for(Os::Macos, "opera", &home, None, None),
            vec![mac_support.join("com.operasoftware.Opera")]
        );
        assert_eq!(
            user_data_dirs_for(Os::Macos, "dia", &home, None, None),
            vec![mac_support.join("Dia").join("User Data")]
        );
        assert_eq!(
            user_data_dirs_for(Os::Macos, "comet", &home, None, None),
            vec![mac_support.join("Comet")]
        );

        assert!(candidates_for(Os::Macos, "Arc", &home, &[], &[], true).contains(&Path::new("/Applications").join("Arc.app")));
        assert!(candidates_for(Os::Macos, "Edge", &home, &[], &[], true).contains(&Path::new("/Applications").join("Microsoft Edge.app")));
        assert!(candidates_for(Os::Macos, "Vivaldi", &home, &[], &[], true).contains(&Path::new("/Applications").join("Vivaldi.app")));
        assert!(candidates_for(Os::Macos, "Opera", &home, &[], &[], true).contains(&Path::new("/Applications").join("Opera.app")));
        assert!(candidates_for(Os::Macos, "Dia", &home, &[], &[], true).contains(&Path::new("/Applications").join("Dia.app")));
        assert!(candidates_for(Os::Macos, "Comet", &home, &[], &[], true).contains(&Path::new("/Applications").join("Comet.app")));
    }
}
