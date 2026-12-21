//! Daily-refreshed Artificial Analysis Models Leaderboard scraper & disk cache.
//!
//! Fetches the public HTML leaderboard at `https://artificialanalysis.ai/leaderboards/models`,
//! extracts model benchmark objects from Next.js RSC (`self.__next_f.push(...)`) payloads
//! using only `std` + `serde_json`, and caches the snapshot atomically to
//! `<support_dir>/model-benchmarks.json` with a 24-hour TTL.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

pub const SOURCE_URL: &str = "https://artificialanalysis.ai/leaderboards/models";
pub const CACHE_FILE: &str = "model-benchmarks.json";
pub const CACHE_TTL_MS: i64 = 86_400_000; // 24 hours
const FETCH_TIMEOUT_SECS: u64 = 12;
const MAX_RESPONSE_BYTES: usize = 24 * 1024 * 1024;
const MAX_BACKSCAN_BYTES: usize = 32 * 1024;
const MAX_OBJECT_BYTES: usize = 64 * 1024;
const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

static REFRESH_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelBenchmark {
    pub slug: String,
    pub release_slug: String,
    pub release_name: String,
    pub name: String,
    pub short_name: String,
    pub creator: String,
    pub intelligence_index: Option<f64>,
    pub cost_per_task_usd: Option<f64>,
    pub price_1m_input: Option<f64>,
    pub price_1m_output: Option<f64>,
    pub context_window_tokens: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelBenchmarksSnapshot {
    pub source: String,
    pub fetched_at_ms: i64,
    pub stale: bool,
    pub models: Vec<ModelBenchmark>,
}

impl ModelBenchmarksSnapshot {
    pub fn empty_stale() -> Self {
        Self {
            source: SOURCE_URL.to_string(),
            fetched_at_ms: 0,
            stale: true,
            models: Vec::new(),
        }
    }
}

pub fn cache_path(support_dir: &Path) -> PathBuf {
    support_dir.join(CACHE_FILE)
}

/// True when the cached snapshot has models and is younger than 24 hours.
pub fn is_cache_fresh(snapshot: &ModelBenchmarksSnapshot, now_ms: i64) -> bool {
    if snapshot.models.is_empty() || snapshot.fetched_at_ms <= 0 {
        return false;
    }
    // Reject implausibly far-future timestamps (>5 min ahead of wall clock).
    if snapshot.fetched_at_ms > now_ms.saturating_add(300_000) {
        return false;
    }
    now_ms.saturating_sub(snapshot.fetched_at_ms) < CACHE_TTL_MS
}

pub fn read_cache(support_dir: &Path) -> Option<ModelBenchmarksSnapshot> {
    let path = cache_path(support_dir);
    let bytes = std::fs::read(&path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn write_cache_atomic(
    support_dir: &Path,
    snapshot: &ModelBenchmarksSnapshot,
) -> Result<(), String> {
    std::fs::create_dir_all(support_dir).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(snapshot).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(support_dir).map_err(|e| e.to_string())?;
    tmp.write_all(&bytes).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(cache_path(support_dir))
        .map_err(|e| e.error.to_string())?;
    Ok(())
}

/// Returns a fresh cached snapshot if within 24h TTL (unless `force` is true),
/// otherwise fetches and parses the leaderboard HTML and persists atomically.
/// Gracefully degrades to stale cache or an empty stale snapshot on network/parse error.
pub fn get_or_refresh_with<F>(
    support_dir: &Path,
    force: bool,
    now_ms: i64,
    fetch_html: F,
) -> ModelBenchmarksSnapshot
where
    F: FnOnce() -> Result<String, String>,
{
    let cached = read_cache(support_dir);
    if !force
        && let Some(mut snap) = cached.clone()
        && is_cache_fresh(&snap, now_ms)
    {
        snap.stale = false;
        return snap;
    }

    if let Ok(html) = fetch_html() {
        let models = parse_leaderboard_html(&html);
        if !models.is_empty() {
            let fresh = ModelBenchmarksSnapshot {
                source: SOURCE_URL.to_string(),
                fetched_at_ms: now_ms,
                stale: false,
                models,
            };
            let _ = write_cache_atomic(support_dir, &fresh);
            return fresh;
        }
    }

    if let Some(mut snap) = cached
        && !snap.models.is_empty()
    {
        snap.stale = true;
        return snap;
    }

    ModelBenchmarksSnapshot::empty_stale()
}

fn fetch_leaderboard_html() -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
        .build();
    let resp = agent
        .get(SOURCE_URL)
        .set("User-Agent", USER_AGENT)
        .set(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .set("Accept-Language", "en-US,en;q=0.9")
        .set("Accept-Encoding", "identity")
        .call()
        .map_err(|e| e.to_string())?;
    if !(200..300).contains(&resp.status()) {
        return Err(format!("HTTP {}", resp.status()));
    }
    let mut buf = Vec::new();
    resp.into_reader()
        .take(MAX_RESPONSE_BYTES as u64)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Tauri command returning daily-cached Artificial Analysis model benchmarks.
/// Pass `force: true` to bypass the 24h disk cache and fetch live data immediately.
#[tauri::command(async)]
pub async fn model_benchmarks_get(force: Option<bool>) -> Result<ModelBenchmarksSnapshot, String> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = REFRESH_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let support_dir = crate::env::support_dir();
        let now_ms = chrono::Utc::now().timestamp_millis();
        get_or_refresh_with(&support_dir, force, now_ms, fetch_leaderboard_html)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Parses Artificial Analysis leaderboard HTML (Next.js RSC chunks or inline JSON)
/// into a deduplicated list of `ModelBenchmark` entries using only `std` + `serde_json`.
pub fn parse_leaderboard_html(html: &str) -> Vec<ModelBenchmark> {
    let rsc_stream = extract_rsc_stream(html);
    let mut models = if !rsc_stream.is_empty() {
        extract_benchmarks_from_text(&rsc_stream)
    } else {
        Vec::new()
    };

    if models.is_empty() {
        models = extract_benchmarks_from_text(html);
    }

    if models.is_empty() && html.contains("\\\"intelligenceIndex") {
        let unescaped = unescape_js_string(html);
        models = extract_benchmarks_from_text(&unescaped);
    }

    dedupe_benchmarks(models)
}

/// Concatenates and unescapes all `self.__next_f.push([<n>, "<payload>"])` string chunks
/// so JSON objects split across RSC streaming boundaries are reassembled cleanly.
fn extract_rsc_stream(html: &str) -> String {
    let bytes = html.as_bytes();
    let mut out = String::new();
    let mut cursor = 0usize;
    let needle = "__next_f.push(";

    while let Some(rel) = html[cursor..].find(needle) {
        let mut i = cursor + rel + needle.len();
        cursor = i;

        i = skip_ws(bytes, i);
        if i >= bytes.len() || bytes[i] != b'[' {
            continue;
        }
        i += 1;
        i = skip_ws(bytes, i);

        // Skip chunk type number (e.g. `1`, `2`, `3`).
        let num_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == num_start {
            continue;
        }
        i = skip_ws(bytes, i);
        if i >= bytes.len() || bytes[i] != b',' {
            continue;
        }
        i += 1;
        i = skip_ws(bytes, i);
        if i >= bytes.len() || (bytes[i] != b'"' && bytes[i] != b'\'') {
            continue;
        }

        let quote_start = i;
        let Some(quote_end) = find_js_string_end(html, quote_start) else {
            continue;
        };
        cursor = quote_end + 1;

        let raw_literal = &html[quote_start..=quote_end];
        if bytes[quote_start] == b'"' {
            if let Ok(decoded) = serde_json::from_str::<String>(raw_literal) {
                out.push_str(&decoded);
            } else {
                out.push_str(&unescape_js_string(&html[quote_start + 1..quote_end]));
            }
        } else {
            out.push_str(&unescape_js_string(&html[quote_start + 1..quote_end]));
        }
    }

    out
}

fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

fn find_js_string_end(s: &str, start_quote: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let quote = *bytes.get(start_quote)?;
    let mut i = start_quote + 1;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' {
            i += 1;
            if i < bytes.len() {
                i += s[i..].chars().next().map_or(1, char::len_utf8);
            }
            continue;
        }
        if b == quote {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn unescape_js_string(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        let Some(esc) = chars.next() else {
            break;
        };
        match esc {
            '"' => out.push('"'),
            '\'' => out.push('\''),
            '\\' => out.push('\\'),
            '/' => out.push('/'),
            'n' => out.push('\n'),
            'r' => out.push('\r'),
            't' => out.push('\t'),
            'b' => out.push('\u{0008}'),
            'f' => out.push('\u{000C}'),
            'u' => {
                let mut hex = String::with_capacity(4);
                for _ in 0..4 {
                    if let Some(h) = chars.next() {
                        hex.push(h);
                    }
                }
                if let Ok(code) = u16::from_str_radix(&hex, 16) {
                    if (0xD800..=0xDBFF).contains(&code) {
                        // Surrogate pair: check for following `\uXXXX`.
                        let mut clone = chars.clone();
                        if clone.next() == Some('\\') && clone.next() == Some('u') {
                            let mut low_hex = String::with_capacity(4);
                            for _ in 0..4 {
                                if let Some(h) = clone.next() {
                                    low_hex.push(h);
                                }
                            }
                            if let Ok(low) = u16::from_str_radix(&low_hex, 16)
                                && (0xDC00..=0xDFFF).contains(&low)
                            {
                                let combined = 0x10000
                                    + (((code as u32) - 0xD800) << 10)
                                    + ((low as u32) - 0xDC00);
                                if let Some(c) = char::from_u32(combined) {
                                    out.push(c);
                                    chars = clone;
                                    continue;
                                }
                            }
                        }
                    } else if let Some(c) = char::from_u32(code as u32) {
                        out.push(c);
                        continue;
                    }
                }
                out.push_str("\\u");
                out.push_str(&hex);
            }
            other => out.push(other),
        }
    }
    out
}

/// Anchor-based balanced JSON object extractor.
/// Immune to unbalanced quotes or braces in unrelated parts of the HTML/RSC stream.
fn extract_benchmarks_from_text(text: &str) -> Vec<ModelBenchmark> {
    let anchors = collect_metric_anchors(text);
    if anchors.is_empty() {
        return Vec::new();
    }

    let mut results = Vec::new();
    let mut visited_ranges: Vec<(usize, usize)> = Vec::new();
    let mut parsed_starts: HashSet<usize> = HashSet::new();

    for anchor in anchors {
        if visited_ranges.iter().any(|&(s, e)| anchor > s && anchor < e) {
            continue;
        }

        let mut win_start = anchor.saturating_sub(MAX_BACKSCAN_BYTES);
        while win_start > 0 && !text.is_char_boundary(win_start) {
            win_start -= 1;
        }

        let prefix_bytes = text[win_start..anchor].as_bytes();
        let mut enclosing_json_depth = 0usize;
        let mut candidates_checked = 0usize;

        for rel in (0..prefix_bytes.len()).rev() {
            if prefix_bytes[rel] != b'{' {
                continue;
            }
            candidates_checked += 1;
            if candidates_checked > 128 {
                break;
            }
            let open_idx = win_start + rel;
            if parsed_starts.contains(&open_idx) {
                continue;
            }
            let Some(close_idx) = find_balanced_json_object_end(text, open_idx, MAX_OBJECT_BYTES)
            else {
                continue;
            };
            if close_idx <= anchor {
                continue;
            }

            let slice = &text[open_idx..=close_idx];
            let Ok(Value::Object(map)) = serde_json::from_str::<Value>(slice) else {
                continue;
            };

            enclosing_json_depth += 1;
            if let Some(bench) = benchmark_from_object(&map) {
                parsed_starts.insert(open_idx);
                visited_ranges.push((open_idx, close_idx));
                results.push(bench);
                break;
            }
            // Allow stepping out at most 2 parent object levels (e.g. from `evaluations`).
            if enclosing_json_depth >= 3 {
                break;
            }
        }
    }

    results
}

fn collect_metric_anchors(text: &str) -> Vec<usize> {
    let bytes = text.as_bytes();
    let mut anchors = Vec::new();
    for needle in [
        "\"intelligenceIndex\"",
        "\"intelligenceIndexCostPerTask\"",
        "\"artificial_analysis_intelligence_index\"",
    ] {
        let mut offset = 0usize;
        while let Some(rel) = text[offset..].find(needle) {
            let pos = offset + rel;
            let after = skip_ws(bytes, pos + needle.len());
            if after < bytes.len() && bytes[after] == b':' {
                anchors.push(pos);
            }
            offset = pos + needle.len();
        }
    }
    anchors.sort_unstable();
    anchors.dedup();
    anchors
}

fn find_balanced_json_object_end(text: &str, open_idx: usize, max_len: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if bytes.get(open_idx) != Some(&b'{') {
        return None;
    }
    let limit = (open_idx + max_len).min(bytes.len());
    let mut depth = 0usize;
    let mut in_string = false;
    let mut i = open_idx;

    while i < limit {
        let b = bytes[i];
        if in_string {
            if b == b'\\' {
                i += 1;
                if i < limit {
                    i += text[i..].chars().next().map_or(1, char::len_utf8);
                }
                continue;
            }
            if b == b'"' {
                in_string = false;
            } else if b < 0x20 {
                // Unescaped control character cannot appear inside valid JSON strings.
                return None;
            }
        } else {
            match b {
                b'"' => in_string = true,
                b'{' => depth += 1,
                b'}' => {
                    depth = depth.checked_sub(1)?;
                    if depth == 0 {
                        return Some(i);
                    }
                }
                _ => {}
            }
        }
        i += 1;
    }

    None
}

fn clean_str(val: Option<&Value>) -> Option<String> {
    let s = val?.as_str()?.trim();
    if s.is_empty() || s.starts_with('$') {
        return None;
    }
    Some(s.to_string())
}

fn clean_f64(val: Option<&Value>) -> Option<f64> {
    match val? {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() || t.starts_with('$') {
                return None;
            }
            t.parse::<f64>().ok().filter(|x| x.is_finite())
        }
        _ => None,
    }
}

fn clean_u64(val: Option<&Value>) -> Option<u64> {
    match val? {
        Value::Number(n) => n.as_u64().or_else(|| {
            n.as_f64()
                .filter(|x| x.is_finite() && *x >= 0.0)
                .map(|x| x.round() as u64)
        }),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() || t.starts_with('$') {
                return None;
            }
            t.parse::<u64>().ok()
        }
        _ => None,
    }
}

fn slugify(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = true;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

fn benchmark_from_object(map: &serde_json::Map<String, Value>) -> Option<ModelBenchmark> {
    let intelligence_index = clean_f64(map.get("intelligenceIndex"))
        .or_else(|| clean_f64(map.get("artificialAnalysisIntelligenceIndex")))
        .or_else(|| {
            map.get("evaluations")
                .and_then(|e| clean_f64(e.get("artificial_analysis_intelligence_index")))
        })
        .filter(|&v| v > 0.0);

    let cost_per_task_usd = clean_f64(map.get("intelligenceIndexCostPerTask"))
        .or_else(|| clean_f64(map.get("costPerTaskUsd")))
        .or_else(|| clean_f64(map.get("costPerTask")))
        .filter(|&v| v >= 0.0);

    if intelligence_index.is_none() && cost_per_task_usd.is_none() {
        return None;
    }

    let release_obj = map.get("release").and_then(Value::as_object);
    let release_slug_opt = release_obj
        .and_then(|r| clean_str(r.get("slug")))
        .or_else(|| clean_str(map.get("releaseSlug")));
    let release_name_opt = release_obj
        .and_then(|r| clean_str(r.get("name")))
        .or_else(|| clean_str(map.get("releaseName")));

    let name_opt = clean_str(map.get("name"));
    let short_name_opt =
        clean_str(map.get("shortName")).or_else(|| clean_str(map.get("short_name")));
    let explicit_slug_opt = clean_str(map.get("slug")).or_else(|| clean_str(map.get("modelSlug")));
    let id_opt = clean_str(map.get("id"));

    // Require at least one concrete model identifier so bare metric containers don't match.
    if name_opt.is_none()
        && short_name_opt.is_none()
        && release_name_opt.is_none()
        && explicit_slug_opt.is_none()
        && release_slug_opt.is_none()
    {
        return None;
    }

    let name = name_opt
        .or_else(|| short_name_opt.clone())
        .or_else(|| release_name_opt.clone())
        .or_else(|| explicit_slug_opt.clone())
        .or_else(|| release_slug_opt.clone())
        .unwrap_or_default();
    let short_name = short_name_opt.unwrap_or_else(|| name.clone());
    let release_name = release_name_opt.unwrap_or_else(|| name.clone());
    let slug = explicit_slug_opt
        .or_else(|| {
            let s = slugify(&short_name);
            (!s.is_empty()).then_some(s)
        })
        .or(id_opt)
        .unwrap_or_default();
    let release_slug = release_slug_opt.unwrap_or_else(|| slugify(&release_name));

    let creator = clean_str(map.get("modelCreatorName"))
        .or_else(|| {
            map.get("modelCreator")
                .and_then(|c| clean_str(c.get("name")))
        })
        .or_else(|| {
            map.get("model_creator")
                .and_then(|c| clean_str(c.get("name")))
        })
        .or_else(|| clean_str(map.get("creatorName")))
        .or_else(|| clean_str(map.get("creator")))
        .unwrap_or_default();

    let price_1m_input = clean_f64(map.get("price1mInputTokens"))
        .or_else(|| {
            map.get("pricing").and_then(|p| clean_f64(p.get("price_1m_input_tokens")))
        })
        .filter(|&v| v >= 0.0);

    let price_1m_output = clean_f64(map.get("price1mOutputTokens"))
        .or_else(|| {
            map.get("pricing").and_then(|p| clean_f64(p.get("price_1m_output_tokens")))
        })
        .filter(|&v| v >= 0.0);

    let context_window_tokens = clean_u64(map.get("contextWindowTokens"))
        .or_else(|| clean_u64(map.get("contextWindow")))
        .or_else(|| clean_u64(map.get("context_window_tokens")))
        .filter(|&v| v > 0);

    Some(ModelBenchmark {
        slug,
        release_slug,
        release_name,
        name,
        short_name,
        creator,
        intelligence_index,
        cost_per_task_usd,
        price_1m_input,
        price_1m_output,
        context_window_tokens,
    })
}

fn benchmark_richness(b: &ModelBenchmark) -> usize {
    let mut score = 0;
    if b.intelligence_index.is_some() {
        score += 4;
    }
    if b.cost_per_task_usd.is_some() {
        score += 4;
    }
    if b.price_1m_input.is_some() {
        score += 1;
    }
    if b.price_1m_output.is_some() {
        score += 1;
    }
    if b.context_window_tokens.is_some() {
        score += 1;
    }
    if !b.creator.is_empty() {
        score += 1;
    }
    if !b.release_slug.is_empty() {
        score += 1;
    }
    score
}

fn merge_benchmarks(primary: &mut ModelBenchmark, incoming: ModelBenchmark) {
    let prefer_incoming = benchmark_richness(&incoming) > benchmark_richness(primary);
    if prefer_incoming {
        let old = std::mem::replace(primary, incoming);
        fill_missing(primary, old);
    } else {
        fill_missing(primary, incoming);
    }
}

fn fill_missing(dst: &mut ModelBenchmark, src: ModelBenchmark) {
    if dst.slug.is_empty() {
        dst.slug = src.slug;
    }
    if dst.release_slug.is_empty() {
        dst.release_slug = src.release_slug;
    }
    if dst.release_name.is_empty() {
        dst.release_name = src.release_name;
    }
    if dst.name.is_empty() {
        dst.name = src.name;
    }
    if dst.short_name.is_empty() {
        dst.short_name = src.short_name;
    }
    if dst.creator.is_empty() {
        dst.creator = src.creator;
    }
    if dst.intelligence_index.is_none() {
        dst.intelligence_index = src.intelligence_index;
    }
    if dst.cost_per_task_usd.is_none() {
        dst.cost_per_task_usd = src.cost_per_task_usd;
    }
    if dst.price_1m_input.is_none() {
        dst.price_1m_input = src.price_1m_input;
    }
    if dst.price_1m_output.is_none() {
        dst.price_1m_output = src.price_1m_output;
    }
    if dst.context_window_tokens.is_none() {
        dst.context_window_tokens = src.context_window_tokens;
    }
}

fn dedupe_benchmarks(items: Vec<ModelBenchmark>) -> Vec<ModelBenchmark> {
    let mut out: Vec<ModelBenchmark> = Vec::with_capacity(items.len());
    let mut by_key: HashMap<String, usize> = HashMap::new();

    for item in items {
        let key = if !item.slug.is_empty() {
            item.slug.to_ascii_lowercase()
        } else {
            format!(
                "{}::{}",
                item.release_slug.to_ascii_lowercase(),
                item.short_name.to_ascii_lowercase()
            )
        };
        if let Some(&idx) = by_key.get(&key) {
            merge_benchmarks(&mut out[idx], item);
        } else {
            by_key.insert(key, out.len());
            out.push(item);
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rsc_chunk(payload: &str) -> String {
        let encoded = serde_json::to_string(payload).unwrap();
        format!("<script>self.__next_f.push([1,{encoded}])</script>")
    }

    #[test]
    fn parses_escaped_next_rsc_payload_including_split_chunks() {
        let flight = r#"1a:T12,Notice "unmatched quote and { brace
1b:["$","$L1c",null,{"models":[{"slug":"claude-opus-5-6-medium","release":{"slug":"claude-opus-5-6","name":"Claude Opus 5.6"},"name":"Claude Opus 5.6 (Medium, Default Fallback)","shortName":"Claude Opus 5.6 (medium)","modelCreatorName":"Anthropic","intelligenceIndex":58.9123694324357,"intelligenceIndexCostPerTask":1.5772212910247205,"price1mInputTokens":4,"price1mOutputTokens":20,"contextWindowTokens":1000000,"notes":"contains {braces} cleanly"},{"slug":"gpt-6-3-astra-high","release":{"slug":"gpt-6-3-astra","name":"GPT-6.3-Astra"},"name":"GPT-6.3-Astra (High)","shortName":"GPT-6.3-Astra (high)","modelCreatorName":"OpenAI","intelligenceIndex":61.4,"intelligenceIndexCostPerTask":0.92,"price1mInputTokens":2.5,"price1mOutputTokens":15,"contextWindowTokens":400000,"extra":"$undefined"}]}]
"#;
        // Split right in the middle of the first model object across two RSC chunks!
        let split_at = flight.find("\"intelligenceIndex\"").unwrap() + 7;
        let html = format!(
            "<!doctype html><html><body>{}{}</body></html>",
            rsc_chunk(&flight[..split_at]),
            rsc_chunk(&flight[split_at..])
        );

        let parsed = parse_leaderboard_html(&html);
        assert_eq!(parsed.len(), 2);

        let opus = &parsed[0];
        assert_eq!(opus.slug, "claude-opus-5-6-medium");
        assert_eq!(opus.release_slug, "claude-opus-5-6");
        assert_eq!(opus.release_name, "Claude Opus 5.6");
        assert_eq!(opus.name, "Claude Opus 5.6 (Medium, Default Fallback)");
        assert_eq!(opus.short_name, "Claude Opus 5.6 (medium)");
        assert_eq!(opus.creator, "Anthropic");
        assert!((opus.intelligence_index.unwrap() - 58.9123694324357).abs() < 1e-9);
        assert!((opus.cost_per_task_usd.unwrap() - 1.5772212910247205).abs() < 1e-9);
        assert_eq!(opus.price_1m_input, Some(4.0));
        assert_eq!(opus.price_1m_output, Some(20.0));
        assert_eq!(opus.context_window_tokens, Some(1_000_000));

        let astra = &parsed[1];
        assert_eq!(astra.slug, "gpt-6-3-astra-high");
        assert_eq!(astra.creator, "OpenAI");
        assert_eq!(astra.intelligence_index, Some(61.4));
        assert_eq!(astra.cost_per_task_usd, Some(0.92));
    }

    #[test]
    fn deduplicates_and_merges_richer_records() {
        let flight = r#"1a:[{"slug":"claude-sonnet-5-5-high","release":{"slug":"claude-sonnet-5-5","name":"Claude Sonnet 5.5"},"name":"Claude Sonnet 5.5 (High)","shortName":"Claude Sonnet 5.5 (high)","intelligenceIndex":54.2},{"slug":"claude-sonnet-5-5-high","release":{"slug":"claude-sonnet-5-5","name":"Claude Sonnet 5.5"},"name":"Claude Sonnet 5.5 (High)","shortName":"Claude Sonnet 5.5 (high)","modelCreatorName":"Anthropic","intelligenceIndex":54.2,"intelligenceIndexCostPerTask":0.48,"price1mInputTokens":3,"price1mOutputTokens":15,"contextWindowTokens":1000000}]"#;
        let html = rsc_chunk(flight);
        let parsed = parse_leaderboard_html(&html);
        assert_eq!(parsed.len(), 1);
        let sonnet = &parsed[0];
        assert_eq!(sonnet.creator, "Anthropic");
        assert_eq!(sonnet.intelligence_index, Some(54.2));
        assert_eq!(sonnet.cost_per_task_usd, Some(0.48));
        assert_eq!(sonnet.context_window_tokens, Some(1_000_000));
    }

    #[test]
    fn cache_respects_24h_ttl_force_refresh_and_offline_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let t0 = 1_800_000_000_000i64;
        let sample_html = rsc_chunk(
            r#"1a:[{"slug":"gemini-neon-high","release":{"slug":"gemini-neon","name":"Gemini Neon"},"name":"Gemini Neon (High)","shortName":"Gemini Neon (high)","modelCreatorName":"Google","intelligenceIndex":57.5,"intelligenceIndexCostPerTask":0.35}]"#,
        );

        // 1. Cold cache: fetches, parses, persists atomically.
        let mut fetch_calls = 0usize;
        let first = get_or_refresh_with(dir.path(), false, t0, || {
            fetch_calls += 1;
            Ok(sample_html.clone())
        });
        assert_eq!(fetch_calls, 1);
        assert!(!first.stale);
        assert_eq!(first.fetched_at_ms, t0);
        assert_eq!(first.models.len(), 1);
        assert!(cache_path(dir.path()).is_file());

        // 2. Within 24h TTL: serves immediately from disk cache without fetching.
        let second = get_or_refresh_with(dir.path(), false, t0 + CACHE_TTL_MS - 1_000, || {
            fetch_calls += 1;
            Err("should not be called".into())
        });
        assert_eq!(fetch_calls, 1);
        assert!(!second.stale);
        assert_eq!(second.models, first.models);

        // 3. After 24h TTL while offline: returns stale cached snapshot instead of failing.
        let stale_offline = get_or_refresh_with(dir.path(), false, t0 + CACHE_TTL_MS + 1, || {
            fetch_calls += 1;
            Err("offline".into())
        });
        assert_eq!(fetch_calls, 2);
        assert!(stale_offline.stale);
        assert_eq!(stale_offline.models, first.models);

        // 4. Explicit force=true bypasses fresh cache and updates timestamp.
        let forced = get_or_refresh_with(dir.path(), true, t0 + 5_000, || {
            fetch_calls += 1;
            Ok(sample_html.clone())
        });
        assert_eq!(fetch_calls, 3);
        assert!(!forced.stale);
        assert_eq!(forced.fetched_at_ms, t0 + 5_000);

        // 5. Cold cache + offline returns clean empty stale snapshot.
        let empty_dir = tempfile::tempdir().unwrap();
        let empty = get_or_refresh_with(empty_dir.path(), false, t0, || Err("no network".into()));
        assert!(empty.stale);
        assert!(empty.models.is_empty());
        assert_eq!(empty.fetched_at_ms, 0);
    }

    #[test]
    fn parses_raw_unescaped_fallback_html_and_nested_evaluations() {
        let html = r#"<script>window.__DATA__ = {"items":[{"slug":"gpt-6-luna","release":{"slug":"gpt-6-luna","name":"GPT-6-Luna"},"name":"GPT-6-Luna","shortName":"GPT-6-Luna","model_creator":{"name":"OpenAI"},"evaluations":{"artificial_analysis_intelligence_index":49.3},"costPerTaskUsd":0.08,"pricing":{"price_1m_input_tokens":0.4,"price_1m_output_tokens":1.6},"contextWindow":256000}]};</script>"#;
        let parsed = parse_leaderboard_html(html);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].slug, "gpt-6-luna");
        assert_eq!(parsed[0].creator, "OpenAI");
        assert_eq!(parsed[0].intelligence_index, Some(49.3));
        assert_eq!(parsed[0].cost_per_task_usd, Some(0.08));
        assert_eq!(parsed[0].price_1m_input, Some(0.4));
        assert_eq!(parsed[0].price_1m_output, Some(1.6));
        assert_eq!(parsed[0].context_window_tokens, Some(256_000));
    }
}
