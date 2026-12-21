//! Live conversation runtime: Local stays on the existing mic/STT/TTS path.
//! Paid engines open their own sockets and fall back to Local without dropping history.

use super::engine::{
    availability_from_keys, claude_tool_result, fallback_after_failure, gemini_setup,
    gemini_tool_response, network_online, openai_session_update, openai_tool_result_event,
    parse_claude_tool_uses, parse_gemini_tool_calls, parse_openai_tool_call,
    round_trip, save_choice, status, CostCounter, EngineChoice, EngineHub, EngineId, EngineStatus,
    FailReason, LiveConversation, VoiceTools,
};
use super::playback::{f32_to_pcm16_le, resample, OutputSource, Playback};
use super::tools::{computer_control_present, DeskVoiceTools};
use base64::Engine as _;
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio_websockets::{ClientBuilder, Message};

const OPENAI_URL: &str = "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1";
const GEMINI_URL: &str = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const CLAUDE_URL: &str = "https://api.anthropic.com/v1/messages";
const CLAUDE_MODEL: &str = "claude-sonnet-5-5";
const CLAUDE_VERSION: &str = "2026-10-21";

pub struct LiveHub {
    running: AtomicBool,
    stop: Mutex<Option<Arc<AtomicBool>>>,
    conversation: Mutex<LiveConversation>,
    claude_history: Mutex<Vec<Value>>,
}

impl Default for LiveHub {
    fn default() -> Self {
        Self {
            running: AtomicBool::new(false),
            stop: Mutex::new(None),
            conversation: Mutex::new(LiveConversation::start(EngineId::Local)),
            claude_history: Mutex::new(Vec::new()),
        }
    }
}

fn emit_live(app: &AppHandle, payload: Value) {
    let _ = app.emit_to("main", "voice://live", payload);
}

fn current_status(app: &AppHandle) -> EngineStatus {
    let hub = app.state::<EngineHub>();
    let choice = *hub.choice.lock().unwrap();
    let cost = hub.cost.lock().unwrap().clone();
    let local_ready = app
        .try_state::<super::model::Model>()
        .map(|m| m.installed())
        .unwrap_or(false);
    status(
        choice,
        hub.keys.as_ref(),
        &cost,
        computer_control_present(),
        network_online(),
        local_ready,
    )
}

fn classify_http(status: u16) -> FailReason {
    match status {
        401 | 403 => FailReason::Auth,
        429 => FailReason::Limit,
        _ => FailReason::Provider,
    }
}

fn add_openai_usage(cost: &mut CostCounter, event: &Value) {
    let usage = event.pointer("/response/usage").or_else(|| event.get("usage"));
    let Some(usage) = usage else { return };
    let audio_in = usage
        .pointer("/input_token_details/audio_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let text_in = usage
        .pointer("/input_token_details/text_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let audio_out = usage
        .pointer("/output_token_details/audio_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let text_out = usage
        .pointer("/output_token_details/text_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if audio_in + audio_out + text_in + text_out > 0 {
        cost.add_openai_realtime(audio_in, audio_out, text_in, text_out);
    }
}

fn add_gemini_usage(cost: &mut CostCounter, event: &Value) {
    let usage = event.get("usageMetadata").or_else(|| event.pointer("/serverContent/usageMetadata"));
    let Some(usage) = usage else { return };
    let prompt = usage.get("promptTokenCount").and_then(Value::as_u64).unwrap_or(0);
    let out = usage
        .get("candidatesTokenCount")
        .or_else(|| usage.get("responseTokenCount"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if prompt + out > 0 {
        cost.add_gemini_live(prompt, out, 0, 0);
    }
}

fn add_claude_usage(cost: &mut CostCounter, response: &Value) {
    let inn = response.pointer("/usage/input_tokens").and_then(Value::as_u64).unwrap_or(0);
    let out = response.pointer("/usage/output_tokens").and_then(Value::as_u64).unwrap_or(0);
    if inn + out > 0 {
        cost.add_claude_cascade(inn, out);
    }
}

fn claude_text(response: &Value) -> String {
    response
        .get("content")
        .and_then(Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}

fn claude_tools_payload(tools: &[super::engine::ToolSpec]) -> Vec<Value> {
    tools
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "input_schema": t.parameters,
            })
        })
        .collect()
}

pub fn run_claude_turn(
    key: &str,
    history: &mut Vec<Value>,
    user_text: &str,
    tools: &dyn VoiceTools,
    cost: &mut CostCounter,
) -> Result<String, FailReason> {
    history.push(json!({ "role": "user", "content": user_text }));
    for _ in 0..8 {
        let body = json!({
            "model": CLAUDE_MODEL,
            "max_tokens": 1024,
            "system": "You are Desk, a voice assistant. Speak briefly. Use Desk tools to inspect projects and sessions, and computer_control when it is listed. Never invent tool results.",
            "tools": claude_tools_payload(&tools.list()),
            "messages": history,
        });
        let response = ureq::post(CLAUDE_URL)
            .set("x-api-key", key)
            .set("anthropic-version", CLAUDE_VERSION)
            .set("content-type", "application/json")
            .send_string(&body.to_string())
            .map_err(|e| match e {
                ureq::Error::Status(code, _) => classify_http(code),
                ureq::Error::Transport(_) => FailReason::Offline,
            })?;
        let raw = response.into_string().map_err(|_| FailReason::Provider)?;
        let value: Value = serde_json::from_str(&raw).map_err(|_| FailReason::Provider)?;
        add_claude_usage(cost, &value);
        let calls = parse_claude_tool_uses(&value);
        history.push(json!({ "role": "assistant", "content": value.get("content").cloned().unwrap_or(json!([])) }));
        if calls.is_empty() {
            return Ok(claude_text(&value));
        }
        let mut results = Vec::new();
        for call in calls {
            let output = round_trip(tools, &call).unwrap_or_else(|e| json!({ "error": e }));
            results.push(claude_tool_result(&call.id, &output));
        }
        history.push(json!({ "role": "user", "content": results }));
    }
    Err(FailReason::Provider)
}

fn start_mic(running: Arc<AtomicBool>, target_rate: u32, tx: mpsc::SyncSender<Vec<u8>>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Reuse the same permission prompt path as local capture by opening the device.
    }
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("Nie znaleziono mikrofonu")?;
    let format = device
        .default_input_config()
        .map_err(|e| format!("Brak konfiguracji mikrofonu: {e}"))?;
    let config = format.config();
    let rate = config.sample_rate;
    let channels = config.channels as usize;
    let (block_tx, block_rx) = mpsc::sync_channel::<Vec<f32>>(12);
    let stream = match format.sample_format() {
        SampleFormat::F32 => input_stream::<f32>(&device, &config, channels, block_tx),
        SampleFormat::I16 => input_stream::<i16>(&device, &config, channels, block_tx),
        SampleFormat::I32 => input_stream::<i32>(&device, &config, channels, block_tx),
        SampleFormat::U16 => input_stream::<u16>(&device, &config, channels, block_tx),
        f => Err(format!("Nieobsługiwany format mikrofonu: {f}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    std::thread::Builder::new()
        .name("voice-live-mic".into())
        .spawn(move || {
            let _stream = stream;
            while running.load(Ordering::Acquire) {
                match block_rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(block) => {
                        let resampled = resample(&block, rate, target_rate);
                        let pcm = f32_to_pcm16_le(&resampled);
                        if tx.try_send(pcm).is_err() {
                            break;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(_) => break,
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn input_stream<T: SizedSample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    tx: mpsc::SyncSender<Vec<f32>>,
) -> Result<cpal::Stream, String>
where
    f32: FromSample<T>,
{
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                let mut mono = Vec::with_capacity(data.len() / channels.max(1));
                for frame in data.chunks_exact(channels.max(1)) {
                    let sample = frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / channels.max(1) as f32;
                    mono.push(sample);
                }
                let _ = tx.try_send(mono);
            },
            |_| {},
            None,
        )
        .map_err(|e| e.to_string())
}

async fn connect_ws(
    url: &str,
    headers: &[(&str, &str)],
) -> Result<
    tokio_websockets::WebSocketStream<tokio_websockets::MaybeTlsStream<tokio::net::TcpStream>>,
    String,
> {
    let mut builder = ClientBuilder::new().uri(url).map_err(|e| e.to_string())?;
    for (name, value) in headers {
        builder = builder
            .add_header(
                name.parse().map_err(|e: http::header::InvalidHeaderName| e.to_string())?,
                value.parse().map_err(|e: http::header::InvalidHeaderValue| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
    }
    let (socket, _) = builder.connect().await.map_err(|e| e.to_string())?;
    Ok(socket)
}

async fn run_openai(
    app: AppHandle,
    key: String,
    stop: Arc<AtomicBool>,
    tools: Arc<DeskVoiceTools>,
) -> Result<(), FailReason> {
    let listed = tools.list();
    let mut socket = connect_ws(
        OPENAI_URL,
        &[("Authorization", &format!("Bearer {key}"))],
    )
    .await
    .map_err(|_| FailReason::Offline)?;
    socket
        .send(Message::text(openai_session_update(&listed).to_string()))
        .await
        .map_err(|_| FailReason::Offline)?;

    let playback = Playback::start(&app, OutputSource::Live, stop.clone()).ok();
    let (pcm_tx, pcm_rx) = mpsc::sync_channel::<Vec<u8>>(24);
    start_mic(stop.clone(), 24_000, pcm_tx).map_err(|_| FailReason::Provider)?;
    let mut handled_calls = std::collections::HashSet::<String>::new();

    while !stop.load(Ordering::Acquire) {
        while let Ok(pcm) = pcm_rx.try_recv() {
            let event = json!({
                "type": "input_audio_buffer.append",
                "audio": base64::engine::general_purpose::STANDARD.encode(pcm),
            });
            if socket.send(Message::text(event.to_string())).await.is_err() {
                return Err(FailReason::Offline);
            }
        }
        let next = tokio::time::timeout(Duration::from_millis(20), socket.next()).await;
        let Ok(Some(msg)) = next else { continue };
        let Ok(msg) = msg else { return Err(FailReason::Offline) };
        let Some(text) = msg.as_text() else { continue };
        let Ok(event) = serde_json::from_str::<Value>(text) else { continue };
        let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "error" {
            let code = event.pointer("/error/code").and_then(Value::as_str).unwrap_or("");
            if code.contains("rate") || code.contains("limit") {
                return Err(FailReason::Limit);
            }
            if code.contains("auth") || code.contains("invalid_api_key") {
                return Err(FailReason::Auth);
            }
            return Err(FailReason::Provider);
        }
        if kind == "response.output_audio.delta" || kind == "response.audio.delta" {
            if let (Some(player), Some(delta)) = (playback.as_ref(), event.get("delta").and_then(Value::as_str))
                && let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(delta)
            {
                player.push_pcm16_le(&bytes, 24_000);
            }
        }
        if kind == "response.output_audio_transcript.delta" || kind == "response.audio_transcript.delta" {
            if let Some(delta) = event.get("delta").and_then(Value::as_str) {
                emit_live(&app, json!({ "kind": "reply", "text": delta, "engine": "openai" }));
            }
        }
        if let Some(call) = parse_openai_tool_call(&event)
            && handled_calls.insert(call.id.clone())
        {
            let output = round_trip(tools.as_ref(), &call).unwrap_or_else(|e| json!({ "error": e }));
            let _ = socket
                .send(Message::text(openai_tool_result_event(&call.id, &output).to_string()))
                .await;
            let _ = socket
                .send(Message::text(json!({"type":"response.create"}).to_string()))
                .await;
        }
        if kind == "response.done" {
            let hub = app.state::<EngineHub>();
            add_openai_usage(&mut hub.cost.lock().unwrap(), &event);
        }
    }
    Ok(())
}

async fn run_gemini(
    app: AppHandle,
    key: String,
    stop: Arc<AtomicBool>,
    tools: Arc<DeskVoiceTools>,
) -> Result<(), FailReason> {
    let listed = tools.list();
    let mut socket = connect_ws(GEMINI_URL, &[("x-goog-api-key", &key)])
        .await
        .map_err(|_| FailReason::Offline)?;
    socket
        .send(Message::text(gemini_setup(&listed).to_string()))
        .await
        .map_err(|_| FailReason::Offline)?;

    let setup_deadline = std::time::Instant::now() + Duration::from_secs(8);
    loop {
        if std::time::Instant::now() > setup_deadline {
            return Err(FailReason::Provider);
        }
        let Some(msg) = socket.next().await else {
            return Err(FailReason::Offline);
        };
        let Ok(msg) = msg else { return Err(FailReason::Offline) };
        let Some(text) = msg.as_text() else { continue };
        let Ok(event) = serde_json::from_str::<Value>(text) else { continue };
        if event.get("setupComplete").is_some() {
            break;
        }
        if event.get("error").is_some() {
            return Err(FailReason::Provider);
        }
    }

    let playback = Playback::start(&app, OutputSource::Live, stop.clone()).ok();
    let (pcm_tx, pcm_rx) = mpsc::sync_channel::<Vec<u8>>(24);
    start_mic(stop.clone(), 16_000, pcm_tx).map_err(|_| FailReason::Provider)?;
    let mut last_keepalive = std::time::Instant::now();

    while !stop.load(Ordering::Acquire) {
        let mut sent = false;
        while let Ok(pcm) = pcm_rx.try_recv() {
            let event = json!({
                "realtimeInput": {
                    "audio": {
                        "mimeType": "audio/pcm;rate=16000",
                        "data": base64::engine::general_purpose::STANDARD.encode(pcm),
                    }
                }
            });
            if socket.send(Message::text(event.to_string())).await.is_err() {
                return Err(FailReason::Offline);
            }
            sent = true;
        }
        if !sent && last_keepalive.elapsed() > Duration::from_secs(20) {
            // Live sockets close after 120 s of client silence; a tiny silent frame keeps the turn open.
            let silence = vec![0u8; 320];
            let event = json!({
                "realtimeInput": {
                    "audio": {
                        "mimeType": "audio/pcm;rate=16000",
                        "data": base64::engine::general_purpose::STANDARD.encode(silence),
                    }
                }
            });
            let _ = socket.send(Message::text(event.to_string())).await;
            last_keepalive = std::time::Instant::now();
        } else if sent {
            last_keepalive = std::time::Instant::now();
        }

        let next = tokio::time::timeout(Duration::from_millis(20), socket.next()).await;
        let Ok(Some(msg)) = next else { continue };
        let Ok(msg) = msg else { return Err(FailReason::Offline) };
        let Some(text) = msg.as_text() else { continue };
        let Ok(event) = serde_json::from_str::<Value>(text) else { continue };
        if event.get("goAway").is_some() {
            return Err(FailReason::Limit);
        }
        {
            let hub = app.state::<EngineHub>();
            add_gemini_usage(&mut hub.cost.lock().unwrap(), &event);
        }
        let calls = parse_gemini_tool_calls(&event);
        if !calls.is_empty() {
            let mut results = Vec::new();
            for call in calls {
                let output = round_trip(tools.as_ref(), &call).unwrap_or_else(|e| json!({ "error": e }));
                results.push((call, output));
            }
            let _ = socket
                .send(Message::text(gemini_tool_response(&results).to_string()))
                .await;
        }
        if let Some(parts) = event.pointer("/serverContent/modelTurn/parts").and_then(Value::as_array) {
            for part in parts {
                if let Some(data) = part.pointer("/inlineData/data").and_then(Value::as_str)
                    && let (Some(player), Ok(bytes)) = (
                        playback.as_ref(),
                        base64::engine::general_purpose::STANDARD.decode(data),
                    )
                {
                    player.push_pcm16_le(&bytes, 24_000);
                }
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    emit_live(&app, json!({ "kind": "reply", "text": text, "engine": "gemini" }));
                }
            }
        }
        if let Some(text) = event
            .pointer("/serverContent/outputTranscription/text")
            .and_then(Value::as_str)
        {
            emit_live(&app, json!({ "kind": "reply", "text": text, "engine": "gemini" }));
        }
    }
    Ok(())
}

fn fail_over_local(app: &AppHandle, reason: FailReason) {
    let hub = app.state::<EngineHub>();
    let live = app.state::<LiveHub>();
    let avail = availability_from_keys(
        hub.keys.as_ref(),
        network_online(),
        true,
        computer_control_present(),
    );
    let mut conv = live.conversation.lock().unwrap();
    let next = fallback_after_failure(conv.engine, reason, &avail);
    conv.fail_over(reason, &avail);
    emit_live(
        app,
        json!({
            "kind": "fallback",
            "engine": next.as_str(),
            "dropped": conv.dropped,
            "history": conv.history,
        }),
    );
}

fn spawn_paid(app: AppHandle, engine: EngineId, key: String, stop: Arc<AtomicBool>) {
    std::thread::Builder::new()
        .name("voice-live".into())
        .spawn(move || {
            let tools = Arc::new(DeskVoiceTools::new(app.clone()));
            let result = tauri::async_runtime::block_on(async {
                match engine {
                    EngineId::Openai => run_openai(app.clone(), key, stop.clone(), tools).await,
                    EngineId::Gemini => run_gemini(app.clone(), key, stop.clone(), tools).await,
                    _ => Ok(()),
                }
            });
            if let Err(reason) = result
                && !stop.load(Ordering::Acquire)
            {
                fail_over_local(&app, reason);
            }
            if let Some(live) = app.try_state::<LiveHub>() {
                live.running.store(false, Ordering::Release);
            }
        })
        .ok();
}

#[tauri::command]
pub fn voice_engine_status(app: AppHandle) -> EngineStatus {
    current_status(&app)
}

#[tauri::command]
pub fn voice_engine_set(app: AppHandle, choice: String) -> Result<EngineStatus, String> {
    let parsed = EngineChoice::parse(&choice).ok_or_else(|| "unknown engine choice".to_string())?;
    let hub = app.state::<EngineHub>();
    *hub.choice.lock().unwrap() = parsed;
    save_choice(&hub.support, parsed)?;
    Ok(current_status(&app))
}

#[tauri::command]
pub fn voice_engine_set_key(app: AppHandle, provider: String, key: String) -> Result<EngineStatus, String> {
    let hub = app.state::<EngineHub>();
    hub.keys.set(&provider, &key)?;
    Ok(current_status(&app))
}

#[tauri::command]
pub fn voice_engine_clear_key(app: AppHandle, provider: String) -> Result<EngineStatus, String> {
    let hub = app.state::<EngineHub>();
    hub.keys.delete(&provider)?;
    Ok(current_status(&app))
}

#[tauri::command]
pub fn voice_live_start(app: AppHandle) -> Result<EngineStatus, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("Desk jest zablokowany".into());
    }
    let st = current_status(&app);
    let live = app.state::<LiveHub>();
    live.running.store(true, Ordering::Release);
    *live.conversation.lock().unwrap() = LiveConversation::start(st.active);
    live.claude_history.lock().unwrap().clear();
    emit_live(
        &app,
        json!({ "kind": "start", "engine": st.active.as_str(), "choice": st.choice.as_str() }),
    );
    if st.active == EngineId::Local {
        return Ok(st);
    }
    let account = st.active.as_str();
    let key = app
        .state::<EngineHub>()
        .keys
        .get(account)
        .ok_or_else(|| "missing voice API key".to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    *live.stop.lock().unwrap() = Some(stop.clone());
    if st.active == EngineId::Claude {
        return Ok(st);
    }
    spawn_paid(app.clone(), st.active, key, stop);
    Ok(st)
}

#[tauri::command]
pub fn voice_live_stop(app: AppHandle) {
    let live = app.state::<LiveHub>();
    live.running.store(false, Ordering::Release);
    if let Some(stop) = live.stop.lock().unwrap().take() {
        stop.store(true, Ordering::Release);
    }
    emit_live(&app, json!({ "kind": "stop" }));
}

#[tauri::command]
pub fn voice_live_text(app: AppHandle, text: String) -> Result<String, String> {
    let live = app.state::<LiveHub>();
    if !live.running.load(Ordering::Acquire) {
        return Err("live conversation is not running".into());
    }
    let engine = live.conversation.lock().unwrap().engine;
    live.conversation.lock().unwrap().say(&text);
    if engine != EngineId::Claude {
        return Ok(String::new());
    }
    let key = app
        .state::<EngineHub>()
        .keys
        .get("claude")
        .ok_or_else(|| "missing voice API key".to_string())?;
    let tools = DeskVoiceTools::new(app.clone());
    let mut history = live.claude_history.lock().unwrap().clone();
    let mut cost = CostCounter::default();
    match run_claude_turn(&key, &mut history, &text, &tools, &mut cost) {
        Ok(reply) => {
            *live.claude_history.lock().unwrap() = history;
            {
                let hub = app.state::<EngineHub>();
                let mut total = hub.cost.lock().unwrap();
                total.usd += cost.usd;
                total.engine = Some(EngineId::Claude);
            }
            live.conversation.lock().unwrap().say(&reply);
            if let Some(tts) = app.try_state::<super::tts::Tts>() {
                let _ = tts.speak(&app, reply.clone());
            }
            emit_live(&app, json!({ "kind": "reply", "text": reply, "engine": "claude" }));
            Ok(reply)
        }
        Err(reason) => {
            fail_over_local(&app, reason);
            live.running.store(false, Ordering::Release);
            Err("paid engine failed; continuing locally".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::engine::FakeTools;

    #[test]
    fn claude_turn_runs_tools_with_a_fake_http_shape() {
        // Parser + round trip stay local; the HTTP client is not opened here.
        let tools = FakeTools::default();
        let response = json!({
            "content": [{
                "type": "tool_use",
                "id": "toolu_live",
                "name": "list_projects",
                "input": {}
            }],
            "usage": { "input_tokens": 10, "output_tokens": 4 }
        });
        let calls = parse_claude_tool_uses(&response);
        assert_eq!(calls.len(), 1);
        let output = round_trip(&tools, &calls[0]).unwrap();
        let result = claude_tool_result(&calls[0].id, &output);
        assert_eq!(result["tool_use_id"], "toolu_live");
        let mut cost = CostCounter::default();
        add_claude_usage(&mut cost, &response);
        assert!(cost.usd > 0.0);
    }
}
