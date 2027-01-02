//! A control as it is kept between two days: what it is called, what it is and what stands around it. There is no place in
//! it, so nothing can be pressed "where it used to be". Anything but exactly one match means that nothing is pressed.
use crate::screen::quick::judge::{self, Thing, View, norm};
use serde::{Deserialize, Serialize};

/// The page in the front window: its scheme and host, as the browser itself tells them and never as the page does.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Site {
    /// There is a page, or may be one, and nobody knows which. It is never the same as anything, not even as itself.
    #[default]
    Unknown,
    /// Certainly no page: the program is no browser and shows none.
    Nowhere,
    At(String),
}

impl Site {
    pub fn known(&self) -> bool {
        match self {
            Self::Unknown => false,
            Self::Nowhere => true,
            Self::At(site) => !site.trim().is_empty(),
        }
    }
    fn same(&self, other: &Self) -> bool {
        self.known() && self == other
    }
}

/// The application in front and what it shows.
#[derive(Clone)]
pub(crate) struct Looked {
    pub app: String,
    pub site: Site,
    pub view: View,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct Target {
    pub app: String,
    /// `Looked::site` when it was recorded. It has to be the same for keys and for what `on_site` tells.
    #[serde(default)]
    pub site: Site,
    /// The title of its window.
    pub window: String,
    /// The window waits for an answer: a dialog, a sheet.
    #[serde(default)]
    pub modal: bool,
    /// Empty only for keys, when no control had the keyboard.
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
    /// Another page is open, or the browser does not tell which.
    Site,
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
    pub fn of(looked: &Looked, i: usize) -> Option<Self> {
        let view = &looked.view;
        let thing = view.things.get(i)?;
        let window = &view.windows[thing.window];
        let target = Self {
            app: looked.app.clone(),
            site: looked.site.clone(),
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
        (find(looked, &target) == Ok(i)).then_some(target)
    }

    /// Same as `of`, but marks the target as a password field (`secret = true`), e.g. when its name
    /// or `IsSecureEventInputEnabled` identifies a secret field even if the app did not mark `AXSecureTextField`.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn of_secret(looked: &Looked, i: usize) -> Option<Self> {
        let view = &looked.view;
        let thing = view.things.get(i)?;
        let window = &view.windows[thing.window];
        let target = Self {
            app: looked.app.clone(),
            site: looked.site.clone(),
            window: window.title.clone(),
            modal: window.modal,
            role: thing.role.clone(),
            names: thing.names.iter().filter(|name| !norm(name).is_empty()).cloned().collect(),
            id: thing.id.clone(),
            web: thing.web,
            secret: true,
            path: path(view, i),
            near: near(view, i, NEAR),
        };
        (find(looked, &target) == Ok(i)).then_some(target)
    }

    /// Where keys go now: the control with the keyboard, or only the window when none has it.
    pub fn of_keys(looked: &Looked) -> Option<Self> {
        let view = &looked.view;
        if !looked.site.known() {
            return None;
        }
        if let Some(i) = view.focused {
            return Self::of(looked, i);
        }
        let window = view.windows.get(judge::front_window(view))?;
        let target = Self { app: looked.app.clone(), site: looked.site.clone(), window: window.title.clone(), modal: window.modal, ..Self::default() };
        takes_keys(looked, &target).is_ok().then_some(target)
    }
}

impl Target {
    /// Another page may call its buttons the same, and a browser shows the questions of a page in windows of its own.
    pub fn on_site(&self) -> bool {
        self.web || self.modal
    }
}

/// Whether keys would go now where they went then; the control that has them, if one had.
pub(crate) fn takes_keys(looked: &Looked, target: &Target) -> Result<Option<usize>, Miss> {
    let view = &looked.view;
    // Keys reach the page also from the bars of the browser, so it matters whatever has the keyboard.
    if !looked.site.same(&target.site) {
        return Err(Miss::Site);
    }
    if !target.role.is_empty() {
        let i = find(looked, target)?;
        return if view.focused == Some(i) { Ok(Some(i)) } else { Err(Miss::Nothing) };
    }
    if !view.complete {
        return Err(Miss::Unread);
    }
    let (window, titled) = window(view, target)?;
    // The title is all there is to know it by here.
    if norm(&target.window).is_empty() {
        return Err(if target.modal { Miss::Window(judge::words_of(view, window)) } else { Miss::Nothing });
    }
    if !titled || view.focused.is_some() || judge::front_window(view) != window { Err(Miss::Nothing) } else { Ok(None) }
}

/// The window the target is in, and whether it is called as it was. One that waits for an answer comes before all the others.
fn window(view: &View, target: &Target) -> Result<(usize, bool), Miss> {
    if let Some(waits) = view.windows.iter().rposition(|w| w.modal) {
        let known = target.modal && same_title(&view.windows[waits].title, &target.window);
        return if known { Ok((waits, true)) } else { Err(Miss::Window(judge::words_of(view, waits))) };
    }
    if target.modal {
        return Err(Miss::Nothing);
    }
    let same: Vec<usize> = (0..view.windows.len()).filter(|&w| same_title(&view.windows[w].title, &target.window)).collect();
    match same.as_slice() {
        [one] => Ok((*one, true)),
        // The title may be that of a document. With a single window there is nothing to confuse it with.
        [] if view.windows.len() == 1 => Ok((0, false)),
        [] => Err(Miss::Nothing),
        several => Some(judge::front_window(view)).filter(|front| several.contains(front)).map(|front| (front, true)).ok_or(Miss::Several),
    }
}

/// The one control that this is. Names are compared exactly: the typos that a spoken command may have are not forgiven here.
pub(crate) fn find(looked: &Looked, target: &Target) -> Result<usize, Miss> {
    let view = &looked.view;
    if !view.complete {
        return Err(Miss::Unread);
    }
    if target.on_site() && !looked.site.same(&target.site) {
        return Err(Miss::Site);
    }
    let (window, titled) = window(view, target)?;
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
            // A non-secret step must never match a secure password field. A `Yourself` step (`target.secret`)
            // may match either a secure control or a field identified by name (PIN/CVV/SMS) or Secure Input.
            let secret_ok = if target.secret { t.secure || judge::is_field(t) } else { !t.secure };
            t.window == window && t.role == target.role && secret_ok && t.web == target.web && called(t)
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
    // Another view of the same site may have a button of the same name.
    if untitled && !target.near.is_empty() || target.web && !titled {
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
    pub fn on(view: &View) -> Looked {
        Looked { app: "app".into(), site: Site::Nowhere, view: view.clone() }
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
        let target = Target::of(&on(&was), 1).unwrap();
        let moved = view("Faktury (41)", vec![thing("AXButton", "Wyślij", 100., 0.), thing("AXButton", "Eksportuj CSV", 700., 400.)]);
        assert_eq!(find(&on(&moved), &target), Ok(1));
        // Another button stands in its old place, or its name is only alike.
        let renamed = view("Faktury", vec![thing("AXTextField", "Miesiąc", 0., 0.), thing("AXButton", "Eksportuj CVS", 100., 0.), thing("AXButton", "Wyślij", 200., 0.)]);
        assert_eq!(find(&on(&renamed), &target), Err(Miss::Nothing));
        let mut part = was.clone();
        part.complete = false;
        assert_eq!(find(&on(&part), &target), Err(Miss::Unread));
        let mut grey = was.clone();
        grey.things[1].enabled = false;
        assert_eq!(find(&on(&grey), &target), Err(Miss::Disabled));
        let mut secret = was;
        secret.things[1].secure = true;
        assert_eq!(find(&on(&secret), &target), Err(Miss::Nothing));
        // A non-secure field treated as secret by name (e.g. "Kod z SMS") is still found for `Yourself`.
        let sms = view("Logowanie", vec![thing("AXTextField", "Kod z SMS", 0., 0.)]);
        let sms_target = Target::of_secret(&on(&sms), 0).unwrap();
        assert!(sms_target.secret);
        assert_eq!(find(&on(&sms), &sms_target), Ok(0));
    }

    #[test]
    fn of_two_alike_the_surroundings_choose_or_nobody_does() {
        let two = |left: &str, right: &str| {
            view("Ustawienia", vec![thing("AXTextField", left, 0., 0.), thing("AXButton", "Zmień", 100., 0.), thing("AXTextField", right, 0., 500.), thing("AXButton", "Zmień", 100., 500.)])
        };
        let target = Target::of(&on(&two("Adres", "Telefon")), 3).unwrap();
        assert_eq!(find(&on(&two("Adres", "Telefon")), &target), Ok(3));
        assert_eq!(find(&on(&two("Telefon", "Adres")), &target), Ok(1), "it goes with its field");
        assert_eq!(Target::of(&on(&two("", "")), 1), None, "said while recording, not days later");
        // A picture without a name needs an identifier or neighbours.
        assert_eq!(Target::of(&on(&view("Okno", vec![thing("AXButton", "", 0., 0.)])), 0), None);
    }

    #[test]
    fn a_window_that_waits_for_an_answer_comes_first() {
        let plain = view("Faktury", vec![thing("AXButton", "Zapisz", 0., 0.)]);
        let target = Target::of(&on(&plain), 0).unwrap();
        let asks = with_dialog(plain.clone(), "Plik już istnieje", vec![thing("AXStaticText", "Zastąpić go?", 0., 50.), thing("AXButton", "Zapisz", 0., 80.)]);
        assert_eq!(find(&on(&asks), &target), Err(Miss::Window("Zastąpić go?".into())), "the same button under it or in it is not meant");
        // Two sheets without a title: only what stands in them tells them apart.
        let sheet = with_dialog(plain.clone(), "", vec![thing("AXTextField", "Nazwa pliku", 0., 50.), thing("AXButton", "OK", 0., 80.)]);
        let ok = Target::of(&on(&sheet), 2).unwrap();
        let other = with_dialog(plain, "", vec![thing("AXStaticText", "Usunąć wszystko?", 0., 50.), thing("AXButton", "OK", 0., 80.)]);
        assert_eq!(find(&on(&other), &ok), Err(Miss::Window("Usunąć wszystko?".into())));
    }

    #[test]
    fn the_same_button_on_another_page_is_another_button() {
        let page = |title: &str, more: &str| {
            let mut view = view(title, vec![thing("AXButton", "Zapisz", 0., 0.), thing("AXTextField", more, 0., 50.)]);
            view.things.iter_mut().for_each(|t| t.web = true);
            view
        };
        let at = |site: &Site, view: View| Looked { site: site.clone(), ..on(&view) };
        let (bank, other) = (&Site::At("https://bank.example".into()), &Site::At("https://inny.example".into()));
        let target = Target::of(&at(bank, page("Przelew", "Kwota")), 0).unwrap();
        assert_eq!(find(&at(bank, page("Przelew", "Kwota")), &target), Ok(0));
        assert_eq!(find(&at(other, page("Przelew", "Kwota")), &target), Err(Miss::Site));
        assert_eq!(find(&at(&Site::Unknown, page("Przelew", "Kwota")), &target), Err(Miss::Site));
        assert_eq!(find(&at(bank, page("Ustawienia", "Nazwa")), &target), Err(Miss::Nothing));
        assert_eq!(Target::of(&at(&Site::Unknown, page("Przelew", "Kwota")), 0), None, "nobody would know which page it was");

        // The address bar has the keyboard, and then nothing has it: the keys may reach the page all the same.
        let mut browser = view("Bank", vec![thing("AXTextField", "Adres", 0., 0.)]);
        for focused in [Some(0), None] {
            browser.focused = focused;
            let keys = Target::of_keys(&at(bank, browser.clone())).unwrap();
            assert!(takes_keys(&at(bank, browser.clone()), &keys).is_ok());
            for now in [other, &Site::Unknown, &Site::Nowhere] {
                assert_eq!(takes_keys(&at(now, browser.clone()), &keys), Err(Miss::Site));
            }
            assert_eq!(Target::of_keys(&at(&Site::Unknown, browser.clone())), None);
            let nowhere = Target::of_keys(&at(&Site::Nowhere, browser.clone())).unwrap();
            assert_eq!(takes_keys(&at(bank, browser.clone()), &nowhere), Err(Miss::Site), "a page has come up since");
        }
        // A question of a page in a window of the browser.
        let asks = with_dialog(browser, "Potwierdź", vec![thing("AXButton", "Zapisz", 0., 90.)]);
        let answer = Target::of(&at(bank, asks.clone()), 1).unwrap();
        assert_eq!(find(&at(other, asks), &answer), Err(Miss::Site));
    }

    #[test]
    fn keys_go_only_where_they_went() {
        let mut form = view("Faktura", vec![thing("AXTextField", "Kwota", 0., 0.), thing("AXTextField", "Uwagi", 0., 50.)]);
        let plain = Target::of_keys(&on(&form)).unwrap();
        form.focused = Some(0);
        let amount = Target::of_keys(&on(&form)).unwrap();
        assert_eq!(takes_keys(&on(&form), &amount), Ok(Some(0)));
        assert_eq!(takes_keys(&on(&form), &plain), Err(Miss::Nothing), "nothing had the keyboard then");
        let other = view("Ustawienia", vec![thing("AXButton", "Zapisz", 0., 0.)]);
        assert_eq!(takes_keys(&on(&other), &plain), Err(Miss::Nothing), "the only window, and not that one");
        for untitled in [view("", vec![]), with_dialog(other, "", vec![thing("AXStaticText", "Usunąć?", 0., 90.)])] {
            assert_eq!(Target::of_keys(&on(&untitled)), None, "nothing to know it by");
        }
        form.focused = Some(1);
        assert_eq!(takes_keys(&on(&form), &amount), Err(Miss::Nothing));
        form.focused = Some(0);
        let asks = with_dialog(form.clone(), "Uwaga", vec![thing("AXStaticText", "Usunąć?", 0., 90.)]);
        assert_eq!(takes_keys(&on(&asks), &amount), Err(Miss::Window("Usunąć?".into())));
        form.complete = false;
        assert_eq!(takes_keys(&on(&form), &amount), Err(Miss::Unread));
    }
}
