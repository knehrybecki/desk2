//! What an agent's step would press: read through Accessibility, judged by the
//! rules in `judge`. Only names are read, never what stands in a field.
use super::{
    judge::{self, Focused, Kind, Under},
    tree,
};
use crate::screen::{ax::{string, Node}, keys};
use serde::{Deserialize, Serialize};
use std::{
    collections::{VecDeque, hash_map::DefaultHasher},
    hash::{Hash, Hasher},
    time::{Duration, Instant},
};

/// A step of an agent that may press something.
#[derive(Deserialize, Clone)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Act {
    Click { x: f64, y: f64 },
    Type { text: String },
    Key { key: String },
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Risk {
    pub kind: Kind,
    /// The name the program gives what it presses; empty when it gives none.
    pub label: String,
    /// What the window says that made a plain "OK" risky; otherwise empty.
    pub about: String,
    /// A mark of the window with its texts, to compare after a yes (`mark`).
    pub seen: String,
}

/// What stands in the window that is asked about, in short. Empty when it was not all read: a yes cannot be checked
/// then. "blind" when the application answers that it has no window, so only the window's number can be compared.
fn mark(pid: i32, window: Option<&Node>) -> String {
    let Some(app) = app_of(pid) else { return String::new() };
    let Some(window) = window else {
        // A read that failed proves nothing.
        let none = app.read("AXWindows").is_ok_and(|list| list.as_ref().map(Node::all).unwrap_or_default().is_empty());
        return if none { "blind".into() } else { String::new() };
    };
    let view = tree::read(&app, Duration::from_millis(1500)).view;
    let at = view.windows.iter().position(|w| w.key == window.key());
    let Some(asked) = at.and_then(|i| judge::asked(&view, i)) else { return String::new() };
    let mut hasher = DefaultHasher::new();
    asked.hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

/// The text of an attribute, empty when there is none; None when it was not read.
fn answered(node: &Node, key: &str) -> Option<String> {
    Some(node.read(key).ok()?.as_ref().and_then(string).unwrap_or_default())
}

/// The names of an element, and whether all of them were read.
fn names(node: &Node) -> (Vec<String>, bool) {
    let mut read: Vec<Option<String>> = ["AXTitle", "AXDescription", "AXHelp"].iter().map(|key| answered(node, key)).collect();
    let role = answered(node, "AXRole");
    if role.as_deref() == Some("AXStaticText") {
        read.insert(0, answered(node, "AXValue"));
    }
    read.push(role.map(|_| String::new()));
    let all = read.iter().all(Option::is_some);
    (read.into_iter().flatten().filter(|name| !name.is_empty()).collect(), all)
}

fn names_of(node: &Node) -> Vec<String> {
    names(node).0
}

fn children(node: &Node) -> Option<Vec<Node>> {
    Some(node.read("AXChildren").ok()?.as_ref().map(Node::all).unwrap_or_default())
}

/// The texts that lie in it, as much as is read in a moment, and whether that was all.
fn written_in(node: &Node, most: usize) -> (Vec<String>, bool) {
    let until = Instant::now() + Duration::from_millis(400);
    let mut texts = Vec::new();
    let Some(first) = children(node) else { return (texts, false) };
    let mut queue: VecDeque<Node> = first.into();
    let mut seen = 0;
    let mut all = true;
    while let Some(child) = queue.pop_front() {
        seen += 1;
        if seen > most || Instant::now() > until {
            all = false;
            break;
        }
        let child = child.answer_within(0.2);
        match answered(&child, "AXRole") {
            Some(role) if matches!(role.as_str(), "AXStaticText" | "AXImage" | "AXHeading") => {
                let (found, whole) = names(&child);
                texts.extend(found);
                all &= whole;
            }
            Some(_) => {}
            None => all = false,
        }
        match children(&child) {
            Some(next) => queue.extend(next),
            None => all = false,
        }
    }
    (texts, all)
}

/// The title and texts of a window; None when they were not all read.
fn about(window: &Node) -> Option<Vec<String>> {
    let (texts, all) = written_in(window, 300);
    let title = answered(window, "AXTitle")?;
    all.then(|| [vec![title], texts].concat())
}

/// The line of the window to show under a button whose own name says nothing.
fn reason(label: &str, around: Option<&[String]>) -> String {
    if judge::words_risk(label).is_some() {
        return String::new();
    }
    let said = around.into_iter().flatten().find(|text| judge::words_risk(text).is_some());
    said.map(|text| text.chars().take(120).collect()).unwrap_or_default()
}

fn app_of(pid: i32) -> Option<Node> {
    Some(Node::application(pid)?.answer_within(0.4))
}

/// A click at a point of the desktop, in the application that gets it.
pub fn click(pid: i32, (x, y): (f64, f64)) -> Option<Risk> {
    let until = Instant::now() + Duration::from_millis(900);
    let mut chain = Vec::new();
    let mut window = None;
    let mut next = app_of(pid).and_then(|app| app.at(x, y));
    while let Some(node) = next.take().filter(|_| chain.len() < 7 && Instant::now() < until) {
        let node = node.answer_within(0.2);
        let role = node.text("AXRole");
        let mut names = names_of(&node);
        let press = node.can_press();
        if names.is_empty() && press {
            names = written_in(&node, 40).0;
        }
        // A window has no window of its own: a canvas gives nothing else under the pointer.
        window = window.or_else(|| node.node("AXWindow")).or_else(|| (role == "AXWindow").then(|| node.clone()));
        next = node.node("AXParent").filter(|_| !matches!(role.as_str(), "AXWindow" | "AXApplication"));
        chain.push(Under { role, names, press });
    }
    let around = window.as_ref().and_then(about);
    let kind = judge::risk_under(&chain, around.as_deref())?;
    // Names up to what takes the press: further out stands the window, not the button.
    let pressed = chain.iter().position(judge::takes_press).unwrap_or(0);
    let label = label_of(chain.iter().take(pressed + 1).flat_map(|under| &under.names));
    let about = reason(&label, around.as_deref());
    Some(Risk { kind, label, about, seen: mark(pid, window.as_ref()) })
}

/// The name that made it risky, and only without one the first name there is.
fn label_of<'a>(names: impl Iterator<Item = &'a String> + Clone) -> String {
    names.clone().find(|name| judge::words_risk(name).is_some()).or_else(|| names.clone().next()).cloned().unwrap_or_default()
}

/// Applications (bundle identifiers) in which Return in a large text field only starts a new line.
const EDITORS: &[&str] = &["com.apple.Notes", "com.apple.TextEdit", "com.apple.iWork.Pages", "com.microsoft.Word"];

/// Inside a web page, where the page itself names its fields; also when that was not read.
fn in_page(node: &Node) -> bool {
    let mut next = Some(node.clone());
    for _ in 0..40 {
        let Some(node) = next else { return false };
        match answered(&node, "AXRole").as_deref() {
            Some("AXWindow" | "AXApplication") => return false,
            Some("AXWebArea") | None => return true,
            _ => {}
        }
        match node.read("AXParent") {
            Ok(parent) => next = parent.and_then(Node::from),
            Err(_) => return true,
        }
    }
    true
}

fn focused(pid: i32, app_id: &str) -> Option<Focused> {
    let app = app_of(pid)?;
    let node = app.node("AXFocusedUIElement")?.answer_within(0.3);
    let role = answered(&node, "AXRole").filter(|role| !role.is_empty())?;
    let field = matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField");
    let web = in_page(&node);
    let plain_return = !web
        && (role == "AXSearchField"
            || (field && node.text("AXSubrole") == "AXSearchField")
            || (role == "AXTextArea" && EDITORS.contains(&app_id)));
    let mut names = names_of(&node);
    if field {
        names.extend([node.text("AXPlaceholderValue")]);
        names.retain(|name| !name.is_empty());
    }
    let window = app.node("AXFocusedWindow").map(|window| window.answer_within(0.3));
    let default_button = window.as_ref().and_then(|window| window.node("AXDefaultButton")).map(|button| {
        let button = button.answer_within(0.2);
        let names = names_of(&button);
        if names.is_empty() { written_in(&button, 40).0 } else { names }
    });
    let press = !field && node.can_press();
    if names.is_empty() && press {
        names = written_in(&node, 40).0;
    }
    let around = window.and_then(|window| about(&window));
    Some(Focused { field, press, names, default_button, around, plain_return, web })
}

fn pressed(kind: Kind, focused: Option<&Focused>, seen: String) -> Risk {
    let names = focused.and_then(|f| if f.press { Some(&f.names) } else { f.default_button.as_ref() });
    let label = label_of(names.into_iter().flatten());
    let about = reason(&label, focused.and_then(|f| f.around.as_deref()));
    Risk { kind, label, about, seen }
}

/// A key or a text in the application in front. `app_id`: its bundle identifier.
pub fn typed(pid: i32, app_id: &str, act: &Act) -> Result<Option<Risk>, String> {
    let focused = focused(pid, app_id);
    let kind = match act {
        Act::Key { key } => {
            let (_, mods) = keys::parse_combo(key)?;
            judge::risk_key(&keys::key_name(key), mods.cmd, mods.shift, focused.as_ref())
        }
        Act::Type { text } => judge::risk_text(text, focused.as_ref()),
        Act::Click { .. } => None,
    };
    Ok(kind.map(|kind| {
        let window = app_of(pid).and_then(|app| app.node("AXFocusedWindow"));
        pressed(kind, focused.as_ref(), mark(pid, window.as_ref()))
    }))
}
