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
    Click { x: f64, y: f64, button: String, double: bool },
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

#[derive(Serialize)]
#[serde(untagged)]
pub enum Assessment {
    Risk(Risk),
    /// Identity of a known ordinary action's receiver; empty if it could not be established.
    Local {
        local: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        opens: Option<String>,
        /// Plain words in the browser's address bar or in a program's search field, or Return in that address bar:
        /// they only look something up, so Desk does not ask about them in any mode.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        plain: bool,
    },
}

impl Assessment {
    fn local(local: Option<String>) -> Self {
        Self::Local { local: local.unwrap_or_default(), opens: None, plain: false }
    }
}

/// The mark of an application that answers that it has no window at all (a game, a canvas of its own). Nothing in it
/// can be read, so a yes holds only for the same window number and the same point, which the page compares.
const BLIND: &str = "blind";

/// What stands in the window that is asked about, in short. Empty when it was not all read: a yes cannot be checked
/// then. `BLIND` when the application answers that it has no window.
fn mark(pid: i32, window: Option<&Node>) -> String {
    let Some(app) = app_of(pid) else { return String::new() };
    let Some(window) = window else {
        // A read that failed proves nothing.
        let none = app.read("AXWindows").is_ok_and(|list| list.as_ref().map(Node::all).unwrap_or_default().is_empty());
        return if none { BLIND.into() } else { String::new() };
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

/// A short-lived comparison of a window and its exact control. Contains no readable screen text.
fn local_mark(pid: i32, window: Option<&Node>, node: &Node, role: &str, names: &[String], at: Option<(f64, f64)>) -> Option<String> {
    let mut hash = DefaultHasher::new();
    let rect = node.rect()?;
    if let Some((x, y)) = at {
        if x < rect.x || y < rect.y || x >= rect.x + rect.w || y >= rect.y + rect.h {
            return None;
        }
        (x.to_bits(), y.to_bits()).hash(&mut hash);
    }
    let subrole = answered(node, "AXSubrole")?;
    let identifier = answered(node, "AXIdentifier")?;
    pid.hash(&mut hash);
    window.map(Node::key).hash(&mut hash);
    (node.key(), role, subrole, identifier, names).hash(&mut hash);
    [rect.x, rect.y, rect.w, rect.h].map(f64::to_bits).hash(&mut hash);
    Some(format!("{:x}", hash.finish()))
}

/// A click at a point of the desktop, in the application that gets it.
pub fn click(pid: i32, dock: bool, at: (f64, f64), single_left: bool) -> Assessment {
    let (x, y) = at;
    let until = Instant::now() + Duration::from_millis(900);
    let mut chain: Vec<Under> = Vec::new();
    let mut hit = Vec::new();
    let mut window = None;
    let mut next = app_of(pid).and_then(|app| app.at(x, y));
    while let Some(node) = next.take().filter(|_| chain.len() < 12 && Instant::now() < until) {
        let node = node.answer_within(0.2);
        let role = node.text("AXRole");
        let (mut names, mut all) = names(&node);
        if dock && single_left && role == "AXDockItem"
            && node.text("AXSubrole") == "AXApplicationDockItem"
            && all
            && let Some(opens) = answered(&node, "AXTitle").filter(|title| !title.trim().is_empty())
            && let Some(local) = local_mark(pid, None, &node, &role, &names, Some(at))
        {
            // The input adapter also binds this point to the Dock's actual CG window.
            return Assessment::Local { local, opens: Some(opens), plain: false };
        }
        let press = node.can_press();
        if names.is_empty() && (press || matches!(role.as_str(), "AXRow" | "AXCell")) {
            (names, all) = written_in(&node, 40);
            if names.is_empty() {
                names = chain.iter().flat_map(|u| u.names.iter().cloned()).collect();
            }
        }
        window = window.or_else(|| node.node("AXWindow")).or_else(|| (role == "AXWindow").then(|| node.clone()));
        next = node.node("AXParent").filter(|_| !matches!(role.as_str(), "AXWindow" | "AXApplication"));
        chain.push(Under { role, names, press });
        hit.push((node, all));
    }
    let immediate = judge::risk_under(&chain, None);
    let around = (immediate == Some(Kind::Unnamed)).then(|| window.as_ref().and_then(about)).flatten();
    if let Some(kind) = judge::risk_under(&chain, around.as_deref()) {
        // Names up to what takes the press: further out stands the window, not the button.
        let pressed = chain.iter().position(judge::takes_press).unwrap_or(0);
        let label = label_of(chain.iter().take(pressed + 1).flat_map(|under| &under.names));
        let about = reason(&label, around.as_deref());
        return Assessment::Risk(Risk { kind, label, about, seen: mark(pid, window.as_ref()) });
    }
    let local = window.as_ref().and_then(|window| {
        if !single_left || chain.first().is_none_or(|under| under.role.is_empty()) {
            return None;
        }
        let in_list = chain.iter().any(|u| matches!(u.role.as_str(), "AXOutline" | "AXTable" | "AXList"));
        let in_outline = chain.iter().any(|u| u.role == "AXOutline");
        let control = chain.iter().position(|u| {
            judge::takes_press(u) || matches!(u.role.as_str(), "AXTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox")
        });
        let (i, row_item) = match control {
            Some(i) => (i, false),
            None => {
                // Sidebar or list item (e.g. macOS System Settings AXOutline): AXRow, AXCell, or AXStaticText in it.
                let is_row = |u: &Under| matches!(u.role.as_str(), "AXRow" | "AXCell") || (in_list && u.role == "AXStaticText");
                (chain.iter().position(|u| is_row(u) && !u.names.is_empty())?, true)
            }
        };
        let under = &chain[i];
        let (node, all) = &hit[i];
        if !all || under.names.is_empty() || node.secret()
            || !(row_item || matches!(under.role.as_str(), "AXButton" | "AXLink" | "AXTab" | "AXCheckBox" | "AXRadioButton" | "AXTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox"))
        {
            return None;
        }
        let local = local_mark(pid, Some(window), node, &under.role, &under.names, Some(at))?;
        // Selecting an ordinary sidebar row in a native outline (outside a web page) only switches view.
        let plain = row_item && in_outline && !in_page(node);
        Some(Assessment::Local { local, opens: None, plain })
    });
    local.unwrap_or_else(|| Assessment::local(None))
}

/// What lies at a point, for a stroke that would begin or end there. None when not all of it was read.
pub fn met(pid: i32, (x, y): (f64, f64), origin: (f64, f64)) -> Option<judge::Met> {
    let until = Instant::now() + Duration::from_millis(900);
    let mut chain = Vec::new();
    let mut node = app_of(pid)?.at(x, y)?;
    loop {
        // Deeper than any page that was seen; whatever is above it would stay unknown.
        if chain.len() >= 60 || Instant::now() > until {
            return None;
        }
        node = node.answer_within(0.2);
        let role = answered(&node, "AXRole").filter(|role| !role.is_empty())?;
        if matches!(role.as_str(), "AXWindow" | "AXApplication") {
            // Only the window: the program does not tell what it shows there.
            return (!chain.is_empty()).then(|| judge::met(&chain, origin));
        }
        let (names, all) = names(&node);
        if !all {
            return None;
        }
        let press = node.takes_press()?;
        chain.push((Under { role, names, press }, node.key(), node.rect()));
        // Without a parent nobody knows what it lies in.
        node = node.node("AXParent")?;
    }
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

/// The browser itself handles these exact combinations. No substring or modifier fallbacks.
fn browser_shortcut(app_id: &str, key: &str, mods: keys::Modifiers) -> bool {
    if !super::apps::is_browser(app_id) || mods.alt {
        return false;
    }
    if mods.ctrl {
        return !mods.cmd && key == "tab";
    }
    mods.cmd && match key {
        "t" | "l" | "r" | "[" | "]" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" => !mods.shift,
        _ => false,
    }
}

/// A key or a text in the application in front. `app_id`: its bundle identifier.
pub fn typed(pid: i32, app_id: &str, act: &Act) -> Result<Option<Assessment>, String> {
    // `bare`: Return or Enter alone, without a modifier.
    let (kind, focus, bare) = match act {
        Act::Key { key } => {
            let (_, mods) = keys::parse_combo(key)?;
            let name = keys::key_name(key);
            // These shortcuts need neither the contents of the window nor the focused field to classify them.
            if browser_shortcut(app_id, &name, mods) {
                let local = app_of(pid).and_then(|app| app.node("AXFocusedWindow")).map(|window| {
                    let mut hash = DefaultHasher::new();
                    (pid, window.key()).hash(&mut hash);
                    format!("{:x}", hash.finish())
                });
                return Ok(Some(Assessment::local(local)));
            }
            let focus = (!mods.cmd && matches!(name.as_str(), "return" | "enter" | "space" | "delete" | "backspace"))
                .then(|| focused(pid, app_id)).flatten();
            let kind = judge::risk_key(&name, mods.cmd, mods.shift, focus.as_ref());
            let bare = !mods.cmd && !mods.ctrl && !mods.alt && !mods.shift && matches!(name.as_str(), "return" | "enter");
            (kind, focus, bare)
        }
        Act::Type { text } => {
            let focus = text.contains([' ', '\r', '\n']).then(|| focused(pid, app_id)).flatten();
            let kind = judge::risk_text(text, focus.as_ref());
            (kind, focus, false)
        }
        Act::Click { .. } => return Ok(None),
    };
    let app = app_of(pid);
    let window = app.as_ref().and_then(|app| app.node("AXFocusedWindow"));
    if let Some(kind) = kind {
        return Ok(Some(Assessment::Risk(pressed(kind, focus.as_ref(), mark(pid, window.as_ref())))));
    }
    let local = window.and_then(|window| {
        let node = app?.node("AXFocusedUIElement")?.answer_within(0.2);
        let role = answered(&node, "AXRole")?;
        let (mut names, all) = names(&node);
        if node.secret() || !all || !matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox") {
            return None;
        }
        let local = local_mark(pid, Some(&window), &node, &role, &names, None)?;
        // Fields of the program itself, never of a page: a page names its own fields as it likes.
        let outside = !in_page(&node);
        names.extend(answered(&node, "AXPlaceholderValue").filter(|text| !text.is_empty()));
        let address = outside && role != "AXTextArea" && super::apps::is_browser(app_id) && judge::address_bar(&names);
        let search = outside && (role == "AXSearchField" || node.text("AXSubrole") == "AXSearchField");
        let plain = match act {
            Act::Type { text } => judge::looks_up(text) && (address || search),
            // What is in the bar now, however it came there, and not only what Desk itself has typed.
            _ => bare && address && answered(&node, "AXValue").is_some_and(|value| judge::looks_up(&value)),
        };
        Some(Assessment::Local { local, opens: None, plain })
    });
    Ok(Some(local.unwrap_or_else(|| Assessment::local(None))))
}
