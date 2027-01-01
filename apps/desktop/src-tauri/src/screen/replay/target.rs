//! A control as it is kept between two days: what it is called, what it is and what stands around it. There is no place in
//! it, so nothing can be pressed "where it used to be". Anything but exactly one match means that nothing is pressed.
use crate::screen::quick::judge::{self, Thing, View, norm};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct Target {
    /// As `play::Looked` names it.
    pub app: String,
    /// The title of its window.
    pub window: String,
    /// The window waits for an answer: a dialog, a sheet.
    #[serde(default)]
    pub modal: bool,
    pub role: String,
    #[serde(default)]
    pub names: Vec<String>,
    /// The identifier the program gives it; empty when it gives none.
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub web: bool,
    /// A password field.
    #[serde(default)]
    pub secret: bool,
    /// The kinds of what it lies in, the nearest first.
    #[serde(default)]
    pub path: Vec<String>,
    /// The names of the controls next to it, the nearest first.
    #[serde(default)]
    pub near: Vec<String>,
}

/// Why nothing is pressed.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Miss {
    Nothing,
    Several,
    Disabled,
    /// The window was not read to the end, so one match need not be the only one.
    Unread,
    /// Another window waits for an answer; what it says.
    Window(String),
}

const PATH: usize = 3;
const NEAR: usize = 3;

fn middle(t: &Thing) -> (f64, f64) {
    (t.rect.x + t.rect.w / 2., t.rect.y + t.rect.h / 2.)
}

fn path(view: &View, i: usize) -> Vec<String> {
    std::iter::successors(view.things[i].parent, |&p| view.things[p].parent).take(PATH).map(|p| view.things[p].role.clone()).collect()
}

/// Names of controls only. Texts, rows and links may be somebody's name or an amount, which do not belong in the file.
fn near(view: &View, i: usize, most: usize) -> Vec<String> {
    let (own, (x, y)) = (&view.things[i], middle(&view.things[i]));
    let mut found: Vec<(f64, &String)> = view
        .things
        .iter()
        .enumerate()
        .filter(|(j, t)| *j != i && t.window == own.window && !view.inside(*j, i) && !view.inside(i, *j))
        .filter(|(_, t)| judge::is_field(t) || judge::is_tab(t) || matches!(t.role.as_str(), "AXButton" | "AXCheckBox" | "AXRadioButton" | "AXPopUpButton" | "AXMenuButton" | "AXSwitch"))
        .filter_map(|(_, t)| {
            let name = t.names.first().filter(|name| !norm(name).is_empty() && !own.names.contains(name))?;
            let at = middle(t);
            Some(((at.0 - x).hypot(at.1 - y), name))
        })
        .collect();
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    found.into_iter().take(most).map(|(_, name)| name.clone()).collect()
}

/// A title without what changes by itself: "Faktury (37)" and "Faktury (41)" are the same window.
fn same_title(a: &str, b: &str) -> bool {
    let bare = |text: &str| norm(&text.replace(|c: char| c.is_ascii_digit(), " ")).split_whitespace().collect::<Vec<_>>().join(" ");
    bare(a) == bare(b)
}

impl Target {
    /// What to keep of this control; None when it could not be found again even now, which the person is told while they
    /// record and not days later.
    pub fn of(app: &str, view: &View, i: usize) -> Option<Self> {
        let thing = view.things.get(i)?;
        let window = &view.windows[thing.window];
        let target = Self {
            app: app.into(),
            window: window.title.clone(),
            modal: window.modal,
            role: thing.role.clone(),
            names: thing.names.iter().filter(|name| !norm(name).is_empty()).cloned().collect(),
            id: thing.id.clone(),
            web: thing.web,
            secret: thing.secure,
            path: path(view, i),
            near: near(view, i, NEAR),
        };
        (find(view, &target) == Ok(i)).then_some(target)
    }
}

/// The window the target is in. One that waits for an answer comes before all the others.
fn window(view: &View, target: &Target) -> Result<usize, Miss> {
    if let Some(waits) = view.windows.iter().rposition(|w| w.modal) {
        let known = target.modal && same_title(&view.windows[waits].title, &target.window);
        return if known { Ok(waits) } else { Err(Miss::Window(judge::words_of(view, waits))) };
    }
    if target.modal {
        return Err(Miss::Nothing);
    }
    let same: Vec<usize> = (0..view.windows.len()).filter(|&w| same_title(&view.windows[w].title, &target.window)).collect();
    match same.as_slice() {
        [one] => Ok(*one),
        // The title may be that of a document. With a single window there is nothing to confuse it with.
        [] if view.windows.len() == 1 => Ok(0),
        [] => Err(Miss::Nothing),
        several => Some(judge::front_window(view)).filter(|front| several.contains(front)).ok_or(Miss::Several),
    }
}

/// The one control that this is. Names are compared exactly: the typos that a spoken command may have are not forgiven here.
pub(crate) fn find(view: &View, target: &Target) -> Result<usize, Miss> {
    if !view.complete {
        return Err(Miss::Unread);
    }
    let window = window(view, target)?;
    let untitled = target.modal && norm(&target.window).is_empty();
    // A dialog without a title looks like any other one until what was pressed is not in it.
    let nothing = || if untitled { Miss::Window(judge::words_of(view, window)) } else { Miss::Nothing };

    let names: Vec<String> = target.names.iter().map(|name| norm(name)).filter(|name| !name.is_empty()).collect();
    let called = |t: &Thing| {
        let mut own = t.names.iter().map(|name| norm(name)).filter(|name| !name.is_empty());
        if names.is_empty() { own.next().is_none() } else { own.any(|name| names.contains(&name)) }
    };
    let fits: Vec<usize> = (0..view.things.len())
        .filter(|&i| {
            let t = &view.things[i];
            t.window == window && t.role == target.role && t.secure == target.secret && called(t)
        })
        .collect();
    // A link around a button is one thing for the person.
    let mut left: Vec<usize> = fits.iter().copied().filter(|&outer| !fits.iter().any(|&inner| view.inside(inner, outer))).collect();
    if left.is_empty() {
        return Err(nothing());
    }

    // What stands around it has to speak for it when its own name or its window does not.
    let around = |i: usize| {
        let there = near(view, i, NEAR * 2);
        target.near.iter().filter(|name| there.contains(name)).count()
    };
    if untitled && !target.near.is_empty() {
        left.retain(|&i| around(i) > 0);
        if left.is_empty() {
            return Err(nothing());
        }
    }
    let by_id = |i: &usize| !target.id.is_empty() && view.things[*i].id == target.id;
    if names.is_empty() {
        // Pages make identifiers up anew, so there they prove nothing.
        left.retain(|i| by_id(i) && !target.web || around(*i) > 0);
        if left.is_empty() {
            return Err(nothing());
        }
    }
    let narrow = |left: &mut Vec<usize>, keep: &dyn Fn(&usize) -> bool| {
        if left.len() > 1 && left.iter().any(keep) {
            left.retain(keep);
        }
    };
    if !target.web {
        narrow(&mut left, &by_id);
    }
    narrow(&mut left, &|&i| path(view, i) == target.path);
    narrow(&mut left, &|&i| !target.near.is_empty() && near(view, i, 1).first() == target.near.first());
    let most = left.iter().map(|&i| around(i)).max().unwrap_or(0);
    if most > 0 {
        narrow(&mut left, &|&i| around(i) == most);
    }
    if target.web {
        narrow(&mut left, &by_id);
    }
    match left.as_slice() {
        [one] if view.things[*one].enabled => Ok(*one),
        [_] => Err(Miss::Disabled),
        _ => Err(Miss::Several),
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::screen::{
        frame::Rect,
        quick::judge::{Value, Window},
    };

    pub fn thing(role: &str, name: &str, x: f64, y: f64) -> Thing {
        Thing {
            key: (x * 1000. + y) as u64,
            role: role.into(),
            subrole: String::new(),
            names: if name.is_empty() { vec![] } else { vec![name.into()] },
            id: String::new(),
            value: Value::None,
            rect: Rect { x, y, w: 80., h: 24. },
            enabled: true,
            secure: false,
            window: 0,
            parent: None,
            web: false,
        }
    }
    pub fn view(title: &str, things: Vec<Thing>) -> View {
        View { windows: vec![Window { key: 1, title: title.into(), modal: false }], things, focused: None, complete: true }
    }
    pub fn with_dialog(mut view: View, title: &str, things: Vec<Thing>) -> View {
        view.windows.push(Window { key: 2, title: title.into(), modal: true });
        let window = view.windows.len() - 1;
        view.things.extend(things.into_iter().map(|t| Thing { window, ..t }));
        view
    }

    #[test]
    fn a_control_is_found_where_it_has_moved_and_never_guessed() {
        let was = view("Faktury (37)", vec![thing("AXTextField", "Miesiąc", 0., 0.), thing("AXButton", "Eksportuj CSV", 100., 0.), thing("AXButton", "Wyślij", 200., 0.)]);
        let target = Target::of("app", &was, 1).unwrap();
        let moved = view("Faktury (41)", vec![thing("AXButton", "Wyślij", 100., 0.), thing("AXButton", "Eksportuj CSV", 700., 400.)]);
        assert_eq!(find(&moved, &target), Ok(1));
        // Another button stands in its old place, or its name is only alike.
        let renamed = view("Faktury", vec![thing("AXTextField", "Miesiąc", 0., 0.), thing("AXButton", "Eksportuj CVS", 100., 0.), thing("AXButton", "Wyślij", 200., 0.)]);
        assert_eq!(find(&renamed, &target), Err(Miss::Nothing));
        let mut part = was.clone();
        part.complete = false;
        assert_eq!(find(&part, &target), Err(Miss::Unread));
        let mut grey = was.clone();
        grey.things[1].enabled = false;
        assert_eq!(find(&grey, &target), Err(Miss::Disabled));
        let mut secret = was;
        secret.things[1].secure = true;
        assert_eq!(find(&secret, &target), Err(Miss::Nothing));
    }

    #[test]
    fn of_two_alike_the_surroundings_choose_or_nobody_does() {
        let two = |left: &str, right: &str| {
            view("Ustawienia", vec![thing("AXTextField", left, 0., 0.), thing("AXButton", "Zmień", 100., 0.), thing("AXTextField", right, 0., 500.), thing("AXButton", "Zmień", 100., 500.)])
        };
        let target = Target::of("app", &two("Adres", "Telefon"), 3).unwrap();
        assert_eq!(find(&two("Adres", "Telefon"), &target), Ok(3));
        assert_eq!(find(&two("Telefon", "Adres"), &target), Ok(1), "it goes with its field");
        assert_eq!(Target::of("app", &two("", ""), 1), None, "said while recording, not days later");
        // A picture without a name needs an identifier or neighbours.
        assert_eq!(Target::of("app", &view("Okno", vec![thing("AXButton", "", 0., 0.)]), 0), None);
    }

    #[test]
    fn a_window_that_waits_for_an_answer_comes_first() {
        let plain = view("Faktury", vec![thing("AXButton", "Zapisz", 0., 0.)]);
        let target = Target::of("app", &plain, 0).unwrap();
        let asks = with_dialog(plain.clone(), "Plik już istnieje", vec![thing("AXStaticText", "Zastąpić go?", 0., 50.), thing("AXButton", "Zapisz", 0., 80.)]);
        assert_eq!(find(&asks, &target), Err(Miss::Window("Zastąpić go?".into())), "the same button under it or in it is not meant");
        // Two sheets without a title: only what stands in them tells them apart.
        let sheet = with_dialog(plain.clone(), "", vec![thing("AXTextField", "Nazwa pliku", 0., 50.), thing("AXButton", "OK", 0., 80.)]);
        let ok = Target::of("app", &sheet, 2).unwrap();
        let other = with_dialog(plain, "", vec![thing("AXStaticText", "Usunąć wszystko?", 0., 50.), thing("AXButton", "OK", 0., 80.)]);
        assert_eq!(find(&other, &ok), Err(Miss::Window("Usunąć wszystko?".into())));
    }
}
