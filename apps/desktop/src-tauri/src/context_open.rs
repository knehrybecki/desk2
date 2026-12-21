//! Open a project folder in Finder, an editor, a terminal, or a second Desk window.

use std::path::Path;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

fn require_dir(path: &Path) -> Result<(), String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err(tr!(
            format!("nie ma folderu {}", path.display()),
            format!("no folder {}", path.display())
        ));
    }
    Ok(())
}

/// Open a project folder in a code editor, never by running a file inside it.
pub fn open_folder_in_editor(path: &Path) -> Result<(), String> {
    require_dir(path)?;
    crate::project::open_path_in_editor(path)
}

/// Open a terminal whose working directory is the project folder.
pub fn open_in_terminal(path: &Path) -> Result<(), String> {
    require_dir(path)?;
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        cmd.args(["-a", "Terminal"]).arg(path);
        return cmd.spawn().map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("wt");
        cmd.args(["-d"]).arg(path);
        if cmd.spawn().is_ok() {
            return Ok(());
        }
        return std::process::Command::new("cmd")
            .args(["/C", "start", "cmd", "/K", "cd", "/D"])
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for (bin, args) in [
            ("gnome-terminal", vec!["--working-directory"]),
            ("konsole", vec!["--workdir"]),
            ("xfce4-terminal", vec!["--working-directory"]),
            ("x-terminal-emulator", vec!["--working-directory"]),
        ] {
            if crate::agents::which(bin).is_some() {
                return std::process::Command::new(bin)
                    .args(args)
                    .arg(path)
                    .spawn()
                    .map(|_| ())
                    .map_err(|e| e.to_string());
            }
        }
        Err(tr!(
            "nie znalazłem terminala",
            "found no terminal"
        )
        .to_string())
    }
}

pub fn window_label(kind: &str, id: &str) -> String {
    let safe: String = id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let label = format!("session-{kind}-{safe}");
    label.chars().take(80).collect()
}

pub fn window_hash(kind: &str, id: &str) -> String {
    format!(
        "/sessions?focus={}&kind={}",
        urlencoding_lite(id),
        urlencoding_lite(kind)
    )
}

fn urlencoding_lite(value: &str) -> String {
    let mut out = String::new();
    for b in value.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub fn open_session_window<R: Runtime>(app: &AppHandle<R>, kind: &str, id: &str) -> Result<(), String> {
    if kind != "project" && kind != "session" && kind != "worktree" {
        return Err("unknown window target".into());
    }
    if id.is_empty() || id.len() > 1024 {
        return Err("invalid window target".into());
    }
    let label = window_label(kind, id);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.set_focus();
        return Ok(());
    }
    let hash = window_hash(kind, id);
    let url = WebviewUrl::App(format!("index.html#{hash}").into());
    WebviewWindowBuilder::new(app, &label, url)
        .title("desk")
        .inner_size(1280.0, 840.0)
        .min_inner_size(800.0, 500.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_or_missing_folders() {
        assert!(open_in_terminal(Path::new("relative")).is_err());
        assert!(open_folder_in_editor(Path::new("/definitely-missing-desk-folder")).is_err());
    }

    #[test]
    fn window_label_is_stable_and_safe() {
        assert_eq!(window_label("session", "crm/claude 0"), "session-session-crm-claude-0");
        assert!(window_hash("project", "/p/crm").starts_with("/sessions?focus="));
        assert!(window_hash("project", "/p/crm").contains("focus="));
        assert!(!window_label("project", &"a".repeat(200)).contains('/'));
    }
}
