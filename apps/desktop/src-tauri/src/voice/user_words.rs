//! Local per-user dictation dictionary ("Moje słowa"):
//! - Stage 1: manual words and "heard -> correct" pairs, prioritized within TinyASR's
//!   `MAX_HINTS = 64` budget and applied deterministically after recognition (desktop & phone).
//! - Stage 2: careful learning from user edits in Desk text fields with 7 safety gates,
//!   Polish inflection awareness (`case_family`), 2-hit confirmation for uncertain edits,
//!   and a permanent blacklist for undone/deleted learned entries.
//!
//! All data stays strictly local in `<support_dir>/dictation_words.json`.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

pub const USER_WORDS_FILE: &str = "dictation_words.json";
pub const CANDIDATE_TTL_SECS: u64 = 30 * 24 * 60 * 60;
const MAX_ENTRIES: usize = 512;
const MAX_CANDIDATES: usize = 128;
const MAX_BLOCKED: usize = 512;
const PHONETIC_DISTANCE_LIMIT: f32 = 0.45;

static NEXT_ID_SEQ: AtomicU64 = AtomicU64::new(1);

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn new_id(prefix: &str, now: u64) -> String {
    let seq = NEXT_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}_{now}_{seq}")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WordSource {
    Manual,
    Learned,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordEntry {
    pub id: String,
    #[serde(default)]
    pub heard: String,
    pub word: String,
    pub source: WordSource,
    #[serde(default)]
    pub case_family: bool,
    #[serde(default)]
    pub hits: u64,
    #[serde(default)]
    pub last_used_at: u64,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordCandidate {
    pub id: String,
    pub heard: String,
    pub word: String,
    pub count: u32,
    pub last_seen_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockedWord {
    #[serde(default)]
    pub heard: String,
    pub word: String,
    #[serde(default)]
    pub blocked_at: u64,
}

fn default_version() -> u32 {
    1
}

fn default_learn_from_edits() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserWordsStore {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default = "default_learn_from_edits")]
    pub learn_from_edits: bool,
    #[serde(default)]
    pub entries: Vec<WordEntry>,
    #[serde(default)]
    pub candidates: Vec<WordCandidate>,
    #[serde(default)]
    pub blocked: Vec<BlockedWord>,
}

impl Default for UserWordsStore {
    fn default() -> Self {
        Self {
            version: 1,
            learn_from_edits: true,
            entries: Vec::new(),
            candidates: Vec::new(),
            blocked: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearnOutcome {
    pub learned: Vec<WordEntry>,
    pub pending: Vec<WordCandidate>,
    pub rejected_reasons: Vec<String>,
}

pub fn default_store_path() -> PathBuf {
    crate::env::support_dir().join(USER_WORDS_FILE)
}

pub fn load_store(path: &Path) -> UserWordsStore {
    let Ok(bytes) = fs::read(path) else {
        return UserWordsStore::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

/// Atomically persists the dictionary with owner-only permissions on Unix.
pub fn save_store(path: &Path, store: &UserWordsStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Nie udało się utworzyć katalogu słownika: {e}"))?;
    }
    let data = serde_json::to_vec_pretty(store)
        .map_err(|e| format!("Nie udało się zapisać słownika: {e}"))?;
    let tmp = path.with_extension(format!(
        "json.tmp.{}",
        NEXT_ID_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    {
        let mut file = fs::File::create(&tmp)
            .map_err(|e| format!("Nie udało się utworzyć pliku tymczasowego słownika: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
        }
        file.write_all(&data)
            .and_then(|_| file.sync_all())
            .map_err(|e| format!("Nie udało się zapisać danych słownika: {e}"))?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Nie udało się podmienić pliku słownika: {e}")
    })
}

/// Sanitizes a single word or short phrase for storage and TinyASR `HINTS` protocol.
pub fn sanitize_term(raw: &str) -> Result<String, String> {
    if raw.contains(',') || raw.contains(';') {
        return Err("Przecinek i średnik nie są dozwolone — dodaj każde słowo osobno.".into());
    }
    let cleaned: String = raw.chars().filter(|c| !c.is_control()).collect();
    let trimmed = cleaned.trim().to_string();
    if trimmed.chars().count() > 64 {
        return Err("Słowo jest za długie (maksymalnie 64 znaki).".into());
    }
    Ok(trimmed)
}

/// Orders entries by TinyASR hint priority: manual first, then most recently used, then most hits.
pub fn prioritized_entries(entries: &[WordEntry]) -> Vec<WordEntry> {
    let mut out = entries.to_vec();
    out.sort_by(|a, b| {
        let a_man = matches!(a.source, WordSource::Manual);
        let b_man = matches!(b.source, WordSource::Manual);
        b_man
            .cmp(&a_man)
            .then_with(|| b.last_used_at.cmp(&a.last_used_at))
            .then_with(|| b.hits.cmp(&a.hits))
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
    out
}

/// Collects up to `max` unique hint words for TinyASR from prioritized user entries.
pub fn collect_user_hint_words(entries: &[WordEntry], max: usize) -> Vec<String> {
    let mut out = Vec::new();
    for entry in prioritized_entries(entries) {
        if out.len() >= max {
            break;
        }
        let trimmed = entry.word.trim();
        if trimmed.chars().count() < 2 || trimmed.contains(',') || trimmed.contains(';') {
            continue;
        }
        if !out
            .iter()
            .any(|existing: &String| existing.eq_ignore_ascii_case(trimmed))
        {
            out.push(trimmed.to_string());
        }
    }
    out
}

/// Adds or updates a manual entry, removing any matching pair from the blacklist.
pub fn add_manual_entry(
    store: &mut UserWordsStore,
    heard_raw: &str,
    word_raw: &str,
    now: u64,
) -> Result<WordEntry, String> {
    let word = sanitize_term(word_raw)?;
    if word.chars().count() < 2 {
        return Err("Wpisz poprawne słowo (co najmniej 2 znaki).".into());
    }
    let heard = sanitize_term(heard_raw)?;
    if !heard.is_empty() && heard.chars().count() < 2 {
        return Err("Pole „Gdy usłyszy” musi być puste albo mieć co najmniej 2 znaki.".into());
    }
    let heard_low = heard.to_lowercase();
    let word_low = word.to_lowercase();

    // Unblock if the user explicitly adds it manually.
    store.blocked.retain(|b| {
        !(b.heard.to_lowercase() == heard_low && b.word.to_lowercase() == word_low)
    });
    store.candidates.retain(|c| {
        !(c.heard.to_lowercase() == heard_low && c.word.to_lowercase() == word_low)
    });

    if let Some(existing) = store.entries.iter_mut().find(|e| {
        e.heard.to_lowercase() == heard_low && e.word.to_lowercase() == word_low
    }) {
        existing.word = word;
        existing.heard = heard;
        existing.source = WordSource::Manual;
        existing.last_used_at = now;
        return Ok(existing.clone());
    }

    let case_family = !heard.is_empty()
        && heard_low == word_low
        && starts_uppercase(&word)
        && word.chars().count() >= 4;

    let entry = WordEntry {
        id: new_id("w", now),
        heard,
        word,
        source: WordSource::Manual,
        case_family,
        hits: 0,
        last_used_at: now,
        created_at: now,
    };
    store.entries.insert(0, entry.clone());
    if store.entries.len() > MAX_ENTRIES {
        store.entries.truncate(MAX_ENTRIES);
    }
    Ok(entry)
}

pub fn update_entry(
    store: &mut UserWordsStore,
    id: &str,
    heard_raw: &str,
    word_raw: &str,
    now: u64,
) -> Result<WordEntry, String> {
    let word = sanitize_term(word_raw)?;
    if word.chars().count() < 2 {
        return Err("Wpisz poprawne słowo (co najmniej 2 znaki).".into());
    }
    let heard = sanitize_term(heard_raw)?;
    if !heard.is_empty() && heard.chars().count() < 2 {
        return Err("Pole „Gdy usłyszy” musi być puste albo mieć co najmniej 2 znaki.".into());
    }
    let entry = store
        .entries
        .iter_mut()
        .find(|e| e.id == id)
        .ok_or_else(|| "Nie znaleziono wpisu w słowniku.".to_string())?;
    entry.heard = heard;
    entry.word = word;
    entry.case_family = !entry.heard.is_empty()
        && entry.heard.to_lowercase() == entry.word.to_lowercase()
        && starts_uppercase(&entry.word)
        && entry.word.chars().count() >= 4;
    entry.last_used_at = now;
    Ok(entry.clone())
}

/// Deletes an entry; learned entries (or `force_block`) are added to the blacklist so they do not return.
pub fn delete_entry(
    store: &mut UserWordsStore,
    id: &str,
    force_block: bool,
    now: u64,
) -> Option<WordEntry> {
    let idx = store.entries.iter().position(|e| e.id == id)?;
    let removed = store.entries.remove(idx);
    if force_block || matches!(removed.source, WordSource::Learned) {
        add_to_blacklist(store, &removed.heard, &removed.word, now);
    }
    Some(removed)
}

pub fn promote_candidate(
    store: &mut UserWordsStore,
    candidate_id: &str,
    now: u64,
) -> Result<WordEntry, String> {
    let idx = store
        .candidates
        .iter()
        .position(|c| c.id == candidate_id)
        .ok_or_else(|| "Nie znaleziono kandydata.".to_string())?;
    let cand = store.candidates.remove(idx);
    add_manual_entry(store, &cand.heard, &cand.word, now)
}

pub fn reject_candidate(store: &mut UserWordsStore, candidate_id: &str, now: u64) -> bool {
    let Some(idx) = store.candidates.iter().position(|c| c.id == candidate_id) else {
        return false;
    };
    let cand = store.candidates.remove(idx);
    add_to_blacklist(store, &cand.heard, &cand.word, now);
    true
}

fn add_to_blacklist(store: &mut UserWordsStore, heard: &str, word: &str, now: u64) {
    let h_low = heard.to_lowercase();
    let w_low = word.to_lowercase();
    if !store
        .blocked
        .iter()
        .any(|b| b.heard.to_lowercase() == h_low && b.word.to_lowercase() == w_low)
    {
        store.blocked.push(BlockedWord {
            heard: heard.to_string(),
            word: word.to_string(),
            blocked_at: now,
        });
        if store.blocked.len() > MAX_BLOCKED {
            let excess = store.blocked.len() - MAX_BLOCKED;
            store.blocked.drain(0..excess);
        }
    }
}

fn is_blocked(store: &UserWordsStore, heard: &str, word: &str) -> bool {
    let h_low = heard.to_lowercase();
    let w_low = word.to_lowercase();
    store
        .blocked
        .iter()
        .any(|b| b.heard.to_lowercase() == h_low && b.word.to_lowercase() == w_low)
}

// ---------- Post-processing replacements (desktop & phone STT) ----------

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '-' || c == '\''
}

fn starts_uppercase(s: &str) -> bool {
    s.chars().next().is_some_and(char::is_uppercase)
}

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return String::new();
    };
    let mut out = String::with_capacity(s.len());
    for c in first.to_uppercase() {
        out.push(c);
    }
    out.push_str(chars.as_str());
    out
}

/// Applies deterministic `heard -> word` and `case_family` replacements on whole Unicode word tokens.
/// Returns `(transformed_text, matched_entry_ids)`.
pub fn apply_replacements(text: &str, entries: &[WordEntry]) -> (String, Vec<String>) {
    if text.is_empty() || entries.is_empty() {
        return (text.to_string(), Vec::new());
    }
    let ordered = prioritized_entries(entries);
    let mut out = String::with_capacity(text.len());
    let mut used_ids: Vec<String> = Vec::new();
    let mut at_sentence_start = true;

    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut i = 0;
    while i < chars.len() {
        let (byte_start, ch) = chars[i];
        if !ch.is_alphanumeric() {
            out.push(ch);
            if matches!(ch, '.' | '!' | '?' | '\n') {
                at_sentence_start = true;
            } else if !ch.is_whitespace() && !matches!(ch, '"' | '(' | '„' | '«') {
                at_sentence_start = false;
            }
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < chars.len() && is_word_char(chars[j].1) {
            j += 1;
        }
        // Trim trailing hyphen/apostrophe from token so punctuation stays intact.
        let mut end_idx = j;
        while end_idx > i + 1 && matches!(chars[end_idx - 1].1, '-' | '\'') {
            end_idx -= 1;
        }
        let byte_end = if end_idx < chars.len() {
            chars[end_idx].0
        } else {
            text.len()
        };
        let token = &text[byte_start..byte_end];
        let token_low = token.to_lowercase();

        let mut replaced: Option<(String, String)> = None;

        // 1. Exact case-insensitive match on `heard`
        for entry in &ordered {
            if entry.heard.is_empty() {
                continue;
            }
            if entry.heard.to_lowercase() == token_low {
                let mut target = entry.word.clone();
                if at_sentence_start && !starts_uppercase(&target) {
                    target = capitalize_first(&target);
                }
                replaced = Some((target, entry.id.clone()));
                break;
            }
        }

        // 2. Polish `case_family` match (capitalizes inflected forms without changing their ending)
        if replaced.is_none() && !starts_uppercase(token) {
            for entry in &ordered {
                if !entry.case_family {
                    continue;
                }
                if matches_case_family(&entry.word.to_lowercase(), &token_low) {
                    replaced = Some((capitalize_first(token), entry.id.clone()));
                    break;
                }
            }
        }

        if let Some((next_tok, id)) = replaced {
            out.push_str(&next_tok);
            if !used_ids.contains(&id) {
                used_ids.push(id);
            }
        } else {
            out.push_str(token);
        }
        at_sentence_start = false;
        i = end_idx;
    }

    (out, used_ids)
}

pub fn record_hits(store: &mut UserWordsStore, ids: &[String], now: u64) -> bool {
    let mut changed = false;
    for id in ids {
        if let Some(entry) = store.entries.iter_mut().find(|e| &e.id == id) {
            entry.hits = entry.hits.saturating_add(1);
            entry.last_used_at = now;
            changed = true;
        }
    }
    changed
}

// ---------- Stage 2: Polish inflection, phonetics & 7 safety gates ----------

const PL_INFLECTION_SUFFIXES: &[&str] = &[
    "", "a", "e", "i", "o", "u", "y", "m", "ę", "ą", "ie", "em", "im", "ym", "ej", "om", "ów",
    "ch", "mi", "owi", "ego", "emu", "iego", "iemu", "ich", "ych", "ami", "ach", "cy", "ki", "ka",
    "ku", "ką", "kę",
];

fn case_family_stem(base_low: &str) -> String {
    let chars: Vec<char> = base_low.chars().collect();
    if chars.len() <= 5 {
        return base_low.to_string();
    }
    for suffix in ["ego", "emu", "ich", "ych", "ami", "ach", "owi", "ów", "im", "ym", "em", "ie", "ej", "a", "e", "i", "o", "u", "y", "ę", "ą"] {
        if let Some(stripped) = base_low.strip_suffix(suffix) {
            if stripped.chars().count() >= 5 {
                return stripped.to_string();
            }
        }
    }
    base_low.to_string()
}

fn matches_case_family(base_low: &str, token_low: &str) -> bool {
    if base_low == token_low {
        return true;
    }
    let stem = case_family_stem(base_low);
    if stem.chars().count() < 5 {
        return false;
    }
    let Some(rest) = token_low.strip_prefix(&stem) else {
        return false;
    };
    PL_INFLECTION_SUFFIXES.contains(&rest)
}

/// Gate 4: true when two different lowercase words share a long stem (>= 5 chars, >= 70% of
/// shorter word) and differ solely by Polish inflectional endings (grammatical edit, not STT error).
pub fn is_polish_inflection_only(heard_low: &str, word_low: &str) -> bool {
    if heard_low == word_low {
        return false;
    }
    let a: Vec<char> = heard_low.chars().collect();
    let b: Vec<char> = word_low.chars().collect();
    let min_len = a.len().min(b.len());
    if min_len < 4 {
        return false;
    }
    let mut prefix = 0;
    while prefix < min_len && a[prefix] == b[prefix] {
        prefix += 1;
    }
    if prefix < 5 || (prefix as f32 / min_len as f32) < 0.70 {
        return false;
    }
    let rem_a: String = a[prefix..].iter().collect();
    let rem_b: String = b[prefix..].iter().collect();
    PL_INFLECTION_SUFFIXES.contains(&rem_a.as_str())
        && PL_INFLECTION_SUFFIXES.contains(&rem_b.as_str())
}

/// Compact built-in list of high-frequency Polish common words (used alongside system spellcheck
/// on macOS and as a portable fallback on Linux/Windows/tests).
const COMMON_PL_WORDS: &[&str] = &[
    "albo", "bardzo", "będzie", "będę", "blisko", "brak", "czas", "czasem", "czego", "czemu",
    "często", "czyli", "dalej", "dlaczego", "dlatego", "dobre", "dobry", "dobrych", "dobrze",
    "dodaj", "dodać", "dostawca", "dostawcy", "dostawie", "dużo", "dzisiaj", "dziś", "dzwonił",
    "faktura", "fakturą", "fakturami", "faktury", "gdzie", "gdzieś", "informacja", "inny", "innych",
    "jaki", "jakie", "jakiś", "jako", "jeden", "jednak", "jeszcze", "jeśli", "jeżeli", "jutro",
    "każdy", "kiedy", "kilka", "klient", "klienta", "klientowi", "klientów", "kogo", "komu",
    "korekta", "korektę", "który", "która", "które", "których", "lepiej", "ludzie", "magazyn",
    "magazynu", "mamy", "meble", "mebli", "może", "możesz", "można", "muszę", "musisz", "napisz",
    "naprawdę", "nasze", "nawet", "nigdy", "nowe", "nowy", "nowych", "ofertę", "oferty", "około",
    "ostatnie", "otwórz", "paczkę", "pana", "pani", "plik", "pliku", "pojutrze", "pomoc", "ponieważ",
    "potem", "potrzeba", "powinien", "praca", "prawie", "problem", "proszę", "przed", "przez",
    "przekaż", "przesłać", "prześlij", "przyszła", "puść", "rano", "razem", "robić", "rozmawiałem",
    "również", "samo", "sobie", "sofę", "sofy", "spotkanie", "sprawdzić", "sprawdź", "sprawie",
    "stany", "strona", "system", "systemu", "szybko", "świetnie", "taki", "takie", "także", "tamto",
    "tego", "telefon", "temu", "teraz", "testy", "todo", "trochę", "trzeba", "tutaj", "twoje",
    "tylko", "wczoraj", "według", "widzę", "wiele", "więc", "więcej", "właśnie", "wszystko",
    "wtedy", "wysłać", "wyślij", "wystaw", "zadzwoń", "zamawiają", "zamówienie", "zamówień",
    "zawsze", "zrób", "zrobić", "żeby", "żaden",
];

pub fn is_common_polish_word(low: &str) -> bool {
    COMMON_PL_WORDS.contains(&low)
}

fn phonetic_norm_pl(s: &str) -> String {
    let low = s.to_lowercase();
    let mut folded = String::with_capacity(low.len());
    for ch in low.chars() {
        match ch {
            'ą' => folded.push('a'),
            'ć' => folded.push('c'),
            'ę' => folded.push('e'),
            'ł' => folded.push('l'),
            'ń' => folded.push('n'),
            'ó' => folded.push('u'),
            'ś' => folded.push('s'),
            'ź' | 'ż' => folded.push('z'),
            'ö' => folded.push('o'),
            'ä' => folded.push('a'),
            'ü' => folded.push('u'),
            'v' | 'f' => folded.push('w'),
            'j' | 'y' => folded.push('i'),
            'c' => folded.push('k'),
            _ => folded.push(ch),
        }
    }
    let folded = folded
        .replace("rz", "z")
        .replace("ch", "h")
        .replace("sz", "s")
        .replace("cz", "k")
        .replace("dz", "z")
        .replace("kk", "k")
        .replace("mm", "m")
        .replace("ee", "i");
    folded
}

fn damerau_levenshtein(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let (m, n) = (a.len(), b.len());
    if m == 0 {
        return n;
    }
    if n == 0 {
        return m;
    }
    let mut d = vec![vec![0usize; n + 1]; m + 1];
    for i in 0..=m {
        d[i][0] = i;
    }
    for j in 0..=n {
        d[0][j] = j;
    }
    for i in 1..=m {
        for j in 1..=n {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut best = (d[i - 1][j] + 1)
                .min(d[i][j - 1] + 1)
                .min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                best = best.min(d[i - 2][j - 2] + cost);
            }
            d[i][j] = best;
        }
    }
    d[m][n]
}

fn is_single_substitution(a: &str, b: &str) -> bool {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.len() != b.len() {
        return false;
    }
    let diffs = a.iter().zip(b.iter()).filter(|(x, y)| x != y).count();
    diffs == 1
}

#[derive(Debug)]
struct ProseToken {
    text: String,
    sentence_start: bool,
    in_code: bool,
    is_path_or_url: bool,
}

fn tokenize_prose(text: &str) -> Vec<ProseToken> {
    let mut out = Vec::new();
    let mut in_fence = false;
    let mut in_inline_code = false;
    let mut sentence_start = true;

    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if text[i..].starts_with("```") {
            in_fence = !in_fence;
            i += 3;
            continue;
        }
        let ch = text[i..].chars().next().unwrap();
        if ch == '`' && !in_fence {
            in_inline_code = !in_inline_code;
            i += 1;
            continue;
        }
        if ch.is_whitespace() {
            if ch == '\n' {
                sentence_start = true;
            }
            i += ch.len_utf8();
            continue;
        }
        let start = i;
        while i < bytes.len() {
            let c = text[i..].chars().next().unwrap();
            if c.is_whitespace() || c == '`' {
                break;
            }
            i += c.len_utf8();
        }
        let raw = &text[start..i];
        let ends_sentence = raw.ends_with('.') || raw.ends_with('!') || raw.ends_with('?');
        let trimmed = raw.trim_matches(|c: char| {
            matches!(
                c,
                '.' | ',' | '!' | '?' | ';' | ':' | '"' | '(' | ')' | '„' | '”' | '«' | '»'
            )
        });
        let is_path_or_url = raw.contains('/')
            || raw.contains('\\')
            || raw.contains("://")
            || raw.starts_with("www.");
        if !trimmed.is_empty() {
            out.push(ProseToken {
                text: trimmed.to_string(),
                sentence_start,
                in_code: in_fence || in_inline_code,
                is_path_or_url,
            });
        }
        sentence_start = ends_sentence;
    }
    out
}

fn is_valid_learning_word(s: &str) -> bool {
    if s.chars().count() < 4 || s.chars().count() > 48 {
        return false;
    }
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_alphabetic() {
        return false;
    }
    let Some(last) = s.chars().last() else {
        return false;
    };
    if !last.is_alphabetic() {
        return false;
    }
    s.chars()
        .all(|c| c.is_alphabetic() || c == '-' || c == '\'')
}

/// Evaluates a dictated -> edited text pair using all 7 safety gates and updates `store`.
/// `dict_check` returns `true` if a lowercase word is a known standard dictionary word.
pub fn record_edit_with_dict<F>(
    store: &mut UserWordsStore,
    dictated: &str,
    edited: &str,
    is_password: bool,
    is_code_or_shell: bool,
    now: u64,
    dict_check: F,
) -> LearnOutcome
where
    F: Fn(&str) -> bool,
{
    let mut outcome = LearnOutcome {
        learned: Vec::new(),
        pending: Vec::new(),
        rejected_reasons: Vec::new(),
    };
    if !store.learn_from_edits || is_password || is_code_or_shell {
        if is_password {
            outcome.rejected_reasons.push("password_field".into());
        } else if is_code_or_shell {
            outcome.rejected_reasons.push("code_or_shell".into());
        }
        return outcome;
    }

    // Expire old candidates (> 30 days)
    store
        .candidates
        .retain(|c| now.saturating_sub(c.last_seen_at) <= CANDIDATE_TTL_SECS);

    let old_toks = tokenize_prose(dictated);
    let new_toks = tokenize_prose(edited);

    // Only accept 1:1 aligned word edits (never guess multi-word splits/merges like "in post" -> "InPost").
    if old_toks.len() != new_toks.len() || old_toks.is_empty() {
        outcome.rejected_reasons.push("token_count_mismatch".into());
        return outcome;
    }

    let changed_indices: Vec<usize> = old_toks
        .iter()
        .zip(new_toks.iter())
        .enumerate()
        .filter_map(|(idx, (a, b))| (a.text != b.text).then_some(idx))
        .collect();

    if changed_indices.is_empty() {
        return outcome;
    }
    if old_toks.len() >= 4 && (changed_indices.len() as f32 / old_toks.len() as f32) > 0.40 {
        outcome.rejected_reasons.push("sentence_rewritten".into());
        return outcome;
    }

    for idx in changed_indices {
        let old_t = &old_toks[idx];
        let new_t = &new_toks[idx];
        if old_t.in_code || new_t.in_code {
            outcome.rejected_reasons.push("in_code".into());
            continue;
        }
        if old_t.is_path_or_url || new_t.is_path_or_url {
            outcome.rejected_reasons.push("path_or_url".into());
            continue;
        }
        let heard = &old_t.text;
        let word = &new_t.text;

        // Gate 1 & 2: Length >= 4 & alphabetic-only (no digits/paths)
        if !is_valid_learning_word(heard) || !is_valid_learning_word(word) {
            outcome.rejected_reasons.push("length_or_chars".into());
            continue;
        }

        // Gate 3: Blacklist
        if is_blocked(store, heard, word) {
            outcome.rejected_reasons.push("blacklisted".into());
            continue;
        }

        let heard_low = heard.to_lowercase();
        let word_low = word.to_lowercase();
        let is_case_only = heard_low == word_low;

        // Gate 4: Polish inflection filter (reject case/number suffix edits)
        if !is_case_only && is_polish_inflection_only(&heard_low, &word_low) {
            outcome.rejected_reasons.push("polish_inflection".into());
            continue;
        }

        // Gate 5: Standard dictionary words
        let heard_known = is_common_polish_word(&heard_low) || dict_check(&heard_low);
        let word_known = is_common_polish_word(&word_low) || dict_check(&word_low);

        if is_case_only {
            if old_t.sentence_start || !starts_uppercase(word) {
                outcome.rejected_reasons.push("sentence_start_case".into());
                continue;
            }
            if heard_known {
                outcome.rejected_reasons.push("common_word_case".into());
                continue;
            }
        } else if heard_known && word_known {
            outcome.rejected_reasons.push("both_common_words".into());
            continue;
        }

        // Gate 6: Phonetic similarity
        if !is_case_only {
            let p_heard = phonetic_norm_pl(heard);
            let p_word = phonetic_norm_pl(word);
            let max_len = p_heard.chars().count().max(p_word.chars().count()).max(1);
            let dist = damerau_levenshtein(&p_heard, &p_word);
            if (dist as f32 / max_len as f32) > PHONETIC_DISTANCE_LIMIT {
                outcome.rejected_reasons.push("phonetic_too_far".into());
                continue;
            }
        }

        // Already covered by an existing entry or case_family?
        if store.entries.iter().any(|e| {
            (e.heard.to_lowercase() == heard_low && e.word.to_lowercase() == word_low)
                || (is_case_only
                    && e.case_family
                    && matches_case_family(&e.word.to_lowercase(), &word_low))
        }) {
            continue;
        }

        // Gate 7: Confidence threshold (1st time vs 2nd time)
        let high_confidence = if is_case_only {
            true
        } else {
            !heard_known && is_single_substitution(&heard_low, &word_low)
        };

        if high_confidence {
            let entry = WordEntry {
                id: new_id("wl", now),
                heard: heard.clone(),
                word: word.clone(),
                source: WordSource::Learned,
                case_family: is_case_only,
                hits: 1,
                last_used_at: now,
                created_at: now,
            };
            store.entries.insert(0, entry.clone());
            if store.entries.len() > MAX_ENTRIES {
                store.entries.truncate(MAX_ENTRIES);
            }
            outcome.learned.push(entry);
        } else if let Some(pos) = store.candidates.iter().position(|c| {
            c.heard.to_lowercase() == heard_low && c.word.to_lowercase() == word_low
        }) {
            store.candidates.remove(pos);
            let entry = WordEntry {
                id: new_id("wl", now),
                heard: heard.clone(),
                word: word.clone(),
                source: WordSource::Learned,
                case_family: false,
                hits: 2,
                last_used_at: now,
                created_at: now,
            };
            store.entries.insert(0, entry.clone());
            if store.entries.len() > MAX_ENTRIES {
                store.entries.truncate(MAX_ENTRIES);
            }
            outcome.learned.push(entry);
        } else {
            let cand = WordCandidate {
                id: new_id("wc", now),
                heard: heard.clone(),
                word: word.clone(),
                count: 1,
                last_seen_at: now,
            };
            store.candidates.insert(0, cand.clone());
            if store.candidates.len() > MAX_CANDIDATES {
                store.candidates.truncate(MAX_CANDIDATES);
            }
            outcome.pending.push(cand);
        }
    }

    outcome
}

// ---------- Tauri commands ----------

#[tauri::command]
pub fn dictation_words_get() -> UserWordsStore {
    load_store(&default_store_path())
}

#[tauri::command]
pub fn dictation_words_add(
    app: tauri::AppHandle,
    heard: String,
    word: String,
) -> Result<UserWordsStore, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    add_manual_entry(&mut store, &heard, &word, now_secs())?;
    save_store(&path, &store)?;
    refresh_stt_hints(&app);
    Ok(store)
}

#[tauri::command]
pub fn dictation_words_update(
    app: tauri::AppHandle,
    id: String,
    heard: String,
    word: String,
) -> Result<UserWordsStore, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    update_entry(&mut store, &id, &heard, &word, now_secs())?;
    save_store(&path, &store)?;
    refresh_stt_hints(&app);
    Ok(store)
}

#[tauri::command]
pub fn dictation_words_delete(
    app: tauri::AppHandle,
    id: String,
    force_block: Option<bool>,
) -> Result<UserWordsStore, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    delete_entry(&mut store, &id, force_block.unwrap_or(false), now_secs());
    save_store(&path, &store)?;
    refresh_stt_hints(&app);
    Ok(store)
}

#[tauri::command]
pub fn dictation_words_set_learning(enabled: bool) -> Result<UserWordsStore, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    store.learn_from_edits = enabled;
    save_store(&path, &store)?;
    Ok(store)
}

#[tauri::command]
pub fn dictation_words_promote_candidate(
    app: tauri::AppHandle,
    id: String,
) -> Result<UserWordsStore, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    promote_candidate(&mut store, &id, now_secs())?;
    save_store(&path, &store)?;
    refresh_stt_hints(&app);
    Ok(store)
}

#[tauri::command]
pub fn dictation_words_reject_candidate(id: String) -> Result<UserWordsStore, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    reject_candidate(&mut store, &id, now_secs());
    save_store(&path, &store)?;
    Ok(store)
}

#[tauri::command]
pub fn dictation_words_clear_blacklist() -> Result<UserWordsStore, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    store.blocked.clear();
    save_store(&path, &store)?;
    Ok(store)
}

#[tauri::command]
pub fn dictation_words_observe_edit(
    app: tauri::AppHandle,
    dictated: String,
    edited: String,
    is_password: Option<bool>,
    is_code_or_shell: Option<bool>,
) -> Result<LearnOutcome, String> {
    let path = default_store_path();
    let mut store = load_store(&path);
    let outcome = record_edit_with_dict(
        &mut store,
        &dictated,
        &edited,
        is_password.unwrap_or(false),
        is_code_or_shell.unwrap_or(false),
        now_secs(),
        |_| false,
    );
    if !outcome.learned.is_empty() || !outcome.pending.is_empty() {
        save_store(&path, &store)?;
        if !outcome.learned.is_empty() {
            refresh_stt_hints(&app);
        }
    }
    Ok(outcome)
}

fn refresh_stt_hints(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(stt) = app.try_state::<super::stt::Stt>() {
        stt.refresh_hints();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_once(store: &mut UserWordsStore, dictated: &str, edited: &str) -> LearnOutcome {
        record_edit_with_dict(store, dictated, edited, false, false, 1_700_000_000, |_| false)
    }

    // ---- Stage 1 tests: storage, priority, 64 budget, Unicode boundaries, case_family ----

    #[test]
    fn atomic_save_and_load_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "desk_user_words_test_{}",
            NEXT_ID_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let path = dir.join(USER_WORDS_FILE);
        let mut store = UserWordsStore::default();
        add_manual_entry(&mut store, "enowa", "Enova", 100).unwrap();
        save_store(&path, &store).unwrap();
        let loaded = load_store(&path);
        assert_eq!(loaded.entries.len(), 1);
        assert_eq!(loaded.entries[0].word, "Enova");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn priority_puts_manual_before_learned_within_64_budget() {
        let mut entries = Vec::new();
        for i in 0..40 {
            entries.push(WordEntry {
                id: format!("l{i}"),
                heard: String::new(),
                word: format!("Learned{i}"),
                source: WordSource::Learned,
                case_family: false,
                hits: 100,
                last_used_at: 999,
                created_at: 1,
            });
        }
        for i in 0..40 {
            entries.push(WordEntry {
                id: format!("m{i}"),
                heard: String::new(),
                word: format!("Manual{i}"),
                source: WordSource::Manual,
                case_family: false,
                hits: 1,
                last_used_at: 10 + i as u64,
                created_at: 1,
            });
        }
        let hints = collect_user_hint_words(&entries, 64);
        assert_eq!(hints.len(), 64);
        // All 40 manual words must be present before learned words
        for i in 0..40 {
            assert!(hints.contains(&format!("Manual{i}")));
        }
    }

    #[test]
    fn replacements_respect_unicode_word_boundaries_and_case_family() {
        let mut store = UserWordsStore::default();
        add_manual_entry(&mut store, "enowa", "Enova", 100).unwrap();
        add_manual_entry(&mut store, "makarowski", "Makarowski", 100).unwrap();

        let (out, ids) = apply_replacements(
            "Sprawdź terenowa enowa i fakturę od makarowskiego oraz makarowskiemu.",
            &store.entries,
        );
        assert_eq!(
            out,
            "Sprawdź terenowa Enova i fakturę od Makarowskiego oraz Makarowskiemu."
        );
        assert_eq!(ids.len(), 2);
    }

    // ---- Stage 2 tests: all 28 Polish sentences from docs/badania/dyktowanie-moje-slowa.md ----

    #[test]
    fn polish_suite_a_surnames_and_inflections() {
        // A1: makarowski -> Makarowski (1st time, caseFamily)
        let mut s = UserWordsStore::default();
        let r = run_once(&mut s, "Zadzwoń do pana makarowski jutro.", "Zadzwoń do pana Makarowski jutro.");
        assert_eq!(r.learned.len(), 1);
        assert!(r.learned[0].case_family);

        // A2: makarowskiego -> Makarowskiego (covered by A1 family or learned on its own)
        let mut s2 = UserWordsStore::default();
        let r2 = run_once(&mut s2, "Faktura od makarowskiego już przyszła.", "Faktura od Makarowskiego już przyszła.");
        assert_eq!(r2.learned.len(), 1);
        assert!(r2.learned[0].case_family);

        // A3: Makarowski -> Makarowskiemu (REJECT: Polish inflection)
        let mut s3 = UserWordsStore::default();
        let r3 = run_once(&mut s3, "Wyślij ofertę Makarowski.", "Wyślij ofertę Makarowskiemu.");
        assert!(r3.learned.is_empty() && r3.pending.is_empty());

        // A4: Makarowski -> Makarowskim (REJECT: Polish inflection)
        let r4 = run_once(&mut s3, "Rozmawiałem z Makarowski o dostawie.", "Rozmawiałem z Makarowskim o dostawie.");
        assert!(r4.learned.is_empty() && r4.pending.is_empty());

        // A5: makarofskiego -> Makarowskiego (1st time, phonetic f->w single substitution)
        let mut s5 = UserWordsStore::default();
        let r5 = run_once(&mut s5, "To jest zamówienie dla makarofskiego.", "To jest zamówienie dla Makarowskiego.");
        assert_eq!(r5.learned.len(), 1);
        assert_eq!(r5.learned[0].word, "Makarowskiego");

        // A6: kowalczykowi -> Kowalczykowi (1st time, caseFamily)
        let mut s6 = UserWordsStore::default();
        let r6 = run_once(&mut s6, "Przekaż to kowalczykowi z magazynu.", "Przekaż to Kowalczykowi z magazynu.");
        assert_eq!(r6.learned.len(), 1);
        assert!(r6.learned[0].case_family);

        // A7: brzęczyszczykiewicza -> Brzęczyszczykiewicza (1st time, caseFamily)
        let mut s7 = UserWordsStore::default();
        let r7 = run_once(&mut s7, "Napisz do brzęczyszczykiewicza.", "Napisz do Brzęczyszczykiewicza.");
        assert_eq!(r7.learned.len(), 1);
        assert!(r7.learned[0].case_family);
    }

    #[test]
    fn polish_suite_b_companies_systems_and_products() {
        // B1: enowa -> Enova (1st time)
        let mut s = UserWordsStore::default();
        let r1 = run_once(&mut s, "Sprawdź zamówienie w enowa.", "Sprawdź zamówienie w Enova.");
        assert_eq!(r1.learned.len(), 1);

        // B2: enowie -> Enovie (1st time)
        let r2 = run_once(&mut s, "Nie widzę tego w enowie.", "Nie widzę tego w Enovie.");
        assert_eq!(r2.learned.len(), 1);

        // B3: szubiekt -> Subiekt (candidate 1/2, learned on 2nd)
        let r3a = run_once(&mut s, "Wystaw korektę w szubiekt.", "Wystaw korektę w Subiekt.");
        assert!(r3a.learned.is_empty());
        assert_eq!(r3a.pending.len(), 1);
        let r3b = run_once(&mut s, "Wystaw korektę w szubiekt.", "Wystaw korektę w Subiekt.");
        assert_eq!(r3b.learned.len(), 1);

        // B4: bejslinkera -> Baselinkera (candidate 1/2, learned on 2nd)
        let r4a = run_once(&mut s, "Zrób eksport z bejslinkera.", "Zrób eksport z Baselinkera.");
        assert!(r4a.learned.is_empty() && r4a.pending.len() == 1);
        let r4b = run_once(&mut s, "Zrób eksport z bejslinkera.", "Zrób eksport z Baselinkera.");
        assert_eq!(r4b.learned.len(), 1);

        // B5: in post -> InPost (out of 1:1 scope -> rejected)
        let r5 = run_once(&mut s, "Nadaj paczkę przez in post.", "Nadaj paczkę przez InPost.");
        assert!(r5.learned.is_empty() && r5.pending.is_empty());

        // B6: meble makarowski -> Meble Makarowski (accept makarowski, reject common word meble)
        let mut s6 = UserWordsStore::default();
        let r6 = run_once(&mut s6, "Sprawdź stany w meble makarowski.", "Sprawdź stany w Meble Makarowski.");
        assert_eq!(r6.learned.len(), 1);
        assert_eq!(r6.learned[0].word, "Makarowski");

        // B7: malmo -> Malmö (1st time, diacritic)
        let r7 = run_once(&mut s6, "Klienci zamawiają sofę malmo.", "Klienci zamawiają sofę Malmö.");
        assert_eq!(r7.learned.len(), 1);
        assert_eq!(r7.learned[0].word, "Malmö");
    }

    #[test]
    fn polish_suite_c_technical_and_anglicisms() {
        let cases = [
            ("Zrób nowy łorktri na tej gałęzi.", "Zrób nowy worktree na tej gałęzi.", "worktree"),
            ("Puść testy w tajpskrypcie.", "Puść testy w TypeScripcie.", "TypeScripcie"),
            ("Zrób komit przed zmianą gałęzi.", "Zrób commit przed zmianą gałęzi.", "commit"),
            ("Sprawdź logi w tajniasr.", "Sprawdź logi w TinyASR.", "TinyASR"),
        ];
        for (dictated, edited, expected) in cases {
            let mut s = UserWordsStore::default();
            let first = run_once(&mut s, dictated, edited);
            assert!(first.learned.is_empty(), "expected pending on 1st edit for {expected}");
            assert_eq!(first.pending.len(), 1, "expected 1 candidate for {expected}");
            let second = run_once(&mut s, dictated, edited);
            assert_eq!(second.learned.len(), 1, "expected learned on 2nd edit for {expected}");
            assert_eq!(second.learned[0].word, expected);
        }
    }

    #[test]
    fn polish_suite_d_false_alarms_rejected() {
        let mut s = UserWordsStore::default();
        let rejected_cases = [
            // D1 & D2: short words <= 3 chars
            ("To jest dobry kod.", "To jest dobry kot."),
            ("Zrób to tak szybko.", "Zrób to tam szybko."),
            // D3 & D4: common Polish dictionary words
            ("Wyślij to jutro rano.", "Wyślij to pojutrze rano."),
            ("Muszę wysłać ofertę klientowi.", "Muszę przesłać ofertę klientowi."),
            // D5: unrelated words
            ("Dzwonił klient w sprawie sofy.", "Dzwonił dostawca w sprawie sofy."),
            // D6: Polish inflection change
            ("Mamy problem z fakturą.", "Mamy problem z fakturami."),
            // D7: file path
            ("Otwórz plik /tmp/enowa.log.", "Otwórz plik /tmp/enova.log."),
            // D8: inline code
            ("Uruchom `enowa --sync` teraz.", "Uruchom `enova --sync` teraz."),
        ];
        for (dictated, edited) in rejected_cases {
            let r = run_once(&mut s, dictated, edited);
            assert!(
                r.learned.is_empty() && r.pending.is_empty(),
                "false alarm should be rejected: {dictated} -> {edited}"
            );
        }

        // D9: password field + digits
        let r9 = record_edit_with_dict(
            &mut s,
            "Zaloguj się hasłem makarowski123.",
            "Zaloguj się hasłem Makarowski123.",
            true,
            false,
            1_700_000_000,
            |_| false,
        );
        assert!(r9.learned.is_empty() && r9.pending.is_empty());

        // D10: blacklisted after Undo/delete
        let r10a = run_once(&mut s, "Zamówienie od enowa.", "Zamówienie od Enova.");
        assert_eq!(r10a.learned.len(), 1);
        delete_entry(&mut s, &r10a.learned[0].id, true, 1_700_000_001);
        let r10b = run_once(&mut s, "Zamówienie od enowa.", "Zamówienie od Enova.");
        assert!(r10b.learned.is_empty() && r10b.pending.is_empty());
    }
}
