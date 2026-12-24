//! Short commands without a model, a look after every step whether it worked,
//! and taking the last command back (docs/ARCHITECTURE.md, 10.2).
//!
//! `judge` holds the rules, `tree` reads and touches controls through
//! Accessibility, `run` does one step in one application. This file ties them
//! to Desk: the application in front, the locks and the stops, and what is
//! remembered between two calls.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[cfg(any(target_os = "macos", test))]
mod judge;
#[cfg(target_os = "macos")]
mod apps;
#[cfg(target_os = "macos")]
mod run;
#[cfg(target_os = "macos")]
mod tree;
#[cfg(target_os = "macos")]
mod volume;
#[cfg(all(target_os = "macos", test))]
mod practice;

use serde_json::Value as Json;
use tauri::AppHandle;

#[cfg(target_os = "macos")]
mod desk {
    use super::{
        apps,
        judge::{self, Intent, Value},
        run::{self, App, Did, Found, Plan, Report, Speaker, State},
        tree::{Held, Tree},
        volume::{self, Sound},
    };
    use crate::screen::{begin_unlocked, desktop, frame::Rect, input, input_target, picture, windows::working_window};
    use serde::Deserialize;
    use serde_json::{Value as Json, json};
    use std::{
        sync::Mutex,
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Manager};

    pub struct Mac;
    impl Speaker for Mac {
        fn now(&self) -> Option<Sound> {
            volume::now()
        }
        fn set(&self, to: Sound) -> bool {
            volume::set(to)
        }
    }

    /// An agent's step, as the session does it.
    #[derive(Deserialize, Clone)]
    #[serde(tag = "type", rename_all = "lowercase")]
    pub enum Act {
        Click { x: f64, y: f64, why: String },
        Type { text: String },
        Key { key: String },
        Open { app: String },
    }

    struct Watch {
        act: Act,
        task: String,
        front: Option<apps::Running>,
        before: Option<Tree>,
        target: Option<usize>,
        scroll: Option<(Held, f64)>,
        pictures: Option<Pictures>,
    }
    struct Pictures {
        area: Rect,
        width: usize,
        first: Vec<u8>,
        second: Vec<u8>,
    }

    /// The last command that changed something, and what waits to be done.
    #[derive(Default)]
    struct Memory {
        /// Of the lock of Desk: whoever unlocks it does not get the texts of the one before.
        epoch: u64,
        next: u64,
        plan: Option<(u64, i32, Instant, Plan)>,
        watch: Option<Watch>,
        task: String,
        steps: Vec<Did>,
    }
    static MEMORY: Mutex<Option<Memory>> = Mutex::new(None);

    fn memory<T>(epoch: u64, work: impl FnOnce(&mut Memory) -> T) -> T {
        let mut slot = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
        let memory = slot.get_or_insert_default();
        if memory.epoch != epoch {
            *memory = Memory { epoch, next: memory.next, ..Memory::default() };
        }
        work(memory)
    }
    fn remember(memory: &mut Memory, task: &str, steps: Vec<Did>) {
        if steps.is_empty() {
            return;
        }
        if memory.task != task {
            memory.task = task.into();
            memory.steps.clear();
        }
        memory.steps.extend(steps);
    }

    /// The application in front, when quick commands may work in it.
    fn front() -> Option<(App, apps::Running)> {
        let front = apps::front()?;
        input_target::allowed_owner(std::process::id() as i32, front.pid, Some(&front.id)).ok()?;
        (!crate::computer::native::protected_app(&front.id)).then_some(())?;
        Some((App::of(front.pid, front.name.clone())?, front))
    }

    pub fn plan(app: &AppHandle, intent: &Intent) -> Result<Json, String> {
        let epoch = begin_unlocked(app)?;
        crate::computer::require_not_paused(app)?;
        let needs_window = !matches!(intent, Intent::Volume { .. } | Intent::Open { .. });
        if needs_window {
            // Without the permission an agent says what is missing.
            if input::require_access().is_err() {
                return Ok(Json::Null);
            }
        }
        let front = if needs_window { front() } else { None };
        if needs_window && front.is_none() {
            return Ok(Json::Null);
        }
        let plan = match run::find(front.as_ref().map(|(app, _)| app), intent, &Mac) {
            None => return Ok(Json::Null),
            Some(Found::Refused(why)) => return Ok(json!({ "refused": why })),
            Some(Found::Plan(plan)) => *plan,
        };
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        let asks = match intent {
            Intent::Click { .. } | Intent::Check { .. } => Some("click"),
            Intent::Type { .. } => Some("type"),
            _ => None,
        };
        let at = plan.at.unwrap_or_default();
        let mut told = json!({
            "label": plan.label,
            "asks": asks,
            "risk": plan.risk,
            "x": at.0,
            "y": at.1,
            "app": front.as_ref().map(|(app, _)| app.name.as_str()).unwrap_or_default(),
            "window": plan.window,
        });
        let pid = front.map_or(0, |(_, front)| front.pid);
        told["id"] = memory(epoch, |memory| {
            memory.next += 1;
            memory.plan = Some((memory.next, pid, Instant::now(), plan));
            memory.next
        })
        .into();
        Ok(told)
    }

    /// Longer than this and the person has gone away from the question.
    const WAITS: Duration = Duration::from_secs(300);

    pub fn run(app: &AppHandle, id: u64, task: &str, check: run::Check) -> Result<Report, String> {
        let epoch = begin_unlocked(app)?;
        let gone = || Report::new(State::Gone, "");
        let Some((_, pid, _, plan)) =
            memory(epoch, |memory| memory.plan.take_if(|(own, _, since, _)| *own == id && since.elapsed() < WAITS))
        else {
            return Ok(gone());
        };
        let front = if pid == 0 { None } else { front().filter(|(_, front)| front.pid == pid).map(|(app, _)| app) };
        if pid != 0 && front.is_none() {
            return Ok(gone());
        }
        let (report, steps) = run::run(plan, front.as_ref(), &Mac, check)?;
        memory(epoch, |memory| remember(memory, task, steps));
        Ok(report)
    }

    pub fn undo(app: &AppHandle, check: run::Check) -> Result<Report, String> {
        let epoch = begin_unlocked(app)?;
        check()?;
        let steps = memory(epoch, |memory| std::mem::take(&mut memory.steps));
        if steps.is_empty() {
            return Ok(Report::new(State::Look, tr!("Nie ma nic do cofnięcia.", "There is nothing to take back.")));
        }
        run::undo(steps, &Mac, check)
    }

    fn picture(app: &AppHandle, area: Rect) -> Option<(usize, Vec<u8>)> {
        let display = desktop::displays().into_iter().find(|d| {
            area.x >= d.bounds.x && area.y >= d.bounds.y && area.x < d.bounds.x + d.bounds.w && area.y < d.bounds.y + d.bounds.h
        })?;
        let size = ((area.w / 3.) as u32, (area.h / 3.) as u32);
        let _ = app;
        let hidden = [crate::freefall::own_windows(), desktop::secret_windows().ok()?].concat();
        let png = picture::take(&display, area, size, &hidden)?;
        let grey = image::load_from_memory(&png).ok()?.into_luma8();
        Some((grey.width() as usize, grey.into_raw()))
    }

    /// Looks before an agent's step.
    pub fn watch(app: &AppHandle, act: Act, task: String) -> Result<(), String> {
        let epoch = begin_unlocked(app)?;
        let front = apps::front();
        let mut watch = Watch { act, task, front, before: None, target: None, scroll: None, pictures: None };
        let open = matches!(watch.act, Act::Open { .. });
        let own = std::process::id() as i32;
        if !open
            && let Some(front) = &watch.front
            && front.pid != own
            && !crate::computer::native::keeps_secrets(&front.id)
            && let Some(target) = App::of(front.pid, front.name.clone())
        {
            let tree = target.read();
            watch.target = match &watch.act {
                Act::Click { x, y, .. } => at(&tree, *x, *y),
                _ => tree.view.focused,
            };
            if matches!(watch.act, Act::Key { .. }) {
                watch.scroll = run::scroll_now(&tree);
            }
            // Many applications tell little or nothing about what they show.
            if watch.target.is_none() || !tree.view.complete {
                watch.pictures = desktop::windows().ok().and_then(|all| working_window(&all, front.pid).map(|w| w.bounds)).and_then(|area| {
                    let (width, first) = picture(app, area)?;
                    let (_, second) = picture(app, area)?;
                    Some(Pictures { area, width, first, second })
                });
            }
            watch.before = Some(tree);
        }
        memory(epoch, |memory| memory.watch = Some(watch));
        Ok(())
    }

    /// The smallest control at this place.
    fn at(tree: &Tree, x: f64, y: f64) -> Option<usize> {
        let things = &tree.view.things;
        (0..things.len())
            .filter(|&i| !matches!(things[i].role.as_str(), "AXStaticText" | "AXHeading" | "AXImage" | "AXTabGroup" | "AXScrollArea" | "AXWebArea"))
            .filter(|&i| {
                let r = &things[i].rect;
                x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h
            })
            .min_by(|&a, &b| (things[a].rect.w * things[a].rect.h).total_cmp(&(things[b].rect.w * things[b].rect.h)))
    }

    /// Looks after it. None: there was nothing to look at.
    pub fn watched(app: &AppHandle) -> Result<Option<Report>, String> {
        let epoch = begin_unlocked(app)?;
        let Some(watch) = memory(epoch, |memory| memory.watch.take()) else { return Ok(None) };
        let (report, steps) = judge_step(app, &watch);
        memory(epoch, |memory| remember(memory, &watch.task, steps));
        Ok(Some(report))
    }

    fn judge_step(app: &AppHandle, watch: &Watch) -> (Report, Vec<Did>) {
        let done = || Report::new(State::Done, tr!("Gotowe", "Done"));
        let never = |what: &str| vec![Did { what: what.into(), back: run::Back::Never }];
        let own = |i: usize| watch.before.as_ref().and_then(|t| t.view.things[i].names.first().cloned());
        let what = match &watch.act {
            Act::Click { why, .. } => {
                let label = watch.target.and_then(own).unwrap_or_else(|| why.clone());
                if label.is_empty() {
                    tr!("kliknięcie", "the click").into()
                } else {
                    tr!(format!("kliknięcie „{label}”"), format!("the click on “{label}”"))
                }
            }
            Act::Type { .. } => tr!("wpisanie tekstu", "typing the text").to_string(),
            Act::Key { key } => tr!(format!("naciśnięcie {key}"), format!("pressing {key}")),
            Act::Open { app } => tr!(format!("otwarcie {app}"), format!("opening {app}")),
        };
        let pid = |front: &Option<apps::Running>| front.as_ref().map(|front| front.pid);
        if let Act::Open { app } = &watch.act {
            let path = apps::find(app);
            let until = Instant::now() + Duration::from_secs(5);
            loop {
                let front = apps::front();
                if front.as_ref().is_some_and(|f| path.as_ref().map_or(pid(&watch.front) != Some(f.pid), |path| *path == f.path)) {
                    // Whether it was running before is not known, so it stays open.
                    return (done(), never(&what));
                }
                if Instant::now() > until {
                    return (Report::unsure(&what), never(&what));
                }
                std::thread::sleep(Duration::from_millis(80));
            }
        }
        let (Some(front), Some(before)) = (&watch.front, &watch.before) else {
            return (Report::unsure(&what), never(&what));
        };
        let Some(target) = App::of(front.pid, front.name.clone()) else { return (Report::unsure(&what), never(&what)) };
        if let Act::Type { text } = &watch.act
            && let Some(i) = watch.target
            && let Some(was) = before.text(i)
        {
            let node = &before.nodes[i].0;
            let until = Instant::now() + Duration::from_millis(900);
            while Instant::now() < until {
                if let Some(now) = super::tree::field_text(node)
                    && now != was
                    && judge::norm(&now).contains(&judge::norm(text))
                {
                    let after = target.read();
                    return (done(), run::ways_back(&target, before, &after, Some(i), &what, false));
                }
                std::thread::sleep(Duration::from_millis(30));
            }
            return (Report::unsure(&what), never(&what));
        }
        let most = if before.view.things.iter().any(|t| t.web) { 2000 } else { 1000 };
        // The place where a key goes need not be what it changes.
        let clicked = watch.target.filter(|_| matches!(watch.act, Act::Click { .. }));
        let (mut seen, after) = run::effect_of(&target, before, clicked, Duration::from_millis(most));
        let moved = watch.scroll.as_ref().and_then(|(area, at)| run::scroll_back(Some((Held(area.0.clone()), *at))));
        let elsewhere = pid(&apps::front()) != Some(front.pid);
        seen.effect |= moved.is_some() || elsewhere;
        if !seen.effect
            && let Some(p) = &watch.pictures
            && let Some((_, now)) = picture(app, p.area)
        {
            let at = match &watch.act {
                Act::Click { x, y, .. } => Some((((x - p.area.x) / 3.).max(0.) as usize, ((y - p.area.y) / 3.).max(0.) as usize)),
                _ => None,
            };
            seen.effect = judge::picture_changed(&p.first, &p.second, &now, p.width, at);
        }
        let mut steps: Vec<Did> = moved.into_iter().collect();
        match run::new_tab_back(&target, before, &after) {
            Some(tab) => steps.push(tab),
            None => {
                // Moving the caret or the page is nothing to take back.
                let still = matches!(&watch.act, Act::Key { key } if key.split('+').any(|k| {
                    matches!(k.trim(), "up" | "down" | "left" | "right" | "home" | "end" | "pageup" | "pagedown" | "tab" | "escape" | "esc")
                }));
                let risk = watch.target.is_some_and(|i| judge::risky(&before.view, i)) && clicked.is_some();
                let ways = run::ways_back(&target, before, &after, clicked, "", risk || !seen.effect);
                steps.extend(ways.into_iter().filter(|w| !matches!(w.back, run::Back::Never) || !still).map(|w| match w.back {
                    run::Back::Never => Did { what: what.clone(), back: run::Back::Never },
                    back => Did { what: w.what, back },
                }));
            }
        }
        let report = if let Some(dialog) = seen.dialog.as_ref().or(seen.problem.as_ref()) {
            Report::new(State::Look, tr!(format!("Na ekranie jest teraz: {dialog}"), format!("The screen now says: {dialog}")))
        } else if seen.effect {
            done()
        } else {
            Report::unsure(&what)
        };
        (report, steps)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_the_last_command_is_kept_and_a_lock_forgets_it() {
            let step = |what: &str| vec![Did { what: what.into(), back: run::Back::Never }];
            let mut own = Memory::default();
            remember(&mut own, "a", step("1"));
            remember(&mut own, "a", step("2"));
            assert_eq!(own.steps.len(), 2, "one command, two steps");
            remember(&mut own, "b", vec![]);
            assert_eq!(own.steps.len(), 2, "a question changes nothing");
            remember(&mut own, "b", step("3"));
            assert_eq!(own.steps.iter().map(|s| s.what.as_str()).collect::<Vec<_>>(), ["3"]);

            memory(7, |m| remember(m, "a", step("1")));
            assert_eq!(memory(7, |m| m.steps.len()), 1);
            assert_eq!(memory(8, |m| m.steps.len()), 0, "locked and unlocked again");
        }

        #[test]
        fn the_smallest_control_gets_the_click() {
            let _ = Value::None;
            assert!(serde_json::from_value::<Act>(json!({ "type": "click", "x": 1, "y": 2, "why": "OK" })).is_ok());
            assert!(serde_json::from_value::<Act>(json!({ "type": "label", "x": 1, "y": 2 })).is_err());
        }
    }
}

/// What a short command means on the screen: `{ id, label, asks, risk, x, y,
/// app, window }`, `{ refused }`, or null when an agent has to look. Changes nothing.
#[tauri::command]
pub async fn screen_quick_plan(app: AppHandle, intent: Json) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        let intent = serde_json::from_value(intent).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || desk::plan(&app, &intent)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, intent);
        Ok(Json::Null)
    }
}

/// Does what `screen_quick_plan` found, and looks whether it worked.
/// `task`: the command of the person that it belongs to.
#[tauri::command]
pub async fn screen_quick_run(app: AppHandle, id: u64, task: String) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        let own = app.clone();
        super::act(app, move |app, check| {
            let check = || {
                check()?;
                crate::computer::require_not_paused(&own)
            };
            check()?;
            desk::run(app, id, &task, &check).map(|report| serde_json::json!(report))
        })
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, id, task);
        Err(super::UNSUPPORTED.into())
    }
}

/// Takes back the last command of the person that changed something.
#[tauri::command]
pub async fn screen_quick_undo(app: AppHandle) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        let own = app.clone();
        super::act(app, move |app, check| {
            let check = || {
                check()?;
                crate::computer::require_not_paused(&own)
            };
            desk::undo(app, &check).map(|report| serde_json::json!(report))
        })
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err(super::UNSUPPORTED.into())
    }
}

/// Looks at the window before an agent's step.
#[tauri::command]
pub async fn screen_watch(app: AppHandle, action: Json, task: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let act = serde_json::from_value(action).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || desk::watch(&app, act, task)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, action, task);
        Ok(())
    }
}

/// Looks again after it: `{ state, text }`, or null when nobody looked before.
#[tauri::command]
pub async fn screen_watched(app: AppHandle) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || desk::watched(&app))
            .await
            .map_err(|e| e.to_string())?
            .map(|report| serde_json::json!(report))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(Json::Null)
    }
}
