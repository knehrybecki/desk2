//! Finds, does, checks and takes back one step in one application. It knows
//! nothing about Desk: the caller says which application, and `check` whether
//! it may still act.
use super::{
    apps,
    judge::{self, Choice, Intent, MenuItem, Refusal, Seen, Still, Value, View, Way},
    tree::{self, Held, Tree},
    volume::Sound,
    windows::{self, Put, Side},
};
use crate::screen::{ax::Node, frame::Rect};
use core_foundation::{base::TCFType, boolean::CFBoolean, string::CFString};
use serde::Serialize;
use std::{
    collections::HashSet,
    path::PathBuf,
    time::{Duration, Instant},
};

pub type Check<'a> = &'a dyn Fn() -> Result<(), String>;

const READ: Duration = Duration::from_millis(1500);
const TICK: Duration = Duration::from_millis(30);
/// How long an effect may take.
const SOON: Duration = Duration::from_millis(1200);
const PAGE: Duration = Duration::from_millis(2500);

/// The loudspeaker; tests have their own.
pub trait Speaker {
    fn now(&self) -> Option<Sound>;
    fn set(&self, to: Sound) -> bool;
}

pub struct App {
    pub node: Node,
    pub name: String,
}
impl App {
    pub fn of(pid: i32, name: String) -> Option<Self> {
        Some(Self { node: Node::application(pid)?.answer_within(0.5), name })
    }
    pub fn read(&self) -> Tree {
        self.read_within(READ)
    }
    pub fn read_within(&self, most: Duration) -> Tree {
        tree::read(&self.node, most)
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// The effect is there to see.
    Done,
    /// The effect is there, and the person has to look at it: a question, an error.
    Look,
    /// It was done, and nothing shows that it worked.
    Unsure,
    /// The screen is not what it was: nothing was done.
    Gone,
}
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Report {
    pub state: State,
    pub text: String,
}
impl Report {
    pub fn new(state: State, text: impl Into<String>) -> Self {
        Self { state, text: text.into() }
    }
    fn gone() -> Self {
        Self::new(State::Gone, tr!("Ekran się zmienił. Nic nie wykonano.", "The screen has changed. Nothing was done."))
    }
    fn unread() -> Self {
        Self::new(
            State::Gone,
            tr!("Nie widzę całego okna, więc po zgodzie nie klikam. Kliknij samodzielnie.", "I cannot see the whole window, so I do not click on a yes. Click it yourself."),
        )
    }
    /// Never repeated by itself: it may have worked.
    pub fn unsure(what: &str) -> Self {
        Self::new(State::Unsure, tr!(format!("Nie udało się potwierdzić: {what}."), format!("Could not confirm: {what}.")))
    }
}

/// How one step is taken back.
pub enum Back {
    Field { node: Held, before: String, after: String },
    Check { node: Held, before: i64, after: i64 },
    /// `was` was chosen before `now`: tabs, radio buttons.
    Pick { was: Held, now: Held },
    Scroll { area: Held, before: f64, after: f64 },
    Window { app: Held, node: Held, contents: Vec<String> },
    NewTab { app: Held, title: String, count: usize },
    Volume { before: Sound, after: Sound },
    App { path: PathBuf, new: bool, previous: Option<i32>, windows: Vec<String> },
    Never,
}
/// One step that was done, with its name for the person.
pub struct Did {
    pub what: String,
    pub back: Back,
}
fn did(what: impl Into<String>, back: Back) -> Did {
    Did { what: what.into(), back }
}

pub struct Plan {
    pub intent: Intent,
    pub label: String,
    /// Desk asks about it even when it asks about nothing else.
    pub risk: Option<judge::Kind>,
    /// The middle of the control.
    pub at: Option<(f64, f64)>,
    pub window: String,
    target: Option<usize>,
    tree: Option<Tree>,
    app: Option<PathBuf>,
    /// Which applications go to which half, and of what.
    pub sides: Vec<Put>,
    pub area: Option<Rect>,
    /// What the person has in front of them when they are asked, and since when.
    seen: Option<judge::Asked>,
    since: Instant,
}
/// A risky step that was agreed to is not what is there now, or the yes is old: this is to be asked instead.
pub struct Ask {
    pub plan: Box<Plan>,
    pub late: bool,
}
pub enum Found {
    Plan(Box<Plan>),
    /// Certain, and not possible or not allowed: no agent should try either.
    Refused(String),
}

fn middle(r: &Rect) -> (f64, f64) {
    ((r.x + r.w / 2.).round(), (r.y + r.h / 2.).round())
}
fn quoted(name: &str) -> String {
    let short: String = name.chars().take(60).collect();
    format!("„{short}”")
}
fn name_of(view: &View, i: usize) -> String {
    view.things[i].names.first().cloned().unwrap_or_default()
}
fn field_name(name: &str) -> String {
    let name = name.trim_end_matches([':', '*', ' ']);
    if name.is_empty() {
        tr!("tekst w polu", "text in the field").into()
    } else {
        tr!(format!("tekst w polu {}", quoted(name)), format!("text in the field {}", quoted(name)))
    }
}

const NEW_TAB: &[&str] = &["nowa karta", "new tab", "nowa karta w oknie"];
const CLOSE_TAB: &[&str] = &["zamknij karte", "close tab"];
const BACK: &[&str] = &["wstecz", "back"];
const FORWARD: &[&str] = &["do przodu", "dalej", "forward"];

fn plan(intent: &Intent, label: String) -> Plan {
    let (target, tree, app, at, area) = (None, None, None, None, None);
    let (seen, since) = (None, Instant::now());
    Plan { intent: intent.clone(), label, risk: None, at, window: String::new(), target, tree, app, sides: vec![], area, seen, since }
}

/// The plan for one control of a window that was just read.
fn on(tree: Tree, i: usize, intent: &Intent, risk: Option<judge::Kind>) -> Plan {
    let thing = &tree.view.things[i];
    let (at, window) = (middle(&thing.rect), tree.view.windows[thing.window].title.clone());
    let (seen, label) = (judge::asked(&tree.view, thing.window), name_of(&tree.view, i));
    Plan { risk, at: Some(at), window, seen, target: Some(i), tree: Some(tree), ..plan(intent, label) }
}
fn sides(left: Option<&str>, right: Option<&str>) -> Option<Vec<Put>> {
    let mut sides = Vec::new();
    for (side, said) in [(Side::Left, left), (Side::Right, right)] {
        let Some(said) = said else { continue };
        let app = apps::find(said)?;
        let name = app.file_stem()?.to_string_lossy().into_owned();
        sides.push(Put { side, app, name });
    }
    // One application cannot take both halves.
    let twice = sides.len() == 2 && sides[0].app == sides[1].app;
    (!sides.is_empty() && !twice).then_some(sides)
}
fn placed(sides: &[Put]) -> String {
    let said: Vec<String> = sides
        .iter()
        .map(|one| match one.side {
            Side::Left => tr!(format!("{} po lewej", one.name), format!("{} on the left", one.name)),
            Side::Right => tr!(format!("{} po prawej", one.name), format!("{} on the right", one.name)),
        })
        .collect();
    said.join(", ")
}
fn found(plan: Plan) -> Option<Found> {
    Some(Found::Plan(Box::new(plan)))
}

/// The front window with what can be pressed in it, as it was read for the numbers.
pub struct Numbered {
    pub tree: Tree,
    pub items: Vec<usize>,
    pub area: Rect,
}

/// None: the application shows no window, or nothing in it that could be pressed.
pub fn numbered(app: &App) -> Option<Numbered> {
    let tree = app.read();
    let window = judge::front_window(&tree.view);
    let area = tree.windows.get(window)?.0.rect()?;
    let items = judge::pressable(&tree.view, window);
    (!items.is_empty()).then_some(Numbered { tree, items, area })
}

/// The plan of a click on the control that has this number.
pub fn chosen(numbered: Numbered, i: usize) -> Plan {
    let risk = judge::risky(&numbered.tree.view, i);
    on(numbered.tree, i, &Intent::Nth, risk)
}

/// None: an agent has to look.
pub fn find(app: Option<&App>, intent: &Intent, speaker: &dyn Speaker) -> Option<Found> {
    match intent {
        Intent::Volume { level, step, mute } => {
            let Some(sound) = speaker.now() else {
                return Some(Found::Refused(
                    tr!("To wyjście dźwięku nie ma regulacji głośności.", "This sound output has no volume control.").into(),
                ));
            };
            found(plan(intent, sound.wanted(*level, *step, *mute).text()))
        }
        Intent::Open { app } => {
            let path = apps::find(app)?;
            let name = path.file_stem()?.to_string_lossy().into_owned();
            found(Plan { app: Some(path), ..plan(intent, name) })
        }
        Intent::Browse { url, browser } => {
            let url = apps::web_url(url)?;
            let app = match browser {
                Some(name) => Some(apps::browser(name)?),
                None => None,
            };
            found(Plan { app, ..plan(intent, url.host_str()?.into()) })
        }
        Intent::Arrange { left, right } => {
            let sides = sides(left.as_deref(), right.as_deref())?;
            found(Plan { sides: sides.clone(), ..plan(intent, placed(&sides)) })
        }
        Intent::Scroll { .. } => {
            let tree = app?.read();
            main_scroll(&tree)?;
            found(Plan { tree: Some(tree), ..plan(intent, tr!("przewinięcie", "scrolling").into()) })
        }
        Intent::Menu { item } => {
            let app = app?;
            let node = menu(app, *item)?;
            let label = node.text("AXTitle");
            found(Plan { tree: Some(app.read()), ..plan(intent, label) })
        }
        _ => {
            let app = app?;
            let tree = app.read();
            let i = match judge::choose(&tree.view, intent)? {
                Choice::Do(i) => i,
                Choice::Refuse(Refusal::Password) => {
                    return Some(Found::Refused(crate::screen::input::password_refusal()));
                }
            };
            let thing = &tree.view.things[i];
            if !judge::is_field(thing) && !tree.nodes[i].0.can_press() {
                return None;
            }
            let typed = matches!(intent, Intent::Type { .. });
            let risk = if typed { None } else { judge::risky(&tree.view, i) };
            found(on(tree, i, intent, risk))
        }
    }
}

fn menu(app: &App, item: MenuItem) -> Option<Node> {
    tree::menu_item(
        &app.node,
        match item {
            MenuItem::NewTab => NEW_TAB,
            MenuItem::Back => BACK,
            MenuItem::Forward => FORWARD,
        },
    )
}

/// The part of the window that scrolling is about: clearly the largest one.
fn main_scroll(tree: &Tree) -> Option<(usize, tree::Scrolled)> {
    let mut areas: Vec<usize> = (0..tree.view.things.len()).filter(|&i| tree.view.things[i].role == "AXScrollArea").collect();
    let size = |i: usize| tree.view.things[i].rect.w * tree.view.things[i].rect.h;
    areas.sort_by(|a, b| size(*b).total_cmp(&size(*a)));
    let mut can = areas.into_iter().filter_map(|i| tree::scrolled(&tree.nodes[i].0).map(|s| (i, s)));
    let first = can.next()?;
    let clear = can.next().is_none_or(|(i, _)| size(first.0) >= 1.5 * size(i));
    clear.then_some(first)
}

/// The bar of a window, moved as a hand would move it: at once, and gently to the end. A stop leaves it where it is.
fn glide(at: &tree::Scrolled, to: f64, check: Check) {
    const TIME: f64 = 0.32;
    let began = Instant::now();
    loop {
        let clock = (began.elapsed().as_secs_f64() / TIME).min(1.);
        at.go(at.offset + (to - at.offset) * (1. - (1. - clock).powi(3)));
        if clock >= 1. || check().is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(16));
    }
}

fn until<T>(most: Duration, mut look: impl FnMut() -> Option<T>) -> Option<T> {
    let end = Instant::now() + most;
    loop {
        if let Some(found) = look() {
            return Some(found);
        }
        if Instant::now() > end {
            return None;
        }
        std::thread::sleep(TICK);
    }
}

/// An error means that nothing was done. After that there are only reports, so
/// nobody does the same thing twice. `ask`: filled instead of pressing, when it has to be asked again.
pub fn run(plan: Plan, app: Option<&App>, speaker: &dyn Speaker, check: Check, ask: &mut Option<Ask>) -> Result<(Report, Vec<Did>), String> {
    let gone = || Ok((Report::gone(), vec![]));
    match &plan.intent {
        Intent::Volume { level, step, mute } => {
            let Some(before) = speaker.now() else { return gone() };
            let want = before.wanted(*level, *step, *mute);
            check()?;
            speaker.set(want);
            let what = tr!("głośność", "volume");
            Ok(match until(Duration::from_millis(500), || speaker.now().filter(|now| now.near(want))) {
                Some(after) if after == before => (Report::new(State::Done, after.text()), vec![]),
                Some(after) => (Report::new(State::Done, after.text()), vec![did(what, Back::Volume { before, after })]),
                None => (Report::unsure(what), vec![did(what, Back::Never)]),
            })
        }
        Intent::Open { .. } => {
            let Some(path) = plan.app else { return gone() };
            let previous = apps::front();
            let new = apps::at(&path).is_none();
            check()?;
            let what = tr!(format!("otwarcie {}", plan.label), format!("opening {}", plan.label));
            if !apps::open(&path) {
                return gone();
            }
            let shown = until(Duration::from_secs(6), || apps::front().filter(|front| front.path == path));
            let windows = shown.as_ref().map(|front| titles(front.pid)).unwrap_or_default();
            let previous = previous.filter(|p| p.path != path).map(|p| p.pid);
            Ok(match shown {
                Some(front) => {
                    let steps = if new || previous.is_some() { vec![did(front.name.clone(), Back::App { path, new, previous, windows })] } else { vec![] };
                    (Report::new(State::Done, tr!(format!("Otwarto {}", front.name), format!("Opened {}", front.name))), steps)
                }
                None => (Report::unsure(&what), vec![did(what, Back::Never)]),
            })
        }
        Intent::Browse { url, .. } => {
            let Some(url) = apps::web_url(url) else { return gone() };
            check()?;
            if !apps::open_web(&url, plan.app.as_deref()) {
                return Ok((Report::unsure(&plan.label), vec![]));
            }
            let text = tr!(format!("Otwarto {}", plan.label), format!("Opened {}", plan.label));
            Ok((Report::new(State::Done, text), vec![did(plan.label, Back::Never)]))
        }
        Intent::Arrange { .. } => {
            let Some(area) = plan.area else { return gone() };
            let failed = windows::arrange(&plan.sides, area, check)?;
            let report = if failed.is_empty() {
                Report::new(State::Done, plan.label)
            } else {
                let names = failed.join(", ");
                Report::new(State::Unsure, tr!(format!("Nie udało się przesunąć okna: {names}."), format!("Could not move the window: {names}.")))
            };
            Ok((report, vec![]))
        }
        Intent::Scroll { to } => {
            let app = app.ok_or("No application")?;
            let tree = app.read();
            let Some((i, at)) = main_scroll(&tree) else { return gone() };
            let page = at.page * 0.85;
            let to = match to {
                Way::Down => at.offset + page,
                Way::Up => at.offset - page,
                Way::Top => 0.,
                Way::Bottom => at.most,
            }
            .clamp(0., at.most);
            if (to - at.offset).abs() < 1. {
                let end = if to < 1. { tr!("To już sama góra", "Already at the top") } else { tr!("To już sam dół", "Already at the bottom") };
                return Ok((Report::new(State::Done, end), vec![]));
            }
            check()?;
            glide(&at, to, check);
            let node = &tree.nodes[i].0;
            let moved = until(SOON, || tree::scrolled(node).filter(|now| (now.offset - at.offset).abs() > 1.));
            let what = tr!("przewinięcie", "scrolling");
            Ok(match moved {
                Some(_) => {
                    // Some glide there.
                    let end = until(Duration::from_millis(400), || tree::scrolled(node).filter(|now| (now.offset - to).abs() < 2.))
                        .or_else(|| tree::scrolled(node));
                    let after = end.map_or(to, |now| now.offset);
                    let back = Back::Scroll { area: Held(node.clone()), before: at.offset, after };
                    (Report::new(State::Done, tr!("Przewinięto", "Scrolled")), vec![did(what, back)])
                }
                None => (Report::unsure(what), vec![did(what, Back::Never)]),
            })
        }
        Intent::Menu { item } => {
            let app = app.ok_or("No application")?;
            let Some(node) = menu(app, *item) else { return gone() };
            let before = app.read();
            check()?;
            node.press();
            let (seen, after) = effect(app, &before, None, &HashSet::new(), PAGE);
            let label = quoted(&plan.label);
            let count = |t: &Tree| judge::tabs(&t.view).map_or(1, |tabs| tabs.len());
            let steps = if *item == MenuItem::NewTab && count(&after) == count(&before) + 1 {
                vec![did(tr!("nowa karta", "new tab"), new_tab(app, &after))]
            } else {
                ways_back(app, &before, &after, None, &label, true)
            };
            Ok((report(&seen, label), steps))
        }
        Intent::Type { text, .. } => {
            let app = app.ok_or("No application")?;
            // Typing is never asked about, so there is nothing to ask again.
            let Again::There(tree, i) = again(&plan, app) else { return gone() };
            let node = &tree.nodes[i].0;
            if node.secret() {
                return gone();
            }
            if tree.view.focused == Some(i) {
                crate::screen::input::refuse_password(node.pid().ok_or("No application")?)?;
            }
            let what = field_name(&name_of(&tree.view, i));
            let Some(before) = tree.text(i).map(str::to_string) else { return gone() };
            check()?;
            if tree.view.focused != Some(i) {
                node.set("AXFocused", CFBoolean::true_value().as_CFType());
            }
            let after = write(node, &before, text);
            Ok(match after {
                Some(after) => {
                    let state = Report::new(State::Done, tr!("Wpisano", "Typed"));
                    (state, vec![did(what, Back::Field { node: Held(node.clone()), before, after })])
                }
                // It may show later, so it can only be named, not taken back.
                None => (Report::unsure(&what), vec![did(what, Back::Never)]),
            })
        }
        Intent::Click { .. } | Intent::Check { .. } | Intent::Tab { .. } | Intent::Nth => {
            let app = app.ok_or("No application")?;
            let (before, i) = match again(&plan, app) {
                Again::There(tree, i) => (tree, i),
                Again::Ask(new) => {
                    *ask = Some(new);
                    return gone();
                }
                Again::Unread => return Ok((Report::unread(), vec![])),
                Again::Gone => return gone(),
            };
            let thing = &before.view.things[i];
            let wanted = match &plan.intent {
                Intent::Check { on, .. } => Some(i64::from(*on)),
                Intent::Tab { .. } => Some(1),
                _ => None,
            };
            let label = quoted(&plan.label);
            if wanted.is_some_and(|w| thing.value == Value::State(w)) {
                let text = if judge::is_tab(thing) {
                    tr!(format!("To już karta {label}"), format!("Already on the tab {label}"))
                } else {
                    tr!("Już tak jest", "It already is").into()
                };
                return Ok((Report::new(State::Done, text), vec![]));
            }
            let known = plan.tree.as_ref().map(|old| judge::restless(&old.view, &before.view)).unwrap_or_default();
            check()?;
            let node = before.nodes[i].0.clone().answer_within(0.8);
            let took = if judge::is_field(thing) { node.set("AXFocused", CFBoolean::true_value().as_CFType()) } else { node.press() };
            let long = if thing.web { PAGE } else { SOON };
            let (mut seen, after) = effect(app, &before, Some(i), &known, long);
            if let Some(w) = wanted {
                // Something else on the screen is no proof of this.
                seen.shaky = false;
                seen.effect = after.view.things.iter().any(|now| {
                    (now.key == thing.key || (judge::is_tab(now) && now.names == thing.names)) && now.value == Value::State(w)
                });
            }
            if !took && !seen.effect {
                let text = tr!(format!("Nie dało się kliknąć {label}."), format!("{label} could not be clicked."));
                return Ok((Report::new(State::Unsure, text), vec![]));
            }
            let steps = ways_back(app, &before, &after, Some(i), &label, plan.risk.is_some() || !seen.effect);
            Ok((report(&seen, label), steps))
        }
    }
}

enum Again {
    There(Tree, usize),
    Ask(Ask),
    /// Agreed to, and the window can no longer be read to the end.
    Unread,
    Gone,
}

/// The same control in the window as it is now, if it is still the only one. After a yes to a risky step also the
/// same window with the same texts, and not long after: the question was about those.
fn again(plan: &Plan, app: &App) -> Again {
    let (Some(old), Some(target)) = (plan.tree.as_ref(), plan.target) else { return Again::Gone };
    let was = &old.view.things[target];
    let tree = app.read();
    let things = &tree.view.things;
    // A number meant this very control. By name: "the next tab" is another one
    // when the person has changed it meanwhile.
    let found = if plan.intent == Intent::Nth {
        // Under a question, one like it at its place is found too, to be asked about.
        let alike = || things.iter().position(|t| t.role == was.role && t.names == was.names && t.rect == was.rect);
        things.iter().position(|t| t.key == was.key && t.rect == was.rect).or_else(|| plan.risk.and_then(|_| alike()))
    } else {
        match judge::choose(&tree.view, &plan.intent) {
            Some(Choice::Do(i)) => Some(i),
            _ => None,
        }
    };
    let Some(i) = found else { return Again::Gone };
    let now = &tree.view.things[i];
    let same = now.role == was.role && now.names == was.names && (now.key == was.key || now.rect == was.rect);
    let typed = matches!(plan.intent, Intent::Type { .. });
    let Some(kind) = plan.risk else {
        // Nothing was asked, so what has turned risky meanwhile is not pressed.
        return if same && (typed || judge::risky(&tree.view, i).is_none()) { Again::There(tree, i) } else { Again::Gone };
    };
    let late = match judge::still(plan.seen.as_ref(), judge::asked(&tree.view, now.window).as_ref(), plan.since.elapsed()) {
        Still::Yes if same => return Again::There(tree, i),
        Still::Unread => return Again::Unread,
        Still::Late => true,
        Still::Yes | Still::Changed => false,
    };
    let risk = judge::risky(&tree.view, i).unwrap_or(kind);
    Again::Ask(Ask { plan: Box::new(on(tree, i, &plan.intent, Some(risk))), late })
}

/// Waits for the effect and reads the window once it is there.
fn effect(app: &App, before: &Tree, target: Option<usize>, known: &HashSet<String>, most: Duration) -> (Seen, Tree) {
    let judge = |now: &Tree, known: &HashSet<String>| judge::seen(&before.view, &now.view, target, known);
    let end = Instant::now() + most;
    loop {
        let now = app.read();
        let seen = judge(&now, known);
        if seen.effect {
            // What comes right after it counts too: a question, an error.
            std::thread::sleep(Duration::from_millis(150));
            let later = app.read();
            let settled = judge(&later, known);
            return if settled.effect { (settled, later) } else { (seen, now) };
        }
        if Instant::now() > end {
            if !seen.shaky {
                return (seen, now);
            }
            // Only a number: does it go on by itself?
            std::thread::sleep(Duration::from_millis(1100));
            let later = app.read();
            let mut known = known.clone();
            known.extend(judge::restless(&now.view, &later.view));
            let mut settled = judge(&later, &known);
            settled.effect |= settled.shaky;
            return (settled, later);
        }
        std::thread::sleep(TICK);
    }
}

pub fn report(seen: &Seen, label: String) -> Report {
    if let Some(dialog) = &seen.dialog {
        let text = tr!(format!("Kliknięto {label}. Aplikacja pyta: {dialog}"), format!("Clicked {label}. The application asks: {dialog}"));
        return Report::new(State::Look, text);
    }
    if let Some(problem) = &seen.problem {
        let text = tr!(format!("Kliknięto {label}. Na ekranie jest: {problem}"), format!("Clicked {label}. The screen says: {problem}"));
        return Report::new(State::Look, text);
    }
    if seen.effect {
        return Report::new(State::Done, tr!("Gotowe", "Done"));
    }
    Report::unsure(&tr!(format!("kliknięcie {label}"), format!("the click on {label}")))
}

fn spliced(before: &str, (at, length): (usize, usize), text: &str) -> Option<String> {
    let units: Vec<u16> = before.encode_utf16().collect();
    let tail = units.get(at.checked_add(length)?..)?;
    let all: Vec<u16> = units.get(..at)?.iter().copied().chain(text.encode_utf16()).chain(tail.iter().copied()).collect();
    String::from_utf16(&all).ok()
}

/// Types at the caret. The text of the field afterwards; None when it does not show.
fn write(node: &Node, before: &str, text: &str) -> Option<String> {
    let shown = |most| {
        until(Duration::from_millis(most), || {
            // A field may shorten the text or put it into its own form.
            tree::field_text(node).filter(|now| now != before && judge::norm(now).contains(&judge::norm(text)))
        })
    };
    if node.set("AXSelectedText", CFString::new(text).as_CFType())
        && let Some(now) = shown(350)
    {
        return Some(now);
    }
    if tree::field_text(node).as_deref() != Some(before) {
        return shown(350);
    }
    // Setting the whole text twice gives the same text, so this cannot double it.
    let caret = node.selection().unwrap_or((before.encode_utf16().count(), 0));
    let whole = spliced(before, caret, text)?;
    // It would lose the look of a formatted text.
    if node.text("AXRole") == "AXTextArea" && !before.is_empty() {
        return None;
    }
    node.set("AXValue", CFString::new(&whole).as_CFType());
    shown(500)
}

fn new_tab(app: &App, after: &Tree) -> Back {
    let tabs = judge::tabs(&after.view).unwrap_or_default();
    let on = tabs.iter().find(|&&i| after.view.things[i].value == Value::State(1));
    Back::NewTab { app: Held(app.node.clone()), title: on.map(|&i| name_of(&after.view, i)).unwrap_or_default(), count: tabs.len() }
}

/// What a person may have put into a window since: the state of its fields and boxes.
fn contents(view: &View, window: u64) -> Vec<String> {
    view.things
        .iter()
        .filter(|t| view.windows[t.window].key == window && matches!(t.value, Value::Field { .. } | Value::State(_)) && !judge::is_tab(t))
        .map(|t| format!("{:?}{:?}", t.names.first(), t.value))
        .collect()
}
fn titles(pid: i32) -> Vec<String> {
    let mut titles: Vec<String> =
        Node::application(pid).map(|app| app.answer_within(0.5).list("AXWindows").iter().map(|w| w.text("AXTitle")).collect()).unwrap_or_default();
    titles.sort();
    titles
}

/// How to take back what a press or a key has changed. `final_`: it may have
/// done something that no window shows, so that is said too.
pub fn ways_back(app: &App, before: &Tree, after: &Tree, target: Option<usize>, label: &str, final_: bool) -> Vec<Did> {
    let mut ways = Vec::new();
    let mut lost: Vec<usize> = Vec::new();
    let mut chosen: Vec<usize> = Vec::new();
    let now_of = |i: usize| {
        let was = &before.view.things[i];
        after.view.things.iter().position(|t| t.key == was.key && t.role == was.role)
    };
    for (i, was) in before.view.things.iter().enumerate() {
        let Some(j) = now_of(i) else { continue };
        let now = &after.view.things[j];
        if was.value == now.value {
            continue;
        }
        let node = || Held(after.nodes[j].0.clone());
        match (&was.value, &now.value) {
            (Value::Field { .. }, Value::Field { .. }) => {
                if let (Some(a), Some(b)) = (before.text(i), after.text(j)) {
                    ways.push(did(field_name(&name_of(&before.view, i)), Back::Field { node: node(), before: a.into(), after: b.into() }));
                }
            }
            (Value::State(a), Value::State(b)) => match was.role.as_str() {
                "AXCheckBox" | "AXSwitch" => ways.push(did(quoted(&name_of(&before.view, i)), Back::Check { node: node(), before: *a, after: *b })),
                "AXRadioButton" | "AXTab" if (*a, *b) == (1, 0) => lost.push(i),
                "AXRadioButton" | "AXTab" if (*a, *b) == (0, 1) => chosen.push(j),
                _ => {}
            },
            _ => {}
        }
    }
    if let ([was], [now]) = (lost.as_slice(), chosen.as_slice()) {
        let what = if judge::is_tab(&before.view.things[*was]) {
            tr!("zmiana karty", "the change of tab").to_string()
        } else {
            quoted(&name_of(&after.view, *now))
        };
        ways.push(did(what, Back::Pick { was: Held(before.nodes[*was].0.clone()), now: Held(after.nodes[*now].0.clone()) }));
    }
    for w in judge::new_windows(&before.view, &after.view) {
        let window = &after.view.windows[w];
        let what = tr!(format!("okno {}", quoted(&window.title)), format!("window {}", quoted(&window.title)));
        let node = Held(after.windows[w].0.clone());
        ways.push(did(what, Back::Window { app: Held(app.node.clone()), node, contents: contents(&after.view, window.key) }));
    }
    // A box that is ticked or a tab that is chosen is all there is to take
    // back; a button may have done more than the parts found above.
    let simple = target.is_some_and(|i| before.view.things[i].value != Value::None);
    let only_caret = target.is_some_and(|i| judge::is_field(&before.view.things[i]));
    let more = !simple && judge::texts_changed(&before.view, &after.view);
    if (final_ || more || ways.is_empty()) && !only_caret {
        ways.insert(0, did(tr!(format!("kliknięcie {label}"), format!("the click on {label}")), Back::Never));
    }
    ways
}

enum Undone {
    Yes,
    /// The person has changed it since.
    Theirs,
    No,
}

fn take_back(back: &Back, speaker: &dyn Speaker) -> Undone {
    let done = |yes: bool| if yes { Undone::Yes } else { Undone::No };
    match back {
        Back::Never => Undone::No,
        Back::Volume { before, after } => {
            if speaker.now() != Some(*after) {
                return Undone::Theirs;
            }
            speaker.set(*before);
            done(until(Duration::from_millis(500), || speaker.now().filter(|now| now.near(*before))).is_some())
        }
        Back::Field { node, before, after } => {
            let node = &node.0;
            if node.secret() {
                return Undone::No;
            }
            match tree::field_text(node) {
                Some(now) if now == *after => {}
                Some(_) if node.get("AXRole").is_some() => return Undone::Theirs,
                _ => return Undone::No,
            }
            let is_back = |most| until(Duration::from_millis(most), || tree::field_text(node).filter(|now| now == before)).is_some();
            let (at, was, now) = judge::changed_part(before, after);
            node.set("AXFocused", CFBoolean::true_value().as_CFType());
            if node.select((at, now.len()))
                && node.selection() == Some((at, now.len()))
                && node.set("AXSelectedText", CFString::new(&String::from_utf16_lossy(&was)).as_CFType())
                && is_back(350)
            {
                return Undone::Yes;
            }
            if node.text("AXRole") == "AXTextArea" && !before.is_empty() {
                return Undone::No;
            }
            node.set("AXValue", CFString::new(before).as_CFType());
            done(is_back(500))
        }
        Back::Check { node, before, after } => {
            let state = |node: &Node| node.get("AXValue").and_then(|v| tree::number(&v));
            match state(&node.0) {
                Some(now) if now == *after => {}
                Some(_) => return Undone::Theirs,
                None => return Undone::No,
            }
            node.0.press();
            done(until(Duration::from_millis(600), || state(&node.0).filter(|now| now == before)).is_some())
        }
        Back::Pick { was, now } => {
            let on = |node: &Node| node.get("AXValue").or_else(|| node.get("AXSelected")).and_then(|v| tree::number(&v));
            match on(&now.0) {
                Some(1) => {}
                Some(_) => return Undone::Theirs,
                None => return Undone::No,
            }
            was.0.press();
            done(until(Duration::from_millis(800), || on(&was.0).filter(|n| *n == 1)).is_some())
        }
        Back::Scroll { area, before, after } => {
            let Some(now) = tree::scrolled(&area.0) else { return Undone::No };
            if (now.offset - after).abs() > 3. {
                return Undone::Theirs;
            }
            now.go(*before);
            done(until(SOON, || tree::scrolled(&area.0).filter(|now| (now.offset - before).abs() < 3.)).is_some())
        }
        Back::Window { app, node, contents: had } => {
            let key = node.0.key();
            let view = tree::read(&app.0, READ).view;
            if !view.windows.iter().any(|w| w.key == key) {
                return Undone::Theirs;
            }
            if contents(&view, key) != *had {
                return Undone::Theirs;
            }
            let Some(close) = node.0.node("AXCloseButton").or_else(|| node.0.node("AXCancelButton")) else { return Undone::No };
            close.press();
            done(until(SOON, || (!tree::read(&app.0, READ).view.windows.iter().any(|w| w.key == key)).then_some(())).is_some())
        }
        Back::NewTab { app, title, count } => {
            let look = || {
                let view = tree::read(&app.0, READ).view;
                let tabs = judge::tabs(&view).unwrap_or_default();
                let on = tabs.iter().find(|&&i| view.things[i].value == Value::State(1)).map(|&i| name_of(&view, i));
                (tabs.len(), on)
            };
            if look() != (*count, Some(title.clone())) {
                return Undone::Theirs;
            }
            let Some(close) = tree::menu_item(&app.0, CLOSE_TAB) else { return Undone::No };
            close.press();
            done(until(SOON, || (look().0 < *count).then_some(())).is_some())
        }
        Back::App { path, new, previous, windows } => {
            let Some(app) = apps::at(path) else { return Undone::Theirs };
            let front = apps::front().is_some_and(|front| front.pid == app.pid);
            if *new {
                let now = titles(app.pid);
                // Its first window may have come later than the report.
                if now != *windows && !(windows.is_empty() && now.len() <= 1) {
                    return Undone::Theirs;
                }
                apps::quit(app.pid);
                return done(until(Duration::from_secs(3), || apps::at(path).is_none().then_some(())).is_some());
            }
            if !front {
                return Undone::Theirs;
            }
            let Some(previous) = *previous else { return Undone::No };
            apps::bring_back(previous);
            done(until(SOON, || apps::front().filter(|front| front.pid == previous)).is_some())
        }
    }
}

/// Takes back a whole command, the last step first.
pub fn undo(steps: Vec<Did>, speaker: &dyn Speaker, check: Check) -> Result<Report, String> {
    let (mut yes, mut theirs, mut no) = (Vec::new(), Vec::new(), Vec::new());
    for Did { what, back } in steps.into_iter().rev() {
        check()?;
        let list = match take_back(&back, speaker) {
            Undone::Yes => &mut yes,
            Undone::Theirs => &mut theirs,
            Undone::No => &mut no,
        };
        if !list.contains(&what) {
            list.push(what);
        }
    }
    let mut text = Vec::new();
    let all = theirs.is_empty() && no.is_empty();
    let mut tell = |head: &str, list: &[String]| {
        if !list.is_empty() {
            text.push(format!("{head}: {}.", list.join(", ")));
        }
    };
    tell(tr!("Cofnięto", "Taken back"), &yes);
    tell(tr!("Zostawiono, bo to się potem zmieniło", "Left alone, because it has changed since"), &theirs);
    tell(tr!("Tego nie da się cofnąć", "This cannot be taken back"), &no);
    Ok(Report::new(if all { State::Done } else { State::Look }, text.join(" ")))
}

/// What an agent's step (`seen` by the watcher) says about the scroll position.
pub fn scroll_back(before: Option<(Held, f64)>) -> Option<Did> {
    let (area, before) = before?;
    let after = tree::scrolled(&area.0)?.offset;
    ((after - before).abs() > 1.).then(|| did(tr!("przewinięcie", "scrolling"), Back::Scroll { area, before, after }))
}
pub fn scroll_now(tree: &Tree) -> Option<(Held, f64)> {
    main_scroll(tree).map(|(i, at)| (Held(tree.nodes[i].0.clone()), at.offset))
}
/// For a command that stood on its own.
pub fn new_tab_back(app: &App, before: &Tree, after: &Tree) -> Option<Did> {
    let count = |t: &Tree| judge::tabs(&t.view).map_or(1, |tabs| tabs.len());
    (count(after) == count(before) + 1).then(|| did(tr!("nowa karta", "new tab"), new_tab(app, after)))
}
pub fn effect_of(app: &App, before: &Tree, target: Option<usize>, most: Duration) -> (Seen, Tree) {
    effect(app, before, target, &HashSet::new(), most)
}
