//! Notifications for the iPhone through the shared server (`push-server/`), for a Desk without an
//! Apple key of its own. The server gets the phone's address, the kind and the language, never a
//! text, and sends only for a computer that has the key given by the phone itself.
use crate::apns::{Alert, AlertError};
use std::sync::LazyLock;
use std::time::Duration;

/// The server may ask two servers of Apple, 6 s each.
const TIMEOUT: Duration = Duration::from_secs(14);

/// One file for Desk and the phone. Empty until the server is deployed.
pub fn address() -> &'static str {
    static ADDRESS: LazyLock<String> = LazyLock::new(|| {
        let file: serde_json::Value = serde_json::from_str(include_str!("../../../../packages/protocol/push-server.json")).unwrap_or_default();
        file["url"].as_str().unwrap_or_default().trim_end_matches('/').to_string()
    });
    &ADDRESS
}

/// Blocks for the answer. Returns the Apple server that took it, as `apns::send_alert` does.
pub fn send(address: &str, alert: &Alert) -> Result<bool, AlertError> {
    if address.is_empty() {
        return Err(AlertError::NoKey);
    }
    // An app from before the server gives no key.
    let key = alert.key.as_deref().ok_or(AlertError::Refused("RELAY_OLD_APP"))?;
    let mut body = serde_json::json!({
        "token": alert.token, "key": key, "kind": alert.kind,
        "language": if alert.english { "en" } else { "pl" }, "sandbox": alert.sandbox,
    });
    if let Some(reply) = &alert.reply {
        body["reply"] = serde_json::json!(reply);
    }
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(5)).timeout(TIMEOUT).redirects(0).build();
    let answer = agent.post(&format!("{address}/v1/send")).set("Content-Type", "application/json").send_string(&body.to_string());
    let (status, answer) = match answer {
        Ok(r) | Err(ureq::Error::Status(_, r)) => (r.status(), r.into_string().unwrap_or_default()),
        Err(_) => return Err(AlertError::Failed("RELAY_DOWN".into())),
    };
    // The code, not only the status: a page of some proxy also says 403.
    let answer: serde_json::Value = serde_json::from_str(&answer).unwrap_or_default();
    match (status, answer["code"].as_str().unwrap_or_default()) {
        (200, "OK") => Ok(answer["sandbox"].as_bool().unwrap_or(alert.sandbox)),
        (_, "GONE") => Err(AlertError::Gone),
        (_, "NOT_PAIRED") => Err(AlertError::Refused("RELAY_PHONE")),
        (_, "LIMIT") => Err(AlertError::Failed("RELAY_LIMIT".into())),
        (_, "APPLE" | "SERVER_KEY") => Err(AlertError::Failed("RELAY_APPLE".into())),
        _ => Err(AlertError::Failed("RELAY_DOWN".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn alert(key: Option<String>) -> Alert {
        Alert {
            token: "ab".repeat(32), sandbox: false, text: "nie wychodzi".into(), kind: "approval", english: true,
            key, reply: None, group: "desk-approval", expires_at: 1,
        }
    }
    /// Answers one request and gives back what came.
    fn once(status: u16, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let (mut got, mut part) = (String::new(), [0; 4096]);
            while !got.ends_with('}') {
                let n = stream.read(&mut part).unwrap();
                got.push_str(std::str::from_utf8(&part[..n]).unwrap());
            }
            write!(stream, "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            got
        });
        (address, served)
    }

    #[test]
    fn sends_the_kind_and_never_a_text() {
        let (address, served) = once(200, r#"{"code":"OK","sandbox":true}"#);
        assert_eq!(send(&address, &alert(Some("cd".repeat(32)))), Ok(true));
        let got = served.join().unwrap();
        assert!(got.starts_with("POST /v1/send "));
        let body: serde_json::Value = serde_json::from_str(got.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(body, serde_json::json!({
            "token": "ab".repeat(32), "key": "cd".repeat(32), "kind": "approval", "language": "en", "sandbox": false,
        }));
    }

    #[test]
    fn every_answer_has_a_meaning() {
        let failed = |code: &str| AlertError::Failed(code.into());
        for (status, body, error) in [
            (410, r#"{"code":"GONE"}"#, AlertError::Gone),
            (403, r#"{"code":"NOT_PAIRED"}"#, AlertError::Refused("RELAY_PHONE")),
            (429, r#"{"code":"LIMIT"}"#, failed("RELAY_LIMIT")),
            (502, r#"{"code":"APPLE"}"#, failed("RELAY_APPLE")),
            (503, r#"{"code":"SERVER_KEY"}"#, failed("RELAY_APPLE")),
            (403, "<html>blocked", failed("RELAY_DOWN")),
            (200, "<html>hotel wifi", failed("RELAY_DOWN")),
            (302, "", failed("RELAY_DOWN")),
        ] {
            let (address, served) = once(status, body);
            assert_eq!(send(&address, &alert(Some("cd".repeat(32)))), Err(error), "{status} {body}");
            served.join().unwrap();
        }
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        assert_eq!(send(&format!("http://{closed}"), &alert(Some("x".into()))), Err(failed("RELAY_DOWN")));
        assert_eq!(send("https://x.test", &alert(None)), Err(AlertError::Refused("RELAY_OLD_APP")));
        assert_eq!(send("", &alert(None)), Err(AlertError::NoKey));
    }

    #[test]
    fn the_address_is_empty_or_https() {
        assert!(address().is_empty() || address().starts_with("https://"));
    }

    /// Against the server in the Workers runtime: `node push-server/test/with-desk.mjs`.
    #[test]
    #[ignore = "needs the server running"]
    fn talks_to_the_server_itself() {
        let var = |name: &str| std::env::var(name).unwrap();
        let mut alert = Alert { token: var("PUSH_TOKEN"), ..alert(Some(var("PUSH_KEY"))) };
        assert_eq!(send(&var("PUSH_SERVER"), &alert), Ok(false));
        alert.key = Some("00".repeat(32));
        assert_eq!(send(&var("PUSH_SERVER"), &alert), Err(AlertError::Refused("RELAY_PHONE")));
    }
}
