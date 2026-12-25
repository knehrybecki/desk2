//! Sessions that survive a Mac restart.
//!
//! tmux keeps sessions alive while only Desk quits, but a reboot ends the tmux
//! server and every session with it. So Desk saves, for each live tmux tile, a
//! snapshot (what it was, which conversation it held, its screen and capped
//! scrollback) under its support dir, every few seconds and once more on quit.
//! After a reboot the snapshots with no live session are offered as "paused
//! (restored)": nothing runs until the human clicks "Wznów", which resumes the
//! exact saved conversation. A tile the human closed loses its snapshot.

use crate::tmux::SessionInfo;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Lines of scrollback asked from tmux for one snapshot.
pub const SCREEN_LINES: u32 = 3000;
/// Most bytes of screen text kept per session; the oldest lines go first.
pub const PANE_CAP: usize = 256 * 1024;
/// Most bytes all snapshots together may take.
pub const TOTAL_CAP: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub slug: String,
    pub path: String,
    pub agent: String,
    pub instance: u32,
    #[serde(default)]
    pub account: String,
    /// Exact conversation id of the agent (Claude session UUID, Codex thread).
    #[serde(default)]
    pub resume: Option<String>,
    /// Unix seconds of the last save.
    pub saved_at: u64,
    /// Visible pane and scrollback, secrets masked, capped to `PANE_CAP`.
    #[serde(default)]
    pub screen: String,
}

/// A snapshot as the window lists it: no screen (see `restore_screen`), only
/// its last lines as a preview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub slug: String,
    pub path: String,
    pub agent: String,
    pub instance: u32,
    pub account: String,
    pub resume: Option<String>,
    pub saved_at: u64,
    pub preview: String,
}

impl Pending {
    fn of(s: &Snapshot) -> Self {
        Self {
            slug: s.slug.clone(),
            path: s.path.clone(),
            agent: s.agent.clone(),
            instance: s.instance,
            account: s.account.clone(),
            resume: s.resume.clone(),
            saved_at: s.saved_at,
            preview: tail_lines(&s.screen, 12),
        }
    }
}

fn tail_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.trim_end().lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// Keep the newest lines of `text` that fit `max` bytes (whole lines; one
/// longer line is cut at a character boundary from its start).
pub fn cap_tail(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    let kept = &text[start..];
    match kept.find('\n') {
        // Drop the cut line unless that would empty everything.
        Some(i) if i + 1 < kept.len() => kept[i + 1..].to_string(),
        _ => kept.to_string(),
    }
}

const SECRET_NAMES: [&str; 9] = [
    "token", "secret", "password", "passwd", "api_key", "apikey", "private_key", "credential", "auth",
];
const SECRET_PREFIXES: [&str; 12] = [
    "sk-", "ghp_", "gho_", "ghs_", "ghu_", "github_pat_", "xoxb-", "xoxp-", "xoxa-", "glpat-", "npm_", "AIza",
];

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '+' | '/' | '=')
}

fn looks_like_secret(word: &str) -> bool {
    let w = word.trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | ';' | ')' | '('));
    if w.len() >= 20 && SECRET_PREFIXES.iter().any(|p| w.starts_with(p)) {
        return true;
    }
    // AWS access key id.
    w.len() == 20 && w.starts_with("AKIA") && w.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

fn secret_name(name: &str) -> bool {
    let n = name.trim_matches(|c: char| matches!(c, '"' | '\'' | '-')).to_ascii_lowercase();
    !n.is_empty() && SECRET_NAMES.iter().any(|s| n.contains(s))
}

/// Mask what looks like a credential: private key blocks, well-known token
/// shapes, `Bearer` values and the value of `NAME=value` / `"name": "value"`
/// where the name says token, secret, password, key or auth.
pub fn redact(text: &str) -> String {
    const MASK: &str = "[redacted]";
    let mut out = String::with_capacity(text.len());
    let mut in_key_block = false;
    for line in text.split_inclusive('\n') {
        let (body, nl) = match line.strip_suffix('\n') {
            Some(b) => (b, "\n"),
            None => (line, ""),
        };
        if in_key_block {
            if body.contains("-----END") {
                in_key_block = false;
            }
            out.push_str(MASK);
            out.push_str(nl);
            continue;
        }
        if body.contains("-----BEGIN") && body.contains("PRIVATE KEY") {
            in_key_block = !body.contains("-----END");
            out.push_str(MASK);
            out.push_str(nl);
            continue;
        }
        out.push_str(&redact_line(body, MASK));
        out.push_str(nl);
    }
    out
}

fn redact_line(line: &str, mask: &str) -> String {
    let words: Vec<&str> = line.split(' ').collect();
    let mut out: Vec<String> = Vec::with_capacity(words.len());
    let mut mask_next = false;
    for w in words {
        if mask_next && !w.is_empty() {
            mask_next = false;
            out.push(mask.into());
            continue;
        }
        if w.eq_ignore_ascii_case("bearer") {
            mask_next = true;
            out.push(w.into());
            continue;
        }
        // NAME=value and "name":"value" in one word.
        let split = w.find('=').or_else(|| w.find(':'));
        if let Some(i) = split {
            let (name, rest) = (&w[..i], &w[i + 1..]);
            if secret_name(name) && !rest.is_empty() {
                out.push(format!("{}{}{}", name, &w[i..=i], mask));
                continue;
            }
            if secret_name(name) && rest.is_empty() {
                // `password: hunter2` / `"token": "abc"`: the value is the next word.
                mask_next = true;
                out.push(w.into());
                continue;
            }
        }
        if w.split(|c: char| !token_char(c)).any(looks_like_secret) || looks_like_secret(w) {
            out.push(mask.into());
            continue;
        }
        out.push(w.into());
    }
    out.join(" ")
}

/// The Codex thread a process holds open: `rollout-<time>-<uuid>.jsonl`.
/// Several different threads, or none, give `None` (never guess).
pub fn codex_thread(open_paths: &[String]) -> Option<String> {
    let mut found: Option<String> = None;
    for p in open_paths {
        let name = Path::new(p).file_name()?.to_str()?;
        let Some(stem) = name.strip_prefix("rollout-").and_then(|n| n.strip_suffix(".jsonl")) else {
            continue;
        };
        // The id is the trailing 36 characters (8-4-4-4-12).
        let id = stem.get(stem.len().checked_sub(36)?..)?;
        if !crate::conversations::is_session_id(id) {
            continue;
        }
        match &found {
            Some(prev) if prev != id => return None,
            _ => found = Some(id.to_string()),
        }
    }
    found
}

/// `root` and every process below it, from `ps -A -o pid=,ppid=` output.
pub fn descendants(ps: &str, root: u32) -> Vec<u32> {
    let rows: Vec<(u32, u32)> = ps
        .lines()
        .filter_map(|l| {
            let mut f = l.split_whitespace();
            Some((f.next()?.parse().ok()?, f.next()?.parse().ok()?))
        })
        .collect();
    let mut out = vec![root];
    let mut i = 0;
    while i < out.len() {
        let parent = out[i];
        for (pid, ppid) in &rows {
            if *ppid == parent && !out.contains(pid) {
                out.push(*pid);
            }
        }
        i += 1;
    }
    out
}

/// Paths of the files a pane's process tree holds open (`lsof`); empty where
/// that is not available.
pub fn open_files(pane_pid: u32) -> Vec<String> {
    use std::process::Command;
    let Ok(ps) = Command::new("ps").args(["-A", "-o", "pid=,ppid="]).output() else {
        return Vec::new();
    };
    let pids: Vec<String> = descendants(&String::from_utf8_lossy(&ps.stdout), pane_pid).iter().map(u32::to_string).collect();
    let Ok(out) = Command::new("lsof").args(["-Fn", "-p", &pids.join(",")]).output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| l.strip_prefix('n').map(str::to_string))
        .collect()
}

/// Files under `<support>/restore`, one `<slug>.json` per session, private to
/// the user.
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(support: &Path) -> Self {
        Self { dir: support.join("restore") }
    }

    fn file(&self, slug: &str) -> Option<PathBuf> {
        let ok = !slug.is_empty()
            && slug.len() <= 200
            && slug.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            && !slug.starts_with('.');
        ok.then(|| self.dir.join(format!("{slug}.json")))
    }

    pub fn save(&self, snap: &Snapshot) -> std::io::Result<()> {
        let invalid = || std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid session name");
        let file = self.file(&snap.slug).ok_or_else(invalid)?;
        std::fs::create_dir_all(&self.dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(0o700))?;
        }
        let tmp = self.dir.join(format!(".{}.tmp", snap.slug));
        let json = serde_json::to_vec(snap).map_err(std::io::Error::other)?;
        write_private(&tmp, &json)?;
        std::fs::rename(&tmp, &file)
    }

    pub fn load(&self, slug: &str) -> Option<Snapshot> {
        let text = std::fs::read_to_string(self.file(slug)?).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn remove(&self, slug: &str) {
        if let Some(f) = self.file(slug) {
            let _ = std::fs::remove_file(f);
        }
    }

    /// Every readable snapshot, newest first. Corrupt files are skipped.
    pub fn load_all(&self) -> Vec<Snapshot> {
        let Ok(rd) = std::fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut all: Vec<Snapshot> = rd
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .filter_map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).ok()?).ok())
            .collect();
        all.sort_by(|a: &Snapshot, b| b.saved_at.cmp(&a.saved_at).then(a.slug.cmp(&b.slug)));
        all
    }

    /// Keep all snapshots within `total` bytes: the biggest screens lose their
    /// oldest half first.
    pub fn enforce_total(&self, total: usize) {
        let mut all = self.load_all();
        let size = |all: &[Snapshot]| all.iter().map(|s| s.screen.len()).sum::<usize>();
        let mut changed: HashSet<String> = HashSet::new();
        while size(&all) > total {
            let Some(big) = all.iter_mut().max_by_key(|s| s.screen.len()) else {
                break;
            };
            if big.screen.is_empty() {
                break;
            }
            let half = big.screen.len() / 2;
            big.screen = if half == 0 { String::new() } else { cap_tail(&big.screen, half) };
            changed.insert(big.slug.clone());
        }
        for s in all.iter().filter(|s| changed.contains(&s.slug)) {
            let _ = self.save(s);
        }
    }
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    f.write_all(bytes)
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(path, bytes)
}

fn same_identity(s: &Snapshot, live: &SessionInfo) -> bool {
    s.path == live.path && s.agent == live.agent && s.instance == live.instance && s.account == live.account
}

/// Snapshots with no live session: what a reboot took. A live session with the
/// same slug or the same project, agent, instance and account is reattached,
/// never offered again (so it cannot run twice).
pub fn pending(snaps: &[Snapshot], live: &[SessionInfo]) -> Vec<Pending> {
    snaps
        .iter()
        .filter(|s| !live.iter().any(|l| l.slug == s.slug || same_identity(s, l)))
        .map(Pending::of)
        .collect()
}

/// Saves snapshots of live sessions and forgets the ones that ended.
pub struct Saver {
    store: Store,
    /// Slugs this process has seen alive: only those can have "ended".
    seen: Mutex<HashSet<String>>,
    /// Last observed tmux `pane_activity` timestamp per slug; unchanged panes skip capture & disk writes.
    last_activity: Mutex<std::collections::HashMap<String, i64>>,
    /// In-memory cache of last written snapshots so unchanged ticks never hit SSD.
    last_saved: Mutex<std::collections::HashMap<String, Snapshot>>,
}

impl Saver {
    pub fn new(support: &Path) -> Self {
        Self {
            store: Store::new(support),
            seen: Mutex::default(),
            last_activity: Mutex::default(),
            last_saved: Mutex::default(),
        }
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    /// Save every live session. `screen` reads a session's pane text,
    /// `conversation` its exact agent conversation. A failed read keeps what
    /// was saved before. With `prune`, a session seen alive earlier that is
    /// gone while others live (so tmux itself is up) ended on its own and loses
    /// its snapshot; on quit nothing is pruned.
    pub fn tick(
        &self,
        live: &[SessionInfo],
        now: u64,
        prune: bool,
        screen: impl Fn(&SessionInfo) -> Option<String>,
        conversation: impl Fn(&SessionInfo) -> Option<String>,
    ) {
        self.tick_with_activity(live, now, prune, |_| None, screen, conversation);
    }

    /// Like [`Self::tick`], but when `activity(s)` matches the last saved tmux
    /// `pane_activity` timestamp for an already-cached snapshot, skips spawning
    /// `tmux capture-pane`, regex redaction, `lsof`, and SSD writes completely.
    pub fn tick_with_activity(
        &self,
        live: &[SessionInfo],
        now: u64,
        prune: bool,
        activity: impl Fn(&SessionInfo) -> Option<i64>,
        screen: impl Fn(&SessionInfo) -> Option<String>,
        conversation: impl Fn(&SessionInfo) -> Option<String>,
    ) {
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        let mut last_activity = self.last_activity.lock().unwrap_or_else(|e| e.into_inner());
        let mut last_saved = self.last_saved.lock().unwrap_or_else(|e| e.into_inner());
        let mut wrote_any = false;

        for s in live {
            // Run targets are commands, not conversations.
            if s.agent == "run" {
                continue;
            }
            seen.insert(s.slug.clone());

            let pane_act = activity(s);
            if let (Some(act), Some(cached)) = (pane_act, last_saved.get(&s.slug))
                && last_activity.get(&s.slug) == Some(&act)
                && cached.path == s.path
                && cached.agent == s.agent
                && cached.instance == s.instance
                && cached.account == s.account
            {
                continue;
            }

            let before = last_saved.get(&s.slug).cloned().or_else(|| self.store.load(&s.slug));
            let screen_text = screen(s)
                .map(|t| cap_tail(&redact(&t), PANE_CAP))
                .or_else(|| before.as_ref().map(|b| b.screen.clone()))
                .unwrap_or_default();
            let resume = conversation(s).or_else(|| before.as_ref().and_then(|b| b.resume.clone()));
            let unchanged = before.as_ref().is_some_and(|b| {
                b.path == s.path
                    && b.agent == s.agent
                    && b.instance == s.instance
                    && b.account == s.account
                    && b.resume == resume
                    && b.screen == screen_text
            });
            if pane_act.is_some() && unchanged {
                if let Some(b) = before {
                    last_saved.insert(s.slug.clone(), b);
                }
                if let Some(act) = pane_act {
                    last_activity.insert(s.slug.clone(), act);
                }
                continue;
            }

            let snap = Snapshot {
                slug: s.slug.clone(),
                path: s.path.clone(),
                agent: s.agent.clone(),
                instance: s.instance,
                account: s.account.clone(),
                resume,
                saved_at: now,
                screen: screen_text,
            };
            if let Err(e) = self.store.save(&snap) {
                // Never the content: only that saving failed.
                eprintln!("restore: could not save a snapshot ({e})");
            } else {
                last_saved.insert(s.slug.clone(), snap);
                if let Some(act) = pane_act {
                    last_activity.insert(s.slug.clone(), act);
                }
                wrote_any = true;
            }
        }
        if prune && !live.is_empty() {
            let gone: Vec<String> = seen.iter().filter(|slug| !live.iter().any(|l| &l.slug == *slug)).cloned().collect();
            for slug in gone {
                self.store.remove(&slug);
                seen.remove(&slug);
                last_activity.remove(&slug);
                last_saved.remove(&slug);
            }
        }
        if wrote_any {
            self.store.enforce_total(TOTAL_CAP);
        }
    }

    /// The human closed this session: it is not restored.
    pub fn forget(&self, slug: &str) {
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).remove(slug);
        self.last_activity.lock().unwrap_or_else(|e| e.into_inner()).remove(slug);
        self.last_saved.lock().unwrap_or_else(|e| e.into_inner()).remove(slug);
        self.store.remove(slug);
    }
}

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(slug: &str, agent: &str) -> SessionInfo {
        SessionInfo {
            slug: slug.into(),
            path: "/work/app".into(),
            agent: agent.into(),
            instance: 0,
            account: format!("{agent}-default"),
        }
    }

    const ID: &str = "0f096eef-0a11-4750-93d4-7f09562dc824";

    #[test]
    fn secrets_are_masked_but_ordinary_text_is_not() {
        let text = "$ export API_KEY=abc123\nBearer eyJhbGciOi.payload.sig\nghp_0123456789abcdefghijklmnop\nok: build passed in 3s\n\
                    -----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3Nza\n-----END OPENSSH PRIVATE KEY-----\n\"password\": \"hunter2\"\nAKIAABCDEFGHIJKLMNOP x\n";
        let out = redact(text);
        for secret in ["abc123", "eyJhbGciOi", "ghp_0123", "AAAAB3Nza", "hunter2", "AKIAABCDEFGHIJKLMNOP"] {
            assert!(!out.contains(secret), "{secret} leaked: {out}");
        }
        assert!(out.contains("ok: build passed in 3s"), "{out}");
        assert!(out.contains("API_KEY=[redacted]"), "{out}");
        assert_eq!(redact("cargo test -p desk\nsrc/main.rs:42: error\n"), "cargo test -p desk\nsrc/main.rs:42: error\n");
    }

    #[test]
    fn the_screen_keeps_its_newest_lines_within_the_cap() {
        let text: String = (0..100).map(|i| format!("line {i:03}\n")).collect();
        let cut = cap_tail(&text, 50);
        assert!(cut.len() <= 50);
        assert!(cut.ends_with("line 099\n"));
        assert!(cut.starts_with("line "), "starts on a whole line: {cut:?}");
        assert_eq!(cap_tail("short", 50), "short");
        // One long multibyte line is cut on a character boundary.
        assert!(cap_tail(&"zażółć".repeat(20), 31).len() <= 31);
    }

    #[test]
    fn a_codex_thread_is_taken_only_from_one_unambiguous_rollout_file() {
        let a = format!("/h/.codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-{ID}.jsonl");
        let b = "/h/.codex/sessions/2026/12/20/rollout-2026-12-20T11-00-00-11111111-2222-3333-4444-555555555555.jsonl".to_string();
        assert_eq!(codex_thread(&[a.clone(), "/tmp/x.log".into()]).as_deref(), Some(ID));
        assert_eq!(codex_thread(&[a.clone(), a.clone()]).as_deref(), Some(ID));
        assert_eq!(codex_thread(&[a, b]), None, "two threads are never guessed between");
        assert_eq!(codex_thread(&["/tmp/x.log".into()]), None);
    }

    #[test]
    fn descendants_follow_the_process_tree_only_below_the_root() {
        let ps = "1 0\n10 1\n11 10\n12 11\n20 1\n21 20\n";
        assert_eq!(descendants(ps, 10), [10, 11, 12]);
        assert_eq!(descendants(ps, 99), [99]);
    }

    #[test]
    fn snapshot_round_trips_privately_and_a_closed_session_is_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let saver = Saver::new(dir.path());
        let live = [info("app-claude", "claude")];
        saver.tick(&live, 100, true, |_| Some("hello\nAPI_KEY=zzz\n".into()), |_| Some(ID.into()));
        let snap = saver.store().load("app-claude").unwrap();
        assert_eq!(snap.resume.as_deref(), Some(ID));
        assert_eq!(snap.saved_at, 100);
        assert!(snap.screen.contains("hello") && !snap.screen.contains("zzz"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.path().join("restore/app-claude.json")).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "the snapshot is private to the user");
        }
        // A failed read keeps the earlier screen and conversation.
        saver.tick(&live, 200, true, |_| None, |_| None);
        let again = saver.store().load("app-claude").unwrap();
        assert_eq!((again.saved_at, again.resume.as_deref()), (200, Some(ID)));
        assert!(again.screen.contains("hello"));
        // The human closes it: no snapshot is left to restore.
        saver.forget("app-claude");
        assert!(saver.store().load_all().is_empty());
    }

    #[test]
    fn a_session_that_ended_on_its_own_is_pruned_only_while_tmux_still_has_others() {
        let dir = tempfile::tempdir().unwrap();
        let saver = Saver::new(dir.path());
        let a = info("a-claude", "claude");
        let b = info("b-codex", "codex");
        saver.tick(&[a.clone(), b.clone()], 1, true, |_| Some("x".into()), |_| None);
        // Everything gone at once (tmux down, a reboot): nothing is pruned.
        saver.tick(&[], 2, true, |_| None, |_| None);
        assert_eq!(saver.store().load_all().len(), 2);
        // One gone while the other lives: it ended, so it is dropped.
        saver.tick(&[b], 3, true, |_| Some("x".into()), |_| None);
        let left: Vec<String> = saver.store().load_all().into_iter().map(|s| s.slug).collect();
        assert_eq!(left, ["b-codex"]);
        // Quit never prunes.
        saver.tick(&[], 4, false, |_| None, |_| None);
        assert_eq!(saver.store().load_all().len(), 1);
    }

    #[test]
    fn run_targets_are_not_snapshotted_and_bad_names_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let saver = Saver::new(dir.path());
        saver.tick(&[info("app-run", "run")], 1, false, |_| Some("x".into()), |_| None);
        assert!(saver.store().load_all().is_empty());
        let mut bad = Snapshot { slug: "../evil".into(), path: "/p".into(), agent: "claude".into(), instance: 0, account: String::new(), resume: None, saved_at: 1, screen: String::new() };
        assert!(saver.store().save(&bad).is_err());
        bad.slug = ".hidden".into();
        assert!(saver.store().save(&bad).is_err());
    }

    #[test]
    fn total_size_is_capped_by_trimming_the_biggest_screens_first() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let mk = |slug: &str, n: usize| Snapshot {
            slug: slug.into(), path: "/p".into(), agent: "claude".into(), instance: 0, account: String::new(),
            resume: Some(ID.into()), saved_at: 1, screen: "abcdefgh\n".repeat(n),
        };
        store.save(&mk("big", 1000)).unwrap();
        store.save(&mk("small", 10)).unwrap();
        store.enforce_total(3000);
        let all = store.load_all();
        let total: usize = all.iter().map(|s| s.screen.len()).sum();
        assert!(total <= 3000, "{total}");
        assert_eq!(all.iter().find(|s| s.slug == "small").unwrap().screen.len(), 90, "the small one is untouched");
        assert!(all.iter().all(|s| s.resume.as_deref() == Some(ID)), "the conversation id survives trimming");
    }

    #[test]
    fn a_live_session_is_reattached_not_offered_for_restore_so_nothing_runs_twice() {
        let snap = |slug: &str, instance: u32| Snapshot {
            slug: slug.into(), path: "/work/app".into(), agent: "claude".into(), instance, account: "claude-default".into(),
            resume: Some(ID.into()), saved_at: 1, screen: "one\ntwo\n".into(),
        };
        let snaps = [snap("app-claude", 0), snap("app-claude1", 1)];
        // tmux survived (only Desk quit): instance 0 lives, instance 1 is gone.
        let live = [info("app-claude", "claude")];
        let p = pending(&snaps, &live);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].slug, "app-claude1");
        assert_eq!(p[0].resume.as_deref(), Some(ID));
        assert_eq!(p[0].preview, "one\ntwo");
        // A live session of the same identity under another slug also hides it.
        let renamed = [info("legacy-name", "claude")];
        assert_eq!(pending(&snaps, &renamed).len(), 1);
        // After a reboot nothing lives: everything waits, nothing is started.
        assert_eq!(pending(&snaps, &[]).len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn real_tmux_screen_is_saved_and_survives_the_server_going_away() {
        use std::process::Command;
        if Command::new("tmux").arg("-V").output().is_err() {
            eprintln!("tmux not installed; skipped");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let tmux = crate::tmux::Tmux::new(dir.path(), "tmux".into())
            .unwrap()
            .with_socket(&format!("desk-restore-{}-{}", std::process::id(), now()));
        struct Server(crate::tmux::Tmux);
        impl Drop for Server {
            fn drop(&mut self) {
                let _ = self.0.command().arg("kill-server").output();
            }
        }
        let server = Server(tmux);
        let slug = "restore-fixture-claude";
        server
            .0
            .new_session(slug, dir.path(), "echo restored-marker; sleep 30", &[], "claude", 0, "claude-default")
            .unwrap();
        let started = std::time::Instant::now();
        while !server.0.capture(slug, 50).unwrap_or_default().contains("restored-marker") {
            assert!(started.elapsed().as_secs() < 5, "the marker never appeared");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let saver = Saver::new(dir.path());
        let live = server.0.list_sessions();
        assert_eq!(live.len(), 1);
        saver.tick(&live, 5, true, |s| server.0.capture(&s.slug, SCREEN_LINES).ok(), |_| Some(ID.into()));
        // The server goes away, as in a reboot: the snapshot is what is left.
        let _ = server.0.command().arg("kill-server").output();
        assert!(server.0.list_sessions().is_empty());
        let p = pending(&saver.store().load_all(), &server.0.list_sessions());
        assert_eq!(p.len(), 1);
        assert!(p[0].preview.contains("restored-marker"), "{p:?}");
        assert_eq!(p[0].resume.as_deref(), Some(ID));
    }

    #[test]
    fn unchanged_pane_activity_skips_capture_and_disk_writes() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let saver = Saver::new(dir.path());
        let live = vec![info("idle-pane", "claude")];
        let captures = AtomicUsize::new(0);

        saver.tick_with_activity(
            &live,
            10,
            true,
            |_| Some(1_000),
            |_| {
                captures.fetch_add(1, Ordering::Relaxed);
                Some("hello\n".into())
            },
            |_| Some(ID.into()),
        );
        assert_eq!(captures.load(Ordering::Relaxed), 1);

        // Same pane_activity -> zero tmux capture calls and zero rewrites.
        saver.tick_with_activity(
            &live,
            30,
            true,
            |_| Some(1_000),
            |_| {
                captures.fetch_add(1, Ordering::Relaxed);
                Some("hello\n".into())
            },
            |_| Some(ID.into()),
        );
        assert_eq!(captures.load(Ordering::Relaxed), 1);
        assert_eq!(saver.store().load("idle-pane").unwrap().saved_at, 10);

        // New pane_activity with changed output -> captures and updates snapshot.
        saver.tick_with_activity(
            &live,
            50,
            true,
            |_| Some(1_025),
            |_| {
                captures.fetch_add(1, Ordering::Relaxed);
                Some("hello\nmore\n".into())
            },
            |_| Some(ID.into()),
        );
        assert_eq!(captures.load(Ordering::Relaxed), 2);
        assert_eq!(saver.store().load("idle-pane").unwrap().saved_at, 50);
    }
}
