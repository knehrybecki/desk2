//! What an agent's step would press: read through Accessibility, judged by the
//! rules in `judge`. Only names are read, never what stands in a field.
use super::judge::{self, Focused, Kind, Under};
use crate::screen::{ax::Node, keys};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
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
    /// The name of what it presses; empty when it has none or nobody can tell.
    pub label: String,
}

fn names_of(node: &Node) -> Vec<String> {
    let mut names: Vec<String> = ["AXTitle", "AXDescription", "AXHelp"].iter().map(|key| node.text(key)).collect();
    if node.text("AXRole") == "AXStaticText" {
        names.insert(0, node.text("AXValue"));
    }
    names.retain(|name| !name.is_empty());
    names
}

/// The texts that lie in it, as much as is read in a moment, and whether that was all.
fn written_in(node: &Node, most: usize) -> (Vec<String>, bool) {
    let until = Instant::now() + Duration::from_millis(400);
    let mut texts = Vec::new();
    let mut queue: VecDeque<Node> = node.list("AXChildren").into();
    let mut seen = 0;
    let mut all = true;
    while let Some(child) = queue.pop_front() {
        seen += 1;
        if seen > most || Instant::now() > until {
            all = false;
            break;
        }
        let child = child.answer_within(0.2);
        if matches!(child.text("AXRole").as_str(), "AXStaticText" | "AXImage" | "AXHeading") {
            texts.extend(names_of(&child));
        }
        queue.extend(child.list("AXChildren"));
    }
    (texts, all)
}

/// The title and texts of a window; None when they were not all read.
fn about(window: &Node) -> Option<Vec<String>> {
    let (texts, all) = written_in(window, 300);
    all.then(|| [vec![window.text("AXTitle")], texts].concat())
}

fn app_of(pid: i32) -> Option<Node> {
    Some(Node::application(pid)?.answer_within(0.4))
}

/// A click at a point of the desktop, in the application that gets it.
pub fn click(pid: i32, (x, y): (f64, f64)) -> Option<Risk> {
    let until = Instant::now() + Duration::from_millis(900);
    let mut chain = Vec::new();
    let mut texts = Vec::new();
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
        window = window.or_else(|| node.node("AXWindow"));
        texts.push(names.first().cloned().unwrap_or_default());
        next = node.node("AXParent").filter(|_| !matches!(role.as_str(), "AXWindow" | "AXApplication"));
        chain.push(Under { role, names, press });
    }
    let around = window.and_then(|w| about(&w));
    let kind = judge::risk_under(&chain, around.as_deref())?;
    let label = texts.into_iter().find(|t| !t.is_empty() && judge::words_risk(t).is_some()).unwrap_or_default();
    Some(Risk { kind, label: if kind == Kind::Unnamed { String::new() } else { label } })
}

fn focused(pid: i32) -> Option<Focused> {
    let app = app_of(pid)?;
    let node = app.node("AXFocusedUIElement")?.answer_within(0.3);
    let role = node.text("AXRole");
    let field = matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField");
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
    Some(Focused { field, press, names, default_button, around })
}

fn pressed(kind: Kind, focused: Option<&Focused>) -> Risk {
    let label = focused
        .into_iter()
        .flat_map(|f| f.names.iter().filter(|_| f.press).chain(f.default_button.iter().flatten()))
        .find(|name| judge::words_risk(name).is_some());
    Risk { kind, label: label.cloned().unwrap_or_default() }
}

/// A key or a text in the application in front.
pub fn typed(pid: i32, act: &Act) -> Result<Option<Risk>, String> {
    let focused = focused(pid);
    let kind = match act {
        Act::Key { key } => {
            let (_, mods) = keys::parse_combo(key)?;
            judge::risk_key(&keys::key_name(key), mods.cmd, mods.shift, focused.as_ref())
        }
        Act::Type { text } => judge::risk_text(text, focused.as_ref()),
        Act::Click { .. } => None,
    };
    Ok(kind.map(|kind| pressed(kind, focused.as_ref())))
}
