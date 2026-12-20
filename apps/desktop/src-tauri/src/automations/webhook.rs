//! Loopback only. Keep the token out of URLs, logs, the project and BotSpec.
use super::events::{Event, Report};
use super::{Automations, BotSpec, Store, Trigger};
use base64::Engine;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(serde::Serialize)]
pub struct WebhookInfo {
    pub url: String,
    pub secret: String,
}

pub(super) fn route(path: &str) -> Result<String, String> {
    let relative = path.strip_prefix('/').unwrap_or(path);
    if relative.len() > 256
        || relative.split('/').any(|p| {
            matches!(p, "" | "." | "..")
                || !p
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.~".contains(&c))
        })
    {
        return Err(tr!("Nieprawidłowa ścieżka webhooka.", "Invalid webhook path.").into());
    }
    Ok(format!("/{relative}"))
}

pub(super) fn update_secret(store: &mut Store, id: &str, spec: &BotSpec) {
    if spec
        .triggers
        .iter()
        .any(|t| matches!(t, Trigger::Webhook { .. }))
    {
        store.webhook_secrets.entry(id.into()).or_insert_with(|| {
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())
        });
    } else {
        store.webhook_secrets.remove(id);
    }
}

impl Automations {
    pub fn webhook(&self, id: &str) -> Result<WebhookInfo, String> {
        let state = self
            .store
            .lock()
            .map_err(|_| "automations state poisoned")?;
        let bot = state
            .data
            .bots
            .iter()
            .find(|b| b.id == id)
            .ok_or("no such bot")?;
        let path = bot
            .spec
            .triggers
            .iter()
            .find_map(|t| match t {
                Trigger::Webhook { path } => Some(path),
                _ => None,
            })
            .ok_or("no webhook")?;
        let port = state.data.webhook_port;
        if port == 0 || !state.webhook_listening {
            return Err(tr!("Webhook nie nasłuchuje.", "Webhook is not listening.").into());
        }
        Ok(WebhookInfo {
            url: format!("http://127.0.0.1:{port}{}", route(path)?),
            secret: state
                .data
                .webhook_secrets
                .get(id)
                .ok_or("no webhook")?
                .clone(),
        })
    }

    fn authenticate(&self, path: &str, token: &[u8]) -> Option<Event> {
        let state = self.store.lock().ok()?;
        let (id, _) = state.data.webhook_secrets.iter().find(|(_, secret)| {
            token.len() == secret.len()
                && token
                    .iter()
                    .zip(secret.bytes())
                    .fold(0u8, |diff, (a, b)| diff | (a ^ b))
                    == 0
        })?;
        Some(Event::Webhook {
            id: id.clone(),
            path: path.into(),
        })
    }
}

const MAX_CONNECTIONS: usize = 64;
const READ_TIMEOUT: Duration = Duration::from_secs(1);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

struct Listening<'a>(&'a Automations);
impl Drop for Listening<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0.store.lock() {
            state.webhook_listening = false;
        }
        self.0.changes.send_replace(());
    }
}

async fn bind_listener(saved_port: u16) -> Result<TcpListener, String> {
    match TcpListener::bind((Ipv4Addr::LOCALHOST, saved_port)).await {
        Ok(listener) => Ok(listener),
        Err(err)
            if saved_port != 0
                && matches!(
                    err.kind(),
                    std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
                ) =>
        {
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
                .await
                .map_err(|e| format!("Webhook 127.0.0.1:0 (after :{saved_port} {err}): {e}"))
        }
        Err(err) => Err(format!("Webhook 127.0.0.1:{saved_port}: {err}")),
    }
}

pub(super) async fn serve(engine: &Arc<Automations>, report: &Report) -> Result<(), String> {
    let saved_port = engine
        .store
        .lock()
        .map_err(|_| "automations state poisoned")?
        .data
        .webhook_port;
    let listener = bind_listener(saved_port).await?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    if saved_port != 0 && port != saved_port {
        eprintln!(
            "automations: webhook port 127.0.0.1:{saved_port} unavailable, bound to 127.0.0.1:{port}"
        );
    }
    engine.set_webhook_listening(port)?;
    let _listening = Listening(engine);
    let slots = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let (engine, report) = (engine.clone(), report.clone());
        tokio::spawn(async move {
            let _permit = permit;
            let _ = tokio::time::timeout(REQUEST_TIMEOUT, async {
                let status = request(&mut stream, &engine, &report)
                    .await
                    .unwrap_or("400 Bad Request");
                let response =
                    format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
                let _ = stream.write_all(response.as_bytes()).await;
            })
            .await;
        });
    }
}

// One bounded HTTP request per connection. Only authenticated POSTs are
// signals; consume the declared body without treating it as agent input.
async fn request(
    stream: &mut TcpStream,
    engine: &Arc<Automations>,
    report: &Report,
) -> Option<&'static str> {
    let mut buf = [0; 8192];
    let mut used = 0;
    let (event, remaining) = loop {
        let n = match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut buf[used..])).await {
            Ok(Ok(n)) => n,
            Ok(Err(_)) => return None,
            Err(_) => return Some("408 Request Timeout"),
        };
        if n == 0 {
            return None;
        }
        used += n;
        let mut headers = [httparse::EMPTY_HEADER; 48];
        let mut req = httparse::Request::new(&mut headers);
        let httparse::Status::Complete(end) = req.parse(&buf[..used]).ok()? else {
            continue;
        };
        if req.method != Some("POST") {
            return Some("405 Method Not Allowed");
        }
        let mut authorization = None;
        let mut saw_authorization = false;
        let mut length = None;
        for h in req.headers {
            if h.name.eq_ignore_ascii_case("Authorization") {
                if saw_authorization {
                    return None;
                }
                saw_authorization = true;
                authorization = h.value.strip_prefix(b"Bearer ");
            } else if h.name.eq_ignore_ascii_case("Content-Length") {
                if length.is_some() {
                    return None;
                }
                length = Some(std::str::from_utf8(h.value).ok()?.parse::<usize>().ok()?);
            } else if h.name.eq_ignore_ascii_case("Transfer-Encoding") {
                return None;
            }
        }
        let Some(event) = engine.authenticate(req.path?, authorization.unwrap_or_default()) else {
            return Some("401 Unauthorized");
        };
        let len = length.unwrap_or_default();
        if len > 65536 {
            return Some("413 Payload Too Large");
        }
        break (event, len.checked_sub(used - end)?);
    };
    let mut body = stream.take(remaining as u64);
    let mut chunk = [0u8; 8192];
    let mut received = 0u64;
    while received < remaining as u64 {
        let n = match tokio::time::timeout(READ_TIMEOUT, body.read(&mut chunk)).await {
            Ok(Ok(n)) => n,
            Ok(Err(_)) => return None,
            Err(_) => return Some("408 Request Timeout"),
        };
        if n == 0 {
            return None;
        }
        received += n as u64;
    }
    Some(if engine.fire_event(event, report) {
        "202 Accepted"
    } else {
        "404 Not Found"
    })
}
