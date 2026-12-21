//! ChatGPT "Dot" native sync transport over the user's ChatGPT/Codex OAuth subscription.
//!
//! Uses the exact ChatGPT Dot HTTP endpoints implemented in Codex 0.177.1
//! (`tui/src/dot/transport.rs`, `tui/src/dot/transport/catalog.rs`, `tui/src/dot/live.rs`)
//! authenticated with `$CODEX_HOME/auth.json` (plus macOS Keychain `"Codex Auth"` fallback
//! and `codex app-server` `account/read { refreshToken: true }` proactive refresh):
//!
//! - Base URL: `chatgpt_base_url` from `$CODEX_HOME/config.toml`
//!   (defaults to `https://chatgpt.com/backend-api` or `https://gov.chatgpt.com/backend-api`
//!   for FedRAMP accounts).
//! - Primary Dot lookup: `GET {base}/tbo/primary` -> `{ "profile": Entry }`
//! - Dot catalog lookup: `GET {base}/tbo?limit=25&include_room_preview=false[&cursor=...]`
//!   -> `{ "items": [Entry], "cursor": Option<String> }`
//! - Single Dot lookup:  `GET {base}/tbo/{dot_id}`
//! - Dot DM room lookup: `POST {base}/messaging/dots/{dot_id}/dm` -> `{ "id": room_id }`
//! - Room history:       `GET {base}/messaging/rooms/{room_id}/messages?limit={n}[&before=...][&after=...]`
//!   -> `{ "items": [Message], "prev_cursor": ..., "next_cursor": ... }`
//! - Send message:       `POST {base}/messaging/rooms/{room_id}/messages`
//!   body: `{ "content": { "text": "...", "attachments": [] }, "request_id": uuid, "idempotency_token": uuid }`
//! - Real-time streams (for reference from Codex 0.177.1):
//!   - SSE: `POST {base}/messaging/rooms/{room_id}/live` (`Accept: text/event-stream`)
//!   - WS:  `GET {base}/celsius/ws/user` -> `{ "websocket_url": ... }` (`calpico-chatgpt-messaging`)
//!
//! Zero API keys, zero fabricated replies.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

const DEFAULT_CHATGPT_BASE_URL: &str = "https://chatgpt.com/backend-api";
const FEDRAMP_CHATGPT_BASE_URL: &str = "https://gov.chatgpt.com/backend-api";
const CODEX_USER_AGENT: &str = "codex-cli/0.177.1";
const CODEX_ORIGINATOR: &str = "codex_cli_rs";
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const DEFAULT_HISTORY_LIMIT: u32 = 50;
const MAX_HISTORY_LIMIT: u32 = 100;
const REPLY_WAIT_TIMEOUT: Duration = Duration::from_secs(18);
const REPLY_POLL_INTERVAL: Duration = Duration::from_millis(1200);

// ── Public Tauri IPC types ──────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DotStatus {
    pub available: bool,
    pub connected: bool,
    pub dot_id: Option<String>,
    pub dot_name: Option<String>,
    pub account_email: Option<String>,
    pub transport: String,
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DotMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    pub created_at_ms: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DotSendResult {
    pub sent: DotMessage,
    pub reply: Option<DotMessage>,
    pub messages: Vec<DotMessage>,
    pub dot_id: String,
    pub room_id: String,
}

// ── Internal Codex OAuth + Dot protocol models ──────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CodexDotAuth {
    pub access_token: String,
    pub account_id: Option<String>,
    pub account_user_id: Option<String>,
    pub account_email: Option<String>,
    pub exp_secs: Option<u64>,
    pub is_fedramp: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DotProfile {
    pub id: String,
    pub display_name: String,
    pub messaging_room_id: Option<String>,
    pub service_account_account_user_id: Option<String>,
    pub is_primary: bool,
    pub is_paused: bool,
    pub status: Option<String>,
}

struct CodexAccountContext {
    codex_env: Vec<(String, String)>,
    codex_home: PathBuf,
    is_default_home: bool,
}

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn unix_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn uuid_v4() -> String {
    let mut b: [u8; 16] = rand::random();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13],
        b[14], b[15]
    )
}

fn decode_jwt_payload(jwt: &str) -> Option<Value> {
    let payload_b64 = jwt.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_b64)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(payload_b64))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn non_empty_str(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) fn parse_codex_auth_json(raw: &str) -> Result<CodexDotAuth, String> {
    let val: Value = serde_json::from_str(raw).map_err(|_| {
        "Nie udało się odczytać danych logowania ChatGPT/Codex — uruchom `codex login`.".to_string()
    })?;
    let auth_mode = val
        .get("auth_mode")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let tokens = val.get("tokens").and_then(Value::as_object);
    let access_token = tokens
        .and_then(|t| t.get("access_token"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(access_token) = access_token else {
        if auth_mode == "api_key"
            || val
                .get("OPENAI_API_KEY")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
        {
            return Err(
                "ChatGPT Dot wymaga zalogowania na konto ChatGPT (nie klucza API) — uruchom `codex login`."
                    .into(),
            );
        }
        return Err(
            "ChatGPT Dot wymaga zalogowania na konto ChatGPT (uruchom `codex login`).".into(),
        );
    };

    let jwt_payload = decode_jwt_payload(access_token);
    let id_payload = tokens
        .and_then(|t| t.get("id_token"))
        .and_then(Value::as_str)
        .and_then(decode_jwt_payload);

    let account_id = non_empty_str(tokens.and_then(|t| t.get("account_id")))
        .or_else(|| {
            non_empty_str(
                jwt_payload
                    .as_ref()
                    .and_then(|p| p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_account_id")),
            )
        })
        .or_else(|| {
            non_empty_str(
                id_payload
                    .as_ref()
                    .and_then(|p| p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_account_id")),
            )
        });

    let account_user_id = non_empty_str(
        jwt_payload
            .as_ref()
            .and_then(|p| p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_user_id")),
    )
    .or_else(|| {
        non_empty_str(
            id_payload
                .as_ref()
                .and_then(|p| p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_user_id")),
        )
    })
    .or_else(|| non_empty_str(jwt_payload.as_ref().and_then(|p| p.get("sub"))))
    .or_else(|| non_empty_str(id_payload.as_ref().and_then(|p| p.get("sub"))));

    let account_email = non_empty_str(id_payload.as_ref().and_then(|p| p.get("email")))
        .or_else(|| {
            non_empty_str(
                jwt_payload
                    .as_ref()
                    .and_then(|p| p.pointer("/https:~1~1api.openai.com~1profile/email")),
            )
        })
        .or_else(|| non_empty_str(jwt_payload.as_ref().and_then(|p| p.get("email"))));

    let exp_secs = jwt_payload
        .as_ref()
        .and_then(|p| p.get("exp"))
        .and_then(Value::as_u64);

    let is_fedramp = [jwt_payload.as_ref(), id_payload.as_ref()]
        .into_iter()
        .flatten()
        .any(|p| {
            p.get("iss")
                .and_then(Value::as_str)
                .is_some_and(|s| s.to_ascii_lowercase().contains("gov."))
                || p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_plan_type")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.to_ascii_lowercase().contains("fedramp"))
        });

    Ok(CodexDotAuth {
        access_token: access_token.to_string(),
        account_id,
        account_user_id,
        account_email,
        exp_secs,
        is_fedramp,
    })
}

pub(crate) fn resolve_chatgpt_base_url(config_toml: Option<&str>, is_fedramp: bool) -> String {
    let configured = config_toml
        .and_then(|raw| toml::from_str::<toml::Value>(raw).ok())
        .and_then(|doc| {
            doc.get("chatgpt_base_url")
                .and_then(toml::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let base = configured.unwrap_or_else(|| {
        if is_fedramp {
            FEDRAMP_CHATGPT_BASE_URL.to_string()
        } else {
            DEFAULT_CHATGPT_BASE_URL.to_string()
        }
    });
    base.trim_end_matches('/').to_string()
}

pub(crate) fn validate_dot_segment<'a>(raw: &'a str, label: &str) -> Result<&'a str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 200
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('?')
        || trimmed.contains('#')
        || trimmed.contains('%')
        || trimmed.contains("..")
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return Err(format!("Nieprawidłowy identyfikator {label}."));
    }
    Ok(trimmed)
}

fn codex_context_for_env(codex_env: Vec<(String, String)>, home: &Path) -> CodexAccountContext {
    let codex_home = if let Some((_, dir)) = codex_env.iter().find(|(k, _)| k == "CODEX_HOME")
        && !dir.trim().is_empty()
    {
        PathBuf::from(dir)
    } else if let Some(dir) = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        PathBuf::from(dir)
    } else {
        home.join(".codex")
    };
    let is_default_home = codex_home == home.join(".codex");
    CodexAccountContext {
        codex_env,
        codex_home,
        is_default_home,
    }
}

fn best_codex_account_context() -> CodexAccountContext {
    let support = crate::env::support_dir();
    let home = crate::env::home();
    let mut accounts: Vec<_> = crate::accounts::list(&support, &home)
        .into_iter()
        .filter(|a| a.agent == "codex" && a.api_provider.is_none())
        .collect();
    // Always prefer the user's default ChatGPT/Codex account so Dot stays pinned to the
    // same personal ChatGPT Dot instead of switching accounts on usage fluctuations.
    accounts.sort_by_key(|a| !a.is_default);

    let mut fallback: Option<CodexAccountContext> = None;
    for acc in accounts {
        let env = crate::accounts::env_for(&support, &home, "codex", Some(&acc.id))
            .unwrap_or_default();
        let ctx = codex_context_for_env(env, &home);
        if load_codex_auth(&ctx.codex_home, ctx.is_default_home).is_ok() {
            return ctx;
        }
        if fallback.is_none() {
            fallback = Some(ctx);
        }
    }

    fallback.unwrap_or_else(|| codex_context_for_env(Vec::new(), &home))
}

fn load_codex_auth(codex_home: &Path, is_default_home: bool) -> Result<CodexDotAuth, String> {
    let auth_path = codex_home.join("auth.json");
    if let Ok(raw) = fs::read_to_string(&auth_path) {
        return parse_codex_auth_json(&raw);
    }
    #[cfg(all(target_os = "macos", not(test)))]
    if is_default_home {
        if let Ok(out) = Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", "Codex Auth", "-w"])
            .output()
            && out.status.success()
        {
            let raw = String::from_utf8_lossy(&out.stdout);
            if !raw.trim().is_empty() {
                return parse_codex_auth_json(raw.trim());
            }
        }
    }
    #[cfg(not(all(target_os = "macos", not(test))))]
    let _ = is_default_home;
    Err("ChatGPT Dot wymaga zalogowania na konto ChatGPT (uruchom `codex login`).".into())
}

fn kill_child_cleanly(mut child: std::process::Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Ask Codex itself (`codex app-server` `account/read` with `refreshToken: true`) to refresh
/// its ChatGPT OAuth token on disk so Desk never rotates refresh tokens behind Codex's back.
fn refresh_codex_auth_via_app_server_blocking(
    codex_env: &[(String, String)],
) -> Result<(), String> {
    let codex_bin = crate::agents::which("codex")
        .ok_or_else(|| "Brak zainstalowanego CLI `codex` do odświeżenia sesji ChatGPT.".to_string())?;
    let work_dir = std::env::temp_dir();

    let mut cmd = Command::new(codex_bin);
    cmd.args([
        "app-server",
        "--listen",
        "stdio://",
        "-c",
        "check_for_update_on_startup=false",
    ])
    .current_dir(&work_dir)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    for (k, v) in codex_env {
        cmd.env(k, v);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Nie udało się uruchomić `codex app-server`: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Brak stdin dla `codex app-server`.".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Brak stdout dla `codex app-server`.".to_string())?;

    let (msg_tx, msg_rx) = mpsc::sync_channel::<Value>(32);
    let _reader = thread::Builder::new()
        .name("chatgpt-dot-auth-refresh".into())
        .spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed)
                    && msg_tx.send(val).is_err()
                {
                    break;
                }
            }
        });

    let write_line = |w: &mut std::process::ChildStdin, payload: &Value| -> Result<(), String> {
        w.write_all(payload.to_string().as_bytes())
            .and_then(|_| w.write_all(b"\n"))
            .and_then(|_| w.flush())
            .map_err(|e| format!("Błąd komunikacji z `codex app-server`: {e}"))
    };

    let wait_id = |expected: u64, timeout: Duration| -> Result<Value, String> {
        let deadline = Instant::now() + timeout;
        loop {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return Err("Przekroczono czas odświeżania sesji ChatGPT.".into());
            }
            match msg_rx.recv_timeout(rem.min(Duration::from_millis(80))) {
                Ok(msg) => {
                    if msg.get("id").and_then(Value::as_u64) == Some(expected) {
                        return Ok(msg);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("Proces `codex app-server` zakończył pracę podczas odświeżania sesji.".into());
                }
            }
        }
    };

    let outcome = (|| -> Result<(), String> {
        write_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": { "name": "desk", "version": env!("CARGO_PKG_VERSION") },
                    "capabilities": {}
                }
            }),
        )?;
        let _ = wait_id(1, Duration::from_secs(5))?;
        write_line(&mut stdin, &json!({ "jsonrpc": "2.0", "method": "initialized" }))?;
        write_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "account/read",
                "params": { "refreshToken": true }
            }),
        )?;
        let resp = wait_id(2, Duration::from_secs(8))?;
        if let Some(err) = resp.get("error").filter(|v| !v.is_null()) {
            let msg = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Błąd odświeżania sesji ChatGPT");
            return Err(format!("Odświeżenie sesji ChatGPT nie powiodło się: {msg}"));
        }
        let account_type = resp
            .pointer("/result/account/type")
            .and_then(Value::as_str)
            .unwrap_or("");
        if account_type == "chatgpt" {
            Ok(())
        } else {
            Err("ChatGPT Dot wymaga zalogowania na konto ChatGPT (uruchom `codex login`).".into())
        }
    })();

    drop(stdin);
    kill_child_cleanly(child);
    outcome
}

async fn refresh_codex_auth_via_app_server(codex_env: Vec<(String, String)>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || refresh_codex_auth_via_app_server_blocking(&codex_env))
        .await
        .map_err(|e| format!("Błąd zadania odświeżania sesji ChatGPT: {e}"))?
}

async fn load_fresh_codex_auth(ctx: &CodexAccountContext) -> Result<CodexDotAuth, String> {
    let mut auth = load_codex_auth(&ctx.codex_home, ctx.is_default_home)?;
    if let Some(exp) = auth.exp_secs
        && exp <= unix_now_secs().saturating_add(60)
        && refresh_codex_auth_via_app_server(ctx.codex_env.clone())
            .await
            .is_ok()
        && let Ok(refreshed) = load_codex_auth(&ctx.codex_home, ctx.is_default_home)
    {
        auth = refreshed;
    }
    Ok(auth)
}

// ── HTTP Client & Request Helpers ───────────────────────────────────────────

fn build_http_client(https_only: bool) -> Result<reqwest::Client, String> {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)]
    let crypto = rustls::crypto::ring::default_provider();
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(crypto))
        .with_safe_default_protocol_versions()
        .map_err(|_| "Nie można skonfigurować TLS dla ChatGPT Dot.".to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];

    reqwest::Client::builder()
        .https_only(https_only)
        .tls_backend_preconfigured(tls)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(HTTP_TIMEOUT)
        .build()
        .map_err(|_| "Nie można skonfigurować klienta HTTP dla ChatGPT Dot.".to_string())
}

async fn send_dot_request_once(
    method: reqwest::Method,
    url: &str,
    auth: &CodexDotAuth,
    json_body: Option<&Value>,
) -> Result<(u16, String), String> {
    use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue, USER_AGENT};

    let parsed = url::Url::parse(url)
        .map_err(|_| "Nieprawidłowy adres usługi ChatGPT Dot.".to_string())?;
    let is_loopback = matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "::1"));
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback) {
        return Err("Adres usługi ChatGPT Dot musi używać HTTPS.".into());
    }
    if auth.access_token.is_empty() || auth.access_token.bytes().any(|b| b.is_ascii_control()) {
        return Err("Nieprawidłowy token sesji ChatGPT — uruchom `codex login`.".into());
    }

    let mut auth_header = HeaderValue::from_str(&format!("Bearer {}", auth.access_token))
        .map_err(|_| "Nieprawidłowy nagłówek autoryzacji ChatGPT.".to_string())?;
    auth_header.set_sensitive(true);

    let client = build_http_client(parsed.scheme() == "https")?;
    let mut req = client
        .request(method, url)
        .header(AUTHORIZATION, auth_header)
        .header(USER_AGENT, CODEX_USER_AGENT)
        .header("originator", CODEX_ORIGINATOR)
        .header(ACCEPT, "application/json");

    if let Some(account_id) = auth
        .account_id
        .as_deref()
        .filter(|id| !id.is_empty() && !id.bytes().any(|b| b.is_ascii_control()))
    {
        req = req.header("chatgpt-account-id", account_id);
    }

    if let Some(body) = json_body {
        let bytes = serde_json::to_vec(body)
            .map_err(|_| "Nie udało się zserializować wiadomości do ChatGPT Dot.".to_string())?;
        req = req.header(CONTENT_TYPE, "application/json").body(bytes);
    }

    let mut response = req.send().await.map_err(|_| {
        "Brak połączenia z usługą ChatGPT Dot — sprawdź połączenie z internetem.".to_string()
    })?;
    let status = response.status().as_u16();
    let mut buf = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Nie udało się odczytać odpowiedzi z ChatGPT Dot.".to_string())?
    {
        let room = MAX_RESPONSE_BYTES.saturating_sub(buf.len());
        if chunk.len() > room {
            buf.extend_from_slice(&chunk[..room]);
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    Ok((status, String::from_utf8_lossy(&buf).into_owned()))
}

async fn send_dot_request_with_refresh(
    ctx: &CodexAccountContext,
    method: reqwest::Method,
    url: &str,
    auth: &mut CodexDotAuth,
    json_body: Option<&Value>,
) -> Result<(u16, String), String> {
    let first = send_dot_request_once(method.clone(), url, auth, json_body).await?;
    if first.0 == 401
        && refresh_codex_auth_via_app_server(ctx.codex_env.clone())
            .await
            .is_ok()
        && let Ok(refreshed) = load_codex_auth(&ctx.codex_home, ctx.is_default_home)
    {
        *auth = refreshed;
        return send_dot_request_once(method, url, auth, json_body).await;
    }
    Ok(first)
}

// ── Response Parsing & Message Normalization ────────────────────────────────

pub(crate) fn parse_timestamp_ms(val: Option<&Value>) -> i64 {
    let Some(v) = val else { return 0 };
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
            return dt.timestamp_millis();
        }
        if let Ok(num) = trimmed.parse::<f64>() {
            return normalize_epoch_number(num);
        }
    }
    if let Some(n) = v.as_i64() {
        return normalize_epoch_number(n as f64);
    }
    if let Some(n) = v.as_f64() {
        return normalize_epoch_number(n);
    }
    0
}

fn normalize_epoch_number(num: f64) -> i64 {
    if !num.is_finite() || num <= 0.0 {
        return 0;
    }
    // Values >= 1e12 are already in milliseconds; smaller values are Unix seconds.
    if num >= 1_000_000_000_000.0 {
        num.round() as i64
    } else {
        (num * 1000.0).round() as i64
    }
}

pub(crate) fn parse_dot_entry(val: &Value) -> Option<DotProfile> {
    let obj = val.as_object()?;
    let id = non_empty_str(obj.get("id"))?;
    let display_name = non_empty_str(obj.get("display_name"))
        .or_else(|| non_empty_str(obj.get("name")))
        .unwrap_or_else(|| "Dot".to_string());
    let messaging_room_id = non_empty_str(obj.get("messaging_room_id"))
        .or_else(|| non_empty_str(obj.get("room_id")));
    let service_account_account_user_id = non_empty_str(obj.get("service_account_account_user_id"));
    let is_primary = obj
        .get("is_primary")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_paused = obj
        .get("is_paused")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let status = non_empty_str(obj.get("status"));

    Some(DotProfile {
        id,
        display_name,
        messaging_room_id,
        service_account_account_user_id,
        is_primary,
        is_paused,
        status,
    })
}

pub(crate) fn parse_primary_dot_response(body: &str) -> Result<Option<DotProfile>, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|_| "Nieprawidłowa odpowiedź endpointu ChatGPT Dot (/tbo/primary).".to_string())?;
    if let Some(profile) = val.get("profile") {
        if profile.is_null() {
            return Ok(None);
        }
        return Ok(parse_dot_entry(profile));
    }
    Ok(parse_dot_entry(&val))
}

pub(crate) fn parse_catalog_dots_response(body: &str) -> Result<Vec<DotProfile>, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|_| "Nieprawidłowa odpowiedź katalogu ChatGPT Dot (/tbo).".to_string())?;
    let items = val
        .get("items")
        .or_else(|| val.get("dots"))
        .and_then(Value::as_array)
        .ok_or_else(|| "Katalog ChatGPT Dot nie zwrócił listy `items`.".to_string())?;
    Ok(items.iter().filter_map(parse_dot_entry).collect())
}

pub(crate) fn pick_best_dot(entries: &[DotProfile], wanted_id: Option<&str>) -> Option<DotProfile> {
    if let Some(id) = wanted_id.map(str::trim).filter(|s| !s.is_empty())
        && let Some(found) = entries.iter().find(|e| e.id == id)
    {
        return Some(found.clone());
    }
    entries
        .iter()
        .find(|e| e.is_primary)
        .or_else(|| entries.iter().find(|e| e.messaging_room_id.is_some() && !e.is_paused))
        .or_else(|| entries.iter().find(|e| !e.is_paused))
        .or_else(|| entries.first())
        .cloned()
}

pub(crate) fn parse_viewer_room_id(body: &str) -> Result<String, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|_| "Nieprawidłowa odpowiedź pokoju DM ChatGPT Dot.".to_string())?;
    non_empty_str(val.get("id"))
        .or_else(|| non_empty_str(val.get("room_id")))
        .or_else(|| non_empty_str(val.pointer("/room/id")))
        .ok_or_else(|| "ChatGPT Dot nie zwrócił identyfikatora pokoju wiadomości.".to_string())
}

fn extract_message_text(val: &Value) -> String {
    if let Some(content) = val.get("content") {
        if let Some(s) = content.as_str() {
            return s.trim().to_string();
        }
        if let Some(obj) = content.as_object() {
            if let Some(text) = obj.get("text").and_then(Value::as_str) {
                return text.trim().to_string();
            }
            if let Some(parts) = obj.get("parts").and_then(Value::as_array) {
                let joined: Vec<&str> = parts
                    .iter()
                    .filter_map(|p| {
                        p.as_str()
                            .or_else(|| p.get("text").and_then(Value::as_str))
                    })
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                if !joined.is_empty() {
                    return joined.join("\n");
                }
            }
        }
    }
    non_empty_str(val.get("text"))
        .or_else(|| non_empty_str(val.get("body")))
        .unwrap_or_default()
}

pub(crate) fn normalize_message_role(
    raw_role: Option<&str>,
    account_user_id: Option<&str>,
    dot_service_account_user_id: Option<&str>,
    viewer_user_id: Option<&str>,
    has_request_id: bool,
) -> String {
    if let Some(r) = raw_role.map(str::trim).filter(|s| !s.is_empty()) {
        let lower = r.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "assistant" | "dot" | "bot" | "agent" | "model" | "system" | "service_account"
        ) || lower.contains("assistant")
            || lower.contains("dot")
            || lower.contains("bot")
        {
            return "assistant".to_string();
        }
        if matches!(lower.as_str(), "user" | "human" | "viewer" | "member") {
            return "user".to_string();
        }
    }
    if let (Some(msg_uid), Some(dot_uid)) = (account_user_id, dot_service_account_user_id)
        && msg_uid == dot_uid
    {
        return "assistant".to_string();
    }
    if let (Some(msg_uid), Some(viewer_uid)) = (account_user_id, viewer_user_id)
        && msg_uid == viewer_uid
    {
        return "user".to_string();
    }
    if has_request_id {
        "user".to_string()
    } else {
        "assistant".to_string()
    }
}

pub(crate) fn parse_dot_message_value(
    val: &Value,
    dot_service_account_user_id: Option<&str>,
    viewer_user_id: Option<&str>,
) -> Option<DotMessage> {
    if val
        .get("deleted_at")
        .is_some_and(|v| !v.is_null() && v.as_str().is_none_or(|s| !s.trim().is_empty()))
    {
        return None;
    }
    let id = non_empty_str(val.get("id"))
        .or_else(|| non_empty_str(val.get("message_id")))
        .unwrap_or_default();
    let text = extract_message_text(val);
    if id.is_empty() && text.is_empty() {
        return None;
    }
    let raw_role = val
        .get("role")
        .or_else(|| val.pointer("/author/role"))
        .and_then(Value::as_str);
    let account_user_id = val.get("account_user_id").and_then(Value::as_str);
    let has_request_id = non_empty_str(val.get("request_id")).is_some();
    let role = normalize_message_role(
        raw_role,
        account_user_id,
        dot_service_account_user_id,
        viewer_user_id,
        has_request_id,
    );
    let created_at_ms = parse_timestamp_ms(val.get("created_at").or_else(|| val.get("createdAt")));
    Some(DotMessage {
        id: if id.is_empty() {
            format!("msg-{created_at_ms}")
        } else {
            id
        },
        role,
        text,
        created_at_ms,
    })
}

pub(crate) fn parse_room_messages_page(
    body: &str,
    dot_service_account_user_id: Option<&str>,
    viewer_user_id: Option<&str>,
) -> Result<Vec<DotMessage>, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|_| "Nieprawidłowa odpowiedź historii wiadomości ChatGPT Dot.".to_string())?;
    let items = val
        .get("items")
        .or_else(|| val.get("messages"))
        .and_then(Value::as_array)
        .ok_or_else(|| "Odpowiedź historii ChatGPT Dot nie zawiera listy wiadomości.".to_string())?;
    let mut messages: Vec<DotMessage> = items
        .iter()
        .filter_map(|item| {
            parse_dot_message_value(item, dot_service_account_user_id, viewer_user_id)
        })
        .filter(|m| !m.text.trim().is_empty())
        .collect();
    messages.sort_by(|a, b| a.created_at_ms.cmp(&b.created_at_ms).then_with(|| a.id.cmp(&b.id)));
    Ok(messages)
}

pub(crate) fn parse_send_ack(
    body: &str,
    fallback_text: &str,
    fallback_request_id: &str,
    now_ms: i64,
    dot_service_account_user_id: Option<&str>,
    viewer_user_id: Option<&str>,
) -> Result<DotMessage, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|_| "Nie można zweryfikować potwierdzenia wysyłki do ChatGPT Dot.".to_string())?;

    let candidate = val.get("message").unwrap_or(&val);
    if let Some(mut msg) =
        parse_dot_message_value(candidate, dot_service_account_user_id, viewer_user_id)
    {
        msg.role = "user".to_string();
        if msg.text.is_empty() {
            msg.text = fallback_text.to_string();
        }
        if msg.created_at_ms <= 0 {
            msg.created_at_ms = now_ms;
        }
        return Ok(msg);
    }

    if let Some(id) = non_empty_str(val.get("message_id")).or_else(|| non_empty_str(val.get("id")))
    {
        return Ok(DotMessage {
            id,
            role: "user".to_string(),
            text: fallback_text.to_string(),
            created_at_ms: now_ms,
        });
    }

    Ok(DotMessage {
        id: fallback_request_id.to_string(),
        role: "user".to_string(),
        text: fallback_text.to_string(),
        created_at_ms: now_ms,
    })
}

pub(crate) fn find_dot_reply_after(
    messages: &[DotMessage],
    sent: &DotMessage,
    known_ids_before_send: &std::collections::HashSet<String>,
) -> Option<DotMessage> {
    let sent_pos = messages.iter().position(|m| m.id == sent.id);
    if let Some(idx) = sent_pos
        && let Some(reply) = messages[idx + 1..]
            .iter()
            .rev()
            .find(|m| m.role == "assistant" && !m.text.trim().is_empty())
    {
        return Some(reply.clone());
    }
    messages
        .iter()
        .rev()
        .find(|m| {
            m.role == "assistant"
                && !m.text.trim().is_empty()
                && !known_ids_before_send.contains(&m.id)
                && m.created_at_ms >= sent.created_at_ms.saturating_sub(2_000)
        })
        .cloned()
}

pub(crate) fn extract_error_detail(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            non_empty_str(v.get("detail"))
                .or_else(|| non_empty_str(v.pointer("/error/message")))
                .or_else(|| non_empty_str(v.get("message")))
        })
        .unwrap_or_default()
}

pub(crate) fn diagnose_dot_http_error(status: u16, body: &str) -> String {
    let lower = body.to_ascii_lowercase();
    let detail = extract_error_detail(body);
    match status {
        401 => "Sesja ChatGPT wygasła — zaloguj się ponownie przez `codex login`.".into(),
        403 => {
            if lower.contains("cloudflare") || lower.contains("challenge") {
                "ChatGPT odrzucił żądanie (ochrona Cloudflare) — otwórz ChatGPT w Przeglądarce bota lub spróbuj ponownie."
                    .into()
            } else if !detail.is_empty() {
                format!("Brak dostępu do ChatGPT Dot na tym koncie: {detail}")
            } else {
                "Twoje konto ChatGPT nie ma jeszcze dostępu do funkcji Dot — sprawdź ustawienia na chatgpt.com."
                    .into()
            }
        }
        404 => {
            "Twoje konto ChatGPT nie ma jeszcze aktywnego bota Dot — otwórz chatgpt.com w Przeglądarce bota, aby go włączyć."
                .into()
        }
        429 => "Osiągnięto limit zapytań ChatGPT Dot — spróbuj ponownie za chwilę.".into(),
        500..=599 => format!("Usługa ChatGPT Dot jest chwilowo niedostępna (HTTP {status})."),
        _ => {
            if detail.is_empty() {
                format!("Żądanie do ChatGPT Dot nie powiodło się (HTTP {status}).")
            } else {
                format!("Żądanie do ChatGPT Dot nie powiodło się (HTTP {status}): {detail}")
            }
        }
    }
}

pub(crate) fn resolve_status_from_probe(
    auth: Result<&CodexDotAuth, &str>,
    dot_probe: Option<Result<Option<DotProfile>, String>>,
) -> DotStatus {
    let Ok(auth) = auth else {
        let detail = auth
            .err()
            .unwrap_or("Brak zalogowanego konta ChatGPT (uruchom `codex login`).");
        return DotStatus {
            available: false,
            connected: false,
            dot_id: None,
            dot_name: None,
            account_email: None,
            transport: "none".to_string(),
            detail: detail.to_string(),
        };
    };

    match dot_probe {
        Some(Ok(Some(dot))) => {
            let room_note = dot
                .messaging_room_id
                .as_deref()
                .map(|r| format!("pokój {r}"))
                .unwrap_or_else(|| "gotowy do otwarcia DM".to_string());
            DotStatus {
                available: true,
                connected: true,
                dot_id: Some(dot.id),
                dot_name: Some(dot.display_name),
                account_email: auth.account_email.clone(),
                transport: "chatgpt-tbo-messaging".to_string(),
                detail: format!("Połączono z ChatGPT Dot ({room_note})."),
            }
        }
        Some(Ok(None)) => DotStatus {
            available: true,
            connected: false,
            dot_id: None,
            dot_name: Some("Dot".to_string()),
            account_email: auth.account_email.clone(),
            transport: "codex-oauth".to_string(),
            detail: "Zalogowano na konto ChatGPT, ale nie znaleziono jeszcze aktywnego bota Dot — otwórz chatgpt.com w Przeglądarce bota, aby go utworzyć.".to_string(),
        },
        Some(Err(err)) => DotStatus {
            available: true,
            connected: false,
            dot_id: None,
            dot_name: Some("Dot".to_string()),
            account_email: auth.account_email.clone(),
            transport: "codex-oauth".to_string(),
            detail: err,
        },
        None => DotStatus {
            available: true,
            connected: false,
            dot_id: None,
            dot_name: Some("Dot".to_string()),
            account_email: auth.account_email.clone(),
            transport: "codex-oauth".to_string(),
            detail: "Konto ChatGPT gotowe — sprawdzanie połączenia z Dot.".to_string(),
        },
    }
}

// ── Live Dot Resolution & API Calls ─────────────────────────────────────────

async fn resolve_target_dot(
    ctx: &CodexAccountContext,
    base_url: &str,
    auth: &mut CodexDotAuth,
    wanted_dot_id: Option<&str>,
) -> Result<Option<DotProfile>, String> {
    if let Some(raw_id) = wanted_dot_id.map(str::trim).filter(|s| !s.is_empty()) {
        let dot_id = validate_dot_segment(raw_id, "bota Dot")?;
        let url = format!("{base_url}/tbo/{dot_id}");
        let (status, body) =
            send_dot_request_with_refresh(ctx, reqwest::Method::GET, &url, auth, None).await?;
        if (200..300).contains(&status) {
            return parse_primary_dot_response(&body);
        }
        if status != 404 {
            return Err(diagnose_dot_http_error(status, &body));
        }
    }

    // 1. Codex 0.177.1 primary Dot endpoint: GET {base}/tbo/primary
    let primary_url = format!("{base_url}/tbo/primary");
    let (p_status, p_body) =
        send_dot_request_with_refresh(ctx, reqwest::Method::GET, &primary_url, auth, None).await?;
    if (200..300).contains(&p_status) {
        if let Ok(Some(dot)) = parse_primary_dot_response(&p_body) {
            return Ok(Some(dot));
        }
    } else if !matches!(p_status, 404 | 405) {
        return Err(diagnose_dot_http_error(p_status, &p_body));
    }

    // 2. Fallback to Codex 0.177.1 catalog endpoint: GET {base}/tbo?limit=25&include_room_preview=false
    let catalog_url = format!("{base_url}/tbo?limit=25&include_room_preview=false");
    let (c_status, c_body) =
        send_dot_request_with_refresh(ctx, reqwest::Method::GET, &catalog_url, auth, None).await?;
    if (200..300).contains(&c_status) {
        let entries = parse_catalog_dots_response(&c_body)?;
        return Ok(pick_best_dot(&entries, wanted_dot_id));
    }
    if c_status == 404 {
        return Ok(None);
    }
    Err(diagnose_dot_http_error(c_status, &c_body))
}

async fn resolve_dot_room_id(
    ctx: &CodexAccountContext,
    base_url: &str,
    auth: &mut CodexDotAuth,
    dot: &DotProfile,
) -> Result<String, String> {
    if let Some(room_id) = dot.messaging_room_id.as_deref() {
        return Ok(validate_dot_segment(room_id, "pokoju Dot")?.to_string());
    }
    let dot_id = validate_dot_segment(&dot.id, "bota Dot")?;
    let dm_url = format!("{base_url}/messaging/dots/{dot_id}/dm");
    let (status, body) = send_dot_request_with_refresh(
        ctx,
        reqwest::Method::POST,
        &dm_url,
        auth,
        Some(&json!({})),
    )
    .await?;
    if !(200..300).contains(&status) {
        return Err(diagnose_dot_http_error(status, &body));
    }
    let room_id = parse_viewer_room_id(&body)?;
    Ok(validate_dot_segment(&room_id, "pokoju Dot")?.to_string())
}

async fn fetch_room_messages(
    ctx: &CodexAccountContext,
    base_url: &str,
    auth: &mut CodexDotAuth,
    room_id: &str,
    dot: &DotProfile,
    limit: u32,
) -> Result<Vec<DotMessage>, String> {
    let clean_room = validate_dot_segment(room_id, "pokoju Dot")?;
    let clamped = limit.clamp(1, MAX_HISTORY_LIMIT);
    let url = format!("{base_url}/messaging/rooms/{clean_room}/messages?limit={clamped}");
    let (status, body) =
        send_dot_request_with_refresh(ctx, reqwest::Method::GET, &url, auth, None).await?;
    if !(200..300).contains(&status) {
        return Err(diagnose_dot_http_error(status, &body));
    }
    parse_room_messages_page(
        &body,
        dot.service_account_account_user_id.as_deref(),
        auth.account_user_id.as_deref(),
    )
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn chatgpt_dot_status(lock: State<'_, crate::lock::Lock>) -> Result<DotStatus, String> {
    lock.require_unlocked()?;
    let ctx = best_codex_account_context();
    let mut auth = match load_fresh_codex_auth(&ctx).await {
        Ok(a) => a,
        Err(err) => return Ok(resolve_status_from_probe(Err(&err), None)),
    };

    let config_toml = fs::read_to_string(ctx.codex_home.join("config.toml")).ok();
    let base_url = resolve_chatgpt_base_url(config_toml.as_deref(), auth.is_fedramp);
    let probe = resolve_target_dot(&ctx, &base_url, &mut auth, None).await;
    Ok(resolve_status_from_probe(Ok(&auth), Some(probe)))
}

#[tauri::command]
pub async fn chatgpt_dot_history(
    lock: State<'_, crate::lock::Lock>,
    dot_id: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<DotMessage>, String> {
    lock.require_unlocked()?;
    let ctx = best_codex_account_context();
    let mut auth = load_fresh_codex_auth(&ctx).await?;
    let config_toml = fs::read_to_string(ctx.codex_home.join("config.toml")).ok();
    let base_url = resolve_chatgpt_base_url(config_toml.as_deref(), auth.is_fedramp);

    let dot = resolve_target_dot(&ctx, &base_url, &mut auth, dot_id.as_deref())
        .await?
        .ok_or_else(|| {
            "Twoje konto ChatGPT nie ma jeszcze aktywnego bota Dot — otwórz chatgpt.com w Przeglądarce bota, aby go włączyć."
                .to_string()
        })?;
    let room_id = resolve_dot_room_id(&ctx, &base_url, &mut auth, &dot).await?;
    fetch_room_messages(
        &ctx,
        &base_url,
        &mut auth,
        &room_id,
        &dot,
        limit.unwrap_or(DEFAULT_HISTORY_LIMIT),
    )
    .await
}

#[tauri::command]
pub async fn chatgpt_dot_send(
    lock: State<'_, crate::lock::Lock>,
    text: String,
    dot_id: Option<String>,
) -> Result<DotSendResult, String> {
    lock.require_unlocked()?;
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("Wpisz treść wiadomości dla ChatGPT Dot.".into());
    }

    let ctx = best_codex_account_context();
    let mut auth = load_fresh_codex_auth(&ctx).await?;
    let config_toml = fs::read_to_string(ctx.codex_home.join("config.toml")).ok();
    let base_url = resolve_chatgpt_base_url(config_toml.as_deref(), auth.is_fedramp);

    let dot = resolve_target_dot(&ctx, &base_url, &mut auth, dot_id.as_deref())
        .await?
        .ok_or_else(|| {
            "Twoje konto ChatGPT nie ma jeszcze aktywnego bota Dot — otwórz chatgpt.com w Przeglądarce bota, aby go włączyć."
                .to_string()
        })?;
    let room_id = resolve_dot_room_id(&ctx, &base_url, &mut auth, &dot).await?;

    // Snapshot existing message IDs so we can accurately detect a genuinely new Dot reply.
    let before_messages = fetch_room_messages(&ctx, &base_url, &mut auth, &room_id, &dot, 30)
        .await
        .unwrap_or_default();
    let known_ids: std::collections::HashSet<String> =
        before_messages.iter().map(|m| m.id.clone()).collect();

    let request_id = uuid_v4();
    let idempotency_token = uuid_v4();
    let payload = json!({
        "content": {
            "text": clean_text,
            "attachments": []
        },
        "request_id": request_id,
        "idempotency_token": idempotency_token,
    });

    let send_url = format!("{base_url}/messaging/rooms/{room_id}/messages");
    let now_ms = unix_now_ms();
    let (status, body) = send_dot_request_with_refresh(
        &ctx,
        reqwest::Method::POST,
        &send_url,
        &mut auth,
        Some(&payload),
    )
    .await?;
    if !(200..300).contains(&status) {
        return Err(diagnose_dot_http_error(status, &body));
    }

    let sent = parse_send_ack(
        &body,
        clean_text,
        &request_id,
        now_ms,
        dot.service_account_account_user_id.as_deref(),
        auth.account_user_id.as_deref(),
    )?;

    // Poll the real Dot room for the asynchronous Dot reply (up to REPLY_WAIT_TIMEOUT).
    // Never fabricate a reply if Dot is still working — return `reply: None` and let UI keep syncing.
    let deadline = Instant::now() + REPLY_WAIT_TIMEOUT;
    let mut latest_messages = before_messages;
    if !latest_messages.iter().any(|m| m.id == sent.id) {
        latest_messages.push(sent.clone());
    }
    let mut reply: Option<DotMessage> = None;

    while Instant::now() < deadline {
        tokio::time::sleep(REPLY_POLL_INTERVAL).await;
        if let Ok(msgs) = fetch_room_messages(&ctx, &base_url, &mut auth, &room_id, &dot, 50).await
        {
            if let Some(found) = find_dot_reply_after(&msgs, &sent, &known_ids) {
                reply = Some(found);
                latest_messages = msgs;
                break;
            }
            if !msgs.is_empty() {
                latest_messages = msgs;
            }
        }
    }

    Ok(DotSendResult {
        sent,
        reply,
        messages: latest_messages,
        dot_id: dot.id,
        room_id,
    })
}

// ── Unit Tests ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn make_jwt(payload: Value) -> String {
        let header = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"alg":"RS256","typ":"JWT"}"#);
        let body =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.to_string());
        format!("{header}.{body}.sig")
    }

    #[test]
    fn parses_codex_auth_json_with_jwt_claims_and_rejects_api_key_mode() {
        let access = make_jwt(json!({
            "exp": 1999999999u64,
            "https://api.openai.com/auth": {
                "chatgpt_account_id": "acct-jwt-1",
                "chatgpt_user_id": "user-42",
                "chatgpt_plan_type": "plus"
            },
            "https://api.openai.com/profile": {
                "email": "kamil@example.com"
            }
        }));
        let raw = json!({
            "auth_mode": "chatgpt",
            "tokens": {
                "access_token": access
            }
        })
        .to_string();

        let parsed = parse_codex_auth_json(&raw).expect("valid chatgpt auth");
        assert_eq!(parsed.account_id.as_deref(), Some("acct-jwt-1"));
        assert_eq!(parsed.account_user_id.as_deref(), Some("user-42"));
        assert_eq!(parsed.account_email.as_deref(), Some("kamil@example.com"));
        assert_eq!(parsed.exp_secs, Some(1999999999));
        assert!(!parsed.is_fedramp);

        let api_key_only = json!({
            "auth_mode": "api_key",
            "OPENAI_API_KEY": "sk-test-123"
        })
        .to_string();
        let err = parse_codex_auth_json(&api_key_only).unwrap_err();
        assert!(err.contains("codex login"), "unexpected err: {err}");
    }

    #[test]
    fn resolves_chatgpt_base_url_for_default_custom_and_fedramp() {
        assert_eq!(
            resolve_chatgpt_base_url(None, false),
            "https://chatgpt.com/backend-api"
        );
        assert_eq!(
            resolve_chatgpt_base_url(None, true),
            "https://gov.chatgpt.com/backend-api"
        );
        assert_eq!(
            resolve_chatgpt_base_url(
                Some("chatgpt_base_url = \"https://chatgpt.com/backend-api/\""),
                false
            ),
            "https://chatgpt.com/backend-api"
        );
    }

    #[test]
    fn parses_primary_and_catalog_dot_responses_and_picks_primary() {
        let primary_body = json!({
            "profile": {
                "id": "dot_primary_1",
                "display_name": "Dot",
                "messaging_room_id": "room_abc",
                "service_account_account_user_id": "svc_dot_1",
                "is_primary": true,
                "is_paused": false,
                "status": "active"
            }
        })
        .to_string();
        let primary = parse_primary_dot_response(&primary_body)
            .unwrap()
            .expect("primary profile");
        assert_eq!(primary.id, "dot_primary_1");
        assert_eq!(primary.display_name, "Dot");
        assert_eq!(primary.messaging_room_id.as_deref(), Some("room_abc"));
        assert_eq!(
            primary.service_account_account_user_id.as_deref(),
            Some("svc_dot_1")
        );

        let catalog_body = json!({
            "items": [
                {
                    "id": "dot_secondary",
                    "display_name": "Helper",
                    "is_primary": false,
                    "is_paused": false
                },
                {
                    "id": "dot_main",
                    "display_name": "My Dot",
                    "messaging_room_id": "room_main",
                    "is_primary": true,
                    "is_paused": false
                }
            ],
            "cursor": null
        })
        .to_string();
        let entries = parse_catalog_dots_response(&catalog_body).unwrap();
        assert_eq!(entries.len(), 2);
        let picked = pick_best_dot(&entries, None).unwrap();
        assert_eq!(picked.id, "dot_main");
        let explicit = pick_best_dot(&entries, Some("dot_secondary")).unwrap();
        assert_eq!(explicit.id, "dot_secondary");
    }

    #[test]
    fn normalizes_room_messages_roles_timestamps_and_filters_deleted() {
        let page = json!({
            "items": [
                {
                    "id": "m2",
                    "account_user_id": "svc_dot_1",
                    "content": { "text": "Cześć! W czym mogę pomóc?", "attachments": [] },
                    "created_at": "2026-12-21T20:01:05Z",
                    "deleted_at": null
                },
                {
                    "id": "m1",
                    "account_user_id": "user_me",
                    "request_id": "req-1",
                    "content": { "text": "Hej Dot!", "attachments": [] },
                    "created_at": "2026-12-21T20:01:00Z",
                    "deleted_at": null
                },
                {
                    "id": "m_del",
                    "account_user_id": "user_me",
                    "content": { "text": "Usunięta", "attachments": [] },
                    "created_at": "2026-12-21T20:01:02Z",
                    "deleted_at": "2026-12-21T20:01:03Z"
                }
            ],
            "prev_cursor": null,
            "next_cursor": null
        })
        .to_string();

        let msgs = parse_room_messages_page(&page, Some("svc_dot_1"), Some("user_me")).unwrap();
        assert_eq!(msgs.len(), 2);
        // Sorted chronologically ascending
        assert_eq!(msgs[0].id, "m1");
        assert_eq!(msgs[0].role, "user");
        assert_eq!(msgs[0].text, "Hej Dot!");
        assert_eq!(msgs[1].id, "m2");
        assert_eq!(msgs[1].role, "assistant");
        assert_eq!(msgs[1].text, "Cześć! W czym mogę pomóc?");
        assert!(msgs[1].created_at_ms > msgs[0].created_at_ms);
    }

    #[test]
    fn parses_send_ack_and_detects_only_new_assistant_reply() {
        let ack_body = json!({
            "message_id": "m_sent_10"
        })
        .to_string();
        let sent = parse_send_ack(
            &ack_body,
            "Sprawdź pogodę",
            "req-10",
            1_766_347_260_000,
            Some("svc_dot_1"),
            Some("user_me"),
        )
        .unwrap();
        assert_eq!(sent.id, "m_sent_10");
        assert_eq!(sent.role, "user");
        assert_eq!(sent.text, "Sprawdź pogodę");

        let prior = DotMessage {
            id: "m_old_reply".into(),
            role: "assistant".into(),
            text: "Stara odpowiedź".into(),
            created_at_ms: 1_766_347_200_000,
        };
        let mut known = HashSet::new();
        known.insert(prior.id.clone());

        // Before Dot replies, old assistant message must NOT be treated as the new reply.
        assert_eq!(find_dot_reply_after(&[prior.clone(), sent.clone()], &sent, &known), None);

        // Once Dot replies after `sent`, it is returned cleanly.
        let fresh_reply = DotMessage {
            id: "m_new_reply".into(),
            role: "assistant".into(),
            text: "W Warszawie 4°C i bezchmurnie.".into(),
            created_at_ms: 1_766_347_263_000,
        };
        let found = find_dot_reply_after(&[prior, sent.clone(), fresh_reply.clone()], &sent, &known);
        assert_eq!(found, Some(fresh_reply));
    }

    #[test]
    fn resolves_status_variants_and_validates_room_segments() {
        let no_login = resolve_status_from_probe(Err("brak logowania"), None);
        assert!(!no_login.available);
        assert!(!no_login.connected);
        assert_eq!(no_login.transport, "none");

        let auth = CodexDotAuth {
            access_token: "tok".into(),
            account_id: Some("acct".into()),
            account_user_id: Some("usr".into()),
            account_email: Some("kamil@example.com".into()),
            exp_secs: None,
            is_fedramp: false,
        };
        let dot = DotProfile {
            id: "dot_1".into(),
            display_name: "Dot".into(),
            messaging_room_id: Some("room_1".into()),
            service_account_account_user_id: Some("svc_1".into()),
            is_primary: true,
            is_paused: false,
            status: Some("active".into()),
        };
        let connected = resolve_status_from_probe(Ok(&auth), Some(Ok(Some(dot))));
        assert!(connected.available);
        assert!(connected.connected);
        assert_eq!(connected.dot_id.as_deref(), Some("dot_1"));
        assert_eq!(connected.dot_name.as_deref(), Some("Dot"));
        assert_eq!(connected.account_email.as_deref(), Some("kamil@example.com"));
        assert_eq!(connected.transport, "chatgpt-tbo-messaging");

        let not_activated = resolve_status_from_probe(Ok(&auth), Some(Ok(None)));
        assert!(not_activated.available);
        assert!(!not_activated.connected);
        assert_eq!(not_activated.transport, "codex-oauth");

        assert!(validate_dot_segment("room_abc-123", "pokoju").is_ok());
        assert!(validate_dot_segment("../evil", "pokoju").is_err());
        assert!(validate_dot_segment("room/123", "pokoju").is_err());
        assert!(validate_dot_segment("", "pokoju").is_err());

        assert!(diagnose_dot_http_error(401, "").contains("codex login"));
        assert!(diagnose_dot_http_error(404, "").contains("chatgpt.com"));
        assert!(diagnose_dot_http_error(403, "Cloudflare challenge").contains("Cloudflare"));
    }
}
