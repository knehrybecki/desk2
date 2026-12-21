//! OS keychain for live-voice API keys. Secrets never go to disk files or logs.

use super::engine::Keychain;
use std::process::{Command, Stdio};

const SERVICE: &str = "desk.voice";

pub struct OsKeychain;

fn valid_account(account: &str) -> bool {
    matches!(account, "openai" | "gemini" | "claude")
}

/// Quote a value for `security -i`. The secret never goes on argv.
fn quote_security(value: &str) -> String {
    let mut out = String::from("\"");
    for ch in value.chars() {
        if ch == '\\' || ch == '"' {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    out
}

impl Keychain for OsKeychain {
    fn get(&self, account: &str) -> Option<String> {
        if !valid_account(account) {
            return None;
        }
        #[cfg(target_os = "macos")]
        {
            let out = Command::new("security")
                .args(["find-generic-password", "-s", SERVICE, "-a", account, "-w"])
                .stderr(Stdio::null())
                .output()
                .ok()?;
            if !out.status.success() {
                return None;
            }
            let secret = String::from_utf8(out.stdout).ok()?.trim().to_string();
            if secret.is_empty() {
                None
            } else {
                Some(secret)
            }
        }
        #[cfg(target_os = "linux")]
        {
            let out = Command::new("secret-tool")
                .args(["lookup", "service", SERVICE, "account", account])
                .stderr(Stdio::null())
                .output()
                .ok()?;
            if !out.status.success() {
                return None;
            }
            let secret = String::from_utf8(out.stdout).ok()?.trim().to_string();
            if secret.is_empty() {
                None
            } else {
                Some(secret)
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = account;
            None
        }
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        if !valid_account(account) {
            return Err("unknown voice key account".into());
        }
        let secret = secret.trim();
        if secret.is_empty() {
            return self.delete(account);
        }
        #[cfg(target_os = "macos")]
        {
            if secret.contains('\n') || secret.contains('\r') {
                return Err("voice key must be a single line".into());
            }
            // `security -w` as the last argv option prompts a TTY and ignores a pipe.
            // Interactive mode reads the command from stdin, so the secret stays off argv.
            let command = format!(
                "add-generic-password -U -s {} -a {} -w {}\n",
                quote_security(SERVICE),
                quote_security(account),
                quote_security(secret),
            );
            let mut child = Command::new("security")
                .arg("-i")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            if let Some(mut stdin) = child.stdin.take() {
                use std::io::Write;
                stdin
                    .write_all(command.as_bytes())
                    .map_err(|e| e.to_string())?;
            }
            let status = child.wait().map_err(|e| e.to_string())?;
            if status.success() && self.get(account).as_deref() == Some(secret) {
                Ok(())
            } else {
                Err("could not store the voice key in the OS keychain".into())
            }
        }
        #[cfg(target_os = "linux")]
        {
            let mut child = Command::new("secret-tool")
                .args(["store", "--label", "Desk voice", "service", SERVICE, "account", account])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            if let Some(mut stdin) = child.stdin.take() {
                use std::io::Write;
                stdin
                    .write_all(secret.as_bytes())
                    .map_err(|e| e.to_string())?;
            }
            let status = child.wait().map_err(|e| e.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err("could not store the voice key in the OS keychain".into())
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = secret;
            Err("OS keychain is not available on this platform".into())
        }
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        if !valid_account(account) {
            return Err("unknown voice key account".into());
        }
        #[cfg(target_os = "macos")]
        {
            let _ = Command::new("security")
                .args(["delete-generic-password", "-s", SERVICE, "-a", account])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            Ok(())
        }
        #[cfg(target_os = "linux")]
        {
            let _ = Command::new("secret-tool")
                .args(["clear", "service", SERVICE, "account", account])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            Ok(())
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_security_escapes_quotes_and_backslashes() {
        assert_eq!(quote_security("plain"), "\"plain\"");
        assert_eq!(quote_security(r#"ab cd"ef\gh"#), r#""ab cd\"ef\\gh""#);
    }

    #[test]
    fn unknown_account_is_rejected() {
        assert!(!valid_account("other"));
        assert!(valid_account("openai"));
        assert!(valid_account("gemini"));
        assert!(valid_account("claude"));
    }
}
