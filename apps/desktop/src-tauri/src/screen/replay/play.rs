//! Does the steps of a recording, one at a time. Whatever is not as it was stops it, and nothing is ever pressed twice: what
//! was pressed counts as done before anybody knows whether it worked.
use super::{
    Act, Recording, VerifyExpect,
    target::{self, Looked, Miss, Site, Target},
};
use crate::screen::quick::judge::{self, Asked, Kind, Still, Value, View};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum VerifyOutcome {
    Confirmed,
    Waiting,
    Problem(String),
}

/// The screen and the clock. An error of `press`, `write` or `keys` means that nothing was done.
pub(crate) trait Hands {
    fn now(&self) -> Duration;
    fn wait(&mut self, time: Duration);
    /// None: nothing that Desk may read is in front (a password manager, a terminal, a question of the system).
    fn read(&mut self) -> Result<Option<Looked>, String>;
    fn open(&mut self, app: &str) -> Result<(), String>;
    fn press(&mut self, on: &Looked, i: usize) -> Result<(), String>;
    /// Whether exactly this text stands in the field.
    fn holds(&mut self, on: &Looked, i: usize, text: &str) -> bool;
    /// Puts the text in place of all that stands in the field.
    fn write(&mut self, on: &Looked, i: usize, text: &str) -> Result<(), String>;
    fn keys(&mut self, combo: &str) -> Result<(), String>;
    /// Why this key has to be asked about now, and what it would press.
    fn key_risk(&mut self, combo: &str) -> Result<Option<(Kind, String)>, String>;

    // Browser-only extensions with safe defaults so OS Accessibility hands need no changes.
    fn navigate(&mut self, _url: &str, _site: &Site, _reuse_tab: bool) -> Result<(), String> {
        Err("Navigate is only supported for browser replays.".into())
    }
    fn select(&mut self, _on: &Looked, _i: usize, _value: &str) -> Result<(), String> {
        Err("Select is only supported for browser replays.".into())
    }
    fn verify(&mut self, _site: &Site, _expect: &VerifyExpect) -> Result<VerifyOutcome, String> {
        Err("Verify is only supported for browser replays.".into())
    }
    fn page_risk(&mut self, _on: &Looked, _i: usize) -> Option<(Kind, String)> {
        None
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "why", rename_all = "lowercase")]
pub(crate) enum Why {
    /// The program does not come to the front.
    App,
    Missing,
    Several,
    Disabled,
    Unread,
    /// Another page is open in the browser.
    Site,
    /// A window that was not there when it was recorded; what it says.
    Window { text: String },
    /// Something else stands in the field already.
    Filled,
    /// It was pressed, and nothing shows that it worked.
    Unsure,
    /// Submit/save ran, but the expected confirmation did not appear on the page. Never retried.
    #[serde(rename = "noconfirmation")]
    NoConfirmation { expected: String },
    /// It was pressed, and the program says that it went wrong.
    Problem { text: String },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "turn", rename_all = "lowercase")]
pub(crate) enum Turn {
    Next,
    Done,
    /// The safety brake: the person has to agree to this one step.
    Ask { kind: Kind, label: String, window: String },
    Yourself,
    Stop(Why),
}

/// What a yes is for. Anything else in it means that nobody was asked about that.
#[derive(PartialEq)]
struct Deed {
    step: usize,
    kind: Kind,
    label: String,
    /// The control that gets the press or the keys.
    control: Option<u64>,
}

struct Question {
    deed: Deed,
    about: Asked,
    since: Duration,
    yes: bool,
}

pub(crate) struct Play {
    recording: Recording,
    /// Steps that are done, or were pressed.
    at: usize,
    question: Option<Question>,
}

const TICK: Duration = Duration::from_millis(60);
/// How long a program may take to show what the step is about.
const COMES: Duration = Duration::from_secs(6);
/// A window that asks something may be closing just now.
const LINGERS: Duration = Duration::from_millis(1500);
const OPENS: Duration = Duration::from_secs(15);
const SHOWS: Duration = Duration::from_millis(2500);
const CONFIRM_WAIT: Duration = Duration::from_secs(10);
const QUIET: Duration = Duration::from_millis(200);

pub(crate) type Check<'a> = &'a dyn Fn() -> Result<(), String>;

fn describe_expect(expect: &VerifyExpect) -> String {
    match expect {
        VerifyExpect::Text { text } => text.clone(),
        VerifyExpect::UrlPath { path } => path.clone(),
        VerifyExpect::Download { ext } if ext.is_empty() => "pobranie pliku".into(),
        VerifyExpect::Download { ext } => format!("plik .{ext}"),
    }
}

impl Play {
    /// `given`: the texts the person gave before the start, by the number of their step.
    pub fn new(mut recording: Recording, given: &HashMap<usize, String>) -> Result<Self, String> {
        for (i, step) in recording.steps.iter_mut().enumerate() {
            match (&mut step.act, given.get(&i)) {
                (Act::Type { text, ask: true, .. }, Some(now)) => text.clone_from(now),
                (Act::Select { value, ask: true, .. }, Some(now)) => value.clone_from(now),
                _ => {}
            }
        }
        recording.check()?;
        Ok(Self { recording, at: 0, question: None })
    }

    pub fn at(&self) -> usize {
        self.at
    }

    /// The person has agreed to what `Turn::Ask` asked.
    pub fn agree(&mut self) {
        if let Some(question) = self.question.as_mut() {
            question.yes = true;
        }
    }

    /// The person has done the step that only they can do.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn did_it(&mut self) {
        if matches!(self.recording.steps.get(self.at).map(|step| &step.act), Some(Act::Yourself { .. })) {
            self.at += 1;
        }
    }

    /// The next step. After an error of `check` (a stop, a pause, the lock) it goes on from the same place.
    pub fn step(&mut self, hands: &mut dyn Hands, check: Check) -> Result<Turn, String> {
        let Some(step) = self.recording.steps.get(self.at) else { return Ok(Turn::Done) };
        check()?;
        match step.act.clone() {
            Act::Open { app } => self.open(hands, check, &app),
            Act::Navigate { url, site, reuse_tab } => self.navigate(hands, check, &url, &site, reuse_tab),
            Act::Press { target, to, quiet } => self.press(hands, check, &target, to, quiet),
            Act::Type { target, text, replace, .. } => self.write(hands, check, &target, &text, replace),
            Act::Select { target, value, .. } => self.select(hands, check, &target, &value),
            Act::Keys { target, combo, quiet } => self.keys(hands, check, &target, &combo, quiet),
            Act::Yourself { target } => Ok(match look_for(hands, check, &target, target::find)? {
                Ok(_) => Turn::Yourself,
                Err(why) => Turn::Stop(why),
            }),
            Act::Verify { site, expect } => self.verify(hands, check, &site, &expect),
        }
    }

    fn navigate(&mut self, hands: &mut dyn Hands, check: Check, url: &str, site: &Site, reuse_tab: bool) -> Result<Turn, String> {
        check()?;
        hands.navigate(url, site, reuse_tab)?;
        let end = hands.now() + OPENS;
        loop {
            check()?;
            if hands.read()?.is_some_and(|looked| looked.site == *site) {
                self.at += 1;
                return Ok(Turn::Next);
            }
            if hands.now() > end {
                return Ok(Turn::Stop(Why::Site));
            }
            hands.wait(TICK);
        }
    }

    fn select(&mut self, hands: &mut dyn Hands, check: Check, target: &Target, value: &str) -> Result<Turn, String> {
        let (before, i) = match look_for(hands, check, target, target::find)? {
            Ok(found) => found,
            Err(why) => return Ok(Turn::Stop(why)),
        };
        if !hands.holds(&before, i, value) {
            check()?;
            hands.select(&before, i, value)?;
            self.at += 1;
            let end = hands.now() + SHOWS;
            loop {
                hands.wait(TICK);
                check()?;
                if let Some(now) = hands.read()?
                    && let Ok(idx) = target::find(&now, target)
                    && hands.holds(&now, idx, value)
                {
                    return Ok(Turn::Next);
                }
                if hands.now() > end {
                    return Ok(Turn::Stop(Why::Unsure));
                }
            }
        }
        self.at += 1;
        Ok(Turn::Next)
    }

    /// Waits for post-submit confirmation. Never retries the preceding submit step: on timeout stops with `Why::NoConfirmation`.
    fn verify(&mut self, hands: &mut dyn Hands, check: Check, site: &Site, expect: &VerifyExpect) -> Result<Turn, String> {
        let end = hands.now() + CONFIRM_WAIT;
        loop {
            check()?;
            match hands.verify(site, expect)? {
                VerifyOutcome::Confirmed => {
                    self.at += 1;
                    return Ok(Turn::Next);
                }
                VerifyOutcome::Problem(text) => {
                    return Ok(Turn::Stop(Why::Problem { text }));
                }
                VerifyOutcome::Waiting => {
                    if hands.now() > end {
                        return Ok(Turn::Stop(Why::NoConfirmation {
                            expected: describe_expect(expect),
                        }));
                    }
                    hands.wait(TICK);
                }
            }
        }
    }

    fn open(&mut self, hands: &mut dyn Hands, check: Check, app: &str) -> Result<Turn, String> {
        let there = |looked: Option<Looked>| looked.is_some_and(|looked| looked.app == app);
        if !there(hands.read()?) {
            check()?;
            hands.open(app)?;
            let end = hands.now() + OPENS;
            while !there(hands.read()?) {
                if hands.now() > end {
                    return Ok(Turn::Stop(Why::App));
                }
                hands.wait(TICK);
                check()?;
            }
        }
        self.at += 1;
        Ok(Turn::Next)
    }

    /// None: it may go on. The yes is used up by it, whatever comes of the step.
    fn brake(&mut self, hands: &dyn Hands, view: &View, window: usize, control: Option<u64>, (kind, label): (Kind, String)) -> Option<Turn> {
        let deed = Deed { step: self.at, kind, label: label.clone(), control };
        // Nobody can agree to what was not all read.
        let Some(about) = judge::asked(view, window) else {
            self.question = None;
            return Some(Turn::Stop(Why::Unread));
        };
        if let Some(said) = self.question.take().filter(|said| said.yes && said.deed == deed)
            && judge::still(Some(&said.about), Some(&about), hands.now().saturating_sub(said.since)) == Still::Yes
        {
            return None;
        }
        self.question = Some(Question { deed, about, since: hands.now(), yes: false });
        Some(Turn::Ask { kind, label, window: view.windows[window].title.clone() })
    }

    fn press(&mut self, hands: &mut dyn Hands, check: Check, target: &Target, to: Option<i64>, quiet: bool) -> Result<Turn, String> {
        let (before, i) = match look_for(hands, check, target, target::find)? {
            Ok(found) => found,
            Err(why) => return Ok(Turn::Stop(why)),
        };
        let thing = &before.view.things[i];
        if to.is_some_and(|to| thing.value == Value::State(to)) {
            self.at += 1;
            return Ok(Turn::Next);
        }
        let page_risk = hands.page_risk(&before, i);
        let risk = page_risk.or_else(|| {
            judge::risky(&before.view, i)
                .map(|kind| (kind, thing.names.first().cloned().unwrap_or_default()))
        });
        if let Some(risk) = risk {
            if let Some(turn) = self.brake(hands, &before.view, thing.window, Some(thing.key), risk) {
                return Ok(turn);
            }
        }
        check()?;
        hands.press(&before, i)?;
        self.at += 1;
        self.after(hands, check, &before, Some(i), to, quiet)
    }

    fn write(&mut self, hands: &mut dyn Hands, check: Check, target: &Target, text: &str, replace: bool) -> Result<Turn, String> {
        let (before, i) = match look_for(hands, check, target, target::find)? {
            Ok(found) => found,
            Err(why) => return Ok(Turn::Stop(why)),
        };
        if !hands.holds(&before, i, text) {
            // What stands there may be the person's own, unless something stood there when they showed it too.
            if !replace && !matches!(before.view.things[i].value, Value::Field { len: 0, .. }) {
                return Ok(Turn::Stop(Why::Filled));
            }
            check()?;
            hands.write(&before, i, text)?;
            self.at += 1;
            let end = hands.now() + SHOWS;
            loop {
                hands.wait(TICK);
                check()?;
                if let Some(now) = hands.read()?
                    && let Ok(i) = target::find(&now, target)
                    && hands.holds(&now, i, text)
                {
                    return Ok(Turn::Next);
                }
                if hands.now() > end {
                    return Ok(Turn::Stop(Why::Unsure));
                }
            }
        }
        self.at += 1;
        Ok(Turn::Next)
    }

    fn keys(&mut self, hands: &mut dyn Hands, check: Check, target: &Target, combo: &str, quiet: bool) -> Result<Turn, String> {
        let (before, _) = match look_for(hands, check, target, target::takes_keys)? {
            Ok(found) => found,
            Err(why) => return Ok(Turn::Stop(why)),
        };
        if let Some(risk) = hands.key_risk(combo)? {
            let window = judge::front_window(&before.view);
            if let Some(turn) = self.brake(hands, &before.view, window, judge::focus(&before.view), risk) {
                return Ok(turn);
            }
        }
        check()?;
        hands.keys(combo)?;
        self.at += 1;
        self.after(hands, check, &before, None, None, quiet)
    }

    /// Waits for what the step has done. From here on it is done, whatever comes.
    fn after(&mut self, hands: &mut dyn Hands, check: Check, before: &Looked, target: Option<usize>, to: Option<i64>, quiet: bool) -> Result<Turn, String> {
        if quiet {
            hands.wait(QUIET);
            return Ok(Turn::Next);
        }
        let end = hands.now() + SHOWS;
        loop {
            hands.wait(TICK);
            check()?;
            // Another program has come up, or a window that Desk does not read.
            let Some(now) = hands.read()?.filter(|now| now.app == before.app) else { return Ok(Turn::Next) };
            let seen = judge::seen(&before.view, &now.view, target, &HashSet::new());
            if let Some(text) = seen.problem {
                return Ok(Turn::Stop(Why::Problem { text }));
            }
            let shows = match (to, target.map(|i| &before.view.things[i])) {
                // Something else on the screen is no proof of this.
                (Some(to), Some(was)) => now.view.things.iter().any(|t| t.role == was.role && t.names == was.names && t.value == Value::State(to)),
                _ => seen.effect,
            };
            if shows {
                return Ok(Turn::Next);
            }
            if hands.now() > end {
                return Ok(Turn::Stop(Why::Unsure));
            }
        }
    }
}

/// Waits until the step can be done as it was shown: `find` says where. The inner error says why it cannot.
fn look_for<T>(hands: &mut dyn Hands, check: Check, target: &Target, find: impl Fn(&Looked, &Target) -> Result<T, Miss>) -> Result<Result<(Looked, T), Why>, String> {
    let began = hands.now();
    loop {
        let (why, most) = match hands.read()?.filter(|looked| looked.app == target.app) {
            None => (Why::App, LINGERS),
            Some(looked) => match find(&looked, target) {
                Ok(i) => return Ok(Ok((looked, i))),
                Err(Miss::Window(text)) => (Why::Window { text }, LINGERS),
                Err(Miss::Nothing) => (Why::Missing, COMES),
                Err(Miss::Several) => (Why::Several, COMES),
                Err(Miss::Disabled) => (Why::Disabled, COMES),
                Err(Miss::Unread) => (Why::Unread, COMES),
                Err(Miss::Site) => (Why::Site, COMES),
            },
        };
        if hands.now().saturating_sub(began) > most {
            return Ok(Err(why));
        }
        hands.wait(TICK);
        check()?;
    }
}

#[cfg(test)]
mod tests {
    use super::{
        super::{Step, VERSION, target::tests::{on, thing, view, with_dialog}},
        *,
    };

    /// A program of a test. `does` changes what it shows after a press.
    struct Screen {
        clock: Duration,
        view: View,
        pressed: Vec<String>,
        key: Option<(Kind, String)>,
        does: fn(&str, &View) -> Option<View>,
    }
    impl Hands for Screen {
        fn now(&self) -> Duration {
            self.clock
        }
        fn wait(&mut self, time: Duration) {
            self.clock += time;
        }
        fn read(&mut self) -> Result<Option<Looked>, String> {
            Ok(Some(on(&self.view)))
        }
        fn open(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn press(&mut self, on: &Looked, i: usize) -> Result<(), String> {
            let name = on.view.things[i].names[0].clone();
            if let Some(next) = (self.does)(&name, &self.view) {
                self.view = next;
            }
            self.pressed.push(name);
            Ok(())
        }
        fn holds(&mut self, on: &Looked, i: usize, text: &str) -> bool {
            on.view.things[i].value == text_of(text)
        }
        fn write(&mut self, _: &Looked, i: usize, text: &str) -> Result<(), String> {
            self.view.things[i].value = text_of(text);
            self.pressed.push(format!("={text}"));
            Ok(())
        }
        fn keys(&mut self, combo: &str) -> Result<(), String> {
            self.pressed.push(combo.into());
            Ok(())
        }
        fn key_risk(&mut self, _: &str) -> Result<Option<(Kind, String)>, String> {
            Ok(self.key.clone())
        }
    }
    fn text_of(text: &str) -> Value {
        Value::Field { hash: text.bytes().map(u64::from).sum(), len: text.len() }
    }
    const NO: fn(&str, &View) -> Option<View> = |_, _| None;

    fn screen(view: View, does: fn(&str, &View) -> Option<View>) -> Screen {
        Screen { clock: Duration::ZERO, view, pressed: vec![], key: None, does }
    }
    fn play(acts: Vec<Act>) -> Play {
        let steps = acts.into_iter().map(|act| Step { label: None, act }).collect();
        Play::new(Recording { version: VERSION, id: "a".into(), name: "a".into(), origin: None, engine: Default::default(), keys: None, voice: None, steps }, &HashMap::new()).unwrap()
    }
    fn press(view: &View, i: usize) -> Act {
        Act::Press { target: Target::of(&on(view), i).unwrap(), to: None, quiet: false }
    }
    const GO: Check = &|| Ok(());

    #[test]
    fn what_was_pressed_is_never_pressed_again() {
        let window = view("Faktury", vec![thing("AXButton", "Eksportuj", 0., 0.)]);
        let mut play = play(vec![press(&window, 0)]);
        let mut dead = screen(window, NO);
        assert_eq!(play.step(&mut dead, GO), Ok(Turn::Stop(Why::Unsure)));
        assert_eq!(play.step(&mut dead, GO), Ok(Turn::Done));
        assert_eq!(dead.pressed, ["Eksportuj"]);
    }

    #[test]
    fn a_stop_right_after_the_press_does_not_repeat_it_either() {
        let window = view("Faktury", vec![thing("AXButton", "Eksportuj", 0., 0.)]);
        let mut play = play(vec![press(&window, 0)]);
        let mut slow = screen(window, NO);
        let calls = std::cell::Cell::new(0);
        let stop = || {
            calls.set(calls.get() + 1);
            if calls.get() > 2 { Err("stop".to_string()) } else { Ok(()) }
        };
        assert!(play.step(&mut slow, &stop).is_err());
        assert_eq!((slow.pressed.len(), play.at()), (1, 1));
    }

    #[test]
    fn a_missing_button_or_an_unknown_window_stops_before_anything_is_pressed() {
        let window = view("Faktury", vec![thing("AXButton", "Eksportuj", 0., 0.)]);
        let acts = || vec![press(&window, 0)];
        let mut renamed = screen(view("Faktury", vec![thing("AXButton", "Pobierz", 0., 0.)]), NO);
        assert_eq!(play(acts()).step(&mut renamed, GO), Ok(Turn::Stop(Why::Missing)));
        let mut asks = screen(with_dialog(window.clone(), "Uwaga", vec![thing("AXStaticText", "Plik istnieje", 0., 50.)]), NO);
        assert_eq!(play(acts()).step(&mut asks, GO), Ok(Turn::Stop(Why::Window { text: "Plik istnieje".into() })));
        assert!(renamed.pressed.is_empty() && asks.pressed.is_empty());
    }

    #[test]
    fn the_brake_asks_each_time_and_a_yes_is_for_what_was_on_the_screen() {
        let mail = |to: &str| view("Wiadomość", vec![thing("AXStaticText", to, 0., 0.), thing("AXButton", "Wyślij", 0., 50.)]);
        let sent = |_: &str, _: &View| Some(view("Wiadomość", vec![thing("AXStaticText", "Wysłano", 0., 0.)]));
        let window = mail("Do: Anna");
        // What the person calls the step does not take the question away.
        let mut play = play(vec![press(&window, 1)]);
        play.recording.steps[0].label = Some("Zapisz".into());
        let mut hands = screen(window, sent);
        let asks = |turn: Result<Turn, String>| matches!(turn, Ok(Turn::Ask { kind: Kind::Send, .. }));
        assert!(asks(play.step(&mut hands, GO)));
        assert!(asks(play.step(&mut hands, GO)), "no answer is no yes");
        play.agree();
        hands.view = mail("Do: wszyscy");
        assert!(asks(play.step(&mut hands, GO)), "somebody else would get it");
        play.agree();
        hands.clock += judge::SURE + Duration::from_secs(1);
        assert!(asks(play.step(&mut hands, GO)), "the yes is old");
        assert!(hands.pressed.is_empty());
        play.agree();
        assert_eq!(play.step(&mut hands, GO), Ok(Turn::Next));
        assert_eq!(hands.pressed, ["Wyślij"]);
    }

    #[test]
    fn a_ticked_box_stays_and_what_the_person_wrote_is_not_overwritten() {
        let mut window = view("Opcje", vec![thing("AXCheckBox", "Kopia", 0., 0.), thing("AXTextField", "Miesiąc", 0., 50.)]);
        window.things[0].value = Value::State(1);
        window.things[1].value = text_of("moje");
        let target = |i| Target::of(&on(&window), i).unwrap();
        let typing = |replace| Act::Type { target: target(1), text: "maj".into(), ask: false, replace };
        let mut hands = screen(window.clone(), NO);
        let mut play = play(vec![Act::Press { target: target(0), to: Some(1), quiet: false }, typing(false)]);
        assert_eq!(play.step(&mut hands, GO), Ok(Turn::Next));
        assert_eq!(play.step(&mut hands, GO), Ok(Turn::Stop(Why::Filled)));
        assert!(hands.pressed.is_empty());
        play.recording.steps[1].act = typing(true);
        assert_eq!((play.step(&mut hands, GO), play.step(&mut hands, GO)), (Ok(Turn::Next), Ok(Turn::Done)));
        assert_eq!(hands.pressed, ["=maj"]);
    }

    #[test]
    fn a_yes_to_one_key_is_no_yes_to_what_it_would_press_now() {
        let window = view("Wiadomość", vec![thing("AXStaticText", "Do: Anna", 0., 0.)]);
        let target = Target::of_keys(&on(&window)).unwrap();
        let mut play = play(vec![Act::Keys { target, combo: "return".into(), quiet: true }]);
        let mut hands = screen(window, NO);
        hands.key = Some((Kind::Send, "Wyślij".into()));
        assert!(matches!(play.step(&mut hands, GO), Ok(Turn::Ask { kind: Kind::Send, .. })));
        play.agree();
        // No text of the window has changed, only the button that Return presses.
        hands.key = Some((Kind::Delete, "Usuń".into()));
        assert!(matches!(play.step(&mut hands, GO), Ok(Turn::Ask { kind: Kind::Delete, .. })));
        assert!(hands.pressed.is_empty());
        play.agree();
        assert_eq!(play.step(&mut hands, GO), Ok(Turn::Next));
        assert_eq!(hands.pressed, ["return"]);
    }

    #[test]
    fn verify_stops_with_no_confirmation_and_never_reclicks_submit() {
        struct VerifyScreen {
            clock: Duration,
            view: View,
            pressed: Vec<String>,
            outcome: VerifyOutcome,
        }
        impl Hands for VerifyScreen {
            fn now(&self) -> Duration { self.clock }
            fn wait(&mut self, time: Duration) { self.clock += time; }
            fn read(&mut self) -> Result<Option<Looked>, String> { Ok(Some(on(&self.view))) }
            fn open(&mut self, _: &str) -> Result<(), String> { Ok(()) }
            fn press(&mut self, on: &Looked, i: usize) -> Result<(), String> {
                self.pressed.push(on.view.things[i].names[0].clone());
                Ok(())
            }
            fn holds(&mut self, _: &Looked, _: usize, _: &str) -> bool { false }
            fn write(&mut self, _: &Looked, _: usize, _: &str) -> Result<(), String> { Ok(()) }
            fn keys(&mut self, _: &str) -> Result<(), String> { Ok(()) }
            fn key_risk(&mut self, _: &str) -> Result<Option<(Kind, String)>, String> { Ok(None) }
            fn verify(&mut self, _: &Site, _: &VerifyExpect) -> Result<VerifyOutcome, String> {
                Ok(self.outcome.clone())
            }
        }
        let window = view("Zlecenie", vec![thing("AXButton", "Zapisz", 0., 0.)]);
        let mut play = play(vec![
            Act::Press { target: Target::of(&on(&window), 0).unwrap(), to: None, quiet: true },
            Act::Verify { site: Site::At("https://dpd.example".into()), expect: VerifyExpect::Text { text: "Zlecenie zostało utworzone".into() } },
        ]);
        let mut hands = VerifyScreen { clock: Duration::ZERO, view: window, pressed: vec![], outcome: VerifyOutcome::Waiting };
        assert_eq!(play.step(&mut hands, GO), Ok(Turn::Next));
        assert_eq!(hands.pressed, ["Zapisz"]);
        // Verify times out cleanly -> NoConfirmation, and submit is NEVER pressed a second time.
        assert_eq!(
            play.step(&mut hands, GO),
            Ok(Turn::Stop(Why::NoConfirmation { expected: "Zlecenie zostało utworzone".into() }))
        );
        assert_eq!(hands.pressed, ["Zapisz"]);
    }
}
