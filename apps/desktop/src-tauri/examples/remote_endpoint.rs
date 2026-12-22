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
use desk_lib::phone::Action;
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
    said: Mutex<Vec<String>>,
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

    /// DEMO_SCREEN=<jpeg>: the picture of the computer's screen.
    fn phone(&self, action: Action) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let ms = now() * 1000;
        Ok(match action {
            Action::Computer => json!({
                "name": "Mac Studio", "os": "macos", "locked": false, "battery": { "percent": 82, "charging": true }, "celsius": 54,
                "awake": true, "seesScreen": true, "controls": true,
                "network": [{ "mac": "aa:bb:cc:dd:ee:ff", "ip": "192.168.1.5", "broadcast": "192.168.1.255" }],
            }),
            Action::Overview => {
                let told = [
                    ("Szybsze łączenie telefonu", "Sprawdzam, czemu pierwsze połączenie trwa 3 sekundy."),
                    ("Testy koszyka", "Chcę uruchomić pnpm test."),
                    ("Opis instalacji", "Gotowe. Dodałem rozdział o iPhonie."),
                ];
                let rows: Vec<_> = self.sessions().iter().zip(told).enumerate().map(|(i, (s, (title, said)))| {
                    let mut row = serde_json::to_value(s).unwrap();
                    row["title"] = json!(title);
                    row["said"] = json!(said);
                    row["lastActiveTs"] = json!(now() - 60 * (1 + 40 * i as u64));
                    row
                }).collect();
                json!({ "sessions": rows })
            }
            Action::Chat { slug, after } => {
                let said = self.said.lock().unwrap();
                let rev = said.len().to_string();
                let state = self.sessions().into_iter().find(|s| s.slug == slug).and_then(|s| s.state);
                if after.as_deref() == Some(&rev) {
                    return Ok(json!({ "rev": rev, "same": true, "state": state }));
                }
                let mut turns = vec![json!({
                    "user": "Popraw pierwsze połączenie z telefonem. Trwa za długo.", "started": ms - 400_000, "ended": ms - 266_000,
                    "blocks": [
                        { "kind": "text", "text": "Zaczynam od **pomiaru**. Potem sprawdzę `remote.rs`." },
                        { "kind": "step", "name": "Read", "detail": "src/remote.rs", "failed": false },
                        { "kind": "step", "name": "Bash", "detail": "cargo test --lib remote", "failed": false },
                        { "kind": "text", "text": "## Przyczyna\n\nTelefon czekał na przekaźnik, zanim spróbował sieci lokalnej.\n\n- pierwsze połączenie: 3,1 s\n- po zmianie: 0,4 s\n\n```rust\nlet limit = Duration::from_millis(400);\n```\n\n| próba | przed | po |\n|---|---|---|\n| Wi-Fi | 3,1 s | 0,4 s |\n| LTE | 3,4 s | 1,2 s |" },
                    ],
                    "files": [{ "path": "/Users/dev/projects/desk_2.0/src/remote.rs", "added": 12, "removed": 4, "lines": ["-let limit = Duration::from_secs(3);", "+let limit = Duration::from_millis(400);"] }],
                })];
                turns.extend(said.iter().map(|text| json!({
                    "user": text, "started": ms, "ended": ms, "files": [], "blocks": [{ "kind": "text", "text": format!("Robię: {text}") }],
                })));
                json!({
                    "rev": rev, "state": state, "agent": "claude", "title": null, "found": true, "cut": false,
                    "model": "claude-opus-5-6", "effort": "high", "permission": "auto", "turns": turns,
                })
            }
            Action::Say { text, .. } => {
                self.said.lock().unwrap().push(text);
                json!({})
            }
            Action::Choices => json!({
                "projects": [{ "path": "/Users/dev/projects/desk_2.0", "name": "desk_2.0", "git": true, "active": true }, { "path": "/Users/dev/projects/shop-api", "name": "shop-api", "git": true, "active": false }],
                "agents": [{ "id": "claude", "name": "Claude Code" }, { "id": "codex", "name": "Codex" }, { "id": "shell", "name": "Terminal" }],
            }),
            Action::NewSession { .. } => json!({ "slug": "desk-iroh-1" }),
            Action::Bots => json!({ "bots": [
                { "id": "1", "name": "Poranny raport", "avatar": "bot-pet-owl", "agent": "claude", "last": { "status": "ok", "started": ms - 7_300_000, "ended": ms - 7_200_000, "summary": "3 nowe zamówienia, 1 zwrot. Magazyn bez braków." } },
                { "id": "2", "name": "Pilnuje testów", "avatar": "bot-blob-blue", "agent": "codex", "last": null },
            ] }),
            Action::Usage => json!({ "accounts": [
                { "agent": "claude", "account": "default", "name": null, "windows": [{ "label": "5h", "usedPercent": 42.0, "resetsAt": now() + 6000 }, { "label": "7d", "usedPercent": 81.0, "resetsAt": now() + 260_000 }] },
            ] }),
            Action::Screen { width, .. } => {
                let jpeg = std::env::var("DEMO_SCREEN").ok().and_then(|p| std::fs::read(p).ok()).ok_or("DEMO_SCREEN is not set")?;
                json!({
                    "id": "demo", "jpeg": base64::engine::general_purpose::STANDARD.encode(jpeg), "width": width, "height": width * 10 / 16,
                    "screen": { "w": 1728, "h": 1080 }, "pointer": { "x": 800, "y": 500 },
                })
            }
            Action::Files { path } => json!({
                "path": path, "cut": false, "entries": [{ "name": "src", "folder": true, "size": 0 }, { "name": "README.md", "folder": false, "size": 2048 }],
            }),
            Action::ReadFile { path } => json!({ "path": path, "size": 2048, "text": "# Desk\n\nPlik z komputera.", "cut": false }),
            Action::Clipboard => json!({ "text": "tekst ze schowka komputera" }),
            Action::Upload { name, .. } => json!({ "path": format!("/tmp/{name}") }),
            other => {
                eprintln!("{other:?}");
                json!({})
            }
        })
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
