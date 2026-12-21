//! Loopback WebSocket server. One port serves the browser page (`GET /`) and
//! the session protocol (`/ws`). It binds to 127.0.0.1 only: clients reach it
//! through an SSH tunnel, so SSH supplies the encryption and the pinned host key.
use crate::proto::{ClientMsg, ServerMsg, VERSION, encode};
use crate::store::ct_eq;
use crate::tmux::Tmux;
use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_websockets::{Message, ServerBuilder};

const PAGE: &str = include_str!("page.html");
const MAX_FRAME: usize = 256 * 1024;
const MAX_CLIENTS: u32 = 64;

struct Shared {
    token: String,
    tmux: Tmux,
    clients: AtomicU32,
    failures: AtomicU32,
}

pub async fn serve(listener: TcpListener, token: String, tmux: Tmux) {
    let shared = Arc::new(Shared { token, tmux, clients: AtomicU32::new(0), failures: AtomicU32::new(0) });
    loop {
        let Ok((stream, _)) = listener.accept().await else { continue };
        if shared.clients.load(Ordering::Relaxed) >= MAX_CLIENTS {
            continue;
        }
        shared.clients.fetch_add(1, Ordering::Relaxed);
        let shared = shared.clone();
        tokio::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(60 * 60 * 12), handle(stream, &shared)).await;
            shared.clients.fetch_sub(1, Ordering::Relaxed);
        });
    }
}

async fn read_head(stream: &TcpStream) -> Option<String> {
    let mut buf = vec![0u8; 8192];
    for _ in 0..50 {
        let n = stream.peek(&mut buf).await.ok()?;
        if n == 0 {
            return None;
        }
        if let Some(end) = buf[..n].windows(4).position(|w| w == b"\r\n\r\n") {
            return Some(String::from_utf8_lossy(&buf[..end]).into_owned());
        }
        if n == buf.len() {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    None
}

async fn handle(mut stream: TcpStream, shared: &Shared) {
    let Some(head) = read_head(&stream).await else { return };
    let lower = head.to_ascii_lowercase();
    if lower.contains("upgrade: websocket") {
        let Ok((_req, ws)) = ServerBuilder::new().limits(tokio_websockets::Limits::default().max_payload_len(Some(MAX_FRAME))).accept(stream).await else { return };
        session(ws, shared).await;
        return;
    }
    // Consume the request so closing does not reset the connection.
    let mut sink = vec![0u8; head.len() + 4];
    let _ = tokio::io::AsyncReadExt::read_exact(&mut stream, &mut sink).await;
    let path = head.split_whitespace().nth(1).unwrap_or("/");
    let (status, ctype, body) = match path {
        "/" | "/index.html" => ("200 OK", "text/html; charset=utf-8", PAGE),
        "/healthz" => ("200 OK", "text/plain", "ok"),
        _ => ("404 Not Found", "text/plain", "not found"),
    };
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
}

async fn session(mut ws: tokio_websockets::WebSocketStream<TcpStream>, shared: &Shared) {
    // The first frame must authenticate, within 10 seconds.
    let first = tokio::time::timeout(Duration::from_secs(10), ws.next()).await;
    let ok = match first {
        Ok(Some(Ok(m))) => m.as_text().and_then(|t| serde_json::from_str::<ClientMsg>(t).ok()).is_some_and(|m| matches!(m, ClientMsg::Auth { token } if ct_eq(&token, &shared.token))),
        _ => false,
    };
    if !ok {
        let n = shared.failures.fetch_add(1, Ordering::Relaxed);
        tokio::time::sleep(Duration::from_millis(500 * (n.min(10) as u64 + 1))).await;
        let _ = ws.send(Message::text(encode(&ServerMsg::Error { message: "Brak dostępu.".into() }))).await;
        let _ = ws.close().await;
        return;
    }
    shared.failures.store(0, Ordering::Relaxed);
    let _ = ws.send(Message::text(encode(&ServerMsg::Ready { version: VERSION }))).await;
    let (tx, mut rx) = mpsc::channel::<ServerMsg>(64);
    let mut watchers: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();
    loop {
        tokio::select! {
            incoming = ws.next() => {
                let Some(Ok(m)) = incoming else { break };
                if m.is_close() { break }
                let Some(text) = m.as_text() else { continue };
                let reply = match serde_json::from_str::<ClientMsg>(text) {
                    Ok(msg) => dispatch(msg, shared, &tx, &mut watchers).await,
                    Err(_) => Some(ServerMsg::Error { message: "Nieznana wiadomość.".into() }),
                };
                if let Some(r) = reply && ws.send(Message::text(encode(&r))).await.is_err() { break }
            }
            out = rx.recv() => {
                let Some(out) = out else { break };
                if ws.send(Message::text(encode(&out))).await.is_err() { break }
            }
        }
    }
    for (_, h) in watchers {
        h.abort();
    }
}

async fn dispatch(msg: ClientMsg, shared: &Shared, tx: &mpsc::Sender<ServerMsg>, watchers: &mut HashMap<String, tokio::task::JoinHandle<()>>) -> Option<ServerMsg> {
    let err = |e: String| Some(ServerMsg::Error { message: e });
    match msg {
        ClientMsg::Auth { .. } => None,
        ClientMsg::List => Some(ServerMsg::Sessions { sessions: shared.tmux.list().await }),
        ClientMsg::New { name, cwd, command } => match shared.tmux.create(&name, cwd.as_deref(), command.as_deref()).await {
            Ok(()) => Some(ServerMsg::Created { id: name }),
            Err(e) => err(e),
        },
        ClientMsg::Attach { id } => {
            if !shared.tmux.exists(&id).await {
                return err("Nie ma takiej sesji.".into());
            }
            if let Some(old) = watchers.remove(&id) {
                old.abort();
            }
            let (tmux, tx, sid) = (shared.tmux.clone(), tx.clone(), id.clone());
            watchers.insert(id, tokio::spawn(async move {
                let mut last = String::new();
                loop {
                    match tmux.capture(&sid).await {
                        Ok(text) if text != last => {
                            last = text.clone();
                            if tx.send(ServerMsg::Screen { id: sid.clone(), text }).await.is_err() { return }
                        }
                        Ok(_) => {}
                        Err(_) => {
                            let _ = tx.send(ServerMsg::Closed { id: sid.clone() }).await;
                            return;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(120)).await;
                }
            }));
            None
        }
        ClientMsg::Detach { id } => {
            if let Some(h) = watchers.remove(&id) { h.abort() }
            None
        }
        ClientMsg::In { id, data } => shared.tmux.send_text(&id, &data).await.err().and_then(|e| err(e)),
        ClientMsg::Key { id, key } => shared.tmux.send_key(&id, &key).await.err().and_then(|e| err(e)),
        ClientMsg::Kill { id } => {
            if let Some(h) = watchers.remove(&id) { h.abort() }
            shared.tmux.kill(&id).await.err().and_then(|e| err(e))
        }
    }
}
