//! Notifications for phones: generic notices only, never prompts, paths or transcripts.
//! An iPhone that gave Desk its Apple token gets them from Apple: with a key added in Desk straight
//! from this computer (`apns.rs`), without one through the shared server (`push_server.rs`).
//! An Android phone asks for them itself over its connection with Desk and confirms each one
//! (`PushStore::notices`). A phone with neither can use an ntfy server that the owner set.
use crate::apns::{Alert, AlertError};
use crate::evening::Silence;
use crate::owner_events::What;
use chrono::{Local, Timelike};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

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
    /// The same text as `message`, in English. The phone says it the same way (`ntfy.ts`).
    pub fn english(self) -> &'static str {
        match self {
            Self::Approval => "An agent waits for approval. Open Desk and check the request.",
            Self::Finished => "An agent has finished. The details are in Desk.",
            Self::BotReply => "A new reply from a bot. The details are in Desk.",
            Self::Call => "An agent asks for a call. Open Desk.",
        }
    }
    /// What the notification server calls it.
    fn name(self) -> &'static str {
        match self {
            Self::Approval => "approval",
            Self::Finished => "finished",
            Self::BotReply => "botReply",
            Self::Call => "call",
        }
    }
    pub fn group(self) -> &'static str {
        match self {
            Self::Approval => "desk-approval",
            Self::Finished => "desk-finished",
            Self::BotReply => "desk-bot-reply",
            Self::Call => "desk-call",
        }
    }
    /// How long a notice is worth delivering. A call nobody answers stops ringing.
    fn lives(self) -> u64 {
        if self == Self::Call { 60 } else { 86400 }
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
    #[serde(default)]
    apple: Option<AppleToken>,
    /// Set by a phone that asks for its notices itself: does it allow showing them?
    #[serde(default)]
    direct: Option<bool>,
}
/// The address of the Desk app on one iPhone, given by Apple to the app and by the app to Desk.
#[derive(Clone, Serialize, Deserialize)]
struct AppleToken {
    token: String,
    #[serde(default)]
    sandbox: bool,
    /// Apple said that it no longer works. The app brings a new one when it opens.
    #[serde(default)]
    gone: bool,
    #[serde(default)]
    english: bool,
    /// The right to send through the shared server, given by the phone.
    #[serde(default)]
    key: Option<String>,
}
impl Device {
    fn fresh(paired_at: u64, enabled: bool) -> Self {
        Self { paired_at, enabled, topic: new_topic(), apple: None, direct: None }
    }
    fn apple(&self) -> Option<&AppleToken> {
        self.apple.as_ref().filter(|a| !a.gone)
    }
    /// The phone comes for its notices itself, Desk has nowhere to send them.
    fn comes(&self) -> bool {
        self.apple.is_none() && self.direct.is_some()
    }
    /// An iPhone never falls back to ntfy: its owner did not choose that server for it.
    fn reachable(&self, server: &str) -> bool {
        if self.apple.is_some() { self.apple().is_some() } else { self.direct.unwrap_or(!server.is_empty()) }
    }
}
fn new_topic() -> String {
    format!("desk-{:032x}{:032x}", rand::random::<u128>(), rand::random::<u128>())
}
fn new_notice() -> String {
    format!("{:032x}", rand::random::<u128>())
}
/// Most notices given to a phone at once.
const NOTICE_BATCH: usize = 16;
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
/// What "Done for today" (`evening.rs`) tells by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Note {
    /// The silence is over: how much has come meanwhile.
    Morning,
    /// All work has stopped.
    Halted,
    /// The computer is about to fall asleep.
    Battery,
}
impl Note {
    /// Said also while it is silent, whatever the owner has chosen to hear of.
    pub fn is_alarm(self) -> bool {
        self != Self::Morning
    }
    /// None: there is nothing to say.
    pub fn words(self, english: bool, open: Open) -> Option<String> {
        Some(match (self, english) {
            (Self::Halted, false) => "Cała praca w Desku stanęła. Otwórz Desk i sprawdź, co czeka.".into(),
            (Self::Halted, true) => "All work in Desk has stopped. Open Desk and see what waits.".into(),
            (Self::Battery, false) => "Mac zaraz zaśnie: bateria ma najwyżej 20%. Podłącz zasilanie, bo praca stanie.".into(),
            (Self::Battery, true) => "The Mac is about to fall asleep: the battery is at 20% or less. Plug it in, or the work will stop.".into(),
            (Self::Morning, _) => {
                let (waiting, finished) = if english { ("Things waiting for you", "Finished work") } else { ("Sprawy, które czekają na Ciebie", "Skończone prace") };
                let counts: Vec<_> = [(waiting, open.waiting), (finished, open.finished)].into_iter().filter(|(_, n)| *n > 0).map(|(what, n)| format!("{what}: {n}.")).collect();
                if counts.is_empty() {
                    return None;
                }
                format!("{} {}", counts.join(" "), if english { "Open Desk." } else { "Otwórz Desk." })
            }
        })
    }
}
/// Generic summary of a missed call for the phone lock screen (who + general reason, never result text).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissedCall {
    /// Caller shown over encrypted iroh (Android / inbox), e.g. agent or bot name.
    pub caller: String,
    /// Fixed generic caller label safe for Apple APNs (e.g. "Claude", "Bot").
    pub generic_caller: String,
    pub pl: String,
    pub en: String,
}

impl MissedCall {
    fn text(&self, english: bool, generic: bool) -> String {
        let who = if generic { &self.generic_caller } else { &self.caller };
        if english {
            format!("Missed call: {who} — {}", self.en)
        } else {
            format!("Nieodebrane połączenie: {who} — {}", self.pl)
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Pending {
    id: String,
    /// What a phone knows this notice by. `id` names the session, so it stays here.
    #[serde(default = "new_notice")]
    notice: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reply: Option<String>,
    kind: EventKind,
    /// More exact than `kind`. An older or a newer Desk that does not know it goes by `kind` alone.
    #[serde(default, deserialize_with = "known_what")]
    what: Option<What>,
    #[serde(default, deserialize_with = "known_note", skip_serializing_if = "Option::is_none")]
    note: Option<Note>,
    /// Set for a missed-call follow-up notice (24 h TTL, who + general reason, no result text).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    missed_call: Option<MissedCall>,
    /// The conversation, for a phone that comes for its notices: it may have it open.
    #[serde(default)]
    chat: String,
    created: u64,
    targets: Vec<String>,
    attempts: u32,
    next_at: u64,
}
impl Pending {
    fn what(&self) -> What {
        self.what.unwrap_or(self.kind.into())
    }
    fn is_alarm(&self) -> bool {
        self.note.is_some_and(Note::is_alarm)
    }
    /// A note has only counts, or nothing of any session.
    fn may(&self, may: May) -> bool {
        if self.missed_call.is_some() {
            return may.calls;
        }
        self.note.is_some() || may.hear(self.what())
    }
    /// An alarm must not be taken away with the notices of its group, nor replaced by them.
    fn group(&self) -> &'static str {
        if self.is_alarm() {
            "desk-alarm"
        } else if self.missed_call.is_some() {
            "desk-missed-call"
        } else {
            self.what().group()
        }
    }
    fn words(&self, english: bool, open: Open) -> Option<String> {
        if let Some(m) = &self.missed_call {
            return Some(m.text(english, false));
        }
        self.note.map_or_else(|| Some(words(self.what(), english, open)), |n| n.words(english, open))
    }
    /// Neither the choice of the owner nor an hour of the night is against it now.
    fn is_allowed(&self, preferences: &Preferences, silent: bool, minute: u16) -> bool {
        if self.missed_call.is_some() {
            return !silent && (preferences.allows(self.kind, minute) || preferences.allows(EventKind::Call, minute));
        }
        self.is_alarm() || (!silent && preferences.allows(self.kind, minute))
    }
}
/// One unknown word must not cost the whole file, with the phones in it.
fn known_what<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<What>, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(from)?).ok())
}
fn known_note<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<Note>, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(from)?).ok())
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
impl Storage {
    /// False when it is already on the list of what was told.
    fn remember(&mut self, id: &str) -> bool {
        if self.seen.iter().any(|s| s == id) {
            return false;
        }
        self.seen.push(id.into());
        if self.seen.len() > 2000 {
            self.seen.drain(..1000);
        }
        true
    }
    /// Keeps what Apple said about these tokens. One given anew in the meantime is another matter.
    fn learn(&mut self, told: &[AppleToken]) {
        for apple in self.devices.values_mut().filter_map(|v| v.apple.as_mut()) {
            if let Some(t) = told.iter().rfind(|t| t.token == apple.token) {
                (apple.sandbox, apple.gone) = (t.sandbox, t.gone);
            }
        }
    }
}
impl Default for Storage {
    fn default() -> Self {
        Self {
            server: String::new(),
            token: String::new(),
            // On from the start: a paired phone needs no more than this to be told.
            preferences: Preferences {
                events: vec![EventKind::Approval, EventKind::Finished, EventKind::BotReply],
                quiet: false,
                quiet_start: 1320,
                quiet_end: 420,
            },
            devices: BTreeMap::new(),
            channels: vec![],
            pending: vec![],
            seen: vec![],
            last_delivery: None,
        }
    }
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub at: u64,
    pub accepted: u32,
    /// How many of the accepted ones the phone itself said it has shown.
    #[serde(default)]
    pub confirmed: u32,
    pub failed: u32,
    pub code: Option<String>,
}
impl Delivery {
    fn count(&mut self, sent: &Sent) {
        match sent {
            Sent::Accepted => self.accepted += 1,
            Sent::Dropped(code) | Sent::Later(code) => {
                self.failed += 1;
                self.code = Some(code.clone());
            }
        }
    }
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
    /// Phones that Desk can reach through Apple. The tokens stay here.
    pub apple: Vec<String>,
    /// Phones that come for their notices themselves, and whether each allows showing them.
    pub direct: BTreeMap<String, bool>,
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
/// One notice for a phone that came for it: a generic text, nothing about the session.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Notice {
    pub id: String,
    pub kind: &'static str,
    pub text: String,
    /// Never shown: the app knows by it that this conversation is on its screen already.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub chat: String,
}
/// What a phone may hear about besides finished work and bots, after its rights in Desk.
#[derive(Clone, Copy, Debug)]
pub struct May {
    pub approvals: bool,
    pub calls: bool,
}
impl May {
    fn hear(self, what: What) -> bool {
        match what {
            What::Approval | What::Question => self.approvals,
            What::Call => self.calls,
            What::Mockup | What::Finished | What::Failed | What::BotReply | What::Summary | What::Short => true,
        }
    }
}
impl From<crate::phone::Rights> for May {
    fn from(r: crate::phone::Rights) -> Self {
        Self { approvals: r.approvals, calls: r.sessions }
    }
}
/// A phone's question for its notices.
pub struct Ask<'a> {
    pub node: &'a str,
    pub paired_at: u64,
    pub may: May,
    /// Notifications are allowed on the phone.
    pub allowed: bool,
    pub english: bool,
    /// Notices it has shown since the last question.
    pub ack: &'a [String],
    /// Newer Android apps report `true` when posting incoming calls on the dedicated ring channel.
    pub ring_cap: bool,
    /// Newer Android apps report `true` when system settings (e.g. DND or muted channel) silenced the ring.
    pub ring_blocked: bool,
}
/// How far a call ring got toward actually ringing on a phone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallReach {
    /// Older app polled `PendingCalls` or acked `Notices` without ring confirmation; Desk cannot prove it rang.
    OldApp,
    /// External push relay (APNs / ntfy) accepted the alert, but the phone has not confirmed ringing.
    SentUnconfirmed,
    /// Phone received the ring, but system settings (e.g. Do Not Disturb or muted call channel) silenced it.
    Blocked,
    /// Phone explicitly confirmed that it started ringing (or answered / declined).
    Confirmed,
}
impl CallReach {
    fn rank(self) -> u8 {
        match self {
            Self::OldApp => 1,
            Self::SentUnconfirmed => 2,
            Self::Blocked => 3,
            Self::Confirmed => 4,
        }
    }
}
/// What is known of such a phone while Desk runs.
#[derive(Default)]
struct Comer {
    seen: u64,
    /// The newest question; an older one still waiting belongs to a lost connection.
    turn: u64,
    /// Test notices on their way, and whether the phone has shown them. Each press has its own.
    tests: BTreeMap<String, bool>,
    /// The counts it was given last, with an answer.
    open: Open,
}
pub struct PushStore {
    path: PathBuf,
    data: Mutex<Storage>,
    /// Never locked together with `data`.
    comers: Mutex<HashMap<String, Comer>>,
    /// Rung when there may be something new for a waiting phone or a waiting test.
    bell: Condvar,
    /// How much waits for the owner and how much has finished that they have seen nowhere yet.
    open: Mutex<Open>,
    /// "Done for today": only its alarms go out.
    silence: Silence,
    /// Delivery / ring-confirmation state per call id.
    reached_calls: Mutex<HashMap<String, CallReach>>,
    /// Paired exclusively with `reached_calls` for `wait_call_reach`.
    call_bell: Condvar,
}
/// Of the list in `inbox.rs`. A phone takes away the notice of a group with nothing in it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Open {
    pub waiting: u32,
    pub finished: u32,
}
pub struct Outbound {
    pub url: String,
    pub token: String,
    pub body: serde_json::Value,
}
pub trait Sender {
    fn send(&self, request: &Outbound) -> Result<(), String>;
    /// Returns the Apple server that took it, see `apns::send_alert`.
    fn apple(&self, alert: &Alert) -> Result<bool, AlertError>;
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
    fn apple(&self, alert: &Alert) -> Result<bool, AlertError> {
        match crate::apns::send_alert(&crate::env::support_dir(), alert) {
            Err(AlertError::NoKey) => crate::push_server::send(crate::push_server::address(), alert),
            sent => sent,
        }
    }
}
/// What became of one notice for one phone.
enum Sent {
    Accepted,
    /// Another try would end the same way.
    Dropped(String),
    Later(String),
}
/// The lock screen has at most two notices, one for each group: with more in a group it says how many.
fn words(what: What, english: bool, open: Open) -> String {
    let many = if what == What::Call { 0 } else if what.waits() { open.waiting } else { open.finished };
    match (many > 1, what.waits(), english) {
        (true, true, false) => format!("Sprawy, które czekają na Ciebie: {many}. Otwórz Desk."),
        (true, false, false) => format!("Skończone prace: {many}. Szczegóły są w Desku."),
        (true, true, true) => format!("Things waiting for you: {many}. Open Desk."),
        (true, false, true) => format!("Finished work: {many}. The details are in Desk."),
        (false, _, false) => what.message().into(),
        (false, _, true) => what.english().into(),
    }
}
/// `event` is None for the test notice.
fn to_phone(device: &mut Device, server: &str, token: &str, event: Option<&Pending>, open: Open, now: u64, sender: &dyn Sender) -> Sent {
    let kind = event.map_or(EventKind::Finished, |e| e.kind);
    if let Some(apple) = &mut device.apple {
        let text = match (event, apple.english) {
            (Some(e), english) if e.missed_call.is_some() => e.missed_call.as_ref().unwrap().text(english, true),
            (Some(e), english) => e.words(english, open).unwrap_or_else(|| e.what().message().into()),
            (None, false) => "Próbne powiadomienie z Deska.".into(),
            (None, true) => "A test notification from Desk.".into(),
        };
        let alert = Alert {
            token: apple.token.clone(),
            sandbox: apple.sandbox,
            text,
            // The shared server knows only these and writes the text of the category itself.
            kind: event.map_or("test", |e| e.kind.name()),
            english: apple.english,
            key: apple.key.clone(),
            reply: event.and_then(|e| e.reply.clone()),
            group: event.map_or("desk-test", Pending::group),
            expires_at: now + kind.lives(),
        };
        return match sender.apple(&alert) {
            Ok(sandbox) => {
                apple.sandbox = sandbox;
                Sent::Accepted
            }
            // Kept, these would all arrive at once on the day the key is added.
            Err(AlertError::NoKey) => Sent::Dropped("APPLE_KEY".into()),
            Err(AlertError::Refused(code)) => Sent::Dropped(code.into()),
            Err(AlertError::Gone) => {
                apple.gone = true;
                Sent::Dropped("APPLE_GONE".into())
            }
            Err(AlertError::Failed(code)) => Sent::Later(code),
        };
    }
    // The phone knows ntfy notices by their exact text: that of the category, and the test is one of them.
    let request = Outbound {
        url: server.into(),
        token: token.into(),
        body: serde_json::json!({"topic": device.topic, "title": "Desk", "message": kind.message(),
            "click": "desk://notifications", "priority": 3}),
    };
    match sender.send(&request) {
        Ok(()) => Sent::Accepted,
        Err(code) => Sent::Later(code),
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
            comers: Mutex::new(HashMap::new()),
            bell: Condvar::new(),
            open: Mutex::default(),
            silence: Silence::default(),
            reached_calls: Mutex::new(HashMap::new()),
            call_bell: Condvar::new(),
        }
    }
    /// Ensures `EventKind::Call` is enabled in push preferences (used when the owner enables or triggers phone calls).
    pub fn enable_calls(&self) -> Result<(), String> {
        self.edit(|d| {
            if !d.preferences.events.contains(&EventKind::Call) {
                d.preferences.events.push(EventKind::Call);
            }
            Ok(())
        })
    }
    pub fn mark_call_reach(&self, call_id: &str, reach: CallReach) {
        if call_id.is_empty() {
            return;
        }
        let changed = {
            let mut map = self.reached_calls.lock().unwrap();
            if map.len() >= 256 {
                map.clear();
            }
            let upgrade = map.get(call_id).is_none_or(|cur| reach.rank() > cur.rank());
            if upgrade {
                map.insert(call_id.to_string(), reach);
            }
            upgrade
        };
        if changed {
            self.call_bell.notify_all();
        }
    }
    pub fn call_reach(&self, call_id: &str) -> Option<CallReach> {
        self.reached_calls.lock().unwrap().get(call_id).copied()
    }
    /// Waits up to `wait` for a phone to confirm ringing (`Confirmed` or `Blocked`).
    /// If only an unconfirmed signal (`OldApp` or `SentUnconfirmed`) arrives, waits up to `grace`
    /// for a newer app to upgrade it to `Confirmed` / `Blocked` before returning that state.
    pub fn wait_call_reach(&self, call_id: &str, wait: Duration, grace: Duration) -> Option<CallReach> {
        let start = Instant::now();
        let mut first_soft: Option<Instant> = None;
        let mut map = self.reached_calls.lock().unwrap();
        loop {
            let cur = map.get(call_id).copied();
            if matches!(cur, Some(CallReach::Confirmed | CallReach::Blocked)) {
                return cur;
            }
            let total_left = wait.saturating_sub(start.elapsed());
            if total_left.is_zero() {
                return cur;
            }
            let step = if cur.is_some() {
                let since = *first_soft.get_or_insert_with(Instant::now);
                let grace_left = grace.saturating_sub(since.elapsed());
                if grace_left.is_zero() {
                    return cur;
                }
                total_left.min(grace_left)
            } else {
                total_left
            };
            map = self.call_bell.wait_timeout(map, step).unwrap().0;
        }
    }
    pub fn was_call_reached(&self, call_id: &str) -> bool {
        matches!(
            self.call_reach(call_id),
            Some(CallReach::OldApp | CallReach::SentUnconfirmed | CallReach::Confirmed)
        )
    }
    pub fn heeding(self, silence: Silence) -> Self {
        Self { silence, ..self }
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
            apple: d.devices.iter().filter(|(_, v)| v.apple().is_some()).map(|(k, _)| k.clone()).collect(),
            direct: d.devices.iter().filter(|(_, v)| v.comes()).map(|(k, v)| (k.clone(), v.direct == Some(true))).collect(),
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
                // A phone reached another way has nothing to do with this server.
                d.devices.retain(|_, v| v.apple.is_some() || v.direct.is_some());
                for v in d.devices.values_mut() {
                    v.topic = new_topic();
                }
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
            let known = d.devices.get(node).is_some_and(|v| v.paired_at == paired_at && (v.apple.is_some() || v.direct.is_some()));
            if enabled && !known && d.server.is_empty() {
                return Err("Otwórz Desk na telefonie, żeby włączyć powiadomienia.".into());
            }
            let fresh = || Device::fresh(paired_at, false);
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
    /// The phone gives (or takes back) its Apple token. A phone seen for the first time gets
    /// notifications at once; one that was switched off in Desk stays off.
    pub fn apple_token(&self, node: &str, paired_at: u64, token: Option<&str>, english: bool, key: Option<&str>) -> Result<(), String> {
        let token = token.map(|t| t.trim().to_ascii_lowercase());
        if token.as_deref().is_some_and(|t| !crate::apns::is_device_token(t)) {
            return Err("Nieprawidłowy token telefonu.".into());
        }
        // Small letters only, as the server wants it.
        if key.is_some_and(|k| k.len() != 64 || !k.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))) {
            return Err("Nieprawidłowy klucz powiadomień.".into());
        }
        self.edit(|d| {
            let Some(token) = token else {
                if let Some(device) = d.devices.get_mut(node).filter(|v| v.apple.is_some()) {
                    device.apple = None;
                    device.topic = new_topic();
                    let reachable = device.reachable(&d.server);
                    for p in d.pending.iter_mut().filter(|_| !reachable) {
                        p.targets.retain(|t| t != node);
                    }
                }
                return Ok(());
            };
            // The same iPhone paired again under a new id would be told twice.
            for (id, device) in &mut d.devices {
                if id != node && device.apple.as_ref().is_some_and(|a| a.token == token) {
                    device.apple = None;
                    device.enabled = false;
                }
            }
            let fresh = || Device::fresh(paired_at, true);
            let device = d.devices.entry(node.into()).or_insert_with(fresh);
            if device.paired_at > paired_at {
                return Err("Ten telefon sparowano w międzyczasie ponownie.".into());
            }
            if device.paired_at != paired_at {
                *device = fresh();
            }
            let sandbox = device.apple.as_ref().is_some_and(|a| a.token == token && a.sandbox);
            device.apple = Some(AppleToken { token, sandbox, gone: false, english, key: key.map(str::to_string) });
            Ok(())
        })
    }
    pub fn revoke(&self, node: &str) -> Result<(), String> {
        self.comers.lock().unwrap().remove(node);
        self.bell.notify_all();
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
        (phone.enabled && phone.paired_at == paired_at && phone.apple.is_none() && phone.direct.is_none() && !d.server.is_empty()).then(|| {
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
    /// Answers a phone that comes for its notices: at once when there are any, else after `wait`.
    /// A notice stays in the queue until the phone says that it has shown it.
    pub fn notices(&self, ask: &Ask, now: u64, wait: Duration, alive: &dyn Fn() -> bool) -> Result<Vec<Notice>, String> {
        self.edit(|d| {
            let fresh = || Device::fresh(ask.paired_at, true);
            let device = d.devices.entry(ask.node.into()).or_insert_with(fresh);
            if device.paired_at > ask.paired_at {
                return Err("the phone was paired again in the meantime".into());
            }
            if device.paired_at != ask.paired_at {
                *device = fresh();
            }
            device.direct = Some(ask.allowed);
            let mut shown = 0;
            let mut reached = vec![];
            for p in &mut d.pending {
                let had = p.targets.len();
                let done = ask.ack.contains(&p.notice);
                p.targets.retain(|t| t != ask.node || (ask.allowed && !done));
                if done && p.targets.len() < had {
                    shown += 1;
                    if p.kind == EventKind::Call && let Some(cid) = Self::call_id_from_pending(&p.id) {
                        reached.push(cid.to_string());
                    }
                }
            }
            let reach = if ask.ring_blocked {
                CallReach::Blocked
            } else if ask.ring_cap {
                CallReach::Confirmed
            } else {
                CallReach::OldApp
            };
            for cid in reached {
                self.mark_call_reach(&cid, reach);
            }
            d.pending.retain(|p| !p.targets.is_empty());
            if shown > 0 {
                d.last_delivery = Some(Delivery { at: now, accepted: shown, confirmed: shown, ..Default::default() });
            }
            Ok(())
        })?;
        let turn = {
            let mut comers = self.comers.lock().unwrap();
            let comer = comers.entry(ask.node.into()).or_default();
            comer.seen = now;
            comer.turn += 1;
            for (id, shown) in &mut comer.tests {
                *shown |= ask.ack.contains(id);
            }
            comer.turn
        };
        self.bell.notify_all();
        if !ask.allowed {
            return Ok(vec![]);
        }
        let start = Instant::now();
        loop {
            let mut found = self.waiting_for(ask, now + start.elapsed().as_secs(), Self::minute_now());
            let mut comers = self.comers.lock().unwrap();
            let Some(comer) = comers.get_mut(ask.node).filter(|c| c.turn == turn && alive()) else {
                return Ok(vec![]);
            };
            let text = if ask.english { "A test notification from Desk." } else { "Próbne powiadomienie z Deska." };
            found.extend(comer.tests.iter().filter(|(_, shown)| !**shown).map(|(id, _)| Notice { id: id.clone(), kind: "test", text: text.into(), chat: String::new() }));
            let left = wait.saturating_sub(start.elapsed());
            // The last one of a group was read on the computer: the phone takes its notice away now.
            let open = self.counts();
            let gone = (comer.open.waiting > 0 && open.waiting == 0) || (comer.open.finished > 0 && open.finished == 0);
            if !found.is_empty() || left.is_zero() || gone {
                comer.open = open;
                return Ok(found);
            }
            // In short steps: the bell may ring between the two locks, and `alive` rings none.
            drop(self.bell.wait_timeout(comers, left.min(Duration::from_secs(1))).unwrap());
        }
    }
    fn waiting_for(&self, ask: &Ask, now: u64, minute: u16) -> Vec<Notice> {
        let open = self.counts();
        let d = self.data.lock().unwrap();
        if !d.devices.get(ask.node).is_some_and(|v| v.enabled && v.comes()) {
            return vec![];
        }
        d.pending
            .iter()
            .filter(|p| p.targets.iter().any(|t| t == ask.node))
            .filter(|p| p.may(ask.may))
            .filter(|p| now.saturating_sub(p.created) <= p.kind.lives() && p.is_allowed(&d.preferences, self.silence.is_on(now), minute))
            .filter_map(|p| Some(Notice {
                id: p.notice.clone(),
                kind: p.group(),
                text: p.words(ask.english, open)?,
                chat: p.chat.clone(),
            }))
            .take(NOTICE_BATCH)
            .collect()
    }
    pub fn send(&self, id: &str, what: impl Into<What>, now: u64) -> Result<bool, String> {
        self.tell(id, what.into(), "", now)
    }
    /// Queues one event for the phones. False when this very event was told before.
    pub fn tell(&self, id: &str, what: What, chat: &str, now: u64) -> Result<bool, String> {
        self.queue(id, what, chat, now)
    }
    /// Writes an event down as told, also for after a restart. False when it was told before.
    pub fn told(&self, id: &str) -> Result<bool, String> {
        self.edit(|d| Ok(d.remember(id)))
    }
    /// Was it told before, in this run of Desk or an earlier one?
    pub fn knows(&self, id: &str) -> bool {
        self.data.lock().unwrap().seen.iter().any(|s| s == id)
    }
    fn queue(&self, id: &str, what: What, chat: &str, now: u64) -> Result<bool, String> {
        if !self.told(id)? {
            return Ok(false);
        }
        self.ring(id, what, chat, now, None)?;
        Ok(true)
    }
    pub fn counts(&self) -> Open {
        *self.open.lock().unwrap()
    }
    pub fn open(&self, waiting: u32, finished: u32) {
        let now = Open { waiting, finished };
        if std::mem::replace(&mut *self.open.lock().unwrap(), now) != now {
            self.bell.notify_all();
        }
    }
    /// Wakes waiting Android `notices` long-polls (for example, when a ringing call ends).
    pub fn wake(&self) {
        self.bell.notify_all();
    }
    /// The owner has seen these conversations somewhere: no phone needs to hear of them any more.
    pub fn withdraw(&self, chats: &[String]) {
        let _ = self.edit(|d| {
            d.pending.retain(|p| p.chat.is_empty() || p.kind == EventKind::Call || !chats.contains(&p.chat));
            Ok(())
        });
    }
    /// A silence begins: what is still on its way is in the list of the owner.
    pub fn quiet_begins(&self) {
        let _ = self.edit(|d| {
            d.pending.clear();
            Ok(())
        });
    }
    /// It is over, and so are its alarms that have not arrived.
    pub fn quiet_ends(&self) {
        let _ = self.edit(|d| {
            d.pending.retain(|p| p.note.is_none());
            Ok(())
        });
    }
    /// An alarm goes out always; the counts in the morning only when the owner wants to hear of one of them.
    /// `but`: a phone that knows it already.
    pub fn note(&self, id: &str, note: Note, but: Option<&str>, now: u64) -> Result<(), String> {
        let (open, events) = (self.counts(), self.data.lock().unwrap().preferences.events.clone());
        let what = if note.is_alarm() {
            What::Approval
        } else {
            let kinds = [(What::Question, open.waiting), (What::Finished, open.finished), (What::BotReply, open.finished)];
            match kinds.into_iter().find(|(what, n)| *n > 0 && events.contains(&what.category())) {
                Some((what, _)) => what,
                None => return Ok(()),
            }
        };
        self.add(id, what, Some(note), "", but, now, None)
    }
    /// The words of "Done for today" that still wait for a phone.
    #[cfg(test)]
    pub fn notes(&self) -> Vec<Note> {
        self.data.lock().unwrap().pending.iter().filter_map(|p| p.note).collect()
    }
    /// Queues an event that `told` has written down. During "Done for today" it only stays in the list of the owner.
    pub fn ring(&self, id: &str, what: What, chat: &str, now: u64, reply: Option<String>) -> Result<(), String> {
        self.add(id, what, None, chat, None, now, reply)
    }
    /// Queues a persistent (24 h) missed-call notification (who + general reason, no result text).
    pub fn missed_call(&self, id: &str, kind: EventKind, chat: &str, info: MissedCall, now: u64) -> Result<bool, String> {
        if !self.told(id)? {
            return Ok(false);
        }
        let what = What::from(kind);
        self.edit(|d| {
            if self.silence.is_on(now) {
                return Ok(());
            }
            let targets: Vec<_> = d
                .devices
                .iter()
                .filter(|(_, v)| v.enabled && v.reachable(&d.server))
                .map(|(k, _)| k.clone())
                .collect();
            let wants = d.preferences.events.contains(&kind) || d.preferences.events.contains(&EventKind::Call);
            if !targets.is_empty() && wants {
                if d.pending.len() >= 512 {
                    d.pending.remove(0);
                }
                d.pending.push(Pending {
                    id: id.into(),
                    notice: new_notice(),
                    reply: None,
                    kind,
                    what: Some(what),
                    note: None,
                    missed_call: Some(info.clone()),
                    chat: chat.into(),
                    created: now,
                    targets,
                    attempts: 0,
                    next_at: now,
                });
            }
            Ok(())
        })?;
        self.bell.notify_all();
        Ok(true)
    }
    fn add(&self, id: &str, what: What, note: Option<Note>, chat: &str, but: Option<&str>, now: u64, reply: Option<String>) -> Result<(), String> {
        let kind = what.category();
        self.edit(|d| {
            let alarm = note.is_some_and(Note::is_alarm);
            if self.silence.is_on(now) && !alarm {
                return Ok(());
            }
            let mut targets: Vec<_> = d
                .devices
                .iter()
                .filter(|(k, v)| v.enabled && v.reachable(&d.server) && Some(k.as_str()) != but)
                .map(|(k, _)| k.clone())
                .collect();
            if matches!(what, What::Approval | What::Question) {
                targets.extend(
                    d.channels
                        .iter()
                        .filter(|c| c.enabled && c.kind == MAIL_CHANNEL)
                        .map(|c| format!("channel:{}", c.kind)),
                );
            }
            if !targets.is_empty() && (alarm || d.preferences.events.contains(&kind)) {
                if d.pending.len() >= 512 {
                    d.pending.remove(0);
                }
                d.pending.push(Pending {
                    id: id.into(),
                    notice: new_notice(),
                    reply,
                    kind,
                    what: Some(what),
                    note,
                    missed_call: None,
                    chat: chat.into(),
                    created: now,
                    targets,
                    attempts: 0,
                    next_at: now,
                });
            }
            Ok(())
        })?;
        self.bell.notify_all();
        Ok(())
    }
    fn call_id_from_pending(id: &str) -> Option<&str> {
    id.strip_prefix("call:")?.rsplit_once(':').map(|(cid, _)| cid).filter(|cid| !cid.is_empty())
}

/// Calls that ring now. Everything else comes from `owner_events.rs`.
    pub fn observe(&self, calls: &[(String, u64)], now: u64) {
        for (id, ts) in calls {
            let _ = self.send(&format!("call:{id}:{ts}"), EventKind::Call, now);
        }
    }
    pub fn dispatch(
        &self,
        paired: &[(String, u64, May)],
        now: u64,
        minute: u16,
        sender: &dyn Sender,
    ) -> Result<Delivery, String> {
        // Sent from a copy: a phone that comes for its notices must not wait for a silent server.
        let mut next = self.data.lock().unwrap().clone();
        let open = self.counts();
        // A phone paired after `paired` was read is not in it yet.
        let known = |id: &String, v: &Device| v.paired_at >= now || paired.iter().any(|(node, at, _)| node == id && *at == v.paired_at);
        next.devices.retain(|id, v| known(id, v));
        let mut told = vec![];
        let mut status = Delivery {
            at: now,
            ..Default::default()
        };
        let mut attempted = 0;
        for pending in &mut next.pending {
            if pending.next_at > now {
                continue;
            }
            if now.saturating_sub(pending.created) > pending.kind.lives()
                || !(pending.is_alarm()
                    || next.preferences.events.contains(&pending.kind)
                    || (pending.missed_call.is_some() && next.preferences.events.contains(&EventKind::Call)))
                || pending.words(false, open).is_none()
            {
                pending.targets.clear();
                continue;
            }
            if !pending.is_allowed(&next.preferences, self.silence.is_on(now), minute) {
                continue;
            }
            let mut remain = vec![];
            for target in &pending.targets {
                if attempted >= 8 {
                    remain.push(target.clone());
                    continue;
                }
                let sent = if let Some(kind) = target.strip_prefix("channel:") {
                    let Some(c) = next.channels.iter().find(|c| c.kind == kind && c.kind == MAIL_CHANNEL && c.enabled) else {
                        continue;
                    };
                    let request = Outbound {
                        url: c.endpoint.clone(),
                        token: c.token.clone(),
                        body: serde_json::json!({"text": pending.note.and_then(|n| n.words(false, open)).unwrap_or_else(|| pending.what().message().into())}),
                    };
                    match sender.send(&request) {
                        Ok(()) => Sent::Accepted,
                        Err(code) => Sent::Later(code),
                    }
                } else {
                    let allowed = paired.iter().any(|(node, _, may)| node == target && pending.may(*may));
                    let Some(device) = next.devices.get_mut(target).filter(|v| allowed && v.enabled && v.reachable(&next.server)) else {
                        continue;
                    };
                    if device.comes() {
                        remain.push(target.clone());
                        continue;
                    }
                    let sent = to_phone(device, &next.server, &next.token, Some(pending), open, now, sender);
                    if matches!(sent, Sent::Accepted) && pending.kind == EventKind::Call
                        && let Some(cid) = Self::call_id_from_pending(&pending.id)
                    {
                        self.mark_call_reach(cid, CallReach::SentUnconfirmed);
                    }
                    told.extend(device.apple.clone());
                    sent
                };
                attempted += 1;
                status.count(&sent);
                if let Sent::Later(code) = sent {
                    remain.push(target.clone());
                    if code == "APPLE_NETWORK" || code == "RELAY_DOWN" {
                        attempted = 8; // The rest would only wait for the same timeout.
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
        // Only what was learned is written: notices may have come and been confirmed in the meantime.
        self.edit(|d| {
            d.devices.retain(|id, v| known(id, v));
            for p in &mut d.pending {
                let Some(sent) = next.pending.iter().find(|s| s.id == p.id) else { continue };
                p.targets.retain(|t| sent.targets.contains(t));
                (p.attempts, p.next_at) = (sent.attempts, sent.next_at);
            }
            d.pending.retain(|p| !p.targets.is_empty());
            d.learn(&told);
            if attempted > 0 {
                d.last_delivery = Some(status.clone());
            }
            Ok(status)
        })
    }
    /// Sends the test notice now, past the queue, the chosen events and the quiet hours.
    /// A phone that comes for its notices has `wait` to say that it has shown it.
    /// `old`: Android phones whose app does not come yet, so nothing can reach them.
    pub fn test(&self, paired: &[(String, u64, May)], old: u32, now: u64, wait: Duration, sender: &dyn Sender) -> Result<Delivery, String> {
        let mut status = Delivery { at: now, ..Default::default() };
        // From a copy, as in `dispatch`.
        let (server, token, phones) = {
            let d = self.data.lock().unwrap();
            let phones = paired.iter().filter_map(|(node, at, _)| Some((node, d.devices.get(node).filter(|v| v.enabled && v.paired_at == *at)?.clone())));
            (d.server.clone(), d.token.clone(), phones.collect::<Vec<_>>())
        };
        let (comers, others): (Vec<_>, Vec<_>) = phones.into_iter().partition(|(_, v)| v.comes());
        let mut asked = vec![];
        {
            let mut known = self.comers.lock().unwrap();
            for (node, device) in comers {
                if device.direct != Some(true) {
                    status.count(&Sent::Dropped("PHONE_OFF".into()));
                    continue;
                }
                let id = new_notice();
                known.entry(node.clone()).or_default().tests.insert(id.clone(), false);
                asked.push((node.clone(), id));
            }
        }
        self.bell.notify_all();
        for _ in 0..old {
            status.count(&Sent::Dropped("PHONE_OLD_APP".into()));
        }
        let mut told = vec![];
        for (_, mut device) in others {
            if device.apple.as_ref().is_some_and(|a| a.gone) {
                status.count(&Sent::Dropped("APPLE_GONE".into()));
            } else if device.reachable(&server) {
                status.count(&to_phone(&mut device, &server, &token, None, Open::default(), now, sender));
                told.extend(device.apple);
            }
        }
        let start = Instant::now();
        let mut comers = self.comers.lock().unwrap();
        loop {
            let open = |(node, id): &(String, String)| comers.get(node).is_some_and(|c| c.tests.get(id) == Some(&false));
            let left = wait.saturating_sub(start.elapsed());
            if left.is_zero() || !asked.iter().any(open) {
                break;
            }
            comers = self.bell.wait_timeout(comers, left).unwrap().0;
        }
        for (node, id) in asked {
            // Taken away also when it failed: shown an hour later it would only surprise.
            let (shown, seen) = comers.get_mut(&node).map_or((None, 0), |c| (c.tests.remove(&id), c.seen));
            if shown == Some(true) {
                status.count(&Sent::Accepted);
                status.confirmed += 1;
            } else {
                // A connected phone hears the bell and asks again; one that did not is not there.
                status.count(&Sent::Dropped(if seen < now { "PHONE_AWAY" } else { "PHONE_SILENT" }.into()));
            }
        }
        drop(comers);
        if status.accepted + status.failed == 0 {
            status.code = Some("NO_PHONE".into());
        }
        self.edit(|d| {
            d.learn(&told);
            d.last_delivery = Some(status.clone());
            Ok(status)
        })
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
        alerts: RefCell<Vec<Alert>>,
        apple: Option<AlertError>,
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
        fn apple(&self, alert: &Alert) -> Result<bool, AlertError> {
            self.alerts.borrow_mut().push(alert.clone());
            self.apple.clone().map_or(Ok(true), Err)
        }
    }
    const ALL: May = May { approvals: true, calls: true };
    const NONE: May = May { approvals: false, calls: false };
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
    fn what_was_read_on_the_computer_leaves_the_phone() {
        let s = PushStore::new(PathBuf::new());
        let ask = |ack: &[String], wait| {
            let ask = Ask { node: "a", paired_at: 1, may: ALL, allowed: true, english: false, ack, ring_cap: true, ring_blocked: false };
            s.notices(&ask, 10, Duration::from_secs(wait), &|| true).unwrap()
        };
        assert!(ask(&[], 0).is_empty());
        s.open(1, 0);
        s.tell("1", What::Approval, "chat", 10).unwrap();
        let got = ask(&[], 0);
        assert_eq!((got.len(), got[0].text.as_str()), (1, What::Approval.message()));
        s.open(3, 2);
        assert_eq!(ask(&[], 0)[0].text, "Sprawy, które czekają na Ciebie: 3. Otwórz Desk.");
        assert_eq!(words(What::Finished, true, s.counts()), "Finished work: 2. The details are in Desk.");
        assert_eq!(words(What::Call, false, s.counts()), What::Call.message());
        // Seen on the computer before the phone has asked: nothing to show, and the question ends at once.
        s.withdraw(&["chat".into()]);
        s.open(0, 2);
        let start = Instant::now();
        assert!(ask(&[], 20).is_empty());
        assert!(start.elapsed() < Duration::from_secs(5), "the phone hears at once that the group is empty");
        assert_eq!(s.tell("1", What::Approval, "chat", 11), Ok(false), "and it does not come back");
    }

    #[test]
    fn an_iphone_is_told_through_apple_with_no_setup_beyond_pairing() {
        let s = PushStore::new(PathBuf::new());
        let paired = [("i".to_string(), 1, ALL)];
        assert!(s.device("i", 1, true).is_err(), "nothing to reach it with yet");
        s.apple_token("i", 1, Some(&"AB".repeat(32)), true, None).unwrap();
        assert_eq!((s.view().devices["i"], s.view().apple), (true, vec!["i".to_string()]));
        assert!(!serde_json::to_string(&s.view()).unwrap().contains("abab"));
        assert!(s.subscription("i", 1).is_none());
        s.send("/private/task", EventKind::Approval, 10).unwrap();
        s.send("call", EventKind::Call, 10).unwrap();
        let sender = Fake::default();
        assert_eq!(s.dispatch(&paired, 11, 600, &sender).unwrap().accepted, 1, "calls are off until chosen");
        assert!(sender.messages.borrow().is_empty(), "never through ntfy");
        let alert = sender.alerts.borrow()[0].clone();
        assert_eq!(alert, Alert {
            token: "ab".repeat(32), sandbox: false, group: "desk-approval", expires_at: 11 + 86400,
            kind: "approval", english: true, key: None, reply: None,
            text: "An agent waits for approval. Open Desk and check the request.".into(),
        });
        // The server that took it is remembered, also when the phone gives the same token again.
        s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        s.send("b", EventKind::Finished, 12).unwrap();
        s.dispatch(&paired, 13, 600, &sender).unwrap();
        assert!(sender.alerts.borrow()[1].sandbox);
        assert_eq!(sender.alerts.borrow()[1].text, EventKind::Finished.message());
        assert!(s.apple_token("i", 1, Some("https://evil.example/x"), false, None).is_err());
    }
    #[test]
    fn switching_an_iphone_off_holds_on_both_sides() {
        let s = PushStore::new(PathBuf::new());
        let (paired, token, sender) = ([("i".to_string(), 1, ALL)], "ab".repeat(32), Fake::default());
        s.apple_token("i", 1, Some(&token), false, None).unwrap();
        s.device("i", 1, false).unwrap();
        // The app gives its token at every start; that must not switch it back on.
        s.apple_token("i", 1, Some(&token), false, None).unwrap();
        s.send("a", EventKind::Finished, 1).unwrap();
        assert_eq!(s.dispatch(&paired, 2, 600, &sender).unwrap().accepted, 0);
        s.device("i", 1, true).unwrap();
        s.send("b", EventKind::Finished, 3).unwrap();
        s.apple_token("i", 1, None, false, None).unwrap();
        s.send("c", EventKind::Finished, 3).unwrap();
        assert_eq!(s.dispatch(&paired, 4, 600, &sender).unwrap().accepted, 0);
        assert!(sender.alerts.borrow().is_empty());
        // Paired again: the old consent is gone, the phone gives its token and is told.
        s.apple_token("i", 9, Some(&token), false, None).unwrap();
        s.apple_token("again", 10, Some(&token), false, None).unwrap();
        assert_eq!(s.view().apple, ["again"], "one iPhone is told once");
    }
    #[test]
    fn apple_answers_decide_what_waits() {
        let paired = [("i".to_string(), 1, ALL)];
        let store = || {
            let s = PushStore::new(PathBuf::new());
            s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
            s.send("a", EventKind::Finished, 1).unwrap();
            s
        };
        for (error, code, later) in [
            (AlertError::NoKey, "APPLE_KEY", 0),
            (AlertError::Gone, "APPLE_GONE", 0),
            (AlertError::Refused("RELAY_PHONE"), "RELAY_PHONE", 0),
            (AlertError::Failed("APPLE_503".into()), "APPLE_503", 1),
        ] {
            let (s, down) = (store(), Fake { apple: Some(error.clone()), ..Default::default() });
            let status = s.dispatch(&paired, 2, 600, &down).unwrap();
            assert_eq!((status.failed, status.code.as_deref()), (1, Some(code)));
            assert_eq!(s.view().apple.is_empty(), error == AlertError::Gone);
            assert_eq!(s.dispatch(&paired, 200, 600, &Fake::default()).unwrap().accepted, later);
        }
        // A new token from the app brings a lost phone back.
        let s = store();
        s.dispatch(&paired, 2, 600, &Fake { apple: Some(AlertError::Gone), ..Default::default() }).unwrap();
        assert_eq!(s.test(&paired, 0, 2, Duration::ZERO, &Fake::default()).unwrap().code.as_deref(), Some("APPLE_GONE"));
        s.apple_token("i", 1, Some(&"cd".repeat(32)), false, None).unwrap();
        s.send("b", EventKind::Finished, 3).unwrap();
        assert_eq!(s.dispatch(&paired, 4, 600, &Fake::default()).unwrap().accepted, 1);
    }
    #[test]
    fn a_late_call_is_not_announced() {
        let s = store();
        s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        s.send("ring", EventKind::Call, 100).unwrap();
        assert_eq!(s.dispatch(&[("i".into(), 1, ALL)], 161, 600, &Fake::default()).unwrap().accepted, 0);
    }
    #[test]
    fn the_test_goes_out_whatever_is_chosen_and_says_when_there_is_no_phone() {
        let s = PushStore::new(PathBuf::new());
        let sender = Fake::default();
        assert_eq!(s.test(&[], 0, 1, Duration::ZERO, &sender).unwrap().code.as_deref(), Some("NO_PHONE"));
        s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        s.settings(SettingsInput { server: String::new(), token: None, preferences: Preferences::default() }).unwrap();
        assert_eq!(s.test(&[("i".into(), 1, NONE)], 0, 1, Duration::ZERO, &sender).unwrap().accepted, 1);
        assert_eq!(sender.alerts.borrow()[0].text, "Próbne powiadomienie z Deska.");
    }
    fn ask<'a>(allowed: bool, ack: &'a [String]) -> Ask<'a> {
        Ask { node: "a", paired_at: 1, may: ALL, allowed, english: false, ack, ring_cap: true, ring_blocked: false }
    }
    fn take(s: &PushStore, ask: &Ask, now: u64) -> Vec<Notice> {
        s.notices(ask, now, Duration::ZERO, &|| true).unwrap()
    }
    #[test]
    fn an_android_phone_comes_for_its_notices_and_confirms_them() {
        let s = PushStore::new(PathBuf::new());
        let paired = [("a".to_string(), 1, ALL)];
        s.send("before", EventKind::Finished, 1).unwrap();
        assert!(take(&s, &ask(true, &[]), 2).is_empty(), "nothing from before it came");
        assert_eq!((s.view().devices["a"], s.view().direct["a"]), (true, true));
        s.send("finished:/private/task", EventKind::Finished, 3).unwrap();
        let sender = Fake::default();
        assert_eq!(s.dispatch(&paired, 4, 600, &sender).unwrap(), Delivery { at: 4, ..Default::default() });
        let got = take(&s, &ask(true, &[]), 5);
        assert_eq!((got.len(), got[0].text.as_str()), (1, EventKind::Finished.message()));
        assert!(!serde_json::to_string(&got).unwrap().contains("private"));
        assert_eq!(take(&s, &ask(true, &[]), 6), got, "an answer that got lost comes again");
        assert!(take(&s, &ask(true, &[got[0].id.clone()]), 7).is_empty());
        assert_eq!(s.view().last_delivery.unwrap().confirmed, 1);
        assert!(s.data.lock().unwrap().pending.is_empty());
        s.send("ask", EventKind::Approval, 8).unwrap();
        assert!(take(&s, &Ask { may: May { approvals: false, calls: true }, ..ask(true, &[]) }, 9).is_empty(), "no right to approvals");
        assert_eq!(take(&s, &Ask { may: May { approvals: true, calls: false }, ..ask(true, &[]) }, 9).len(), 1, "approvals without sessions");
        s.device("a", 1, false).unwrap();
        s.send("off", EventKind::Finished, 10).unwrap();
        assert!(take(&s, &ask(true, &[]), 11).is_empty(), "switched off in Desk");
        assert!(!s.view().devices["a"], "coming again does not switch it on");
    }
    #[test]
    fn a_waiting_phone_hears_at_once_and_an_older_question_ends() {
        let s = PushStore::new(PathBuf::new());
        take(&s, &ask(true, &[]), 1);
        std::thread::scope(|t| {
            let wait = || s.notices(&ask(true, &[]), 1, Duration::from_secs(20), &|| true).unwrap();
            let lost = t.spawn(wait);
            std::thread::sleep(Duration::from_millis(100));
            let start = Instant::now();
            let waits = t.spawn(wait);
            assert!(lost.join().unwrap().is_empty());
            s.send("x", EventKind::Finished, 1).unwrap();
            assert_eq!(waits.join().unwrap().len(), 1);
            assert!(start.elapsed() < Duration::from_secs(5));
        });
        s.revoke("a").unwrap();
        assert!(s.view().direct.is_empty());
    }
    #[test]
    fn the_test_says_what_became_of_it_on_an_android_phone() {
        let s = PushStore::new(PathBuf::new());
        let paired = [("a".to_string(), 1, ALL)];
        let sender = Fake::default();
        let code = |old, now| s.test(&paired, old, now, Duration::from_millis(50), &sender).unwrap().code;
        assert_eq!(code(1, 1).as_deref(), Some("PHONE_OLD_APP"));
        take(&s, &ask(false, &[]), 1);
        assert_eq!(code(0, 2).as_deref(), Some("PHONE_OFF"));
        take(&s, &ask(true, &[]), 3);
        assert_eq!(code(0, 3).as_deref(), Some("PHONE_SILENT"));
        assert_eq!(code(0, 4).as_deref(), Some("PHONE_AWAY"), "it has not come since the button was pressed");
        assert!(take(&s, &ask(true, &[]), 401).is_empty(), "a test that failed does not come later");
        // Pressed again before the first one ended: nobody has shown anything.
        std::thread::scope(|t| {
            let press = || s.test(&paired, 0, 402, Duration::from_millis(300), &Fake::default()).unwrap().confirmed;
            let (first, second) = (t.spawn(press), t.spawn(press));
            assert_eq!((first.join().unwrap(), second.join().unwrap()), (0, 0));
        });
        std::thread::scope(|t| {
            t.spawn(|| {
                let got = s.notices(&ask(true, &[]), 401, Duration::from_secs(10), &|| true).unwrap();
                assert_eq!(got[0].kind, "test");
                take(&s, &ask(true, &[got[0].id.clone()]), 401);
            });
            let done = s.test(&paired, 0, 401, Duration::from_secs(10), &sender).unwrap();
            assert_eq!((done.accepted, done.confirmed, done.code), (1, 1, None));
        });
        assert!(sender.messages.borrow().is_empty());
    }
    /// A server that answers only after an Android phone has been served, or gives up after 3 s.
    struct Slow {
        asked: std::sync::mpsc::Sender<()>,
        served: std::sync::mpsc::Receiver<()>,
        waited: RefCell<Vec<bool>>,
    }
    impl Sender for Slow {
        fn send(&self, _: &Outbound) -> Result<(), String> {
            self.asked.send(()).unwrap();
            self.waited.borrow_mut().push(self.served.recv_timeout(Duration::from_secs(3)).is_ok());
            Ok(())
        }
        fn apple(&self, _: &Alert) -> Result<bool, AlertError> {
            self.send(&Outbound { url: String::new(), token: String::new(), body: serde_json::Value::Null }).unwrap();
            Ok(true)
        }
    }
    #[test]
    fn a_slow_server_does_not_hold_up_an_android_phone() {
        let s = store();
        let paired = [("n".to_string(), 1, ALL), ("a".to_string(), 1, ALL), ("i".to_string(), 1, ALL)];
        s.device("n", 1, true).unwrap();
        s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        take(&s, &ask(true, &[]), 1);
        s.send("x", EventKind::Finished, 2).unwrap();
        let ((asked, asks), (serve, served)) = (std::sync::mpsc::channel(), std::sync::mpsc::channel());
        let slow = Slow { asked, served, waited: RefCell::default() };
        std::thread::scope(|t| {
            let store = &s;
            t.spawn(move || {
                // Its notice, the confirmation, and one that comes while the server is still silent.
                asks.recv_timeout(Duration::from_secs(5)).unwrap();
                let got = take(store, &ask(true, &[]), 3);
                assert!(take(store, &ask(true, &[got[0].id.clone()]), 3).is_empty());
                store.send("y", EventKind::Finished, 3).unwrap();
                serve.send(()).unwrap();
                asks.recv_timeout(Duration::from_secs(5)).unwrap();
                assert_eq!(take(store, &ask(true, &[]), 4).len(), 1);
                serve.send(()).unwrap();
                asks.recv_timeout(Duration::from_secs(5)).unwrap();
                take(store, &ask(true, &[]), 5);
                serve.send(()).unwrap();
            });
            assert_eq!(s.dispatch(&paired, 3, 600, &slow).unwrap().accepted, 2);
            assert_eq!(slow.waited.borrow()[..], [true, true], "the queue was locked while a server was silent");
            // The confirmation given in the meantime counts, and so does the new notice.
            let left: Vec<_> = s.data.lock().unwrap().pending.iter().map(|p| (p.id.clone(), p.targets.clone())).collect();
            assert_eq!(left, [("y".to_string(), vec!["a".to_string(), "i".into(), "n".into()])]);
            assert!(s.data.lock().unwrap().devices["i"].apple.as_ref().unwrap().sandbox);
            s.test(&paired[2..], 0, 5, Duration::ZERO, &slow).unwrap();
            assert_eq!(slow.waited.borrow().last(), Some(&true), "the test locked the queue");
        });
    }
    #[test]
    fn a_new_ntfy_server_does_not_touch_the_iphone() {
        let s = store();
        s.device("a", 1, true).unwrap();
        s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        s.settings(SettingsInput { server: "https://other.example.test".into(), token: None, preferences: Preferences::default() }).unwrap();
        assert_eq!(s.view().devices, BTreeMap::from([("i".to_string(), true)]));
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
            s.dispatch(&[("a".into(), 1, NONE)], 3, 600, &sender)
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
    /// An iPhone, an Android phone that comes for its notices, and one with ntfy.
    fn three_phones(silence: &Silence) -> (PushStore, [(String, u64, May); 3]) {
        let s = store().heeding(silence.clone());
        s.device("n", 1, true).unwrap();
        s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        take(&s, &ask(true, &[]), 1);
        (s, [("n".to_string(), 1, NONE), ("a".to_string(), 1, NONE), ("i".to_string(), 1, NONE)])
    }
    const EVERY: [What; 9] = [
        What::Approval, What::Question, What::Mockup, What::Finished, What::Failed, What::BotReply, What::Summary, What::Short, What::Call,
    ];
    #[test]
    fn done_for_today_no_phone_hears_of_anything_and_the_morning_brings_one_notice() {
        let silence = Silence::default();
        let (s, paired) = three_phones(&silence);
        s.ring("before", What::Finished, "x", 5, None).unwrap();
        silence.until(100);
        s.quiet_begins();
        for what in EVERY {
            assert_eq!(s.tell(&format!("{what:?}"), what, "x", 10), Ok(true));
        }
        s.open(2, 5);
        let sender = Fake::default();
        assert_eq!(s.dispatch(&paired, 11, 600, &sender).unwrap().accepted, 0);
        assert!(take(&s, &ask(true, &[]), 11).is_empty());
        // The end of the silence, by the clock or by the owner.
        s.quiet_ends();
        s.note("morning", Note::Morning, None, 100).unwrap();
        assert_eq!(s.dispatch(&paired, 100, 600, &sender).unwrap().accepted, 2);
        let text = "Sprawy, które czekają na Ciebie: 2. Skończone prace: 5. Otwórz Desk.";
        let alerts = sender.alerts.borrow().clone();
        assert_eq!(alerts.iter().map(|a| (a.text.as_str(), a.kind, a.group)).collect::<Vec<_>>(), [(text, "approval", "desk-approval")]);
        assert_eq!(sender.messages.borrow().len(), 1);
        let got = take(&s, &ask(true, &[]), 101);
        assert_eq!(got.iter().map(|n| n.text.as_str()).collect::<Vec<_>>(), [text]);
        assert_eq!(s.tell("Approval", What::Approval, "x", 102), Ok(false), "told once, although silently");
        s.tell("new", What::Finished, "x", 103).unwrap();
        assert_eq!(s.dispatch(&paired, 103, 600, &sender).unwrap().accepted, 2, "from now on as always");
    }
    #[test]
    fn done_for_today_an_alarm_reaches_every_phone_whatever_is_chosen() {
        let silence = Silence::default();
        let (s, paired) = three_phones(&silence);
        let nothing = Preferences { events: vec![], quiet: true, quiet_start: 0, quiet_end: 0 };
        s.settings(SettingsInput { server: s.view().server, token: None, preferences: nothing }).unwrap();
        silence.until(100);
        s.note("halted", Note::Halted, None, 10).unwrap();
        s.open(0, 0);
        let sender = Fake::default();
        assert_eq!(s.dispatch(&paired, 11, 180, &sender).unwrap().accepted, 2);
        assert_eq!(sender.alerts.borrow()[0].text, "Cała praca w Desku stanęła. Otwórz Desk i sprawdź, co czeka.");
        let got = take(&s, &Ask { may: NONE, english: true, ..ask(true, &[]) }, 11);
        assert_eq!((got[0].kind, got[0].text.as_str()), ("desk-alarm", "All work in Desk has stopped. Open Desk and see what waits."));
        // One that has not arrived by the morning is old news.
        s.quiet_ends();
        assert!(take(&s, &ask(true, &[]), 101).is_empty());
        s.note("morning", Note::Morning, None, 101).unwrap();
        assert!(s.data.lock().unwrap().pending.is_empty(), "nothing has come, or the owner wants to hear of none of it");
    }
    #[test]
    fn the_morning_says_only_what_there_is_and_keeps_the_quiet_hours_of_the_phones() {
        let open = |waiting, finished| Open { waiting, finished };
        assert_eq!(Note::Morning.words(false, open(0, 3)).unwrap(), "Skończone prace: 3. Otwórz Desk.");
        assert_eq!(Note::Morning.words(true, open(1, 0)).unwrap(), "Things waiting for you: 1. Open Desk.");
        assert_eq!(Note::Morning.words(true, open(0, 0)), None);
        let (s, paired) = three_phones(&Silence::default());
        let night = Preferences { events: vec![EventKind::Finished], quiet: true, quiet_start: 1320, quiet_end: 480 };
        s.settings(SettingsInput { server: s.view().server, token: None, preferences: night }).unwrap();
        s.open(2, 1);
        s.note("morning", Note::Morning, None, 10).unwrap();
        let sender = Fake::default();
        assert_eq!(s.dispatch(&paired, 11, 420, &sender).unwrap().accepted, 0, "the phones are quiet until 8:00");
        assert_eq!(s.dispatch(&paired, 12, 480, &sender).unwrap().accepted, 2);
        assert_eq!(sender.alerts.borrow()[0].group, "desk-finished");
    }
    #[test]
    fn an_alarm_survives_a_restart_and_an_unknown_note_costs_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("push.json");
        let s = PushStore::new(path.clone());
        take(&s, &ask(true, &[]), 1);
        s.note("battery", Note::Battery, None, 2).unwrap();
        assert_eq!(take(&PushStore::new(path.clone()), &ask(true, &[]), 3)[0].kind, "desk-alarm");
        let text = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, text.replace(r#""note":"battery""#, r#""note":"fromTheFuture""#)).unwrap();
        assert_eq!(take(&PushStore::new(path), &ask(true, &[]), 3)[0].text, EventKind::Approval.message());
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
            s.dispatch(&[("a".into(), 1, ALL)], 2, 600, &failed)
                .unwrap()
                .failed,
            1
        );
        assert_eq!(
            s.dispatch(&[("a".into(), 1, ALL)], 3, 600, &failed)
                .unwrap()
                .failed,
            0
        );
        let ok = Fake::default();
        assert_eq!(
            s.dispatch(&[("a".into(), 1, ALL)], 100, 600, &ok)
                .unwrap()
                .accepted,
            1
        );
        assert_eq!(
            s.dispatch(&[("a".into(), 1, ALL)], 101, 600, &ok)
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
            s.dispatch(&[("a".into(), 2, ALL)], 2, 600, &Fake::default())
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
    fn each_event_goes_once_to_each_phone_that_may_hear_of_it() {
        let s = store();
        s.device("a", 1, true).unwrap();
        s.device("reads", 1, true).unwrap();
        let paired = vec![("a".into(), 1, ALL), ("reads".into(), 1, NONE)];
        let told = |what: What, id: &str| {
            assert_eq!((s.tell(id, what, "app-1", 2), s.tell(id, what, "app-1", 2)), (Ok(true), Ok(false)));
            s.dispatch(&paired, 2, 600, &Fake::default()).unwrap().accepted
        };
        assert_eq!(told(What::Approval, "1"), 1, "only the phone that may answer");
        assert_eq!(told(What::Question, "2"), 1);
        for (what, id) in [(What::Mockup, "3"), (What::Finished, "4"), (What::Failed, "5"), (What::BotReply, "6")] {
            assert_eq!(told(what, id), 2, "{what:?}");
        }
    }
    #[test]
    fn an_event_told_before_a_restart_is_not_told_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("push.json");
        assert_eq!(PushStore::new(path.clone()).tell("Stop:s:9", What::Finished, "s", 9), Ok(true));
        assert_eq!(PushStore::new(path.clone()).tell("Stop:s:9", What::Finished, "s", 10), Ok(false));
        // Claude's repeat of a request has a name of its own.
        assert!(!PushStore::new(path.clone()).knows("Notification:s:15"), "to ask is not to tell");
        PushStore::new(path.clone()).told("Notification:s:15").unwrap();
        assert!(PushStore::new(path.clone()).knows("Notification:s:15"));
        assert_eq!(PushStore::new(path).tell("Notification:s:15", What::Approval, "s", 16), Ok(false));
    }
    #[test]
    fn a_phone_hears_what_happened_and_nothing_of_the_conversation_is_in_the_text() {
        let s = PushStore::new(PathBuf::new());
        s.apple_token("i", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        take(&s, &ask(true, &[]), 1);
        let every = [What::Question, What::Mockup, What::Failed, What::Finished, What::Approval, What::BotReply];
        for (i, what) in every.into_iter().enumerate() {
            s.tell(&format!("/private/{i}"), what, "tajny-projekt-1", 2).unwrap();
        }
        let got = take(&s, &ask(true, &[]), 3);
        assert_eq!(got.iter().map(|n| (n.text.as_str(), n.kind)).collect::<Vec<_>>(), every.map(|w| (w.message(), w.group())));
        assert!(got.iter().all(|n| n.chat == "tajny-projekt-1" && !n.text.contains("tajny") && !n.id.contains("private")));
        let sender = Fake::default();
        s.dispatch(&[("i".into(), 1, ALL)], 3, 600, &sender).unwrap();
        let alerts = sender.alerts.borrow();
        assert_eq!(alerts.iter().map(|a| (a.text.as_str(), a.kind)).collect::<Vec<_>>()[..3],
            [(What::Question.message(), "approval"), (What::Mockup.message(), "approval"), (What::Failed.message(), "finished")]);
        assert!(!format!("{alerts:?}").contains("tajny"), "Apple learns nothing of the conversation");
    }
    #[test]
    fn a_kind_switched_off_stays_off_with_all_that_belongs_to_it() {
        for (on, heard) in [
            (EventKind::Finished, vec![What::Finished, What::Failed]),
            (EventKind::Approval, vec![What::Approval, What::Question, What::Mockup]),
        ] {
            let s = PushStore::new(PathBuf::new());
            s.settings(SettingsInput { server: String::new(), token: None, preferences: Preferences { events: vec![on], ..Default::default() } }).unwrap();
            take(&s, &ask(true, &[]), 1);
            for what in [What::Approval, What::Question, What::Mockup, What::Finished, What::Failed, What::BotReply, What::Call] {
                s.tell(&format!("{what:?}"), what, "", 2).unwrap();
            }
            assert_eq!(take(&s, &ask(true, &[]), 3).iter().map(|n| n.kind).collect::<Vec<_>>(), heard.iter().map(|w| w.group()).collect::<Vec<_>>());
        }
        let fresh = PushStore::new(PathBuf::new()).view().preferences.events;
        assert_eq!(fresh, [EventKind::Approval, EventKind::Finished, EventKind::BotReply], "a new phone hears of all of it");
    }
    #[test]
    fn a_queue_of_another_version_does_not_cost_the_phones() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("push.json");
        let s = PushStore::new(path.clone());
        take(&s, &ask(true, &[]), 1);
        s.tell("a", What::Failed, "x", 2).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(r#""kind":"finished","what":"failed""#));
        std::fs::write(&path, text.replace(r#""what":"failed""#, r#""what":"fromTheFuture""#)).unwrap();
        assert_eq!(take(&PushStore::new(path.clone()), &ask(true, &[]), 3)[0].text, EventKind::Finished.message());
        std::fs::write(&path, text.replace(r#""what":"failed","chat":"x","#, "")).unwrap();
        assert_eq!(take(&PushStore::new(path), &ask(true, &[]), 3)[0].text, EventKind::Finished.message());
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
    fn retry_expires_and_disabling_event_cancels_pending() {
        let s = store();
        s.device("a", 1, true).unwrap();
        let paired = vec![("a".into(), 1, ALL)];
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

    #[test]
    fn reproduces_lost_call_ring_when_call_event_off_or_android_sleeps_and_tracks_delivery_honestly() {
        // 1. Default preferences omit EventKind::Call: phone never receives the ring -> not reached.
        let default_store = PushStore::new(PathBuf::new());
        let ask_android = |s: &PushStore, ack: &[String], at: u64| {
            let ask = Ask { node: "android", paired_at: 1, may: ALL, allowed: true, english: false, ack, ring_cap: true, ring_blocked: false };
            s.notices(&ask, at, Duration::ZERO, &|| true).unwrap()
        };
        assert!(ask_android(&default_store, &[], 10).is_empty());
        default_store.observe(&[("agent-call-off".into(), 10)], 10);
        assert!(ask_android(&default_store, &[], 11).is_empty(), "EventKind::Call is off by default");
        assert!(!default_store.was_call_reached("agent-call-off"));

        // 2. EventKind::Call ON, but sleeping Android wakes 10 minutes later (> 60 s TTL): ring expired unreached.
        let s = store();
        assert!(ask_android(&s, &[], 100).is_empty());
        s.observe(&[("agent-call-slept".into(), 100)], 100);
        assert!(ask_android(&s, &[], 100 + 600).is_empty(), "60 s ring expired during 10-min rest");
        assert!(!s.was_call_reached("agent-call-slept"));

        // 3. Awake Android gets and acks the ring within 60 s -> reached = true.
        s.observe(&[("agent-call-awake".into(), 800)], 800);
        let got = ask_android(&s, &[], 805);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, "desk-call");
        assert!(!s.was_call_reached("agent-call-awake"), "not reached until Android confirms showing it");
        assert!(ask_android(&s, &[got[0].id.clone()], 806).is_empty());
        assert!(s.was_call_reached("agent-call-awake"));

        // 4. iPhone APNs: failure leaves reached = false (Desk knows it failed); 200 OK marks reached = true (Desk does not pretend it failed).
        let apns = store();
        let paired = [("ios".to_string(), 1, ALL)];
        apns.apple_token("ios", 1, Some(&"ab".repeat(32)), false, None).unwrap();
        apns.observe(&[("agent-call-apns-fail".into(), 900)], 900);
        let down = Fake { apple: Some(AlertError::Failed("APPLE_NETWORK".into())), ..Default::default() };
        apns.dispatch(&paired, 901, 600, &down).unwrap();
        assert!(!apns.was_call_reached("agent-call-apns-fail"));

        apns.observe(&[("agent-call-apns-ok".into(), 910)], 910);
        apns.dispatch(&paired, 911, 600, &Fake::default()).unwrap();
        assert!(apns.was_call_reached("agent-call-apns-ok"));
    }

    #[test]
    fn missed_call_notification_survives_sleep_keeps_chat_and_hides_result_and_bot_name_from_apple() {
        let s = PushStore::new(PathBuf::new());
        let paired = [("ios".to_string(), 1, ALL), ("android".to_string(), 1, ALL)];
        s.apple_token("ios", 1, Some(&"cd".repeat(32)), true, None).unwrap();
        let ask_android = |at: u64| {
            let ask = Ask { node: "android", paired_at: 1, may: ALL, allowed: true, english: false, ack: &[], ring_cap: true, ring_blocked: false };
            s.notices(&ask, at, Duration::ZERO, &|| true).unwrap()
        };
        assert!(ask_android(100).is_empty());

        s.missed_call(
            "missed-call:bot-call-1",
            EventKind::BotReply,
            "bot:b1",
            MissedCall {
                caller: "Morning Bot".into(),
                generic_caller: "Bot".into(),
                pl: "bot ma dla Ciebie wynik swojej pracy.".into(),
                en: "bot has a result for you.".into(),
            },
            100,
        )
        .unwrap();

        // Android wakes 10 minutes later: missed-call notice is STILL delivered (24 h TTL) with chat target.
        let android_notices = ask_android(100 + 600);
        assert_eq!(android_notices.len(), 1);
        assert_eq!(android_notices[0].kind, "desk-missed-call");
        assert_eq!(android_notices[0].chat, "bot:b1");
        assert_eq!(
            android_notices[0].text,
            "Nieodebrane połączenie: Morning Bot — bot ma dla Ciebie wynik swojej pracy."
        );

        // Apple APNs receives generic caller ("Bot"), never custom bot name or result text, with 24 h TTL.
        let sender = Fake::default();
        s.dispatch(&paired, 105, 600, &sender).unwrap();
        let alerts = sender.alerts.borrow();
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].group, "desk-missed-call");
        assert_eq!(alerts[0].kind, "botReply");
        assert_eq!(alerts[0].text, "Missed call: Bot — bot has a result for you.");
        assert!(!alerts[0].text.contains("Morning Bot"));
        assert_eq!(alerts[0].expires_at, 105 + 86400);
    }

    #[test]
    fn enable_calls_turns_on_call_events_and_wait_call_reach_distinguishes_confirmed_old_app_blocked_and_unconfirmed() {
        let s = PushStore::new(PathBuf::new());
        assert!(!s.view().preferences.events.contains(&EventKind::Call));
        s.enable_calls().unwrap();
        assert!(s.view().preferences.events.contains(&EventKind::Call));

        // 1. Older Android app acks Notices without `ring_cap`: recorded as OldApp (never falsely Confirmed).
        let ask_old = |ack: &[String], at: u64| {
            let ask = Ask {
                node: "android-old",
                paired_at: 1,
                may: ALL,
                allowed: true,
                english: false,
                ack,
                ring_cap: false,
                ring_blocked: false,
            };
            s.notices(&ask, at, Duration::ZERO, &|| true).unwrap()
        };
        assert!(ask_old(&[], 100).is_empty());
        s.observe(&[("call-old".into(), 100)], 100);
        let got = ask_old(&[], 101);
        assert_eq!(got.len(), 1);
        assert!(ask_old(&[got[0].id.clone()], 102).is_empty());
        assert_eq!(s.call_reach("call-old"), Some(CallReach::OldApp));
        assert_eq!(
            s.wait_call_reach("call-old", Duration::from_millis(200), Duration::from_millis(20)),
            Some(CallReach::OldApp)
        );

        // 2. Newer Android app reports DND/muted channel (`ring_blocked: true`): recorded as Blocked and NOT counted as reached.
        let ask_blocked = |ack: &[String], at: u64| {
            let ask = Ask {
                node: "android-dnd",
                paired_at: 1,
                may: ALL,
                allowed: true,
                english: false,
                ack,
                ring_cap: true,
                ring_blocked: true,
            };
            s.notices(&ask, at, Duration::ZERO, &|| true).unwrap()
        };
        assert!(ask_blocked(&[], 200).is_empty());
        s.observe(&[("call-dnd".into(), 200)], 200);
        let got = ask_blocked(&[], 201);
        assert_eq!(got.len(), 1);
        assert!(ask_blocked(&[got[0].id.clone()], 202).is_empty());
        assert_eq!(s.call_reach("call-dnd"), Some(CallReach::Blocked));
        assert!(!s.was_call_reached("call-dnd"));

        // 3. New phone upgrades OldApp (from PendingCalls poll) to Confirmed via wait_call_reach wakeup.
        let shared = std::sync::Arc::new(PushStore::new(PathBuf::new()));
        shared.mark_call_reach("call-live", CallReach::OldApp);
        let bg = shared.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(25));
            bg.mark_call_reach("call-live", CallReach::Confirmed);
        });
        let started = Instant::now();
        assert_eq!(
            shared.wait_call_reach("call-live", Duration::from_secs(2), Duration::from_millis(500)),
            Some(CallReach::Confirmed)
        );
        assert!(started.elapsed() < Duration::from_millis(400));
    }
}
