//! Per-conversation persistent history stored as owner-only atomic sharded JSON
//! files in `<support_dir>/chat-history/<sha256(id)>/` (with transparent read
//! and upgrade of v1 single-file `<sha256(id)>.json` records).
//!
//! Layout per conversation:
//! - `<hash>/meta.json` (`0600`): lightweight metadata, recovery cursor, and ordered chunk descriptors.
//! - `<hash>/chunk-<id:06>.json` (`0600`): up to 200 turns per chunk.
//!   Adding a turn to a 5,000-turn conversation only reads/writes the last chunk + `meta.json`,
//!   and prepending recovered turns writes new chunks without rewriting existing ones.
//!
//! Security boundary:
//! - Only invoked from Desk's own windows (`main` and `session-*`).
//! - Never exposed via MCP (`mcp.rs`) or the paired phone server (`phone.rs` / `remote.rs`).
//! - Refuses all reads, listings, copies, deletes, stats and transcript recovery while Desk is
//!   locked (`unlocked(&lock)`).
//! - Allows `chat_history_write` and `chat_history_patch_meta` from Desk's own windows even while
//!   Desk is locked, because agents keep answering while the owner is away and must never lose turns.
//! - Temporary conversations (`meta.temporary == true`) are never persisted.
//! - Directories are `0700` and every file is written atomically with `0600` on Unix.

mod recovery;

use crate::accounts::{self, Account, write_atomic};
use crate::chat::unlocked;
use crate::{env, lock};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const FOLDER: &str = "chat-history";
const INDEX_FILE: &str = "index.json";
const META_FILE: &str = "meta.json";
const FLUSH_EVENT: &str = "chat-history://flush";
const FLUSH_WAIT: Duration = Duration::from_secs(2);
const FLUSH_DEDUP_WINDOW: Duration = Duration::from_secs(5);
const SCHEMA_VERSION: u32 = 2;
const CHUNK_SIZE: usize = 200;
const MAX_ID_BYTES: usize = 256;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn default_version() -> u32 {
    SCHEMA_VERSION
}

fn deserialize_some<'de, T, D>(deserializer: D) -> Result<Option<T>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

pub(crate) fn allowed_webview(label: &str) -> bool {
    label == "main" || label.starts_with("session-")
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_ID_BYTES || id.chars().any(char::is_control) {
        return Err("invalid conversation id".into());
    }
    Ok(())
}

fn sha256_hex(input: &str) -> String {
    Sha256::digest(input.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis().min(i64::MAX as u128) as i64)
}

fn is_temporary_meta(meta: &Value) -> bool {
    meta.get("temporary").and_then(Value::as_bool) == Some(true)
}

fn ensure_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn set_file_private(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn turn_id(turn: &Value) -> Option<&str> {
    turn.get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn turn_time(turn: &Value) -> Option<i64> {
    turn.get("at").and_then(Value::as_i64)
}

fn default_kind_for_id(id: &str) -> String {
    if id.starts_with("bot:") {
        "bot".into()
    } else if id.starts_with("seschat:") {
        "tile".into()
    } else {
        "loose".into()
    }
}

/// Settings for a record that is written anew. `sources`, the best first: a later one only adds what is still missing.
/// What follows from the id and the folder is always there, because a chat without it cannot be shown.
fn rescued_meta(id: &str, cwd: Option<&str>, sources: &[Option<&Value>]) -> Value {
    let mut out = serde_json::Map::new();
    for source in sources.iter().flatten().filter_map(|v| v.as_object()) {
        for (key, value) in source {
            out.entry(key.clone()).or_insert_with(|| value.clone());
        }
    }
    let empty = |out: &serde_json::Map<String, Value>, key: &str| {
        out.get(key).and_then(Value::as_str).is_none_or(str::is_empty)
    };
    if let Some(slug) = id.strip_prefix("seschat:")
        && empty(&out, "tile")
    {
        out.insert("tile".into(), slug.into());
    }
    if let Some(cwd) = cwd.filter(|c| !c.is_empty())
        && empty(&out, "cwd")
    {
        out.insert("cwd".into(), cwd.into());
    }
    Value::Object(out)
}

fn is_corrupt_backup_name(name: &str) -> bool {
    name.contains(".corrupt-")
}

/// Progress of read-only recovery from an agent's own transcript file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveredState {
    pub session_id: String,
    /// Byte offset in the agent transcript up to which earlier turns have been imported.
    /// `0` together with `complete == true` means the whole transcript has been covered.
    pub byte_offset: u64,
    pub complete: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
}

/// Full conversation payload exchanged over IPC (and legacy v1 on-disk format).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConversation {
    #[serde(default = "default_version")]
    pub version: u32,
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub meta: Value,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub usage: Option<Value>,
    #[serde(default)]
    pub turns: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carry_over: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_from: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovered: Option<RecoveredState>,
    #[serde(default)]
    pub updated_at: i64,
}

/// Descriptor for one chunk file (`chunk-<id:06>.json`) stored inside `<hash>/meta.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkMeta {
    id: u64,
    count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_at: Option<i64>,
    #[serde(default)]
    byte_size: u64,
}

/// Lightweight per-conversation metadata stored in `<hash>/meta.json` (never holds turn bodies).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConversationMeta {
    #[serde(default = "default_version")]
    version: u32,
    id: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    meta: Value,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    usage: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owner: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    carry_over: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    move_from: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recovered: Option<RecoveredState>,
    #[serde(default)]
    updated_at: i64,
    #[serde(default)]
    next_chunk_id: u64,
    #[serde(default)]
    chunks: Vec<ChunkMeta>,
}

impl ConversationMeta {
    fn from_record(record: &StoredConversation) -> Self {
        Self {
            version: SCHEMA_VERSION,
            id: record.id.clone(),
            kind: record.kind.clone(),
            meta: record.meta.clone(),
            session_id: record.session_id.clone(),
            usage: record.usage.clone(),
            owner: record.owner.clone(),
            carry_over: record.carry_over,
            move_from: record.move_from.clone(),
            cwd: record.cwd.clone(),
            recovered: record.recovered.clone(),
            updated_at: if record.updated_at == 0 {
                now_ms()
            } else {
                record.updated_at
            },
            next_chunk_id: 0,
            chunks: Vec::new(),
        }
    }

    fn total_turns(&self) -> usize {
        self.chunks.iter().map(|c| c.count).sum()
    }

    fn total_chunk_bytes(&self) -> u64 {
        self.chunks
            .iter()
            .fold(0u64, |acc, c| acc.saturating_add(c.byte_size))
    }

    fn first_turn_at(&self) -> Option<i64> {
        self.chunks.iter().find_map(|c| c.first_at)
    }

    fn last_turn_at(&self) -> Option<i64> {
        self.chunks.iter().rev().find_map(|c| c.last_at)
    }
}

/// Lightweight metadata entry stored in `index.json` (never holds turn bodies).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryIndexEntry {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub meta: Value,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub usage: Option<Value>,
    pub at: i64,
    pub turn_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_turn_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carry_over: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_from: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default)]
    pub recovered_complete: bool,
    #[serde(default)]
    pub has_more_in_transcript: bool,
    #[serde(default)]
    pub byte_size: u64,
    pub updated_at: i64,
}

/// Windowed slice of one conversation returned to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryPage {
    pub id: String,
    pub kind: String,
    pub meta: Value,
    pub session_id: Option<String>,
    pub usage: Option<Value>,
    pub turns: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub carry_over: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_from: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub start_offset: usize,
    pub total_turns: usize,
    pub has_more: bool,
    pub has_more_in_transcript: bool,
    pub recovered_complete: bool,
    pub updated_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corrupt_path: Option<String>,
}

/// Metadata-only update that preserves existing turns on disk untouched.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaPatch {
    pub kind: Option<String>,
    pub meta: Option<Value>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub session_id: Option<Option<String>>,
    pub usage: Option<Value>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub owner: Option<Option<Value>>,
    pub carry_over: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub move_from: Option<Option<Value>>,
    pub cwd: Option<String>,
}

/// Request to recover missing earlier turns from an agent's own transcript (read-only).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverRequest {
    pub id: String,
    pub agent: String,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    pub session_id: String,
    #[serde(default)]
    pub older_chunk: bool,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub repair_corrupt: bool,
    /// Settings of the conversation as the window knows them, for a record that has to be written anew.
    #[serde(default)]
    pub meta: Option<Value>,
}

/// Outcome of read-only transcript recovery.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverResult {
    pub prepended_turns: Vec<Value>,
    pub added_total: usize,
    pub total_turns: usize,
    pub start_offset: usize,
    pub has_more_on_disk: bool,
    pub has_more_in_transcript: bool,
    pub complete: bool,
    pub found_transcript: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quarantined_path: Option<String>,
}

fn empty_recover_result(
    total_turns: usize,
    has_more_in_transcript: bool,
    complete: bool,
    found_transcript: bool,
) -> RecoverResult {
    RecoverResult {
        prepended_turns: Vec::new(),
        added_total: 0,
        total_turns,
        start_offset: 0,
        has_more_on_disk: false,
        has_more_in_transcript,
        complete,
        found_transcript,
        quarantined_path: None,
    }
}

/// Disk-usage summary for optional owner-initiated cleanup (read-only; never deletes anything).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryStats {
    pub total_conversations: usize,
    pub total_bytes: u64,
    pub oldest_at: Option<i64>,
    pub older_than_30d_count: usize,
    pub older_than_30d_bytes: u64,
    pub older_than_90d_count: usize,
    pub older_than_90d_bytes: u64,
    pub older_than_180d_count: usize,
    pub older_than_180d_bytes: u64,
}

/// Diagnostic metrics for one write operation (used by tests to verify sharded write costs and quarantine).
#[derive(Debug, Clone, Default)]
pub struct WriteMetrics {
    pub bytes_written: u64,
    pub chunks_written: usize,
    pub chunks_read: usize,
    pub quarantined: Option<PathBuf>,
    pub recovered_turns: usize,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct DiskIndex {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    entries: BTreeMap<String, ChatHistoryIndexEntry>,
}

fn index_entry_of_meta(meta: &ConversationMeta, meta_bytes: u64) -> ChatHistoryIndexEntry {
    let created_at = meta
        .meta
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or(meta.updated_at);
    let first_turn_at = meta.first_turn_at();
    let at = meta.last_turn_at().unwrap_or(created_at);
    let recovered_complete = meta.recovered.as_ref().is_some_and(|r| r.complete);
    let has_more_in_transcript = meta
        .recovered
        .as_ref()
        .is_some_and(|r| !r.complete && r.byte_offset > 0);
    ChatHistoryIndexEntry {
        id: meta.id.clone(),
        kind: meta.kind.clone(),
        meta: meta.meta.clone(),
        session_id: meta.session_id.clone(),
        usage: meta.usage.clone(),
        at,
        turn_count: meta.total_turns(),
        first_turn_at,
        owner: meta.owner.clone(),
        carry_over: meta.carry_over,
        move_from: meta.move_from.clone(),
        cwd: meta.cwd.clone(),
        recovered_complete,
        has_more_in_transcript,
        byte_size: meta.total_chunk_bytes().saturating_add(meta_bytes),
        updated_at: meta.updated_at,
    }
}

fn index_entry_of_legacy(record: &StoredConversation, byte_size: u64) -> ChatHistoryIndexEntry {
    let created_at = record
        .meta
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or(record.updated_at);
    let first_turn_at = record.turns.first().and_then(turn_time);
    let at = record
        .turns
        .last()
        .and_then(turn_time)
        .unwrap_or(created_at);
    let recovered_complete = record.recovered.as_ref().is_some_and(|r| r.complete);
    let has_more_in_transcript = record
        .recovered
        .as_ref()
        .is_some_and(|r| !r.complete && r.byte_offset > 0);
    ChatHistoryIndexEntry {
        id: record.id.clone(),
        kind: record.kind.clone(),
        meta: record.meta.clone(),
        session_id: record.session_id.clone(),
        usage: record.usage.clone(),
        at,
        turn_count: record.turns.len(),
        first_turn_at,
        owner: record.owner.clone(),
        carry_over: record.carry_over,
        move_from: record.move_from.clone(),
        cwd: record.cwd.clone(),
        recovered_complete,
        has_more_in_transcript,
        byte_size,
        updated_at: record.updated_at,
    }
}

fn structural_meta_changed(prev: Option<&ChatHistoryIndexEntry>, next: &ChatHistoryIndexEntry) -> bool {
    let Some(prev) = prev else {
        return true;
    };
    prev.kind != next.kind
        || prev.meta != next.meta
        || prev.session_id != next.session_id
        || prev.owner != next.owner
        || prev.carry_over != next.carry_over
        || prev.move_from != next.move_from
        || prev.cwd != next.cwd
        || prev.recovered_complete != next.recovered_complete
        || prev.has_more_in_transcript != next.has_more_in_transcript
}

fn apply_patch_meta(meta: &mut ConversationMeta, patch: MetaPatch) -> Result<(), String> {
    if let Some(m) = patch.meta {
        if is_temporary_meta(&m) {
            return Err("temporary conversations are not stored".into());
        }
        meta.meta = m;
    }
    if let Some(kind) = patch.kind {
        meta.kind = kind;
    }
    if let Some(session_id) = patch.session_id {
        if meta.session_id != session_id {
            // Session changed: any prior transcript cursor belongs to the old session.
            meta.recovered = None;
        }
        meta.session_id = session_id;
    }
    if let Some(usage) = patch.usage {
        meta.usage = Some(usage);
    }
    if let Some(owner) = patch.owner {
        meta.owner = owner;
    }
    if let Some(carry_over) = patch.carry_over {
        meta.carry_over = if carry_over { Some(true) } else { None };
    }
    if let Some(move_from) = patch.move_from {
        meta.move_from = move_from;
    }
    if let Some(cwd) = patch.cwd {
        meta.cwd = Some(cwd);
    }
    meta.updated_at = now_ms();
    Ok(())
}

/// Merges `existing_tail` (turns on disk starting at the anchor) with `incoming` (the active window's
/// turns). Matching turn IDs take `incoming` (the newest streamed version); any turn present only in
/// `existing_tail` (e.g. written concurrently by another window) is preserved chronologically without
/// duplicating IDs.
fn merge_tail_by_id(existing_tail: Vec<Value>, incoming: Vec<Value>) -> Vec<Value> {
    if existing_tail.is_empty() {
        return incoming;
    }
    if incoming.is_empty() {
        return existing_tail;
    }
    let incoming_ids: HashSet<String> = incoming
        .iter()
        .filter_map(|t| turn_id(t).map(str::to_string))
        .collect();
    let extra: Vec<Value> = existing_tail
        .into_iter()
        .filter(|t| turn_id(t).is_none_or(|id| !incoming_ids.contains(id)))
        .collect();
    if extra.is_empty() {
        return incoming;
    }
    let mut merged = incoming;
    for turn in extra {
        let at = turn_time(&turn).unwrap_or(i64::MAX);
        let pos = merged
            .iter()
            .position(|t| turn_time(t).unwrap_or(0) > at)
            .unwrap_or(merged.len());
        merged.insert(pos, turn);
    }
    merged
}

/// Merges two full turn lists (`older_pref` and `newer_pref`) preserving all unique turn IDs in order.
/// When an ID exists in both lists, `newer_pref`'s copy wins.
fn merge_disjoint_or_overlapping(older_pref: Vec<Value>, newer_pref: Vec<Value>) -> Vec<Value> {
    if older_pref.is_empty() {
        return newer_pref;
    }
    if newer_pref.is_empty() {
        return older_pref;
    }
    let newer_ids: HashSet<String> = newer_pref
        .iter()
        .filter_map(|t| turn_id(t).map(str::to_string))
        .collect();
    let first_newer_at = newer_pref.iter().find_map(turn_time);
    let mut prefix = Vec::new();
    let mut after = Vec::new();
    for turn in older_pref {
        if turn_id(&turn).is_some_and(|id| newer_ids.contains(id)) {
            continue;
        }
        let at = turn_time(&turn);
        match (at, first_newer_at) {
            (Some(a), Some(b)) if a > b => after.push(turn),
            _ => prefix.push(turn),
        }
    }
    let mut out = Vec::with_capacity(prefix.len() + newer_pref.len() + after.len());
    out.extend(prefix);
    out.extend(newer_pref);
    for turn in after {
        let at = turn_time(&turn).unwrap_or(i64::MAX);
        let pos = out
            .iter()
            .position(|t| turn_time(t).unwrap_or(0) > at)
            .unwrap_or(out.len());
        out.insert(pos, turn);
    }
    out
}

fn infer_recovery_hints(record: &StoredConversation) -> (String, Option<String>, Option<String>) {
    let owner_program = record
        .owner
        .as_ref()
        .and_then(|o| o.get("program"))
        .and_then(Value::as_str);
    let owner_agent = record
        .owner
        .as_ref()
        .and_then(|o| o.get("agent"))
        .and_then(Value::as_str);
    let owner_account = record
        .owner
        .as_ref()
        .and_then(|o| o.get("account"))
        .and_then(Value::as_str);
    let meta_program = record
        .meta
        .get("selectedModel")
        .and_then(|m| m.get("program"))
        .and_then(Value::as_str);
    let meta_agent = record
        .meta
        .get("tileAgent")
        .and_then(Value::as_str)
        .or_else(|| {
            record
                .meta
                .get("selectedModel")
                .and_then(|m| m.get("agent"))
                .and_then(Value::as_str)
        });
    let agent = if owner_program == Some("agy") || meta_program == Some("agy") {
        "agy".to_string()
    } else if let Some(a) = owner_agent.or(meta_agent) {
        a.to_string()
    } else {
        "auto".to_string()
    };
    let account = owner_account
        .or_else(|| record.meta.get("account").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let cwd = record
        .cwd
        .as_deref()
        .or_else(|| record.meta.get("cwd").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    (agent, account, cwd)
}

#[derive(Default)]
struct StoreState {
    index: Option<DiskIndex>,
    index_dirty: bool,
}

enum ExistingLoad {
    Missing,
    Sharded(ConversationMeta, u64),
    Legacy(StoredConversation, u64),
}

/// Thread-safe sharded file store for Desk's conversation history.
pub struct ChatHistory {
    dir: PathBuf,
    state: Mutex<StoreState>,
}

impl ChatHistory {
    pub fn new(support_dir: &Path) -> Self {
        Self {
            dir: support_dir.join(FOLDER),
            state: Mutex::new(StoreState::default()),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn chat_dir(&self, id: &str) -> PathBuf {
        self.dir.join(sha256_hex(id))
    }

    fn meta_path(&self, id: &str) -> PathBuf {
        self.chat_dir(id).join(META_FILE)
    }

    fn chunk_path_in(chat_dir: &Path, chunk_id: u64) -> PathBuf {
        chat_dir.join(format!("chunk-{chunk_id:06}.json"))
    }

    /// Legacy v1 single-file path (`<hash>.json`), kept for transparent read/upgrade.
    fn legacy_file_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{}.json", sha256_hex(id)))
    }

    fn index_path(&self) -> PathBuf {
        self.dir.join(INDEX_FILE)
    }

    fn read_meta_raw(path: &Path) -> Result<Option<(ConversationMeta, u64)>, String> {
        let bytes = match fs::read(path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let len = bytes.len() as u64;
        let meta: ConversationMeta =
            serde_json::from_slice(&bytes).map_err(|e| format!("corrupt history meta: {e}"))?;
        Ok(Some((meta, len)))
    }

    fn read_legacy_raw(path: &Path) -> Result<Option<(StoredConversation, u64)>, String> {
        let bytes = match fs::read(path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let len = bytes.len() as u64;
        let record: StoredConversation =
            serde_json::from_slice(&bytes).map_err(|e| format!("corrupt history file: {e}"))?;
        Ok(Some((record, len)))
    }

    fn read_chunk_raw(chat_dir: &Path, chunk_id: u64) -> Result<Vec<Value>, String> {
        let path = Self::chunk_path_in(chat_dir, chunk_id);
        let bytes = fs::read(&path)
            .map_err(|e| format!("corrupt history chunk {}: {e}", path.display()))?;
        serde_json::from_slice::<Vec<Value>>(&bytes)
            .map_err(|e| format!("corrupt history chunk {}: {e}", path.display()))
    }

    fn write_chunk_atomic(chat_dir: &Path, chunk_id: u64, turns: &[Value]) -> Result<ChunkMeta, String> {
        let bytes = serde_json::to_vec(turns).map_err(|e| e.to_string())?;
        let path = Self::chunk_path_in(chat_dir, chunk_id);
        write_atomic(&path, &bytes)?;
        Ok(ChunkMeta {
            id: chunk_id,
            count: turns.len(),
            first_id: turns.first().and_then(turn_id).map(str::to_string),
            last_id: turns.last().and_then(turn_id).map(str::to_string),
            first_at: turns.iter().find_map(turn_time),
            last_at: turns.iter().rev().find_map(turn_time),
            byte_size: bytes.len() as u64,
        })
    }

    fn write_meta_atomic(chat_dir: &Path, meta: &ConversationMeta) -> Result<u64, String> {
        let bytes = serde_json::to_vec(meta).map_err(|e| e.to_string())?;
        write_atomic(&chat_dir.join(META_FILE), &bytes)?;
        Ok(bytes.len() as u64)
    }

    fn corrupt_target_path(&self, id: &str) -> PathBuf {
        let meta_path = self.meta_path(id);
        if meta_path.exists() {
            return meta_path;
        }
        let chat_dir = self.chat_dir(id);
        if chat_dir.exists() {
            return chat_dir;
        }
        let legacy = self.legacy_file_path(id);
        if legacy.exists() {
            return legacy;
        }
        chat_dir
    }

    /// Moves a corrupt conversation directory or legacy file aside under `<hash>.corrupt-<ts>`
    /// so damaged data is NEVER deleted.
    fn quarantine_corrupt(&self, id: &str) -> Option<PathBuf> {
        let hash = sha256_hex(id);
        let ts = now_ms();
        let dir_path = self.chat_dir(id);
        if dir_path.exists() {
            for attempt in 0u32..100 {
                let suffix = if attempt == 0 {
                    format!("{hash}.corrupt-{ts}")
                } else {
                    format!("{hash}.corrupt-{ts}-{attempt}")
                };
                let dest = self.dir.join(suffix);
                if !dest.exists() && fs::rename(&dir_path, &dest).is_ok() {
                    return Some(dest);
                }
            }
        }
        let legacy_path = self.legacy_file_path(id);
        if legacy_path.exists() {
            for attempt in 0u32..100 {
                let suffix = if attempt == 0 {
                    format!("{hash}.corrupt-{ts}.json")
                } else {
                    format!("{hash}.corrupt-{ts}-{attempt}.json")
                };
                let dest = self.dir.join(suffix);
                if !dest.exists() && fs::rename(&legacy_path, &dest).is_ok() {
                    return Some(dest);
                }
            }
        }
        None
    }

    fn load_existing(&self, id: &str) -> Result<ExistingLoad, String> {
        let meta_path = self.meta_path(id);
        if meta_path.exists() {
            let (meta, len) = Self::read_meta_raw(&meta_path)?
                .ok_or_else(|| "corrupt history meta: disappeared".to_string())?;
            return Ok(ExistingLoad::Sharded(meta, len));
        }
        // A conversation directory exists without a valid `meta.json` (e.g. corrupted/truncated dir).
        let chat_dir = self.chat_dir(id);
        if chat_dir.exists() {
            return Err("corrupt history directory: missing meta.json".into());
        }
        let legacy_path = self.legacy_file_path(id);
        if let Some((rec, len)) = Self::read_legacy_raw(&legacy_path)? {
            return Ok(ExistingLoad::Legacy(rec, len));
        }
        Ok(ExistingLoad::Missing)
    }

    fn write_all_chunks(
        &self,
        id: &str,
        meta: &mut ConversationMeta,
        turns: &[Value],
        metrics: &mut WriteMetrics,
    ) -> Result<u64, String> {
        let chat_dir = self.chat_dir(id);
        ensure_dir(&chat_dir)?;
        let old_chunk_ids: Vec<u64> = meta.chunks.iter().map(|c| c.id).collect();
        meta.chunks.clear();
        for slice in turns.chunks(CHUNK_SIZE) {
            let cid = meta.next_chunk_id;
            meta.next_chunk_id += 1;
            let cm = Self::write_chunk_atomic(&chat_dir, cid, slice)?;
            metrics.bytes_written = metrics.bytes_written.saturating_add(cm.byte_size);
            metrics.chunks_written += 1;
            meta.chunks.push(cm);
        }
        let meta_bytes = Self::write_meta_atomic(&chat_dir, meta)?;
        metrics.bytes_written = metrics.bytes_written.saturating_add(meta_bytes);
        // Clean up superseded chunk files only after `meta.json` atomically points to the new chunks.
        let active: HashSet<u64> = meta.chunks.iter().map(|c| c.id).collect();
        for old_id in old_chunk_ids {
            if !active.contains(&old_id) {
                let _ = fs::remove_file(Self::chunk_path_in(&chat_dir, old_id));
            }
        }
        // Remove upgraded legacy v1 single file only after sharded commit succeeded.
        let legacy = self.legacy_file_path(id);
        if legacy.exists() {
            let _ = fs::remove_file(&legacy);
        }
        Ok(meta_bytes)
    }

    fn ensure_index_loaded<'a>(&self, state: &'a mut StoreState) -> Result<&'a mut DiskIndex, String> {
        if state.index.is_none() {
            state.index = Some(self.load_or_rebuild_index_from_disk()?);
            state.index_dirty = false;
        }
        Ok(state.index.as_mut().unwrap())
    }

    fn load_or_rebuild_index_from_disk(&self) -> Result<DiskIndex, String> {
        let path = self.index_path();
        if let Ok(bytes) = fs::read(&path)
            && let Ok(index) = serde_json::from_slice::<DiskIndex>(&bytes)
        {
            return Ok(index);
        }
        let mut index = DiskIndex {
            version: SCHEMA_VERSION,
            entries: BTreeMap::new(),
        };
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return Ok(index);
        };
        let mut legacy_files = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name == INDEX_FILE || is_corrupt_backup_name(name) {
                continue;
            }
            if p.is_dir() {
                if let Ok(Some((meta, meta_len))) = Self::read_meta_raw(&p.join(META_FILE))
                    && !meta.id.is_empty()
                    && !is_temporary_meta(&meta.meta)
                {
                    index
                        .entries
                        .insert(meta.id.clone(), index_entry_of_meta(&meta, meta_len));
                }
            } else if p.extension().and_then(|e| e.to_str()) == Some("json") {
                legacy_files.push(p);
            }
        }
        for p in legacy_files {
            if let Ok(Some((rec, len))) = Self::read_legacy_raw(&p)
                && !rec.id.is_empty()
                && !is_temporary_meta(&rec.meta)
                && !index.entries.contains_key(&rec.id)
            {
                index
                    .entries
                    .insert(rec.id.clone(), index_entry_of_legacy(&rec, len));
            }
        }
        if !index.entries.is_empty() {
            let _ = self.save_index_file(&index);
        }
        Ok(index)
    }

    fn save_index_file(&self, index: &DiskIndex) -> Result<(), String> {
        ensure_dir(&self.dir)?;
        let bytes = serde_json::to_vec(index).map_err(|e| e.to_string())?;
        write_atomic(&self.index_path(), &bytes)
    }

    /// Flushes any dirty in-memory index entries to `index.json` (called on quit/update).
    pub fn flush_index(&self) -> Result<(), String> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.index_dirty
            && let Some(index) = state.index.as_ref()
        {
            self.save_index_file(index)?;
            state.index_dirty = false;
        }
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<ChatHistoryIndexEntry>, String> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let index = self.ensure_index_loaded(&mut state)?;
        let mut out: Vec<ChatHistoryIndexEntry> = index.entries.values().cloned().collect();
        out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
        Ok(out)
    }

    pub fn read_page(
        &self,
        id: &str,
        limit: Option<usize>,
        before: Option<usize>,
    ) -> Result<Option<ChatHistoryPage>, String> {
        validate_id(id)?;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let loaded = match self.load_existing(id) {
            Ok(existing) => existing,
            Err(err) if err.starts_with("corrupt history") => {
                let corrupt_path = self.corrupt_target_path(id).display().to_string();
                let indexed = self
                    .ensure_index_loaded(&mut state)
                    .ok()
                    .and_then(|idx| idx.entries.get(id).cloned());
                return Ok(Some(ChatHistoryPage {
                    id: id.to_string(),
                    kind: indexed
                        .as_ref()
                        .map(|e| e.kind.clone())
                        .unwrap_or_else(|| default_kind_for_id(id)),
                    meta: indexed
                        .as_ref()
                        .map(|e| e.meta.clone())
                        .unwrap_or_else(|| Value::Object(Default::default())),
                    session_id: indexed.as_ref().and_then(|e| e.session_id.clone()),
                    usage: indexed.as_ref().and_then(|e| e.usage.clone()),
                    turns: Vec::new(),
                    owner: indexed.as_ref().and_then(|e| e.owner.clone()),
                    carry_over: indexed.as_ref().and_then(|e| e.carry_over),
                    move_from: indexed.as_ref().and_then(|e| e.move_from.clone()),
                    cwd: indexed.as_ref().and_then(|e| e.cwd.clone()),
                    start_offset: 0,
                    total_turns: 0,
                    has_more: false,
                    has_more_in_transcript: false,
                    recovered_complete: false,
                    updated_at: indexed.map_or(0, |e| e.updated_at),
                    corrupt_path: Some(corrupt_path),
                }));
            }
            Err(err) => return Err(err),
        };
        match loaded {
            ExistingLoad::Missing => Ok(None),
            ExistingLoad::Legacy(record, _) => {
                let total = record.turns.len();
                let end = before.map_or(total, |b| b.min(total));
                let start = match limit {
                    Some(n) => end.saturating_sub(n),
                    None => 0,
                };
                let turns = record.turns[start..end].to_vec();
                let recovered_complete = record.recovered.as_ref().is_some_and(|r| r.complete);
                let has_more_in_transcript = record
                    .recovered
                    .as_ref()
                    .is_some_and(|r| !r.complete && r.byte_offset > 0);
                Ok(Some(ChatHistoryPage {
                    id: record.id,
                    kind: record.kind,
                    meta: record.meta,
                    session_id: record.session_id,
                    usage: record.usage,
                    turns,
                    owner: record.owner,
                    carry_over: record.carry_over,
                    move_from: record.move_from,
                    cwd: record.cwd,
                    start_offset: start,
                    total_turns: total,
                    has_more: start > 0,
                    has_more_in_transcript,
                    recovered_complete,
                    updated_at: record.updated_at,
                    corrupt_path: None,
                }))
            }
            ExistingLoad::Sharded(meta, _) => {
                let total = meta.total_turns();
                let end = before.map_or(total, |b| b.min(total));
                let start = match limit {
                    Some(n) => end.saturating_sub(n),
                    None => 0,
                };
                let chat_dir = self.chat_dir(id);
                let mut turns = Vec::with_capacity(end.saturating_sub(start));
                let mut corrupt_path: Option<String> = None;
                let mut offset = 0usize;
                for chunk in &meta.chunks {
                    let chunk_start = offset;
                    let chunk_end = offset + chunk.count;
                    offset = chunk_end;
                    if chunk_end <= start || chunk_start >= end {
                        continue;
                    }
                    match Self::read_chunk_raw(&chat_dir, chunk.id) {
                        Ok(data) => {
                            let local_start = start.saturating_sub(chunk_start).min(data.len());
                            let local_end = end.saturating_sub(chunk_start).min(data.len());
                            if local_start < local_end {
                                turns.extend_from_slice(&data[local_start..local_end]);
                            }
                        }
                        Err(err) if err.starts_with("corrupt history") => {
                            if corrupt_path.is_none() {
                                let bad = Self::chunk_path_in(&chat_dir, chunk.id);
                                let target = if bad.exists() { bad } else { chat_dir.clone() };
                                corrupt_path = Some(target.display().to_string());
                            }
                        }
                        Err(err) => return Err(err),
                    }
                }
                let recovered_complete = meta.recovered.as_ref().is_some_and(|r| r.complete);
                let has_more_in_transcript = meta
                    .recovered
                    .as_ref()
                    .is_some_and(|r| !r.complete && r.byte_offset > 0);
                Ok(Some(ChatHistoryPage {
                    id: meta.id,
                    kind: meta.kind,
                    meta: meta.meta,
                    session_id: meta.session_id,
                    usage: meta.usage,
                    turns,
                    owner: meta.owner,
                    carry_over: meta.carry_over,
                    move_from: meta.move_from,
                    cwd: meta.cwd,
                    start_offset: start,
                    total_turns: total,
                    has_more: start > 0,
                    has_more_in_transcript,
                    recovered_complete,
                    updated_at: meta.updated_at,
                    corrupt_path,
                }))
            }
        }
    }

    pub fn write(
        &self,
        record: StoredConversation,
        keep_prefix: usize,
        verify: bool,
        only_if_longer: bool,
    ) -> Result<ChatHistoryIndexEntry, String> {
        self.write_with_anchor(record, keep_prefix, None, verify, only_if_longer, None)
            .map(|(entry, _)| entry)
    }

    /// Full sharded write with anchor-based turn-ID merge, corrupt-file quarantine + optional
    /// transcript recovery, and O(1) tail-chunk writes.
    pub fn write_with_anchor(
        &self,
        record: StoredConversation,
        keep_prefix: usize,
        base_first_turn_id: Option<&str>,
        verify: bool,
        only_if_longer: bool,
        recovery_env: Option<(&[Account], &Path)>,
    ) -> Result<(ChatHistoryIndexEntry, WriteMetrics), String> {
        self.write_internal(
            record,
            keep_prefix,
            base_first_turn_id,
            verify,
            only_if_longer,
            || recovery_env.map(|(a, h)| (a.to_vec(), h.to_path_buf())),
        )
    }

    fn write_internal<F>(
        &self,
        mut record: StoredConversation,
        keep_prefix: usize,
        base_first_turn_id: Option<&str>,
        verify: bool,
        only_if_longer: bool,
        load_recovery_env: F,
    ) -> Result<(ChatHistoryIndexEntry, WriteMetrics), String>
    where
        F: Fn() -> Option<(Vec<Account>, PathBuf)>,
    {
        validate_id(&record.id)?;
        if is_temporary_meta(&record.meta) {
            return Err("temporary conversations are not stored".into());
        }
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        ensure_dir(&self.dir)?;

        let mut metrics = WriteMetrics::default();
        let existing = match self.load_existing(&record.id) {
            Ok(load) => load,
            Err(_) => {
                // Corrupt file or directory: quarantine aside (never delete!) and try transcript recovery.
                metrics.quarantined = self.quarantine_corrupt(&record.id);
                if let Some(session_id) = record.session_id.clone()
                    && crate::conversations::is_session_id(&session_id)
                    && let Some((accounts_list, home)) = load_recovery_env()
                {
                    let (agent, account, cwd) = infer_recovery_hints(&record);
                    if let Some(source) = recovery::find_transcript(
                        &accounts_list,
                        &home,
                        &agent,
                        account.as_deref(),
                        cwd.as_deref(),
                        &session_id,
                    ) && let Ok((past, next_byte, _)) = recovery::read_chunk(
                        &source,
                        &session_id,
                        None,
                        recovery::DEFAULT_CHUNK_BYTES,
                    ) {
                        let id_prefix = format!("rec-{:x}-", next_byte);
                        let recovered_turns =
                            recovery::past_to_turns(past, &source.agent, &source.account, &id_prefix);
                        let (merged, added) =
                            recovery::merge_recovered_turns(recovered_turns, record.turns);
                        record.turns = merged;
                        metrics.recovered_turns = added;
                        record.recovered = Some(RecoveredState {
                            session_id,
                            byte_offset: next_byte,
                            complete: next_byte == 0,
                            transcript_path: Some(source.path.display().to_string()),
                            agent: Some(source.agent),
                        });
                    }
                }
                ExistingLoad::Missing
            }
        };

        if record.updated_at == 0 {
            record.updated_at = now_ms();
        }

        let (entry, final_meta) = match existing {
            ExistingLoad::Missing => {
                let mut meta = ConversationMeta::from_record(&record);
                let meta_bytes = self.write_all_chunks(&record.id, &mut meta, &record.turns, &mut metrics)?;
                (index_entry_of_meta(&meta, meta_bytes), meta)
            }
            ExistingLoad::Legacy(old, old_len) => {
                // Upgrade legacy v1 single file cleanly while applying only_if_longer / anchor merge.
                if only_if_longer {
                    let old_first_at = old.turns.first().and_then(turn_time);
                    let rec_last_at = record.turns.last().and_then(turn_time);
                    let legacy_strictly_older = matches!((rec_last_at, old_first_at), (Some(rl), Some(of)) if rl < of);
                    if !legacy_strictly_older
                        && old.turns.len() >= record.turns.len()
                        && (!old.turns.is_empty() || record.turns.is_empty())
                        && (old.session_id.is_some() || record.session_id.is_none())
                    {
                        let entry = index_entry_of_legacy(&old, old_len);
                        let index = self.ensure_index_loaded(&mut state)?;
                        if index.entries.get(&old.id) != Some(&entry) {
                            index.entries.insert(old.id.clone(), entry.clone());
                            self.save_index_file(index)?;
                            state.index_dirty = false;
                        }
                        return Ok((entry, metrics));
                    }
                    let merged = if legacy_strictly_older || record.turns.len() > old.turns.len() {
                        merge_disjoint_or_overlapping(record.turns, old.turns)
                    } else {
                        merge_disjoint_or_overlapping(old.turns, record.turns)
                    };
                    if old.updated_at >= record.updated_at {
                        if old.session_id.is_some() {
                            record.session_id = old.session_id.clone();
                        }
                        if old.usage.is_some() {
                            record.usage = old.usage;
                        }
                        record.updated_at = old.updated_at;
                    }
                    if record.recovered.is_none()
                        && old.session_id == record.session_id
                        && old.session_id.is_some()
                    {
                        record.recovered = old.recovered;
                    }
                    record.turns = merged;
                } else {
                    let merged = merge_with_existing_vec(
                        old.turns,
                        record.turns,
                        keep_prefix,
                        base_first_turn_id,
                    );
                    if record.recovered.is_none()
                        && old.session_id == record.session_id
                        && old.session_id.is_some()
                    {
                        record.recovered = old.recovered;
                    }
                    record.turns = merged;
                }
                let mut meta = ConversationMeta::from_record(&record);
                let meta_bytes = self.write_all_chunks(&record.id, &mut meta, &record.turns, &mut metrics)?;
                (index_entry_of_meta(&meta, meta_bytes), meta)
            }
            ExistingLoad::Sharded(mut meta, meta_len) => {
                let chat_dir = self.chat_dir(&record.id);
                let existing_total = meta.total_turns();

                if only_if_longer {
                    let old_first_at = meta.first_turn_at();
                    let rec_last_at = record.turns.last().and_then(turn_time);
                    let legacy_strictly_older = matches!((rec_last_at, old_first_at), (Some(rl), Some(of)) if rl < of);

                    if !legacy_strictly_older
                        && existing_total >= record.turns.len()
                        && (existing_total > 0 || record.turns.is_empty())
                        && (meta.session_id.is_some() || record.session_id.is_none())
                    {
                        let entry = index_entry_of_meta(&meta, meta_len);
                        let index = self.ensure_index_loaded(&mut state)?;
                        if index.entries.get(&meta.id) != Some(&entry) {
                            index.entries.insert(meta.id.clone(), entry.clone());
                            self.save_index_file(index)?;
                            state.index_dirty = false;
                        }
                        return Ok((entry, metrics));
                    }

                    // Merge race: live conversation wrote newer turn(s) before migration ran.
                    let incoming_meta = ConversationMeta::from_record(&record);
                    let keep_live_meta = meta.updated_at >= record.updated_at;
                    let incoming_session_id = record.session_id.clone();
                    let chat_id = record.id.clone();
                    let existing_turns = self.read_all_chunks_or_quarantine(&chat_dir, &meta, &mut metrics);
                    let merged = match existing_turns {
                        Ok(old_turns) => {
                            if legacy_strictly_older || record.turns.len() > old_turns.len() {
                                merge_disjoint_or_overlapping(record.turns, old_turns)
                            } else {
                                merge_disjoint_or_overlapping(old_turns, record.turns)
                            }
                        }
                        Err(_) => {
                            metrics.quarantined = self.quarantine_corrupt(&chat_id);
                            record.turns
                        }
                    };
                    let mut next_meta = if keep_live_meta {
                        let mut m = meta.clone();
                        if m.session_id.is_none() {
                            m.session_id = incoming_session_id;
                        }
                        m
                    } else {
                        let mut m = incoming_meta;
                        m.next_chunk_id = meta.next_chunk_id;
                        m.chunks = meta.chunks;
                        if m.recovered.is_none()
                            && meta.session_id == m.session_id
                            && meta.session_id.is_some()
                        {
                            m.recovered = meta.recovered;
                        }
                        m
                    };
                    let meta_bytes = self.write_all_chunks(&chat_id, &mut next_meta, &merged, &mut metrics)?;
                    (index_entry_of_meta(&next_meta, meta_bytes), next_meta)
                } else {
                    // Normal sharded write: locate anchor in tail chunks so chunks 0..anchor are NEVER touched!
                    match self.write_sharded_tail(
                        &chat_dir,
                        &mut meta,
                        record,
                        keep_prefix,
                        base_first_turn_id,
                        &mut metrics,
                    ) {
                        Ok((entry, updated_meta)) => (entry, updated_meta),
                        Err((err, fallback_record)) => {
                            if err.starts_with("corrupt history") {
                                // A referenced chunk file was corrupt: quarantine the whole dir and recover!
                                metrics.quarantined = self.quarantine_corrupt(&fallback_record.id);
                                let mut rec = fallback_record;
                                if let Some(session_id) = rec.session_id.clone()
                                    && crate::conversations::is_session_id(&session_id)
                                    && let Some((accounts_list, home)) = load_recovery_env()
                                {
                                    let (agent, account, cwd) = infer_recovery_hints(&rec);
                                    if let Some(source) = recovery::find_transcript(
                                        &accounts_list,
                                        &home,
                                        &agent,
                                        account.as_deref(),
                                        cwd.as_deref(),
                                        &session_id,
                                    ) && let Ok((past, next_byte, _)) = recovery::read_chunk(
                                        &source,
                                        &session_id,
                                        None,
                                        recovery::DEFAULT_CHUNK_BYTES,
                                    ) {
                                        let id_prefix = format!("rec-{:x}-", next_byte);
                                        let recovered_turns = recovery::past_to_turns(
                                            past,
                                            &source.agent,
                                            &source.account,
                                            &id_prefix,
                                        );
                                        let (merged, added) = recovery::merge_recovered_turns(
                                            recovered_turns,
                                            rec.turns,
                                        );
                                        rec.turns = merged;
                                        metrics.recovered_turns = added;
                                        rec.recovered = Some(RecoveredState {
                                            session_id,
                                            byte_offset: next_byte,
                                            complete: next_byte == 0,
                                            transcript_path: Some(source.path.display().to_string()),
                                            agent: Some(source.agent),
                                        });
                                    }
                                }
                                let mut fresh = ConversationMeta::from_record(&rec);
                                let meta_bytes = self.write_all_chunks(
                                    &rec.id,
                                    &mut fresh,
                                    &rec.turns,
                                    &mut metrics,
                                )?;
                                (index_entry_of_meta(&fresh, meta_bytes), fresh)
                            } else {
                                return Err(err);
                            }
                        }
                    }
                }
            }
        };

        if verify {
            let Some((back_meta, _)) = Self::read_meta_raw(&self.meta_path(&final_meta.id))? else {
                return Err("verification failed: written history meta missing".into());
            };
            if back_meta.id != final_meta.id
                || back_meta.total_turns() != final_meta.total_turns()
                || back_meta.session_id != final_meta.session_id
            {
                return Err("verification failed: written history meta mismatch".into());
            }
            let chat_dir = self.chat_dir(&final_meta.id);
            for chunk in &back_meta.chunks {
                let turns = Self::read_chunk_raw(&chat_dir, chunk.id)?;
                if turns.len() != chunk.count {
                    return Err("verification failed: written history chunk count mismatch".into());
                }
            }
        }

        let index_exists = self.index_path().exists();
        let index = self.ensure_index_loaded(&mut state)?;
        let need_index_write = verify
            || !index_exists
            || structural_meta_changed(index.entries.get(&entry.id), &entry);
        index.entries.insert(entry.id.clone(), entry.clone());
        if need_index_write {
            self.save_index_file(index)?;
            state.index_dirty = false;
        } else {
            state.index_dirty = true;
        }
        Ok((entry, metrics))
    }

    fn read_all_chunks_or_quarantine(
        &self,
        chat_dir: &Path,
        meta: &ConversationMeta,
        metrics: &mut WriteMetrics,
    ) -> Result<Vec<Value>, String> {
        let mut all = Vec::with_capacity(meta.total_turns());
        for chunk in &meta.chunks {
            metrics.chunks_read += 1;
            let turns = Self::read_chunk_raw(chat_dir, chunk.id)?;
            all.extend(turns);
        }
        Ok(all)
    }

    /// Updates an existing sharded conversation touching ONLY the tail chunk(s) at or after the anchor.
    /// Chunks strictly before the anchor are never read or rewritten.
    fn write_sharded_tail(
        &self,
        chat_dir: &Path,
        meta: &mut ConversationMeta,
        record: StoredConversation,
        keep_prefix: usize,
        base_first_turn_id: Option<&str>,
        metrics: &mut WriteMetrics,
    ) -> Result<(ChatHistoryIndexEntry, ConversationMeta), (String, StoredConversation)> {
        let anchor_id: Option<String> = base_first_turn_id
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| record.turns.first().and_then(turn_id).map(str::to_string));

        // 1. Scan chunks from the END backwards looking for `anchor_id`.
        // In normal live chat, `anchor_id` is in the last 1-2 chunks, so earlier chunks are never read!
        let mut found_anchor: Option<(usize, usize, Vec<Vec<Value>>)> = None;
        let mut scanned_tail_chunks: Vec<(usize, Vec<Value>)> = Vec::new();
        if let Some(aid) = anchor_id.as_deref() {
            for c_idx in (0..meta.chunks.len()).rev() {
                metrics.chunks_read += 1;
                let turns = match Self::read_chunk_raw(chat_dir, meta.chunks[c_idx].id) {
                    Ok(t) => t,
                    Err(e) => return Err((e, record)),
                };
                if let Some(local_idx) = turns.iter().position(|t| turn_id(t) == Some(aid)) {
                    let mut tail = Vec::with_capacity(scanned_tail_chunks.len() + 1);
                    tail.push(turns);
                    for (_, t) in std::mem::take(&mut scanned_tail_chunks).into_iter().rev() {
                        tail.push(t);
                    }
                    found_anchor = Some((c_idx, local_idx, tail));
                    break;
                }
                scanned_tail_chunks.push((c_idx, turns));
            }
        }

        // Update metadata fields while preserving existing recovery cursor when session_id didn't change.
        let keep_recovered = record.recovered.is_none()
            && meta.session_id == record.session_id
            && meta.session_id.is_some();
        meta.version = SCHEMA_VERSION;
        meta.kind = record.kind.clone();
        meta.meta = record.meta.clone();
        meta.session_id = record.session_id.clone();
        meta.usage = record.usage.clone();
        meta.owner = record.owner.clone();
        meta.carry_over = record.carry_over;
        meta.move_from = record.move_from.clone();
        meta.cwd = record.cwd.clone();
        if !keep_recovered {
            meta.recovered = record.recovered.clone();
        }
        meta.updated_at = record.updated_at;

        if let Some((anchor_chunk_idx, local_idx, mut loaded_tail)) = found_anchor {
            // Chunks `0..anchor_chunk_idx` are untouched!
            let anchor_chunk = loaded_tail.remove(0);
            let mut prefix_in_anchor = anchor_chunk[..local_idx].to_vec();
            let mut existing_tail = anchor_chunk[local_idx..].to_vec();
            for extra_chunk in loaded_tail {
                existing_tail.extend(extra_chunk);
            }
            let merged_tail = merge_tail_by_id(existing_tail, record.turns);
            prefix_in_anchor.extend(merged_tail);

            let old_tail_ids: Vec<u64> = meta.chunks[anchor_chunk_idx..].iter().map(|c| c.id).collect();
            meta.chunks.truncate(anchor_chunk_idx);

            // Copy-on-write: allocate fresh chunk IDs, commit `meta.json` atomically, then remove old tail chunks.
            for slice in prefix_in_anchor.chunks(CHUNK_SIZE) {
                let cid = meta.next_chunk_id;
                meta.next_chunk_id += 1;
                let cm = match Self::write_chunk_atomic(chat_dir, cid, slice) {
                    Ok(cm) => cm,
                    Err(e) => return Err((e, record_from_meta(meta))),
                };
                metrics.bytes_written = metrics.bytes_written.saturating_add(cm.byte_size);
                metrics.chunks_written += 1;
                meta.chunks.push(cm);
            }
            let meta_bytes = match Self::write_meta_atomic(chat_dir, meta) {
                Ok(b) => b,
                Err(e) => return Err((e, record_from_meta(meta))),
            };
            metrics.bytes_written = metrics.bytes_written.saturating_add(meta_bytes);
            for old_id in old_tail_ids {
                let _ = fs::remove_file(Self::chunk_path_in(chat_dir, old_id));
            }
            return Ok((index_entry_of_meta(meta, meta_bytes), meta.clone()));
        }

        // 2. Anchor not found: fast append if all incoming turns are strictly newer than disk's last turn!
        let incoming_first_at = record.turns.first().and_then(turn_time);
        let existing_last_at = meta.last_turn_at();
        if !meta.chunks.is_empty()
            && !record.turns.is_empty()
            && matches!((incoming_first_at, existing_last_at), (Some(ifirst), Some(elast)) if ifirst > elast)
        {
            let last_idx = meta.chunks.len() - 1;
            let last_id = meta.chunks[last_idx].id;
            let mut combined = if let Some((_, cached)) = scanned_tail_chunks.into_iter().find(|(i, _)| *i == last_idx) {
                cached
            } else {
                metrics.chunks_read += 1;
                match Self::read_chunk_raw(chat_dir, last_id) {
                    Ok(t) => t,
                    Err(e) => return Err((e, record)),
                }
            };
            combined.extend(record.turns);
            meta.chunks.pop();
            // Copy-on-write: write fresh chunk IDs before updating `meta.json`, then delete `last_id`.
            for slice in combined.chunks(CHUNK_SIZE) {
                let cid = meta.next_chunk_id;
                meta.next_chunk_id += 1;
                let cm = match Self::write_chunk_atomic(chat_dir, cid, slice) {
                    Ok(cm) => cm,
                    Err(e) => return Err((e, record_from_meta(meta))),
                };
                metrics.bytes_written = metrics.bytes_written.saturating_add(cm.byte_size);
                metrics.chunks_written += 1;
                meta.chunks.push(cm);
            }
            let meta_bytes = match Self::write_meta_atomic(chat_dir, meta) {
                Ok(b) => b,
                Err(e) => return Err((e, record_from_meta(meta))),
            };
            metrics.bytes_written = metrics.bytes_written.saturating_add(meta_bytes);
            let _ = fs::remove_file(Self::chunk_path_in(chat_dir, last_id));
            return Ok((index_entry_of_meta(meta, meta_bytes), meta.clone()));
        }

        // 3. Fallback: reconstruct full existing turns (reusing already-read chunks) and merge safely by ID.
        let mut by_idx: BTreeMap<usize, Vec<Value>> = scanned_tail_chunks.into_iter().collect();
        let mut all_existing = Vec::with_capacity(meta.total_turns());
        for c_idx in 0..meta.chunks.len() {
            let chunk_turns = match by_idx.remove(&c_idx) {
                Some(t) => t,
                None => {
                    metrics.chunks_read += 1;
                    match Self::read_chunk_raw(chat_dir, meta.chunks[c_idx].id) {
                        Ok(t) => t,
                        Err(e) => return Err((e, record)),
                    }
                }
            };
            all_existing.extend(chunk_turns);
        }
        let merged = merge_with_existing_vec(all_existing, record.turns, keep_prefix, base_first_turn_id);
        let chat_id = meta.id.clone();
        let meta_bytes = match self.write_all_chunks(&chat_id, meta, &merged, metrics) {
            Ok(b) => b,
            Err(e) => return Err((e, record_from_meta(meta))),
        };
        Ok((index_entry_of_meta(meta, meta_bytes), meta.clone()))
    }

    pub fn patch_meta(
        &self,
        id: &str,
        patch: MetaPatch,
    ) -> Result<Option<ChatHistoryIndexEntry>, String> {
        validate_id(id)?;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let entry = match self.load_existing(id)? {
            ExistingLoad::Missing => return Ok(None),
            ExistingLoad::Sharded(mut meta, _) => {
                apply_patch_meta(&mut meta, patch)?;
                let meta_bytes = Self::write_meta_atomic(&self.chat_dir(id), &meta)?;
                index_entry_of_meta(&meta, meta_bytes)
            }
            ExistingLoad::Legacy(record, _) => {
                let mut meta = ConversationMeta::from_record(&record);
                apply_patch_meta(&mut meta, patch)?;
                let mut metrics = WriteMetrics::default();
                let meta_bytes = self.write_all_chunks(id, &mut meta, &record.turns, &mut metrics)?;
                index_entry_of_meta(&meta, meta_bytes)
            }
        };
        let index = self.ensure_index_loaded(&mut state)?;
        index.entries.insert(entry.id.clone(), entry.clone());
        self.save_index_file(index)?;
        state.index_dirty = false;
        Ok(Some(entry))
    }

    pub fn copy(
        &self,
        from_id: &str,
        to_id: &str,
        to_kind: &str,
        patch: Option<MetaPatch>,
    ) -> Result<Option<ChatHistoryIndexEntry>, String> {
        validate_id(from_id)?;
        validate_id(to_id)?;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        ensure_dir(&self.dir)?;

        let entry = match self.load_existing(from_id)? {
            ExistingLoad::Missing => return Ok(None),
            ExistingLoad::Sharded(mut meta, _) => {
                meta.id = to_id.to_string();
                if !to_kind.is_empty() {
                    meta.kind = to_kind.to_string();
                }
                if let Some(p) = patch {
                    apply_patch_meta(&mut meta, p)?;
                } else {
                    meta.updated_at = now_ms();
                }
                if is_temporary_meta(&meta.meta) {
                    return Err("temporary conversations are not stored".into());
                }
                let src_dir = self.chat_dir(from_id);
                let dst_dir = self.chat_dir(to_id);
                ensure_dir(&dst_dir)?;
                for chunk in &meta.chunks {
                    let src_chunk = Self::chunk_path_in(&src_dir, chunk.id);
                    let dst_chunk = Self::chunk_path_in(&dst_dir, chunk.id);
                    fs::copy(&src_chunk, &dst_chunk).map_err(|e| e.to_string())?;
                    set_file_private(&dst_chunk)?;
                }
                let meta_bytes = Self::write_meta_atomic(&dst_dir, &meta)?;
                index_entry_of_meta(&meta, meta_bytes)
            }
            ExistingLoad::Legacy(mut record, _) => {
                record.id = to_id.to_string();
                if !to_kind.is_empty() {
                    record.kind = to_kind.to_string();
                }
                let mut meta = ConversationMeta::from_record(&record);
                if let Some(p) = patch {
                    apply_patch_meta(&mut meta, p)?;
                } else {
                    meta.updated_at = now_ms();
                }
                if is_temporary_meta(&meta.meta) {
                    return Err("temporary conversations are not stored".into());
                }
                let mut metrics = WriteMetrics::default();
                let meta_bytes = self.write_all_chunks(to_id, &mut meta, &record.turns, &mut metrics)?;
                index_entry_of_meta(&meta, meta_bytes)
            }
        };

        let index = self.ensure_index_loaded(&mut state)?;
        index.entries.insert(entry.id.clone(), entry.clone());
        self.save_index_file(index)?;
        state.index_dirty = false;
        Ok(Some(entry))
    }

    pub fn delete(&self, id: &str) -> Result<bool, String> {
        validate_id(id)?;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let chat_dir = self.chat_dir(id);
        let removed_dir = match fs::remove_dir_all(&chat_dir) {
            Ok(()) => true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => return Err(e.to_string()),
        };
        let legacy = self.legacy_file_path(id);
        let removed_legacy = match fs::remove_file(&legacy) {
            Ok(()) => true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => return Err(e.to_string()),
        };
        let was_dirty = state.index_dirty;
        let index = self.ensure_index_loaded(&mut state)?;
        let removed_idx = index.entries.remove(id).is_some();
        if removed_idx || was_dirty {
            self.save_index_file(index)?;
            state.index_dirty = false;
        }
        Ok(removed_dir || removed_legacy || removed_idx)
    }

    pub fn stats(&self, now: i64) -> Result<ChatHistoryStats, String> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let index = self.ensure_index_loaded(&mut state)?;
        let mut out = ChatHistoryStats::default();
        for entry in index.entries.values() {
            out.total_conversations += 1;
            out.total_bytes = out.total_bytes.saturating_add(entry.byte_size);
            if entry.at > 0 {
                out.oldest_at = Some(out.oldest_at.map_or(entry.at, |o| o.min(entry.at)));
            }
            let age = now.saturating_sub(entry.at);
            if age > 30 * DAY_MS {
                out.older_than_30d_count += 1;
                out.older_than_30d_bytes = out.older_than_30d_bytes.saturating_add(entry.byte_size);
            }
            if age > 90 * DAY_MS {
                out.older_than_90d_count += 1;
                out.older_than_90d_bytes = out.older_than_90d_bytes.saturating_add(entry.byte_size);
            }
            if age > 180 * DAY_MS {
                out.older_than_180d_count += 1;
                out.older_than_180d_bytes =
                    out.older_than_180d_bytes.saturating_add(entry.byte_size);
            }
        }
        Ok(out)
    }

    pub fn recover(
        &self,
        accounts_list: &[Account],
        home: &Path,
        req: RecoverRequest,
    ) -> Result<RecoverResult, String> {
        validate_id(&req.id)?;
        if !crate::conversations::is_session_id(&req.session_id) {
            return Ok(empty_recover_result(0, false, true, false));
        }

        let (existing_len, end_byte) = if req.repair_corrupt {
            (0, None)
        } else {
            let _state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let (len, recovered) = match self.load_existing(&req.id)? {
                ExistingLoad::Missing => (0, None),
                ExistingLoad::Sharded(m, _) => (m.total_turns(), m.recovered),
                ExistingLoad::Legacy(r, _) => (r.turns.len(), r.recovered),
            };
            if let Some(rec) = recovered
                && rec.session_id == req.session_id
            {
                if rec.complete {
                    return Ok(empty_recover_result(
                        len,
                        false,
                        true,
                        rec.transcript_path.is_some(),
                    ));
                }
                if req.older_chunk {
                    if rec.byte_offset == 0 {
                        return Ok(empty_recover_result(len, false, true, true));
                    }
                    (len, Some(rec.byte_offset))
                } else {
                    return Ok(empty_recover_result(len, rec.byte_offset > 0, false, true));
                }
            } else if req.older_chunk {
                return Ok(empty_recover_result(len, false, true, false));
            } else {
                (len, None)
            }
        };

        let Some(source) = recovery::find_transcript(
            accounts_list,
            home,
            &req.agent,
            req.account.as_deref(),
            req.cwd.as_deref(),
            &req.session_id,
        ) else {
            if !req.repair_corrupt && !req.older_chunk {
                // Persist completion marker once so missing transcripts are not rescanned on every startup.
                let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                let done_state = RecoveredState {
                    session_id: req.session_id,
                    byte_offset: 0,
                    complete: true,
                    transcript_path: None,
                    agent: None,
                };
                match self.load_existing(&req.id) {
                    Ok(ExistingLoad::Sharded(mut m, _)) if !is_temporary_meta(&m.meta) => {
                        m.recovered = Some(done_state);
                        let chat_dir = self.chat_dir(&req.id);
                        if let Ok(meta_bytes) = Self::write_meta_atomic(&chat_dir, &m) {
                            let entry = index_entry_of_meta(&m, meta_bytes);
                            if let Ok(index) = self.ensure_index_loaded(&mut state) {
                                index.entries.insert(m.id.clone(), entry);
                                let _ = self.save_index_file(index);
                                state.index_dirty = false;
                            }
                        }
                    }
                    Ok(ExistingLoad::Legacy(mut rec, _)) if !is_temporary_meta(&rec.meta) => {
                        rec.recovered = Some(done_state);
                        let mut m = ConversationMeta::from_record(&rec);
                        let mut metrics = WriteMetrics::default();
                        if let Ok(meta_bytes) =
                            self.write_all_chunks(&req.id, &mut m, &rec.turns, &mut metrics)
                        {
                            let entry = index_entry_of_meta(&m, meta_bytes);
                            if let Ok(index) = self.ensure_index_loaded(&mut state) {
                                index.entries.insert(m.id.clone(), entry);
                                let _ = self.save_index_file(index);
                                state.index_dirty = false;
                            }
                        }
                    }
                    _ => {}
                }
            }
            return Ok(empty_recover_result(existing_len, false, true, false));
        };

        let (past, next_byte, _) =
            recovery::read_chunk(&source, &req.session_id, end_byte, recovery::DEFAULT_CHUNK_BYTES)?;
        let id_prefix = format!("rec-{:x}-", next_byte);
        let chunk_turns = recovery::past_to_turns(past, &source.agent, &source.account, &id_prefix);

        if req.repair_corrupt {
            if chunk_turns.is_empty() {
                // Nothing usable in transcript: keep the damaged file intact without quarantining or overwriting.
                return Ok(empty_recover_result(0, false, true, false));
            }
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            ensure_dir(&self.dir)?;
            let chat_dir = self.chat_dir(&req.id);

            let mut readable_turns: Vec<Value> = Vec::new();
            let mut first_bad_chunk_name: Option<String> = None;
            let mut tail_corrupt = true;
            let mut fresh_meta = match self.load_existing(&req.id) {
                Ok(ExistingLoad::Sharded(m, _)) => {
                    if is_temporary_meta(&m.meta) {
                        return Err("temporary conversations are not stored".into());
                    }
                    let last_idx = m.chunks.len().saturating_sub(1);
                    let mut last_ok = false;
                    for (idx, chunk) in m.chunks.iter().enumerate() {
                        match Self::read_chunk_raw(&chat_dir, chunk.id) {
                            Ok(turns) => {
                                if idx == last_idx {
                                    last_ok = true;
                                }
                                readable_turns.extend(turns);
                            }
                            Err(_) => {
                                if first_bad_chunk_name.is_none() {
                                    first_bad_chunk_name =
                                        Some(format!("chunk-{:06}.json", chunk.id));
                                }
                            }
                        }
                    }
                    tail_corrupt = !last_ok || readable_turns.is_empty();
                    ConversationMeta {
                        version: SCHEMA_VERSION,
                        id: m.id,
                        kind: m.kind,
                        meta: m.meta,
                        session_id: m.session_id.or_else(|| Some(req.session_id.clone())),
                        usage: m.usage,
                        owner: m.owner,
                        carry_over: m.carry_over,
                        move_from: m.move_from,
                        cwd: m.cwd.or_else(|| req.cwd.clone()),
                        recovered: None,
                        updated_at: now_ms(),
                        next_chunk_id: 0,
                        chunks: Vec::new(),
                    }
                }
                Ok(ExistingLoad::Legacy(r, _)) => {
                    if is_temporary_meta(&r.meta) {
                        return Err("temporary conversations are not stored".into());
                    }
                    readable_turns = r.turns;
                    tail_corrupt = readable_turns.is_empty();
                    ConversationMeta {
                        version: SCHEMA_VERSION,
                        id: r.id,
                        kind: r.kind,
                        meta: r.meta,
                        session_id: r.session_id.or_else(|| Some(req.session_id.clone())),
                        usage: r.usage,
                        owner: r.owner,
                        carry_over: r.carry_over,
                        move_from: r.move_from,
                        cwd: r.cwd.or_else(|| req.cwd.clone()),
                        recovered: None,
                        updated_at: now_ms(),
                        next_chunk_id: 0,
                        chunks: Vec::new(),
                    }
                }
                Ok(ExistingLoad::Missing) | Err(_) => {
                    let indexed = self
                        .ensure_index_loaded(&mut state)
                        .ok()
                        .and_then(|idx| idx.entries.get(&req.id).cloned());
                    if let Some(ref e) = indexed
                        && is_temporary_meta(&e.meta)
                    {
                        return Err("temporary conversations are not stored".into());
                    }
                    ConversationMeta {
                        version: SCHEMA_VERSION,
                        id: req.id.clone(),
                        kind: indexed
                            .as_ref()
                            .map(|e| e.kind.clone())
                            .unwrap_or_else(|| default_kind_for_id(&req.id)),
                        meta: indexed
                            .as_ref()
                            .map(|e| e.meta.clone())
                            .unwrap_or_else(|| Value::Object(Default::default())),
                        session_id: Some(req.session_id.clone()),
                        usage: indexed.as_ref().and_then(|e| e.usage.clone()),
                        owner: indexed.as_ref().and_then(|e| e.owner.clone()),
                        carry_over: indexed.as_ref().and_then(|e| e.carry_over),
                        move_from: indexed.as_ref().and_then(|e| e.move_from.clone()),
                        cwd: indexed
                            .as_ref()
                            .and_then(|e| e.cwd.clone())
                            .or_else(|| req.cwd.clone()),
                        recovered: None,
                        updated_at: now_ms(),
                        next_chunk_id: 0,
                        chunks: Vec::new(),
                    }
                }
            };

            let on_disk = fresh_meta.meta.as_object().is_some_and(|m| !m.is_empty());
            let indexed = self
                .ensure_index_loaded(&mut state)
                .ok()
                .and_then(|idx| idx.entries.get(&req.id))
                .map(|e| e.meta.clone());
            let sources = if on_disk {
                [Some(&fresh_meta.meta), None]
            } else {
                [indexed.as_ref(), req.meta.as_ref()]
            };
            let meta = rescued_meta(&req.id, fresh_meta.cwd.as_deref(), &sources);
            if is_temporary_meta(&meta) {
                return Err("temporary conversations are not stored".into());
            }
            fresh_meta.meta = meta;

            // Move damaged dir/file to `.corrupt-<ts>` (never deleted or overwritten).
            let quarantined = self.quarantine_corrupt(&req.id);
            let quarantined_path = quarantined.as_ref().map(|q| {
                if let Some(ref name) = first_bad_chunk_name {
                    let candidate = q.join(name);
                    if candidate.exists() {
                        return candidate.display().to_string();
                    }
                }
                q.display().to_string()
            });

            let limit = req.limit.unwrap_or(60).max(1);
            let (final_turns, added_total, slice_start, prepended_turns) = if readable_turns.is_empty()
            {
                let total = chunk_turns.len();
                let start = total.saturating_sub(limit);
                let window = chunk_turns[start..total].to_vec();
                (chunk_turns, total, start, window)
            } else if tail_corrupt {
                let (merged, _) = recovery::merge_recovered_turns(readable_turns, chunk_turns);
                let total = merged.len();
                let start = total.saturating_sub(limit);
                let window = merged[start..total].to_vec();
                (merged, total, start, window)
            } else {
                let (merged, added) = recovery::merge_recovered_turns(chunk_turns, readable_turns);
                let start = added.saturating_sub(limit);
                let window = merged[start..added].to_vec();
                (merged, added, start, window)
            };

            fresh_meta.recovered = Some(RecoveredState {
                session_id: req.session_id,
                byte_offset: next_byte,
                complete: next_byte == 0,
                transcript_path: Some(source.path.display().to_string()),
                agent: Some(source.agent),
            });
            fresh_meta.updated_at = now_ms();
            let mut metrics = WriteMetrics::default();
            let meta_bytes =
                self.write_all_chunks(&req.id, &mut fresh_meta, &final_turns, &mut metrics)?;
            let entry = index_entry_of_meta(&fresh_meta, meta_bytes);
            let index = self.ensure_index_loaded(&mut state)?;
            index.entries.insert(fresh_meta.id.clone(), entry);
            self.save_index_file(index)?;
            state.index_dirty = false;

            return Ok(RecoverResult {
                prepended_turns,
                added_total,
                total_turns: fresh_meta.total_turns(),
                start_offset: slice_start,
                has_more_on_disk: slice_start > 0,
                has_more_in_transcript: next_byte > 0,
                complete: next_byte == 0,
                found_transcript: true,
                quarantined_path,
            });
        }

        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        ensure_dir(&self.dir)?;
        let chat_dir = self.chat_dir(&req.id);
        ensure_dir(&chat_dir)?;

        let (mut meta, prepended_all) = match self.load_existing(&req.id)? {
            ExistingLoad::Missing => {
                let mut m = ConversationMeta {
                    version: SCHEMA_VERSION,
                    id: req.id.clone(),
                    kind: default_kind_for_id(&req.id),
                    meta: rescued_meta(&req.id, req.cwd.as_deref(), &[req.meta.as_ref()]),
                    session_id: Some(req.session_id.clone()),
                    usage: None,
                    owner: None,
                    carry_over: None,
                    move_from: None,
                    cwd: req.cwd.clone(),
                    recovered: None,
                    updated_at: now_ms(),
                    next_chunk_id: 0,
                    chunks: Vec::new(),
                };
                let mut new_chunks = Vec::new();
                for slice in chunk_turns.chunks(CHUNK_SIZE) {
                    let cid = m.next_chunk_id;
                    m.next_chunk_id += 1;
                    new_chunks.push(Self::write_chunk_atomic(&chat_dir, cid, slice)?);
                }
                m.chunks = new_chunks;
                (m, chunk_turns)
            }
            ExistingLoad::Legacy(record, _) => {
                if is_temporary_meta(&record.meta) {
                    return Err("temporary conversations are not stored".into());
                }
                let mut m = ConversationMeta::from_record(&record);
                let (merged, added) = if req.older_chunk {
                    let n = chunk_turns.len();
                    let mut out = Vec::with_capacity(n + record.turns.len());
                    out.extend(chunk_turns);
                    out.extend(record.turns);
                    (out, n)
                } else {
                    recovery::merge_recovered_turns(chunk_turns, record.turns)
                };
                let prepended = merged[..added].to_vec();
                let mut metrics = WriteMetrics::default();
                let _ = self.write_all_chunks(&req.id, &mut m, &merged, &mut metrics)?;
                (m, prepended)
            }
            ExistingLoad::Sharded(mut m, _) => {
                if is_temporary_meta(&m.meta) {
                    return Err("temporary conversations are not stored".into());
                }
                let to_prepend = if req.older_chunk || m.chunks.is_empty() {
                    chunk_turns
                } else {
                    // Only read the very first chunk (<= 200 turns) to anchor deduplication without touching later chunks.
                    let head_turns = Self::read_chunk_raw(&chat_dir, m.chunks[0].id)?;
                    let (merged_head, added) = recovery::merge_recovered_turns(chunk_turns, head_turns);
                    merged_head[..added].to_vec()
                };
                if !to_prepend.is_empty() {
                    let mut new_chunks = Vec::new();
                    for slice in to_prepend.chunks(CHUNK_SIZE) {
                        let cid = m.next_chunk_id;
                        m.next_chunk_id += 1;
                        new_chunks.push(Self::write_chunk_atomic(&chat_dir, cid, slice)?);
                    }
                    new_chunks.extend(m.chunks);
                    m.chunks = new_chunks;
                }
                (m, to_prepend)
            }
        };

        meta.recovered = Some(RecoveredState {
            session_id: req.session_id,
            byte_offset: next_byte,
            complete: next_byte == 0,
            transcript_path: Some(source.path.display().to_string()),
            agent: Some(source.agent),
        });
        meta.updated_at = now_ms();
        let meta_bytes = Self::write_meta_atomic(&chat_dir, &meta)?;
        let entry = index_entry_of_meta(&meta, meta_bytes);
        let index = self.ensure_index_loaded(&mut state)?;
        index.entries.insert(meta.id.clone(), entry);
        self.save_index_file(index)?;
        state.index_dirty = false;

        let added = prepended_all.len();
        let limit = req.limit.unwrap_or(60).max(1);
        let slice_start = added.saturating_sub(limit);
        let prepended_turns = prepended_all[slice_start..added].to_vec();
        Ok(RecoverResult {
            prepended_turns,
            added_total: added,
            total_turns: meta.total_turns(),
            start_offset: slice_start,
            has_more_on_disk: slice_start > 0,
            has_more_in_transcript: next_byte > 0,
            complete: next_byte == 0,
            found_transcript: true,
            quarantined_path: None,
        })
    }
}

fn record_from_meta(meta: &ConversationMeta) -> StoredConversation {
    StoredConversation {
        version: meta.version,
        id: meta.id.clone(),
        kind: meta.kind.clone(),
        meta: meta.meta.clone(),
        session_id: meta.session_id.clone(),
        usage: meta.usage.clone(),
        turns: Vec::new(),
        owner: meta.owner.clone(),
        carry_over: meta.carry_over,
        move_from: meta.move_from.clone(),
        cwd: meta.cwd.clone(),
        recovered: meta.recovered.clone(),
        updated_at: meta.updated_at,
    }
}

fn merge_with_existing_vec(
    existing: Vec<Value>,
    incoming: Vec<Value>,
    keep_prefix: usize,
    base_first_turn_id: Option<&str>,
) -> Vec<Value> {
    if existing.is_empty() {
        return incoming;
    }
    let anchor = base_first_turn_id
        .filter(|s| !s.is_empty())
        .or_else(|| incoming.first().and_then(turn_id));
    if let Some(aid) = anchor
        && let Some(pos) = existing.iter().position(|t| turn_id(t) == Some(aid))
    {
        let mut out = existing[..pos].to_vec();
        let tail = existing[pos..].to_vec();
        out.extend(merge_tail_by_id(tail, incoming));
        return out;
    }
    if keep_prefix > 0 {
        let take = keep_prefix.min(existing.len());
        let mut out = existing[..take].to_vec();
        let tail = existing[take..].to_vec();
        out.extend(merge_tail_by_id(tail, incoming));
        return out;
    }
    merge_disjoint_or_overlapping(existing, incoming)
}

fn check_write_access(label: &str) -> Result<(), String> {
    if !allowed_webview(label) {
        return Err("not allowed".into());
    }
    Ok(())
}

fn check_read_access(label: &str, lock: &lock::Lock) -> Result<(), String> {
    unlocked(lock)?;
    check_write_access(label)
}

fn guard_webview(webview: &tauri::Webview) -> Result<(), String> {
    check_write_access(webview.label())
}

fn guard_window_and_lock(webview: &tauri::Webview, lock: &lock::Lock) -> Result<(), String> {
    check_read_access(webview.label(), lock)
}

#[derive(Default)]
struct FlushState {
    pending: HashSet<String>,
    last_completed: Option<Instant>,
}

/// Coordinates flushing dirty conversation writers across all open Desk webviews (`main` and `session-*`)
/// before normal quit, Dock quit, or update restart, bounded by `FLUSH_WAIT` (2 s).
pub struct ChatHistoryFlush {
    inner: Mutex<FlushState>,
    done: Condvar,
}

impl Default for ChatHistoryFlush {
    fn default() -> Self {
        Self {
            inner: Mutex::new(FlushState::default()),
            done: Condvar::new(),
        }
    }
}

impl ChatHistoryFlush {
    fn begin(&self, labels: &[String]) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.pending.clear();
        for label in labels {
            state.pending.insert(label.clone());
        }
    }

    fn ack(&self, label: &str) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.pending.remove(label);
        if state.pending.is_empty() {
            self.done.notify_all();
        }
    }

    fn wait(&self, timeout: Duration) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (mut guard, result) = self
            .done
            .wait_timeout_while(guard, timeout, |s| !s.pending.is_empty())
            .unwrap_or_else(|e| e.into_inner());
        guard.pending.clear();
        guard.last_completed = Some(Instant::now());
        !result.timed_out()
    }

    fn mark_done(&self) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.pending.clear();
        state.last_completed = Some(Instant::now());
    }

    fn recently_flushed(&self) -> bool {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state
            .last_completed
            .is_some_and(|t| t.elapsed() < FLUSH_DEDUP_WINDOW)
    }
}

/// Returns true if `flush_on_exit` already completed within the last few seconds (prevents waiting twice).
pub fn recently_flushed(app: &AppHandle) -> bool {
    app.try_state::<ChatHistoryFlush>()
        .is_some_and(|f| f.recently_flushed())
}

/// Asks every open Desk webview (`main` and `session-*`) to flush its dirty chat history writers
/// to disk and waits up to 2 seconds for completion, then syncs `index.json`.
pub fn flush_on_exit(app: &AppHandle) {
    if let Some(flush) = app.try_state::<ChatHistoryFlush>() {
        let labels: Vec<String> = app
            .webview_windows()
            .into_keys()
            .filter(|label| allowed_webview(label))
            .collect();
        if labels.is_empty() {
            flush.mark_done();
        } else {
            flush.begin(&labels);
            for label in &labels {
                let _ = app.emit_to(label.as_str(), FLUSH_EVENT, ());
            }
            let _ = flush.wait(FLUSH_WAIT);
        }
    }
    if let Some(history) = app.try_state::<ChatHistory>() {
        let _ = history.flush_index();
    }
}

/// Acknowledges that a Desk webview finished flushing its pending chat history writes before exit.
/// Allowed while Desk is locked (only from `main` / `session-*`).
#[tauri::command(async)]
pub fn chat_history_flushed(
    webview: tauri::Webview,
    flush: State<ChatHistoryFlush>,
) -> Result<(), String> {
    guard_webview(&webview)?;
    flush.ack(webview.label());
    Ok(())
}

#[tauri::command(async)]
pub fn chat_history_list(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
) -> Result<Vec<ChatHistoryIndexEntry>, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.list()
}

#[tauri::command(async)]
pub fn chat_history_read(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    id: String,
    limit: Option<usize>,
    before: Option<usize>,
) -> Result<Option<ChatHistoryPage>, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.read_page(&id, limit, before)
}

/// Allowed while Desk is locked (only from `main` / `session-*`): agents keep working when the owner
/// steps away, so persisting new turns must never be rejected by the lock screen.
#[tauri::command(async)]
pub fn chat_history_write(
    webview: tauri::Webview,
    history: State<ChatHistory>,
    record: StoredConversation,
    keep_prefix: Option<usize>,
    base_first_turn_id: Option<String>,
    verify: Option<bool>,
    only_if_longer: Option<bool>,
) -> Result<ChatHistoryIndexEntry, String> {
    guard_webview(&webview)?;
    history
        .write_internal(
            record,
            keep_prefix.unwrap_or(0),
            base_first_turn_id.as_deref(),
            verify.unwrap_or(false),
            only_if_longer.unwrap_or(false),
            || {
                let home = env::home();
                Some((accounts::list(&env::support_dir(), &home), home))
            },
        )
        .map(|(entry, _)| entry)
}

/// Allowed while Desk is locked (only from `main` / `session-*`) so live agent session metadata updates persist.
#[tauri::command(async)]
pub fn chat_history_patch_meta(
    webview: tauri::Webview,
    history: State<ChatHistory>,
    id: String,
    patch: MetaPatch,
) -> Result<Option<ChatHistoryIndexEntry>, String> {
    guard_webview(&webview)?;
    history.patch_meta(&id, patch)
}

#[tauri::command(async)]
pub fn chat_history_copy(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    from_id: String,
    to_id: String,
    to_kind: String,
    patch: Option<MetaPatch>,
) -> Result<Option<ChatHistoryIndexEntry>, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.copy(&from_id, &to_id, &to_kind, patch)
}

#[tauri::command(async)]
pub fn chat_history_delete(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    id: String,
) -> Result<bool, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.delete(&id)
}

#[tauri::command(async)]
pub fn chat_history_stats(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
) -> Result<ChatHistoryStats, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.stats(now_ms())
}

#[tauri::command(async)]
pub fn chat_history_recover(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    request: RecoverRequest,
) -> Result<RecoverResult, String> {
    guard_window_and_lock(&webview, &lock)?;
    let home = env::home();
    let all_accounts = accounts::list(&env::support_dir(), &home);
    history.recover(&all_accounts, &home, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample(id: &str, count: usize) -> StoredConversation {
        let turns = (0..count)
            .map(|i| json!({ "id": format!("t{i}"), "role": if i % 2 == 0 { "user" } else { "agent" }, "text": format!("msg {i}"), "at": 1000 + i as i64 }))
            .collect();
        StoredConversation {
            version: SCHEMA_VERSION,
            id: id.into(),
            kind: "loose".into(),
            meta: json!({ "title": format!("Chat {id}"), "createdAt": 1000 }),
            session_id: Some("0f096eef-0a11-4750-93d4-7f09562dc824".into()),
            usage: None,
            turns,
            owner: None,
            carry_over: None,
            move_from: None,
            cwd: None,
            recovered: None,
            updated_at: 2000,
        }
    }

    #[test]
    fn writes_atomically_with_owner_only_permissions_and_paginates_without_turn_limit() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let entry = store.write(sample("c1", 250), 0, true, false).unwrap();
        assert_eq!(entry.turn_count, 250);
        assert!(entry.byte_size > 0);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dmode = fs::metadata(store.dir()).unwrap().permissions().mode() & 0o777;
            let cdir_mode = fs::metadata(store.chat_dir("c1")).unwrap().permissions().mode() & 0o777;
            let mmode = fs::metadata(store.meta_path("c1")).unwrap().permissions().mode() & 0o777;
            let cmode = fs::metadata(ChatHistory::chunk_path_in(&store.chat_dir("c1"), 0))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dmode, 0o700);
            assert_eq!(cdir_mode, 0o700);
            assert_eq!(mmode, 0o600);
            assert_eq!(cmode, 0o600);
        }

        let tail = store.read_page("c1", Some(30), None).unwrap().unwrap();
        assert_eq!(
            (tail.start_offset, tail.turns.len(), tail.total_turns, tail.has_more),
            (220, 30, 250, true)
        );
        assert_eq!(tail.turns[0]["id"], "t220");
        assert_eq!(tail.turns[29]["id"], "t249");

        let older = store.read_page("c1", Some(40), Some(tail.start_offset)).unwrap().unwrap();
        assert_eq!((older.start_offset, older.turns.len(), older.has_more), (180, 40, true));
        assert_eq!(older.turns[0]["id"], "t180");
        assert_eq!(older.turns[39]["id"], "t219");
    }

    #[test]
    fn keep_prefix_and_stale_prefix_anchor_merge_without_cutting_or_duplicating() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        store.write(sample("c1", 100), 0, false, false).unwrap();

        // Suppose another window or transcript recovery prepended turns onto disk so `t80` is now at
        // index 80, while this window still holds stale `keep_prefix = 0` and `base_first_turn_id = "t80"`.
        let mut tail_only = sample("c1", 0);
        tail_only.turns = (80..102)
            .map(|i| json!({ "id": format!("t{i}"), "role": "user", "text": format!("msg {i}"), "at": 1000 + i as i64 }))
            .collect();
        let (updated, _) = store
            .write_with_anchor(tail_only, 0, Some("t80"), true, false, None)
            .unwrap();
        assert_eq!(updated.turn_count, 102);

        let full = store.read_page("c1", None, None).unwrap().unwrap();
        assert_eq!(full.turns.len(), 102);
        assert_eq!(full.turns[0]["id"], "t0");
        assert_eq!(full.turns[79]["id"], "t79");
        assert_eq!(full.turns[80]["id"], "t80");
        assert_eq!(full.turns[101]["id"], "t101");

        // Concurrent append from a second window (`t102`) is preserved when first window saves `[t80..t101, t103]`.
        let mut win_b = sample("c1", 0);
        win_b.turns = vec![
            json!({ "id": "t101", "role": "user", "text": "msg 101", "at": 1101 }),
            json!({ "id": "t102", "role": "agent", "text": "from window B", "at": 1102 }),
        ];
        store
            .write_with_anchor(win_b, 101, Some("t101"), false, false, None)
            .unwrap();

        let mut win_a = sample("c1", 0);
        win_a.turns = vec![
            json!({ "id": "t101", "role": "user", "text": "msg 101", "at": 1101 }),
            json!({ "id": "t103", "role": "user", "text": "from window A", "at": 1103 }),
        ];
        store
            .write_with_anchor(win_a, 101, Some("t101"), true, false, None)
            .unwrap();

        let merged = store.read_page("c1", None, None).unwrap().unwrap();
        assert_eq!(merged.turns.len(), 104);
        assert_eq!(merged.turns[102]["id"], "t102");
        assert_eq!(merged.turns[103]["id"], "t103");
    }

    #[test]
    fn appending_one_turn_to_5000_turn_chat_rewrites_only_last_chunk() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        // Seed 5,000 turns (25 chunks of 200 turns, ~250 bytes/turn ≈ 1.25 MB total).
        let mut big = sample("manager-1", 0);
        let body = "x".repeat(220);
        big.turns = (0..5_000)
            .map(|i| json!({ "id": format!("t{i}"), "role": if i % 2 == 0 { "user" } else { "agent" }, "text": format!("{body}-{i}"), "at": 10_000 + i as i64 }))
            .collect();
        let seeded = store.write(big, 0, false, false).unwrap();
        assert_eq!(seeded.turn_count, 5_000);

        // Append 1 new turn from a 60-turn UI window (t4940..t5000).
        let mut tail = sample("manager-1", 0);
        tail.turns = (4_940..=5_000)
            .map(|i| json!({ "id": format!("t{i}"), "role": if i % 2 == 0 { "user" } else { "agent" }, "text": format!("{body}-{i}"), "at": 10_000 + i as i64 }))
            .collect();
        let (entry, metrics) = store
            .write_with_anchor(tail, 4_940, Some("t4940"), false, false, None)
            .unwrap();

        assert_eq!(entry.turn_count, 5_001);
        assert!(metrics.chunks_read <= 2, "expected <=2 chunks read, got {}", metrics.chunks_read);
        assert!(metrics.chunks_written <= 2, "expected <=2 chunks written, got {}", metrics.chunks_written);
        assert!(
            metrics.bytes_written < 256 * 1024,
            "expected <256 KB written for 1 turn in 5000-turn chat, got {} bytes",
            metrics.bytes_written
        );
        let page = store.read_page("manager-1", Some(3), None).unwrap().unwrap();
        assert_eq!(page.total_turns, 5_001);
        assert_eq!(page.turns[2]["id"], "t5000");
    }

    #[test]
    fn corrupt_existing_file_is_quarantined_and_recovered_from_transcript_instead_of_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let sid = "0f096eef-0a11-4750-93d4-7f09562dc824";

        // Prepare a mock Claude transcript with 2 earlier turns.
        let claude_dir = dir.path().join("claude-cfg");
        let proj = crate::conversations::folder(&claude_dir.join("projects"), Path::new("/proj"));
        fs::create_dir_all(&proj).unwrap();
        let transcript = proj.join(format!("{sid}.jsonl"));
        let line_u = json!({
            "type": "user",
            "uuid": "u1",
            "sessionId": sid,
            "timestamp": "2026-01-01T00:00:01Z",
            "message": { "role": "user", "content": "Stare pytanie 1" }
        });
        let line_a = json!({
            "type": "assistant",
            "uuid": "a1",
            "sessionId": sid,
            "timestamp": "2026-01-01T00:00:02Z",
            "message": { "model": "claude-opus-5-6", "stop_reason": "end_turn", "content": [{ "type": "text", "text": "Stara odpowiedź 1" }] }
        });
        fs::write(&transcript, format!("{line_u}\n{line_a}\n")).unwrap();
        let acc = Account {
            id: "claude-default".into(),
            agent: "claude".into(),
            name: "Claude".into(),
            dir: claude_dir.display().to_string(),
            is_default: true,
            builtin: true,
            api_provider: None,
            api_model: None,
        };

        // Write a corrupt legacy history file on disk.
        ensure_dir(store.dir()).unwrap();
        let corrupt_path = store.legacy_file_path("c-broken");
        fs::write(&corrupt_path, b"{not valid json!!!").unwrap();

        let mut incoming = sample("c-broken", 0);
        incoming.session_id = Some(sid.into());
        incoming.cwd = Some("/proj".into());
        incoming.owner = Some(json!({ "agent": "claude", "account": "claude-default" }));
        incoming.turns = vec![json!({ "id": "live-1", "role": "user", "text": "Nowa wiadomość", "at": 1_800_000_000_000i64 })];

        let (entry, metrics) = store
            .write_with_anchor(
                incoming,
                0,
                Some("live-1"),
                true,
                false,
                Some((&[acc], dir.path())),
            )
            .unwrap();

        // Corrupt file must be preserved under a `.corrupt-` quarantine name, never deleted!
        let quarantined = metrics.quarantined.expect("corrupt file must be quarantined");
        assert!(quarantined.exists());
        assert_eq!(fs::read(&quarantined).unwrap(), b"{not valid json!!!");
        assert!(!corrupt_path.exists());

        // Earlier turns from the agent transcript were recovered before the live turn.
        assert_eq!(metrics.recovered_turns, 2);
        assert_eq!(entry.turn_count, 3);
        let page = store.read_page("c-broken", None, None).unwrap().unwrap();
        assert_eq!(page.turns[0]["text"], "Stare pytanie 1");
        assert_eq!(page.turns[2]["text"], "Nowa wiadomość");

        // Quarantine backup must never appear in `list()`.
        let listed = store.list().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "c-broken");
    }

    #[test]
    fn corrupt_chunk_reports_path_on_read_and_repairs_on_open_without_deleting_damaged_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let sid = "0f096eef-0a11-4750-93d4-7f09562dc824";

        let mut initial = sample("c-chunk-broken", 2);
        initial.session_id = Some(sid.into());
        initial.cwd = Some("/proj".into());
        initial.recovered = Some(RecoveredState {
            session_id: sid.into(),
            byte_offset: 0,
            complete: true,
            transcript_path: None,
            agent: Some("claude".into()),
        });
        store.write(initial, 0, true, false).unwrap();

        let chat_dir = store.chat_dir("c-chunk-broken");
        let chunk_path = ChatHistory::chunk_path_in(&chat_dir, 0);
        fs::write(&chunk_path, b"{BROKEN_JSON_TEST!!!").unwrap();

        // Reading returns the exact corrupt path without deleting or modifying the damaged chunk.
        let page = store.read_page("c-chunk-broken", Some(60), None).unwrap().unwrap();
        assert_eq!(page.corrupt_path.as_deref(), Some(chunk_path.to_str().unwrap()));
        assert!(page.turns.is_empty());
        assert_eq!(fs::read(&chunk_path).unwrap(), b"{BROKEN_JSON_TEST!!!");

        // Without an agent transcript, repair_corrupt leaves the damaged file completely intact.
        let no_transcript = store
            .recover(
                &[],
                dir.path(),
                RecoverRequest {
                    id: "c-chunk-broken".into(),
                    agent: "claude".into(),
                    account: None,
                    cwd: Some("/proj".into()),
                    session_id: sid.into(),
                    older_chunk: false,
                    limit: Some(60),
                    repair_corrupt: true,
                    meta: None,
                },
            )
            .unwrap();
        assert!(!no_transcript.found_transcript);
        assert!(no_transcript.quarantined_path.is_none());
        assert_eq!(fs::read(&chunk_path).unwrap(), b"{BROKEN_JSON_TEST!!!");

        // With an agent transcript present, repair_corrupt quarantines the damaged dir and recovers even though `recovered.complete` was true.
        let claude_dir = dir.path().join("claude-cfg");
        let proj = crate::conversations::folder(&claude_dir.join("projects"), Path::new("/proj"));
        fs::create_dir_all(&proj).unwrap();
        let transcript = proj.join(format!("{sid}.jsonl"));
        let line_u = json!({
            "type": "user",
            "uuid": "u1",
            "sessionId": sid,
            "timestamp": "2026-01-01T00:00:01Z",
            "message": { "role": "user", "content": "Napisz jedno slowo: PRZED1" }
        });
        let line_a = json!({
            "type": "assistant",
            "uuid": "a1",
            "sessionId": sid,
            "timestamp": "2026-01-01T00:00:02Z",
            "message": { "model": "claude-opus-5-6", "stop_reason": "end_turn", "content": [{ "type": "text", "text": "PRZED1" }] }
        });
        fs::write(&transcript, format!("{line_u}\n{line_a}\n")).unwrap();
        let acc = Account {
            id: "claude-default".into(),
            agent: "claude".into(),
            name: "Claude".into(),
            dir: claude_dir.display().to_string(),
            is_default: true,
            builtin: true,
            api_provider: None,
            api_model: None,
        };

        let repaired = store
            .recover(
                &[acc],
                dir.path(),
                RecoverRequest {
                    id: "c-chunk-broken".into(),
                    agent: "claude".into(),
                    account: Some("claude-default".into()),
                    cwd: Some("/proj".into()),
                    session_id: sid.into(),
                    older_chunk: false,
                    limit: Some(60),
                    repair_corrupt: true,
                    meta: None,
                },
            )
            .unwrap();
        assert!(repaired.found_transcript);
        assert_eq!(repaired.prepended_turns.len(), 2);
        let qpath = PathBuf::from(repaired.quarantined_path.expect("quarantined path"));
        assert!(qpath.exists());
        assert_eq!(fs::read(&qpath).unwrap(), b"{BROKEN_JSON_TEST!!!");

        // Subsequent read is healthy with both recovered turns and no corrupt_path.
        let healthy = store.read_page("c-chunk-broken", Some(60), None).unwrap().unwrap();
        assert!(healthy.corrupt_path.is_none());
        assert_eq!(healthy.turns.len(), 2);
        assert_eq!(healthy.turns[0]["text"], "Napisz jedno slowo: PRZED1");
    }

    #[test]
    fn repair_without_an_index_entry_keeps_the_settings_from_the_request() {
        let dir = tempfile::tempdir().unwrap();
        let sid = "0f096eef-0a11-4750-93d4-7f09562dc824";
        let claude_dir = dir.path().join("claude-cfg");
        let proj = crate::conversations::folder(&claude_dir.join("projects"), Path::new("/proj"));
        fs::create_dir_all(&proj).unwrap();
        let line = json!({
            "type": "user", "uuid": "u1", "sessionId": sid, "timestamp": "2026-01-01T00:00:01Z",
            "message": { "role": "user", "content": "PRZED1" }
        });
        fs::write(proj.join(format!("{sid}.jsonl")), format!("{line}\n")).unwrap();
        let acc = Account {
            id: "claude-default".into(),
            agent: "claude".into(),
            name: "Claude".into(),
            dir: claude_dir.display().to_string(),
            is_default: true,
            builtin: true,
            api_provider: None,
            api_model: None,
        };
        let store = ChatHistory::new(dir.path());
        let repair = |id: &str, meta: Option<Value>| {
            let chat_dir = store.chat_dir(id);
            ensure_dir(&chat_dir).unwrap();
            fs::write(chat_dir.join(META_FILE), b"{BROKEN").unwrap();
            let done = store
                .recover(
                    std::slice::from_ref(&acc),
                    dir.path(),
                    RecoverRequest {
                        id: id.into(),
                        agent: "claude".into(),
                        account: Some("claude-default".into()),
                        cwd: Some("/proj".into()),
                        session_id: sid.into(),
                        older_chunk: false,
                        limit: Some(60),
                        repair_corrupt: true,
                        meta,
                    },
                )
                .unwrap();
            assert!(done.found_transcript);
            let listed = store.list().unwrap().into_iter().find(|e| e.id == id).unwrap();
            assert_eq!(store.read_page(id, None, None).unwrap().unwrap().meta, listed.meta);
            listed.meta
        };

        let known = repair("seschat:a", Some(json!({ "title": "Praca", "createdAt": 5, "cwd": "/elsewhere", "tile": null })));
        assert_eq!(known, json!({ "title": "Praca", "createdAt": 5, "cwd": "/elsewhere", "tile": "a" }));
        // An older window sends no settings: what follows from the id and the folder is still written.
        assert_eq!(repair("seschat:b", None), json!({ "cwd": "/proj", "tile": "b" }));
    }

    #[test]
    fn migration_race_merges_12_legacy_turns_with_1_live_turn_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());

        // Live session wrote turn #13 (newer timestamp) before migration finished copying 12 legacy turns.
        let mut live = sample("c-race", 0);
        live.updated_at = 5_000;
        live.turns = vec![json!({ "id": "t12", "role": "user", "text": "msg 12", "at": 5_000 })];
        store.write(live, 0, false, false).unwrap();

        let mut legacy = sample("c-race", 12);
        legacy.updated_at = 1_011;
        let entry = store.write(legacy, 0, true, true).unwrap();
        assert_eq!(entry.turn_count, 13);

        let full = store.read_page("c-race", None, None).unwrap().unwrap();
        assert_eq!(full.turns.len(), 13);
        assert_eq!(full.turns[0]["id"], "t0");
        assert_eq!(full.turns[11]["id"], "t11");
        assert_eq!(full.turns[12]["id"], "t12");
    }

    #[test]
    fn temporary_chats_are_rejected_and_delete_removes_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let mut temp = sample("tmp-1", 4);
        temp.meta = json!({ "title": "Temp", "temporary": true });
        assert!(store.write(temp, 0, false, false).is_err());
        assert!(!store.chat_dir("tmp-1").exists());

        store.write(sample("c1", 4), 0, false, false).unwrap();
        assert!(store.chat_dir("c1").exists());
        assert!(store.delete("c1").unwrap());
        assert!(!store.chat_dir("c1").exists());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn copy_and_patch_meta_preserve_full_turns_without_loading_them_in_js() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        store.write(sample("seschat:a", 240), 0, false, false).unwrap();
        store
            .patch_meta(
                "seschat:a",
                MetaPatch {
                    session_id: Some(Some("18f4a809-bf1a-49c3-b7a3-ccbc13fbcd9f".into())),
                    ..MetaPatch::default()
                },
            )
            .unwrap();
        store
            .copy("seschat:a", "closed:r1:a", "closed", None)
            .unwrap();
        store.delete("seschat:a").unwrap();
        store
            .copy("closed:r1:a", "seschat:b", "tile", None)
            .unwrap();
        let restored = store.read_page("seschat:b", None, None).unwrap().unwrap();
        assert_eq!(restored.turns.len(), 240);
        assert_eq!(
            restored.session_id.as_deref(),
            Some("18f4a809-bf1a-49c3-b7a3-ccbc13fbcd9f")
        );
    }

    #[test]
    fn only_if_longer_never_downgrades_already_migrated_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        store.write(sample("c1", 50), 0, false, false).unwrap();
        let entry = store.write(sample("c1", 10), 0, true, true).unwrap();
        assert_eq!(entry.turn_count, 50);
    }

    #[test]
    fn allowed_webview_restricts_to_desk_windows() {
        assert!(allowed_webview("main"));
        assert!(allowed_webview("session-project-demo"));
        assert!(!allowed_webview("preview"));
        assert!(!allowed_webview("freefall"));
        assert!(!allowed_webview("freefall-marks"));
    }

    #[test]
    fn locked_desk_allows_writes_from_desk_windows_but_blocks_reads_and_untrusted_webviews() {
        let lock = lock::Lock::default();
        assert!(check_write_access("main").is_ok());
        assert!(check_write_access("session-a").is_ok());
        assert!(check_write_access("preview").is_err());
        assert!(check_read_access("main", &lock).is_ok());

        lock.set_locked_for_test(true);
        // Active agents keep writing while Desk is locked.
        assert!(check_write_access("main").is_ok());
        assert!(check_write_access("session-a").is_ok());
        assert!(check_write_access("preview").is_err());
        // Reads, listings, recovery and deletes stay blocked while locked.
        assert!(check_read_access("main", &lock).is_err());
        assert!(check_read_access("session-a", &lock).is_err());
        assert!(check_read_access("preview", &lock).is_err());
    }

    #[test]
    fn stats_reports_age_buckets_without_deleting_anything() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let now = 200 * DAY_MS;
        let mut old = sample("old", 2);
        old.turns[1]["at"] = json!(5 * DAY_MS);
        store.write(old, 0, false, false).unwrap();
        let mut fresh = sample("fresh", 2);
        fresh.turns[1]["at"] = json!(now - DAY_MS);
        store.write(fresh, 0, false, false).unwrap();

        let st = store.stats(now).unwrap();
        assert_eq!(st.total_conversations, 2);
        assert_eq!(st.older_than_180d_count, 1);
        assert_eq!(st.older_than_30d_count, 1);
        assert!(store.chat_dir("old").exists());
    }

    #[test]
    fn flush_coordinator_waits_for_all_windows_and_honors_timeout() {
        let coord = std::sync::Arc::new(ChatHistoryFlush::default());
        assert!(!coord.recently_flushed());
        let labels = vec!["main".to_string(), "session-1".to_string()];
        coord.begin(&labels);
        let worker = std::sync::Arc::clone(&coord);
        std::thread::spawn(move || {
            worker.ack("main");
            worker.ack("session-1");
        });
        assert!(coord.wait(Duration::from_secs(1)));
        assert!(coord.recently_flushed());

        // When a window does not respond, wait returns cleanly once the deadline expires.
        coord.begin(&["main".to_string()]);
        assert!(!coord.wait(Duration::from_millis(20)));
    }
}
