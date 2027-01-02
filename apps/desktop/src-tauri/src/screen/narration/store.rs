//! Private local storage for screen narration frames (`<support_dir>/narrations/<session-id>/`).
//! - All functions accept `root: &Path` directly (zero `support_dir()` calls inside testable code).
//! - Unix: directory `0700`, files `0600`, `create_new(true)`, no symlink traversal.
//! - Windows: owner-only ACL via `crate::background::command`.
//! - Automatic 7-day TTL pruning plus immediate zero-overwrite wipe on discard, cancel, or lock.

use rand::RngCore;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

const STAMP_FILE: &str = ".created_ms";

pub fn random_session_id() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn is_valid_session_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub fn is_valid_frame_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

pub fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() {
            return Err("Katalog nagrań nie może być dowiązaniem symbolicznym.".into());
        }
        if !meta.is_dir() {
            return Err("Ścieżka katalogu nagrań nie jest katalogiem.".into());
        }
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)
                .map_err(|e| format!("Nie udało się utworzyć katalogu nagrań: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            fs::create_dir_all(dir)
                .map_err(|e| format!("Nie udało się utworzyć katalogu nagrań: {e}"))?;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Nie udało się ustawić uprawnień katalogu nagrań: {e}"))?;
    }
    #[cfg(windows)]
    {
        restrict_windows_acl(dir)?;
    }
    Ok(())
}

#[cfg(windows)]
fn restrict_windows_acl(path: &Path) -> Result<(), String> {
    let who = crate::background::command("whoami")
        .args(["/user", "/fo", "csv", "/nh"])
        .output()
        .map_err(|e| format!("whoami nie powiodło się: {e}"))?;
    if !who.status.success() {
        return Err(format!("whoami zwróciło błąd {}", who.status));
    }
    let out = String::from_utf8_lossy(&who.stdout);
    let sid = out
        .trim()
        .rsplit(',')
        .next()
        .map(|s| s.trim().trim_matches('"'))
        .filter(|s| {
            s.len() > 4
                && s.starts_with("S-1-")
                && !s.ends_with('-')
                && s[4..].bytes().all(|b| b.is_ascii_digit() || b == b'-')
        })
        .ok_or_else(|| "Nie udało się ustalić SID bieżącego użytkownika Windows.".to_string())?;
    let grant = format!("*{sid}:(F)");
    let status = crate::background::command("icacls")
        .arg(path)
        .args(["/inheritance:r", "/grant:r", &grant])
        .output()
        .map_err(|e| format!("icacls nie powiodło się: {e}"))?;
    if !status.status.success() {
        return Err(format!(
            "icacls zwróciło błąd ({}): {}",
            status.status,
            String::from_utf8_lossy(&status.stderr).trim()
        ));
    }
    Ok(())
}

fn write_private_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(path)
        .map_err(|e| format!("Nie udało się zapisać klatki nagrania: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("Błąd zapisu klatki nagrania: {e}"))?;
    let _ = file.flush();
    Ok(())
}

pub fn create_session_dir(root: &Path, session_id: &str, now_ms: i64) -> Result<PathBuf, String> {
    if !is_valid_session_id(session_id) {
        return Err("Nieprawidłowy identyfikator sesji nagrania.".into());
    }
    ensure_private_dir(root)?;
    let dir = root.join(session_id);
    ensure_private_dir(&dir)?;
    let stamp = dir.join(STAMP_FILE);
    if !stamp.exists() {
        write_private_new(&stamp, now_ms.to_string().as_bytes())?;
    }
    Ok(dir)
}

pub fn save_frame_file(
    session_dir: &Path,
    frame_id: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    if !is_valid_frame_id(frame_id) {
        return Err("Nieprawidłowy identyfikator klatki.".into());
    }
    let safe_ext = match ext {
        "png" | "jpg" | "jpeg" => ext,
        _ => "jpg",
    };
    let path = session_dir.join(format!("frame-{frame_id}.{safe_ext}"));
    write_private_new(&path, bytes)?;
    Ok(path)
}

/// Overwrites regular file bytes with zeros before removing it from disk.
pub fn overwrite_and_remove(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return;
    }
    let len = meta.len().min(32 * 1024 * 1024) as usize;
    if len > 0
        && let Ok(mut f) = OpenOptions::new().write(true).open(path)
    {
        let zeros = vec![0u8; len.min(64 * 1024)];
        let mut left = len;
        while left > 0 {
            let chunk = left.min(zeros.len());
            if f.write_all(&zeros[..chunk]).is_err() {
                break;
            }
            left -= chunk;
        }
        let _ = f.flush();
    }
    let _ = fs::remove_file(path);
}

pub fn delete_frame_by_id(root: &Path, session_id: &str, frame_id: &str) -> Result<(), String> {
    if !is_valid_session_id(session_id) || !is_valid_frame_id(frame_id) {
        return Err("Nieprawidłowy identyfikator sesji lub klatki.".into());
    }
    let dir = root.join(session_id);
    if !dir.is_dir() {
        return Ok(());
    }
    for ext in ["jpg", "jpeg", "png"] {
        let candidate = dir.join(format!("frame-{frame_id}.{ext}"));
        if candidate.exists() {
            overwrite_and_remove(&candidate);
        }
    }
    Ok(())
}

/// Securely wipes all files inside a narration session directory and removes the directory.
pub fn wipe_session_dir(root: &Path, session_id: &str) {
    if !is_valid_session_id(session_id) {
        return;
    }
    let dir = root.join(session_id);
    let Ok(meta) = fs::symlink_metadata(&dir) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return;
    }
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            overwrite_and_remove(&entry.path());
        }
    }
    let _ = fs::remove_dir(&dir);
}

fn read_created_ms(dir: &Path) -> Option<i64> {
    if let Ok(raw) = fs::read_to_string(dir.join(STAMP_FILE))
        && let Ok(ms) = raw.trim().parse::<i64>()
    {
        return Some(ms);
    }
    fs::metadata(dir)
        .ok()?
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as i64)
}

/// Deletes every narration session directory older than `ttl_ms` (default 7 days).
pub fn prune_expired(root: &Path, now_ms: i64, ttl_ms: i64) -> usize {
    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !is_valid_session_id(name) {
            continue;
        }
        let expired = read_created_ms(&path).is_some_and(|created| now_ms.saturating_sub(created) >= ttl_ms);
        if expired {
            wipe_session_dir(root, name);
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::narration::core::TTL_MS;

    #[test]
    fn session_storage_writes_deletes_single_frame_wipes_and_prunes_after_ttl() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("narrations");
        let old_id = "0123456789abcdef0123456789abcdef";
        let fresh_id = "fedcba9876543210fedcba9876543210";

        let now = 1_800_000_000_000i64;
        let old_dir = create_session_dir(&root, old_id, now - TTL_MS - 1000).unwrap();
        let fresh_dir = create_session_dir(&root, fresh_id, now - 60_000).unwrap();

        let f1 = save_frame_file(&fresh_dir, "f1", "jpg", b"fake-jpeg-data-1").unwrap();
        let f2 = save_frame_file(&fresh_dir, "f2", "jpg", b"fake-jpeg-data-2").unwrap();
        save_frame_file(&old_dir, "f1", "jpg", b"old-jpeg-data").unwrap();

        assert!(f1.exists() && f2.exists());
        delete_frame_by_id(&root, fresh_id, "f1").unwrap();
        assert!(!f1.exists());
        assert!(f2.exists());

        // Traversal / bad IDs rejected cleanly.
        assert!(delete_frame_by_id(&root, "../evil", "f2").is_err());
        assert!(create_session_dir(&root, "bad-id", now).is_err());

        // Prune removes expired 7-day-old session and keeps fresh session.
        let pruned = prune_expired(&root, now, TTL_MS);
        assert_eq!(pruned, 1);
        assert!(!old_dir.exists());
        assert!(fresh_dir.exists());

        // Immediate wipe removes fresh session completely.
        wipe_session_dir(&root, fresh_id);
        assert!(!fresh_dir.exists());
    }
}
