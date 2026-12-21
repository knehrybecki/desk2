//! State directory of the per-user server: token, port and pid files.
//! The token never leaves this directory except through `desk-serve token`,
//! which the owner's own SSH session calls.
use std::fs;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

pub fn home() -> PathBuf {
    if let Some(dir) = std::env::var_os("DESK_SERVE_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    home.join(".desk-serve")
}

fn private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
}

fn write_private(path: &Path, data: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    let _ = fs::remove_file(&tmp);
    let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
    f.write_all(data.as_bytes())?;
    f.sync_all()?;
    fs::rename(tmp, path)
}

/// Creates the token on first use (256 random bits, file mode 0600).
pub fn ensure_token(dir: &Path) -> std::io::Result<String> {
    private_dir(dir)?;
    let path = dir.join("token");
    if let Ok(existing) = fs::read_to_string(&path) {
        let existing = existing.trim().to_string();
        if existing.len() >= 32 {
            return Ok(existing);
        }
    }
    let token = (0..4).map(|_| format!("{:016x}", rand::random::<u64>())).collect::<String>();
    write_private(&path, &token)?;
    Ok(token)
}

pub fn read_token(dir: &Path) -> Option<String> {
    fs::read_to_string(dir.join("token")).ok().map(|s| s.trim().to_string()).filter(|s| s.len() >= 32)
}

pub fn write_port(dir: &Path, port: u16) -> std::io::Result<()> {
    private_dir(dir)?;
    write_private(&dir.join("port"), &port.to_string())
}
pub fn read_port(dir: &Path) -> Option<u16> {
    fs::read_to_string(dir.join("port")).ok()?.trim().parse().ok()
}
pub fn write_pid(dir: &Path, pid: u32) -> std::io::Result<()> {
    write_private(&dir.join("pid"), &pid.to_string())
}
pub fn read_pid(dir: &Path) -> Option<u32> {
    fs::read_to_string(dir.join("pid")).ok()?.trim().parse().ok()
}
pub fn pid_alive(pid: u32) -> bool {
    // Signal 0 only probes. EPERM means the pid exists but is not ours.
    unsafe { libc::kill(pid as i32, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) }
}

/// Constant-time comparison, so a wrong token leaks nothing through timing.
pub fn ct_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= (*a.get(i).unwrap_or(&0) ^ *b.get(i).unwrap_or(&0)) as usize;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn token_is_created_private_and_stable() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("state");
        let t1 = ensure_token(&dir).unwrap();
        assert_eq!(t1.len(), 64);
        assert_eq!(ensure_token(&dir).unwrap(), t1);
        let mode = fs::metadata(dir.join("token")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
    }
    #[test]
    fn comparison_rejects_wrong_and_prefix() {
        assert!(ct_eq("abc", "abc"));
        assert!(!ct_eq("abc", "abd"));
        assert!(!ct_eq("abc", "abcd"));
        assert!(!ct_eq("", "a"));
    }
}
