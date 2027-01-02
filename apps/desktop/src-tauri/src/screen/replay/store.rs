//! One file for each recording, on this computer only. What the person typed stands in it, so nobody else may read it.
use super::Recording;
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};

/// It is the name of a file, so nothing else may be in it.
pub(crate) fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    is_id(id).then(|| dir.join(format!("{id}.json"))).ok_or_else(|| "Invalid recording id".into())
}

pub(crate) fn save(dir: &Path, recording: &Recording) -> Result<(), String> {
    recording.check()?;
    let text = serde_json::to_vec_pretty(recording).map_err(|e| e.to_string())?;
    crate::accounts::write_atomic(&file(dir, &recording.id)?, &text)
}

fn read(path: &Path) -> Result<Recording, String> {
    let text = std::fs::read(path).map_err(|e| e.to_string())?;
    let recording: Recording = serde_json::from_slice(&text).map_err(|e| e.to_string())?;
    recording.check()?;
    let named = path.file_stem().and_then(|name| name.to_str()) == Some(recording.id.as_str());
    named.then_some(recording).ok_or_else(|| "Invalid recording: id".into())
}

pub(crate) fn load(dir: &Path, id: &str) -> Result<Recording, String> {
    read(&file(dir, id)?)
}

/// All of them by name, and the names of the files that could not be read: one broken file hides no other.
pub(crate) fn list(dir: &Path) -> Result<(Vec<Recording>, Vec<String>), String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok((vec![], vec![])),
        Err(e) => return Err(e.to_string()),
    };
    let (mut good, mut broken) = (Vec::new(), Vec::new());
    for path in entries.filter_map(|entry| Some(entry.ok()?.path())) {
        let id = path.file_stem().and_then(|name| name.to_str()).unwrap_or_default().to_string();
        if path.extension().is_none_or(|ext| ext != "json") || id.starts_with('.') {
            continue;
        }
        match read(&path) {
            Ok(recording) => good.push(recording),
            Err(_) => broken.push(id),
        }
    }
    good.sort_by(|a, b| (a.name.to_lowercase(), &a.id).cmp(&(b.name.to_lowercase(), &b.id)));
    broken.sort();
    Ok((good, broken))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn image_file(dir: &Path, id: &str, step: usize) -> Result<PathBuf, String> {
    is_id(id)
        .then(|| dir.join(format!("{id}-step-{step}.png")))
        .ok_or_else(|| "Invalid recording id".into())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn save_image(dir: &Path, id: &str, step: usize, png: &[u8]) -> Result<String, String> {
    let path = image_file(dir, id, step)?;
    crate::accounts::write_atomic(&path, png)?;
    Ok(path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string())
}

pub(crate) fn delete_images(dir: &Path, id: &str) -> Result<(), String> {
    if !is_id(id) {
        return Err("Invalid recording id".into());
    }
    let prefix = format!("{id}-step-");
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    for path in entries.filter_map(|e| Some(e.ok()?.path())) {
        if path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(&prefix) && n.ends_with(".png")) {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(())
}

pub(crate) fn delete(dir: &Path, id: &str) -> Result<(), String> {
    let res = match std::fs::remove_file(file(dir, id)?) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    };
    let _ = delete_images(dir, id);
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::replay::{Act, Step, VERSION, target::Target};

    fn recording(id: &str, act: Act) -> Recording {
        Recording { version: VERSION, id: id.into(), name: id.into(), origin: None, engine: Default::default(), keys: None, voice: None, steps: vec![Step { label: None, act }] }
    }

    #[test]
    fn a_recording_comes_back_as_it_was_and_a_broken_one_hides_no_other() {
        let dir = tempfile::tempdir().unwrap();
        let field = Target { role: "AXTextField".into(), names: vec!["Miesiąc".into()], ..Target::default() };
        let good = recording("raport", Act::Type { target: field, text: "grudzień 2026".into(), ask: true, replace: false });
        save(dir.path(), &good).unwrap();
        assert_eq!(load(dir.path(), "raport").unwrap(), good);
        std::fs::write(dir.path().join("zepsuty.json"), "{").unwrap();
        assert_eq!(list(dir.path()).unwrap(), (vec![good], vec!["zepsuty".to_string()]));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.path().join("raport.json")).unwrap().permissions().mode() & 0o077, 0);
        }
        save_image(dir.path(), "raport", 0, b"png").unwrap();
        assert!(dir.path().join("raport-step-0.png").exists());
        delete(dir.path(), "raport").unwrap();
        assert!(load(dir.path(), "raport").is_err());
        assert!(!dir.path().join("raport-step-0.png").exists());
    }

    #[test]
    fn neither_a_path_nor_a_password_nor_a_hidden_return_gets_in() {
        let dir = tempfile::tempdir().unwrap();
        let open = || Act::Open { app: "app".into() };
        for id in ["../x", "a/b", "", "A", "x.json"] {
            assert!(save(dir.path(), &recording(id, open())).is_err(), "{id}");
            assert!(delete(dir.path(), id).is_err(), "{id}");
        }
        let typed = |secret, text: &str| Act::Type { target: Target { secret, ..Target::default() }, text: text.into(), ask: false, replace: false };
        assert!(save(dir.path(), &recording("a", typed(true, "tajne"))).is_err());
        assert!(save(dir.path(), &recording("a", typed(false, "tak\n"))).is_err());
        assert!(save(dir.path(), &recording("a", typed(false, "tak"))).is_ok());
    }
}
