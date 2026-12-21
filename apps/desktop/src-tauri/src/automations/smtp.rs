//! TLS-only SMTP through curl. Credentials travel on stdin, not argv, environment
//! or a credential file. No retry after DATA to avoid duplicate deliveries.
use super::channels::{Settings, Smtp, Tls, email};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::io::Write;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}
pub fn config(smtp: &Smtp, password: &str, to: &str, message: &Path) -> Result<String, String> {
    super::channels::validate(&Settings {
        smtp: Some(smtp.clone()),
        ..Default::default()
    })?;
    email(to)?;
    if password.chars().any(char::is_control)
        || smtp.username.chars().any(char::is_control)
        || message.to_string_lossy().chars().any(char::is_control)
    {
        return Err("Nieprawidłowe ustawienia SMTP.".into());
    }
    let protocol = match smtp.tls {
        Tls::Implicit => "smtps",
        Tls::StartTls => "smtp",
    };
    Ok(format!(
        "url = {}\nuser = {}\nmail-from = {}\nmail-rcpt = {}\nupload-file = {}\nssl-reqd\nconnect-timeout = 10\nmax-time = 30\nmax-redirs = 0\nproto = \"=smtp,smtps\"\nsilent\nshow-error\n",
        quoted(&format!("{protocol}://{}:{}", smtp.host, smtp.port)),
        quoted(&format!("{}:{password}", smtp.username)),
        quoted(&smtp.from),
        quoted(to),
        quoted(&message.to_string_lossy())
    ))
}
fn subject(title: &str) -> String {
    let mut parts = Vec::new();
    let mut part = String::new();
    for c in title.chars().filter(|c| !c.is_control()).take(100) {
        if part.len() + c.len_utf8() > 45 {
            parts.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(&part)));
            part.clear();
        }
        part.push(c);
    }
    parts.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(&part)));
    parts.join("\r\n ")
}
pub fn message(smtp: &Smtp, to: &str, title: &str, body: &str) -> Result<String, String> {
    email(&smtp.from)?;
    email(to)?;
    let title = subject(title);
    let body = super::redact(body);
    let encoded = STANDARD.encode(body.as_bytes());
    let wrapped = encoded
        .as_bytes()
        .chunks(76)
        .map(|p| std::str::from_utf8(p).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\r\n");
    Ok(format!(
        "From: {}\r\nTo: {to}\r\nSubject: {}\r\nDate: {}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{wrapped}\r\n",
        smtp.from,
        title,
        chrono::Utc::now().to_rfc2822()
    ))
}
pub fn send(
    support: &Path,
    smtp: &Smtp,
    password: &str,
    to: &str,
    title: &str,
    body: &str,
) -> Result<(), String> {
    deliver_with(
        support,
        smtp,
        password,
        to,
        title,
        body,
        |command, settings| {
            super::run_command_with_timeout(
                "SMTP",
                command,
                Some(settings),
                Duration::from_secs(35),
                4096,
            )
        },
    )
}
fn deliver_with(
    support: &Path,
    smtp: &Smtp,
    password: &str,
    to: &str,
    title: &str,
    body: &str,
    transport: impl FnOnce(Command, String) -> Result<super::CommandOutput, String>,
) -> Result<(), String> {
    let mime = message(smtp, to, title, body)?;
    let dir = support.join("automation-delivery");
    std::fs::create_dir_all(&dir).map_err(|_| "Nie można przygotować wiadomości.")?;
    let mut temp =
        tempfile::NamedTempFile::new_in(&dir).map_err(|_| "Nie można przygotować wiadomości.")?;
    temp.write_all(mime.as_bytes())
        .map_err(|_| "Nie można zapisać wiadomości.")?;
    let settings = config(smtp, password, to, temp.path())?;
    // -q is first: no user curlrc can override TLS or copy credentials.
    let mut command = Command::new(super::resolve_executable("curl"));
    command.args(["-q", "--config", "-"]);
    match transport(command, settings)? {
        super::CommandOutput::Ok { .. } => Ok(()),
        super::CommandOutput::Failed { code, .. } => Err(format!(
            "SMTP: wysyłka nie powiodła się (curl {code}). Sprawdź serwer, TLS i dane logowania."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn smtp() -> Smtp {
        Smtp {
            host: "smtp.example.test".into(),
            port: 587,
            from: "bot@example.test".into(),
            username: "bot@example.test".into(),
            tls: Tls::StartTls,
        }
    }
    #[test]
    fn delivery_uses_one_private_body_file_and_removes_it_after_success_or_failure() {
        let dir = tempfile::tempdir().unwrap();
        for success in [true, false] {
            let result = deliver_with(
                dir.path(),
                &smtp(),
                "fixture-password",
                "owner@example.test",
                "Wynik",
                "Raport",
                |command, stdin| {
                    let args: Vec<_> = command
                        .get_args()
                        .map(|s| s.to_string_lossy().to_string())
                        .collect();
                    assert_eq!(args, vec!["-q", "--config", "-"]);
                    assert!(stdin.contains("fixture-password"));
                    let files: Vec<_> = std::fs::read_dir(dir.path().join("automation-delivery"))
                        .unwrap()
                        .collect();
                    assert_eq!(files.len(), 1);
                    let body = std::fs::read_to_string(files[0].as_ref().unwrap().path()).unwrap();
                    assert!(!body.contains("fixture-password"));
                    assert!(body.contains("To: owner@example.test"));
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        assert_eq!(
                            files[0]
                                .as_ref()
                                .unwrap()
                                .metadata()
                                .unwrap()
                                .permissions()
                                .mode()
                                & 0o777,
                            0o600
                        );
                    }
                    if success {
                        Ok(super::super::CommandOutput::Ok {
                            stdout: String::new(),
                            stdout_truncated: false,
                        })
                    } else {
                        Ok(super::super::CommandOutput::Failed {
                            code: 67,
                            stdout: String::new(),
                            stdout_truncated: false,
                            stderr: "private-server-response".into(),
                            stderr_truncated: false,
                        })
                    }
                },
            );
            assert_eq!(result.is_ok(), success);
            if let Err(e) = result {
                assert!(!e.contains("private-server-response"));
            }
            assert_eq!(
                std::fs::read_dir(dir.path().join("automation-delivery"))
                    .unwrap()
                    .count(),
                0
            );
        }
        let title = subject(&"ą".repeat(100));
        assert!(title.split("\r\n ").all(|word| word.len() <= 75));
    }
    #[test]
    fn email_is_real_tls_upload_with_secrets_only_in_stdin() {
        let result = config(
            &smtp(),
            "fixture-password",
            "owner@example.test",
            Path::new("work/mail.eml"),
        )
        .unwrap();
        assert!(result.contains("smtp://smtp.example.test:587"));
        assert!(result.contains("ssl-reqd"));
        assert!(result.contains("max-time = 30"));
        assert!(!result.contains("insecure"));
        let text = message(
            &smtp(),
            "owner@example.test",
            "Wynik\r\nBcc: wrong",
            "Raport api_key=fictional-secret",
        )
        .unwrap();
        assert!(!text.contains("\r\nBcc:"));
        assert!(text.contains("Content-Transfer-Encoding: base64"));
        assert!(!text.contains("fixture-password"));
        assert!(
            config(
                &smtp(),
                "fake\nurl = bad",
                "owner@example.test",
                Path::new("x")
            )
            .is_err()
        );
    }
}
