//! Quick commands and the risk of an agent's step on Windows and Linux, over `ScreenPlatform`. The rules are those of
//! `judge`, and what happens after a yes follows `run::again` of macOS: a doubt means that nothing is pressed.
use super::judge::{self, Asked, Choice, Focused, Intent, Kind, Refusal, Still, Thing, Under, Value, View};
use crate::screen::{
    Button, begin_unlocked,
    frame::Rect,
    keys,
    platform::{self, Check, Lying, Press},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value as Json, json};
use std::{
    cell::Cell,
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const MANY: usize = 60;
const WAITS: Duration = Duration::from_secs(300);
const READ_LIMIT: Duration = Duration::from_millis(1500);
/// How long an effect may take, in a program and in a page.
const SOON: Duration = Duration::from_millis(1200);
const PAGE: Duration = Duration::from_millis(2500);
const TICK: Duration = Duration::from_millis(60);
const ANOTHER_LOOK: Duration = Duration::from_millis(350);

#[derive(Deserialize, Clone)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Act {
    Click { x: f64, y: f64, button: String, double: bool },
    Type { text: String },
    Key { key: String },
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Risk {
    pub kind: Kind,
    pub label: String,
    pub about: String,
    pub seen: String,
}

/// What `screen_risk` tells about a step of an agent (`risk::Assessment` on macOS).
#[derive(Serialize, Debug, PartialEq)]
#[serde(untagged)]
pub enum Assessment {
    Risk(Risk),
    /// An ordinary step: a mark of the window and the control that get it, to compare after a yes. Empty when that could
    /// not be established; then a yes is not enough.
    Local { local: String },
}

#[derive(Clone)]
struct Plan {
    intent: Intent,
    app: String,
    /// The window as it was read, and the control in it.
    view: View,
    target: usize,
    risk: Option<Kind>,
    asked: Option<Asked>,
    since: Instant,
}

struct Shown {
    id: u64,
    since: Instant,
    app: String,
    view: View,
    area: Rect,
    items: Vec<usize>,
    visible: Vec<usize>,
}

#[derive(Default)]
struct Memory {
    epoch: u64,
    next: u64,
    plan: Option<(u64, Plan)>,
    numbers: Option<Shown>,
}

static MEMORY: Mutex<Option<Memory>> = Mutex::new(None);

fn memory<T>(epoch: u64, work: impl FnOnce(&mut Memory) -> T) -> T {
    let mut slot = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    let mem = slot.get_or_insert_default();
    if mem.epoch != epoch {
        *mem = Memory {
            epoch,
            next: mem.next,
            ..Memory::default()
        };
    }
    work(mem)
}

fn center_of(r: Rect) -> (f64, f64) {
    ((r.x + r.w / 2.0).round(), (r.y + r.h / 2.0).round())
}

fn name_of(thing: &Thing) -> String {
    thing.names.first().cloned().unwrap_or_default()
}

fn keep(epoch: u64, plan: Plan) -> Json {
    let asks = match plan.intent {
        Intent::Click { .. } | Intent::Check { .. } | Intent::Tab { .. } | Intent::Nth => {
            Some("click")
        }
        Intent::Type { .. } => Some("type"),
        _ => None,
    };
    let thing = &plan.view.things[plan.target];
    let (x, y) = center_of(thing.rect);
    let told = json!({
        "label": name_of(thing),
        "asks": asks,
        "risk": plan.risk,
        "x": x,
        "y": y,
        "app": plan.app,
        "window": plan.view.windows[thing.window].title,
    });
    let id = memory(epoch, |m| {
        m.next += 1;
        m.plan = Some((m.next, plan));
        m.next
    });
    let mut map = told;
    map["id"] = id.into();
    map
}

fn build_plan(app: String, view: View, intent: Intent, target: usize) -> Plan {
    let window = view.things[target].window;
    Plan {
        intent,
        app,
        risk: judge::risky(&view, target),
        asked: judge::asked(&view, window),
        view,
        target,
        since: Instant::now(),
    }
}

/// What stands in the way of a command on this system, for the person.
fn refused(why: impl Into<String>) -> Json {
    json!({ "refused": why.into() })
}

pub fn plan(app: &AppHandle, intent: &Intent) -> Result<Json, String> {
    let backend = platform::backend();
    if !backend.supported() {
        return Ok(Json::Null);
    }
    let epoch = begin_unlocked(app)?;
    crate::computer::require_not_paused(app)?;
    // Said to the person: an agent would only try the same without seeing the screen.
    #[cfg(target_os = "linux")]
    if let Err(why) = crate::screen::guard::escape_is_heard() {
        return Ok(refused(why));
    }
    if let Err(why) = backend.require_access() {
        return Ok(refused(why));
    }

    let effective = match intent {
        Intent::Open { app: name } => Intent::Click { name: name.clone() },
        // A new line would press Return, a tab would go to another field: an agent asks about those.
        Intent::Type { text, .. } if text.contains(char::is_control) => return Ok(Json::Null),
        Intent::Click { .. } | Intent::Check { .. } | Intent::Type { .. } | Intent::Tab { .. } => {
            intent.clone()
        }
        _ => return Ok(Json::Null),
    };

    // The command was written in Desk: which field of the program has the caret shows only once it is in front.
    if matches!(effective, Intent::Type { field: None, .. }) && backend.desk_is_frontmost() {
        match backend.bring_forward(None) {
            Ok(true) => {}
            Ok(false) => return Ok(Json::Null),
            Err(why) => return Ok(refused(why)),
        }
    }
    let read = match backend.read_front_window(READ_LIMIT, None) {
        Ok(Some(read)) => read,
        Ok(None) => return Ok(Json::Null),
        Err(why) => return Ok(refused(why)),
    };
    let mut read = read;
    let mut choice = judge::choose(&read.view, &effective);
    if choice.is_none() {
        // A browser builds the list of its page only after somebody has asked for it.
        std::thread::sleep(ANOTHER_LOOK);
        if let Ok(Some(again)) = backend.read_front_window(READ_LIMIT, None) {
            choice = judge::choose(&again.view, &effective);
            read = again;
        }
    }
    let target = match choice {
        None => return Ok(Json::Null),
        Some(Choice::Refuse(Refusal::Password)) => {
            return Ok(json!({
                "refused": tr!(
                    "To pole hasła. Desk nic w nim nie wpisuje.",
                    "This is a password field. Desk types nothing into it."
                )
            }));
        }
        Some(Choice::Do(idx)) => idx,
    };
    let plan = build_plan(read.app, read.view, effective, target);
    app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
    Ok(keep(epoch, plan))
}

fn bounds_of(view: &View, items: &[usize]) -> Option<Rect> {
    let mut iter = items.iter().map(|&i| view.things[i].rect);
    let first = iter.next()?;
    let (mut min_x, mut min_y) = (first.x, first.y);
    let (mut max_x, mut max_y) = (first.x + first.w, first.y + first.h);
    for r in iter {
        min_x = min_x.min(r.x);
        min_y = min_y.min(r.y);
        max_x = max_x.max(r.x + r.w);
        max_y = max_y.max(r.y + r.h);
    }
    Some(Rect {
        x: min_x,
        y: min_y,
        w: (max_x - min_x).max(1.0),
        h: (max_y - min_y).max(1.0),
    })
}

pub fn numbers(app: &AppHandle, shown: Option<(u64, u8)>) -> Result<Json, String> {
    let backend = platform::backend();
    if !backend.supported() {
        return Ok(Json::Null);
    }
    let epoch = begin_unlocked(app)?;
    crate::computer::require_not_paused(app)?;
    backend.require_access()?;

    let (mut shown, part) = match shown {
        None => {
            let Some(read) = backend.read_front_window(READ_LIMIT, None)? else {
                return Ok(json!({ "none": true, "app": "" }));
            };
            let win_idx = judge::front_window(&read.view);
            let items = judge::pressable(&read.view, win_idx);
            let Some(area) = bounds_of(&read.view, &items) else {
                return Ok(json!({ "none": true, "app": read.app }));
            };
            let id = memory(epoch, |m| {
                m.next += 1;
                m.next
            });
            (
                Shown {
                    id,
                    since: Instant::now(),
                    app: read.app,
                    view: read.view,
                    area,
                    items,
                    visible: Vec::new(),
                },
                None,
            )
        }
        Some((id, part)) => {
            let kept = memory(epoch, |m| {
                m.numbers
                    .take_if(|s| s.id == id && s.since.elapsed() < WAITS)
            });
            let Some(shown) = kept else {
                return Ok(Json::Null);
            };
            (shown, Some(part))
        }
    };

    let area = shown.area;
    let parts = part.is_none() && shown.items.len() > MANY;
    let labels: Vec<Json> = if parts {
        shown.visible.clear();
        (1..=6u8)
            .filter(|&n| {
                shown
                    .items
                    .iter()
                    .any(|&i| judge::part_of(center_of(shown.view.things[i].rect), area) == n)
            })
            .map(|n| {
                let (col, row) = (f64::from((n - 1) % 3), f64::from((n - 1) / 3));
                json!({
                    "n": n,
                    "x": area.w * (col + 0.5) / 3.0,
                    "y": area.h * (row + 0.5) / 2.0,
                })
            })
            .collect()
    } else {
        shown.visible = shown
            .items
            .iter()
            .copied()
            .filter(|&i| {
                part.is_none_or(|p| {
                    judge::part_of(center_of(shown.view.things[i].rect), area) == p
                })
            })
            .collect();
        shown
            .visible
            .iter()
            .enumerate()
            .map(|(idx, &i)| {
                let r = shown.view.things[i].rect;
                json!({
                    "n": idx + 1,
                    "x": (r.x - area.x).max(0.0),
                    "y": (r.y - area.y).max(0.0),
                })
            })
            .collect()
    };

    app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
    let told = json!({
        "id": shown.id,
        "app": shown.app,
        "area": { "x": area.x, "y": area.y, "width": area.w, "height": area.h },
        "parts": parts,
        "labels": labels,
    });
    memory(epoch, |m| m.numbers = Some(shown));
    Ok(told)
}

pub fn pick(app: &AppHandle, id: u64, n: usize) -> Result<Json, String> {
    let backend = platform::backend();
    if !backend.supported() {
        return Ok(Json::Null);
    }
    let epoch = begin_unlocked(app)?;
    let kept = memory(epoch, |m| {
        m.numbers.take_if(|s| {
            s.id == id && s.since.elapsed() < WAITS && n >= 1 && n <= s.visible.len()
        })
    });
    let Some(shown) = kept else {
        return Ok(Json::Null);
    };
    let target = shown.visible[n - 1];
    let plan = build_plan(shown.app, shown.view, Intent::Nth, target);
    app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
    Ok(keep(epoch, plan))
}

enum Again {
    There(usize),
    /// What was agreed to is not what is there now, or the yes is old: this control is to be asked about.
    Ask { target: usize, late: bool },
    /// Agreed to, and the window can no longer be read to the end.
    Unread,
    Gone,
}

/// The same control in the window as it is now, by the rules of `run::again` on macOS.
fn again(plan: &Plan, view: &View) -> Again {
    let was = &plan.view.things[plan.target];
    let asked_in = plan.view.windows[was.window].key;
    let Some(window) = view.windows.iter().position(|w| w.key == asked_in) else { return Again::Gone };
    let found = if plan.intent == Intent::Nth {
        let alike = || view.things.iter().position(|t| t.role == was.role && t.names == was.names && t.rect == was.rect);
        view.things.iter().position(|t| t.key == was.key && t.rect == was.rect).or_else(|| plan.risk.and_then(|_| alike()))
    } else {
        match judge::choose(view, &plan.intent) {
            Some(Choice::Do(i)) => Some(i),
            _ => None,
        }
    };
    let Some(target) = found.filter(|&i| view.things[i].window == window && view.things[i].enabled) else { return Again::Gone };
    let now = &view.things[target];
    let same = now.role == was.role && now.names == was.names && (now.key == was.key || now.rect == was.rect);
    if plan.risk.is_none() {
        // Nothing was asked about, so what has turned risky meanwhile is not pressed.
        return if same && judge::risky(view, target).is_none() { Again::There(target) } else { Again::Gone };
    }
    match judge::still(plan.asked.as_ref(), judge::asked(view, window).as_ref(), plan.since.elapsed()) {
        Still::Yes if same => Again::There(target),
        Still::Unread => Again::Unread,
        still => Again::Ask { target, late: still == Still::Late },
    }
}

/// The value of a field with this text, as both systems tell it.
fn holding(text: &str) -> Value {
    Value::Field { hash: crate::screen::win_logic::hash_text(text), len: text.encode_utf16().count() }
}

fn report(state: &str, text: impl Into<String>) -> Json {
    json!({ "state": state, "text": text.into() })
}

/// Reads until the step shows. None: nothing shows that it worked.
fn effect(before: &View, target: usize, most: Duration, shows: impl Fn(&View) -> bool) -> bool {
    let backend = platform::backend();
    let window = before.windows[before.things[target].window].key;
    let until = Instant::now() + most;
    loop {
        std::thread::sleep(TICK);
        match backend.read_front_window(READ_LIMIT, None) {
            Ok(Some(read)) => {
                if shows(&read.view) {
                    return true;
                }
            }
            // Another window has come up that Desk does not read, such as the settings of the system.
            _ => {
                if backend.front().is_ok_and(|front| front.id.is_some_and(|id| id as u64 != window)) {
                    return true;
                }
            }
        }
        if Instant::now() > until {
            return false;
        }
    }
}

/// An error means that nothing was done. After a press there are only reports, so nobody does the same thing twice.
pub fn run(app: &AppHandle, id: u64, check: Check) -> Result<Json, String> {
    let backend = platform::backend();
    if !backend.supported() {
        return Err(crate::screen::UNSUPPORTED.into());
    }
    let epoch = begin_unlocked(app)?;
    let gone = || report("gone", tr!("Ekran się zmienił. Nic nie wykonano.", "The screen has changed. Nothing was done."));
    let Some((_, plan)) = memory(epoch, |m| {
        m.plan
            .take_if(|(own, p)| *own == id && p.since.elapsed() < WAITS)
    }) else {
        return Ok(gone());
    };

    check()?;
    // The person has written the command or agreed to it in Desk's window. The step belongs to the window it was planned
    // for, and what is there is compared below as always.
    if backend.desk_is_frontmost() {
        let window = plan.view.windows[plan.view.things[plan.target].window].key;
        if !backend.bring_forward(Some(window))? {
            return Ok(gone());
        }
        check()?;
    }
    let Some(read) = backend.read_front_window(READ_LIMIT, None)? else {
        return Ok(gone());
    };
    if read.app != plan.app {
        return Ok(gone());
    }
    let target = match again(&plan, &read.view) {
        Again::There(target) => target,
        Again::Ask { target, late } => {
            let mut new = build_plan(read.app, read.view, plan.intent, target);
            // It was asked about once, so it is asked about again whatever it is called now.
            new.risk = new.risk.or(plan.risk);
            return Ok(json!({ "state": "ask", "text": "", "late": late, "plan": keep(epoch, new) }));
        }
        Again::Unread => {
            return Ok(report(
                "gone",
                tr!("Nie widzę całego okna, więc po zgodzie nie klikam. Kliknij samodzielnie.", "I cannot see the whole window, so I do not click on a yes. Click it yourself."),
            ));
        }
        Again::Gone => return Ok(gone()),
    };

    let before = read.view;
    let thing = &before.things[target];
    let (x, y) = center_of(thing.rect);
    // The number of the window, as `click` finds it at the point.
    let window = Some(before.windows[thing.window].key as i64);
    let click = |check: Check| backend.click(app, Some(x), Some(y), Button::Left, false, window, check);
    let label = format!("„{}”", name_of(thing).chars().take(60).collect::<String>());
    let long = if thing.web { PAGE } else { SOON };
    let of = |view: &View| view.things.iter().find(|t| t.key == thing.key && t.role == thing.role).map(|t| t.value.clone());

    if let Intent::Type { text, .. } = &plan.intent {
        if thing.secure {
            return Err(keys::refuse_unless_field(keys::Focus::Secret).unwrap_err());
        }
        if before.focused != Some(target) {
            click(check)?;
            // The words go to what has the keyboard, so that must be this very field.
            let there = |view: &View| judge::focus(view) == Some(thing.key);
            if !effect(&before, target, SOON, there) {
                return Ok(report("gone", tr!("Nie udało się wejść w to pole. Nic nie wpisano.", "Could not enter this field. Nothing was typed.")));
            }
        }
        // Every character comes after a check that let it go. An error from then on may have left a part of the text, so it
        // is told as such: an error alone means that nothing was done, and the command may be given again.
        let begun = Cell::new(false);
        let counted = || {
            check()?;
            begun.set(true);
            Ok(())
        };
        if let Err(why) = backend.type_text(text, &counted) {
            if !begun.get() {
                return Err(why);
            }
            return Ok(report("unsure", tr!(format!("Przerwano wpisywanie w pole {label}. Sprawdź, co w nim jest."), format!("Typing into the field {label} was cut short. Check what is in it."))));
        }
        let typed = effect(&before, target, SOON, |view| of(view).is_some_and(|now| now != thing.value));
        // An empty field should hold these very words now: some programs lose keys that come too fast.
        let was_empty = matches!(thing.value, Value::Field { len: 0, .. });
        let exact = |view: &View| of(view).is_some_and(|now| ["", "\r", "\n", "\r\n"].iter().any(|end| now == holding(&format!("{text}{end}"))));
        if typed && was_empty && !effect(&before, target, SOON, exact) {
            return Ok(report("unsure", tr!(format!("Sprawdź tekst w polu {label}: jest inny niż w poleceniu."), format!("Check the text in the field {label}: it differs from the command."))));
        }
        return Ok(if typed {
            report("done", tr!("Wpisano", "Typed"))
        } else {
            report("unsure", tr!(format!("Nie udało się potwierdzić: tekst w polu {label}."), format!("Could not confirm: text in the field {label}.")))
        });
    }

    let wanted = match &plan.intent {
        Intent::Check { on, .. } => Some(Value::State(i64::from(*on))),
        Intent::Tab { .. } => Some(Value::State(1)),
        _ => None,
    };
    // Pressing it would turn it back.
    if wanted.as_ref() == Some(&thing.value) {
        return Ok(report("done", tr!("Już tak jest", "It already is")));
    }
    let known = judge::restless(&plan.view, &before);
    if !backend.invoke_control(app, thing.key, (x, y), check)? {
        click(check)?;
    }
    let shown = effect(&before, target, long, |view| match &wanted {
        // Something else on the screen is no proof of this.
        Some(value) => of(view).as_ref() == Some(value),
        None => judge::seen(&before, view, Some(target), &known).effect,
    });
    Ok(if shown {
        report("done", tr!("Gotowe", "Done"))
    } else {
        report("unsure", tr!(format!("Nie udało się potwierdzić: kliknięcie {label}."), format!("Could not confirm: the click on {label}.")))
    })
}

fn mark_window(view: &View, win_idx: usize) -> String {
    let Some(asked) = judge::asked(view, win_idx) else {
        return String::new();
    };
    let mut hasher = DefaultHasher::new();
    asked.hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

fn window_texts(view: &View, win_idx: usize) -> Option<Vec<String>> {
    if !view.complete {
        return None;
    }
    let mut out = vec![view.windows.get(win_idx)?.title.clone()];
    for t in view.things.iter().filter(|t| t.window == win_idx) {
        if matches!(t.role.as_str(), "AXStaticText" | "AXHeading" | "AXImage") {
            out.extend(t.names.iter().cloned());
        }
    }
    Some(out)
}

/// A mark of a control in its window, without any text that could be read.
fn local(view: &View, i: usize, at: Option<(f64, f64)>) -> Option<String> {
    let thing = &view.things[i];
    let named = thing.names.iter().any(|name| !judge::norm(name).is_empty());
    if !view.complete || thing.secure || !named || !thing.enabled {
        return None;
    }
    let mut hasher = DefaultHasher::new();
    (view.windows[thing.window].key, thing.key, &thing.role, &thing.names).hash(&mut hasher);
    let r = thing.rect;
    [r.x, r.y, r.w, r.h].map(f64::to_bits).hash(&mut hasher);
    at.map(|(x, y)| (x.to_bits(), y.to_bits())).hash(&mut hasher);
    Some(format!("{:x}", hasher.finish()))
}

fn name_at_risk<'a>(names: impl Iterator<Item = &'a String> + Clone) -> String {
    names.clone().find(|n| judge::words_risk(n).is_some()).or_else(|| names.clone().next()).cloned().unwrap_or_default()
}

/// A click of an agent at a point of this window.
fn clicked(view: &View, window: usize, at: (f64, f64), single_left: bool) -> Assessment {
    let around = window_texts(view, window);
    let inside = |t: &Thing| {
        let r = t.rect;
        t.window == window && at.0 >= r.x && at.0 < r.x + r.w && at.1 >= r.y && at.1 < r.y + r.h
    };
    let mut hits: Vec<usize> = (0..view.things.len()).filter(|&i| inside(&view.things[i])).collect();
    let size = |i: &usize| view.things[*i].rect.w * view.things[*i].rect.h;
    hits.sort_by(|a, b| size(a).total_cmp(&size(b)));
    let chain: Vec<Under> = hits
        .iter()
        .map(|&i| {
            let t = &view.things[i];
            Under { role: t.role.clone(), names: t.names.clone(), press: false }
        })
        .collect();
    // The list does not say what lies on top, so a risky name anywhere under the point is enough to ask.
    let pressed: Vec<&Under> = chain.iter().filter(|under| judge::takes_press(under)).collect();
    let named = pressed.iter().flat_map(|under| &under.names).find_map(|name| judge::words_risk(name));
    // A window that was not read to the end may have anything there.
    let unread = (!view.complete).then_some(Kind::Unnamed);
    if let Some(kind) = named.or_else(|| judge::risk_under(&chain, around.as_deref())).or(unread) {
        let first = chain.iter().position(judge::takes_press).unwrap_or(0);
        let label = if named.is_some() {
            name_at_risk(pressed.iter().flat_map(|under| &under.names))
        } else {
            name_at_risk(chain.iter().take(first + 1).flat_map(|under| &under.names))
        };
        let about = if judge::words_risk(&label).is_some() {
            String::new()
        } else {
            around
                .iter()
                .flatten()
                .find(|text| judge::words_risk(text).is_some())
                .map(|text| text.chars().take(120).collect())
                .unwrap_or_default()
        };
        return Assessment::Risk(Risk { kind, label, about, seen: mark_window(view, window) });
    }
    let control = hits.iter().zip(&chain).find(|(i, under)| judge::takes_press(under) || judge::is_field(&view.things[**i]));
    let mark = control.filter(|_| single_left).and_then(|(&i, _)| local(view, i, Some(at)));
    Assessment::Local { local: mark.unwrap_or_default() }
}

/// A key or a text of an agent in this window.
fn typed(view: &View, window: usize, act: &Act) -> Result<Assessment, String> {
    let at = view.focused.filter(|&i| view.things[i].window == window);
    let focused = at.map(|i| {
        let t = &view.things[i];
        Focused {
            field: judge::is_field(t),
            press: !judge::is_field(t),
            names: t.names.clone(),
            default_button: None,
            around: window_texts(view, window),
            plain_return: false,
            web: t.web,
        }
    });
    let kind = match act {
        Act::Key { key } => {
            let (_, mods) = keys::parse_combo(key)?;
            // On a PC Ctrl does what ⌘ does on a Mac: Ctrl+Return sends.
            judge::risk_key(&keys::key_name(key), keys::for_pc(mods).ctrl, mods.shift, focused.as_ref())
        }
        Act::Type { text } => judge::risk_text(text, focused.as_ref()),
        Act::Click { .. } => Some(Kind::Unnamed),
    };
    Ok(match kind {
        Some(kind) => Assessment::Risk(Risk {
            kind,
            label: focused.map(|f| name_at_risk(f.names.iter())).unwrap_or_default(),
            about: String::new(),
            seen: mark_window(view, window),
        }),
        None => Assessment::Local { local: at.and_then(|i| local(view, i, None)).unwrap_or_default() },
    })
}

/// What lies at these points of one window, for strokes that would begin or end there. An error when not all was read.
pub fn under(app: &AppHandle, points: &[(f64, f64)], window: i64) -> Result<Vec<judge::Met>, String> {
    let backend = platform::backend();
    let epoch = begin_unlocked(app)?;
    backend.require_access()?;
    let unread = || String::from("This window cannot be read");
    let read = backend.read_front_window(READ_LIMIT, None)?.ok_or_else(unread)?;
    let front = judge::front_window(&read.view);
    if !read.view.complete || read.view.windows.get(front).map(|one| one.key) != Some(window as u64) {
        return Err(unread());
    }
    let lying = read.lying.ok_or_else(unread)?;
    let place = backend.window_box(window)?.ok_or_else(unread)?;
    let mut met = Vec::new();
    for &(x, y) in points {
        if backend.window_at(app, x, y)?.id != Some(window) {
            return Err("Another window lies there".into());
        }
        let here = |r: &Rect| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        let mut hits: Vec<&Lying> = lying.iter().filter(|one| here(&one.rect)).collect();
        // Only the window: the program does not tell what it shows there.
        if hits.is_empty() {
            return Err(unread());
        }
        hits.sort_by(|a, b| (a.rect.w * a.rect.h).total_cmp(&(b.rect.w * b.rect.h)));
        let mut chain = Vec::new();
        for one in hits {
            let press = match one.press {
                Press::No => false,
                Press::Yes => true,
                Press::Ask => backend.presses(one.key)?,
            };
            chain.push((Under { role: one.role.clone(), names: one.names.clone(), press }, one.key, Some(one.rect)));
        }
        met.push(judge::met(&chain, (place.x, place.y)));
    }
    app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
    Ok(met)
}

/// Why Desk must ask before this step of an agent. An error counts as "nobody can tell", never as an ordinary step.
pub fn risk(app: &AppHandle, act: &Act) -> Result<Assessment, String> {
    let backend = platform::backend();
    if !backend.supported() {
        return Err(crate::screen::UNSUPPORTED.into());
    }
    let epoch = begin_unlocked(app)?;
    backend.require_access()?;
    let read = backend
        .read_front_window(Duration::from_millis(900), None)?
        .ok_or("This window cannot be read")?;
    let window = judge::front_window(&read.view);
    let key = read.view.windows.get(window).ok_or("This window cannot be read")?.key;
    let found = match act {
        Act::Click { x, y, button, double } => {
            // The window at the point need not be the one that was read.
            if backend.window_at(app, *x, *y)?.id.map(|id| id as u64) != Some(key) {
                return Err("Another window lies there".into());
            }
            clicked(&read.view, window, (*x, *y), button == "left" && !double)
        }
        _ => typed(&read.view, window, act)?,
    };
    app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::quick::judge::Window;

    fn thing(key: u64, role: &str, name: &str, value: Value) -> Thing {
        let rect = Rect { x: 0., y: key as f64 * 40., w: 100., h: 30. };
        Thing { key, role: role.into(), subrole: String::new(), names: vec![name.into()], id: String::new(), value, rect, enabled: true, secure: false, window: 0, parent: None, web: false }
    }
    fn view(things: Vec<Thing>) -> View {
        View { windows: vec![Window { key: 9, title: "Okno".into(), modal: false }], things, focused: None, complete: true }
    }
    fn button(name: &str) -> View {
        view(vec![thing(1, "AXStaticText", name, Value::None), thing(2, "AXButton", "OK", Value::None)])
    }

    /// The text on the screen may change between the question and the press.
    #[test]
    fn a_yes_never_covers_what_has_changed_since() {
        let click = Intent::Click { name: "OK".into() };
        let calm = build_plan("App".into(), button("Zapisano plik"), click.clone(), 1);
        assert!(calm.risk.is_none());
        assert!(matches!(again(&calm, &button("Zapisano plik")), Again::There(1)));
        assert!(matches!(again(&calm, &button("Usunąć wszystkie pliki?")), Again::Gone), "nobody was asked about this");

        let risky = build_plan("App".into(), button("Usunąć plik?"), click, 1);
        assert_eq!(risky.risk, Some(Kind::Delete));
        assert!(matches!(again(&risky, &button("Usunąć plik?")), Again::There(1)));
        assert!(matches!(again(&risky, &button("Usunąć wszystkie pliki?")), Again::Ask { target: 1, late: false }));
        let mut part = button("Usunąć plik?");
        part.complete = false;
        assert!(!matches!(again(&risky, &part), Again::There(_)));
    }

    #[test]
    fn a_click_of_an_agent_is_ordinary_only_when_all_that_lies_there_is_known() {
        let at = (50., 90.);
        let ordinary = clicked(&button("Zapisano plik"), 0, at, true);
        assert!(matches!(&ordinary, Assessment::Local { local } if !local.is_empty()));
        assert!(matches!(clicked(&button("Usunąć plik?"), 0, at, true), Assessment::Risk(Risk { kind: Kind::Delete, .. })));
        assert!(matches!(clicked(&button("Zapisano plik"), 0, (500., 500.), true), Assessment::Risk(Risk { kind: Kind::Unnamed, .. })));
        // A risky button hidden under a larger or smaller neighbour still asks.
        let mut two = button("Zapisano plik");
        two.things.push(Thing { rect: Rect { x: 0., y: 0., w: 900., h: 900. }, ..thing(3, "AXButton", "Usuń", Value::None) });
        assert!(matches!(clicked(&two, 0, at, true), Assessment::Risk(Risk { kind: Kind::Delete, .. })));
        two.complete = false;
        assert!(matches!(clicked(&two, 0, at, true), Assessment::Risk(_)));
    }
}
