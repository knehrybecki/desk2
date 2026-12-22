//! Screenshots for the Live screen session: the display with the window the
//! person works in. The PNG goes to `<support>/live/` and only the newest few
//! are kept.
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const KEEP: usize = 4;
static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub path: String,
    /// Size of the PNG in pixels (what the model sees).
    pub width: u32,
    pub height: u32,
    /// The captured area in global Quartz points (what clicks use): its top
    /// left corner and its size.
    pub screen_x: f64,
    pub screen_y: f64,
    pub screen_width: f64,
    pub screen_height: f64,
    /// The same PNG, for the preview (the webview cannot read local files).
    pub png_base64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_window: Option<String>,
    /// Quartz number of that window: stays the same while its title changes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<i64>,
}

impl Capture {
    /// A pixel of the picture as a point of the desktop.
    pub fn to_desktop(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.screen_x + x * self.screen_width / f64::from(self.width),
            self.screen_y + y * self.screen_height / f64::from(self.height),
        )
    }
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

/// Is it one of the pictures that Desk takes itself? The chat asks before it
/// gives a file from outside of its own folder to the agent.
pub fn is_own(support: &Path, path: &Path) -> bool {
    let digits = |part: &str| part.bytes().all(|b| b.is_ascii_digit());
    path.parent() == Some(&support.join("live"))
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("live-")?.strip_suffix(".png")?.split_once('-'))
            .is_some_and(|(ms, seq)| ms.len() == 16 && seq.len() >= 6 && digits(ms) && digits(seq))
}

/// Checks lock state before preparing or collecting a capture, and deletes any
/// artifact written if lock state changed before completion or collection failed.
pub fn run_capture_with_fence<C, F>(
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
mod mac {
    use super::*;
    use crate::screen::{
        desktop::{self, Display},
        frame::{self, Rect},
        picture,
    };
    use std::process::Command;

    /// Longest edge sent to the model; keeps the image cheap and the click
    /// coordinates easy to scale back to display points.
    const MAX_EDGE: f64 = 1568.;
    /// The same for a whole display, which may be a very wide one.
    const WHOLE_EDGE: f64 = 2000.;
    /// Times to look again when the person switches windows meanwhile.
    const TRIES: u32 = 3;

    fn denied() -> String {
        tr!(
            "Włącz Nagrywanie ekranu dla Desk w ustawieniach prywatności macOS.",
            "Enable Screen Recording for Desk in macOS Privacy & Security."
        )
        .to_string()
    }

    /// The system's own tool, for macOS older than 14. It shows Desk's bar too.
    fn with_system_tool(path: &Path, area: Rect, edge: f64) -> Result<Vec<u8>, String> {
        let status = Command::new("/usr/sbin/screencapture")
            .args(["-x", "-t", "png", "-R"])
            .arg(format!("{},{},{},{}", area.x, area.y, area.w, area.h))
            .arg(path)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() || !path.exists() {
            return Err(denied());
        }
        // Best effort: shrink the long edge; the original is fine if sips is missing.
        let _ = Command::new("/usr/bin/sips")
            .arg("-Z")
            .arg(edge.to_string())
            .arg(path)
            .output();
        fs::read(path).map_err(|e| e.to_string())
    }

    /// A picture without the windows in `hidden` (Desk's bar and drawings).
    /// `whole`: all of the display, even a very wide one, so also what lies beside the
    /// window in front. That is why password managers are left out of it.
    pub fn capture_with_fence<C>(
        support: &Path,
        hidden: &[u32],
        whole: bool,
        check_unlocked: C,
    ) -> Result<Capture, String>
    where
        C: Fn() -> Result<(), String>,
    {
        // Preflight before taking a picture so macOS never spams the modal
        // "wants to record this computer's screen" prompt on every turn.
        if !objc2_core_graphics::CGPreflightScreenCaptureAccess() {
            return Err(denied());
        }
        let (pick, edge): (fn(_, &[Rect]) -> _, _) = if whole { (frame::whole, WHOLE_EDGE) } else { (frame::view, MAX_EDGE) };
        run_capture_with_fence(support, &check_unlocked, |path| {
            for _ in 0..TRIES {
                check_unlocked()?;
                let secret = if whole { desktop::secret_windows()? } else { Vec::new() };
                let hidden = [hidden, &secret].concat();
                let front = desktop::front();
                let window = front.as_ref().and_then(|front| front.window.as_ref());
                let displays = desktop::displays();
                let bounds: Vec<Rect> = displays.iter().map(|display| display.bounds).collect();
                let (index, area) =
                    pick(window.map(|window| window.bounds), &bounds).ok_or_else(denied)?;
                let display: &Display = &displays[index];
                let size = frame::picture_size(area, display.pixels_per_point, edge);
                let png = match picture::take(display, area, size, &hidden) {
                    Some(png) => {
                        fs::write(path, &png).map_err(|e| e.to_string())?;
                        png
                    }
                    // This way nothing can be left out.
                    None if !secret.is_empty() => {
                        return Err(tr!(
                            "Na ekranie jest menedżer haseł, więc Desk nie robi zdjęcia.",
                            "A password manager is on the screen, so Desk takes no picture."
                        )
                        .into());
                    }
                    None => with_system_tool(path, area, edge)?,
                };
                let now = desktop::front().and_then(|front| front.window);
                // One may have been opened meanwhile.
                if whole && desktop::secret_windows()?.iter().any(|id| !secret.contains(id)) {
                    continue;
                }
                if window.map(|window| window.number) != now.map(|window| window.number) {
                    continue;
                }
                let (width, height) = png_size(&png).ok_or_else(denied)?;
                use base64::Engine;
                return Ok(Capture {
                    path: path.display().to_string(),
                    width,
                    height,
                    screen_x: area.x,
                    screen_y: area.y,
                    screen_width: area.w,
                    screen_height: area.h,
                    png_base64: base64::engine::general_purpose::STANDARD.encode(&png),
                    target_app: front.as_ref().map(|front| front.app.clone()),
                    target_window: window
                        .filter(|window| !secret.iter().any(|id| i64::from(*id) == window.number))
                        .map(|window| window.title.clone()),
                    target_id: window.map(|window| window.number),
                });
            }
            Err(tr!(
                "Okno zmieniało się podczas robienia zdjęcia ekranu. Spróbuj jeszcze raz.",
                "The window kept changing while Desk looked at the screen. Try again."
            )
            .into())
        })
    }
}
#[cfg(target_os = "macos")]
pub use mac::capture_with_fence;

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

    fn sample(path: &Path) -> Capture {
        Capture {
            path: path.display().to_string(),
            width: 10,
            height: 10,
            screen_x: 0.0,
            screen_y: 0.0,
            screen_width: 100.0,
            screen_height: 100.0,
            png_base64: String::new(),
            target_app: None,
            target_window: None,
            target_id: None,
        }
    }

    #[test]
    fn a_pixel_of_the_picture_is_found_on_the_desktop_also_left_of_the_main_display() {
        let picture = Capture {
            width: 1568,
            height: 1045,
            screen_x: -2013.0,
            screen_y: -458.0,
            screen_width: 1800.0,
            screen_height: 1200.0,
            ..sample(Path::new("live.png"))
        };
        assert_eq!(picture.to_desktop(784.0, 0.0), (-1113.0, -458.0));
        assert_eq!(picture.to_desktop(0.0, 1045.0), (-2013.0, 742.0));
    }

    /// protocol ScreenCapture.
    #[test]
    fn the_payload_uses_the_field_names_of_the_protocol() {
        let target = Capture {
            target_app: Some("Mail".into()),
            target_window: Some("Inbox".into()),
            target_id: Some(94),
            ..sample(Path::new("live.png"))
        };
        assert_eq!(
            serde_json::to_value(target).unwrap(),
            serde_json::json!({
                "path": "live.png", "width": 10, "height": 10,
                "screenX": 0.0, "screenY": 0.0, "screenWidth": 100.0, "screenHeight": 100.0,
                "pngBase64": "", "targetApp": "Mail", "targetWindow": "Inbox", "targetId": 94
            })
        );
    }

    #[test]
    fn capture_fence_rejects_locked_queue_and_deletes_late_artifacts() {
        use std::sync::atomic::AtomicBool;
        let dir = std::env::temp_dir().join(format!("desk-live-fence-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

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
