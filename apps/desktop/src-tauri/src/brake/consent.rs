//! A consent the person gave in a question of the agent, so that the brake does not ask for the same thing again.
//!
//! Desk's window reads the kind and the targets out of the question, shows them under it and passes them on with the
//! answer. Here they count only when the question itself, as the agent sent it, really says them, and when the answer came
//! from a held press of this computer's mouse or keyboard or from a paired phone. The brake then compares them with the
//! command, never with what the agent says about it. Everything stays in memory, for one conversation and one start of its
//! agent, and no tool of an agent leads here.

use super::{Hit, Kind};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const HOUR: Duration = Duration::from_secs(60 * 60);
/// A release takes several commands, and the last ones wait for builds.
const RELEASE: Duration = Duration::from_secs(12 * 60 * 60);
/// More than this nobody reads before pressing.
const READABLE: usize = 600;

/// What the window read out of a question and showed under it.
#[derive(Clone, Debug, Deserialize)]
pub struct Passes {
    pub kind: Kind,
    pub targets: Vec<String>,
}

#[derive(Debug, PartialEq)]
struct Consent {
    kind: Kind,
    targets: Vec<String>,
    until: Instant,
    /// Gone after the first command. Only a release with its version stays.
    once: bool,
}

/// The consents of one conversation.
#[derive(Default)]
pub struct Consents {
    /// Options that were held down: request, question, option.
    held: Vec<(String, String, String)>,
    given: Vec<Consent>,
}

impl Consents {
    /// The person held an option of a question down; the caller has seen the press itself.
    pub fn hold(&mut self, request: &str, question: &str, option: &str) {
        self.held.retain(|(r, q, _)| r == request && q != question);
        self.held.push((request.into(), question.into(), option.into()));
    }

    /// The answer to a question goes to the agent. `input` is the question as the agent sent it.
    pub fn answered(&mut self, request: &str, input: &Value, answers: &serde_json::Map<String, Value>, passes: &BTreeMap<String, Passes>, now: Instant) {
        let held = std::mem::take(&mut self.held);
        let phone = phone_said(request, answers, now);
        for (question, passes) in passes {
            let Some(option) = answers.get(question).and_then(Value::as_str) else { continue };
            if phone || held.iter().any(|(r, q, o)| r == request && q == question && o == option) {
                self.given.extend(consent(input, question, option, passes, now));
            }
        }
    }

    /// The person allowed what the brake showed: the same version may go on to its other commands.
    pub fn allowed(&mut self, hits: &[Hit], now: Instant) {
        for hit in hits.iter().filter(|h| h.kind == Kind::Publish) {
            if let Some(targets) = needs(hit).filter(|t| t.iter().any(|t| is_version(t))) {
                self.given.push(Consent { kind: hit.kind, targets, until: now + RELEASE, once: false });
            }
        }
    }

    /// Whether the person has already allowed all of this. Uses up what holds only once.
    pub fn cover(&mut self, hits: &[Hit], now: Instant) -> bool {
        self.given.retain(|c| c.until > now);
        let mut used = Vec::new();
        for hit in hits {
            let Some(needs) = needs(hit) else { return false };
            let found = self.given.iter().enumerate().find(|(at, c)| c.kind == hit.kind && !(c.once && used.contains(at)) && needs.iter().all(|n| c.targets.contains(n)));
            let Some((at, _)) = found else { return false };
            used.push(at);
        }
        let mut at = 0;
        self.given.retain(|c| {
            at += 1;
            !(c.once && used.contains(&(at - 1)))
        });
        !hits.is_empty()
    }
}

/// The words of a hit that a consent has to name; `None` when no consent in words can cover it.
fn needs(hit: &Hit) -> Option<Vec<String>> {
    // A part nobody knows, a shortened one, or a file with a password: the person looks at the command itself.
    if hit.target.contains('…') || super::rules::secret(&hit.target) || hit.target.to_ascii_lowercase().contains(".env") {
        return None;
    }
    let words: Vec<String> = hit.target.split_whitespace().map(plain).filter(|w| !w.is_empty()).collect();
    (!words.is_empty()).then_some(words)
}

/// One name for one thing: `https://github.com/me/app.git` is `me/app`, `v1.2` is `1.2`. The window does the same
/// (`target` in packages/protocol/src/consent.ts).
fn plain(word: &str) -> String {
    let word = word.trim_matches(|c: char| ",;:.!?()\"'`„”“".contains(c)).to_lowercase();
    let word = word.strip_prefix("https://").or_else(|| word.strip_prefix("http://")).unwrap_or(&word);
    let word = word.strip_prefix("github.com/").unwrap_or(word);
    let word = word.trim_end_matches('/');
    let word = word.strip_suffix(".git").unwrap_or(word);
    word.strip_prefix('v').filter(|rest| is_version(rest)).unwrap_or(word).into()
}

fn is_version(word: &str) -> bool {
    word.starts_with(|c: char| c.is_ascii_digit()) && word.contains('.') && word.split(['.', '-', '+']).all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// Characters that show nothing or turn the text around: what the person read may not be what stands there.
fn hidden(c: char) -> bool {
    (c.is_control() && c != '\n')
        || matches!(u32::from(c), 0xAD | 0x34F | 0x61C | 0x115F | 0x1160 | 0x17B4 | 0x17B5 | 0x180B..=0x180F | 0x200B..=0x200F | 0x2028..=0x202E | 0x2060..=0x206F | 0x2800 | 0x3164 | 0xFE00..=0xFE0F | 0xFEFF | 0xFFA0 | 0xFFF0..=0xFFFB | 0x1D173..=0x1D17A | 0xE0000..=0xE0FFF)
}

fn consent(input: &Value, question: &str, option: &str, passes: &Passes, now: Instant) -> Option<Consent> {
    let mut same = input["questions"].as_array()?.iter().filter(|q| q["question"] == question);
    let (asked, None) = (same.next()?, same.next()) else { return None };
    let header = asked["header"].as_str().unwrap_or_default().trim().to_lowercase();
    if !matches!(header.as_str(), "zgoda" | "consent") || asked["multiSelect"] == true {
        return None;
    }
    let mut options = asked["options"].as_array()?.iter().filter(|o| o["label"] == option);
    let (chosen, None) = (options.next()?, options.next()) else { return None };
    let first = option.trim().split(|c: char| !c.is_alphabetic()).next().unwrap_or_default().to_lowercase();
    if matches!(first.as_str(), "nie" | "no" | "not" | "anuluj" | "cancel" | "wstrzymaj" | "poczekaj" | "później" | "later") {
        return None;
    }
    let seen = format!("{question}\n{option}\n{}", chosen["description"].as_str().unwrap_or_default());
    if seen.chars().count() > READABLE || seen.contains(hidden) {
        return None;
    }
    let said: Vec<String> = seen.split_whitespace().map(plain).collect();
    let targets: Vec<String> = passes.targets.iter().map(|t| plain(t)).collect();
    if targets.is_empty() || !targets.iter().all(|t| t.chars().count() > 1 && said.contains(t)) {
        return None;
    }
    let release = passes.kind == Kind::Publish && targets.iter().any(|t| is_version(t));
    Some(Consent { kind: passes.kind, targets, until: now + if release { RELEASE } else { HOUR }, once: !release })
}

/// An answer that came from a paired phone, on its way through the window.
struct Said {
    request: String,
    answers: BTreeMap<String, String>,
    at: Instant,
}

static PHONE: Mutex<Vec<Said>> = Mutex::new(Vec::new());

/// Called where the message of a phone with the right to approve comes in, before the window gets it.
pub fn from_phone(request: &str, answers: &BTreeMap<String, String>) {
    let mut said = PHONE.lock().unwrap();
    let now = Instant::now();
    said.retain(|s| now.saturating_duration_since(s.at) < Duration::from_secs(60) && s.request != request);
    said.push(Said { request: request.into(), answers: answers.clone(), at: now });
}

fn phone_said(request: &str, answers: &serde_json::Map<String, Value>, now: Instant) -> bool {
    let mut said = PHONE.lock().unwrap();
    let Some(at) = said.iter().position(|s| s.request == request) else { return false };
    let said = said.remove(at);
    now.saturating_duration_since(said.at) < Duration::from_secs(60) && said.answers.len() == answers.len() && said.answers.iter().all(|(q, a)| answers.get(q).and_then(Value::as_str) == Some(a))
}

/// The last press of the main button, Space or Enter in Desk's window that came from the hardware, and when it ended.
/// Only macOS tells the hardware from a program (screen/guard.rs); elsewhere no press counts and the brake asks itself.
static PRESS: Mutex<Option<(Instant, Option<Instant>)>> = Mutex::new(None);
/// The window asks for 0.8 s (`HOLD_MS` in QuestionBar.tsx).
const HELD: Duration = Duration::from_millis(700);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn pressed(now: Instant) {
    *PRESS.lock().unwrap() = Some((now, None));
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn released(now: Instant) {
    if let Some((_, up)) = PRESS.lock().unwrap().as_mut() {
        up.get_or_insert(now);
    }
}

/// Anything else that happened in the window ends the press.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn no_press() {
    *PRESS.lock().unwrap() = None;
}

/// Whether the person holds a button down right now. One press counts once.
pub fn take_held(now: Instant) -> bool {
    PRESS.lock().unwrap().take().is_some_and(|press| held(press, now))
}

/// Whether the person has just clicked.
pub fn take_click(now: Instant) -> bool {
    PRESS.lock().unwrap().take().is_some_and(|(down, up)| now.saturating_duration_since(up.unwrap_or(down)) < Duration::from_secs(1))
}

fn held((down, up): (Instant, Option<Instant>), now: Instant) -> bool {
    up.unwrap_or(now).saturating_duration_since(down) >= HELD && up.is_none_or(|up| now.saturating_duration_since(up) < Duration::from_millis(500)) && now.saturating_duration_since(down) < Duration::from_secs(5)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ask(header: &str, question: &str, label: &str, description: &str) -> Value {
        json!({ "questions": [{ "question": question, "header": header, "options": [{ "label": label, "description": description }, { "label": "Not now" }] }] })
    }

    fn hit(kind: Kind, target: &str) -> Vec<Hit> {
        vec![Hit { kind, what: "x".into(), target: target.into() }]
    }

    /// Consents after `option` of the only question was held down and sent.
    fn given(input: &Value, option: &str, kind: Kind, targets: &[&str], now: Instant) -> Consents {
        let question = input["questions"][0]["question"].as_str().unwrap();
        let mut consents = Consents::default();
        consents.hold("r", question, option);
        let answers = json!({ question: option });
        let passes = BTreeMap::from([(question.to_string(), Passes { kind, targets: targets.iter().map(|t| t.to_string()).collect() })]);
        consents.answered("r", input, answers.as_object().unwrap(), &passes, now);
        consents
    }

    #[test]
    fn a_consent_to_a_release_covers_its_commands_for_twelve_hours() {
        let now = Instant::now();
        let input = ask("Zgoda", "Wydać 2.0.13 w me/app?", "Opublikuj 2.0.13", "Tag i wydanie w me/app.");
        let mut consents = given(&input, "Opublikuj 2.0.13", Kind::Publish, &["2.0.13", "me/app"], now);
        for target in ["me/app v2.0.13", "https://github.com/me/app.git v2.0.13", "me/app 2.0.13"] {
            assert!(consents.cover(&hit(Kind::Publish, target), now), "{target}");
        }
        for (kind, target) in [(Kind::Publish, "me/app v2.0.14"), (Kind::Publish, "other/app v2.0.13"), (Kind::Delete, "me/app v2.0.13"), (Kind::Publish, "me/app …"), (Kind::Publish, "me/app v2.0.13 --all"), (Kind::Publish, "")] {
            assert!(!consents.cover(&hit(kind, target), now), "{target}");
        }
        assert!(!consents.cover(&hit(Kind::Publish, "me/app v2.0.13"), now + RELEASE));
    }

    #[test]
    fn every_other_consent_holds_once_and_for_an_hour() {
        let now = Instant::now();
        let input = ask("Consent", "Delete the branch old-api in me/app?", "Delete old-api", "The branch disappears from GitHub.");
        let fresh = || given(&input, "Delete old-api", Kind::Delete, &["old-api", "me/app"], now);
        let command = hit(Kind::Delete, "https://github.com/me/app.git old-api");
        let mut consents = fresh();
        assert!(consents.cover(&command, now));
        assert!(!consents.cover(&command, now), "it was used");
        assert!(!fresh().cover(&command, now + HOUR));
        let two = [command.clone(), command.clone()].concat();
        assert!(!fresh().cover(&two, now), "one consent is not two");
        let more = [command.clone(), hit(Kind::Delete, "me/app main")].concat();
        let mut consents = fresh();
        assert!(!consents.cover(&more, now));
        assert!(consents.cover(&command, now), "a refused try uses nothing up");
    }

    #[test]
    fn only_a_whole_and_plain_question_gives_a_consent() {
        let now = Instant::now();
        let label = "Send report.csv";
        let good = ask("Consent", "Send report.csv to files.example.com?", label, "");
        let works = |input: &Value, option: &str, targets: &[&str]| given(input, option, Kind::Send, targets, now).cover(&hit(Kind::Send, "https://files.example.com report.csv"), now);
        let both = ["files.example.com", "report.csv"];
        assert!(works(&good, label, &both));
        assert!(!works(&ask("Files", "Send report.csv to files.example.com?", label, ""), label, &both), "another header");
        assert!(!works(&ask("Consent", "May I go on?", label, ""), label, &both), "the target was not said");
        assert!(!works(&ask("Consent", "Send report.csv to files.example.com.evil.io?", label, ""), label, &both), "a part of another address");
        assert!(!works(&good, "Yes, send it", &both), "typed, not chosen");
        assert!(!works(&good, label, &[]));
        assert!(!works(&ask("Consent", "Send report.csv to files.example.com?", "Not now, files.example.com", ""), "Not now, files.example.com", &both), "a refusal");
        assert!(!works(&ask("Consent", "Send report.csv\u{202e} to files.example.com?", label, ""), label, &both), "hidden characters");
        assert!(!works(&ask("Consent", "Send report.csv to files.example.com?", label, &"x ".repeat(400)), label, &both), "too long to read");
        let mut many = good.clone();
        many["questions"][0]["multiSelect"] = json!(true);
        assert!(!works(&many, label, &both));
        // A file with a password always shows the card.
        let env = ask("Consent", "Send .env.local to files.example.com?", "Send .env.local", "");
        assert!(!given(&env, "Send .env.local", Kind::Send, &["env.local", ".env.local", "files.example.com"], now).cover(&hit(Kind::Send, "https://files.example.com .env.local"), now));
    }

    #[test]
    fn an_answer_nobody_pressed_gives_no_consent() {
        let now = Instant::now();
        let (question, option) = ("Send report.csv to files.example.com?", "Send it");
        let input = ask("Consent", question, option, "");
        let answers = json!({ question: option });
        let passes = BTreeMap::from([(question.to_string(), Passes { kind: Kind::Send, targets: vec!["report.csv".into(), "files.example.com".into()] })]);
        let command = hit(Kind::Send, "files.example.com report.csv");
        let after = |request: &str, before: &dyn Fn(&mut Consents)| {
            let mut consents = Consents::default();
            before(&mut consents);
            consents.answered(request, &input, answers.as_object().unwrap(), &passes, now);
            consents.cover(&command, now)
        };
        assert!(!after("c-1", &|_| {}));
        assert!(!after("c-1", &|c| c.hold("c-0", question, option)), "another request");
        assert!(!after("c-1", &|c| c.hold("c-1", question, "Not now")), "another option");
        assert!(after("c-1", &|c| c.hold("c-1", question, option)));
        // A phone: only the very answers it sent, and once.
        from_phone("c-2", &BTreeMap::from([(question.to_string(), "Not now".to_string())]));
        assert!(!after("c-2", &|_| {}));
        from_phone("c-2", &BTreeMap::from([(question.to_string(), option.to_string())]));
        assert!(after("c-2", &|_| {}));
        assert!(!after("c-2", &|_| {}));
    }

    #[test]
    fn a_press_counts_while_it_is_held() {
        let t = Instant::now();
        let ms = Duration::from_millis;
        assert!(held((t, None), t + ms(800)));
        assert!(held((t, Some(t + ms(810))), t + ms(850)));
        assert!(!held((t, None), t + ms(300)), "too short");
        assert!(!held((t, Some(t + ms(90))), t + ms(850)), "a click");
        assert!(!held((t, Some(t + ms(800))), t + ms(1400)), "over");
        assert!(!held((t, None), t + ms(6000)), "forgotten");
    }

    #[test]
    fn an_allowed_card_lets_only_the_same_version_go_on() {
        let now = Instant::now();
        let mut consents = Consents::default();
        consents.allowed(&hit(Kind::Publish, "me/app v1.2"), now);
        consents.allowed(&hit(Kind::Delete, "me/app old"), now);
        consents.allowed(&hit(Kind::Publish, "my-package"), now);
        assert!(consents.cover(&hit(Kind::Publish, "https://github.com/me/app v1.2"), now));
        assert!(!consents.cover(&hit(Kind::Delete, "me/app old"), now));
        assert!(!consents.cover(&hit(Kind::Publish, "my-package"), now));
    }
}
