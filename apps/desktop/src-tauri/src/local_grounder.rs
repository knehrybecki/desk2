//! Built-in Desk Local AI Server (`llama-server` + `Qwen3-VL-2B-Instruct` GGUF).
//!
//! Zero Ollama or LM Studio required: Desk downloads `llama-server` (~17 MB) and
//! `Qwen3-VL-2B-Instruct` Q4_K_M + mmproj (~1.45 GB total) into `<support>/local-llm/`,
//! spawns its own loopback-only OpenAI-compatible server on `127.0.0.1:11435`, and uses it
//! for both 100% offline Polish voice conversations and tiny 2B hybrid click grounding.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tempfile::NamedTempFile;

pub const RECOMMENDED_MODEL: &str = "Qwen3-VL-2B (Desk)";
pub const RECOMMENDED_SIZE: &str = "~1.5 GB";

const DESK_LOCAL_PORT: u16 = 11435;
const DESK_LOCAL_BASE: &str = "http://127.0.0.1:11435";
const OLLAMA_BASE: &str = "http://127.0.0.1:11434";
const LMSTUDIO_BASE: &str = "http://127.0.0.1:1234";

const LLAMA_TAG: &str = "b13576";
const QWEN_HF_REPO: &str = "Qwen/Qwen3-VL-2B-Instruct-GGUF";
const QWEN_HF_REV: &str = "52d6c8ffea26cc873ac5ad116f8631268d7eb503";
const MODEL_FILE: &str = "Qwen3VL-2B-Instruct-Q4_K_M.gguf";
const MODEL_BYTES: u64 = 1_107_409_952;
const MMPROJ_FILE: &str = "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf";
const MMPROJ_BYTES: u64 = 445_053_216;

const PREFERRED_VISION_PREFIXES: &[&str] = &[
    "qwen3-vl:2b",
    "qwen3-vl:4b",
    "qwen2.5vl:3b",
    "qwen2.5-vl:3b",
    "holo1.5-3b",
    "ui-tars:2b",
    "ui-tars-2b",
    "moondream",
    "minicpm-v",
    "qwen2.5vl",
    "qwen3-vl",
    "mai-ui",
];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrounderStatus {
    pub runtime: Option<&'static str>,
    pub available: bool,
    pub active_model: Option<String>,
    pub installed_models: Vec<String>,
    pub recommended_model: &'static str,
    pub recommended_size: &'static str,
    pub pulling: bool,
    pub pull_percent: u8,
    pub pull_status: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroundedPoint {
    pub x: i64,
    pub y: i64,
    pub model: String,
    pub ms: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalChatMessage {
    pub role: String,
    pub text: String,
}

#[derive(Default)]
struct PullState {
    pulling: bool,
    percent: u8,
    status: Option<String>,
    error: Option<String>,
}

#[derive(Default)]
struct ServerProcess {
    child: Option<Child>,
}

impl Drop for ServerProcess {
    fn drop(&mut self) {
        if let Some(child) = self.child.take() {
            kill_child(child);
        }
    }
}

#[derive(Clone, Default)]
pub struct LocalGrounder {
    pull: Arc<Mutex<PullState>>,
    server: Arc<Mutex<ServerProcess>>,
}

fn kill_child(mut child: Child) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }
    #[cfg(unix)]
    {
        unsafe { libc::killpg(child.id() as i32, libc::SIGKILL) };
    }
    #[cfg(windows)]
    {
        let _ = crate::background::command("taskkill.exe")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn root_dir() -> PathBuf {
    crate::env::support_dir().join("local-llm")
}

fn runtime_dir() -> PathBuf {
    root_dir().join("runtime")
}

fn models_dir() -> PathBuf {
    root_dir().join("models")
}

fn model_path() -> PathBuf {
    models_dir().join(MODEL_FILE)
}

fn mmproj_path() -> PathBuf {
    models_dir().join(MMPROJ_FILE)
}

fn llama_server_name() -> &'static str {
    if cfg!(windows) {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

fn find_file_recursive(dir: &Path, target: &str, depth: usize) -> Option<PathBuf> {
    if depth == 0 || !dir.is_dir() {
        return None;
    }
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let p = entry.path();
        if p.is_file() && p.file_name().and_then(|n| n.to_str()) == Some(target) {
            return Some(p);
        }
        if p.is_dir()
            && let Some(hit) = find_file_recursive(&p, target, depth - 1)
        {
            return Some(hit);
        }
    }
    None
}

fn find_llama_server() -> Option<PathBuf> {
    find_file_recursive(&runtime_dir(), llama_server_name(), 4)
}

fn file_valid(path: &Path, expected_bytes: u64) -> bool {
    path.metadata()
        .is_ok_and(|m| m.is_file() && m.len() == expected_bytes)
}

fn desk_local_installed() -> bool {
    find_llama_server().is_some()
        && file_valid(&model_path(), MODEL_BYTES)
        && file_valid(&mmproj_path(), MMPROJ_BYTES)
}

/// The address of the program, its size for the progress bar, and the SHA-256 it must have before Desk runs it.
fn runtime_asset() -> Result<(&'static str, u64, &'static str), String> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Ok((
            "https://github.com/ggml-org/llama.cpp/releases/download/b13576/llama-b13576-bin-macos-arm64.tar.gz",
            17_890_014,
            "f41d5c30f498f72d9551f9c2c83cbbb76d8cf76853989738395321b608c2c378",
        ))
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Ok((
            "https://github.com/ggml-org/llama.cpp/releases/download/b13576/llama-b13576-bin-win-cpu-x64.zip",
            27_746_821,
            "170808bbd2649f78ea46c28efc00007aad06adfeb14788b779cdf9bcc071a752",
        ))
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Ok((
            "https://github.com/ggml-org/llama.cpp/releases/download/b13576/llama-b13576-bin-ubuntu-x64.tar.gz",
            24_813_339,
            "8b3688661b5262ab53c9a639eae942e583f990a184730fc1b626ec4a0708f2f4",
        ))
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Ok((
            "https://github.com/ggml-org/llama.cpp/releases/download/b13576/llama-b13576-bin-ubuntu-arm64.tar.gz",
            20_223_120,
            "1c1918796a6ace9e20ee521a742c0847c9649c7adf4feb134d666dca5adc6355",
        ))
    } else {
        Err("Wbudowany serwer lokalny (llama-server) obsługuje macOS Apple Silicon, Windows x64 i Linux (x64 i ARM).".into())
    }
}

fn fast_agent(timeout_ms: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_millis(timeout_ms))
        .build()
}

fn desk_server_healthy() -> bool {
    fast_agent(400)
        .get(&format!("{DESK_LOCAL_BASE}/health"))
        .call()
        .is_ok_and(|r| r.status() == 200)
}

fn probe_ollama_models() -> Option<Vec<String>> {
    let resp = fast_agent(350)
        .get(&format!("{OLLAMA_BASE}/api/tags"))
        .call()
        .ok()?;
    let val: Value = serde_json::from_reader(resp.into_reader().take(512 * 1024)).ok()?;
    let models = val
        .get("models")?
        .as_array()?
        .iter()
        .filter_map(|m| m.get("name").and_then(Value::as_str).map(str::to_string))
        .collect();
    Some(models)
}

fn probe_lmstudio_models() -> Option<Vec<String>> {
    let resp = fast_agent(350)
        .get(&format!("{LMSTUDIO_BASE}/v1/models"))
        .call()
        .ok()?;
    let val: Value = serde_json::from_reader(resp.into_reader().take(512 * 1024)).ok()?;
    let models = val
        .get("data")?
        .as_array()?
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    Some(models)
}

pub fn pick_best_vision_model(installed: &[String]) -> Option<String> {
    for prefix in PREFERRED_VISION_PREFIXES {
        if let Some(hit) = installed
            .iter()
            .find(|m| m.to_ascii_lowercase().starts_with(prefix))
        {
            return Some(hit.clone());
        }
    }
    installed
        .iter()
        .find(|m| {
            let l = m.to_ascii_lowercase();
            l.contains("vl") || l.contains("vision") || l.contains("ui-tars") || l.contains("holo")
        })
        .cloned()
}

pub fn parse_grounded_point(raw: &str, width: u32, height: u32) -> Option<(i64, i64)> {
    if width == 0 || height == 0 {
        return None;
    }
    let trimmed = raw.trim();
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}'))
        && end > start
        && let Ok(val) = serde_json::from_str::<Value>(&trimmed[start..=end])
        && let (Some(x), Some(y)) = (
            val.get("x").and_then(Value::as_f64),
            val.get("y").and_then(Value::as_f64),
        )
    {
        return clamp_point(x, y, width, height);
    }
    let nums: Vec<f64> = trimmed
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse::<f64>().ok())
        .collect();
    if nums.len() >= 2 {
        return clamp_point(nums[0], nums[1], width, height);
    }
    None
}

fn clamp_point(mut x: f64, mut y: f64, width: u32, height: u32) -> Option<(i64, i64)> {
    if !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 {
        return None;
    }
    if x > 0.0 && x <= 1.0 && y > 0.0 && y <= 1.0 {
        x *= width as f64;
        y *= height as f64;
    }
    let ix = (x.round() as i64).clamp(0, (width as i64) - 1);
    let iy = (y.round() as i64).clamp(0, (height as i64) - 1);
    Some((ix, iy))
}

fn download_file_with_progress(
    url: &str,
    dst: &Path,
    base_done: u64,
    grand_total: u64,
    label: &str,
    shared: &Arc<Mutex<PullState>>,
) -> Result<(), String> {
    let parent = dst.parent().ok_or("Nieprawidłowa ścieżka zapisu")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let client = ureq::AgentBuilder::new()
        .https_only(true)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(90))
        .build();
    let resp = client
        .get(url)
        .call()
        .map_err(|e| format!("{label}: {e}"))?;
    let mut reader = resp.into_reader();
    let mut tmp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 256 * 1024];
    let mut downloaded: u64 = 0;
    let mut reported: u64 = 0;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("{label}: {e}"))?;
        if n == 0 {
            break;
        }
        tmp.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        downloaded += n as u64;
        if downloaded - reported >= 1024 * 1024 {
            let pct = (((base_done + downloaded).min(grand_total) * 100) / grand_total.max(1)) as u8;
            let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
            st.percent = pct.min(99);
            st.status = Some(label.to_string());
            reported = downloaded;
        }
    }
    tmp.flush().map_err(|e| e.to_string())?;
    tmp.persist(dst).map_err(|e| e.to_string())?;
    Ok(())
}

fn install_runtime(
    url: &str,
    sha256: &str,
    base_done: u64,
    grand_total: u64,
    shared: &Arc<Mutex<PullState>>,
) -> Result<(), String> {
    if find_llama_server().is_some() {
        return Ok(());
    }
    let root = root_dir();
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let archive = root.join(if url.ends_with(".zip") {
        "llama-runtime.zip"
    } else {
        "llama-runtime.tar.gz"
    });
    download_file_with_progress(
        url,
        &archive,
        base_done,
        grand_total,
        &format!("Pobieram wbudowany serwer Desk (llama.cpp {LLAMA_TAG})…"),
        shared,
    )?;

    let digest = fs::read(&archive).map(|bytes| format!("{:x}", Sha256::digest(bytes))).map_err(|e| e.to_string())?;
    if digest != sha256 {
        let _ = fs::remove_file(&archive);
        return Err("Pobrany serwer lokalny ma inną sumę kontrolną niż powinien. Desk go usunął i nie uruchomił.".into());
    }

    let staging = root.join(format!(".runtime-staging-{}", std::process::id()));
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

    let mut cmd = crate::background::command("tar");
    if url.ends_with(".zip") {
        cmd.args(["-xf"]).arg(&archive).arg("-C").arg(&staging);
    } else {
        cmd.args(["-xzf"]).arg(&archive).arg("-C").arg(&staging);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    let out = cmd.output().map_err(|e| format!("Rozpakowanie llama-server: {e}"))?;
    let _ = fs::remove_file(&archive);
    if !out.status.success() {
        let _ = fs::remove_dir_all(&staging);
        return Err(format!(
            "Nie udało się rozpakować llama-server: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    let Some(bin) = find_file_recursive(&staging, llama_server_name(), 4) else {
        let _ = fs::remove_dir_all(&staging);
        return Err("W pobranym archiwum brak binarki llama-server.".into());
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(&bin) {
            let mut perms = meta.permissions();
            perms.set_mode(perms.mode() | 0o755);
            let _ = fs::set_permissions(&bin, perms);
        }
        // Clear quarantine attribute if present so macOS runs the extracted binary cleanly.
        let _ = crate::background::command("xattr")
            .args(["-dr", "com.apple.quarantine"])
            .arg(&staging)
            .output();
    }
    let dst = runtime_dir();
    if dst.exists() {
        let _ = fs::remove_dir_all(&dst);
    }
    fs::rename(&staging, &dst).map_err(|e| format!("Zapis serwera Desk: {e}"))?;
    Ok(())
}

impl LocalGrounder {
    pub fn ensure_server_running(&self) -> Result<String, String> {
        if desk_server_healthy() {
            return Ok(DESK_LOCAL_BASE.to_string());
        }
        if !desk_local_installed() {
            return Err("Pobierz wbudowany model lokalny Desk (~1.5 GB), aby uruchomić lokalny serwer bez Ollamy.".into());
        }
        let bin = find_llama_server().ok_or("Brak wbudowanego llama-server.")?;
        let bin_dir = bin.parent().unwrap_or_else(|| Path::new("."));
        {
            let mut proc_guard = self.server.lock().unwrap_or_else(|e| e.into_inner());
            let still_alive = proc_guard
                .child
                .as_mut()
                .is_some_and(|c| c.try_wait().ok().flatten().is_none());
            if !still_alive {
                let mut cmd = crate::background::command(&bin);
                cmd.current_dir(bin_dir)
                    .args([
                        "--host",
                        "127.0.0.1",
                        "--port",
                        &DESK_LOCAL_PORT.to_string(),
                        "--model",
                    ])
                    .arg(model_path())
                    .arg("--mmproj")
                    .arg(mmproj_path())
                    .args([
                        "--ctx-size",
                        "4096",
                        "--n-gpu-layers",
                        "99",
                        "--alias",
                        "qwen3-vl:2b",
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                #[cfg(unix)]
                {
                    use std::os::unix::process::CommandExt;
                    cmd.process_group(0);
                }
                let child = cmd
                    .spawn()
                    .map_err(|e| format!("Nie udało się uruchomić wbudowanego serwera Desk: {e}"))?;
                proc_guard.child = Some(child);
            }
        }

        let deadline = Instant::now() + Duration::from_secs(25);
        while Instant::now() < deadline {
            if desk_server_healthy() {
                return Ok(DESK_LOCAL_BASE.to_string());
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        Err("Wbudowany serwer lokalny Desk nie zdążył się uruchomić (limit 25 s).".into())
    }

    pub fn status(&self) -> GrounderStatus {
        let desk_ready = desk_local_installed();
        let (runtime, available, active_model, installed) = if desk_ready {
            (
                Some("desk"),
                true,
                Some("qwen3-vl:2b".to_string()),
                vec!["qwen3-vl:2b".to_string()],
            )
        } else if let Some(models) = probe_ollama_models() {
            let best = pick_best_vision_model(&models);
            if best.is_some() {
                (Some("ollama"), true, best, models)
            } else {
                (Some("desk"), false, None, Vec::new())
            }
        } else if let Some(models) = probe_lmstudio_models() {
            let best = pick_best_vision_model(&models);
            if best.is_some() {
                (Some("lmstudio"), true, best, models)
            } else {
                (Some("desk"), false, None, Vec::new())
            }
        } else {
            (Some("desk"), false, None, Vec::new())
        };

        let pull = self.pull.lock().unwrap_or_else(|e| e.into_inner());
        GrounderStatus {
            runtime,
            available,
            active_model,
            installed_models: installed,
            recommended_model: RECOMMENDED_MODEL,
            recommended_size: RECOMMENDED_SIZE,
            pulling: pull.pulling,
            pull_percent: pull.percent,
            pull_status: pull.status.clone(),
            error: pull.error.clone(),
        }
    }

    pub fn start_pull(&self, _model: Option<String>) -> Result<GrounderStatus, String> {
        let (runtime_url, runtime_bytes, runtime_sha256) = runtime_asset()?;
        if desk_local_installed() {
            let _ = self.ensure_server_running();
            return Ok(self.status());
        }
        {
            let mut st = self.pull.lock().unwrap_or_else(|e| e.into_inner());
            if st.pulling {
                return Ok(self.status());
            }
            st.pulling = true;
            st.percent = 1;
            st.status = Some("Przygotowuję wbudowany serwer Desk…".into());
            st.error = None;
        }
        let shared = self.pull.clone();
        let this = self.clone();
        std::thread::Builder::new()
            .name("desk-local-llm-download".into())
            .spawn(move || {
                let total = runtime_bytes + MODEL_BYTES + MMPROJ_BYTES;
                let res = (|| -> Result<(), String> {
                    install_runtime(runtime_url, runtime_sha256, 0, total, &shared)?;
                    if !file_valid(&model_path(), MODEL_BYTES) {
                        let url = format!(
                            "https://huggingface.co/{QWEN_HF_REPO}/resolve/{QWEN_HF_REV}/{MODEL_FILE}"
                        );
                        download_file_with_progress(
                            &url,
                            &model_path(),
                            runtime_bytes,
                            total,
                            "Pobieram Qwen3-VL-2B (1.03 GB)…",
                            &shared,
                        )?;
                    }
                    if !file_valid(&mmproj_path(), MMPROJ_BYTES) {
                        let url = format!(
                            "https://huggingface.co/{QWEN_HF_REPO}/resolve/{QWEN_HF_REV}/{MMPROJ_FILE}"
                        );
                        download_file_with_progress(
                            &url,
                            &mmproj_path(),
                            runtime_bytes + MODEL_BYTES,
                            total,
                            "Pobieram moduł widzenia ekranu (424 MB)…",
                            &shared,
                        )?;
                    }
                    {
                        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                        st.percent = 99;
                        st.status = Some("Uruchamiam wbudowany serwer Desk…".into());
                    }
                    let _ = this.ensure_server_running();
                    Ok(())
                })();
                let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                st.pulling = false;
                match res {
                    Ok(()) => {
                        st.percent = 100;
                        st.status = Some("Gotowy".into());
                        st.error = None;
                    }
                    Err(e) => {
                        st.error = Some(e);
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(self.status())
    }

    pub fn chat_turn(
        &self,
        app: Option<&tauri::AppHandle>,
        history: &[LocalChatMessage],
        user_text: &str,
        image_path: Option<&Path>,
    ) -> Result<String, String> {
        // Too small to be trusted with orders: it took "write abcd" for a remark about the screen (2026-12-29).
        if let Some(app) = app
            && let Some(order) = crate::voice::orders::read(user_text)
        {
            let usual = crate::remarks::chat_of_live(app);
            return Ok(crate::phone_host::carry_out(app, usual.as_deref(), order).unwrap_or_else(|why| why));
        }
        let base = self.ensure_server_running()?;
        let live_ctx = app
            .map(|a| build_live_desk_context(a, user_text))
            .unwrap_or_default();
        let notes = if app.is_some_and(crate::remarks::listens) {
            "6. Gdy użytkownik mówi, że coś na ekranie jest złe, za małe, rozjechane albo ma być inaczej, to uwaga: odpowiedz samą linią [AKCJA: note_for_session {}]. Pytanie i zwykła rozmowa to nie uwagi.\n"
        } else {
            ""
        };
        let now = crate::spoken_now::line();
        let system_prompt = format!(
            "Jesteś Desk — osobistym polskim asystentem głosowym na komputerze Mac użytkownika.\n\
{now}\n\
Zasady:\n\
1. Mów wyłącznie naturalnie po polsku. Nie używaj angielskich słów ani zwrotów.\n\
2. Odpowiadaj zwięźle (1–2 krótkie zdania), bezpośrednio na ostatnią wiadomość użytkownika.\n\
3. Nigdy nie powtarzaj swoich poprzednich odpowiedzi ani słów użytkownika.\n\
4. Korzystaj z poniższego kontekstu na żywo, gdy użytkownik pyta o projekty, sesje, limity lub okno.\n\
5. Gdy użytkownik wyraźnie prosi o otwarcie aplikacji, sesję lub automatyzację, dopisz na końcu jedną linię:\n\
[AKCJA: open_app {{\"app\":\"Safari\"}}]\n\
[AKCJA: focus_session {{\"slug\":\"<slug>\"}}]\n\
[AKCJA: open_session {{\"project\":\"<nazwa>\",\"agent\":\"claude\"}}]\n\
[AKCJA: run_workflow {{\"name\":\"<nazwa>\"}}]\n\
{notes}{live_ctx}"
        );
        let mut messages: Vec<Value> = vec![json!({
            "role": "system",
            "content": system_prompt,
        })];
        for msg in history.iter().rev().take(8).rev() {
            let role = if msg.role == "assistant" { "assistant" } else { "user" };
            if !msg.text.trim().is_empty() {
                messages.push(json!({ "role": role, "content": msg.text.trim() }));
            }
        }
        // Only run vision encoding (mmproj) when the user asks about the screen;
        // skipping unnecessary 1500px PNG encoding on casual speech cuts latency ~10x.
        let lower_user = user_text.to_ascii_lowercase();
        let wants_vision = [
            "ekran", "widzisz", "zobacz", "spójrz", "klik", "otwórz", "zamknij",
            "okno", "stron", "błąd", "blad", "kod", "tu jest", "na ekranie", "przeczytaj",
            "screen", "look", "click", "show", "see",
        ]
        .iter()
        .any(|k| lower_user.contains(k));
        let user_msg = if wants_vision
            && let Some(path) = image_path.filter(|p| p.is_file())
        {
            let bytes = fs::read(path).map_err(|e| e.to_string())?;
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            json!({
                "role": "user",
                "content": [
                    { "type": "text", "text": user_text.trim() },
                    { "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{b64}") } }
                ]
            })
        } else {
            json!({ "role": "user", "content": user_text.trim() })
        };
        messages.push(user_msg);

        let body = json!({
            "model": "qwen3-vl:2b",
            "temperature": 0.25,
            "top_p": 0.85,
            "repeat_penalty": 1.18,
            "max_tokens": 130,
            "stream": false,
            "chat_template_kwargs": { "enable_thinking": false },
            "messages": messages,
        });
        let resp = ureq::AgentBuilder::new()
            .try_proxy_from_env(false)
            .timeout_connect(Duration::from_secs(5))
            .timeout_read(Duration::from_secs(60))
            .build()
            .post(&format!("{base}/v1/chat/completions"))
            .set("Content-Type", "application/json")
            .send_string(&body.to_string())
            .map_err(|e| format!("Wbudowany serwer Desk nie odpowiedział: {e}"))?;
        let val: Value = serde_json::from_reader(resp.into_reader().take(512 * 1024))
            .map_err(|e| e.to_string())?;
        let raw_reply = val["choices"][0]["message"]["content"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Model lokalny zwrócił pustą odpowiedź.".to_string())?;
        let (cleaned, noted) = strip_think_and_run_actions(app, raw_reply, user_text);
        // A remark gets one word, whatever the model adds to it.
        Ok(if noted { "Mam.".into() } else if cleaned.is_empty() { "Gotowe.".into() } else { cleaned })
    }

    pub fn refine(
        &self,
        image_path: &Path,
        target: &str,
        width: u32,
        height: u32,
        preferred_model: Option<&str>,
    ) -> Result<Option<GroundedPoint>, String> {
        let target = target.trim();
        if target.is_empty() || !image_path.is_file() {
            return Ok(None);
        }
        let (endpoint, model) = if desk_local_installed() {
            let base = self.ensure_server_running()?;
            (format!("{base}/v1/chat/completions"), "qwen3-vl:2b".to_string())
        } else {
            let st = self.status();
            let Some(runtime) = st.runtime.filter(|&r| r == "ollama" || r == "lmstudio") else {
                return Ok(None);
            };
            let Some(m) = preferred_model
                .filter(|m| !m.trim().is_empty())
                .map(str::to_string)
                .or(st.active_model)
            else {
                return Ok(None);
            };
            let ep = if runtime == "ollama" {
                format!("{OLLAMA_BASE}/v1/chat/completions")
            } else {
                format!("{LMSTUDIO_BASE}/v1/chat/completions")
            };
            (ep, m)
        };

        let bytes = fs::read(image_path).map_err(|e| e.to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let prompt = format!(
            "Screenshot resolution is {width}x{height} pixels. Find the exact center pixel of this UI target: \"{target}\". Reply ONLY with compact JSON: {{\"x\": <int>, \"y\": <int>}}."
        );
        let body = json!({
            "model": model,
            "temperature": 0.0,
            "max_tokens": 48,
            "stream": false,
            "messages": [{
                "role": "user",
                "content": [
                    { "type": "text", "text": prompt },
                    { "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{b64}") } }
                ]
            }]
        });
        let started = Instant::now();
        let resp = match fast_agent(8000)
            .post(&endpoint)
            .set("Content-Type", "application/json")
            .send_string(&body.to_string())
        {
            Ok(r) => r,
            Err(_) => return Ok(None),
        };
        let val: Value =
            serde_json::from_reader(resp.into_reader().take(256 * 1024)).map_err(|e| e.to_string())?;
        let text = val["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("");
        let Some((x, y)) = parse_grounded_point(text, width, height) else {
            return Ok(None);
        };
        Ok(Some(GroundedPoint {
            x,
            y,
            model,
            ms: started.elapsed().as_millis() as u64,
        }))
    }
}

#[tauri::command]
pub(crate) async fn local_grounder_status(
    state: tauri::State<'_, LocalGrounder>,
) -> Result<GrounderStatus, String> {
    let g = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || g.status())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn local_grounder_pull(
    state: tauri::State<'_, LocalGrounder>,
    model: Option<String>,
) -> Result<GrounderStatus, String> {
    let g = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || g.start_pull(model))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn local_grounder_refine(
    state: tauri::State<'_, LocalGrounder>,
    image_path: String,
    target: String,
    width: u32,
    height: u32,
    model: Option<String>,
) -> Result<Option<GroundedPoint>, String> {
    let g = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        g.refine(Path::new(&image_path), &target, width, height, model.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn local_llm_chat(
    app: tauri::AppHandle,
    state: tauri::State<'_, LocalGrounder>,
    lock: tauri::State<'_, crate::lock::Lock>,
    history: Vec<LocalChatMessage>,
    text: String,
    image_path: Option<String>,
) -> Result<String, String> {
    crate::unlocked(&lock)?;
    let g = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        g.chat_turn(Some(&app), &history, &text, image_path.as_deref().map(Path::new))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn build_live_desk_context(app: &tauri::AppHandle, user_text: &str) -> String {
    use tauri::Manager;
    let mut lines: Vec<String> = vec!["\nKONTEKST NA ŻYWO:".to_string()];
    #[cfg(target_os = "macos")]
    if let Some((app_name, win)) = crate::screen::ax::active_window() {
        let win = win.trim();
        if win.is_empty() {
            lines.push(format!("- Aktywne okno na Macu: {app_name}"));
        } else {
            lines.push(format!("- Aktywne okno na Macu: {app_name} — {win}"));
        }
    }
    if let Some(mcp) = app.try_state::<crate::mcp::AppMcp>() {
        if let Ok(sessions) = mcp.0.call_from_voice("list_sessions", &json!({})) {
            let list = sessions
                .as_array()
                .or_else(|| sessions.get("sessions").and_then(Value::as_array));
            if let Some(arr) = list {
                if arr.is_empty() {
                    lines.push("- Otwarte sesje w Desk: brak".to_string());
                } else {
                    let summary: Vec<String> = arr
                        .iter()
                        .take(6)
                        .filter_map(|s| {
                            let slug = s.get("slug").and_then(Value::as_str)?;
                            let agent = s.get("agent").and_then(Value::as_str).unwrap_or("agent");
                            Some(format!("{slug} ({agent})"))
                        })
                        .collect();
                    lines.push(format!("- Otwarte sesje w Desk ({}): {}", arr.len(), summary.join(", ")));
                }
            }
        }
        if let Ok(projects) = mcp.0.call_from_voice("list_projects", &json!({})) {
            let list = projects
                .as_array()
                .or_else(|| projects.get("projects").and_then(Value::as_array));
            if let Some(arr) = list {
                let names: Vec<&str> = arr
                    .iter()
                    .take(8)
                    .filter_map(|p| {
                        p.get("name")
                            .and_then(Value::as_str)
                            .or_else(|| p.as_str())
                    })
                    .collect();
                if !names.is_empty() {
                    lines.push(format!(
                        "- Projekty w Desk (łącznie {}): {}",
                        arr.len(),
                        names.join(", ")
                    ));
                }
            }
        }
        let lower = user_text.to_ascii_lowercase();
        if ["limit", "token", "konto", "konta", "claude", "codex", "gemini", "zuży", "zuzy"]
            .iter()
            .any(|k| lower.contains(k))
            && let Ok(limits) = mcp.0.call_from_voice("account_limits", &json!({}))
        {
            let s = limits.to_string();
            let capped: String = s.chars().take(400).collect();
            lines.push(format!("- Limity kont AI: {capped}"));
        }
        if ["bot", "workflow", "automat", "zadani", "plan"]
            .iter()
            .any(|k| lower.contains(k))
            && let Ok(bots) = mcp.0.call_from_voice("list_bots", &json!({}))
        {
            let list = bots.as_array().or_else(|| bots.get("bots").and_then(Value::as_array));
            if let Some(arr) = list {
                let names: Vec<&str> = arr
                    .iter()
                    .take(8)
                    .filter_map(|b| b.get("name").and_then(Value::as_str))
                    .collect();
                lines.push(format!(
                    "- Boty w Desk ({}): {}",
                    arr.len(),
                    if names.is_empty() { "brak".into() } else { names.join(", ") }
                ));
            }
        }
    }
    lines.join("\n")
}

/// The model knows a project by its name, Desk opens it by its folder.
fn with_project_path(args: &Value, projects: &Value) -> Value {
    let mut args = args.clone();
    let Some(name) = args.as_object_mut().and_then(|fields| fields.remove("project")) else { return args };
    let name = name.as_str().unwrap_or_default().trim().to_lowercase();
    let rows = projects.as_array().or_else(|| projects["projects"].as_array());
    let path = rows.into_iter().flatten().find(|p| p["name"].as_str().is_some_and(|n| n.to_lowercase() == name)).and_then(|p| p["path"].as_str());
    if let Some(path) = path {
        args["projectPath"] = path.into();
    }
    args
}

/// `said`: the person's words. The second answer: they were kept as a remark.
fn strip_think_and_run_actions(app: Option<&tauri::AppHandle>, raw: &str, said: &str) -> (String, bool) {
    use tauri::Manager;
    // Strip any `<think>...</think>` blocks if emitted.
    let mut text = raw.to_string();
    while let (Some(start), Some(end)) = (text.find("<think>"), text.find("</think>")) {
        if end > start {
            text.replace_range(start..end + 8, "");
        } else {
            break;
        }
    }
    let mut spoken_lines = Vec::new();
    let mut noted = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed
            .strip_prefix("[AKCJA:")
            .and_then(|s| s.strip_suffix(']'))
        {
            let rest = rest.trim();
            if let Some((tool, json_str)) = rest.split_once(char::is_whitespace)
                && let Ok(args) = serde_json::from_str::<Value>(json_str.trim())
            {
                if tool == "open_app"
                    && let Some(app_name) = args.get("app").and_then(Value::as_str).map(str::trim)
                    && !app_name.is_empty()
                    && app_name.len() <= 80
                    && !app_name.starts_with('-')
                    && app_name
                        .chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_'))
                {
                    #[cfg(target_os = "macos")]
                    {
                        let _ = crate::background::command("/usr/bin/open")
                            .args(["-a", app_name])
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .spawn();
                    }
                } else if tool == "note_for_session" {
                    // Once, even when the model repeats itself.
                    noted = noted || app.is_some_and(|app| crate::remarks::note_local(app, said));
                } else if matches!(tool, "focus_session" | "open_session" | "run_workflow")
                    && let Some(handle) = app
                    && let Some(mcp) = handle.try_state::<crate::mcp::AppMcp>()
                {
                    let args = if tool == "open_session" { with_project_path(&args, &mcp.0.call_from_voice("list_projects", &json!({})).unwrap_or_default()) } else { args };
                    let _ = mcp.0.call_from_voice(tool, &args);
                }
            }
            continue;
        }
        if !trimmed.is_empty() {
            spoken_lines.push(trimmed);
        }
    }
    (spoken_lines.join(" ").trim().to_string(), noted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_named_by_the_model_gets_its_folder() {
        let projects = json!([{ "name": "Sklep", "path": "/p/sklep" }]);
        assert_eq!(with_project_path(&json!({ "project": "sklep", "agent": "claude" }), &projects), json!({ "projectPath": "/p/sklep", "agent": "claude" }));
        assert_eq!(with_project_path(&json!({ "project": "nic" }), &projects), json!({}));
        assert_eq!(with_project_path(&json!({ "slug": "x" }), &projects), json!({ "slug": "x" }));
    }

    #[test]
    fn prefers_tiny_2b_3b_vision_models_first() {
        let installed = vec![
            "llama3.2:latest".to_string(),
            "qwen2.5vl:7b".to_string(),
            "qwen3-vl:2b".to_string(),
        ];
        assert_eq!(pick_best_vision_model(&installed).as_deref(), Some("qwen3-vl:2b"));
        let only_3b = vec!["qwen2.5vl:3b".to_string()];
        assert_eq!(pick_best_vision_model(&only_3b).as_deref(), Some("qwen2.5vl:3b"));
        assert_eq!(pick_best_vision_model(&["llama3:8b".into()]), None);
    }

    #[test]
    fn parses_pixel_and_normalized_coordinates_safely() {
        assert_eq!(parse_grounded_point(r#"{"x": 412, "y": 288}"#, 1280, 800), Some((412, 288)));
        assert_eq!(parse_grounded_point("Here: ```json\n{\"x\": 0.5, \"y\": 0.25}\n```", 1000, 800), Some((500, 200)));
        assert_eq!(parse_grounded_point("click(9999, 9999)", 1280, 800), Some((1279, 799)));
        assert_eq!(parse_grounded_point("no numbers here", 1280, 800), None);
    }
}
