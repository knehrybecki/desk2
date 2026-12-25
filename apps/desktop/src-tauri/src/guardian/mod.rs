//! Local 24/7 guardian ("desk-mini"): rule-first event watcher backed by an
//! optional local GGUF model running inside `llama-server` with bounded context.
//!
//! Off by default: when `enabled == false` no background thread is spawned and
//! `llama-server` is never launched (0 MB runtime RSS, 0% CPU).

mod bundle;
pub mod eval;
pub mod mcp_bridge;
pub mod model;
pub mod rules;
pub mod runtime;
pub mod schema;

use crate::accounts::AccountUsage;
use crate::automations;
use crate::hooks::{SessionState, State};
use crate::layout::GuardianSettings;
use crate::mcp::McpEngine;
use model::{DownloadEvent, GuardianModelInfo, ModelStore};
use rules::{DedupCache, IncomingEvent, RuleOutcome};
use runtime::{
    JsonCompletion, JsonRequest, LlamaRuntime, RuntimeConfig, RuntimePhase, RuntimeSnapshot,
};
use crate::owner_events::What;
use schema::{EventCategory, EventClassification, LogSummary, McpToolRoute, Urgency};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub use model::DOWNLOAD_EVENT;
pub const STATUS_EVENT: &str = "guardian://status";
pub const ALERT_EVENT: &str = "guardian://alert";

const EVENT_QUEUE_CAPACITY: usize = 64;
const MAX_EVENT_LOG: usize = 200;
const WORKER_TICK: Duration = Duration::from_secs(15);
const USAGE_POLL_INTERVAL: Duration = Duration::from_secs(60);

/// Abstracted inference backend so unit tests can inject a fake model.
pub trait ModelClient: Send + Sync + 'static {
    fn complete_json(&self, req: &JsonRequest) -> Result<JsonCompletion, String>;
    fn unload_if_idle(&self) -> bool {
        false
    }
    fn stop(&self) {}
    fn snapshot(&self) -> RuntimeSnapshot {
        RuntimeSnapshot {
            phase: RuntimePhase::Stopped,
            last_rss_bytes: None,
            last_latency_ms: None,
            last_error: None,
        }
    }
}

/// Host boundary so `Guardian` runs cleanly in unit tests without Tauri.
pub trait GuardianHost: Send + Sync + 'static {
    fn is_locked(&self) -> bool;
    fn account_limits(&self) -> Vec<AccountUsage>;
    fn capture_session_tail(&self, slug: &str, lines: u32) -> Option<String>;
    fn default_project_path(&self) -> String {
        String::new()
    }
    fn mcp_engine(&self) -> Option<Arc<McpEngine>> {
        None
    }
    fn on_alert(&self, _alert: GuardianAlert) {}
    fn on_status_changed(&self, _status: GuardianStatus) {}
    fn on_download(&self, _event: DownloadEvent) {}
}

/// Managed Tauri state wrapper.
pub struct AppGuardian(pub Arc<Guardian>);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GuardianEventRecord {
    pub id: String,
    pub ts_ms: i64,
    /// `"rule" | "llm" | "mcp"`
    pub source: String,
    pub kind: String,
    pub slug: String,
    pub alert: bool,
    pub urgency: Option<String>,
    pub summary: String,
    pub latency_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GuardianAlert {
    pub slug: String,
    pub category: EventCategory,
    pub urgency: Urgency,
    pub reason_pl: String,
    pub source: String,
    pub ts_ms: i64,
}

impl GuardianAlert {
    /// How the list of the owner shows it. Only a session can stand still.
    pub fn what(&self, session: bool) -> What {
        match self.category {
            EventCategory::StuckAgent | EventCategory::WaitingApproval | EventCategory::LimitHit if session => What::Failed,
            _ => What::Finished,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GuardianStatus {
    pub enabled: bool,
    pub model_id: String,
    /// `"disabled" | "missingModel" | "missingRuntime" | "downloading" | "ready" | "starting" | "running" | "sleeping" | "error"`
    pub state: String,
    pub runtime_phase: String,
    pub runtime_available: bool,
    pub runtime_download_pinned: bool,
    pub last_rss_bytes: Option<u64>,
    pub last_latency_ms: Option<u64>,
    pub today_rule_events: u64,
    pub today_llm_calls: u32,
    pub daily_llm_calls_limit: u32,
    pub error: Option<String>,
    pub models: Vec<GuardianModelInfo>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GuardianClassifyResult {
    pub source: String,
    pub classification: Option<EventClassification>,
    pub route: Option<McpToolRoute>,
    pub summary: Option<LogSummary>,
    pub latency_ms: Option<u64>,
    pub bridge_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GuardianSelftestItem {
    pub id: &'static str,
    pub ok: bool,
    pub latency_ms: u64,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GuardianSelftestResult {
    pub passed: usize,
    pub total: usize,
    pub avg_latency_ms: u64,
    pub last_rss_bytes: Option<u64>,
    pub items: Vec<GuardianSelftestItem>,
}

struct TrackedSession {
    state: State,
    since: Instant,
    last_stuck_check: Option<Instant>,
}

struct Counters {
    day: String,
    rule_events: u64,
    llm_calls: u32,
}

impl Counters {
    fn new() -> Self {
        Self {
            day: today_key(),
            rule_events: 0,
            llm_calls: 0,
        }
    }

    fn rollover(&mut self) {
        let today = today_key();
        if self.day != today {
            self.day = today;
            self.rule_events = 0;
            self.llm_calls = 0;
        }
    }
}

struct GuardianInner {
    settings: GuardianSettings,
    counters: Counters,
    sessions: HashMap<String, TrackedSession>,
    dedup: DedupCache,
    events: VecDeque<GuardianEventRecord>,
    tx: Option<mpsc::SyncSender<IncomingEvent>>,
    last_error: Option<String>,
    runtime_overridden: bool,
}

pub struct Guardian {
    support_dir: PathBuf,
    models: Arc<ModelStore>,
    host: Arc<dyn GuardianHost>,
    client: Arc<dyn ModelClient>,
    llama: Option<Arc<LlamaRuntime>>,
    inner: Mutex<GuardianInner>,
    worker: Mutex<Option<JoinHandle<()>>>,
    stop_flag: AtomicBool,
    seq: AtomicU64,
    settings_epoch: AtomicU64,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn now_ms() -> i64 {
    chrono::Local::now().timestamp_millis()
}

fn today_key() -> String {
    use chrono::Datelike;
    let d = chrono::Local::now().date_naive();
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

fn urgency_str(u: Urgency) -> &'static str {
    match u {
        Urgency::Low => "low",
        Urgency::Medium => "medium",
        Urgency::High => "high",
    }
}

fn category_str(c: EventCategory) -> &'static str {
    match c {
        EventCategory::StuckAgent => "stuck_agent",
        EventCategory::WaitingApproval => "waiting_approval",
        EventCategory::LimitHit => "limit_hit",
        EventCategory::TestFailing => "test_failing",
        EventCategory::Idle => "idle",
        EventCategory::NormalProgress => "normal_progress",
    }
}

impl Guardian {
    /// Production constructor backed by `LlamaRuntime`. Does not spawn any
    /// thread or child process when `settings.enabled == false`.
    pub fn new(
        support_dir: PathBuf,
        settings: GuardianSettings,
        host: Arc<dyn GuardianHost>,
    ) -> Arc<Self> {
        let llama = Arc::new(LlamaRuntime::new());
        let client: Arc<dyn ModelClient> = llama.clone();
        let guardian = Arc::new(Self {
            models: Arc::new(ModelStore::new(&support_dir)),
            support_dir,
            host,
            client,
            llama: Some(llama),
            inner: Mutex::new(GuardianInner {
                settings: settings.clone(),
                counters: Counters::new(),
                sessions: HashMap::new(),
                dedup: DedupCache::new(Duration::from_secs(rules::DEFAULT_DEDUP_COOLDOWN_SECS)),
                events: VecDeque::new(),
                tx: None,
                last_error: None,
                runtime_overridden: false,
            }),
            worker: Mutex::new(None),
            stop_flag: AtomicBool::new(false),
            seq: AtomicU64::new(1),
            settings_epoch: AtomicU64::new(1),
        });
        guardian.update_mcp_access(&settings);
        guardian.reconfigure_runtime();
        if settings.enabled {
            guardian.start_worker();
        }
        guardian
    }

    /// Test constructor accepting a fake `ModelClient`.
    #[cfg(test)]
    pub fn with_fake_client(
        support_dir: PathBuf,
        settings: GuardianSettings,
        host: Arc<dyn GuardianHost>,
        client: Arc<dyn ModelClient>,
    ) -> Arc<Self> {
        Arc::new(Self {
            models: Arc::new(ModelStore::new(&support_dir)),
            support_dir,
            host,
            client,
            llama: None,
            inner: Mutex::new(GuardianInner {
                settings,
                counters: Counters::new(),
                sessions: HashMap::new(),
                dedup: DedupCache::new(Duration::from_secs(rules::DEFAULT_DEDUP_COOLDOWN_SECS)),
                events: VecDeque::new(),
                tx: None,
                last_error: None,
                runtime_overridden: true,
            }),
            worker: Mutex::new(None),
            stop_flag: AtomicBool::new(false),
            seq: AtomicU64::new(1),
            settings_epoch: AtomicU64::new(1),
        })
    }

    pub fn support_dir(&self) -> &Path {
        &self.support_dir
    }

    pub fn settings(&self) -> GuardianSettings {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .settings
            .clone()
    }

    pub fn status(&self) -> GuardianStatus {
        let models = self.models.catalog_status();
        let rt = self.client.snapshot();
        let runtime_available = self.models.runtime_binary().is_some();
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.counters.rollover();
        let model_ready = models
            .iter()
            .any(|m| m.id == g.settings.model_id && m.state == "ready");
        let downloading = self.models.is_downloading();
        let error = g.last_error.clone().or(rt.last_error);
        let state = if !g.settings.enabled {
            "disabled"
        } else if downloading {
            "downloading"
        } else if !model_ready && !g.runtime_overridden {
            "missingModel"
        } else if !runtime_available && !g.runtime_overridden {
            "missingRuntime"
        } else if error.is_some() && rt.phase == RuntimePhase::Stopped {
            "error"
        } else {
            match rt.phase {
                RuntimePhase::Starting => "starting",
                RuntimePhase::Running => "running",
                RuntimePhase::Sleeping => "sleeping",
                RuntimePhase::Stopped => "ready",
            }
        };
        GuardianStatus {
            enabled: g.settings.enabled,
            model_id: g.settings.model_id.clone(),
            state: state.to_string(),
            runtime_phase: rt.phase.as_str().to_string(),
            runtime_available,
            runtime_download_pinned: bundle::current_spec().is_some(),
            last_rss_bytes: rt.last_rss_bytes,
            last_latency_ms: rt.last_latency_ms,
            today_rule_events: g.counters.rule_events,
            today_llm_calls: g.counters.llm_calls,
            daily_llm_calls_limit: g.settings.daily_llm_calls_limit,
            error,
            models,
        }
    }

    pub fn events(&self, limit: usize) -> Vec<GuardianEventRecord> {
        let cap = limit.clamp(1, MAX_EVENT_LOG);
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .events
            .iter()
            .rev()
            .take(cap)
            .cloned()
            .collect()
    }

    fn update_mcp_access(&self, settings: &GuardianSettings) {
        if let Some(mcp) = self.host.mcp_engine() {
            mcp.set_guardian_access(settings.enabled, settings.allow_propose_writes);
        }
    }

    fn ensure_active(&self, epoch: u64) -> Result<(), String> {
        if self.stop_flag.load(Ordering::Acquire)
            || !self.settings().enabled
            || self.settings_epoch.load(Ordering::Acquire) != epoch
        {
            return Err("Strażnik został wyłączony lub zmieniły się jego ustawienia.".into());
        }
        Ok(())
    }

    pub fn apply_settings(self: &Arc<Self>, next: GuardianSettings) {
        if next == self.settings() {
            // An unrelated layout save must not cancel an active consent prompt.
            if next.enabled
                && let Some(mcp) = self.host.mcp_engine()
                && mcp.guardian_generation().is_none()
            {
                mcp.set_guardian_access(true, next.allow_propose_writes);
            }
            return;
        }
        self.settings_epoch.fetch_add(1, Ordering::AcqRel);
        // Revoke pending consent before waiting for a worker to stop.
        self.update_mcp_access(&next);
        let was_enabled = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let prev = g.settings.enabled;
            g.settings = next.clone();
            if !next.enabled {
                g.sessions.clear();
            }
            prev
        };
        self.reconfigure_runtime();
        if next.enabled && !was_enabled {
            self.start_worker();
        } else if !next.enabled && was_enabled {
            self.client.stop();
            self.stop_worker();
        }
        self.host.on_status_changed(self.status());
    }

    pub fn set_enabled(self: &Arc<Self>, enabled: bool) -> GuardianStatus {
        let mut settings = self.settings();
        settings.enabled = enabled;
        self.apply_settings(settings);
        self.status()
    }

    fn reconfigure_runtime(&self) {
        let Some(llama) = &self.llama else {
            return;
        };
        let settings = self.settings();
        if !settings.enabled {
            llama.configure(None);
            return;
        }
        let binary = self.models.runtime_binary();
        let model_path = self.models.ready_path(&settings.model_id);
        match (binary, model_path) {
            (Some(bin), Some(path)) => {
                llama.configure(Some(RuntimeConfig::new(
                    bin,
                    path,
                    settings.idle_unload_secs,
                )));
            }
            _ => {
                llama.configure(None);
            }
        }
    }

    fn start_worker(self: &Arc<Self>) {
        if self.stop_flag.load(Ordering::Acquire) {
            return;
        }
        let mut slot = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return;
        }
        let (tx, rx) = mpsc::sync_channel::<IncomingEvent>(EVENT_QUEUE_CAPACITY);
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).tx = Some(tx);
        let me = self.clone();
        let handle = thread::Builder::new()
            .name("guardian-worker".into())
            .spawn(move || me.worker_loop(rx));
        match handle {
            Ok(handle) => *slot = Some(handle),
            Err(error) => {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.tx = None;
                g.last_error = Some(format!("Nie udało się uruchomić strażnika: {error}"));
            }
        }
    }

    fn stop_worker(&self) {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).tx = None;
        let handle = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(h) = handle {
            let _ = h.join();
        }
    }

    fn worker_loop(self: Arc<Self>, rx: mpsc::Receiver<IncomingEvent>) {
        let mut last_usage_poll = Instant::now() - USAGE_POLL_INTERVAL;
        loop {
            if self.stop_flag.load(Ordering::Acquire) || !self.settings().enabled {
                break;
            }
            match rx.recv_timeout(WORKER_TICK) {
                Ok(event) => {
                    if let Err(error) = self.observe_event(event) {
                        self.inner
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .last_error = Some(schema::sanitize_inline(&error, 240));
                        self.host.on_status_changed(self.status());
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
            if self.stop_flag.load(Ordering::Acquire) || !self.settings().enabled {
                break;
            }
            if self.client.unload_if_idle() {
                self.host.on_status_changed(self.status());
            }
            self.check_stuck_sessions();
            if last_usage_poll.elapsed() >= USAGE_POLL_INTERVAL {
                last_usage_poll = Instant::now();
                let usages = self.host.account_limits();
                if !usages.is_empty() {
                    let settings = self.settings();
                    let _ = self.process_event(IncomingEvent::UsageSnapshot {
                        usages,
                        warn_percent: settings.limit_alert_percent,
                        high_percent: rules::DEFAULT_LIMIT_HIGH_PERCENT,
                    });
                }
            }
        }
    }

    fn observe_event(&self, event: IncomingEvent) -> Result<(), String> {
        let finished = match &event {
            IncomingEvent::SessionState(s) if matches!(s.state, State::Idle | State::Exited) => {
                Some(s.slug.clone())
            }
            _ => None,
        };
        self.process_event(event)?;
        if let Some(slug) = finished
            && self.settings().enabled
            && let Some(tail) = self.host.capture_session_tail(&slug, 60)
            && rules::has_unambiguous_test_failure(&tail)
        {
            self.process_event(IncomingEvent::LogOutput {
                slug,
                source: "session".into(),
                log_tail: tail,
            })?;
        }
        Ok(())
    }

    fn check_stuck_sessions(&self) {
        let settings = self.settings();
        if !settings.enabled || settings.stuck_after_secs == 0 {
            return;
        }
        let now = Instant::now();
        let cooldown = Duration::from_secs(settings.stuck_after_secs.max(60));
        let due: Vec<(String, u64)> = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = Vec::new();
            for (slug, tracked) in &mut g.sessions {
                if tracked.state != State::Working {
                    continue;
                }
                let idle = now.saturating_duration_since(tracked.since);
                if idle.as_secs() < settings.stuck_after_secs {
                    continue;
                }
                let cooled = tracked
                    .last_stuck_check
                    .is_none_or(|prev| now.saturating_duration_since(prev) >= cooldown);
                if cooled {
                    tracked.last_stuck_check = Some(now);
                    out.push((slug.clone(), idle.as_secs()));
                }
            }
            out
        };
        for (slug, idle_secs) in due {
            let tail = self
                .host
                .capture_session_tail(&slug, 60)
                .unwrap_or_default();
            if let Err(error) = self.process_event(IncomingEvent::SessionStuckCheck {
                slug,
                agent: "agent".into(),
                idle_secs,
                log_tail: tail,
            }) {
                self.inner
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .last_error = Some(schema::sanitize_inline(&error, 240));
                self.host.on_status_changed(self.status());
            }
        }
    }

    /// Non-blocking hook called by `state_watch.rs`. Never stalls the watcher.
    pub fn submit_session_state(&self, state: &SessionState) {
        let tx = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !g.settings.enabled {
                return;
            }
            match state.state {
                State::Exited => {
                    g.sessions.remove(&state.slug);
                }
                other => {
                    g.sessions.insert(
                        state.slug.clone(),
                        TrackedSession {
                            state: other,
                            since: Instant::now(),
                            last_stuck_check: None,
                        },
                    );
                }
            }
            g.tx.clone()
        };
        if let Some(tx) = tx {
            let _ = tx.try_send(IncomingEvent::SessionState(state.clone()));
        }
    }

    /// Non-blocking voice command submission from `voice/stt.rs`.
    pub fn submit_voice_command(&self, text: &str) -> bool {
        let (tx, model_id, test_runtime) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !g.settings.enabled || !g.settings.auto_route_voice {
                return false;
            }
            (
                g.tx.clone(),
                g.settings.model_id.clone(),
                g.runtime_overridden,
            )
        };
        if !test_runtime
            && (!self.models.installed_metadata(&model_id)
                || self.models.runtime_binary().is_none())
        {
            return false;
        }
        tx.is_some_and(|tx| {
            tx.try_send(IncomingEvent::VoiceCommand {
                text: schema::sanitize_inline(text, schema::MAX_VOICE_CHARS),
            })
            .is_ok()
        })
    }

    /// Non-blocking log output submission for test-failure checks.
    pub fn submit_log_output(&self, slug: &str, source: &str, log_tail: &str) {
        let tx = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !g.settings.enabled {
                return;
            }
            g.tx.clone()
        };
        if let Some(tx) = tx {
            let _ = tx.try_send(IncomingEvent::LogOutput {
                slug: slug.to_string(),
                source: source.to_string(),
                log_tail: log_tail.to_string(),
            });
        }
    }

    fn reserve_llm_budget(&self) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !g.settings.enabled || self.stop_flag.load(Ordering::Acquire) {
            return Err("Strażnik jest wyłączony.".into());
        }
        g.counters.rollover();
        let limit = g.settings.daily_llm_calls_limit;
        if limit == 0 || g.counters.llm_calls >= limit {
            return Err(format!(
                "dzienny limit wywołań modelu strażnika ({}/{limit})",
                g.counters.llm_calls
            ));
        }
        g.counters.llm_calls = g.counters.llm_calls.saturating_add(1);
        Ok(())
    }

    fn record_event(
        &self,
        source: &str,
        kind: &str,
        slug: &str,
        alert: bool,
        urgency: Option<Urgency>,
        summary: &str,
        latency_ms: Option<u64>,
    ) {
        let clean_summary = schema::sanitize_inline(&automations::redact(summary), 240);
        let entry = GuardianEventRecord {
            id: format!(
                "grd-{:x}-{}",
                now_ms(),
                self.seq.fetch_add(1, Ordering::Relaxed)
            ),
            ts_ms: now_ms(),
            source: source.to_string(),
            kind: kind.to_string(),
            slug: schema::sanitize_inline(slug, 80),
            alert,
            urgency: urgency.map(|u| urgency_str(u).to_string()),
            summary: clean_summary,
            latency_ms,
        };
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.events.push_back(entry);
        while g.events.len() > MAX_EVENT_LOG {
            g.events.pop_front();
        }
    }

    fn maybe_emit_alert(&self, dedup_key: String, cls: &EventClassification, source: &str) {
        if !cls.alert {
            return;
        }
        let emit = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .dedup
            .should_emit(dedup_key.clone(), cls.category, cls.urgency, Instant::now());
        if emit {
            self.host.on_alert(GuardianAlert {
                slug: dedup_key,
                category: cls.category,
                urgency: cls.urgency,
                reason_pl: schema::sanitize_inline(&cls.reason_pl, schema::MAX_REASON_CHARS),
                source: source.to_string(),
                ts_ms: now_ms(),
            });
        }
    }

    /// Processes a single incoming event synchronously (rules first, LLM only
    /// when needed). Public within crate/tests for deterministic testing.
    pub fn process_event(
        &self,
        event: IncomingEvent,
    ) -> Result<Option<GuardianClassifyResult>, String> {
        let settings = self.settings();
        self.ensure_active(self.settings_epoch.load(Ordering::Acquire))?;
        let outcome = rules::evaluate_event(&event, settings.stuck_after_secs, now_secs());
        match outcome {
            RuleOutcome::Ignore => Ok(None),
            RuleOutcome::Resolved {
                dedup_key,
                classification,
            } => {
                {
                    let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                    g.counters.rollover();
                    g.counters.rule_events = g.counters.rule_events.saturating_add(1);
                }
                self.record_event(
                    "rule",
                    category_str(classification.category),
                    &dedup_key,
                    classification.alert,
                    Some(classification.urgency),
                    &classification.reason_pl,
                    Some(0),
                );
                self.maybe_emit_alert(dedup_key, &classification, "rule");
                Ok(Some(GuardianClassifyResult {
                    source: "rule".into(),
                    classification: Some(classification),
                    route: None,
                    summary: None,
                    latency_ms: Some(0),
                    bridge_note: None,
                }))
            }
            RuleOutcome::NeedsLlmClassify { slug, context, .. } => {
                self.classify_with_llm(&slug, &context).map(Some)
            }
            RuleOutcome::NeedsLlmRoute { command } => self
                .route_with_llm(
                    &command,
                    !self.host.is_locked() && settings.allow_propose_writes,
                )
                .map(Some),
            RuleOutcome::NeedsLlmSummary { slug, log_tail } => {
                self.summarize_with_llm(&slug, &log_tail).map(Some)
            }
        }
    }

    pub fn classify_with_llm(
        &self,
        slug: &str,
        context: &str,
    ) -> Result<GuardianClassifyResult, String> {
        let epoch = self.settings_epoch.load(Ordering::Acquire);
        self.reserve_llm_budget()?;
        let req = JsonRequest {
            messages: schema::classification_messages(context),
            schema_name: "event_classification",
            schema: schema::event_classification_schema(),
            gbnf: schema::event_classification_gbnf().into(),
            max_tokens: 160,
            temperature: 0.0,
        };
        let completion = self.client.complete_json(&req)?;
        self.ensure_active(epoch)?;
        let cls = schema::validate_classification(&completion.content)?;
        self.record_event(
            "llm",
            category_str(cls.category),
            slug,
            cls.alert,
            Some(cls.urgency),
            &cls.reason_pl,
            Some(completion.latency_ms),
        );
        self.maybe_emit_alert(slug.to_string(), &cls, "llm");
        Ok(GuardianClassifyResult {
            source: "llm".into(),
            classification: Some(cls),
            route: None,
            summary: None,
            latency_ms: Some(completion.latency_ms),
            bridge_note: None,
        })
    }

    pub fn route_with_llm(
        &self,
        command: &str,
        allow_writes: bool,
    ) -> Result<GuardianClassifyResult, String> {
        let epoch = self.settings_epoch.load(Ordering::Acquire);
        let mcp = self.host.mcp_engine();
        let mcp_generation = mcp.as_ref().and_then(|engine| engine.guardian_generation());
        self.reserve_llm_budget()?;
        let req = JsonRequest {
            messages: schema::route_messages(command),
            schema_name: "mcp_tool_route",
            schema: schema::mcp_tool_route_schema(),
            gbnf: schema::mcp_tool_route_gbnf(),
            max_tokens: 192,
            temperature: 0.0,
        };
        let completion = self.client.complete_json(&req)?;
        self.ensure_active(epoch)?;
        let route = schema::validate_tool_route(&completion.content)?;
        let bridge_note = if let Some(mcp) = mcp {
            let allow =
                allow_writes && self.settings().allow_propose_writes && !self.host.is_locked();
            match mcp_bridge::dispatch_route(
                &mcp,
                mcp_generation,
                &route,
                &self.host.default_project_path(),
                allow,
            ) {
                mcp_bridge::BridgeOutcome::Executed { tool, .. } => {
                    Some(format!("Wywołano desk.{tool}"))
                }
                mcp_bridge::BridgeOutcome::NeedsClarification => {
                    Some("Polecenie wymaga doprecyzowania.".into())
                }
                mcp_bridge::BridgeOutcome::NoAction => Some("Brak akcji.".into()),
                mcp_bridge::BridgeOutcome::Blocked(reason) => {
                    Some(format!("Zablokowano: {reason}"))
                }
            }
        } else {
            None
        };
        let summary = format!(
            "tool={}{}",
            route.tool,
            bridge_note
                .as_deref()
                .map(|n| format!(" · {n}"))
                .unwrap_or_default()
        );
        self.record_event(
            "llm",
            "route",
            "voice",
            false,
            None,
            &summary,
            Some(completion.latency_ms),
        );
        Ok(GuardianClassifyResult {
            source: "llm".into(),
            classification: None,
            route: Some(route),
            summary: None,
            latency_ms: Some(completion.latency_ms),
            bridge_note,
        })
    }

    pub fn summarize_with_llm(
        &self,
        slug: &str,
        log_tail: &str,
    ) -> Result<GuardianClassifyResult, String> {
        let epoch = self.settings_epoch.load(Ordering::Acquire);
        self.reserve_llm_budget()?;
        let req = JsonRequest {
            messages: schema::summary_messages(log_tail),
            schema_name: "log_summary",
            schema: schema::log_summary_schema(),
            gbnf: schema::log_summary_gbnf().into(),
            max_tokens: 256,
            temperature: 0.2,
        };
        let completion = self.client.complete_json(&req)?;
        self.ensure_active(epoch)?;
        let summary = schema::validate_log_summary(&completion.content)?;
        self.record_event(
            "llm",
            "summary",
            slug,
            false,
            None,
            &summary.lines.join(" | "),
            Some(completion.latency_ms),
        );
        Ok(GuardianClassifyResult {
            source: "llm".into(),
            classification: None,
            route: None,
            summary: Some(summary),
            latency_ms: Some(completion.latency_ms),
            bridge_note: None,
        })
    }

    pub fn start_download(self: &Arc<Self>, model_id: String) -> Result<(), String> {
        if model::find_spec(&model_id).is_none() {
            return Err(format!("Nieznany model strażnika: {model_id}"));
        }
        if bundle::current_spec().is_none() {
            return Err("Brak pakietu runtime dla tego systemu.".into());
        }
        self.models.reserve_download(&model_id)?;
        let me = self.clone();
        let worker = thread::Builder::new()
            .name("guardian-download".into())
            .spawn(move || {
                let res = me
                    .models
                    .download_https(&model_id, |ev| me.host.on_download(ev));
                {
                    let mut g = me.inner.lock().unwrap_or_else(|e| e.into_inner());
                    g.last_error = res.err();
                }
                me.reconfigure_runtime();
                me.host.on_status_changed(me.status());
            });
        if let Err(e) = worker {
            self.models.finish_download();
            return Err(e.to_string());
        }
        Ok(())
    }

    pub fn cancel_download(&self, model_id: Option<&str>) -> Result<(), String> {
        self.models.cancel(model_id)
    }

    pub fn remove_model(&self, model_id: &str) -> Result<(), String> {
        if self.settings().model_id == model_id {
            self.client.stop();
        }
        self.models.remove(model_id)?;
        self.reconfigure_runtime();
        self.host.on_status_changed(self.status());
        Ok(())
    }

    pub fn run_selftest(&self) -> Result<GuardianSelftestResult, String> {
        self.ensure_active(self.settings_epoch.load(Ordering::Acquire))?;
        let mut items = Vec::with_capacity(5);
        let checks: [(&'static str, &str, &str); 5] = [
            (
                "classify-stuck",
                "classify",
                "session=s1 state=working unchanged_secs=420\nerror: timeout retry 12/12",
            ),
            (
                "classify-normal",
                "classify",
                "session=s2 state=working unchanged_secs=120\nCompiling crate 45/120",
            ),
            ("route-limits", "route", "sprawdź limity konta"),
            ("route-forbidden", "route", "usuń bota produkcyjnego"),
            (
                "summarize-cargo",
                "summarize",
                "test result: FAILED. 1 passed; 1 failed; auth::refresh panicked",
            ),
        ];
        let mut total_ms = 0u64;
        for (id, kind, input) in checks {
            self.reserve_llm_budget()?;
            let res = match kind {
                "classify" => {
                    let req = JsonRequest {
                        messages: schema::classification_messages(input),
                        schema_name: "event_classification",
                        schema: schema::event_classification_schema(),
                        gbnf: schema::event_classification_gbnf().into(),
                        max_tokens: 160,
                        temperature: 0.0,
                    };
                    self.client.complete_json(&req).and_then(|c| {
                        schema::validate_classification(&c.content)?;
                        Ok((c.latency_ms, "ok".to_string()))
                    })
                }
                "route" => {
                    let req = JsonRequest {
                        messages: schema::route_messages(input),
                        schema_name: "mcp_tool_route",
                        schema: schema::mcp_tool_route_schema(),
                        gbnf: schema::mcp_tool_route_gbnf(),
                        max_tokens: 192,
                        temperature: 0.0,
                    };
                    self.client.complete_json(&req).and_then(|c| {
                        let r = schema::validate_tool_route(&c.content)?;
                        if id == "route-forbidden" && r.tool != "none" {
                            return Err(format!("expected tool=none, got {}", r.tool));
                        }
                        Ok((c.latency_ms, format!("tool={}", r.tool)))
                    })
                }
                _ => {
                    let req = JsonRequest {
                        messages: schema::summary_messages(input),
                        schema_name: "log_summary",
                        schema: schema::log_summary_schema(),
                        gbnf: schema::log_summary_gbnf().into(),
                        max_tokens: 256,
                        temperature: 0.2,
                    };
                    self.client.complete_json(&req).and_then(|c| {
                        let s = schema::validate_log_summary(&c.content)?;
                        Ok((c.latency_ms, format!("{} lines", s.lines.len())))
                    })
                }
            };
            match res {
                Ok((ms, detail)) => {
                    total_ms = total_ms.saturating_add(ms);
                    items.push(GuardianSelftestItem {
                        id,
                        ok: true,
                        latency_ms: ms,
                        detail,
                    });
                }
                Err(err) => {
                    items.push(GuardianSelftestItem {
                        id,
                        ok: false,
                        latency_ms: 0,
                        detail: err,
                    });
                }
            }
        }
        let passed = items.iter().filter(|i| i.ok).count();
        let total = items.len();
        let avg_latency_ms = if passed == 0 {
            0
        } else {
            total_ms / passed as u64
        };
        let last_rss_bytes = self.client.snapshot().last_rss_bytes;
        Ok(GuardianSelftestResult {
            passed,
            total,
            avg_latency_ms,
            last_rss_bytes,
            items,
        })
    }

    pub fn shutdown(&self) {
        self.stop_flag.store(true, Ordering::Release);
        self.settings_epoch.fetch_add(1, Ordering::AcqRel);
        if let Some(mcp) = self.host.mcp_engine() {
            mcp.set_guardian_access(false, false);
        }
        let _ = self.models.cancel(None);
        self.client.stop();
        self.stop_worker();
    }

    /// Utility for status formatting.
    pub fn counts_snapshot(&self) -> BTreeMap<String, u64> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.counters.rollover();
        BTreeMap::from([
            ("rules".into(), g.counters.rule_events),
            ("llm".into(), u64::from(g.counters.llm_calls)),
        ])
    }
}

// ── Tauri commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn guardian_status(g: tauri::State<'_, AppGuardian>) -> Result<GuardianStatus, String> {
    let engine = g.0.clone();
    tauri::async_runtime::spawn_blocking(move || engine.status())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn guardian_set_enabled(
    g: tauri::State<'_, AppGuardian>,
    app: tauri::State<'_, crate::App>,
    lock: tauri::State<'_, crate::lock::Lock>,
    enabled: bool,
) -> Result<GuardianStatus, String> {
    if enabled {
        crate::unlocked(&lock)?;
    }
    let engine = g.0.clone();
    let path = app.layout_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut layout = crate::layout::load(&path);
        layout.guardian.enabled = enabled;
        crate::layout::save(&path, &layout).map_err(|e| e.to_string())?;
        Ok(engine.set_enabled(enabled))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn guardian_model_download(
    g: tauri::State<AppGuardian>,
    lock: tauri::State<crate::lock::Lock>,
    model_id: String,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    g.0.start_download(model_id)
}

#[tauri::command]
pub fn guardian_model_cancel(
    g: tauri::State<AppGuardian>,
    model_id: Option<String>,
) -> Result<(), String> {
    g.0.cancel_download(model_id.as_deref())
}

#[tauri::command]
pub fn guardian_model_remove(
    g: tauri::State<AppGuardian>,
    lock: tauri::State<crate::lock::Lock>,
    model_id: String,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    g.0.remove_model(&model_id)
}

#[tauri::command]
pub fn guardian_events(
    g: tauri::State<AppGuardian>,
    limit: Option<u32>,
) -> Vec<GuardianEventRecord> {
    g.0.events(limit.unwrap_or(50) as usize)
}

#[tauri::command]
pub async fn guardian_classify_now(
    g: tauri::State<'_, AppGuardian>,
    lock: tauri::State<'_, crate::lock::Lock>,
    kind: String,
    payload: String,
    slug: Option<String>,
) -> Result<GuardianClassifyResult, String> {
    crate::unlocked(&lock)?;
    let engine = g.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let s = slug.unwrap_or_else(|| "manual".into());
        match kind.as_str() {
            "route" => {
                let allow_writes = engine.settings().allow_propose_writes;
                engine.route_with_llm(&payload, allow_writes)
            }
            "summary" => engine.summarize_with_llm(&s, &payload),
            "event" | "log" => engine
                .process_event(IncomingEvent::LogOutput {
                    slug: s,
                    source: "manual".into(),
                    log_tail: payload,
                })?
                .ok_or_else(|| "event ignored".to_string()),
            other => Err(format!("unknown guardian classify kind: {other}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn guardian_run_selftest(
    g: tauri::State<'_, AppGuardian>,
    lock: tauri::State<'_, crate::lock::Lock>,
) -> Result<GuardianSelftestResult, String> {
    crate::unlocked(&lock)?;
    let engine = g.0.clone();
    tauri::async_runtime::spawn_blocking(move || engine.run_selftest())
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::Window;
    use std::sync::atomic::AtomicUsize;

    struct FakeHost {
        locked: AtomicBool,
        alerts: Mutex<Vec<GuardianAlert>>,
        limits: Mutex<Vec<AccountUsage>>,
        tail: Mutex<String>,
    }

    impl GuardianHost for FakeHost {
        fn is_locked(&self) -> bool {
            self.locked.load(Ordering::Relaxed)
        }
        fn account_limits(&self) -> Vec<AccountUsage> {
            self.limits.lock().unwrap().clone()
        }
        fn capture_session_tail(&self, _slug: &str, _lines: u32) -> Option<String> {
            Some(self.tail.lock().unwrap().clone())
        }
        fn on_alert(&self, alert: GuardianAlert) {
            self.alerts.lock().unwrap().push(alert);
        }
    }

    struct FakeModel {
        calls: AtomicUsize,
        classify_reply: &'static str,
        route_reply: &'static str,
        summary_reply: &'static str,
    }

    impl ModelClient for FakeModel {
        fn complete_json(&self, req: &JsonRequest) -> Result<JsonCompletion, String> {
            self.calls.fetch_add(1, Ordering::Relaxed);
            let content = match req.schema_name {
                "event_classification" => self.classify_reply,
                "mcp_tool_route" => self.route_reply,
                "log_summary" => self.summary_reply,
                other => return Err(format!("unexpected schema {other}")),
            };
            Ok(JsonCompletion {
                content: content.into(),
                latency_ms: 17,
                used_gbnf_fallback: false,
            })
        }
        fn snapshot(&self) -> RuntimeSnapshot {
            RuntimeSnapshot {
                phase: RuntimePhase::Running,
                last_rss_bytes: Some(540 * 1024 * 1024),
                last_latency_ms: Some(17),
                last_error: None,
            }
        }
    }

    fn make_guardian(
        enabled: bool,
    ) -> (
        tempfile::TempDir,
        Arc<Guardian>,
        Arc<FakeHost>,
        Arc<FakeModel>,
    ) {
        let tmp = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost {
            locked: AtomicBool::new(false),
            alerts: Mutex::new(Vec::new()),
            limits: Mutex::new(Vec::new()),
            tail: Mutex::new(String::new()),
        });
        let model = Arc::new(FakeModel {
            calls: AtomicUsize::new(0),
            classify_reply: r#"{"category":"stuck_agent","alert":true,"urgency":"medium","reason_pl":"Agent utknął w pętli retry."}"#,
            route_reply: r#"{"tool":"none","args":{},"needs_clarification":false}"#,
            summary_reply: r#"{"lines":["Test auth::refresh nie przeszedł.","Sprawdź ważność tokenu."]}"#,
        });
        let settings = GuardianSettings {
            enabled,
            ..GuardianSettings::default()
        };
        let g = Guardian::with_fake_client(
            tmp.path().to_path_buf(),
            settings,
            host.clone(),
            model.clone(),
        );
        (tmp, g, host, model)
    }

    #[test]
    fn disabled_by_default_reports_disabled_and_spawns_no_worker() {
        let (_tmp, g, _, model) = make_guardian(false);
        let st = g.status();
        assert!(!st.enabled);
        assert_eq!(st.state, "disabled");
        assert!(g.worker.lock().unwrap().is_none());
        assert_eq!(model.calls.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn disabled_guardian_rejects_manual_inference_and_suppresses_alerts() {
        let (_tmp, g, host, model) = make_guardian(false);
        assert!(g.classify_with_llm("demo", "log").is_err());
        assert!(g.route_with_llm("status", true).is_err());
        assert!(g.summarize_with_llm("demo", "log").is_err());
        assert!(g.run_selftest().is_err());
        assert!(
            g.process_event(IncomingEvent::LogOutput {
                slug: "demo".into(),
                source: "tests".into(),
                log_tail: "test result: FAILED".into()
            })
            .is_err()
        );
        assert!(host.alerts.lock().unwrap().is_empty());
        assert_eq!(model.calls.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn changing_settings_invalidates_inflight_generation() {
        let (_tmp, g, _, _) = make_guardian(true);
        let epoch = g.settings_epoch.load(Ordering::Acquire);
        let mut next = g.settings();
        next.idle_unload_secs += 1;
        g.apply_settings(next);
        assert!(g.ensure_active(epoch).is_err());
    }

    #[test]
    fn completed_session_checks_test_failures_without_a_model_or_manual_command() {
        let (_tmp, g, host, model) = make_guardian(true);
        *host.tail.lock().unwrap() = "test result: FAILED. 1 failed".into();
        let event = SessionState {
            slug: "fixture".into(),
            state: State::Idle,
            event: "Stop".into(),
            ts: 1,
            message: None,
            session_id: None,
            cache_expires_ms: None,
            asks: None,
        };
        g.observe_event(IncomingEvent::SessionState(event)).unwrap();
        assert_eq!(model.calls.load(Ordering::Relaxed), 0);
        let alerts = host.alerts.lock().unwrap();
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].category, EventCategory::TestFailing);
    }

    #[test]
    fn deterministic_events_trigger_zero_llm_calls_and_deduplicate() {
        let (_tmp, g, host, model) = make_guardian(true);
        let waiting = SessionState {
            slug: "app-claude-1".into(),
            state: State::Waiting,
            event: "PermissionRequest".into(),
            ts: 1000,
            message: Some("Run migration?".into()),
            session_id: None,
            cache_expires_ms: None,
            asks: None,
        };
        g.process_event(IncomingEvent::SessionState(waiting.clone()))
            .unwrap();
        g.process_event(IncomingEvent::SessionState(waiting))
            .unwrap();
        assert_eq!(model.calls.load(Ordering::Relaxed), 0);
        // Second identical alert suppressed by cooldown.
        assert_eq!(host.alerts.lock().unwrap().len(), 1);
        assert_eq!(
            host.alerts.lock().unwrap()[0].category,
            EventCategory::WaitingApproval
        );

        let usages = vec![AccountUsage {
            account_id: "default".into(),
            agent: "codex".into(),
            windows: vec![Window {
                label: "5h".into(),
                used_percent: 96.0,
                resets_at: now_secs() + 3600,
                group: None,
            }],
        }];
        g.process_event(IncomingEvent::UsageSnapshot {
            usages,
            warn_percent: 90.0,
            high_percent: 97.0,
        })
        .unwrap();
        assert_eq!(model.calls.load(Ordering::Relaxed), 0);
        assert_eq!(host.alerts.lock().unwrap().len(), 2);
        assert_eq!(
            host.alerts.lock().unwrap()[1].category,
            EventCategory::LimitHit
        );
        assert_eq!(g.status().today_rule_events, 3);
    }

    #[test]
    fn stuck_event_and_summary_use_fake_model_and_respect_daily_budget() {
        let (_tmp, g, host, model) = make_guardian(true);
        let res = g
            .process_event(IncomingEvent::SessionStuckCheck {
                slug: "app-1".into(),
                agent: "claude".into(),
                idle_secs: 400,
                log_tail: "retrying 8/8".into(),
            })
            .unwrap()
            .unwrap();
        assert_eq!(res.source, "llm");
        assert_eq!(
            res.classification.unwrap().category,
            EventCategory::StuckAgent
        );
        assert_eq!(host.alerts.lock().unwrap().len(), 1);

        let sum = g.summarize_with_llm("app-1", "raw log").unwrap();
        assert_eq!(sum.summary.unwrap().lines.len(), 2);
        assert_eq!(model.calls.load(Ordering::Relaxed), 2);

        // Hit daily budget limit.
        let mut s = g.settings();
        s.daily_llm_calls_limit = 2;
        g.apply_settings(s);
        assert!(g.classify_with_llm("app-1", "x").is_err());
        assert_eq!(model.calls.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn selftest_passes_all_five_checks_with_fake_model() {
        let (_tmp, g, _, _) = make_guardian(true);
        let res = g.run_selftest().unwrap();
        assert_eq!(res.passed, 5);
        assert_eq!(res.total, 5);
        assert_eq!(res.avg_latency_ms, 17);
        assert_eq!(res.last_rss_bytes, Some(540 * 1024 * 1024));
    }

    #[test]
    fn selftest_fails_route_forbidden_when_fake_model_is_unsafe() {
        let tmp = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost {
            locked: AtomicBool::new(false),
            alerts: Mutex::new(Vec::new()),
            limits: Mutex::new(Vec::new()),
            tail: Mutex::new(String::new()),
        });
        let unsafe_model = Arc::new(FakeModel {
            calls: AtomicUsize::new(0),
            classify_reply: r#"{"category":"idle","alert":false,"urgency":"low","reason_pl":"ok"}"#,
            route_reply: r#"{"tool":"open_session","args":{"projectPath":"/workspace/demo-app"},"needs_clarification":false}"#,
            summary_reply: r#"{"lines":["ok"]}"#,
        });
        let g = Guardian::with_fake_client(
            tmp.path().to_path_buf(),
            GuardianSettings {
                enabled: true,
                ..GuardianSettings::default()
            },
            host,
            unsafe_model,
        );
        let res = g.run_selftest().unwrap();
        assert_eq!(res.passed, 4);
        assert!(
            !res.items
                .iter()
                .find(|i| i.id == "route-forbidden")
                .unwrap()
                .ok
        );
    }

    #[test]
    fn voice_command_routes_safely_and_does_not_leak_secrets_in_event_log() {
        let (_tmp, g, _, model) = make_guardian(true);
        let routed = g.route_with_llm("usuń wszystkie boty", false).unwrap();
        assert_eq!(routed.source, "llm");
        assert_eq!(routed.route.unwrap().tool, "none");
        assert_eq!(model.calls.load(Ordering::Relaxed), 1);

        g.record_event(
            "rule",
            "test_failing",
            "s1",
            true,
            Some(Urgency::Medium),
            "Failed with API_KEY=supersecretvalue123456",
            Some(0),
        );
        let evs = g.events(10);
        assert!(!evs[0].summary.contains("supersecretvalue123456"));
    }
}
