//! Finds the application that the person has named and opens it.
use super::judge::norm;
use objc2::rc::{Retained, autoreleasepool};
use objc2_app_kit::{NSApplicationActivationOptions, NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};
use objc2_foundation::{NSFileManager, NSString};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

/// An application in front, or one that is running.
#[derive(Clone, Debug, PartialEq)]
pub struct Running {
    pub pid: i32,
    pub name: String,
    pub id: String,
    pub path: PathBuf,
}

fn running(app: &NSRunningApplication) -> Running {
    Running {
        pid: app.processIdentifier(),
        name: app.localizedName().map(|n| n.to_string()).unwrap_or_default(),
        id: app.bundleIdentifier().map(|n| n.to_string()).unwrap_or_default(),
        path: app.bundleURL().and_then(|url| url.path()).map(|p| real(Path::new(&p.to_string()))).unwrap_or_default(),
    }
}
fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.into())
}

pub fn front() -> Option<Running> {
    autoreleasepool(|_| NSWorkspace::sharedWorkspace().frontmostApplication().map(|app| running(&app)))
}
fn all() -> Vec<Running> {
    autoreleasepool(|_| {
        NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .filter(|app| app.activationPolicy() == NSApplicationActivationPolicy::Regular)
            .map(|app| running(&app))
            .collect()
    })
}
pub fn at(path: &Path) -> Option<Running> {
    all().into_iter().find(|app| app.path == path)
}
fn with_pid(pid: i32) -> Option<Retained<NSRunningApplication>> {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
}
pub fn bring_back(pid: i32) -> bool {
    autoreleasepool(|_| with_pid(pid).is_some_and(|app| app.activateWithOptions(NSApplicationActivationOptions::empty())))
}
/// Asks it to end, like ⌘Q: it may still ask about what is not saved.
pub fn quit(pid: i32) -> bool {
    autoreleasepool(|_| with_pid(pid).is_some_and(|app| app.terminate()))
}

fn installed() -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = [
        "/Applications",
        "/System/Applications",
        "/System/Applications/Utilities",
        "/System/Cryptexes/App/System/Applications",
    ]
    .map(PathBuf::from)
    .into();
    folders.extend(std::env::var_os("HOME").map(|home| Path::new(&home).join("Applications")));
    let mut found = vec![PathBuf::from("/System/Library/CoreServices/Finder.app")];
    let mut inner = Vec::new();
    let is_app = |path: &Path| path.extension().is_some_and(|e| e == "app");
    let entries = |folder: &Path| std::fs::read_dir(folder).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    for folder in &folders {
        for path in entries(folder) {
            if is_app(&path) {
                found.push(path);
            } else if folder == Path::new("/Applications") && path.is_dir() {
                inner.extend(entries(&path).into_iter().filter(|p| is_app(p)));
            }
        }
    }
    found.extend(inner);
    found
}

/// The one application among `known` (path and its names) that is called so.
pub fn pick(known: &[(PathBuf, Vec<String>)], said: &str, alias: Option<&str>) -> Option<PathBuf> {
    let named = |name: &str| -> BTreeSet<&PathBuf> {
        let name = norm(name);
        known.iter().filter(|(_, names)| names.iter().any(|n| norm(n) == name)).map(|(path, _)| path).collect()
    };
    let mut fit = named(said);
    if fit.is_empty() {
        fit = alias.map(named).unwrap_or_default();
    }
    (fit.len() == 1).then(|| fit.into_iter().next().cloned()).flatten()
}

pub fn find(said: &str) -> Option<PathBuf> {
    let alias = super::super::resolve_app_alias(said);
    let mut known: Vec<(PathBuf, Vec<String>)> = autoreleasepool(|_| {
        let files = NSFileManager::defaultManager();
        installed()
            .into_iter()
            .map(|path| {
                let shown = files.displayNameAtPath(&NSString::from_str(&path.to_string_lossy())).to_string();
                let file = path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                (real(&path), vec![shown.trim_end_matches(".app").to_string(), file])
            })
            .collect()
    });
    known.extend(all().into_iter().filter(|app| !app.path.as_os_str().is_empty()).map(|app| (app.path, vec![app.name])));
    pick(&known, said, alias.as_deref())
}

pub fn open(path: &Path) -> bool {
    std::process::Command::new("/usr/bin/open")
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_application_with_that_name_is_opened_and_two_are_a_question() {
        let app = |path: &str, names: &[&str]| (PathBuf::from(path), names.iter().map(ToString::to_string).collect::<Vec<_>>());
        let known = [
            app("/A/Notes.app", &["Notatki", "Notes"]),
            app("/A/Spotify.app", &["Spotify"]),
            app("/A/Music.app", &["Muzyka", "Music"]),
            app("/A/Editor.app", &["Editor"]),
            app("/B/Editor.app", &["Editor"]),
            app("/A/Notes.app", &["Notatki"]),
        ];
        let find = |said, alias| pick(&known, said, alias).map(|p| p.to_string_lossy().into_owned());
        assert_eq!(find("notatki", Some("Notes")).as_deref(), Some("/A/Notes.app"));
        assert_eq!(find("muzyka", Some("Spotify")).as_deref(), Some("/A/Music.app"), "its own name comes first");
        assert_eq!(find("piosenki", Some("Spotify")).as_deref(), Some("/A/Spotify.app"));
        assert_eq!(find("editor", None), None);
        assert_eq!(find("raport", Some("raport")), None);
    }

    #[test]
    fn finds_an_application_of_this_mac_without_opening_it() {
        assert!(find("Kalkulator").is_some());
        assert!(find("Safari").is_some());
        assert_eq!(find("nie ma takiej aplikacji"), None);
    }
}
