//! Opt-in delivery: generic notices only, never prompts, paths or transcripts.
use chrono::{Local, Timelike};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EventKind {
    Approval,
    Finished,
    BotReply,
    Call,
}
impl EventKind {
    pub fn message(self) -> &'static str {
        match self {
            Self::Approval => "Agent czeka na zgodę. Otwórz Desk i sprawdź prośbę.",
            Self::Finished => "Agent zakończył pracę. Szczegóły są w Desku.",
            Self::BotReply => "Nowa odpowiedź bota. Szczegóły są w Desku.",
            Self::Call => "Agent prosi o rozmowę. Otwórz Desk.",
        }
    }
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Preferences {
    pub events: Vec<EventKind>,
    pub quiet: bool,
    pub quiet_start: u16,
    pub quiet_end: u16,
}
impl Preferences {
    pub fn allows(&self, event: EventKind, minute: u16) -> bool {
        if !self.events.contains(&event) {
            return false;
        }
        if !self.quiet || event == EventKind::Call {
            return true;
        }
        let (start, end) = (self.quiet_start, self.quiet_end);
        if start == end {
            return false;
        }
        !(if start < end {
            minute >= start && minute < end
        } else {
            minute >= start || minute < end
        })
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Device {
    paired_at: u64,
    enabled: bool,
    topic: String,
}
const MAIL_CHANNEL: &str = "mail";
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Channel {
    kind: String,
    enabled: bool,
    endpoint: String,
    token: String,
    /// Kept so older files that stored a Telegram chat id still load.
    target: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Pending {
    id: String,
    kind: EventKind,
    created: u64,
    targets: Vec<String>,
    attempts: u32,
    next_at: u64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct Storage {
    server: String,
    token: String,
    preferences: Preferences,
    devices: BTreeMap<String, Device>,
    channels: Vec<Channel>,
    pending: Vec<Pending>,
    seen: Vec<String>,
    last_delivery: Option<Delivery>,
}
impl Default for Storage {
    fn default() -> Self {
        Self {
            server: String::new(),
            token: String::new(),
            preferences: Preferences {
                quiet_start: 1320,
                quiet_end: 420,
                ..Default::default()
            },
            devices: BTreeMap::new(),
            channels: vec![],
            pending: vec![],
            seen: vec![],
            last_delivery: None,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub at: u64,
    pub accepted: u32,
    pub failed: u32,
    pub code: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelView {
    pub kind: String,
    pub enabled: bool,
    pub configured: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub server: String,
    pub has_token: bool,
    pub preferences: Preferences,
    pub devices: BTreeMap<String, bool>,
    pub channels: Vec<ChannelView>,
    pub last_delivery: Option<Delivery>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Subscription {
    pub server: String,
    pub topic: String,
    /// Self-hosted topics must permit reading by their unguessable name. The
    /// publisher token stays on desktop, never sent to any phone.
    pub mode: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsInput {
    pub server: String,
    pub token: Option<String>,
    pub preferences: Preferences,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelInput {
    pub kind: String,
    pub enabled: bool,
    pub endpoint: Option<String>,
    pub token: Option<String>,
    pub target: Option<String>,
}
pub struct PushStore {
    path: PathBuf,
    data: Mutex<Storage>,
    previous: Mutex<BTreeMap<String, String>>,
}
pub struct Outbound {
    pub url: String,
    pub token: String,
    pub body: serde_json::Value,
}
pub trait Sender {
    fn send(&self, request: &Outbound) -> Result<(), String>;
}
pub struct HttpSender;
impl Sender for HttpSender {
    fn send(&self, r: &Outbound) -> Result<(), String> {
        let agent = ureq::AgentBuilder::new()
            .timeout(std::time::Duration::from_secs(5))
            .redirects(0)
            .build();
        let mut req = agent.post(&r.url).set("Content-Type", "application/json");
        if !r.token.is_empty() {
            req = req.set("Authorization", &format!("Bearer {}", r.token));
        }
        match req.send_string(&r.body.to_string()) {
            Ok(res) if (200..300).contains(&res.status()) => Ok(()),
            Ok(res) => Err(format!("HTTP_{}", res.status())),
            Err(ureq::Error::Status(code, _)) => Err(format!("HTTP_{code}")),
            Err(_) => Err("NETWORK".into()),
        }
    }
}
fn https(raw: &str) -> Result<String, String> {
    let u = url::Url::parse(raw.trim()).map_err(|_| "Podaj poprawny adres HTTPS.")?;
    if u.scheme() != "https"
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
        || u.query().is_some()
    {
        return Err("Wymagany adres HTTPS bez hasła, parametrów i fragmentu.".into());
    }
    Ok(u.as_str().trim_end_matches('/').to_string())
}
fn safe_secret(raw: &str) -> Result<(), String> {
    if raw.len() > 4096 || raw.chars().any(|c| c.is_control()) {
        Err("Nieprawidłowy sekret.".into())
    } else {
        Ok(())
    }
}
fn persist(path: &Path, data: &Storage) -> Result<(), String> {
    if path.as_os_str().is_empty() {
        return Ok(());
    }
    let dir = path.parent().ok_or("Brak katalogu ustawień.")?;
    std::fs::create_dir_all(dir).map_err(|_| "Nie można zapisać ustawień.")?;
    let mut tmp =
        tempfile::NamedTempFile::new_in(dir).map_err(|_| "Nie można zapisać ustawień.")?;
    // NamedTempFile is private (0600 on Unix); replacement never follows a symlink.
    tmp.write_all(
        serde_json::to_string(data)
            .map_err(|_| "Nie można zapisać ustawień.")?
            .as_bytes(),
    )
    .map_err(|_| "Nie można zapisać ustawień.")?;
    tmp.as_file()
        .sync_all()
        .map_err(|_| "Nie można zapisać ustawień.")?;
    tmp.persist(path)
        .map_err(|_| "Nie można zapisać ustawień.")?;
    Ok(())
}
impl PushStore {
    pub fn new(path: PathBuf) -> Self {
        let data = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            path,
            data: Mutex::new(data),
            previous: Mutex::new(BTreeMap::new()),
        }
    }
    fn edit<T>(&self, f: impl FnOnce(&mut Storage) -> Result<T, String>) -> Result<T, String> {
        let mut d = self.data.lock().unwrap();
        let mut next = d.clone();
        let out = f(&mut next)?;
        if serde_json::to_vec(&*d).ok() != serde_json::to_vec(&next).ok() {
            persist(&self.path, &next)?;
            *d = next;
        }
        Ok(out)
    }
    pub fn view(&self) -> View {
        let d = self.data.lock().unwrap();
        View {
            server: d.server.clone(),
            has_token: !d.token.is_empty(),
            preferences: d.preferences.clone(),
            devices: d
                .devices
                .iter()
                .map(|(k, v)| (k.clone(), v.enabled))
                .collect(),
            channels: {
                let c = d.channels.iter().find(|c| c.kind == MAIL_CHANNEL);
                vec![ChannelView {
                    kind: MAIL_CHANNEL.into(),
                    enabled: c.is_some_and(|c| c.enabled),
                    configured: c.is_some_and(|c| !c.endpoint.is_empty()),
                }]
            },
            last_delivery: d.last_delivery.clone(),
        }
    }
    pub fn settings(&self, input: SettingsInput) -> Result<(), String> {
        let server = if input.server.trim().is_empty() {
            String::new()
        } else {
            https(&input.server)?
        };
        if input.preferences.quiet_start >= 1440
            || input.preferences.quiet_end >= 1440
            || input.preferences.events.len() > 4
        {
            return Err("Nieprawidłowe godziny ciszy lub zdarzenia.".into());
        }
        if let Some(t) = &input.token {
            safe_secret(t)?;
        }
        self.edit(|d| {
            if d.server != server {
                d.devices.clear();
                d.pending.clear();
                d.token.clear();
            }
            d.server = server;
            if let Some(t) = input.token {
                d.token = t;
            }
            d.preferences = input.preferences;
            Ok(())
        })
    }
    pub fn device(&self, node: &str, paired_at: u64, enabled: bool) -> Result<(), String> {
        self.edit(|d| {
            if enabled && d.server.is_empty() {
                return Err("Najpierw ustaw serwer ntfy.".into());
            }
            let fresh = || Device {
                paired_at,
                enabled: false,
                topic: format!(
                    "desk-{:032x}{:032x}",
                    rand::random::<u128>(),
                    rand::random::<u128>()
                ),
            };
            let device = d.devices.entry(node.into()).or_insert_with(fresh);
            if device.paired_at != paired_at {
                *device = fresh();
            }
            device.enabled = enabled;
            if !enabled {
                for p in &mut d.pending {
                    p.targets.retain(|t| t != node);
                }
            }
            Ok(())
        })
    }
    pub fn revoke(&self, node: &str) -> Result<(), String> {
        self.edit(|d| {
            d.devices.remove(node);
            for p in &mut d.pending {
                p.targets.retain(|t| t != node);
            }
            Ok(())
        })
    }
    pub fn subscription(&self, node: &str, paired_at: u64) -> Option<Subscription> {
        let d = self.data.lock().unwrap();
        let phone = d.devices.get(node)?;
        (phone.enabled && phone.paired_at == paired_at && !d.server.is_empty()).then(|| {
            Subscription {
                server: d.server.clone(),
                topic: phone.topic.clone(),
                mode: "ntfy".into(),
            }
        })
    }
    pub fn channel(&self, input: ChannelInput) -> Result<(), String> {
        if input.kind != MAIL_CHANNEL {
            return Err("Nieznany kanał.".into());
        }
        let endpoint = input.endpoint.map(|s| https(&s)).transpose()?;
        if let Some(t) = &input.token {
            safe_secret(t)?;
        }
        if let Some(t) = &input.target {
            safe_secret(t)?;
        }
        self.edit(|d| {
            let idx = match d.channels.iter().position(|c| c.kind == input.kind) {
                Some(i) => i,
                None => {
                    d.channels.push(Channel {
                        kind: input.kind.clone(),
                        ..Default::default()
                    });
                    d.channels.len() - 1
                }
            };
            let c = &mut d.channels[idx];
            if let Some(e) = endpoint {
                c.endpoint = e;
            }
            if let Some(t) = input.token {
                c.token = t;
            }
            if let Some(t) = input.target {
                c.target = t;
            }
            if input.enabled && c.endpoint.is_empty() {
                return Err("Najpierw ustaw adres kanału.".into());
            }
            c.enabled = input.enabled;
            if !c.enabled {
                for p in &mut d.pending {
                    p.targets.retain(|t| t != &format!("channel:{}", c.kind));
                }
            }
            Ok(())
        })
    }
    pub fn send(&self, id: &str, kind: EventKind, now: u64) -> Result<(), String> {
        self.edit(|d| {
            if d.seen.iter().any(|s| s == id) {
                return Ok(());
            }
            d.seen.push(id.into());
            if d.seen.len() > 2000 {
                d.seen.drain(..1000);
            }
            let mut targets: Vec<_> = d
                .devices
                .iter()
                .filter(|(_, v)| v.enabled)
                .map(|(k, _)| k.clone())
                .collect();
            if kind == EventKind::Approval {
                targets.extend(
                    d.channels
                        .iter()
                        .filter(|c| c.enabled && c.kind == MAIL_CHANNEL)
                        .map(|c| format!("channel:{}", c.kind)),
                );
            }
            if !targets.is_empty() && d.preferences.events.contains(&kind) {
                if d.pending.len() >= 512 {
                    d.pending.remove(0);
                }
                d.pending.push(Pending {
                    id: id.into(),
                    kind,
                    created: now,
                    targets,
                    attempts: 0,
                    next_at: now,
                });
            }
            Ok(())
        })
    }
    /// The file watcher feeds transitions immediately; polling is the fallback.
    /// Calling both is harmless because the state and event id are deduplicated.
    pub fn observe_session(&self, slug: &str, state: &str, ts: u64, now: u64) {
        let mut prev = self.previous.lock().unwrap();
        if state == "waiting" {
            let _ = self.send(&format!("waiting:{slug}:{ts}"), EventKind::Approval, now);
        }
        if prev.get(slug).is_some_and(|s| s == "working") && ["idle", "exited"].contains(&state) {
            let _ = self.send(
                &format!("finished:{slug}:{}", if ts == 0 { now } else { ts }),
                EventKind::Finished,
                now,
            );
        }
        prev.insert(slug.into(), state.into());
    }
    pub fn observe(
        &self,
        sessions: &[(String, String, u64)],
        permissions: &[(String, String, u64)],
        calls: &[(String, u64)],
        now: u64,
    ) {
        for (slug, state, ts) in sessions {
            self.observe_session(slug, state, *ts, now);
        }
        let current: HashSet<_> = sessions.iter().map(|s| s.0.as_str()).collect();
        self.previous
            .lock()
            .unwrap()
            .retain(|k, _| current.contains(k.as_str()));
        for (id, slug, ts) in permissions {
            // The state watcher already covers a waiting prompt in this session,
            // not unrelated approvals from another session.
            if !sessions
                .iter()
                .any(|(s, state, _)| s == slug && state == "waiting")
            {
                let _ = self.send(&format!("permission:{id}:{ts}"), EventKind::Approval, now);
            }
        }
        for (id, ts) in calls {
            let _ = self.send(&format!("call:{id}:{ts}"), EventKind::Call, now);
        }
    }
    pub fn dispatch(
        &self,
        paired: &[(String, u64, bool)],
        now: u64,
        minute: u16,
        sender: &dyn Sender,
    ) -> Result<Delivery, String> {
        let mut d = self.data.lock().unwrap();
        let mut next = d.clone();
        next.devices.retain(|id, v| {
            paired
                .iter()
                .any(|(node, at, _)| node == id && *at == v.paired_at)
        });
        let mut status = Delivery {
            at: now,
            accepted: 0,
            failed: 0,
            code: None,
        };
        let mut attempted = 0;
        for pending in &mut next.pending {
            if pending.next_at > now {
                continue;
            }
            if now.saturating_sub(pending.created) > 86400
                || !next.preferences.events.contains(&pending.kind)
            {
                pending.targets.clear();
                continue;
            }
            if !next.preferences.allows(pending.kind, minute) {
                continue;
            }
            let mut remain = vec![];
            for target in &pending.targets {
                if attempted >= 8 {
                    remain.push(target.clone());
                    continue;
                }
                let request = if let Some(kind) = target.strip_prefix("channel:") {
                    next.channels.iter().find(|c| c.kind == kind && c.kind == MAIL_CHANNEL && c.enabled).map(|c| Outbound {
                        url: c.endpoint.clone(),
                        token: c.token.clone(),
                        body: serde_json::json!({"text": pending.kind.message()}),
                    })
                } else {
                    next.devices.get(target).filter(|v|v.enabled).and_then(|v|{
                    let allowed=paired.iter().any(|(node,at,terminal)|node==target && *at==v.paired_at &&
                        (!matches!(pending.kind,EventKind::Approval|EventKind::Call)||*terminal));
                    (allowed && !next.server.is_empty()).then(||Outbound{url:next.server.clone(),token:next.token.clone(),
                        body:serde_json::json!({"topic":v.topic,"title":"Desk","message":pending.kind.message(),
                            "click":"desk://notifications","priority":3})})
                })
                };
                if let Some(request) = request {
                    attempted += 1;
                    match sender.send(&request) {
                        Ok(()) => status.accepted += 1,
                        Err(code) => {
                            status.failed += 1;
                            status.code = Some(code);
                            remain.push(target.clone());
                        }
                    }
                }
            }
            pending.targets = remain;
            pending.attempts = pending.attempts.saturating_add(1);
            pending.next_at = now
                + 30u64
                    .saturating_mul(1u64 << pending.attempts.min(5))
                    .min(900);
        }
        next.pending.retain(|p| !p.targets.is_empty());
        if attempted > 0 {
            next.last_delivery = Some(status.clone());
        }
        if serde_json::to_vec(&*d).ok() != serde_json::to_vec(&next).ok() {
            persist(&self.path, &next)?;
            *d = next;
        }
        Ok(status)
    }
    pub fn minute_now() -> u16 {
        let n = Local::now();
        (n.hour() * 60 + n.minute()) as u16
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    #[derive(Default)]
    struct Fake {
        messages: RefCell<Vec<serde_json::Value>>,
        fail: bool,
    }
    impl Sender for Fake {
        fn send(&self, r: &Outbound) -> Result<(), String> {
            self.messages.borrow_mut().push(r.body.clone());
            if self.fail {
                Err("HTTP_429".into())
            } else {
                Ok(())
            }
        }
    }
    fn store() -> PushStore {
        let s = PushStore::new(PathBuf::new());
        s.settings(SettingsInput {
            server: "https://notify.example.test".into(),
            token: Some("publisher".into()),
            preferences: Preferences {
                events: vec![
                    EventKind::Approval,
                    EventKind::Finished,
                    EventKind::BotReply,
                    EventKind::Call,
                ],
                quiet_start: 1320,
                quiet_end: 420,
                quiet: false,
            },
        })
        .unwrap();
        s
    }
    #[test]
    fn private_topics_per_pairing_and_no_tokens_in_view() {
        let s = store();
        s.device("a", 1, true).unwrap();
        s.device("b", 2, true).unwrap();
        let a = s.subscription("a", 1).unwrap();
        assert_ne!(a.topic, s.subscription("b", 2).unwrap().topic);
        assert!(s.subscription("a", 9).is_none());
        assert!(!serde_json::to_string(&s.view()).unwrap().contains(&a.topic));
        assert!(!serde_json::to_string(&a).unwrap().contains("publisher"));
        s.revoke("a").unwrap();
        assert!(s.subscription("a", 1).is_none());
    }
    #[test]
    fn no_consent_no_delivery_and_revocation_drops_queue() {
        let s = store();
        let sender = Fake::default();
        s.send("a", EventKind::Approval, 1).unwrap();
        assert_eq!(s.dispatch(&[], 2, 600, &sender).unwrap().accepted, 0);
        s.device("a", 1, true).unwrap();
        s.send("b", EventKind::Approval, 2).unwrap();
        assert_eq!(
            s.dispatch(&[("a".into(), 1, false)], 3, 600, &sender)
                .unwrap()
                .accepted,
            0
        );
        s.send("c", EventKind::Finished, 4).unwrap();
        s.revoke("a").unwrap();
        assert_eq!(s.dispatch(&[], 5, 600, &sender).unwrap().accepted, 0);
    }
    #[test]
    fn quiet_hours_edges_calls_and_filters() {
        let p = Preferences {
            events: vec![EventKind::Approval, EventKind::Call],
            quiet: true,
            quiet_start: 1320,
            quiet_end: 420,
        };
        assert!(p.allows(EventKind::Approval, 1319));
        assert!(!p.allows(EventKind::Approval, 1320));
        assert!(!p.allows(EventKind::Approval, 419));
        assert!(p.allows(EventKind::Approval, 420));
        assert!(p.allows(EventKind::Call, 0));
        assert!(!p.allows(EventKind::Finished, 600));
    }
    #[test]
    fn retry_dedup_and_generic_payload() {
        let s = store();
        s.device("a", 1, true).unwrap();
        for _ in 0..2 {
            s.send("/private/secret task", EventKind::BotReply, 1)
                .unwrap();
        }
        let failed = Fake {
            fail: true,
            ..Default::default()
        };
        assert_eq!(
            s.dispatch(&[("a".into(), 1, true)], 2, 600, &failed)
                .unwrap()
                .failed,
            1
        );
        assert_eq!(
            s.dispatch(&[("a".into(), 1, true)], 3, 600, &failed)
                .unwrap()
                .failed,
            0
        );
        let ok = Fake::default();
        assert_eq!(
            s.dispatch(&[("a".into(), 1, true)], 100, 600, &ok)
                .unwrap()
                .accepted,
            1
        );
        assert_eq!(
            s.dispatch(&[("a".into(), 1, true)], 101, 600, &ok)
                .unwrap()
                .accepted,
            0
        );
        let body = ok.messages.borrow()[0].to_string();
        assert!(!body.contains("private"));
        assert!(!body.contains("secret"));
        assert!(!body.contains("actions"));
    }
    #[test]
    fn old_pairing_and_new_endpoint_need_new_consent() {
        let s = store();
        s.device("a", 1, true).unwrap();
        s.send("a", EventKind::Finished, 1).unwrap();
        assert_eq!(
            s.dispatch(&[("a".into(), 2, true)], 2, 600, &Fake::default())
                .unwrap()
                .accepted,
            0
        );
        s.device("a", 2, true).unwrap();
        s.settings(SettingsInput {
            server: "https://other.example.test".into(),
            token: None,
            preferences: Preferences::default(),
        })
        .unwrap();
        assert!(s.subscription("a", 2).is_none());
        assert!(!s.view().has_token);
    }
    #[test]
    fn private_persistence_and_validation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("push.json");
        let s = PushStore::new(path.clone());
        s.settings(SettingsInput {
            server: "https://notify.example.test".into(),
            token: Some("private".into()),
            preferences: Preferences::default(),
        })
        .unwrap();
        s.device("a", 1, true).unwrap();
        let topic = s.subscription("a", 1).unwrap().topic;
        let reload = PushStore::new(path.clone());
        assert_eq!(topic, reload.subscription("a", 1).unwrap().topic);
        assert!(reload
            .settings(SettingsInput {
                server: "http://example.test".into(),
                token: None,
                preferences: Preferences::default()
            })
            .is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }
    #[test]
    fn completion_is_transition_not_initial_snapshot() {
        let s = store();
        s.device("a", 1, true).unwrap();
        let sender = Fake::default();
        let paired = vec![("a".into(), 1, true)];
        s.observe(&[("s".into(), "idle".into(), 1)], &[], &[], 1);
        assert_eq!(s.dispatch(&paired, 1, 600, &sender).unwrap().accepted, 0);
        s.observe(&[("s".into(), "working".into(), 2)], &[], &[], 2);
        s.observe(&[("s".into(), "idle".into(), 3)], &[], &[], 3);
        s.observe(&[("s".into(), "idle".into(), 3)], &[], &[], 3);
        assert_eq!(s.dispatch(&paired, 3, 600, &sender).unwrap().accepted, 1);
    }
    #[test]
    fn channels_are_opt_in_redacted_and_respect_event_filter() {
        let s = store();
        let sender = Fake::default();
        assert!(s
            .channel(ChannelInput {
                kind: "slack".into(),
                enabled: true,
                endpoint: None,
                token: None,
                target: None
            })
            .is_err());
        assert!(s
            .channel(ChannelInput {
                kind: "telegram".into(),
                enabled: true,
                endpoint: Some("https://api.telegram.example.test/bot".into()),
                token: None,
                target: Some("1".into()),
            })
            .is_err());
        s.channel(ChannelInput {
            kind: "mail".into(),
            enabled: true,
            endpoint: Some("https://hooks.example.test/private-path".into()),
            token: None,
            target: None,
        })
        .unwrap();
        assert!(!serde_json::to_string(&s.view())
            .unwrap()
            .contains("private-path"));
        s.send("a", EventKind::Approval, 1).unwrap();
        assert_eq!(s.dispatch(&[], 2, 600, &sender).unwrap().accepted, 1);
        assert_eq!(
            sender.messages.borrow()[0],
            serde_json::json!({"text":EventKind::Approval.message()})
        );
        s.send("b", EventKind::BotReply, 3).unwrap();
        assert_eq!(s.dispatch(&[], 4, 600, &sender).unwrap().accepted, 0);
        s.channel(ChannelInput {
            kind: "mail".into(),
            enabled: false,
            endpoint: None,
            token: None,
            target: None,
        })
        .unwrap();
        s.send("c", EventKind::Approval, 5).unwrap();
        assert_eq!(s.dispatch(&[], 6, 600, &sender).unwrap().accepted, 0);
    }
    #[test]
    fn another_waiting_session_does_not_hide_a_permission() {
        let s = store();
        s.device("a", 1, true).unwrap();
        s.observe(
            &[("first".into(), "waiting".into(), 1)],
            &[("second-request".into(), "second".into(), 2)],
            &[],
            2,
        );
        assert_eq!(
            s.dispatch(&[("a".into(), 1, true)], 2, 600, &Fake::default())
                .unwrap()
                .accepted,
            2
        );
    }
    #[test]
    fn watcher_captures_a_quick_run_once_before_poll() {
        let s = store();
        s.device("a", 1, true).unwrap();
        s.observe_session("s", "working", 1, 1);
        s.observe_session("s", "idle", 2, 2);
        s.observe(&[("s".into(), "idle".into(), 2)], &[], &[], 3);
        let paired = [("a".into(), 1, true)];
        assert_eq!(
            s.dispatch(&paired, 3, 600, &Fake::default())
                .unwrap()
                .accepted,
            1
        );
        assert_eq!(
            s.dispatch(&paired, 4, 600, &Fake::default())
                .unwrap()
                .accepted,
            0
        );
    }
    #[test]
    fn retry_expires_and_disabling_event_cancels_pending() {
        let s = store();
        s.device("a", 1, true).unwrap();
        let paired = vec![("a".into(), 1, true)];
        s.send("a", EventKind::Finished, 1).unwrap();
        let failed = Fake {
            fail: true,
            ..Default::default()
        };
        assert_eq!(s.dispatch(&paired, 2, 600, &failed).unwrap().failed, 1);
        assert_eq!(s.dispatch(&paired, 90000, 600, &failed).unwrap().failed, 0);
        s.send("b", EventKind::Finished, 90001).unwrap();
        s.settings(SettingsInput {
            server: s.view().server,
            token: None,
            preferences: Preferences::default(),
        })
        .unwrap();
        assert_eq!(s.dispatch(&paired, 90002, 600, &failed).unwrap().failed, 0);
    }
    #[test]
    fn stored_slack_telegram_and_unknown_keys_still_load() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("push.json");
        std::fs::write(
            &path,
            r#"{
              "server":"https://notify.example.test",
              "token":"publisher",
              "legacySlackWebhook":"https://hooks.example.test/old",
              "preferences":{"events":["approval"],"quiet":false,"quietStart":1320,"quietEnd":420},
              "devices":{},
              "channels":[
                {"kind":"slack","enabled":true,"endpoint":"https://hooks.example.test/slack","token":"","target":""},
                {"kind":"telegram","enabled":true,"endpoint":"https://api.telegram.example.test/bot","token":"","target":"99"},
                {"kind":"mail","enabled":true,"endpoint":"https://mail.example.test/gate","token":"","target":""}
              ],
              "pending":[],
              "seen":[],
              "last_delivery":null
            }"#,
        )
        .unwrap();
        let s = PushStore::new(path);
        assert_eq!(s.view().server, "https://notify.example.test");
        assert!(s.view().has_token);
        assert_eq!(s.view().channels.len(), 1);
        assert_eq!(s.view().channels[0].kind, "mail");
        assert!(s.view().channels[0].enabled);
        let sender = Fake::default();
        s.send("legacy", EventKind::Approval, 1).unwrap();
        assert_eq!(s.dispatch(&[], 2, 600, &sender).unwrap().accepted, 1);
        assert_eq!(sender.messages.borrow().len(), 1);
        assert_eq!(
            sender.messages.borrow()[0],
            serde_json::json!({"text": EventKind::Approval.message()})
        );
    }
}
