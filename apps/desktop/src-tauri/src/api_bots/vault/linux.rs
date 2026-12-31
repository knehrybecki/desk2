use super::VaultError;
use std::io::{ErrorKind, Write};
use std::process::{Command, Output, Stdio};

fn spawn_error(error: std::io::Error) -> VaultError {
    if error.kind() == ErrorKind::NotFound {
        VaultError::SecretTool
    } else {
        VaultError::Locked
    }
}

fn store(mut command: Command, service: &str, id: &str, secret: &str) -> Result<(), VaultError> {
    let mut child = command
        .args(["store", "--label", "Desk", "service", service, "account", id])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(spawn_error)?;
    // EOF terminates the password. Reap the child even if it closed stdin early.
    let written = child.stdin.take().is_some_and(|mut pipe| pipe.write_all(secret.as_bytes()).is_ok());
    let status = child.wait().map_err(|_| VaultError::Locked)?;
    if written && status.success() {
        Ok(())
    } else {
        Err(VaultError::Locked)
    }
}

fn run(mut command: Command, action: &str, service: &str, id: &str) -> Result<Output, VaultError> {
    command
        .args([action, "service", service, "account", id])
        .stdin(Stdio::null())
        .output()
        .map_err(spawn_error)
}

fn query(tool: impl Fn() -> Command, action: &str, service: &str, id: &str) -> Result<Option<String>, VaultError> {
    let output = run(tool(), action, service, id)?;
    // lookup/clear exit 1 silently both for a missing entry and for a locked one, which stays
    // in the keyring. Only search tells them apart: it exits 0 and prints nothing when no entry
    // matches. Never surface diagnostics or stdout, search can print the secret.
    if output.status.code() == Some(1) && output.stderr.is_empty() && output.stdout.is_empty() {
        let found = run(tool(), "search", service, id)?;
        let missing = found.status.success() && found.stdout.is_empty() && found.stderr.is_empty();
        return if missing { Ok(None) } else { Err(VaultError::Locked) };
    }
    if !output.status.success() {
        return Err(VaultError::Locked);
    }
    if action == "clear" {
        return Ok(None);
    }
    let mut text = String::from_utf8(output.stdout).map_err(|_| VaultError::Unavailable)?;
    if text.ends_with('\n') {
        text.pop();
    }
    Ok(Some(text))
}

pub fn put(service: &str, id: &str, secret: &str) -> Result<(), VaultError> {
    store(crate::background::command("secret-tool"), service, id, secret)
}

pub fn get(service: &str, id: &str) -> Result<Option<String>, VaultError> {
    query(|| crate::background::command("secret-tool"), "lookup", service, id)
}

pub fn delete(service: &str, id: &str) -> Result<(), VaultError> {
    query(|| crate::background::command("secret-tool"), "clear", service, id).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake(script: &str) -> Command {
        let mut cmd = crate::background::command("/bin/sh");
        cmd.args(["-c", script, "secret-tool"]);
        cmd
    }

    #[test]
    fn only_stdin_carries_the_secret_and_failures_never_reflect_it() {
        let secret = r#" żółć ' "$HOME\; 🗝 "#;
        let service = "local.desk2.api";
        let id = "api-42";
        let mut check = fake(r#"
            [ "$#" = 7 ] && [ "$*" = "store --label Desk service local.desk2.api account api-42" ] || exit 2
            [ "$(wc -c)" = "$expected_bytes" ]
        "#);
        check.env("expected_bytes", secret.len().to_string());
        store(check, service, id, secret).unwrap();
        let echo = fake(r#"IFS= read -r value || :; printf '%s' "$value" >&2; exit 1"#);
        let err = store(echo, service, id, secret).unwrap_err();
        assert!(!String::from(err).contains(secret));
        let fail = || fake("printf 'private diagnostic' >&2; exit 1");
        assert_eq!(query(fail, "lookup", service, id), Err(VaultError::Locked));
        // A locked entry fails as silently as a missing one, but it is still in the keyring.
        let missing = || fake(r#"[ "$1" = search ]"#);
        let locked = || fake(r#"[ "$1" = search ] && echo '[/1]'"#);
        for action in ["lookup", "clear"] {
            assert_eq!(query(missing, action, service, id), Ok(None));
            assert_eq!(query(locked, action, service, id), Err(VaultError::Locked));
        }
        let lookup = || fake(r#"printf '  żółć  \n'"#);
        assert_eq!(query(lookup, "lookup", service, id).unwrap().as_deref(), Some("  żółć  "));
        let dir = tempfile::tempdir().unwrap();
        let absent = || crate::background::command(dir.path().join("secret-tool"));
        assert_eq!(query(absent, "lookup", service, id), Err(VaultError::SecretTool));
    }
}
