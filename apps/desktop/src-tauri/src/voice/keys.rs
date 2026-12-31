//! OS keychain for live-voice API keys. Secrets never go to disk files or logs.

use super::engine::Keychain;
#[cfg(unix)]
use std::process::Stdio;

const SERVICE: &str = "desk.voice";

pub struct OsKeychain;

fn valid_account(account: &str) -> bool {
    matches!(account, "openai" | "gemini" | "claude")
}

/// Quote a value for `security -i`. The secret never goes on argv.
#[cfg(any(target_os = "macos", test))]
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
            let out = crate::background::command("security")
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
            let out = crate::background::command("secret-tool")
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
        #[cfg(windows)]
        {
            win_cred::get(account)
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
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
            let mut child = crate::background::command("security")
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
            let mut child = crate::background::command("secret-tool")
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
        #[cfg(windows)]
        {
            if secret.contains('\n') || secret.contains('\r') {
                return Err("voice key must be a single line".into());
            }
            win_cred::set(account, secret)
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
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
            let _ = crate::background::command("security")
                .args(["delete-generic-password", "-s", SERVICE, "-a", account])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            Ok(())
        }
        #[cfg(target_os = "linux")]
        {
            let _ = crate::background::command("secret-tool")
                .args(["clear", "service", SERVICE, "account", account])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            Ok(())
        }
        #[cfg(windows)]
        {
            win_cred::delete(account)
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
        {
            Ok(())
        }
    }
}

#[cfg(windows)]
mod win_cred {
    use super::SERVICE;
    use std::ffi::c_void;
    use std::ptr;

    const CRED_TYPE_GENERIC: u32 = 1;
    const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct CredentialW {
        flags: u32,
        cred_type: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: FileTime,
        credential_blob_size: u32,
        credential_blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredReadW(
            target_name: *const u16,
            cred_type: u32,
            flags: u32,
            credential: *mut *mut CredentialW,
        ) -> i32;
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
        fn CredDeleteW(target_name: *const u16, cred_type: u32, flags: u32) -> i32;
        fn CredFree(buffer: *mut c_void);
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn target(account: &str) -> Vec<u16> {
        wide(&format!("{SERVICE}:{account}"))
    }

    pub fn get(account: &str) -> Option<String> {
        let target = target(account);
        let mut cred: *mut CredentialW = ptr::null_mut();
        // SAFETY: target is null-terminated UTF-16; cred receives Windows-allocated memory freed by CredFree.
        let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) };
        if ok == 0 || cred.is_null() {
            return None;
        }
        let secret = unsafe {
            let c = &*cred;
            if c.credential_blob.is_null() || c.credential_blob_size == 0 {
                None
            } else {
                let bytes = std::slice::from_raw_parts(
                    c.credential_blob,
                    c.credential_blob_size as usize,
                );
                String::from_utf8(bytes.to_vec())
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            }
        };
        unsafe { CredFree(cred.cast()) };
        secret
    }

    pub fn set(account: &str, secret: &str) -> Result<(), String> {
        let mut target = target(account);
        let mut user = wide(account);
        let mut blob = secret.as_bytes().to_vec();
        let cred = CredentialW {
            flags: 0,
            cred_type: CRED_TYPE_GENERIC,
            target_name: target.as_mut_ptr(),
            comment: ptr::null_mut(),
            last_written: FileTime { low: 0, high: 0 },
            credential_blob_size: u32::try_from(blob.len())
                .map_err(|_| "voice key is too long".to_string())?,
            credential_blob: blob.as_mut_ptr(),
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: ptr::null_mut(),
            target_alias: ptr::null_mut(),
            user_name: user.as_mut_ptr(),
        };
        // SAFETY: all pointers stay valid for the duration of the synchronous CredWriteW call.
        let ok = unsafe { CredWriteW(&cred, 0) };
        blob.fill(0);
        if ok != 0 {
            Ok(())
        } else {
            Err("could not store the voice key in Windows Credential Manager".into())
        }
    }

    pub fn delete(account: &str) -> Result<(), String> {
        let target = target(account);
        // SAFETY: null-terminated UTF-16 target name.
        unsafe {
            CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0);
        }
        Ok(())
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
