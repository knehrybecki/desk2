//! The rules of quick commands: what a name means on the screen, what must be
//! asked about, and what a step has visibly changed. Works on a picture of the
//! controls (`View`), so it needs neither macOS nor a window.
use crate::screen::frame::Rect;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Way {
    Up,
    Down,
    Top,
    Bottom,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Step {
    Next,
    Previous,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MenuItem {
    NewTab,
    Back,
    Forward,
}

/// What the person said, once it is certain which kind of command it is
/// (`fastCommands.ts`). What it means on the screen is decided here.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Intent {
    Open { app: String },
    Click { name: String },
    Check { name: String, on: bool },
    Type { text: String, field: Option<String> },
    Scroll { to: Way },
    Tab { step: Option<Step>, name: Option<String> },
    Menu { item: MenuItem },
    Volume { level: Option<u8>, step: Option<i8>, mute: Option<bool> },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    None,
    /// Off, on, mixed: a check box, a radio button, a tab.
    State(i64),
    /// The choice of a list.
    Text(String),
    /// What stands in a field: compared, never shown.
    Field { hash: u64, len: usize },
}

#[derive(Clone, Debug)]
pub struct Thing {
    /// The same control has the same key in the next reading.
    pub key: u64,
    pub role: String,
    pub subrole: String,
    /// What the control is called, the best name first.
    pub names: Vec<String>,
    pub value: Value,
    pub rect: Rect,
    pub enabled: bool,
    pub secure: bool,
    pub window: usize,
    /// The nearest thing it lies in.
    pub parent: Option<usize>,
    /// Part of a web page.
    pub web: bool,
}

#[derive(Clone, Debug)]
pub struct Window {
    pub key: u64,
    pub title: String,
    /// It waits for an answer before anything else.
    pub modal: bool,
}

/// What an application shows at one moment.
#[derive(Clone, Debug, Default)]
pub struct View {
    pub windows: Vec<Window>,
    pub things: Vec<Thing>,
    pub focused: Option<usize>,
    /// Everything was read. Otherwise one match need not be the only one.
    pub complete: bool,
}

/// How a name is compared: without case, accents and punctuation.
pub fn norm(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'ą' | 'á' | 'à' | 'ä' | 'â' => 'a',
            'ć' | 'č' | 'ç' => 'c',
            'ę' | 'é' | 'è' | 'ë' | 'ê' => 'e',
            'ł' => 'l',
            'ń' | 'ñ' => 'n',
            'ó' | 'ö' | 'ô' => 'o',
            'ś' | 'š' => 's',
            'ü' | 'ú' => 'u',
            'ź' | 'ż' | 'ž' => 'z',
            c => c,
        };
        // A mark put after its letter (decomposed text).
        if ('\u{300}'..='\u{36f}').contains(&c) {
            continue;
        }
        if c.is_alphanumeric() || matches!(c, '+' | '-' | '%' | '&' | '#' | '@') {
            out.push(c);
        } else if !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out.trim().to_string()
}

const PRESSED: &[&str] = &[
    "AXButton", "AXLink", "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXSwitch",
    "AXTab", "AXDisclosureTriangle",
];
const FIELDS: &[&str] = &["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"];

pub fn is_field(thing: &Thing) -> bool {
    FIELDS.contains(&thing.role.as_str())
}
fn is_pressed(thing: &Thing) -> bool {
    PRESSED.contains(&thing.role.as_str())
}
fn is_box(thing: &Thing) -> bool {
    matches!(thing.role.as_str(), "AXCheckBox" | "AXSwitch") || matches!(thing.subrole.as_str(), "AXSwitch" | "AXToggle")
}
pub fn is_tab(thing: &Thing) -> bool {
    thing.role == "AXTab" || thing.subrole == "AXTabButton"
}

impl View {
    pub fn inside(&self, thing: usize, of: usize) -> bool {
        let mut at = self.things[thing].parent;
        while let Some(parent) = at {
            if parent == of {
                return true;
            }
            at = self.things[parent].parent;
        }
        false
    }

    /// The one thing of this kind with exactly this name; None when there is
    /// none, when there are more, or when nobody can tell.
    fn only(&self, name: &str, fits: impl Fn(&Thing) -> bool) -> Option<usize> {
        let name = norm(name);
        if name.is_empty() || !self.complete {
            return None;
        }
        let all: Vec<usize> = (0..self.things.len())
            .filter(|&i| fits(&self.things[i]) && self.things[i].names.iter().any(|n| norm(n) == name))
            .collect();
        // A link around a button is one thing for the person.
        let mut own = all.iter().filter(|&&outer| !all.iter().any(|&inner| self.inside(inner, outer)));
        let found = *own.next()?;
        (own.next().is_none() && self.things[found].enabled && !self.things[found].secure).then_some(found)
    }

    fn texts_of(&self, window: usize) -> impl Iterator<Item = &str> {
        self.things
            .iter()
            .filter(move |t| t.window == window && t.role == "AXStaticText")
            .flat_map(|t| t.names.first().map(String::as_str))
    }
}

/// What a command means on this screen.
#[derive(Clone, Debug, PartialEq)]
pub enum Choice {
    Do(usize),
    /// Certain, and not allowed.
    Refuse(Refusal),
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Refusal {
    Password,
}

/// None: zero or several things fit, so an agent has to look.
pub fn choose(view: &View, intent: &Intent) -> Option<Choice> {
    match intent {
        Intent::Click { name } => view.only(name, |t| is_pressed(t) || is_field(t)).map(Choice::Do),
        Intent::Check { name, on } => {
            view.only(name, |t| is_box(t) || (*on && t.role == "AXRadioButton" && !is_tab(t))).map(Choice::Do)
        }
        Intent::Type { field: Some(name), .. } => {
            let name = norm(name);
            let named = |t: &&Thing| t.secure && t.names.iter().any(|n| norm(n) == name);
            if view.things.iter().any(|t| named(&t)) {
                return Some(Choice::Refuse(Refusal::Password));
            }
            // What stands there already is the person's: an agent asks or looks.
            view.only(&name, is_field)
                .filter(|&i| matches!(view.things[i].value, Value::Field { len: 0, .. }))
                .map(Choice::Do)
        }
        Intent::Type { field: None, .. } => {
            let i = view.focused?;
            let thing = &view.things[i];
            if thing.secure {
                return Some(Choice::Refuse(Refusal::Password));
            }
            (is_field(thing) && thing.enabled).then_some(Choice::Do(i))
        }
        Intent::Tab { step, name } => {
            let tabs = tabs(view)?;
            let to = match (step, name) {
                (_, Some(name)) => {
                    let name = norm(name);
                    let mut fit = tabs.iter().filter(|&&i| view.things[i].names.iter().any(|n| norm(n) == name));
                    let found = *fit.next()?;
                    fit.next().is_none().then_some(found)?
                }
                (Some(step), None) => {
                    let mut on = (0..tabs.len()).filter(|&i| view.things[tabs[i]].value == Value::State(1));
                    let now = on.next().filter(|_| on.next().is_none() && tabs.len() > 1)?;
                    let by = if *step == Step::Next { 1 } else { tabs.len() - 1 };
                    tabs[(now + by) % tabs.len()]
                }
                _ => return None,
            };
            view.things[to].enabled.then_some(Choice::Do(to))
        }
        _ => None,
    }
}

/// The tabs that a command without a name is about: those of the window, or
/// the only ones on its page.
pub fn tabs(view: &View) -> Option<Vec<usize>> {
    if !view.complete {
        return None;
    }
    let mut groups: Vec<(Option<usize>, Vec<usize>)> = Vec::new();
    for (i, thing) in view.things.iter().enumerate().filter(|(_, t)| is_tab(t)) {
        match groups.iter_mut().find(|(parent, _)| *parent == thing.parent) {
            Some((_, tabs)) => tabs.push(i),
            None => groups.push((thing.parent, vec![i])),
        }
    }
    let (page, own): (Vec<_>, Vec<_>) = groups.into_iter().partition(|(_, tabs)| view.things[tabs[0]].web);
    let mut fit = if own.is_empty() { page } else { own };
    (fit.len() == 1).then(|| fit.remove(0).1)
}

/// The beginnings of words for what cannot be taken back, or gives something away.
const RISKY: &[&str] = &[
    // Sending.
    "wysl", "wysyl", "opublik", "publik", "udostep", "send", "publish", "share", "submit", "tweet", "zglos",
    // Buying.
    "kup", "zaplac", "zaplat", "plac", "zamow", "zamaw", "przelej", "przelew", "subskryb", "buy", "pay", "purchas",
    "checkout", "order", "subscri", "transfer", "donat",
    // Deleting.
    "usun", "usuw", "skasuj", "kasuj", "wyczysc", "oproznij", "odrzuc", "zresetuj", "resetuj", "wymaz", "delet",
    "remov", "eras", "discard", "trash", "clear", "empty", "reset", "zastap", "nadpisz", "replac", "overwrit",
    // Installing.
    "instal", "zainstal", "odinstal", "uninstal", "aktualiz", "zaktualiz", "uaktualn", "updat", "upgrad",
    // Giving consent.
    "zezw", "pozwol", "akcept", "zaakcept", "zatwierdz", "potwierdz", "zgadzam", "zgod", "zgadz", "autoryz", "upowazn",
    "allow", "accept", "approv", "agree", "grant", "authori", "confirm", "consent", "permit",
    "wyloguj",
];
const RISKY_WORDS: &[&str] = &["post", "sign out", "log out", "nie zapisuj", "don t save", "bez zapisywania", "do kosza"];
/// Says yes to whatever stands above it.
const PLAIN_YES: &[&str] =
    &["ok", "okej", "tak", "yes", "dalej", "next", "kontynuuj", "continue", "gotowe", "done", "zakoncz", "finish", "wykonaj", "proceed"];

pub fn risky_words(text: &str) -> bool {
    let text = norm(text);
    text.split(' ').any(|word| RISKY.iter().any(|start| word.starts_with(start)))
        || RISKY_WORDS.iter().any(|words| format!(" {text} ").contains(&format!(" {words} ")))
}

/// Desk asks before this, whatever the person has chosen for ordinary steps.
pub fn risky(view: &View, target: usize) -> bool {
    let thing = &view.things[target];
    if is_field(thing) {
        return false;
    }
    thing.names.iter().any(|name| risky_words(name))
        || (thing.names.iter().any(|name| PLAIN_YES.contains(&norm(name).as_str()))
            && (view.texts_of(thing.window).any(risky_words) || risky_words(&view.windows[thing.window].title)))
}

/// What is different after a step.
#[derive(Debug, Default, PartialEq)]
pub struct Seen {
    /// Something has changed because of the step, as far as one can tell.
    pub effect: bool,
    /// Only a number has changed: it may be counting by itself.
    pub shaky: bool,
    /// A window that asks something has come up.
    pub dialog: Option<String>,
    /// The application says that it went wrong.
    pub problem: Option<String>,
}

const PROBLEM: &[&str] = &[
    "blad", "bled", "nie udalo", "nie mozna", "niepraw", "niepopraw", "wymagan", "zabronion", "error", "fail", "invalid", "required",
    "cannot", "can t", "could not", "unable", "denied",
];
fn tells_problem(text: &str) -> bool {
    let text = format!(" {}", norm(text));
    PROBLEM.iter().any(|start| text.contains(&format!(" {start}")))
}

/// What a person would notice about a thing.
fn sign(thing: &Thing) -> String {
    format!("{}|{}|{:?}|{}", thing.role, thing.names.first().map_or("", String::as_str), thing.value, thing.enabled)
}
fn digits_masked(text: &str) -> String {
    text.chars().map(|c| if c.is_ascii_digit() { '#' } else { c }).collect()
}
/// A clock or the progress of something else.
fn tells_time(text: &str) -> bool {
    let b = text.as_bytes();
    b.windows(4).any(|w| w[0].is_ascii_digit() && w[1] == b':' && w[2].is_ascii_digit() && w[3].is_ascii_digit())
}

fn difference(before: &View, after: &View) -> (Vec<String>, Vec<String>) {
    let mut count: HashMap<String, i64> = HashMap::new();
    for thing in &after.things {
        *count.entry(sign(thing)).or_default() += 1;
    }
    for thing in &before.things {
        *count.entry(sign(thing)).or_default() -= 1;
    }
    let mut come = Vec::new();
    let mut gone = Vec::new();
    for (sign, n) in count {
        match n {
            1.. => come.push(sign),
            0 => {}
            _ => gone.push(sign),
        }
    }
    come.sort();
    gone.sort();
    (come, gone)
}

/// What stands in the windows that were there before is not the same: a row
/// was added, a text was changed.
pub fn texts_changed(before: &View, after: &View) -> bool {
    let texts = |view: &View| {
        let mut texts: Vec<String> = view
            .things
            .iter()
            .filter(|t| before.windows.iter().any(|w| w.key == view.windows[t.window].key))
            .filter(|t| matches!(t.role.as_str(), "AXStaticText" | "AXRow" | "AXHeading" | "AXImage"))
            .map(|t| digits_masked(&sign(t)))
            .collect();
        texts.sort();
        texts
    };
    texts(before) != texts(after)
}

/// What changes although nobody does anything.
pub fn restless(before: &View, after: &View) -> HashSet<String> {
    let (come, gone) = difference(before, after);
    come.iter().chain(&gone).map(|s| digits_masked(s)).collect()
}

pub fn new_windows(before: &View, after: &View) -> Vec<usize> {
    (0..after.windows.len())
        .filter(|&i| {
            let w = &after.windows[i];
            !before.windows.iter().any(|old| old.key == w.key)
                // An application may name the same window anew.
                && after.windows.iter().filter(|x| x.title == w.title).count()
                    > before.windows.iter().filter(|x| x.title == w.title).count()
        })
        .collect()
}

pub fn words_of(view: &View, window: usize) -> String {
    let mut words: Vec<&str> = view.texts_of(window).collect();
    words.dedup();
    let title = view.windows[window].title.as_str();
    let text = if words.is_empty() { title.to_string() } else { words.join(" ") };
    let mut short: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect();
    if text.chars().count() > 160 {
        short.push('…');
    }
    short
}

/// The effect of a press on `target` (None: of a key, or of a click on
/// something nobody could name).
pub fn seen(before: &View, after: &View, target: Option<usize>, ignore: &HashSet<String>) -> Seen {
    let mut seen = Seen::default();
    for i in new_windows(before, after) {
        seen.effect = true;
        if after.windows[i].modal {
            seen.dialog.get_or_insert_with(|| words_of(after, i));
        }
    }
    // A window that has gone, or has another name.
    seen.effect |= before
        .windows
        .iter()
        .any(|w| !after.windows.iter().any(|now| (now.key == w.key || now.title == w.title) && digits_masked(&now.title) == digits_masked(&w.title)));

    if let Some(target) = target {
        let was = &before.things[target];
        if let Some(now) = after.things.iter().find(|t| t.key == was.key && t.role == was.role) {
            seen.effect |= now.value != was.value || (is_field(was) && focus(after) == Some(was.key));
        }
    }

    let (come, gone) = difference(before, after);
    let steady = |s: &&String| !ignore.contains(&digits_masked(s)) && !tells_time(s);
    let (come, gone): (Vec<_>, Vec<_>) = (come.iter().filter(steady).collect(), gone.iter().filter(steady).collect());
    // A reading cut short misses things that are still there.
    let whole = before.complete && after.complete;
    if whole && !(come.is_empty() && gone.is_empty()) {
        let masked = |all: &[&String]| all.iter().map(|s| digits_masked(s)).collect::<HashSet<_>>();
        let only_numbers = masked(&come) == masked(&gone);
        if only_numbers {
            seen.shaky = !seen.effect;
        } else {
            seen.effect = true;
        }
        seen.problem = come
            .iter()
            .filter(|s| s.starts_with("AXStaticText|"))
            .filter_map(|s| s.split('|').nth(1))
            .find(|text| tells_problem(text))
            .map(|text| text.chars().take(160).collect());
    }
    seen
}

pub fn focus(view: &View) -> Option<u64> {
    view.focused.map(|i| view.things[i].key)
}

/// The part that changed: where it starts, what was there and what is there
/// now, counted in UTF-16 like macOS does.
pub fn changed_part(before: &str, after: &str) -> (usize, Vec<u16>, Vec<u16>) {
    let a: Vec<u16> = before.encode_utf16().collect();
    let b: Vec<u16> = after.encode_utf16().collect();
    let high = |u: u16| (0xD800..0xDC00).contains(&u);
    let low = |u: u16| (0xDC00..0xE000).contains(&u);
    let mut start = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    if start > 0 && high(a[start - 1]) {
        start -= 1;
    }
    let most = (a.len() - start).min(b.len() - start);
    let mut end = a.iter().rev().zip(b.iter().rev()).take(most).take_while(|(x, y)| x == y).count();
    if end > 0 && low(a[a.len() - end]) {
        end -= 1;
    }
    (start, a[start..a.len() - end].to_vec(), b[start..b.len() - end].to_vec())
}

/// Places of a small grey picture that differ, outside of `skip`.
pub fn picture_changed(before: &[u8], again: &[u8], after: &[u8], width: usize, skip: Option<(usize, usize)>) -> bool {
    const BLOCK: usize = 8;
    if before.len() != after.len() || again.len() != after.len() || width == 0 {
        return false;
    }
    let height = after.len() / width;
    let differs = |a: &[u8], b: &[u8], bx: usize, by: usize| {
        let mut sum = 0u32;
        let mut n = 0u32;
        for y in by * BLOCK..((by + 1) * BLOCK).min(height) {
            for x in bx * BLOCK..((bx + 1) * BLOCK).min(width) {
                sum += u32::from(a[y * width + x].abs_diff(b[y * width + x]));
                n += 1;
            }
        }
        n > 0 && sum / n >= 6
    };
    let mut changed = 0;
    for by in 0..height.div_ceil(BLOCK) {
        for bx in 0..width.div_ceil(BLOCK) {
            // The button itself lights up under the pointer.
            let near = skip.is_some_and(|(x, y)| (x / BLOCK).abs_diff(bx) <= 3 && (y / BLOCK).abs_diff(by) <= 2);
            if !near && !differs(before, again, bx, by) && differs(again, after, bx, by) {
                changed += 1;
            }
        }
    }
    // One place may be the blinking caret.
    changed >= 3
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thing(key: u64, role: &str, name: &str) -> Thing {
        Thing {
            key,
            role: role.into(),
            subrole: String::new(),
            names: if name.is_empty() { vec![] } else { vec![name.into()] },
            value: Value::None,
            rect: Rect { x: 0., y: 0., w: 10., h: 10. },
            enabled: true,
            secure: false,
            window: 0,
            parent: None,
            web: false,
        }
    }
    fn view(things: Vec<Thing>) -> View {
        View { windows: vec![Window { key: 1, title: "Plan".into(), modal: false }], things, focused: None, complete: true }
    }
    fn click(view: &View, name: &str) -> Option<Choice> {
        choose(view, &Intent::Click { name: name.into() })
    }
    fn typed(len: usize) -> Value {
        Value::Field { hash: len as u64, len }
    }

    #[test]
    fn one_exact_name_is_chosen_and_anything_else_goes_to_an_agent() {
        let v = view(vec![thing(1, "AXButton", "Zapisz jako…"), thing(2, "AXButton", "Zapisz"), thing(3, "AXStaticText", "Zapisz")]);
        assert_eq!(click(&v, "zapisz"), Some(Choice::Do(1)));
        assert_eq!(click(&v, "Zapisz jako"), Some(Choice::Do(0)));
        assert_eq!(click(&v, "zapis"), None, "nearly is a guess");
        assert_eq!(click(&v, "Wyślij"), None);
        let two = view(vec![thing(1, "AXButton", "Usuń"), thing(2, "AXLink", "usun")]);
        assert_eq!(click(&two, "Usuń"), None);
        let mut cut = v.clone();
        cut.complete = false;
        assert_eq!(click(&cut, "zapisz"), None, "the second one may be in the part that was not read");
    }

    #[test]
    fn a_button_inside_a_link_is_one_thing_and_a_greyed_one_is_not_pressed() {
        let mut inner = thing(2, "AXButton", "Oferta");
        inner.parent = Some(0);
        assert_eq!(click(&view(vec![thing(1, "AXLink", "Oferta"), inner]), "oferta"), Some(Choice::Do(1)));
        let mut grey = thing(1, "AXButton", "Oferta");
        grey.enabled = false;
        assert_eq!(click(&view(vec![grey.clone()]), "oferta"), None);
        assert_eq!(click(&view(vec![grey, thing(2, "AXButton", "Oferta")]), "oferta"), None);
    }

    #[test]
    fn text_goes_to_the_focused_field_or_an_empty_named_one_and_never_to_a_password() {
        let mut name = thing(1, "AXTextField", "Imię:");
        name.value = typed(0);
        let mut full = thing(2, "AXTextField", "Miasto");
        full.value = typed(6);
        let mut secret = thing(3, "AXTextField", "Hasło");
        secret.secure = true;
        let mut v = view(vec![name, full, secret]);
        let into = |v: &View, field: Option<&str>| choose(v, &Intent::Type { text: "x".into(), field: field.map(Into::into) });
        assert_eq!(into(&v, Some("imię")), Some(Choice::Do(0)));
        assert_eq!(into(&v, Some("miasto")), None, "it is not empty");
        assert_eq!(into(&v, Some("hasło")), Some(Choice::Refuse(Refusal::Password)));
        assert_eq!(into(&v, None), None, "nothing has the caret");
        v.focused = Some(1);
        assert_eq!(into(&v, None), Some(Choice::Do(1)));
        v.focused = Some(2);
        assert_eq!(into(&v, None), Some(Choice::Refuse(Refusal::Password)));
        assert_eq!(click(&v, "hasło"), None);
    }

    fn tab(key: u64, name: &str, parent: Option<usize>, on: bool, web: bool) -> Thing {
        Thing { subrole: "AXTabButton".into(), parent, value: Value::State(on.into()), web, ..thing(key, "AXRadioButton", name) }
    }
    #[test]
    fn tabs_of_the_window_come_before_those_of_a_page_and_two_rows_are_a_question() {
        let to = |v: &View, step| choose(v, &Intent::Tab { step: Some(step), name: None });
        let own = [thing(9, "AXTabGroup", ""), tab(1, "A", Some(0), false, false), tab(2, "B", Some(0), true, false)];
        let v = view(own.to_vec());
        assert_eq!(to(&v, Step::Next), Some(Choice::Do(1)), "after the last comes the first");
        assert_eq!(to(&v, Step::Previous), Some(Choice::Do(1)));
        assert_eq!(choose(&v, &Intent::Tab { step: None, name: Some("b".into()) }), Some(Choice::Do(2)));
        let mut both = own.to_vec();
        both.extend([thing(8, "AXTabGroup", ""), tab(3, "C", Some(3), true, true), tab(4, "D", Some(3), false, true)]);
        assert_eq!(to(&view(both.clone()), Step::Next), Some(Choice::Do(1)));
        both.iter_mut().for_each(|t| t.web = false);
        assert_eq!(to(&view(both), Step::Next), None);
        assert_eq!(to(&view(own[..2].to_vec()), Step::Next), None, "a single tab");
    }

    #[test]
    fn what_cannot_be_taken_back_is_asked_about() {
        for name in [
            "Wyślij", "Opublikuj post", "Udostępnij…", "Kup teraz", "Zapłać 20 zł", "Zamawiam z obowiązkiem zapłaty", "Usuń", "Opróżnij kosz",
            "Zainstaluj", "Zaktualizuj", "Zezwól", "Akceptuję regulamin", "Zgadzam się", "Send", "Post", "Submit order", "Pay now", "Delete all", "Install",
            "Allow once", "Accept all", "Don’t Save", "Nie zapisuj", "Potwierdź",
        ] {
            assert!(risky(&view(vec![thing(1, "AXButton", name)]), 0), "{name}");
        }
        for name in ["Zapisz", "Anuluj", "Szukaj", "Następna", "Pokaż więcej", "Postęp", "Open", "Settings", "OK"] {
            assert!(!risky(&view(vec![thing(1, "AXButton", name)]), 0), "{name}");
        }
        let v = view(vec![thing(1, "AXStaticText", "Usunąć 3 pliki?"), thing(2, "AXButton", "OK")]);
        assert!(risky(&v, 1), "the button says yes to the text above it");
    }

    fn after_press(before: &View, after: &View) -> Seen {
        seen(before, after, Some(0), &HashSet::new())
    }
    #[test]
    fn a_dead_button_a_clock_and_a_counter_are_no_proof() {
        let before = view(vec![thing(1, "AXButton", "Zapisz"), thing(2, "AXStaticText", "12:01"), thing(3, "AXStaticText", "Odsłony: 7")]);
        assert_eq!(after_press(&before, &before), Seen::default());
        let mut later = before.clone();
        later.things[1].names = vec!["12:02".into()];
        assert_eq!(after_press(&before, &later), Seen::default());
        later.things[2].names = vec!["Odsłony: 8".into()];
        assert_eq!(after_press(&before, &later), Seen { shaky: true, ..Seen::default() });
        let known = restless(&before, &later);
        assert_eq!(seen(&before, &later, Some(0), &known), Seen::default());
    }

    #[test]
    fn a_changed_value_a_new_text_a_lost_thing_and_a_window_are_proof() {
        let before = view(vec![Thing { value: Value::State(0), ..thing(1, "AXCheckBox", "Kopia") }]);
        let mut after = before.clone();
        after.things[0].value = Value::State(1);
        assert!(after_press(&before, &after).effect);
        assert!(after_press(&before, &view(vec![])).effect);

        let mut more = before.clone();
        more.things.push(thing(2, "AXStaticText", "Zapisano"));
        assert_eq!(after_press(&before, &more), Seen { effect: true, ..Seen::default() });
        more.things.push(thing(3, "AXStaticText", "Błąd: brak połączenia"));
        assert_eq!(after_press(&before, &more).problem.as_deref(), Some("Błąd: brak połączenia"));

        let mut asked = before.clone();
        asked.windows.push(Window { key: 2, title: String::new(), modal: true });
        asked.things.push(Thing { window: 1, ..thing(4, "AXStaticText", "Zastąpić plik?") });
        assert_eq!(after_press(&before, &asked).dialog.as_deref(), Some("Zastąpić plik?"));

        // Half of the window was not read this time: that is not a change.
        let cut = View { things: vec![], complete: false, ..before.clone() };
        assert!(!after_press(&before, &cut).effect);
    }

    #[test]
    fn only_the_changed_part_of_a_text_is_put_back() {
        let part = |a: &str, b: &str| {
            let (at, was, now) = changed_part(a, b);
            (at, String::from_utf16(&was).unwrap(), String::from_utf16(&now).unwrap())
        };
        assert_eq!(part("Ala kota", "Ala ma kota"), (4, String::new(), "ma ".into()));
        assert_eq!(part("", "abc"), (0, String::new(), "abc".into()));
        assert_eq!(part("aa", "aaa"), (2, String::new(), "a".into()));
        assert_eq!(part("x😀y", "x😁y"), (1, "😀".into(), "😁".into()));
    }

    #[test]
    fn a_picture_counts_only_where_it_was_still_and_away_from_the_pointer() {
        let still = vec![0u8; 64 * 64];
        let mut now = still.clone();
        now[..64 * 16].fill(200);
        assert!(picture_changed(&still, &still, &now, 64, None));
        assert!(!picture_changed(&still, &now, &now, 64, None));
        // It was already moving there.
        assert!(!picture_changed(&now, &still, &now, 64, None));
        let mut spot = still.clone();
        for y in 24..40 {
            spot[y * 64 + 24..y * 64 + 40].fill(200);
        }
        assert!(!picture_changed(&still, &still, &spot, 64, Some((32, 32))));
    }
}
