//! Runs the real server against a real tmux on a private socket (skipped when
//! tmux is missing). Clients are plain WebSocket clients on loopback.
use desk_serve::{server, tmux::Tmux};
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio_websockets::{ClientBuilder, Message, WebSocketStream};

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
type Ws = WebSocketStream<TcpStream>;

fn have_tmux() -> bool {
    std::process::Command::new("tmux").arg("-V").output().is_ok()
}

async fn connect(port: u16) -> Ws {
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let uri = format!("ws://127.0.0.1:{port}/ws").parse().unwrap();
    ClientBuilder::from_uri(uri).connect_on(stream).await.unwrap().0
}
async fn send(ws: &mut Ws, v: serde_json::Value) {
    ws.send(Message::text(v.to_string())).await.unwrap();
}
async fn recv(ws: &mut Ws) -> serde_json::Value {
    loop {
        let m = tokio::time::timeout(Duration::from_secs(5), ws.next()).await.expect("timeout").expect("closed").expect("err");
        if let Some(t) = m.as_text() {
            return serde_json::from_str(t).unwrap();
        }
    }
}
async fn recv_until(ws: &mut Ws, pred: impl Fn(&serde_json::Value) -> bool) -> serde_json::Value {
    for _ in 0..200 {
        let v = recv(ws).await;
        if pred(&v) {
            return v;
        }
    }
    panic!("expected message never came");
}
async fn login(port: u16) -> Ws {
    let mut ws = connect(port).await;
    send(&mut ws, serde_json::json!({"t":"auth","token":TOKEN})).await;
    assert_eq!(recv(&mut ws).await["t"], "ready");
    ws
}

#[tokio::test]
async fn two_clients_share_one_session_that_outlives_them() {
    if !have_tmux() {
        eprintln!("tmux missing, skipped");
        return;
    }
    let tmux = Tmux { bin: "tmux".into(), socket: format!("desk-serve-test-{}", std::process::id()) };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(server::serve(listener, TOKEN.into(), tmux.clone()));

    // Wrong token: refused, and the error never echoes the secret.
    let mut bad = connect(port).await;
    send(&mut bad, serde_json::json!({"t":"auth","token":"nope"})).await;
    let r = recv(&mut bad).await;
    assert_eq!(r["t"], "error");
    assert!(!r.to_string().contains("nope"));

    let mut a = login(port).await;
    let mut b = login(port).await;
    send(&mut a, serde_json::json!({"t":"new","name":"demo","command":"sh"})).await;
    assert_eq!(recv_until(&mut a, |v| v["t"] == "created").await["id"], "demo");
    // Bad names are refused before reaching tmux.
    send(&mut a, serde_json::json!({"t":"new","name":"a;b"})).await;
    assert_eq!(recv_until(&mut a, |v| v["t"] == "error").await["t"], "error");

    send(&mut a, serde_json::json!({"t":"attach","id":"demo"})).await;
    send(&mut b, serde_json::json!({"t":"attach","id":"demo"})).await;
    send(&mut a, serde_json::json!({"t":"in","id":"demo","data":"echo live-$((20+22))"})).await;
    send(&mut a, serde_json::json!({"t":"key","id":"demo","key":"Enter"})).await;
    // Typing on A appears on B.
    let seen = recv_until(&mut b, |v| v["t"] == "screen" && v["text"].as_str().is_some_and(|t| t.contains("live-42"))).await;
    assert_eq!(seen["id"], "demo");
    // Keys outside the whitelist are refused.
    send(&mut a, serde_json::json!({"t":"key","id":"demo","key":"; rm -rf"})).await;
    assert_eq!(recv_until(&mut a, |v| v["t"] == "error").await["t"], "error");

    // Everyone leaves; the session keeps running and a new client sees it.
    drop(a);
    drop(b);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut c = login(port).await;
    send(&mut c, serde_json::json!({"t":"list"})).await;
    let list = recv_until(&mut c, |v| v["t"] == "sessions").await;
    assert_eq!(list["sessions"][0]["id"], "demo");
    send(&mut c, serde_json::json!({"t":"attach","id":"demo"})).await;
    recv_until(&mut c, |v| v["t"] == "screen" && v["text"].as_str().is_some_and(|t| t.contains("live-42"))).await;
    send(&mut c, serde_json::json!({"t":"kill","id":"demo"})).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(tmux.list().await.is_empty());
    tmux.kill_server().await;
}

#[tokio::test]
async fn serves_the_page_and_refuses_unauthenticated_commands() {
    let tmux = Tmux { bin: "tmux".into(), socket: format!("desk-serve-test-page-{}", std::process::id()) };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(server::serve(listener, TOKEN.into(), tmux));
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    s.write_all(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
    let mut body = String::new();
    s.read_to_string(&mut body).await.unwrap();
    assert!(body.starts_with("HTTP/1.1 200"));
    assert!(body.contains("Desk") && !body.contains(TOKEN));
    // A command before auth closes the socket without a list.
    let mut ws = connect(port).await;
    send(&mut ws, serde_json::json!({"t":"list"})).await;
    let r = recv(&mut ws).await;
    assert_eq!(r["t"], "error");
}
