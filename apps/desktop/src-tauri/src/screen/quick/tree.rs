//! Reads all windows of one application through Accessibility and acts on its
//! controls, without the mouse and the keyboard. What stands in a field stays
//! in here; what stands in a password field is never read.
use super::judge::{self, Thing, Value, View, Window};
use crate::screen::{
    ax::{Node, POINT, SIZE, pair, string},
    frame::Rect,
};
use core_foundation::{
    array::CFArray,
    base::{CFType, TCFType},
    boolean::CFBoolean,
    number::CFNumber,
    string::CFString,
};
use std::{
    collections::{HashMap, VecDeque},
    hash::{DefaultHasher, Hash, Hasher},
    time::{Duration, Instant},
};

const NODES: usize = 6000;
/// kAXErrorInvalidUIElement: the element is no longer there.
const GONE: i32 = -25202;
/// A longer text is only counted.
const LONG: i64 = 200_000;

/// SAFETY of `Send`: an AXUIElement is an immutable token that names a control
/// of another process; every call on it is a message to that process.
pub struct Held(pub Node);
unsafe impl Send for Held {}

/// `view` and, beside it, the controls themselves and the texts of the fields.
pub struct Tree {
    pub view: View,
    pub nodes: Vec<Held>,
    pub windows: Vec<Held>,
    texts: HashMap<usize, String>,
}

impl Tree {
    pub fn text(&self, field: usize) -> Option<&str> {
        self.texts.get(&field).map(String::as_str)
    }
}

fn hash(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}
pub fn number(v: &CFType) -> Option<i64> {
    v.downcast::<CFNumber>()
        .and_then(|n| n.to_i64())
        .or_else(|| v.downcast::<CFBoolean>().map(|b| bool::from(b).into()))
}
fn within(a: &Rect, b: &Rect) -> bool {
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}
fn both(a: Rect, b: Rect) -> Rect {
    let (x, y) = (a.x.max(b.x), a.y.max(b.y));
    Rect { x, y, w: ((a.x + a.w).min(b.x + b.w) - x).max(0.), h: ((a.y + a.h).min(b.y + b.h) - y).max(0.) }
}

/// The text of a field as it is now; None when it is a password, too long or not a text.
pub fn field_text(node: &Node) -> Option<String> {
    if node.secret() || node.get("AXNumberOfCharacters").as_ref().and_then(number).is_some_and(|n| n > LONG) {
        return None;
    }
    match node.read("AXValue") {
        Ok(Some(v)) => v.downcast::<CFString>().map(|s| s.to_string()),
        Ok(None) => Some(String::new()),
        // Not the same as empty: nobody knows what stands there.
        Err(_) => None,
    }
}

const KEYS: [&str; 16] = [
    "AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXHelp", "AXPosition", "AXSize", "AXChildren", "AXEnabled",
    "AXHidden", "AXFocused", "AXPlaceholderValue", "AXTitleUIElement", "AXProtectedContent", "AXSelected",
    "AXIdentifier",
];

struct Next {
    node: Node,
    window: usize,
    parent: Option<usize>,
    /// What of it can be seen.
    clip: Rect,
    web: bool,
}

/// Everything the application shows now. `most`: how long to read at most.
pub fn read(app: &Node, most: Duration) -> Tree {
    let until = Instant::now() + most;
    let keys = CFArray::from_CFTypes(&KEYS.map(CFString::new));
    let mut tree = Tree { view: View { complete: true, ..View::default() }, nodes: vec![], windows: vec![], texts: HashMap::new() };
    let mut queue = VecDeque::new();
    let mut roots = app.list("AXWindows");
    if roots.is_empty() {
        roots.extend(app.node("AXFocusedWindow").or_else(|| app.node("AXMainWindow")));
    }
    for window in roots {
        let window = window.answer_within(0.4);
        let minimized = window.get("AXMinimized").as_ref().and_then(number) == Some(1);
        let Some(clip) = window.rect().filter(|_| !minimized) else { continue };
        let modal = window.get("AXModal").as_ref().and_then(number) == Some(1)
            || matches!(window.text("AXSubrole").as_str(), "AXDialog" | "AXSystemDialog");
        tree.view.windows.push(Window { key: window.key(), title: window.text("AXTitle"), modal });
        tree.windows.push(Held(window.clone()));
        let window_index = tree.windows.len() - 1;
        let children = window.read("AXChildren");
        tree.view.complete &= children.is_ok();
        for node in children.ok().flatten().as_ref().map(Node::all).unwrap_or_default() {
            queue.push_back(Next { node, window: window_index, parent: None, clip, web: false });
        }
    }
    let focused = app.node("AXFocusedUIElement").map(|node| node.key());
    let mut own_focus = None;
    let mut count = 0;
    while let Some(Next { node, mut window, mut parent, mut clip, mut web }) = queue.pop_front() {
        count += 1;
        if count > NODES || Instant::now() > until {
            tree.view.complete = false;
            break;
        }
        let node = node.answer_within(0.3);
        let attrs = match node.try_attributes(&keys) {
            Ok(attrs) => attrs,
            // It has gone meanwhile.
            Err(GONE) => continue,
            // The application did not answer: what is in there was not read.
            Err(_) => {
                tree.view.complete = false;
                continue;
            }
        };
        let get = |i: isize| attrs.get(i);
        let text = |i| get(i).as_deref().and_then(string).unwrap_or_default();
        let flag = |i| get(i).as_deref().and_then(number);
        if flag(9) == Some(1) {
            continue;
        }
        let (role, subrole) = (text(0), text(1));
        let place = (get(5).and_then(|v| pair(&v, POINT)), get(6).and_then(|v| pair(&v, SIZE)));
        let rect = match place {
            (Some([x, y]), Some([w, h])) => Some(Rect { x, y, w, h }),
            _ => None,
        };
        let shown = rect.filter(|r| r.w > 0. && r.h > 0.);
        // Below the edge of its window or scrolled away: not on the screen.
        let menu = matches!(role.as_str(), "AXMenu" | "AXMenuItem");
        if let Some(r) = &shown
            && !menu
            && !within(r, &clip)
        {
            continue;
        }
        if role == "AXSheet" || matches!(subrole.as_str(), "AXApplicationDialog" | "AXApplicationAlertDialog") {
            let title = [text(2), text(3)].into_iter().find(|t| !t.is_empty()).unwrap_or_default();
            tree.view.windows.push(Window { key: node.key(), title, modal: true });
            tree.windows.push(Held(node.clone()));
            window = tree.windows.len() - 1;
            if let Some(r) = rect.filter(|_| role == "AXSheet") {
                clip = r;
            }
        }
        web |= role == "AXWebArea";
        let known = matches!(
            role.as_str(),
            "AXButton" | "AXLink" | "AXMenuItem" | "AXMenuButton" | "AXPopUpButton" | "AXCheckBox" | "AXRadioButton" | "AXSwitch"
                | "AXTab" | "AXDisclosureTriangle" | "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField"
                | "AXStaticText" | "AXHeading" | "AXTabGroup" | "AXScrollArea" | "AXWebArea" | "AXImage" | "AXRow" | "AXSlider"
                | "AXProgressIndicator"
        );
        if let Some(rect) = shown.filter(|_| known) {
            let secure = subrole == "AXSecureTextField" || flag(13) == Some(1);
            let index = tree.nodes.len();
            let mut names: Vec<String> = [text(2), text(3)].into_iter().filter(|n| !n.is_empty()).collect();
            let field = matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField");
            if field {
                names.extend(get(12).and_then(|v| Node::from(v.clone())).map(|label| {
                    let label = label.answer_within(0.2);
                    [label.text("AXValue"), label.text("AXTitle")].into_iter().find(|t| !t.is_empty()).unwrap_or_default()
                }));
                names.extend([text(11)]);
                names.retain(|n| !n.is_empty());
            }
            if names.is_empty() {
                names.extend([text(4)].into_iter().filter(|n| !n.is_empty()));
            }
            // What a person reads or has chosen, read once. When it cannot be read, the view is not what they see.
            let chosen = matches!(role.as_str(), "AXCheckBox" | "AXRadioButton" | "AXSwitch" | "AXTab" | "AXDisclosureTriangle");
            let mut said = None;
            if !secure && (chosen || matches!(role.as_str(), "AXStaticText" | "AXPopUpButton")) {
                match node.read("AXValue") {
                    Ok(value) => said = value,
                    Err(_) => tree.view.complete = false,
                }
            }
            let value = if secure {
                Value::None
            } else if field {
                match field_text(&node) {
                    Some(text) => {
                        let value = Value::Field { hash: hash(&text), len: text.encode_utf16().count() };
                        tree.texts.insert(index, text);
                        value
                    }
                    None => {
                        let len = node.get("AXNumberOfCharacters").as_ref().and_then(number).unwrap_or(1);
                        Value::Field { hash: 0, len: len.unsigned_abs() as usize }
                    }
                }
            } else {
                match role.as_str() {
                    "AXStaticText" => {
                        let text = said.as_ref().and_then(string).unwrap_or_default();
                        if !text.is_empty() {
                            names.insert(0, text);
                        }
                        Value::None
                    }
                    _ if chosen => Value::State(said.as_ref().and_then(number).or_else(|| flag(14)).unwrap_or(0)),
                    "AXPopUpButton" => Value::Text(said.as_ref().and_then(string).unwrap_or_default()),
                    "AXRow" => Value::State(flag(14).unwrap_or(0)),
                    _ => Value::None,
                }
            };
            let key = node.key();
            if focused == Some(key) {
                tree.view.focused = Some(index);
            }
            if flag(10) == Some(1) && !matches!(role.as_str(), "AXWebArea" | "AXScrollArea") {
                own_focus = Some(index);
            }
            tree.view.things.push(Thing { key, role: role.clone(), subrole, names, id: text(15), value, rect, enabled: flag(8) != Some(0), secure, window, parent, web });
            tree.nodes.push(Held(node.clone()));
            parent = Some(index);
            if role == "AXScrollArea" {
                clip = both(clip, rect);
            }
        }
        // What is in a field is its text, already known.
        if matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXStaticText" | "AXScrollBar") {
            continue;
        }
        for node in get(7).map(|v| Node::all(&v)).unwrap_or_default() {
            queue.push_back(Next { node, window, parent, clip, web });
        }
    }
    tree.view.focused = tree.view.focused.or(own_focus);
    name_by_contents(&mut tree.view);
    tree
}

/// A control without a name is called what is written on it.
fn name_by_contents(view: &mut View) {
    let mut written: HashMap<usize, Vec<String>> = HashMap::new();
    for thing in view.things.iter().filter(|t| matches!(t.role.as_str(), "AXStaticText" | "AXHeading" | "AXImage")) {
        let mut at = thing.parent;
        while let Some(i) = at {
            if view.things[i].names.is_empty()
                && !matches!(view.things[i].role.as_str(), "AXScrollArea" | "AXWebArea" | "AXTabGroup")
                && !judge::is_field(&view.things[i])
            {
                written.entry(i).or_default().extend(thing.names.first().cloned());
            }
            at = view.things[i].parent;
        }
    }
    for (i, words) in written {
        view.things[i].names.push(words.join(" "));
    }
}

/// How far the contents of a scroll area have moved, in points.
pub struct Scrolled {
    pub offset: f64,
    /// The end of the way.
    pub most: f64,
    pub page: f64,
    bar: Node,
}
pub fn scrolled(area: &Node) -> Option<Scrolled> {
    let shown = area.rect()?;
    let bar = area.node("AXVerticalScrollBar")?;
    let value = bar.get("AXValue")?.downcast::<CFNumber>()?.to_f64()?;
    // The document is the largest thing in it.
    let height = area
        .list("AXChildren")
        .iter()
        .filter(|child| !matches!(child.text("AXRole").as_str(), "AXScrollBar"))
        .filter_map(Node::rect)
        .map(|r| r.h)
        .fold(0., f64::max);
    let most = height - shown.h;
    (most > 2.).then_some(Scrolled { offset: value.clamp(0., 1.) * most, most, page: shown.h, bar })
}
impl Scrolled {
    pub fn go(&self, offset: f64) -> bool {
        self.bar.set("AXValue", CFNumber::from((offset / self.most).clamp(0., 1.)).as_CFType())
    }
}

/// The items of the menu bar whose names are among `names`: two levels, like
/// "File, New Tab".
pub fn menu_item(app: &Node, names: &[&str]) -> Option<Node> {
    let bar = app.node("AXMenuBar")?;
    let mut found = Vec::new();
    // The first menu is the Apple menu.
    for title in bar.list("AXChildren").into_iter().skip(1) {
        for menu in title.answer_within(0.3).list("AXChildren") {
            for item in menu.list("AXChildren") {
                let item = item.answer_within(0.3);
                if names.contains(&judge::norm(&item.text("AXTitle")).as_str())
                    && item.get("AXEnabled").as_ref().and_then(number) != Some(0)
                {
                    found.push(item);
                }
            }
        }
    }
    (found.len() == 1).then(|| found.remove(0))
}
