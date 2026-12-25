//! The rules of quick commands: what a name means on the screen, what must be
//! asked about, and what a step has visibly changed. Works on a picture of the
//! controls (`View`), so it needs neither macOS nor a window.
use crate::screen::frame::Rect;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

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
/// (`quickCommands.ts`). What it means on the screen is decided here.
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
    /// Names of applications for the halves of the screen.
    Arrange { left: Option<String>, right: Option<String> },
    /// A control chosen by its number on the screen; only the core makes it.
    #[serde(skip)]
    Nth,
}

/// The window the numbers go on: one that waits for an answer, else the one with the keyboard, else the front one.
pub fn front_window(view: &View) -> usize {
    let modal = view.windows.iter().rposition(|window| window.modal);
    modal.or_else(|| view.focused.map(|i| view.things[i].window)).unwrap_or(0)
}

/// What gets a number in that window: everything that takes a press or words, in reading order.
pub fn pressable(view: &View, window: usize) -> Vec<usize> {
    let middle = |i: usize| {
        let r = view.things[i].rect;
        (r.x + r.w / 2., r.y + r.h / 2.)
    };
    let mut found: Vec<usize> = Vec::new();
    for (i, thing) in view.things.iter().enumerate() {
        let fits = thing.window == window && thing.enabled && thing.rect.w >= 4. && thing.rect.h >= 4.;
        if !fits || !(is_pressed(thing) || is_field(thing)) {
            continue;
        }
        // A button inside a link stands where the link does: one number is enough.
        let (x, y) = middle(i);
        if found.iter().all(|&other| (middle(other).0 - x).abs() > 6. || (middle(other).1 - y).abs() > 6.) {
            found.push(i);
        }
    }
    found.sort_by_key(|&i| ((middle(i).1 / 24.) as i64, middle(i).0 as i64));
    found
}

/// One control or text of a window, as it is told to an agent that gets no picture.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct Listed {
    pub role: &'static str,
    /// As the window shows it, cut short; empty for a control without a name.
    pub name: String,
    /// "on", "off", "empty", "filled", "disabled" or "password"; otherwise empty. Never what stands in a field.
    pub state: &'static str,
    /// On the desktop, in points.
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Longer lines are cut: a list tells what is where, not what a document says.
const NAME_CHARS: usize = 120;

/// The controls and texts of a window in reading order, at most `most`; false when not all of them.
pub fn listed(view: &View, window: usize, most: usize) -> (Vec<Listed>, bool) {
    let mut found: Vec<&Thing> = view
        .things
        .iter()
        .filter(|thing| thing.window == window && thing.rect.w >= 4. && thing.rect.h >= 4.)
        .filter(|thing| {
            is_pressed(thing) || is_field(thing) || !thing.names.is_empty() && matches!(thing.role.as_str(), "AXStaticText" | "AXHeading" | "AXImage" | "AXSlider")
        })
        .collect();
    let line = |thing: &Thing| ((thing.rect.y + thing.rect.h / 2.) / 24.) as i64;
    found.sort_by_key(|thing| (line(thing), thing.rect.x as i64));
    // A text that only repeats the control it lies on says nothing more.
    let repeats = |text: &Thing| {
        text.role == "AXStaticText"
            && found.iter().any(|other| {
                other.role != "AXStaticText" && other.names.first() == text.names.first() && within(&text.rect, &other.rect)
            })
    };
    let kept: Vec<&Thing> = found.iter().copied().filter(|thing| !repeats(thing)).collect();
    let all = kept.len() <= most;
    let items = kept
        .into_iter()
        .take(most)
        .map(|thing| {
            let role = match thing.role.as_str() {
                "AXButton" | "AXDisclosureTriangle" => "button",
                "AXLink" => "link",
                "AXMenuItem" | "AXMenuButton" | "AXPopUpButton" => "menu",
                "AXCheckBox" => "checkbox",
                "AXRadioButton" if !is_tab(thing) => "radio",
                "AXRadioButton" | "AXTab" => "tab",
                "AXSwitch" => "switch",
                "AXStaticText" => "text",
                "AXHeading" => "heading",
                "AXImage" => "image",
                "AXSlider" => "slider",
                _ => "field",
            };
            let chosen = matches!(role, "checkbox" | "radio" | "tab" | "switch");
            let state = match &thing.value {
                _ if thing.secure => "password",
                _ if !thing.enabled => "disabled",
                Value::State(n) if chosen => {
                    if *n == 0 { "off" } else { "on" }
                }
                Value::Field { len: 0, .. } => "empty",
                Value::Field { .. } => "filled",
                _ => "",
            };
            let name = thing.names.first().map(|n| n.split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
            let Rect { x, y, w, h } = thing.rect;
            Listed { role, name: name.chars().take(NAME_CHARS).collect(), state, x, y, w, h }
        })
        .collect();
    (items, all)
}

fn within(inner: &Rect, outer: &Rect) -> bool {
    let (x, y) = (inner.x + inner.w / 2., inner.y + inner.h / 2.);
    x >= outer.x && x <= outer.x + outer.w && y >= outer.y && y <= outer.y + outer.h
}

/// Which of the six parts of a window a point lies in, counted 1 to 6, three in a row.
pub fn part_of((x, y): (f64, f64), area: Rect) -> u8 {
    let column = ((x - area.x) * 3. / area.w).floor().clamp(0., 2.);
    let row = ((y - area.y) * 2. / area.h).floor().clamp(0., 1.);
    (row * 3. + column) as u8 + 1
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

/// Why Desk asks first, whatever the person has chosen for ordinary steps.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Send,
    Publish,
    Buy,
    Delete,
    /// Installing, giving consent, signing out.
    Other,
    /// Nobody can tell what it does.
    Unnamed,
}

/// The beginnings of words, in Polish and in English.
const STARTS: &[(Kind, &[&str])] = &[
    (Kind::Send, &["wysl", "wysyl", "przeslij", "przesyl", "udostep", "zglos", "send", "share", "submit", "tweet"]),
    (Kind::Publish, &["opublik", "publik", "publish"]),
    (
        Kind::Buy,
        &[
            "kup", "zaplac", "zaplat", "oplac", "plac", "zamow", "zamaw", "przelej", "przelew", "subskryb", "buy", "pay", "purchas",
            "checkout", "order", "subscri", "transfer", "donat",
        ],
    ),
    (
        Kind::Delete,
        &[
            "usun", "usuw", "skasuj", "skasow", "kasuj", "kasow", "wyczysc", "oprozni", "odrzuc", "zresetuj", "zresetow",
            "resetuj", "resetow", "wymaz", "delet", "remov",
            "eras", "discard", "trash", "clear", "empty", "reset", "zastap", "nadpisz", "replac", "overwrit",
        ],
    ),
    (
        Kind::Other,
        &[
            "instal", "zainstal", "odinstal", "uninstal", "aktualiz", "zaktualiz", "uaktualn", "updat", "upgrad", "zezw", "pozwol",
            "akcept", "zaakcept", "zatwierdz", "potwierdz", "zgadzam", "zgod", "zgadz", "autoryz", "upowazn", "allow", "accept",
            "approv", "agree", "grant", "authori", "confirm", "consent", "permit", "wyloguj",
        ],
    ),
];
const WORDS: &[(Kind, &str)] = &[
    (Kind::Publish, "post"),
    (Kind::Delete, "nie zapisuj"),
    (Kind::Delete, "don t save"),
    (Kind::Delete, "bez zapisywania"),
    (Kind::Delete, "do kosza"),
    (Kind::Other, "sign out"),
    (Kind::Other, "log out"),
];
/// Says yes to whatever stands above it.
const PLAIN_YES: &[&str] =
    &["ok", "okej", "tak", "yes", "dalej", "next", "kontynuuj", "continue", "gotowe", "done", "zakoncz", "finish", "wykonaj", "proceed"];

pub fn words_risk(text: &str) -> Option<Kind> {
    let text = norm(text);
    let spaced = format!(" {text} ");
    WORDS
        .iter()
        .find(|(_, words)| spaced.contains(&format!(" {words} ")))
        .map(|(kind, _)| *kind)
        .or_else(|| {
            text.split(' ')
                .find_map(|word| STARTS.iter().find(|(_, starts)| starts.iter().any(|start| word.starts_with(start))).map(|(kind, _)| *kind))
        })
}

fn any_risk<'a>(texts: impl IntoIterator<Item = &'a str>) -> Option<Kind> {
    texts.into_iter().find_map(words_risk)
}

fn plain_yes(names: &[String]) -> bool {
    names.iter().any(|name| PLAIN_YES.contains(&norm(name).as_str()))
}

/// A button that is about to be pressed: by its name, by what it says yes to,
/// or because it has none. `around`: the texts of its window, None when they
/// were not all read.
fn of_button(names: &[String], around: Option<&[String]>) -> Option<Kind> {
    any_risk(names.iter().map(String::as_str))
        .or_else(|| {
            let above = || around.map_or(Some(Kind::Unnamed), |texts| any_risk(texts.iter().map(String::as_str)));
            plain_yes(names).then(above).flatten()
        })
        .or_else(|| names.iter().all(|name| norm(name).is_empty()).then_some(Kind::Unnamed))
}

/// A control by name or number: why Desk asks before it presses this one.
pub fn risky(view: &View, target: usize) -> Option<Kind> {
    let thing = &view.things[target];
    if is_field(thing) {
        return None;
    }
    let around: Vec<String> =
        view.texts_of(thing.window).chain([view.windows[thing.window].title.as_str()]).map(Into::into).collect();
    of_button(&thing.names, view.complete.then_some(around.as_slice()))
}

/// How long a yes to a risky step holds.
pub const SURE: Duration = Duration::from_secs(30);

/// What a person who is asked about something in a window has in front of them.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Asked {
    pub window: u64,
    pub title: String,
    /// What can be read and what is filled in or chosen, in this window and in every sheet and dialog that waits
    /// for an answer. Buttons and links are left out: many come and go under the pointer.
    pub texts: Vec<String>,
}

fn read_in(view: &View, window: usize) -> impl Iterator<Item = String> {
    view.things.iter().filter(move |t| t.window == window).filter_map(|t| {
        let name = t.names.first().map_or("", String::as_str);
        match &t.value {
            // The hash, so that what stands in a field is not copied around.
            Value::Field { hash, len } => Some(format!("{name}={hash}:{len}")),
            Value::State(state) => Some(format!("{name}={state}")),
            Value::Text(text) => Some(format!("{name}={text}")),
            // A button with a menu shows what is chosen in it, such as who sends.
            _ => matches!(t.role.as_str(), "AXStaticText" | "AXHeading" | "AXImage" | "AXMenuButton").then(|| name.to_string()),
        }
    })
}

/// None when not everything was read, or a field does not tell what stands in it: nobody can say what was there.
pub fn asked(view: &View, window: usize) -> Option<Asked> {
    let looked_at = |i: usize| i == window || view.windows[i].modal;
    let blind = view.things.iter().any(|t| looked_at(t.window) && matches!(t.value, Value::Field { hash: 0, .. }));
    (view.complete && !blind).then(|| {
        let mut texts: Vec<String> = read_in(view, window).collect();
        for (i, other) in view.windows.iter().enumerate().filter(|(i, other)| *i != window && other.modal) {
            texts.push(other.title.clone());
            texts.extend(read_in(view, i));
        }
        Asked { window: view.windows[window].key, title: view.windows[window].title.clone(), texts }
    })
}

/// Whether a yes that was given about `then` holds for what is there `now`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Still {
    Yes,
    /// Another window, title or text: it has to be asked again.
    Changed,
    /// The same, but the yes is too old.
    Late,
    /// What is there now was not read to the end.
    Unread,
}

pub fn still(then: Option<&Asked>, now: Option<&Asked>, waited: Duration) -> Still {
    match (then, now) {
        (_, None) => Still::Unread,
        (Some(then), Some(now)) if then == now => {
            if waited > SURE { Still::Late } else { Still::Yes }
        }
        _ => Still::Changed,
    }
}

/// One element of those that lie under the pointer.
#[derive(Debug, Default)]
pub struct Under {
    pub role: String,
    pub names: Vec<String>,
    /// It takes a press.
    pub press: bool,
}

/// The element that the click presses, rather than a text or picture on it.
pub fn takes_press(under: &Under) -> bool {
    let role = under.role.as_str();
    PRESSED.contains(&role) || (under.press && !matches!(role, "AXStaticText" | "AXImage" | "AXWindow" | "AXApplication"))
}

/// A click of an agent at a place. `chain`: what is there, the deepest first; `around`: as in `of_button`.
pub fn risk_under(chain: &[Under], around: Option<&[String]>) -> Option<Kind> {
    let words = |under: &Under| any_risk(under.names.iter().map(String::as_str));
    let named = |under: &Under| under.names.iter().any(|name| !norm(name).is_empty());
    for under in chain {
        let role = under.role.as_str();
        if FIELDS.contains(&role) {
            return None;
        }
        if takes_press(under) {
            return of_button(&under.names, around);
        }
    }
    // A row of a list: the click chooses it.
    if chain.iter().any(|under| matches!(under.role.as_str(), "AXRow" | "AXCell")) {
        return chain.iter().find_map(words);
    }
    match chain.first() {
        Some(under) if matches!(under.role.as_str(), "AXStaticText" | "AXHeading") => words(under),
        Some(under) if matches!(under.role.as_str(), "AXImage" | "AXGroup") && named(under) => words(under),
        _ => Some(Kind::Unnamed),
    }
}

/// Where the keys go, and what Return would press.
#[derive(Debug, Default)]
pub struct Focused {
    pub field: bool,
    /// Of what has the keyboard.
    pub names: Vec<String>,
    pub press: bool,
    /// Of the button that Return presses in this window, when it has one.
    pub default_button: Option<Vec<String>>,
    /// The texts of the window; None when they were not all read.
    pub around: Option<Vec<String>>,
    /// Return here only looks something up or starts a new line.
    pub plain_return: bool,
    /// Inside a web page, whose names for its own fields prove nothing.
    pub web: bool,
}

/// A field whose Return sends what is in it.
const COMPOSER: &[&str] = &["wiadomo", "message", "napisz", "odpowi", "reply", "komentarz", "comment", "czat", "chat"];
/// The first words of a field of the program itself whose Return only looks something up.
const SEARCH: &[&str] = &["szukaj", "wyszukaj", "search", "pasek adresu", "adres i pasek", "address and search"];

/// A key of an agent. `key`: its name without the modifiers, lowercase.
pub fn risk_key(key: &str, cmd: bool, shift: bool, focused: Option<&Focused>) -> Option<Kind> {
    let enter = matches!(key, "return" | "enter");
    let erase = matches!(key, "backspace" | "delete");
    if cmd {
        return if erase {
            Some(Kind::Delete)
        } else if enter || (shift && key == "d") {
            Some(Kind::Send)
        } else {
            None
        };
    }
    if erase {
        return (!focused.is_some_and(|f| f.field)).then_some(Kind::Delete);
    }
    if !enter && key != "space" {
        return None;
    }
    let Some(focused) = focused else { return Some(Kind::Unnamed) };
    let around = focused.around.as_deref();
    if focused.press {
        return of_button(&focused.names, around);
    }
    if !enter {
        return None;
    }
    let composer = focused.field && focused.names.iter().any(|name| COMPOSER.iter().any(|start| norm(name).contains(start)));
    if composer {
        return Some(Kind::Send);
    }
    // Without a button that Return is known to press, nobody can tell what it
    // does: it submits forms and runs commands.
    let begins = |name: &String| {
        let name = format!("{} ", norm(name));
        SEARCH.iter().any(|words| name.starts_with(&format!("{words} ")))
    };
    let searches = focused.field && !focused.web && focused.names.iter().any(begins);
    match &focused.default_button {
        Some(names) => of_button(names, around),
        None => (!focused.plain_return && !searches).then_some(Kind::Unnamed),
    }
}

/// A text of an agent: a new line in it presses Return, a space presses the
/// button that has the keyboard.
pub fn risk_text(text: &str, focused: Option<&Focused>) -> Option<Kind> {
    let enter = text.contains(['\n', '\r']);
    // After a tab nobody knows where the rest lands.
    if text.contains('\t') && (enter || text.contains(' ')) {
        return Some(Kind::Send);
    }
    if enter {
        return risk_key("return", false, false, focused);
    }
    let space = text.contains(' ') && !focused.is_some_and(|f| !f.press);
    if space { risk_key("space", false, false, focused) } else { None }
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
    fn a_window_is_listed_without_what_stands_in_its_fields() {
        let at = |key, role: &str, name: &str, x: f64, y: f64| Thing { rect: Rect { x, y, w: 80., h: 20. }, ..thing(key, role, name) };
        let field = Thing { value: typed(7), ..at(3, "AXTextField", "Imię", 0., 60.) };
        let password = Thing { secure: true, value: typed(9), ..at(4, "AXTextField", "Hasło", 0., 90.) };
        let box_ = Thing { value: Value::State(1), ..at(5, "AXCheckBox", "Pamiętaj", 0., 120.) };
        let grey = Thing { enabled: false, ..at(6, "AXButton", "Wyślij", 100., 0.) };
        let shown = view(vec![
            grey,
            at(1, "AXButton", "Zapisz", 0., 0.),
            // The label of the button itself is not a second line.
            at(2, "AXStaticText", "Zapisz", 0., 0.),
            at(7, "AXStaticText", "Dzień dobry,\n   przyjedziemy  w środę", 0., 30.),
            field,
            password,
            box_,
            Thing { window: 1, ..at(8, "AXButton", "Inne okno", 0., 0.) },
            at(9, "AXRow", "Wiersz", 0., 150.),
        ]);
        let (items, all) = listed(&shown, 0, 20);
        assert!(all);
        let told: Vec<(&str, &str, &str)> = items.iter().map(|i| (i.role, i.name.as_str(), i.state)).collect();
        assert_eq!(
            told,
            [
                ("button", "Zapisz", ""),
                ("button", "Wyślij", "disabled"),
                ("text", "Dzień dobry, przyjedziemy w środę", ""),
                ("field", "Imię", "filled"),
                ("field", "Hasło", "password"),
                ("checkbox", "Pamiętaj", "on"),
            ]
        );
        let (cut, all) = listed(&shown, 0, 2);
        assert_eq!((cut.len(), all), (2, false));
    }

    #[test]
    fn a_yes_holds_for_the_same_window_and_texts_and_not_for_long() {
        let said = |text: &str| thing(2, "AXStaticText", text);
        let shown = |texts: &str| view(vec![thing(1, "AXButton", "OK"), said(texts)]);
        let then = asked(&shown("Zapisać?"), 0);
        let after = |now: &View, waited: u64| still(then.as_ref(), asked(now, 0).as_ref(), Duration::from_secs(waited));
        assert_eq!(after(&shown("Zapisać?"), 5), Still::Yes);

        // The same button at the same place, in another window.
        let mut other = shown("Zapisać?");
        other.windows[0].key = 9;
        assert_eq!(after(&other, 5), Still::Changed);
        let mut renamed = shown("Zapisać?");
        renamed.windows[0].title = "Kosz".into();
        assert_eq!(after(&renamed, 5), Still::Changed);
        assert_eq!(after(&shown("Usunąć wszystko?"), 5), Still::Changed);
        // A sheet that has come over the window.
        let mut sheet = shown("Zapisać?");
        sheet.windows.push(Window { key: 3, title: String::new(), modal: true });
        sheet.things.push(Thing { window: 1, ..said("Usunąć wszystko?") });
        assert_eq!(after(&sheet, 5), Still::Changed);
        // What is filled in or chosen is what the question was about too.
        let filled = |value: Value| {
            let mut v = shown("Zapisać?");
            v.things.push(Thing { value, ..thing(4, "AXTextField", "Do") });
            asked(&v, 0)
        };
        assert_eq!(still(filled(typed(4)).as_ref(), filled(typed(9)).as_ref(), Duration::ZERO), Still::Changed);
        assert_eq!(still(filled(Value::State(0)).as_ref(), filled(Value::State(1)).as_ref(), Duration::ZERO), Still::Changed);
        assert_eq!(filled(Value::Field { hash: 0, len: 7 }), None, "a field that does not tell what stands in it");
        // A button that shows itself under the pointer changes nothing.
        let mut hover = shown("Zapisać?");
        hover.things.push(thing(5, "AXButton", "Więcej"));
        assert_eq!(after(&hover, 5), Still::Yes);

        assert_eq!(after(&shown("Zapisać?"), 30), Still::Yes);
        assert_eq!(after(&shown("Zapisać?"), 31), Still::Late);
        let mut cut = shown("Zapisać?");
        cut.complete = false;
        assert_eq!(after(&cut, 5), Still::Unread);
        // What was not read when the question was asked is asked about again.
        assert_eq!(still(None, then.as_ref(), Duration::ZERO), Still::Changed);
    }

    #[test]
    fn numbers_go_on_what_can_be_pressed_in_the_front_window_in_reading_order() {
        let at = |key, role: &str, x, y| Thing { rect: Rect { x, y, w: 40., h: 20. }, ..thing(key, role, "a") };
        let v = view(vec![
            at(1, "AXButton", 300., 10.),
            at(2, "AXLink", 10., 12.),
            at(3, "AXButton", 11., 13.),
            at(4, "AXStaticText", 100., 10.),
            at(5, "AXTextField", 10., 200.),
            Thing { enabled: false, ..at(6, "AXButton", 10., 400.) },
            Thing { window: 1, ..at(7, "AXButton", 10., 500.) },
        ]);
        assert_eq!(pressable(&v, 0), [1, 0, 4], "the button inside the link gets no number of its own");
        assert_eq!(front_window(&v), 0);
        let mut asking = v.clone();
        asking.windows.push(Window { key: 2, title: "Usunąć?".into(), modal: true });
        assert_eq!(front_window(&asking), 1);
        let area = Rect { x: 100., y: 50., w: 900., h: 600. };
        assert_eq!(part_of((101., 51.), area), 1);
        assert_eq!(part_of((999., 51.), area), 3);
        assert_eq!(part_of((500., 640.), area), 5);
        assert_eq!(part_of((2000., 2000.), area), 6, "what sticks out belongs to the nearest part");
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
        let asked = |name: &str| risky(&view(vec![thing(1, "AXButton", name)]), 0);
        for (kind, names) in [
            (Kind::Send, &["Wyślij", "Udostępnij…", "Send", "Submit", "Prześlij plik"][..]),
            (Kind::Publish, &["Opublikuj", "Opublikuj post", "Post", "Publish"][..]),
            (Kind::Buy, &["Kup teraz", "Kupuję i płacę", "Zapłać 20 zł", "Zamawiam z obowiązkiem zapłaty", "Pay now", "Place order"][..]),
            (Kind::Delete, &["Usuń na zawsze", "Opróżnij kosz", "Delete all", "Don’t Save", "Nie zapisuj", "Przenieś do kosza"][..]),
            (Kind::Other, &["Zainstaluj", "Zezwól", "Akceptuję regulamin", "Accept all", "Potwierdź", "Sign out"][..]),
        ] {
            for name in names {
                assert_eq!(asked(name), Some(kind), "{name}");
            }
        }
        for name in ["Zapisz", "Anuluj", "Szukaj", "Następna", "Pokaż więcej", "Postęp", "Open", "Settings", "OK"] {
            assert_eq!(asked(name), None, "{name}");
        }
        let v = view(vec![thing(1, "AXStaticText", "Usunąć 3 pliki?"), thing(2, "AXButton", "OK")]);
        assert_eq!(risky(&v, 1), Some(Kind::Delete), "the button says yes to the text above it");
        assert_eq!(risky(&view(vec![thing(1, "AXButton", "")]), 0), Some(Kind::Unnamed));
        assert_eq!(risky(&view(vec![thing(1, "AXTextField", "")]), 0), None, "a field is not pressed");
    }

    #[test]
    fn a_click_of_an_agent_is_judged_by_what_lies_under_it() {
        let under = |role: &str, name: &str, press| Under { role: role.into(), names: if name.is_empty() { vec![] } else { vec![name.into()] }, press };
        let at = |chain: &[Under]| risk_under(chain, Some(&[]));
        assert_eq!(at(&[under("AXStaticText", "Wyślij", false), under("AXButton", "Wyślij", true)]), Some(Kind::Send));
        assert_eq!(at(&[under("AXImage", "", false), under("AXButton", "", true)]), Some(Kind::Unnamed));
        assert_eq!(at(&[under("AXGroup", "Usuń konto", true)]), Some(Kind::Delete), "a part of a page that takes a press");
        assert_eq!(at(&[under("AXButton", "Zapisz", true)]), None);
        assert_eq!(at(&[under("AXTextArea", "", false)]), None);
        assert_eq!(at(&[under("AXStaticText", "Przepis na chleb", false), under("AXWebArea", "", false)]), None);
        assert_eq!(at(&[under("AXStaticText", "faktura.pdf", false), under("AXRow", "", false)]), None);
        for blind in [&[][..], &[under("AXGroup", "", false)], &[under("AXWindow", "Gra", false)], &[under("AXImage", "", false)]] {
            assert_eq!(at(blind), Some(Kind::Unnamed), "{blind:?}");
        }
        let ok = [under("AXButton", "OK", true)];
        assert_eq!(risk_under(&ok, Some(&["Opróżnić kosz?".into()])), Some(Kind::Delete));
        assert_eq!(risk_under(&ok, None), Some(Kind::Unnamed), "what it says yes to was not all read");
    }

    #[test]
    fn a_key_that_sends_or_deletes_is_asked_about() {
        let field = |name: &str| Focused { field: true, names: vec![name.into()], ..Focused::default() };
        let message = field("Napisz wiadomość");
        let search = field("Szukaj");
        let list = Focused::default();
        let dialog = Focused { default_button: Some(vec!["Usuń".into()]), ..Focused::default() };
        let button = Focused { press: true, names: vec!["Kup".into()], ..Focused::default() };
        let about = Some(vec!["Usunąć konto?".to_string()]);
        let yes = Focused { press: true, names: vec!["OK".into()], around: about.clone(), ..Focused::default() };
        let default_yes = Focused { default_button: Some(vec!["OK".into()]), around: about, ..Focused::default() };
        let nameless = Focused { default_button: Some(vec![]), around: Some(vec![]), ..Focused::default() };
        assert_eq!(risk_key("return", false, false, Some(&yes)), Some(Kind::Delete));
        assert_eq!(risk_key("return", false, false, Some(&default_yes)), Some(Kind::Delete));
        assert_eq!(risk_key("return", false, false, Some(&nameless)), Some(Kind::Unnamed));
        assert_eq!(risk_key("space", false, false, None), Some(Kind::Unnamed));
        assert_eq!(risk_text("kup to", Some(&button)), Some(Kind::Buy), "the space presses it");
        assert_eq!(risk_text("kup to", Some(&search)), None);
        assert_eq!(risk_text("dwa słowa", None), Some(Kind::Unnamed));
        assert_eq!(risk_text("słowo", None), None);
        let key = |k: &str, focused| risk_key(k, false, false, focused);
        let enter = |focused: Focused| risk_key("return", false, false, Some(&focused));
        assert_eq!(enter(field("Aa")), Some(Kind::Unnamed), "a chat or a form nobody named");
        assert_eq!(enter(field("Adres dostawy")), Some(Kind::Unnamed), "Return submits the form");
        assert_eq!(enter(field("Adres i pasek wyszukiwania")), None);
        assert_eq!(enter(Focused { web: true, ..field("Szukaj") }), Some(Kind::Unnamed), "a page names its own fields");
        assert_eq!(enter(field("Searchable comment")), Some(Kind::Send), "a whole word, not its beginning");
        assert_eq!(enter(Focused { plain_return: true, ..field("") }), None, "a new line in a note");
        assert_eq!(risk_text("ls\n", Some(&field(""))), Some(Kind::Unnamed), "a terminal runs the line");
        assert_eq!(key("return", Some(&message)), Some(Kind::Send));
        assert_eq!(key("return", Some(&search)), None);
        assert_eq!(key("return", Some(&dialog)), Some(Kind::Delete));
        assert_eq!(key("space", Some(&button)), Some(Kind::Buy));
        assert_eq!(key("return", None), Some(Kind::Unnamed), "nobody can tell what Return does");
        assert_eq!(key("delete", Some(&list)), Some(Kind::Delete));
        assert_eq!(key("delete", Some(&search)), None, "it rubs out a letter");
        assert_eq!(key("down", None), None);
        assert_eq!(risk_key("backspace", true, false, Some(&search)), Some(Kind::Delete));
        assert_eq!(risk_key("return", true, false, Some(&search)), Some(Kind::Send));
        assert_eq!(risk_key("d", true, true, None), Some(Kind::Send));
        assert_eq!(risk_key("t", true, false, None), None);
        assert_eq!(risk_text("dzień dobry", Some(&message)), None);
        assert_eq!(risk_text("dzień dobry\n", Some(&message)), Some(Kind::Send));
        assert_eq!(risk_text("a\tb\n", Some(&search)), Some(Kind::Send));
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
}
