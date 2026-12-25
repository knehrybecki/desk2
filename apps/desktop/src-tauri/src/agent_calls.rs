//! Opt-in calls from live sessions. A ring never authorizes or approves an action.
use crate::evening::Silence;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Mutex;
mod runtime;
pub mod talk;
mod terminal;
pub use runtime::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Rules {
    pub approval: bool,
    pub approval_minutes: u16,
    pub tests: bool,
    pub deploy: bool,
    pub limit: bool,
    pub agents: BTreeSet<String>,
    pub destination: Destination,
    pub quiet: bool,
    pub quiet_start: u16,
    pub quiet_end: u16,
}
impl Default for Rules {
    fn default() -> Self {
        Self {
            approval: false,
            approval_minutes: 2,
            tests: false,
            deploy: false,
            limit: false,
            agents: BTreeSet::new(),
            destination: Destination::Mac,
            quiet: true,
            quiet_start: 1320,
            quiet_end: 420,
        }
    }
}
#[derive(Debug, Copy, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Destination {
    Mac,
    Phone,
    Both,
}
impl Rules {
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=60).contains(&self.approval_minutes)
            || self.quiet_start >= 1440
            || self.quiet_end >= 1440
            || self.agents.len() > 100
            || self
                .agents
                .iter()
                .any(|a| a.is_empty() || a.len() > 100 || a.chars().any(char::is_control))
        {
            return Err("Nieprawidłowe ustawienia połączeń.".into());
        }
        Ok(())
    }
    pub fn quiet_at(&self, minute: u16) -> bool {
        self.quiet
            && if self.quiet_start < self.quiet_end {
                minute >= self.quiet_start && minute < self.quiet_end
            } else if self.quiet_start > self.quiet_end {
                minute >= self.quiet_start || minute < self.quiet_end
            } else {
                true
            }
    }
}
#[derive(Debug, Copy, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Approval,
    Tests,
    Deploy,
    Limit,
    Test,
    /// A job that the person gave in a call, which they have left.
    Done,
}
impl Reason {
    pub fn text(self) -> &'static str {
        match self {
            Self::Approval => {
                "Agent czeka na Twoją decyzję. Odbiór połączenia nie zatwierdza działania."
            }
            Self::Tests => "Testy nie przeszły po trzech kolejnych próbach.",
            Self::Deploy => "Wdrożenie zakończyło się pomyślnie.",
            Self::Limit => "Wykorzystano co najmniej 90% limitu konta.",
            Self::Test => "Połączenie próbne z wybraną sesją.",
            Self::Done => "Zlecona praca jest skończona.",
        }
    }
    /// Short general reason for a missed-call notification (never contains result text).
    pub fn missed_pl(self) -> &'static str {
        match self {
            Self::Approval => "czeka na Twoją decyzję.",
            Self::Tests => "testy nie przeszły trzy razy z rzędu.",
            Self::Deploy => "wdrożenie zakończyło się pomyślnie.",
            Self::Limit => "wykorzystano co najmniej 90% limitu konta.",
            Self::Test => "połączenie próbne.",
            Self::Done => "zlecona praca jest skończona.",
        }
    }
    pub fn missed_en(self) -> &'static str {
        match self {
            Self::Approval => "waiting for your decision.",
            Self::Tests => "tests failed three times in a row.",
            Self::Deploy => "deployment succeeded.",
            Self::Limit => "at least 90% of the account limit has been used.",
            Self::Test => "test call.",
            Self::Done => "the requested work is done.",
        }
    }
    /// The same, as the agent says it itself.
    fn told(self) -> &'static str {
        match self {
            Self::Approval => "Dzwonię, bo czekam na Twoją decyzję.",
            Self::Tests => "Dzwonię, bo testy nie przeszły trzy razy z rzędu.",
            Self::Deploy => "Dzwonię, bo wdrożenie zakończyło się pomyślnie.",
            Self::Limit => "Dzwonię, bo konto ma już wykorzystane co najmniej 90% limitu.",
            Self::Test => "To tylko połączenie próbne.",
            Self::Done => "Dzwonię, bo zlecona praca jest skończona.",
        }
    }
}
/// What the session is busy with when it calls. Told only to the person who answers.
#[derive(Debug, Default)]
struct Situation {
    /// The title of its conversation.
    topic: Option<String>,
    /// What it asks consent for.
    ask: Option<String>,
}
/// One sentence to say: a single line of at most 200 characters, with a full stop.
fn sentence(words: &str) -> Option<String> {
    let line = words.split_whitespace().collect::<Vec<_>>().join(" ");
    let short: String = line.chars().take(200).collect();
    let short = short.trim_end_matches(['.', ',', ':', ';', ' ']);
    (!short.is_empty()).then(|| {
        let stop = if short.ends_with(['!', '?', '…']) { "" } else { "." };
        format!("{short}{stop}")
    })
}
/// Enough of the result to hear it: whole sentences, at most 600 characters.
pub(crate) fn in_short(words: &str) -> String {
    let words = words.trim();
    let Some((end, _)) = words.char_indices().nth(600) else {
        return words.into();
    };
    let head = &words[..end];
    let whole = head.rfind(['.', '!', '?', '\n']).map_or(head, |at| &head[..=at]);
    whole.trim().into()
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub slug: String,
    pub agent: String,
    pub path: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Ring {
    pub id: String,
    pub session: Session,
    pub reason: Reason,
    pub at: u64,
    pub destination: Destination,
    pub status: String,
    pub later_at: Option<u64>,
    #[serde(skip)]
    target: Option<runtime::CallTarget>,
    #[serde(skip)]
    reminder: bool,
    /// The result of a job. Only for the person who answers: not for the file, nor for a notification.
    #[serde(skip)]
    words: String,
}
impl Ring {
    /// The agent's name, as people say it.
    fn name(&self) -> &str {
        terminal::Agent::from_id(&self.session.agent).map_or(&self.session.agent, |a| a.name())
    }
    fn title(&self) -> String {
        format!("{} dzwoni", self.name())
    }
    /// What the agent says first: who it is, what it is busy with and why it calls.
    fn spoken(&self, now: &Situation) -> String {
        let project = std::path::Path::new(&self.session.path)
            .file_name()
            .map(|name| name.to_string_lossy().replace(['_', '-'], " "));
        let who = match project {
            Some(project) => format!("Siema, tu {} z projektu {project}.", self.name()),
            None => format!("Siema, tu {}.", self.name()),
        };
        let mut said = vec![who];
        said.extend(now.topic.as_deref().and_then(sentence).map(|t| format!("Temat rozmowy: {t}")));
        said.push(self.reason.told().into());
        if self.reason == Reason::Approval {
            said.extend(now.ask.as_deref().and_then(sentence).map(|a| format!("Chodzi o: {a}")));
            said.push("Samo odebranie niczego nie zatwierdza.".into());
        }
        if !self.words.is_empty() {
            said.push(self.words.clone());
        }
        said.join(" ")
    }
}
#[derive(Debug, Clone)]
pub enum Event {
    Approval { since: u64 },
    NotWaiting,
    TestResult { id: String, ok: bool },
    Deployment { id: String, ok: bool },
    Limit { used: f64, reset: u64 },
    Test,
    Done { words: String },
}
#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Seen {
    approval: Option<u64>,
    failures: u8,
    last_test: Option<String>,
    deploys: BTreeSet<String>,
    /// Legacy single-window limit reset; kept for loading older files.
    limit_reset: Option<u64>,
    /// Distinct reset timestamps already rung for (keeps 5h and 7d windows from ping-ponging).
    #[serde(default)]
    limit_resets: BTreeSet<u64>,
}
#[derive(Default)]
pub struct Engine {
    pub rules: Rules,
    pub history: Vec<Ring>,
    seen: BTreeMap<String, Seen>,
    /// "Done for today" (`evening.rs`), beside the quiet hours of the rules.
    pub silence: Silence,
}
/// A call that is due rings within moments. Later than that it has rung already or is held back,
/// and a phone kept awake for it would only lose its battery.
const DUE_GRACE_SECS: u64 = 120;
/// Seconds until an expected call; None once its time has passed.
fn secs_until(at: u64, now: u64) -> Option<u32> {
    (at.saturating_add(DUE_GRACE_SECS) > now)
        .then(|| u32::try_from(at.saturating_sub(now)).unwrap_or(u32::MAX))
}
impl Engine {
    /// Nobody may ring now.
    pub fn is_quiet(&self, now: u64, minute: u16) -> bool {
        self.silence.is_on(now) || self.rules.quiet_at(minute)
    }
    /// Seconds until the earliest snoozed call ("later"), if any.
    pub fn next_wake_secs(&self, now: u64) -> Option<u32> {
        self.history
            .iter()
            .filter(|r| r.status == "later")
            .filter_map(|r| r.later_at)
            .filter_map(|at| secs_until(at, now))
            .min()
    }
    pub fn observe(
        &mut self,
        session: &Session,
        event: Event,
        now: u64,
        minute: u16,
    ) -> Option<Ring> {
        let seen = self.seen.entry(session.slug.clone()).or_default();
        let mut result = String::new();
        let reason = match event {
            Event::NotWaiting => {
                seen.approval = None;
                return None;
            }
            Event::Approval { since } => {
                if !self.rules.approval
                    || since > now
                    || now - since < u64::from(self.rules.approval_minutes) * 60
                    || seen.approval == Some(since)
                {
                    return None;
                }
                seen.approval = Some(since);
                Reason::Approval
            }
            Event::TestResult { id, ok } => {
                if seen.last_test.as_ref() == Some(&id) {
                    return None;
                }
                seen.last_test = Some(id);
                seen.failures = if ok {
                    0
                } else {
                    seen.failures.saturating_add(1)
                };
                if !self.rules.tests || seen.failures != 3 {
                    return None;
                }
                Reason::Tests
            }
            Event::Deployment { id, ok } => {
                if !ok || !seen.deploys.insert(id) || !self.rules.deploy {
                    return None;
                }
                if seen.deploys.len() > 100 {
                    seen.deploys.clear();
                }
                Reason::Deploy
            }
            Event::Limit { used, reset } => {
                if !used.is_finite()
                    || !(90.0..=100.0).contains(&used)
                    || reset <= now
                    || seen.limit_reset == Some(reset)
                    || seen.limit_resets.contains(&reset)
                    || !self.rules.limit
                {
                    return None;
                }
                seen.limit_reset = Some(reset);
                seen.limit_resets.insert(reset);
                while seen.limit_resets.len() > 16 {
                    let first = *seen.limit_resets.iter().next().unwrap();
                    seen.limit_resets.remove(&first);
                }
                Reason::Limit
            }
            Event::Test => Reason::Test,
            Event::Done { words } => {
                result = in_short(&words);
                Reason::Done
            }
        };
        // A test and a job are what the person asked for, whatever agents may call by themselves.
        let asked_for = matches!(reason, Reason::Test | Reason::Done);
        if self.is_quiet(now, minute)
            || (!asked_for && !self.rules.agents.contains(&session.agent))
        {
            return None;
        }
        if self
            .history
            .iter()
            .any(|r| r.status == "ringing" || r.status == "answered")
        {
            return None;
        }
        let ring = Ring {
            id: format!("agent-call-{:016x}", rand::random::<u64>()),
            session: session.clone(),
            reason,
            at: now,
            destination: self.rules.destination,
            status: "ringing".into(),
            later_at: None,
            target: None,
            reminder: false,
            words: result,
        };
        self.history.push(ring.clone());
        if self.history.len() > 100 {
            self.history.remove(0);
        }
        Some(ring)
    }
    pub fn finish(&mut self, id: &str, status: &str, now: u64) -> bool {
        if !["answered", "declined", "later", "ended", "undelivered"].contains(&status) {
            return false;
        }
        let Some(r) = self.history.iter_mut().find(|r| r.id == id) else {
            return false;
        };
        if !["ringing", "answered"].contains(&r.status.as_str()) {
            return false;
        }
        r.status = status.into();
        r.later_at = (status == "later").then_some(now + 300);
        r.reminder = false;
        if status != "later" {
            r.target = None;
        }
        true
    }
    /// Reclassifies a phone-only ring as `undelivered` when Desk can prove no phone received it.
    pub fn mark_undelivered(&mut self, id: &str) -> bool {
        let Some(r) = self.history.iter_mut().find(|r| r.id == id) else {
            return false;
        };
        if !["ringing", "missed"].contains(&r.status.as_str()) {
            return false;
        }
        r.status = "undelivered".into();
        r.target = None;
        r.reminder = false;
        true
    }
    pub fn tick(&mut self, now: u64, minute: u16) -> Vec<Ring> {
        for r in &mut self.history {
            if r.status == "ringing" && now.saturating_sub(r.at) >= 60 {
                r.status = "missed".into();
                r.target = None;
                r.reminder = false;
            }
        }
        if self.silence.is_on(now) {
            // "Later" meant this evening, not the first minute of the morning.
            for r in self.history.iter_mut().filter(|r| r.status == "later" && r.later_at.is_some_and(|t| t <= now)) {
                r.status = "missed".into();
                (r.later_at, r.target) = (None, None);
            }
            return vec![];
        }
        if self.rules.quiet_at(minute)
            || self
                .history
                .iter()
                .any(|r| ["ringing", "answered"].contains(&r.status.as_str()))
        {
            return vec![];
        }
        let pending: Vec<_> = self
            .history
            .iter_mut()
            .filter(|r| r.status == "later" && r.later_at.is_some_and(|t| t <= now))
            .map(|r| {
                r.later_at = None;
                (r.session.clone(), r.reason, r.target.take(), std::mem::take(&mut r.words))
            })
            .collect();
        pending
            .into_iter()
            .filter_map(|(session, reason, target, words)| {
                let mut r = self.observe(&session, Event::Test, now, minute)?;
                r.reason = reason;
                r.words = words;
                r.target = target;
                r.reminder = true;
                if let Some(saved) = self.history.last_mut() {
                    *saved = r.clone();
                }
                Some(r)
            })
            .collect()
    }
}
#[derive(Serialize, Deserialize, Default)]
struct Saved {
    rules: Rules,
    #[serde(default)]
    history: Vec<Ring>,
    #[serde(default)]
    seen: BTreeMap<String, Seen>,
}
pub struct Store {
    pub engine: Mutex<Engine>,
    path: PathBuf,
}
impl Store {
    pub fn new(path: PathBuf) -> Self {
        let s: Saved = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let rules = if s.rules.validate().is_ok() {
            s.rules
        } else {
            Rules::default()
        };
        let history = s
            .history
            .into_iter()
            .rev()
            .take(100)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|mut r| {
                if ["ringing", "answered"].contains(&r.status.as_str()) {
                    r.status = "missed".into();
                }
                r
            })
            .collect();
        Self {
            engine: Mutex::new(Engine {
                rules,
                history,
                seen: s.seen,
                silence: Silence::default(),
            }),
            path,
        }
    }
    pub fn save(&self, e: &Engine) -> Result<(), String> {
        use std::io::Write;
        let parent = self.path.parent().ok_or("Brak folderu ustawień.")?;
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let mut f = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        f.write_all(
            &serde_json::to_vec_pretty(&Saved {
                rules: e.rules.clone(),
                history: e.history.clone(),
                seen: e.seen.clone(),
            })
            .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        f.persist(&self.path).map_err(|e| e.to_string())?;
        Ok(())
    }
}
/// Integration boundary: paired, opted-in devices only; no transcripts or paths in wake-up payloads.
/// The ntfy adapter is supplied by remote_delivery at merge, not a second HTTP client.
pub trait PhonePush: Send + Sync {
    fn ring(&self, ring: &Ring) -> Result<(), String>;
}
pub fn route(ring: &Ring, mac: impl FnOnce(&Ring), phone: &dyn PhonePush) -> Result<(), String> {
    if matches!(ring.destination, Destination::Mac | Destination::Both) {
        mac(ring);
    }
    if matches!(ring.destination, Destination::Phone | Destination::Both) {
        phone.ring(ring)?;
    }
    Ok(())
}
/// Parse structured hooks, never infer success from human/agent prose or shell stdout.
/// Claude reports failed Bash commands as PostToolUseFailure, without tool_response.
pub fn tool_event(record: &serde_json::Value) -> Option<Event> {
    let p = &record["payload"];
    let event = p["hook_event_name"]
        .as_str()
        .or_else(|| record["event"].as_str())?;
    if !matches!(event, "PostToolUse" | "PostToolUseFailure") || p["tool_name"] != "Bash" {
        return None;
    }
    if p["is_interrupt"] == true
        || p["tool_response"]["interrupted"] == true
        || p["tool_input"]["run_in_background"] == true
    {
        return None;
    }
    let id = p["tool_use_id"].as_str()?.to_owned();
    if id.is_empty() || id.len() > 200 {
        return None;
    }
    let code = p["tool_response"]["exit_code"]
        .as_i64()
        .or_else(|| p["tool_response"]["exitCode"].as_i64());
    let ok = if event == "PostToolUseFailure" {
        false
    } else if let Some(code) = code {
        code == 0
    } else if p["tool_response"]["stdout"].is_string() {
        true
    } else {
        return None;
    };
    let command = p["tool_input"]["command"].as_str()?.trim();
    // Only the leading invoked command (optionally cd && command). Ignore pipelines,
    // shell substitutions and wrappers rather than call on "echo npm deploy".
    if command.contains([';', '|', '\n', char::from(96), '$']) {
        return None;
    }
    let segments: Vec<_> = command.split("&&").map(str::trim).collect();
    if segments[..segments.len() - 1]
        .iter()
        .any(|s| !s.starts_with("cd "))
    {
        return None;
    }
    let words: Vec<_> = segments.last()?.split_whitespace().collect();
    let words = &words[words.iter().take_while(|w| w.contains('=')).count()..];
    let (program, args) = words.split_first()?;
    let verb = args.first().copied().unwrap_or("");
    let command = if verb == "run" {
        args.get(1).copied()?
    } else {
        verb
    };
    let tests = matches!(*program, "pnpm" | "npm" | "cargo" | "yarn" | "bun")
        && matches!(command, "test" | "test:run")
        || matches!(*program, "pytest" | "pytest.exe");
    let deploy = matches!(*program, "pnpm" | "npm" | "yarn" | "bun") && command == "deploy";
    if tests {
        Some(Event::TestResult { id, ok })
    } else if deploy {
        Some(Event::Deployment { id, ok })
    } else {
        None
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn session() -> Session {
        Session {
            slug: "unit".into(),
            agent: "claude".into(),
            path: "/projects/unit".into(),
        }
    }
    fn engine() -> Engine {
        Engine {
            rules: Rules {
                approval: true,
                tests: true,
                deploy: true,
                limit: true,
                agents: BTreeSet::from(["claude".into()]),
                quiet: false,
                ..Rules::default()
            },
            ..Engine::default()
        }
    }
    #[test]
    fn an_old_unanswered_consent_does_not_keep_the_phone_awake() {
        assert_eq!(secs_until(1_000, 700), Some(300));
        // Due now: it is about to ring.
        assert_eq!(secs_until(1_000, 1_000), Some(0));
        assert_eq!(secs_until(1_000, 1_119), Some(0));
        assert_eq!(secs_until(1_000, 1_120), None);
        assert_eq!(secs_until(1_000, 30_000), None);
    }
    #[test]
    fn default_opt_in_and_quiet_range() {
        let mut e = Engine::default();
        assert!(
            e.observe(&session(), Event::Approval { since: 0 }, 180, 600)
                .is_none()
        );
        assert!(e.rules.quiet_at(1320));
        assert!(e.rules.quiet_at(419));
        assert!(!e.rules.quiet_at(420));
    }
    #[test]
    fn event_triggers_deduplicate_and_filter() {
        let mut e = engine();
        assert!(
            e.observe(&session(), Event::Approval { since: 10 }, 129, 600)
                .is_none()
        );
        let a = e
            .observe(&session(), Event::Approval { since: 10 }, 130, 600)
            .unwrap();
        e.finish(&a.id, "declined", 130);
        assert!(
            e.observe(&session(), Event::Approval { since: 10 }, 131, 600)
                .is_none()
        );
        for i in 0..2 {
            assert!(
                e.observe(
                    &session(),
                    Event::TestResult {
                        id: i.to_string(),
                        ok: false
                    },
                    200,
                    600
                )
                .is_none()
            );
        }
        let t = e
            .observe(
                &session(),
                Event::TestResult {
                    id: "3".into(),
                    ok: false,
                },
                200,
                600,
            )
            .unwrap();
        assert_eq!(t.reason, Reason::Tests);
        e.finish(&t.id, "declined", 200);
        let d = e
            .observe(
                &session(),
                Event::Deployment {
                    id: "d1".into(),
                    ok: true,
                },
                200,
                600,
            )
            .unwrap();
        e.finish(&d.id, "declined", 200);
        assert!(
            e.observe(
                &session(),
                Event::Deployment {
                    id: "d1".into(),
                    ok: true
                },
                201,
                600
            )
            .is_none()
        );
        let l = e
            .observe(
                &session(),
                Event::Limit {
                    used: 90.0,
                    reset: 1000,
                },
                200,
                600,
            )
            .unwrap();
        assert_eq!(l.reason, Reason::Limit);
        e.finish(&l.id, "declined", 200);
        let mut other = session();
        other.agent = "other".into();
        assert!(
            e.observe(
                &other,
                Event::Deployment {
                    id: "d2".into(),
                    ok: true
                },
                202,
                600
            )
            .is_none()
        );
    }
    #[test]
    fn a_job_given_in_a_call_rings_back_with_its_result() {
        let done = |words: &str| Event::Done { words: words.into() };
        // No reason is switched on and no agent chosen: the person asked for this one in the call.
        let mut e = Engine::default();
        let first = e.observe(&session(), Event::Test, 200, 600).unwrap();
        assert!(e.observe(&session(), done("Gotowe."), 201, 600).is_none(), "one call at a time");
        e.finish(&first.id, "ended", 202);
        assert!(e.observe(&session(), done("Gotowe."), 203, 1380).is_none(), "not at night");
        let ring = e.observe(&session(), done("Testy przechodzą."), 204, 600).unwrap();
        assert_eq!(ring.reason, Reason::Done);
        let quiet = Situation::default();
        assert_eq!(
            ring.spoken(&quiet),
            "Siema, tu Claude z projektu unit. Dzwonię, bo zlecona praca jest skończona. Testy przechodzą."
        );
        // The result stays out of the file, and comes again after "in 5 minutes".
        assert!(!serde_json::to_string(&ring).unwrap().contains("przechodzą"));
        e.finish(&ring.id, "later", 205);
        assert_eq!(e.tick(505, 600)[0].spoken(&quiet), ring.spoken(&quiet));
    }
    #[test]
    fn a_caller_says_who_it_is_what_goes_on_and_why_it_calls() {
        let caller = |agent: &str, path: &str| Session {
            slug: "unit".into(),
            agent: agent.into(),
            path: path.into(),
        };
        let now = Situation {
            topic: Some("Koszyk w sklepie".into()),
            ask: Some("Uruchom\n testy.".into()),
        };
        let mut e = engine();
        e.rules.agents.insert("agy".into());
        let ring = e
            .observe(&caller("agy", "/projects/desk_2.0"), Event::Approval { since: 0 }, 200, 600)
            .unwrap();
        assert_eq!(ring.title(), "Antigravity dzwoni");
        assert_eq!(
            ring.spoken(&now),
            "Siema, tu Antigravity z projektu desk 2.0. Temat rozmowy: Koszyk w sklepie. \
             Dzwonię, bo czekam na Twoją decyzję. Chodzi o: Uruchom testy. \
             Samo odebranie niczego nie zatwierdza."
        );
        e.finish(&ring.id, "declined", 201);
        // Only a call about a consent speaks of one.
        let test = e.observe(&caller("codex", "/"), Event::Test, 202, 600).unwrap();
        assert_eq!(
            test.spoken(&now),
            "Siema, tu Codex. Temat rozmowy: Koszyk w sklepie. To tylko połączenie próbne."
        );
        assert_eq!(sentence(" \n "), None);
        assert_eq!(sentence("Co dalej?").as_deref(), Some("Co dalej?"));
        assert_eq!(sentence(&"ż".repeat(900)).unwrap().chars().count(), 201);
    }
    #[test]
    fn a_long_result_is_told_in_short() {
        assert_eq!(in_short("  Krótko. "), "Krótko.");
        let long = "Zdanie o ósmej łące. ".repeat(60);
        let short = in_short(&long);
        assert!(short.chars().count() <= 600 && short.ends_with("łące."), "{short}");
        assert_eq!(in_short(&"ż".repeat(900)).chars().count(), 600);
    }
    #[test]
    fn quiet_applies_to_test_and_automatic() {
        let mut e = engine();
        e.rules.quiet = true;
        assert!(e.observe(&session(), Event::Test, 200, 1380).is_none());
        assert!(
            e.observe(
                &session(),
                Event::Deployment {
                    id: "d1".into(),
                    ok: true
                },
                200,
                1380
            )
            .is_none()
        );
        assert!(e.observe(&session(), Event::Test, 201, 600).is_some());
    }
    #[test]
    fn done_for_today_no_agent_calls_and_none_makes_up_for_it_in_the_morning() {
        let mut e = engine();
        let ring = e.observe(&session(), Event::Test, 100, 600).unwrap();
        e.finish(&ring.id, "later", 110);
        e.silence.until(1000);
        assert!(!e.rules.quiet_at(600) && e.is_quiet(999, 600) && !e.is_quiet(1000, 600));
        for event in [
            Event::Test,
            Event::Done { words: "x".into() },
            Event::Approval { since: 10 },
            Event::Deployment { id: "d1".into(), ok: true },
            Event::Limit { used: 95.0, reset: 9000 },
        ] {
            assert!(e.observe(&session(), event, 500, 600).is_none());
        }
        assert!(e.tick(410, 600).is_empty(), "nor one that was put off");
        assert!(e.tick(1000, 600).is_empty());
        assert!(e.observe(&session(), Event::Approval { since: 10 }, 1001, 600).is_none(), "the same request");
        assert!(e.observe(&session(), Event::Approval { since: 1100 }, 1300, 600).is_some(), "a new one");
    }
    #[test]
    fn later_missed_and_persistence() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().join("calls.json"));
        let mut e = engine();
        let r = e.observe(&session(), Event::Test, 100, 600).unwrap();
        e.finish(&r.id, "later", 110);
        assert!(e.tick(409, 600).is_empty());
        assert_eq!(e.tick(410, 600).len(), 1);
        e.tick(470, 600);
        assert_eq!(e.history.last().unwrap().status, "missed");
        store.save(&e).unwrap();
        let loaded = Store::new(dir.path().join("calls.json"));
        let l = loaded.engine.lock().unwrap();
        assert_eq!(l.rules, e.rules);
        assert_eq!(l.history, e.history);
    }
    #[test]
    fn routing_without_external_delivery() {
        struct Fake(Mutex<usize>);
        impl PhonePush for Fake {
            fn ring(&self, _: &Ring) -> Result<(), String> {
                *self.0.lock().unwrap() += 1;
                Ok(())
            }
        }
        let phone = Fake(Mutex::new(0));
        for (destination, a, b) in [
            (Destination::Mac, 1, 0),
            (Destination::Phone, 0, 1),
            (Destination::Both, 1, 1),
        ] {
            let mut e = engine();
            e.rules.destination = destination;
            let r = e.observe(&session(), Event::Test, 100, 600).unwrap();
            let mac = std::cell::Cell::new(0);
            let before = *phone.0.lock().unwrap();
            route(&r, |_| mac.set(mac.get() + 1), &phone).unwrap();
            assert_eq!(mac.get(), a);
            assert_eq!(*phone.0.lock().unwrap() - before, b);
        }
    }
    #[test]
    fn actual_shell_hook_payloads_and_no_echo_false_positive() {
        let failed = serde_json::json!({"event":"PostToolUseFailure","payload":{"tool_name":"Bash","tool_use_id":"a","tool_input":{"command":"npm test"},"error":"Exit code 1\nprivate output","is_interrupt":false}});
        assert!(matches!(
            tool_event(&failed),
            Some(Event::TestResult { ok: false, .. })
        ));
        let good = serde_json::json!({"event":"PostToolUse","payload":{"tool_name":"Bash","tool_use_id":"b","tool_input":{"command":"pnpm run deploy"},"tool_response":{"stdout":"done","stderr":"","interrupted":false}}});
        assert!(matches!(
            tool_event(&good),
            Some(Event::Deployment { ok: true, .. })
        ));
        let fake = serde_json::json!({"event":"PostToolUse","payload":{"tool_name":"Bash","tool_use_id":"c","tool_input":{"command":"echo pnpm deploy"},"tool_response":{"exit_code":0}}});
        assert!(tool_event(&fake).is_none());
    }
    #[test]
    fn restart_does_not_repeat_an_acknowledged_event() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("calls.json");
        let store = Store::new(path.clone());
        let mut e = engine();
        let r = e
            .observe(&session(), Event::Approval { since: 1 }, 121, 600)
            .unwrap();
        e.finish(&r.id, "declined", 121);
        store.save(&e).unwrap();
        let store = Store::new(path);
        let mut e = store.engine.lock().unwrap();
        assert!(
            e.observe(&session(), Event::Approval { since: 1 }, 125, 600)
                .is_none()
        );
    }
    #[test]
    fn only_structured_tool_results_trigger() {
        let v = serde_json::json!({"event":"PostToolUse","payload":{"tool_name":"Bash","tool_use_id":"tool1","tool_input":{"command":"pnpm test"},"tool_response":{"exit_code":1}}});
        assert!(matches!(
            tool_event(&v),
            Some(Event::TestResult { ok: false, .. })
        ));
        assert!(tool_event(&serde_json::json!({"event":"PostToolUse","payload":{"tool_response":"deploy finished"}})).is_none());
    }
    #[test]
    fn five_hour_and_seven_day_limits_do_not_ping_pong_and_undelivered_is_distinct_from_missed() {
        let mut e = engine();
        // Reproduces two concurrent >=90% windows with distinct resets: each window rings once, never ping-ponging.
        let r1 = e
            .observe(&session(), Event::Limit { used: 92.0, reset: 2000 }, 100, 600)
            .unwrap();
        assert_eq!(r1.reason, Reason::Limit);
        assert!(e.mark_undelivered(&r1.id));
        assert_eq!(e.history.last().unwrap().status, "undelivered");

        let r2 = e
            .observe(&session(), Event::Limit { used: 95.0, reset: 9000 }, 200, 600)
            .unwrap();
        assert_eq!(r2.reason, Reason::Limit);
        e.tick(260, 600);
        assert_eq!(e.history.last().unwrap().status, "missed");

        // Neither window may fire again after both resets were seen.
        assert!(e.observe(&session(), Event::Limit { used: 92.0, reset: 2000 }, 300, 600).is_none());
        assert!(e.observe(&session(), Event::Limit { used: 95.0, reset: 9000 }, 300, 600).is_none());
    }
}
