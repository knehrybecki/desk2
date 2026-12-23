//! Where the native pages stand: the browser, the file preview and the preview of the file panel.
//!
//! They are views above Desk's own page and cover whatever is under them, so Desk's page has to say
//! again and again where one may stand (`src/lib/pageStage.ts`). A page nobody speaks for is hidden:
//! when Desk's page crashes, reloads, hangs or measures nothing, the native page goes away with it.

use crate::preview::Bounds;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Window};

/// Desk's page repeats itself every second.
const PATIENCE: Duration = Duration::from_secs(4);
/// A smaller page is of no use.
const SMALLEST: f64 = 40.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Surface {
    /// The tabs of native_browser.rs.
    Browser,
    /// preview.rs: Files, the file preview of Sessions, Docker.
    Preview,
    /// file_panel_preview.rs, one in every window.
    Panel,
}

/// What Desk's page says about one surface.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Word {
    pub surface: Surface,
    /// The pane that speaks: a later one has a greater number, also after a reload.
    pub owner: u64,
    /// The number of this word: words can overtake one another on the way.
    pub turn: u64,
    pub area: Option<Bounds>,
    /// The size of Desk's page in its own pixels.
    pub view: (f64, f64),
    /// The pane is closed. Nothing it said before counts any more.
    pub last: bool,
}

struct Stand {
    word: Word,
    heard: Instant,
}

type Key = (Surface, String);

#[derive(Default)]
struct Stage(HashMap<Key, Stand>);

impl Stage {
    /// False for a word that came too late.
    fn hear(&mut self, window: &str, word: Word, now: Instant) -> bool {
        let key = (word.surface, window.to_string());
        if let Some(stand) = self.0.get(&key) {
            let said = &stand.word;
            let silent = now.saturating_duration_since(stand.heard) > PATIENCE;
            // The clock of the computer may have been set back.
            if word.owner < said.owner && !silent {
                return false;
            }
            if word.owner == said.owner && (said.last || word.turn <= said.turn) {
                return false;
            }
        }
        let area = word.area.filter(|_| !word.last);
        self.0.insert(key, Stand { word: Word { area, ..word }, heard: now });
        true
    }

    fn area(&self, key: &Key, now: Instant) -> Option<(Bounds, (f64, f64))> {
        let stand = self.0.get(key)?;
        (now.saturating_duration_since(stand.heard) <= PATIENCE).then_some(())?;
        Some((stand.word.area?, stand.word.view))
    }

    /// The page of a window starts anew: its last one is gone, whatever it said.
    fn forget(&mut self, window: &str) -> Vec<Key> {
        self.end(|(_, of), stand| {
            let mine = of == window;
            stand.word.last |= mine;
            mine
        })
    }

    /// The surfaces nobody has spoken for lately. A later word of the same pane shows them again.
    fn abandoned(&mut self, now: Instant) -> Vec<Key> {
        self.end(|_, stand| now.saturating_duration_since(stand.heard) > PATIENCE)
    }

    fn end(&mut self, mut over: impl FnMut(&Key, &mut Stand) -> bool) -> Vec<Key> {
        self.0
            .iter_mut()
            .filter_map(|(key, stand)| (over(key, stand) && stand.word.area.take().is_some()).then(|| key.clone()))
            .collect()
    }
}

/// The place in points of the window. `view` differs from the window when Desk's page is zoomed.
/// Never outside the window, so a page measured before a resize does not stick out.
fn fit(area: Bounds, view: (f64, f64), window: (f64, f64)) -> Option<Bounds> {
    let sound = |n: f64| n.is_finite();
    if ![area.x, area.y, area.width, area.height, view.0, view.1].into_iter().all(sound) || view.0 < 1.0 || view.1 < 1.0 {
        return None;
    }
    let (kx, ky) = (window.0 / view.0, window.1 / view.1);
    // One ratio in both directions is a zoom; two different ones are a window that has just changed its size.
    let k = if (kx - ky).abs() < 0.02 && (kx - 1.0).abs() > 0.02 { kx } else { 1.0 };
    let (x, y) = ((area.x * k).max(0.0), (area.y * k).max(0.0));
    let right = ((area.x + area.width) * k).min(window.0);
    let bottom = ((area.y + area.height) * k).min(window.1);
    let place = Bounds { x, y, width: right - x, height: bottom - y };
    (place.width >= SMALLEST && place.height >= SMALLEST).then_some(place)
}

static STAGE: LazyLock<Mutex<Stage>> = LazyLock::new(Default::default);

fn lock() -> MutexGuard<'static, Stage> {
    STAGE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Where the surface stands now, or None when it must not be seen.
pub fn place(window: &Window, surface: Surface) -> Option<Bounds> {
    // The browser and the preview live in the main window only.
    if surface != Surface::Panel && window.label() != "main" {
        return None;
    }
    if window.try_state::<crate::lock::Lock>().is_some_and(|lock| lock.is_locked()) {
        return None;
    }
    let (area, view) = lock().area(&(surface, window.label().to_string()), Instant::now())?;
    let size = window.inner_size().ok()?.to_logical::<f64>(window.scale_factor().ok()?);
    fit(area, view, (size.width, size.height))
}

fn apply(app: &AppHandle, (surface, window): &Key) {
    let Some(window) = app.get_window(window) else { return };
    // A hidden view keeps the keyboard to itself: then Desk's page gets it back.
    #[cfg(target_os = "macos")]
    let had_keys = window.label() == "main" && crate::mac_keys::page_has_keys(app) && place(&window, *surface).is_none();
    match surface {
        Surface::Browser if window.label() == "main" => crate::native_browser::stand(app, place(&window, *surface)),
        Surface::Preview if window.label() == "main" => crate::preview::stand(app),
        Surface::Panel => crate::file_panel_preview::stand(&window),
        _ => {}
    }
    #[cfg(target_os = "macos")]
    if had_keys {
        if let Some(home) = app.get_webview("main") {
            let _ = home.set_focus();
        }
    }
}

fn apply_all(app: &AppHandle, keys: Vec<Key>) {
    if keys.is_empty() {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || keys.iter().for_each(|key| apply(&handle, key)));
}

/// The page of `window` starts anew, e.g. after a crash.
pub fn page_started(app: &AppHandle, window: &str) {
    let keys = lock().forget(window);
    apply_all(app, keys);
}

/// Desk is locked or unlocked, or its window has another size.
pub fn refresh(app: &AppHandle) {
    let keys = lock().0.keys().cloned().collect();
    apply_all(app, keys);
}

/// Hides the pages nobody speaks for, for as long as Desk runs.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let keys = lock().abandoned(Instant::now());
            apply_all(&app, keys);
        }
    });
}

#[tauri::command]
pub fn native_place(window: Window, word: Word) {
    let key = (word.surface, window.label().to_string());
    if lock().hear(window.label(), word, Instant::now()) {
        apply(window.app_handle(), &key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Bounds = Bounds { x: 1030.0, y: 86.0, width: 650.0, height: 1200.0 };

    fn word(owner: u64, turn: u64, shown: bool) -> Word {
        Word { surface: Surface::Browser, owner, turn, area: shown.then_some(AREA), view: (1700.0, 1300.0), last: false }
    }
    fn key(window: &str) -> Key {
        (Surface::Browser, window.into())
    }
    fn shown(stage: &Stage, now: Instant) -> bool {
        stage.area(&key("main"), now).is_some()
    }

    #[test]
    fn a_page_goes_away_when_the_page_of_desk_starts_anew() {
        // Owner 2026-12-23: the window reloaded, the pane with ✕ was gone and the page stayed on top of everything.
        let now = Instant::now();
        let mut stage = Stage::default();
        assert!(stage.hear("main", word(1, 1, true), now));
        assert!(shown(&stage, now));
        assert_eq!(stage.forget("main"), [key("main")]);
        assert!(!shown(&stage, now));
        // A word of the last page that was still on its way.
        assert!(!stage.hear("main", word(1, 2, true), now));
        assert!(!shown(&stage, now));
        // The new page opens the browser again.
        assert!(stage.hear("main", word(2, 1, true), now));
        assert!(shown(&stage, now));
        assert!(stage.forget("session-chat-1").is_empty(), "another window has its own pages");
        assert!(shown(&stage, now));
    }

    #[test]
    fn a_page_nobody_speaks_for_hides_and_comes_back_with_the_next_word() {
        let now = Instant::now();
        let mut stage = Stage::default();
        stage.hear("main", word(1, 1, true), now);
        let late = now + PATIENCE + Duration::from_millis(1);
        assert!(shown(&stage, now + PATIENCE));
        assert!(!shown(&stage, late));
        assert_eq!(stage.abandoned(late), [key("main")]);
        assert!(stage.abandoned(late).is_empty(), "told once");
        assert!(stage.hear("main", word(1, 2, true), late));
        assert!(shown(&stage, late));
    }

    #[test]
    fn a_late_word_never_shows_a_closed_or_covered_page() {
        let now = Instant::now();
        let mut stage = Stage::default();
        assert!(stage.hear("main", word(5, 3, false), now));
        assert!(!stage.hear("main", word(5, 2, true), now), "sent before the page was covered");
        assert!(!shown(&stage, now));
        assert!(stage.hear("main", Word { last: true, ..word(5, 4, true) }, now));
        assert!(!stage.hear("main", word(5, 5, true), now), "the pane is closed");
        assert!(!shown(&stage, now + PATIENCE * 2));
        assert!(!stage.hear("main", word(4, 9, true), now), "an earlier pane");
        assert!(stage.hear("main", word(6, 1, true), now));
        assert!(shown(&stage, now));
        // An earlier pane that closes late does not take the page from the new one.
        assert!(!stage.hear("main", Word { last: true, ..word(5, 6, false) }, now));
        assert!(shown(&stage, now));
    }

    #[test]
    fn a_clock_set_back_does_not_hide_the_browser_for_good() {
        let now = Instant::now();
        let mut stage = Stage::default();
        stage.hear("main", word(900, 1, true), now);
        assert!(stage.hear("main", word(10, 1, true), now + PATIENCE * 2));
    }

    #[test]
    fn the_place_stays_inside_the_window() {
        let b = |x, y, width, height| Bounds { x, y, width, height };
        let at = |area, view, window| fit(area, view, window).map(|b| (b.x, b.y, b.width, b.height));
        let window = (1700.0, 1300.0);
        assert_eq!(at(AREA, window, window), Some((1030.0, 86.0, 650.0, 1200.0)));
        // The window has just become smaller and the page of Desk has not measured again.
        assert_eq!(at(AREA, window, (1500.0, 900.0)), Some((1030.0, 86.0, 470.0, 814.0)));
        assert_eq!(at(AREA, window, (1040.0, 900.0)), None);
        assert_eq!(at(b(-20.0, -50.0, 500.0, 500.0), window, window), Some((0.0, 0.0, 480.0, 450.0)));
        // Desk's page zoomed to 125%.
        assert_eq!(at(b(800.0, 80.0, 400.0, 800.0), (1360.0, 1040.0), window), Some((1000.0, 100.0, 500.0, 1000.0)));
        for broken in [b(f64::NAN, 0.0, 500.0, 500.0), b(0.0, 0.0, f64::INFINITY, 500.0), b(0.0, 0.0, 10.0, 500.0), b(0.0, 0.0, 500.0, -5.0)] {
            assert_eq!(at(broken, window, window), None);
        }
        assert_eq!(at(AREA, (0.0, 0.0), window), None);
    }
}
