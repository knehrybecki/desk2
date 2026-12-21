//! Main-display screenshots for the Live screen session. The PNG goes to
//! `<support>/live/` and only the newest few are kept.
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

/// Longest edge sent to the model; keeps the image cheap and the click
/// coordinates easy to scale back to display points.
const MAX_EDGE: u32 = 1568;
const KEEP: usize = 4;
static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub path: String,
    /// Size of the PNG in pixels (what the model sees).
    pub width: u32,
    pub height: u32,
    /// Size of the primary display in Quartz points (what clicks use).
    pub screen_width: f64,
    pub screen_height: f64,
    /// The same PNG, for the preview (the webview cannot read local files).
    pub png_base64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_window: Option<String>,
}

/// Width and height from the IHDR chunk of a PNG.
pub fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || &bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let be = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
    let (w, h) = (be(16), be(20));
    (w > 0 && h > 0).then_some((w, h))
}

/// Deletes all but the newest `keep` `live-*.png` files of `dir`.
pub fn prune(dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut files: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("live-") && n.ends_with(".png"))
        })
        .collect();
    // Names carry a millisecond stamp of fixed width, so name order is age order.
    files.sort();
    let drop = files.len().saturating_sub(keep);
    for old in files.into_iter().take(drop) {
        let _ = fs::remove_file(old);
    }
}

fn next_path(dir: &Path) -> PathBuf {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    dir.join(format!("live-{ms:016}-{seq:06}.png"))
}

/// Checks lock state before preparing or collecting a capture, and deletes any
/// artifact written if lock state changed before completion or collection failed.
pub(super) fn run_capture_with_fence<C, F>(
    support: &Path,
    check_unlocked: C,
    collect: F,
) -> Result<Capture, String>
where
    C: Fn() -> Result<(), String>,
    F: FnOnce(&Path) -> Result<Capture, String>,
{
    check_unlocked()?;
    let dir = support.join("live");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    check_unlocked()?;
    prune(&dir, KEEP - 1);
    let path = next_path(&dir);
    check_unlocked()?;
    match collect(&path) {
        Ok(cap) => {
            if let Err(e) = check_unlocked() {
                let _ = fs::remove_file(&path);
                return Err(e);
            }
            Ok(cap)
        }
        Err(e) => {
            let _ = fs::remove_file(&path);
            Err(e)
        }
    }
}

#[cfg(target_os = "macos")]
pub fn capture_with_fence<C>(support: &Path, check_unlocked: C) -> Result<Capture, String>
where
    C: Fn() -> Result<(), String>,
{
    let denied = || {
        tr!(
            "Włącz Nagrywanie ekranu dla Desk w ustawieniach prywatności macOS.",
            "Enable Screen Recording for Desk in macOS Privacy & Security."
        )
        .to_string()
    };
    // Preflight before invoking `/usr/sbin/screencapture` so macOS never spams
    // the modal "wants to record this computer's screen" prompt on every turn.
    if !objc2_core_graphics::CGPreflightScreenCaptureAccess() {
        return Err(denied());
    }
    run_capture_with_fence(support, &check_unlocked, |path| {
        let target_before = super::ax::active_window();
        check_unlocked()?;
        let status = Command::new("/usr/sbin/screencapture")
            .args(["-x", "-m", "-t", "png"])
            .arg(path)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() || !path.exists() {
            return Err(denied());
        }
        check_unlocked()?;
        // Best effort: shrink the long edge; the original is fine if sips is missing.
        let _ = Command::new("/usr/bin/sips")
            .arg("-Z")
            .arg(MAX_EDGE.to_string())
            .arg(path)
            .output();
        check_unlocked()?;
        let target_after = super::ax::active_window();
        if target_before != target_after {
            return Err("Active window changed during capture".into());
        }
        let head = fs::read(path).map_err(|e| e.to_string())?;
        let (width, height) = png_size(&head).ok_or_else(denied)?;
        use base64::Engine;
        let png_base64 = base64::engine::general_purpose::STANDARD.encode(&head);
        let bounds = core_graphics::display::CGDisplay::main().bounds();
        let (target_app, target_window) = match target_after {
            Some((app, window)) => (Some(app), Some(window)),
            None => (None, None),
        };
        Ok(Capture {
            path: path.display().to_string(),
            width,
            height,
            screen_width: bounds.size.width,
            screen_height: bounds.size.height,
            png_base64,
            target_app,
            target_window,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        b.extend(w.to_be_bytes());
        b.extend(h.to_be_bytes());
        b
    }

    #[test]
    fn reads_the_size_from_the_png_header_and_rejects_anything_else() {
        assert_eq!(png_size(&png(1568, 980)), Some((1568, 980)));
        assert_eq!(png_size(&png(0, 5)), None);
        assert_eq!(png_size(b"not a png at all, not even close"), None);
        assert_eq!(png_size(&png(1, 1)[..20]), None);
    }

    #[test]
    fn prune_keeps_the_newest_captures_and_leaves_other_files() {
        let dir = std::env::temp_dir().join(format!("desk-live-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for n in 1..=5 {
            fs::write(dir.join(format!("live-{n:016}.png")), b"x").unwrap();
        }
        fs::write(dir.join("notes.txt"), b"x").unwrap();
        prune(&dir, 2);
        let mut left: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(
            left,
            [
                format!("live-{:016}.png", 4),
                format!("live-{:016}.png", 5),
                "notes.txt".to_string()
            ]
        );
        let _ = fs::remove_dir_all(&dir);
        assert!(next_path(&dir).to_string_lossy().contains("live-"));
    }

    #[test]
    fn capture_fence_rejects_locked_queue_and_deletes_late_artifacts() {
        use std::sync::atomic::AtomicBool;
        let dir = std::env::temp_dir().join(format!("desk-live-fence-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let sample = |path: &Path| Capture {
            path: path.display().to_string(),
            width: 10,
            height: 10,
            screen_width: 100.0,
            screen_height: 100.0,
            png_base64: String::new(),
            target_app: None,
            target_window: None,
        };

        // 1. Locked before queued capture starts: collect must never run.
        let ran = AtomicBool::new(false);
        let res = run_capture_with_fence(
            &dir,
            || Err("Desk is locked".into()),
            |path| {
                ran.store(true, Ordering::SeqCst);
                Ok(sample(path))
            },
        );
        assert!(res.is_err());
        assert!(!ran.load(Ordering::SeqCst));
        assert!(!dir.join("live").exists());

        // 2. Locked while collect runs: late artifact is discarded from disk and error returned.
        let locked = AtomicBool::new(false);
        let written = std::sync::Mutex::new(None::<PathBuf>);
        let res = run_capture_with_fence(
            &dir,
            || {
                if locked.load(Ordering::SeqCst) {
                    Err("Desk is locked".into())
                } else {
                    Ok(())
                }
            },
            |path| {
                fs::write(path, png(10, 10)).unwrap();
                *written.lock().unwrap() = Some(path.to_path_buf());
                locked.store(true, Ordering::SeqCst);
                Ok(sample(path))
            },
        );
        assert!(res.is_err());
        assert!(!written.lock().unwrap().as_ref().unwrap().exists());

        // 3. Unlocked throughout: artifact is returned and preserved.
        let res = run_capture_with_fence(
            &dir,
            || Ok(()),
            |path| {
                fs::write(path, png(10, 10)).unwrap();
                Ok(sample(path))
            },
        );
        let cap = res.unwrap();
        assert!(Path::new(&cap.path).exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
