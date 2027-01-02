//! A consent the person gave in a question of the agent, so that the brake does not ask for the same thing again.
//!
//! Desk's window reads the kind and the targets out of the question, shows them under it and passes them on with the
//! answer. Here they count only when the question itself, as the agent sent it, really says them, and when the answer came
//! from a held press of this computer's mouse or keyboard or from a paired phone. The brake then compares them with the
//! command, never with what the agent says about it. Everything stays in memory, for one conversation and one start of its
//! agent, and no tool of an agent leads here.

use super::{Hit, Kind, Word};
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
        let afar = said_afar(request, answers, now);
        for (question, passes) in passes {
            let Some(option) = answers.get(question).and_then(Value::as_str) else { continue };
            if afar(question) || held.iter().any(|(r, q, o)| r == request && q == question && o == option) {
                self.given.extend(consent(input, question, option, passes, now));
            }
        }
    }

    /// The person allowed what the brake showed: the same version may go on to its other commands.
    pub fn allowed(&mut self, hits: &[Hit], now: Instant) {
        for hit in hits.iter().filter(|h| h.kind == Kind::Publish) {
            if let Some(needs) = needs(hit) {
                self.given.push(Consent { kind: hit.kind, targets: needs.iter().map(|w| w.text().to_string()).collect(), until: now + RELEASE, once: false });
            }
        }
    }

    /// Whether the person has already allowed all of this. Uses up what holds only once.
    pub fn cover(&mut self, hits: &[Hit], now: Instant) -> bool {
        self.given.retain(|c| c.until > now);
        let mut used = Vec::new();
        for hit in hits {
            let Some(needs) = needs(hit) else { return false };
            let found = self.given.iter().enumerate().find(|(at, c)| c.kind == hit.kind && !(c.once && used.contains(at)) && c.fits(needs));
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

impl Consent {
    /// A release goes to several places with several commands, so each of them needs only a part of what was named. Anything
    /// else has to be the whole of it: a question about two files is not one about the first.
    fn fits(&self, needs: &[Word]) -> bool {
        needs.iter().all(|need| self.targets.iter().any(|t| need.is(t))) && (self.kind == Kind::Publish || self.targets.iter().all(|t| needs.iter().any(|need| need.is(t))))
    }
}

/// What a consent has to name; `None` when no consent in words can cover the hit.
fn needs(hit: &Hit) -> Option<&[Word]> {
    let known = |word: &Word| !word.text().is_empty() && !word.text().contains(['…', super::shell::UNKNOWN]) && !super::rules::secret(word.text());
    let version = |word: &Word| matches!(word, Word::Version(v) if is_version(version(v)));
    // Without its version nobody can tell one release from the next.
    let fits = !hit.named.is_empty() && hit.named.iter().all(known) && (hit.kind != Kind::Publish || hit.named.iter().any(version));
    (fits && hit.kind != Kind::Pay).then_some(&hit.named)
}

impl Word {
    fn text(&self) -> &str {
        match self {
            Self::Repo(t) | Self::Version(t) | Self::Address(t) | Self::Exact(t) => t,
        }
    }

    /// Whether a word of a question names this.
    fn is(&self, word: &str) -> bool {
        let (this, said) = match self {
            Self::Repo(text) => (repo(text), repo(word)),
            Self::Version(text) => (version(text).into(), version(word).into()),
            Self::Address(text) => (address(text), address(word)),
            Self::Exact(text) => (text.clone(), word.to_string()),
        };
        // Nothing is left of `https://github.com/`, and nothing is not a name.
        !this.is_empty() && this == said
    }
}

/// A word of a text without the marks around it. Dots in front belong to a name (`.gitignore`, `./a`), and so does what
/// ends in two of them. The window does the same (`bare` in packages/protocol/src/consent.ts).
fn bare(word: &str) -> &str {
    let word = word.trim_start_matches(|c: char| ",;:!?()\"'`„”“".contains(c));
    let end = word.trim_end_matches(|c: char| ",;:.!?()\"'`„”“".contains(c));
    if word[end.len()..].contains("..") { word } else { end }
}

/// `https://github.com/Me/app.git` and `git@github.com:Me/app` are `me/app`.
fn repo(text: &str) -> String {
    let low = text.to_lowercase();
    let full = match low.split_once("://") {
        Some((_, rest)) => rest.to_string(),
        None => match low.split_once(':') {
            Some((host, path)) if !host.contains('/') => format!("{host}/{path}"),
            _ => low,
        },
    };
    let full = full.split_once('@').filter(|(login, _)| !login.contains('/')).map_or(full.as_str(), |(_, rest)| rest);
    let full = full.strip_prefix("github.com/").unwrap_or(full).trim_end_matches('/');
    full.strip_suffix(".git").unwrap_or(full).into()
}

fn version(text: &str) -> &str {
    text.strip_prefix(['v', 'V']).filter(|rest| is_version(rest)).unwrap_or(text)
}

/// The host in small letters and the path as it is. Only `https` goes without saying.
fn address(text: &str) -> String {
    let text = text.strip_prefix("https://").unwrap_or(text);
    let text = text.strip_suffix('/').unwrap_or(text);
    let end = text.find("://").map_or(0, |at| at + 3);
    let end = text[end..].find('/').map_or(text.len(), |at| end + at);
    text[..end].to_lowercase() + &text[end..]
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
    let said: Vec<&str> = seen.split_whitespace().map(bare).collect();
    let targets = passes.targets.clone();
    if targets.is_empty() || !targets.iter().all(|t| t.chars().count() > 1 && said.contains(&t.as_str())) {
        return None;
    }
    let clear = match passes.kind {
        Kind::Send => true,
        Kind::Publish => targets.iter().any(|t| is_version(version(t))),
        // "Delete old in me/app?" may mean a folder there.
        Kind::Delete => of_branches(&seen),
        // The words of a command do not tell what it will cost.
        Kind::Pay | Kind::ProjectRule => false,
    };
    let release = passes.kind == Kind::Publish;
    clear.then_some(Consent { kind: passes.kind, targets, until: now + if release { RELEASE } else { HOUR }, once: !release })
}

/// `BRANCHES` in packages/protocol/src/consent.ts.
fn of_branches(text: &str) -> bool {
    text.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| ["gałąź", "gałęz", "galaz", "galez", "branch"].iter().any(|b| w.starts_with(b)) || matches!(w, "tag" | "tagu" | "tagi" | "tagów" | "tags"))
}

/// An answer that came from a paired phone, on its way through the window.
struct Said {
    request: String,
    answers: BTreeMap<String, String>,
    at: Instant,
    /// The questions whose answer was held down there. `None`: a phone, where every answer counts so.
    held: Option<Vec<String>>,
}

static PHONE: Mutex<Vec<Said>> = Mutex::new(Vec::new());

/// Called where the message of a phone with the right to approve comes in, before the window gets it.
pub fn from_phone(request: &str, answers: &BTreeMap<String, String>) {
    from_afar(request, answers, None);
}

/// The same for the paired computer of the person, whose Desk saw which of the answers were held down. The others go to the
/// agent as they are, and the brake asks about its steps by itself.
pub fn from_computer(request: &str, answers: &BTreeMap<String, String>, held: Vec<String>) {
    from_afar(request, answers, Some(held));
}

fn from_afar(request: &str, answers: &BTreeMap<String, String>, held: Option<Vec<String>>) {
    let mut said = PHONE.lock().unwrap();
    let now = Instant::now();
    said.retain(|s| now.saturating_duration_since(s.at) < Duration::from_secs(60) && s.request != request);
    said.push(Said { request: request.into(), answers: answers.clone(), at: now, held });
}

/// Whether an answer to `question` that came from afar counts as a held press.
fn said_afar(request: &str, answers: &serde_json::Map<String, Value>, now: Instant) -> impl Fn(&str) -> bool {
    let mut said = PHONE.lock().unwrap();
    let said = said.iter().position(|s| s.request == request).map(|at| said.remove(at)).filter(|said| same_answers(said, answers, now));
    move |question| said.as_ref().is_some_and(|s| s.held.as_ref().is_none_or(|held| held.iter().any(|q| q == question)))
}

fn same_answers(said: &Said, answers: &serde_json::Map<String, Value>, now: Instant) -> bool {
    now.saturating_duration_since(said.at) < Duration::from_secs(60) && said.answers.len() == answers.len() && said.answers.iter().all(|(q, a)| answers.get(q).and_then(Value::as_str) == Some(a))
}

/// The last press of the main button, Space or Enter in Desk's window that came from the hardware, and when it ended.
/// Only macOS tells the hardware from a program (screen/guard.rs); elsewhere no press counts and the brake asks itself.
static PRESS: Mutex<Option<(Instant, Option<Instant>)>> = Mutex::new(None);
/// The window asks for 0.8 s (`HOLD_MS` in QuestionBar.tsx).
const HELD: Duration = Duration::from_millis(700);

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
pub fn pressed(now: Instant) {
    *PRESS.lock().unwrap() = Some((now, None));
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
pub fn released(now: Instant) {
    if let Some((_, up)) = PRESS.lock().unwrap().as_mut() {
        up.get_or_insert(now);
    }
}

/// Anything else that happened in the window ends the press.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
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

    fn hit(kind: Kind, named: &[Word]) -> Vec<Hit> {
        vec![Hit { kind, what: "x".into(), target: "x".into(), named: named.to_vec(), rule_id: None, rule_name: None }]
    }

    fn repo(text: &str) -> Word {
        Word::Repo(text.into())
    }
    fn version(text: &str) -> Word {
        Word::Version(text.into())
    }
    fn exact(text: &str) -> Word {
        Word::Exact(text.into())
    }
    fn address(text: &str) -> Word {
        Word::Address(text.into())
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
        for place in ["me/app", "https://github.com/me/app.git", "git@github.com:Me/app.git", "ssh://git@github.com/me/app"] {
            assert!(consents.cover(&hit(Kind::Publish, &[repo(place), version("v2.0.13")]), now), "{place}");
        }
        for (kind, named) in [
            (Kind::Publish, vec![repo("me/app"), version("v2.0.14")]),
            (Kind::Publish, vec![repo("other/app"), version("v2.0.13")]),
            (Kind::Publish, vec![repo("https://evil.example/me/app"), version("v2.0.13")]),
            (Kind::Delete, vec![repo("me/app"), exact("2.0.13")]),
            (Kind::Publish, vec![repo("me/app"), version("…")]),
            (Kind::Publish, vec![repo("me/app"), version("v2.0.13"), exact("x")]),
            // Without a version it is another thing: a repository made public.
            (Kind::Publish, vec![repo("me/app")]),
            (Kind::Publish, vec![repo("https://github.com/"), version("2.0.13")]),
            (Kind::Publish, vec![]),
        ] {
            assert!(!consents.cover(&hit(kind, &named), now), "{named:?}");
        }
        assert!(!consents.cover(&hit(Kind::Publish, &[repo("me/app"), version("v2.0.13")]), now + RELEASE));
    }

    #[test]
    fn a_consent_to_delete_is_about_branches_and_tags() {
        let now = Instant::now();
        let command = hit(Kind::Delete, &[repo("me/app"), exact("old-api")]);
        let both = ["old-api", "me/app"];
        let works = |question: &str, targets: &[&str]| given(&ask("Consent", question, "Delete it", ""), "Delete it", Kind::Delete, targets, now).cover(&command, now);
        assert!(works("Delete the branch old-api in me/app?", &both));
        assert!(!works("Delete old-api in me/app?", &both), "a folder as well as a branch");
        assert!(!works("Delete the branches old-api and new-api in me/app?", &["old-api", "new-api", "me/app"]), "a part of what was named");
        assert!(!works("Delete the branch Old-api in me/app?", &["Old-api", "me/app"]), "another branch");
    }

    #[test]
    fn a_word_of_a_question_loses_only_the_marks_around_it() {
        for (word, bare) in [("„v1.4.0”", "v1.4.0"), ("(me/app)?", "me/app"), ("`./a.csv`,", "./a.csv"), (".gitignore.", ".gitignore"), ("dir/..", "dir/.."), ("?!", "")] {
            assert_eq!(super::bare(word), bare, "{word}");
        }
        assert!(address("https://Files.example.com/In/").is("files.example.com/In") && !address("files.example.com/In").is("files.example.com/in"));
        assert!(!address("http://files.example.com").is("files.example.com"), "sent open for everybody to read");
        assert!(!exact("./a.csv").is("/a.csv") && !exact("a.csv").is("A.csv"));
    }

    #[test]
    fn every_other_consent_holds_once_and_for_an_hour() {
        let now = Instant::now();
        let input = ask("Consent", "Delete the branch old-api in me/app?", "Delete old-api", "The branch disappears from GitHub.");
        let fresh = || given(&input, "Delete old-api", Kind::Delete, &["old-api", "me/app"], now);
        let command = hit(Kind::Delete, &[repo("https://github.com/me/app.git"), exact("old-api")]);
        let mut consents = fresh();
        assert!(consents.cover(&command, now));
        assert!(!consents.cover(&command, now), "it was used");
        assert!(!fresh().cover(&command, now + HOUR));
        let two = [command.clone(), command.clone()].concat();
        assert!(!fresh().cover(&two, now), "one consent is not two");
        let more = [command.clone(), hit(Kind::Delete, &[repo("me/app"), exact("new-api")])].concat();
        let mut consents = fresh();
        assert!(!consents.cover(&more, now));
        assert!(consents.cover(&command, now), "a refused try uses nothing up");
    }

    #[test]
    fn only_a_whole_and_plain_question_gives_a_consent() {
        let now = Instant::now();
        let label = "Send report.csv";
        let good = ask("Consent", "Send report.csv to files.example.com?", label, "");
        let works = |input: &Value, option: &str, targets: &[&str]| given(input, option, Kind::Send, targets, now).cover(&hit(Kind::Send, &[address("https://files.example.com"), exact("report.csv")]), now);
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
        assert!(!given(&env, "Send .env.local", Kind::Send, &[".env.local", "files.example.com"], now).cover(&hit(Kind::Send, &[address("https://files.example.com"), exact(".env.local")]), now));
        // Nobody reads out of a command what it will cost.
        let pay = ask("Consent", "Pay 120 in shop.example.com?", "Pay 120", "");
        assert!(!given(&pay, "Pay 120", Kind::Pay, &["120", "shop.example.com"], now).cover(&hit(Kind::Pay, &[address("shop.example.com"), exact("120")]), now));
    }

    #[test]
    fn an_answer_nobody_pressed_gives_no_consent() {
        let now = Instant::now();
        let (question, option) = ("Send report.csv to files.example.com?", "Send it");
        let input = ask("Consent", question, option, "");
        let answers = json!({ question: option });
        let passes = BTreeMap::from([(question.to_string(), Passes { kind: Kind::Send, targets: vec!["report.csv".into(), "files.example.com".into()] })]);
        let command = hit(Kind::Send, &[address("files.example.com"), exact("report.csv")]);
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
        // The other computer of the person: only what was held down there.
        from_computer("c-3", &BTreeMap::from([(question.to_string(), option.to_string())]), vec![]);
        assert!(!after("c-3", &|_| {}));
        from_computer("c-3", &BTreeMap::from([(question.to_string(), option.to_string())]), vec![question.to_string()]);
        assert!(after("c-3", &|_| {}));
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
        let release = hit(Kind::Publish, &[repo("me/app"), version("v1.2")]);
        let (branch, package) = (hit(Kind::Delete, &[repo("me/app"), exact("old")]), hit(Kind::Publish, &[exact("my-package")]));
        for hits in [&release, &branch, &package] {
            consents.allowed(hits, now);
        }
        assert!(consents.cover(&hit(Kind::Publish, &[repo("https://github.com/me/app"), version("v1.2")]), now));
        assert!(!consents.cover(&branch, now));
        assert!(!consents.cover(&package, now));
    }
}
