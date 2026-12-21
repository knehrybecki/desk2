//! Embedded CDP page controller for Desk's built-in agent browser.
//!
//! Strictly communicates only with loopback `127.0.0.1:<port>` owned by Desk's
//! managed Chromium/Chrome/Brave instance. The webview never passes raw
//! WebSocket URLs or filesystem paths — only tab IDs resolved from `/json/list`.

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::Read;
use std::time::Duration;
use tokio_websockets::{ClientBuilder, Message};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmbedSessionSummary {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub browser_name: String,
    pub running: bool,
    pub port: u16,
    pub tab_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmbedBrowserState {
    pub running: bool,
    pub port: u16,
    pub browser_name: Option<String>,
    pub profile_name: String,
    pub window_mode: &'static str,
    pub mcp_ready: bool,
    pub issue: Option<String>,
    pub active_profile_id: Option<String>,
    pub sessions: Vec<EmbedSessionSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmbedTab {
    pub id: String,
    pub title: String,
    pub url: String,
    pub favicon_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmbedFrame {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub title: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum EmbedInputEvent {
    Click {
        x: f64,
        y: f64,
        #[serde(default)]
        button: Option<String>,
        #[serde(default, rename = "clickCount")]
        click_count: Option<u32>,
    },
    Wheel {
        x: f64,
        y: f64,
        #[serde(rename = "deltaX")]
        delta_x: f64,
        #[serde(rename = "deltaY")]
        delta_y: f64,
    },
    Text {
        text: String,
    },
    Key {
        key: String,
        #[serde(default)]
        code: String,
        #[serde(default, rename = "keyCode")]
        key_code: Option<i64>,
        #[serde(default)]
        modifiers: Option<u32>,
    },
}

fn http_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_millis(2000))
        .build()
}

pub(crate) fn validate_tab_id(tab_id: &str) -> Result<(), String> {
    if tab_id.is_empty()
        || tab_id.len() > 128
        || !tab_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid tab id.".into());
    }
    Ok(())
}

pub(crate) fn validate_page_ws(port: u16, ws_url: &str) -> Result<(), String> {
    let prefix = format!("ws://127.0.0.1:{port}/devtools/page/");
    let Some(suffix) = ws_url.strip_prefix(&prefix) else {
        return Err("Refusing non-loopback or non-page DevTools target.".into());
    };
    validate_tab_id(suffix)
}

fn percent_encode_query(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        let safe = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Normalize user-entered address bar text into a safe navigation URL.
/// Rejects dangerous schemes (`file:`, `javascript:`, `data:`, `chrome:`).
pub(crate) fn normalize_nav_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return Ok("about:blank".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Ok(trimmed.to_string());
    }
    if let Some((scheme, _)) = lower.split_once(':') {
        let is_port = scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
            && trimmed
                .split_once(':')
                .and_then(|(_, rest)| rest.split('/').next())
                .is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
        if !is_port {
            return Err(tr!(
                format!("Niedozwolony schemat adresu: {scheme}:"),
                format!("Unsupported URL scheme: {scheme}:")
            ));
        }
    }
    if lower == "localhost"
        || lower.starts_with("localhost:")
        || lower.starts_with("localhost/")
        || lower.starts_with("127.0.0.1")
        || lower.starts_with("0.0.0.0")
    {
        return Ok(format!("http://{trimmed}"));
    }
    let has_space = trimmed.chars().any(char::is_whitespace);
    if !has_space && (trimmed.contains('.') || trimmed.contains(':')) {
        return Ok(format!("https://{trimmed}"));
    }
    Ok(format!(
        "https://www.google.com/search?q={}",
        percent_encode_query(trimmed)
    ))
}

fn parse_tab_entry(port: u16, entry: &Value) -> Option<(EmbedTab, String)> {
    if entry.get("type").and_then(Value::as_str) != Some("page") {
        return None;
    }
    let id = entry.get("id").and_then(Value::as_str)?.to_string();
    let ws = entry
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)?
        .to_string();
    validate_tab_id(&id).ok()?;
    validate_page_ws(port, &ws).ok()?;
    let title = entry
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let url = entry
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("about:blank")
        .to_string();
    let favicon_url = entry
        .get("faviconUrl")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .map(str::to_string);
    Some((
        EmbedTab {
            id,
            title,
            url,
            favicon_url,
        },
        ws,
    ))
}

pub(crate) fn list_tabs_with_ws(port: u16) -> Result<Vec<(EmbedTab, String)>, String> {
    let url = format!("http://127.0.0.1:{port}/json/list");
    let resp = http_agent().get(&url).call().map_err(|e| {
        tr!(
            format!("Nie można pobrać kart przeglądarki (port {port}). {e}"),
            format!("Cannot list browser tabs (port {port}). {e}")
        )
    })?;
    let json: Value = serde_json::from_reader(resp.into_reader().take(2 * 1024 * 1024))
        .map_err(|e| e.to_string())?;
    let arr = json.as_array().ok_or("unexpected /json/list response")?;
    Ok(arr
        .iter()
        .filter_map(|item| parse_tab_entry(port, item))
        .collect())
}

pub(crate) fn list_tabs(port: u16) -> Result<Vec<EmbedTab>, String> {
    Ok(list_tabs_with_ws(port)?
        .into_iter()
        .map(|(tab, _)| tab)
        .collect())
}

/// Fast best-effort page tab count for session switcher badges (short timeout).
pub(crate) fn quick_tab_count(port: u16) -> usize {
    if port == 0 {
        return 0;
    }
    let url = format!("http://127.0.0.1:{port}/json/list");
    let agent = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_millis(350))
        .build();
    let Ok(resp) = agent.get(&url).call() else {
        return 0;
    };
    let Ok(json) = serde_json::from_reader::<_, Value>(resp.into_reader().take(512 * 1024)) else {
        return 0;
    };
    json.as_array()
        .map(|arr| arr.iter().filter_map(|item| parse_tab_entry(port, item)).count())
        .unwrap_or(0)
}

pub(crate) fn resolve_tab_ws(port: u16, tab_id: &str) -> Result<(EmbedTab, String), String> {
    validate_tab_id(tab_id)?;
    list_tabs_with_ws(port)?
        .into_iter()
        .find(|(tab, _)| tab.id == tab_id)
        .ok_or_else(|| {
            tr!(
                "Wybrana karta nie istnieje lub została zamknięta.",
                "The selected tab no longer exists."
            )
            .to_string()
        })
}

pub(crate) fn new_tab(port: u16, url: Option<&str>) -> Result<EmbedTab, String> {
    let target = match url {
        Some(u) if !u.trim().is_empty() => normalize_nav_url(u)?,
        _ => "about:blank".to_string(),
    };
    let endpoint = if target == "about:blank" {
        format!("http://127.0.0.1:{port}/json/new")
    } else {
        format!(
            "http://127.0.0.1:{port}/json/new?{}",
            percent_encode_query(&target)
        )
    };
    let agent = http_agent();
    let resp = match agent.put(&endpoint).call() {
        Ok(r) => r,
        Err(ureq::Error::Status(405, _)) => agent.get(&endpoint).call().map_err(|e| e.to_string())?,
        Err(e) => return Err(e.to_string()),
    };
    let val: Value =
        serde_json::from_reader(resp.into_reader().take(65_536)).map_err(|e| e.to_string())?;
    let (tab, _) = parse_tab_entry(port, &val).ok_or_else(|| {
        tr!(
            "Przeglądarka nie zwróciła poprawnej nowej karty.",
            "Browser did not return a valid new tab."
        )
        .to_string()
    })?;
    Ok(tab)
}

pub(crate) fn close_tab(port: u16, tab_id: &str) -> Result<(), String> {
    validate_tab_id(tab_id)?;
    let endpoint = format!("http://127.0.0.1:{port}/json/close/{tab_id}");
    http_agent()
        .get(&endpoint)
        .call()
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn activate_tab(port: u16, tab_id: &str) -> Result<(), String> {
    validate_tab_id(tab_id)?;
    let endpoint = format!("http://127.0.0.1:{port}/json/activate/{tab_id}");
    http_agent()
        .get(&endpoint)
        .call()
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) async fn cdp_call_batch(
    port: u16,
    ws_url: &str,
    commands: Vec<(&str, Value)>,
) -> Result<Vec<Value>, String> {
    validate_page_ws(port, ws_url)?;
    tokio::time::timeout(Duration::from_secs(5), async {
        let builder = ClientBuilder::new()
            .uri(ws_url)
            .map_err(|e| e.to_string())?;
        let (mut socket, _) = builder.connect().await.map_err(|e| e.to_string())?;
        let mut results = Vec::with_capacity(commands.len());

        for (idx, (method, params)) in commands.into_iter().enumerate() {
            let id = (idx as u64) + 1;
            let payload = json!({
                "id": id,
                "method": method,
                "params": params,
            });
            socket
                .send(Message::text(payload.to_string()))
                .await
                .map_err(|e| e.to_string())?;

            let reply = loop {
                let Some(frame) = socket.next().await else {
                    return Err("DevTools socket closed before response.".into());
                };
                let msg = frame.map_err(|e| e.to_string())?;
                let Some(text) = msg.as_text() else {
                    continue;
                };
                let parsed: Value = match serde_json::from_str(text) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                if parsed.get("id").and_then(Value::as_u64) == Some(id) {
                    if let Some(err) = parsed.get("error") {
                        let emsg = err
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("CDP error");
                        return Err(emsg.to_string());
                    }
                    break parsed.get("result").cloned().unwrap_or(Value::Null);
                }
            };
            results.push(reply);
        }
        let _ = socket.close().await;
        Ok(results)
    })
    .await
    .map_err(|_| {
        tr!(
            "Przekroczono czas odpowiedzi karty przeglądarki.",
            "Browser tab timed out."
        )
        .to_string()
    })?
}

pub(crate) async fn navigate_tab(port: u16, tab_id: &str, raw_url: &str) -> Result<String, String> {
    let url = normalize_nav_url(raw_url)?;
    let (_, ws) = resolve_tab_ws(port, tab_id)?;
    cdp_call_batch(port, &ws, vec![("Page.navigate", json!({ "url": url }))]).await?;
    Ok(url)
}

pub(crate) async fn history_tab(port: u16, tab_id: &str, direction: &str) -> Result<(), String> {
    let (_, ws) = resolve_tab_ws(port, tab_id)?;
    match direction {
        "reload" => {
            cdp_call_batch(port, &ws, vec![("Page.reload", json!({}))]).await?;
            Ok(())
        }
        "back" | "forward" => {
            let res = cdp_call_batch(port, &ws, vec![("Page.getNavigationHistory", json!({}))])
                .await?;
            let hist = res.first().ok_or("missing history")?;
            let current = hist
                .get("currentIndex")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let entries = hist
                .get("entries")
                .and_then(Value::as_array)
                .ok_or("missing entries")?;
            let next_idx = if direction == "back" {
                current - 1
            } else {
                current + 1
            };
            if next_idx < 0 || (next_idx as usize) >= entries.len() {
                return Ok(());
            }
            if let Some(entry_id) = entries[next_idx as usize].get("id").and_then(Value::as_i64) {
                cdp_call_batch(
                    port,
                    &ws,
                    vec![(
                        "Page.navigateToHistoryEntry",
                        json!({ "entryId": entry_id }),
                    )],
                )
                .await?;
            }
            Ok(())
        }
        _ => Err("Unknown navigation direction.".into()),
    }
}

pub(crate) async fn capture_frame(
    port: u16,
    tab_id: &str,
    width: u32,
    height: u32,
    quality: u8,
    apply_viewport: bool,
) -> Result<EmbedFrame, String> {
    let (tab, ws) = resolve_tab_ws(port, tab_id)?;
    let w = width.clamp(360, 2560);
    let h = height.clamp(240, 1600);
    let q = quality.clamp(30, 92);

    let mut batch: Vec<(&str, Value)> = Vec::with_capacity(2);
    if apply_viewport {
        batch.push((
            "Emulation.setDeviceMetricsOverride",
            json!({
                "width": w,
                "height": h,
                "deviceScaleFactor": 1,
                "mobile": false,
            }),
        ));
    }
    batch.push((
        "Page.captureScreenshot",
        json!({
            "format": "jpeg",
            "quality": q,
            "fromSurface": true,
        }),
    ));
    let replies = cdp_call_batch(port, &ws, batch).await?;
    let shot = replies.last().ok_or("missing screenshot")?;
    let data = shot
        .get("data")
        .and_then(Value::as_str)
        .ok_or("screenshot missing base64 data")?;
    Ok(EmbedFrame {
        data_url: format!("data:image/jpeg;base64,{data}"),
        width: w,
        height: h,
        title: (!tab.title.is_empty()).then_some(tab.title),
        url: Some(tab.url),
    })
}

pub(crate) async fn dispatch_input(
    port: u16,
    tab_id: &str,
    event: EmbedInputEvent,
) -> Result<(), String> {
    let (_, ws) = resolve_tab_ws(port, tab_id)?;
    let commands: Vec<(&str, Value)> = match event {
        EmbedInputEvent::Click {
            x,
            y,
            button,
            click_count,
        } => {
            let btn = match button.as_deref() {
                Some("right") => "right",
                Some("middle") => "middle",
                _ => "left",
            };
            let count = click_count.unwrap_or(1).clamp(1, 3);
            vec![
                (
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mouseMoved", "x": x, "y": y }),
                ),
                (
                    "Input.dispatchMouseEvent",
                    json!({
                        "type": "mousePressed",
                        "x": x,
                        "y": y,
                        "button": btn,
                        "clickCount": count,
                    }),
                ),
                (
                    "Input.dispatchMouseEvent",
                    json!({
                        "type": "mouseReleased",
                        "x": x,
                        "y": y,
                        "button": btn,
                        "clickCount": count,
                    }),
                ),
            ]
        }
        EmbedInputEvent::Wheel {
            x,
            y,
            delta_x,
            delta_y,
        } => vec![(
            "Input.dispatchMouseEvent",
            json!({
                "type": "mouseWheel",
                "x": x,
                "y": y,
                "deltaX": delta_x,
                "deltaY": delta_y,
            }),
        )],
        EmbedInputEvent::Text { text } => {
            if text.is_empty() {
                return Ok(());
            }
            vec![("Input.insertText", json!({ "text": text }))]
        }
        EmbedInputEvent::Key {
            key,
            code,
            key_code,
            modifiers,
        } => {
            let mods = modifiers.unwrap_or(0);
            let mut down = json!({
                "type": "rawKeyDown",
                "key": key,
                "code": code,
                "modifiers": mods,
            });
            let mut up = json!({
                "type": "keyUp",
                "key": key,
                "code": code,
                "modifiers": mods,
            });
            if let Some(kc) = key_code {
                down["windowsVirtualKeyCode"] = json!(kc);
                down["nativeVirtualKeyCode"] = json!(kc);
                up["windowsVirtualKeyCode"] = json!(kc);
                up["nativeVirtualKeyCode"] = json!(kc);
            }
            let mut batch = vec![("Input.dispatchKeyEvent", down)];
            if key == "Enter" {
                batch.push((
                    "Input.dispatchKeyEvent",
                    json!({
                        "type": "char",
                        "text": "\r",
                        "unmodifiedText": "\r",
                        "key": "Enter",
                        "code": "Enter",
                        "windowsVirtualKeyCode": 13,
                        "modifiers": mods,
                    }),
                ));
            }
            batch.push(("Input.dispatchKeyEvent", up));
            batch
        }
    };
    cdp_call_batch(port, &ws, commands).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_restricts_navigation_urls() {
        assert_eq!(normalize_nav_url("").unwrap(), "about:blank");
        assert_eq!(normalize_nav_url("about:blank").unwrap(), "about:blank");
        assert_eq!(
            normalize_nav_url("localhost:3000").unwrap(),
            "http://localhost:3000"
        );
        assert_eq!(
            normalize_nav_url("127.0.0.1:5173/app").unwrap(),
            "http://127.0.0.1:5173/app"
        );
        assert_eq!(
            normalize_nav_url("github.com/openai").unwrap(),
            "https://github.com/openai"
        );
        assert_eq!(
            normalize_nav_url("https://example.com").unwrap(),
            "https://example.com"
        );
        assert!(
            normalize_nav_url("rust tauri cdp")
                .unwrap()
                .starts_with("https://www.google.com/search?q=")
        );
        assert!(normalize_nav_url("file:///etc/passwd").is_err());
        assert!(normalize_nav_url("javascript:alert(1)").is_err());
        assert!(normalize_nav_url("data:text/html,hi").is_err());
        assert!(normalize_nav_url("chrome://settings").is_err());
    }

    #[test]
    fn page_ws_validation_allows_only_loopback_matching_port() {
        assert!(validate_page_ws(9222, "ws://127.0.0.1:9222/devtools/page/ABC123-def").is_ok());
        assert!(validate_page_ws(9222, "ws://127.0.0.1:9333/devtools/page/ABC123").is_err());
        assert!(validate_page_ws(9222, "ws://example.com:9222/devtools/page/ABC123").is_err());
        assert!(validate_page_ws(9222, "ws://127.0.0.1:9222/devtools/browser/ABC123").is_err());
        assert!(validate_page_ws(9222, "ws://127.0.0.1:9222/devtools/page/../etc").is_err());
    }

    #[test]
    fn parses_page_tabs_and_skips_workers() {
        let page = json!({
            "id": "TAB_01",
            "type": "page",
            "title": "Desk 2.0",
            "url": "http://localhost:1420/",
            "faviconUrl": "http://localhost:1420/favicon.ico",
            "webSocketDebuggerUrl": "ws://127.0.0.1:43001/devtools/page/TAB_01"
        });
        let worker = json!({
            "id": "SW_01",
            "type": "service_worker",
            "title": "sw",
            "url": "http://localhost:1420/sw.js",
            "webSocketDebuggerUrl": "ws://127.0.0.1:43001/devtools/page/SW_01"
        });
        let (tab, ws) = parse_tab_entry(43001, &page).unwrap();
        assert_eq!(tab.id, "TAB_01");
        assert_eq!(tab.title, "Desk 2.0");
        assert_eq!(ws, "ws://127.0.0.1:43001/devtools/page/TAB_01");
        assert!(parse_tab_entry(43001, &worker).is_none());
        assert!(parse_tab_entry(9999, &page).is_none());
    }
}
