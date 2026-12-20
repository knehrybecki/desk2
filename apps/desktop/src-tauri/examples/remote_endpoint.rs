//! Standalone desktop remote endpoint for testing the phone app without the
//! Desk app: serves the real `remote::Core` over iroh (ALPN `desk/1`) with a
//! fake session bridge, on loopback only (no relay, no discovery).
//!
//!     cargo run --example remote_endpoint
//!
//! Prints a pairing code (`desk://pair/...`, same format as the QR code, plus an
//! optional `addrs` list the phone uses to dial loopback). Open it in the
//! simulator with `xcrun simctl openurl booted '<code>'`. Stop it by killing the process.

use base64::Engine;
use desk_lib::remote::{
    Bridge, Core, DeviceStore, PendingCall, PendingCalls, PermissionRequest, Remote, RemoteSession,
    StartedCall, now,
};
use iroh::endpoint::presets;
use iroh::{Endpoint, RelayMode, SecretKey};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

/// A fake agent for voice calls: answers every sentence with an echo. A sentence
/// containing "wolno" makes the first wait time out, like a long agent turn, and the
/// phone's follow-up wait (empty text) collects the answer.
#[derive(Default)]
struct DemoBridge {
    rings: PendingCalls,
    next: AtomicU32,
    late: Mutex<Option<String>>,
}

impl Bridge for DemoBridge {
    fn call_start(&self, project: Option<&str>, incoming_id: Option<&str>) -> Result<StartedCall, String> {
        let n = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let ring = incoming_id.and_then(|id| self.rings.take(id, now()));
        Ok(StartedCall {
            call_id: format!("demo-call-{n}"),
            project: ring.as_ref().and_then(|r| r.project.clone()).or(project.map(Into::into)),
            greeting: Some(
                ring.map(|r| r.reason)
                    .unwrap_or_else(|| "Cześć, tu agent. W czym mogę pomóc?".to_string()),
            ),
        })
    }
    fn call_say(&self, _call_id: &str, text: &str) -> Result<String, String> {
        if text.trim().is_empty() {
            return self.late.lock().unwrap().take().ok_or_else(|| "no turn is running".to_string());
        }
        let reply = format!("Słyszę: {text}. To jest odpowiedź testowego agenta. Wszystko działa.");
        if text.contains("wolno") {
            *self.late.lock().unwrap() = Some(reply);
            return Err("timeout".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(600));
        Ok(reply)
    }
    fn call_end(&self, call_id: &str) {
        eprintln!("call ended: {call_id}");
    }
    fn pending_calls(&self) -> Vec<PendingCall> {
        self.rings.list(now())
    }
    fn decline_pending_call(&self, id: &str) -> bool {
        self.rings.take(id, now()).is_some()
    }

    fn sessions(&self) -> Vec<RemoteSession> {
        let s = |slug: &str, path: &str, agent: &str, state: &str| RemoteSession {
            slug: slug.into(),
            path: path.into(),
            agent: agent.into(),
            instance: 0,
            state: Some(state.into()),
            branch: None,
            last_active_ts: None,
        };
        vec![
            s("desk-iroh-1", "/Users/dev/projects/desk_2.0", "claude", "working"),
            s("shop-api-2", "/Users/dev/projects/shop-api", "codex", "waiting"),
            s("docs-3", "/Users/dev/projects/docs", "claude", "idle"),
        ]
    }
    fn read_lines(&self, slug: &str, lines: u32) -> Result<String, String> {
        Ok(format!("[{slug}] last {lines} lines from the real desktop endpoint"))
    }
    fn send_text(&self, _slug: &str, _text: &str) -> Result<(), String> {
        Ok(())
    }
    fn permissions(&self) -> Vec<PermissionRequest> {
        vec![PermissionRequest {
            id: "shop-api-2".into(),
            slug: "shop-api-2".into(),
            message: Some("Bash\ncommand: pnpm test".into()),
            tool: Some("Bash".into()),
            input: Some("command: pnpm test".into()),
            input_truncated: false,
            ts: now(),
        }]
    }
    fn answer_permission(&self, _id: &str, _allow: bool) -> Result<(), String> {
        Ok(())
    }
}

#[tokio::main]
async fn main() {
    let dir = tempfile::tempdir().expect("temp dir");
    let bridge = Arc::new(DemoBridge::default());
    // DEMO_RING_AFTER_SECS=N: the "desktop" rings the phone after N seconds.
    if let Some(secs) = std::env::var("DEMO_RING_AFTER_SECS").ok().and_then(|v| v.parse::<u64>().ok()) {
        let b = bridge.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(secs));
            b.rings.push(PendingCall {
                id: "demo-ring".into(),
                agent: "claude".into(),
                title: "Claude dzwoni · desk_2.0".into(),
                reason: "Skończyłem refaktor. Chcesz, żebym puścił testy?".into(),
                project: None,
                initial_prompt: None,
                ts: now(),
            });
        });
    }
    let core = Core::new(
        DeviceStore::load(&dir.path().join("devices.json")),
        bridge,
        Box::new(|d| eprintln!("devices: {}", d.len())),
    );
    let endpoint = Endpoint::builder(presets::Minimal)
        .secret_key(SecretKey::generate())
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .unwrap()
        .bind()
        .await
        .expect("bind");
    let addrs: Vec<String> = endpoint.addr().ip_addrs().map(|a| a.to_string()).collect();
    let (token, _) = core.issue_token(now());
    let remote = Remote::serve(endpoint, core.clone());
    // Reading session output needs per-device terminal access (a desktop setting);
    // grant it to whoever pairs so the phone can show previews.
    tokio::spawn(async move {
        loop {
            for d in core.status() {
                if !d.device.terminal_access {
                    let _ = core.set_terminal_access(&d.device.node_id, true);
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
    });
    let mut payload = serde_json::to_value(remote.payload(token)).unwrap();
    payload["addrs"] = serde_json::json!(addrs);
    let code = format!(
        "desk://pair/{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap())
    );
    println!("{code}");
    eprintln!("remote endpoint ready on {addrs:?}");
    std::future::pending::<()>().await;
    remote.shutdown().await;
}
