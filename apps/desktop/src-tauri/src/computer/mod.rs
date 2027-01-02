//! A single human-consent boundary for every computer-control caller.
//! No OS operations in the state machine; tests use a fake adapter.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    sync::{Mutex, mpsc},
    time::{Duration, Instant},
};

mod local_gesture;
#[cfg(target_os = "linux")]
pub(crate) mod linux;
pub(crate) mod native;
mod tauri_bridge;
pub mod undo;
#[cfg(target_os = "windows")]
pub(crate) mod win;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) mod win_logic;
pub(crate) use local_gesture::{GestureKind, LIVE_EVENT_TAG, physical_input};
use local_gesture::{LocalGesture, LocalIntent};
pub use tauri_bridge::*;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Observe {
        app: String,
        #[serde(default)]
        screenshot: bool,
    },
    Click {
        observation: String,
        element: String,
    },
    DoubleClick {
        observation: String,
        element: String,
    },
    RightClick {
        observation: String,
        element: String,
    },
    Type {
        observation: String,
        element: String,
        text: String,
    },
    Key {
        observation: String,
        element: String,
        key: String,
    },
    Scroll {
        observation: String,
        element: String,
        direction: Direction,
    },
    Focus {
        observation: String,
        element: String,
    },
    Open {
        app: String,
    },
}
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ClickApproval {
    /// Strict agent consent: asks before every action (unless app-wide reusable grant applies).
    #[default]
    Agent,
    /// Voice "Zawsze pytaj": asks before click/type/key/open, allows read-only observe, scroll, and focus.
    Ask,
    /// Voice "Pytaj przy wpisywaniu": allows safe clicks, observe, scroll, focus; asks before typing, keys, open, or risky clicks.
    Safe,
    /// Voice "Bez pytania": allows observe, scroll, focus, open, safe clicks, and ordinary typing/keys; asks on safety-brake risks.
    Free,
    /// Voice "Tylko podgląd": allows observe; highlights target element on screen without executing actions.
    DryRun,
}

impl ClickApproval {
    pub fn from_setting(raw: &str) -> Self {
        match raw.trim() {
            "free" => Self::Free,
            "safe" => Self::Safe,
            "dry-run" => Self::DryRun,
            "ask" => Self::Ask,
            // Empty string means the user never changed "3c. Zgody klikania", whose UI default is "Bez pytania" ("free").
            "" => Self::Free,
            _ => Self::Ask,
        }
    }
}

fn plan_hits_safety_brake(plan: &Plan) -> bool {
    use crate::screen::quick::judge;
    let element_risky = || {
        plan.element.as_ref().is_some_and(|e| {
            e.title.trim().is_empty()
                || judge::words_risk(&e.title).is_some()
                || ["ok", "okej", "tak", "yes", "dalej", "next", "kontynuuj", "continue", "gotowe", "done", "wykonaj", "proceed"]
                    .contains(&judge::norm(&e.title).as_str())
        })
    };
    match &plan.action {
        Action::Observe { .. } | Action::Scroll { .. } | Action::Focus { .. } | Action::Open { .. } => false,
        Action::Click { .. } | Action::DoubleClick { .. } | Action::RightClick { .. } => element_risky(),
        Action::Type { text, .. } => {
            undo::is_secret_element(plan.element.as_ref())
                || text.contains(['\n', '\r', '\t'])
                || element_risky()
        }
        Action::Key { key, .. } => {
            let Ok((_, mods)) = crate::screen::keys::parse_combo(key) else {
                return true;
            };
            let name = crate::screen::keys::key_name(key);
            if mods.cmd && matches!(name.as_str(), "backspace" | "delete" | "return" | "enter") {
                return true;
            }
            if matches!(name.as_str(), "return" | "enter" | "backspace" | "delete") {
                let is_address = plan
                    .element
                    .as_ref()
                    .is_some_and(|e| judge::address_bar(std::slice::from_ref(&e.title)));
                return !is_address;
            }
            false
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

impl Action {
    fn validate(&self) -> Result<(), String> {
        match self {
            Self::Observe { app, .. } | Self::Open { app } => {
                let needs_dot = cfg!(target_os = "macos");
                let valid_chars = if cfg!(target_os = "macos") {
                    app.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
                } else {
                    app.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
                };
                if app.is_empty()
                    || app.len() > 200
                    || app.contains("..")
                    || !app.starts_with(|c: char| c.is_ascii_alphanumeric())
                    || (needs_dot && !app.contains('.'))
                    || !valid_chars
                {
                    return Err("Podaj identyfikator aplikacji, nie ścieżkę ani polecenie.".into());
                }
            }
            Self::Type { text, .. } => {
                if text.is_empty()
                    || text.chars().count() > 2000
                    || text.chars().any(char::is_control)
                {
                    return Err("Tekst musi mieć 1-2000 znaków, bez znaków sterujących.".into());
                }
            }
            Self::Key { key, .. } => {
                if key.is_empty()
                    || key.len() > 64
                    || key.chars().any(char::is_control)
                {
                    return Err("Podaj poprawny skrót klawiszowy, np. return lub ctrl+s.".into());
                }
                crate::screen::keys::parse_combo(key)?;
                #[cfg(not(target_os = "macos"))]
                crate::screen::keys::refuse_stop_key(&crate::screen::keys::key_name(key))?;
            }
            _ => {}
        }
        Ok(())
    }
    fn observation(&self) -> Option<(&str, &str)> {
        match self {
            Self::Click {
                observation,
                element,
            }
            | Self::DoubleClick {
                observation,
                element,
            }
            | Self::RightClick {
                observation,
                element,
            }
            | Self::Type {
                observation,
                element,
                ..
            }
            | Self::Key {
                observation,
                element,
                ..
            }
            | Self::Scroll {
                observation,
                element,
                ..
            }
            | Self::Focus {
                observation,
                element,
            } => Some((observation, element)),
            _ => None,
        }
    }
    /// App-wide approval never covers a click, typing or starting a program:
    /// the semantic effect cannot be proven from an accessibility label.
    fn reusable(&self) -> bool {
        matches!(
            self,
            Self::Observe {
                screenshot: false,
                ..
            } | Self::Scroll { .. }
        )
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub app: String,
    pub name: String,
    pub pid: i32,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Element {
    pub id: String,
    pub role: String,
    pub title: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}
#[derive(Clone, Debug)]
pub struct Plan {
    pub action: Action,
    pub target: Target,
    pub element: Option<Element>,
}
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions {
    pub supported: bool,
    pub accessibility: bool,
    pub screen_recording: bool,
}

pub trait Backend: Send + Sync {
    fn permissions(&self) -> Permissions;
    fn target(&self, app: &str) -> Result<Target, String>;
    fn observe(
        &self,
        target: &Target,
        screenshot: bool,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<(Vec<Element>, Option<String>), String>;
    fn act(&self, plan: &Plan, check: &dyn Fn() -> Result<(), String>) -> Result<Value, String>;
    fn changed(&self, _state: Status) {}
    fn guide(&self, _plan: Option<&Plan>) -> Result<(), String> {
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub id: String,
    pub caller: String,
    pub app: String,
    pub details: String,
    pub can_remember: bool,
}
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    pub paused: bool,
    pub active: bool,
    pub pending: Vec<Pending>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guard_error: Option<String>,
}
struct Awaiting {
    info: Pending,
    tx: mpsc::Sender<(bool, bool)>,
}
struct Observation {
    actor: String,
    target: Target,
    elements: Vec<Element>,
    time: Instant,
}
#[derive(Default)]
struct State {
    enabled: bool,
    ask: bool,
    paused: bool,
    active: bool,
    epoch: u64,
    pending: HashMap<String, Awaiting>,
    grants: BTreeSet<(String, String)>,
    observations: HashMap<String, Observation>,
}
impl State {
    fn check_epoch(&self, epoch: u64) -> Result<(), String> {
        if !self.enabled {
            return Err("Sterowanie komputerem jest wyłączone w Opcjach.".into());
        }
        if self.paused || self.epoch != epoch {
            return Err("Sterowanie zatrzymane. Wznów je ręcznie w Desk.".into());
        }
        Ok(())
    }
}
#[derive(Default)]
pub struct Controller {
    state: Mutex<State>,
    serial: Mutex<()>,
    local_gesture: LocalGesture,
    undo: Mutex<undo::UndoJournal>,
}

impl Controller {
    pub fn status(&self) -> Status {
        let s = self.state.lock().unwrap();
        Status {
            enabled: s.enabled,
            paused: s.paused,
            active: s.active,
            pending: s.pending.values().map(|p| p.info.clone()).collect(),
            guard_error: None,
        }
    }
    pub fn undo_list(&self, session_id: Option<&str>) -> Vec<undo::UndoStepView> {
        self.undo.lock().unwrap().list(session_id)
    }
    pub fn clear_undo_session(&self, session_id: &str) {
        self.undo.lock().unwrap().clear_session(session_id);
    }
    pub fn undo_steps(
        &self,
        session_id: Option<&str>,
        target_step_id: Option<&str>,
        backend: &dyn Backend,
        alive: &dyn Fn() -> bool,
    ) -> Result<undo::UndoResult, String> {
        let _serial = self
            .serial
            .try_lock()
            .map_err(|_| "Inna czynność sterowania jeszcze trwa.")?;
        let epoch = self.state.lock().unwrap().epoch;
        let check = || self.check(epoch, backend, false, alive);
        check()?;
        let res = self
            .undo
            .lock()
            .unwrap()
            .undo(session_id, target_step_id, backend, &check);
        Ok(res)
    }
    /// An action is running on its own. False while it waits for the person's
    /// answer: they have to move the mouse to give it.
    pub fn acting(&self) -> bool {
        let s = self.state.lock().unwrap();
        s.enabled && !s.paused && s.active && s.pending.is_empty()
    }
    fn local_intent(&self) -> Option<LocalIntent> {
        let s = self.state.lock().unwrap();
        if !s.enabled {
            None
        } else if s.paused {
            Some(LocalIntent::Resume)
        } else {
            s.pending.keys().next().cloned().map(LocalIntent::Answer)
        }
    }
    pub fn configure(&self, enabled: bool, ask: bool) {
        let mut s = self.state.lock().unwrap();
        if s.enabled != enabled || s.ask != ask {
            s.enabled = enabled;
            s.ask = ask;
            s.epoch += 1;
            s.pending.clear();
            s.grants.clear();
            s.observations.clear();
            self.local_gesture.clear();
        }
    }
    pub fn pause(&self) {
        let mut s = self.state.lock().unwrap();
        s.paused = true;
        s.epoch += 1;
        s.pending.clear();
        s.grants.clear();
        s.observations.clear();
        self.local_gesture.clear();
    }
    /// Only the main, trusted webview exposes this to a physical person.
    pub fn resume(&self) {
        self.state.lock().unwrap().paused = false;
    }
    pub fn answer(&self, id: &str, allow: bool, remember: bool) -> Result<(), String> {
        let mut s = self.state.lock().unwrap();
        let p = s
            .pending
            .remove(id)
            .ok_or("Ta prośba nie jest już aktualna.")?;
        if remember && (!p.info.can_remember || s.ask) {
            return Err("Ta czynność wymaga osobnej zgody.".into());
        }
        p.tx.send((allow, remember))
            .map_err(|_| "Prośba wygasła.".into())
    }
    fn check(
        &self,
        epoch: u64,
        backend: &dyn Backend,
        screenshot: bool,
        alive: &dyn Fn() -> bool,
    ) -> Result<(), String> {
        self.state.lock().unwrap().check_epoch(epoch)?;
        if !alive() {
            return Err("Sterowanie zatrzymane. Wznów je ręcznie w Desk.".into());
        }
        let p = backend.permissions();
        if !p.supported {
            #[cfg(target_os = "linux")]
            {
                return Err(if crate::screen::linux::on_wayland() {
                    crate::screen::linux_logic::wayland_read_only_reason()
                } else {
                    "Nie wykryto sesji graficznej X11. Sterowanie komputerem na Linuksie wymaga X11.".into()
                });
            }
            #[cfg(not(target_os = "linux"))]
            return Err("Sterowanie komputerem nie jest dostępne na tym systemie.".into());
        }
        if !p.accessibility {
            #[cfg(target_os = "linux")]
            return Err("Włącz ułatwienia dostępu (AT-SPI) i upewnij się, że serwer X11 udostępnia rozszerzenie XTest.".into());
            #[cfg(target_os = "macos")]
            return Err("Włącz Dostępność dla Desk w ustawieniach macOS.".into());
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            return Err("Brak dostępu do ułatwień dostępu systemu dla Desk.".into());
        }
        if screenshot && !p.screen_recording {
            #[cfg(target_os = "linux")]
            return Err("Zrzuty okien i ekranu na Linuksie wymagają sesji X11.".into());
            #[cfg(target_os = "macos")]
            return Err("Włącz Nagrywanie ekranu dla Desk w ustawieniach macOS.".into());
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            return Err("Zrzuty ekranu są niedostępne na tym systemie.".into());
        }
        Ok(())
    }
    fn plan(&self, actor: &str, action: Action, backend: &dyn Backend) -> Result<Plan, String> {
        action.validate()?;
        if let Some((id, element)) = action.observation() {
            let s = self.state.lock().unwrap();
            let o = s
                .observations
                .get(id)
                .filter(|o| o.actor == actor && o.time.elapsed() < Duration::from_secs(60))
                .ok_or("Odczytaj aplikację ponownie. Obserwacja wygasła.")?;
            let item = o
                .elements
                .iter()
                .find(|e| e.id == element)
                .ok_or("Nie ma tego elementu w obserwacji.")?
                .clone();
            Ok(Plan {
                target: o.target.clone(),
                element: Some(item),
                action,
            })
        } else {
            let app = match &action {
                Action::Observe { app, .. } | Action::Open { app } => app,
                _ => unreachable!(),
            };
            let target = match backend.target(app) {
                Ok(t) => t,
                Err(_) if matches!(action, Action::Open { .. }) && !native::protected_app(app) => {
                    Target {
                        app: app.clone(),
                        name: app.clone(),
                        pid: 0,
                    }
                }
                Err(e) => return Err(e),
            };
            Ok(Plan {
                target,
                element: None,
                action,
            })
        }
    }
    pub fn call(
        &self,
        actor: &str,
        action: Action,
        backend: &dyn Backend,
        alive: &dyn Fn() -> bool,
    ) -> Result<Value, String> {
        self.call_with_approval(actor, action, ClickApproval::Agent, backend, alive)
    }
    pub fn call_with_approval(
        &self,
        actor: &str,
        action: Action,
        approval: ClickApproval,
        backend: &dyn Backend,
        alive: &dyn Fn() -> bool,
    ) -> Result<Value, String> {
        let _serial = self
            .serial
            .try_lock()
            .map_err(|_| "Inna czynność sterowania jeszcze trwa.")?;
        let epoch = self.state.lock().unwrap().epoch;
        let screenshot = matches!(
            action,
            Action::Observe {
                screenshot: true,
                ..
            }
        );
        self.check(epoch, backend, screenshot, alive)?;
        let plan = self.plan(actor, action, backend)?;
        self.state.lock().unwrap().active = true;
        backend.changed(self.status());
        let result = self.run(actor, plan, epoch, approval, backend, alive);
        self.state.lock().unwrap().active = false;
        let _ = backend.guide(None);
        backend.changed(self.status());
        result
    }
    fn run(
        &self,
        actor: &str,
        plan: Plan,
        epoch: u64,
        approval: ClickApproval,
        backend: &dyn Backend,
        alive: &dyn Fn() -> bool,
    ) -> Result<Value, String> {
        let screenshot = matches!(
            plan.action,
            Action::Observe {
                screenshot: true,
                ..
            }
        );
        let check = || self.check(epoch, backend, screenshot, alive);
        if approval == ClickApproval::DryRun && !matches!(plan.action, Action::Observe { .. }) {
            backend.guide(Some(&plan))?;
            for _ in 0..8 {
                check()?;
                std::thread::sleep(Duration::from_millis(50));
            }
            return Ok(json!({
                "ok": false,
                "preview": true,
                "app": plan.target.app,
                "message": "Tylko podgląd (tak ustawiono w „Zgody klikania”): pokazano wskazanie na ekranie, nic nie wykonano."
            }));
        }
        let grant = (actor.to_string(), plan.target.app.clone());
        let brake = plan_hits_safety_brake(&plan);
        let (ask, allowed) = {
            let s = self.state.lock().unwrap();
            let remembered = !s.ask && plan.action.reusable() && s.grants.contains(&grant);
            let policy_allows = match approval {
                ClickApproval::Agent => remembered,
                ClickApproval::DryRun => matches!(plan.action, Action::Observe { screenshot: false, .. }),
                ClickApproval::Ask => {
                    remembered
                        || (!s.ask && plan.action.reusable())
                }
                ClickApproval::Safe => {
                    remembered
                        || (!s.ask && plan.action.reusable())
                        || matches!(plan.action, Action::Observe { screenshot: false, .. } | Action::Scroll { .. } | Action::Focus { .. })
                        || (!brake && matches!(plan.action, Action::Click { .. }))
                }
                ClickApproval::Free => {
                    remembered
                        || matches!(
                            plan.action,
                            Action::Observe { .. } | Action::Scroll { .. } | Action::Focus { .. } | Action::Open { .. }
                        )
                        || (!brake
                            && matches!(
                                plan.action,
                                Action::Click { .. } | Action::Type { .. } | Action::Key { .. }
                            ))
                }
            };
            (s.ask, policy_allows)
        };
        if !allowed {
            let (tx, rx) = mpsc::channel();
            let id = format!("computer-{:032x}", rand::random::<u128>());
            let details = format!(
                "{} ({})\n{}\n{}",
                plan.target.name,
                plan.target.app,
                serde_json::to_string(&plan.action).unwrap_or_default(),
                plan.element
                    .as_ref()
                    .map(|e| e.title.as_str())
                    .unwrap_or("")
            );
            let info = Pending {
                id: id.clone(),
                caller: actor.into(),
                app: plan.target.app.clone(),
                details,
                can_remember: !ask && plan.action.reusable(),
            };
            {
                let mut s = self.state.lock().unwrap();
                s.check_epoch(epoch)?;
                s.pending.insert(id.clone(), Awaiting { info, tx });
            }
            backend.changed(self.status());
            let until = Instant::now() + Duration::from_secs(120);
            let decision = loop {
                if let Err(e) = check() {
                    break Err(e);
                }
                if Instant::now() >= until {
                    break Err("Zgoda wygasła. Nic nie wykonano.".into());
                }
                match rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(d) => break Ok(d),
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        break Err("Sterowanie przerwane.".into());
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
            };
            self.state.lock().unwrap().pending.remove(&id);
            backend.changed(self.status());
            let (allow, remember) = decision?;
            if !allow {
                return Err("Odmowa. Nic nie wykonano.".into());
            }
            check()?;
            if remember {
                let mut s = self.state.lock().unwrap();
                s.check_epoch(epoch)?;
                s.grants.insert(grant);
            }
        }
        check()?;
        match &plan.action {
            Action::Observe { screenshot, .. } => {
                let (elements, image) = backend.observe(&plan.target, *screenshot, &check)?;
                check()?;
                let id = format!("observation-{:032x}", rand::random::<u128>());
                let data = json!({"observation": id, "app": plan.target, "elements": elements, "image": image, "expiresInSeconds": 60});
                let mut s = self.state.lock().unwrap();
                s.check_epoch(epoch)?;
                s.observations
                    .retain(|_, o| o.time.elapsed() < Duration::from_secs(60));
                if s.observations.len() >= 16 {
                    s.observations.clear();
                }
                s.observations.insert(
                    id,
                    Observation {
                        actor: actor.into(),
                        target: plan.target,
                        elements,
                        time: Instant::now(),
                    },
                );
                Ok(data)
            }
            _ => {
                backend.guide(Some(&plan))?;
                // Give the person a visible preview, and a chance to pause.
                for _ in 0..5 {
                    check()?;
                    std::thread::sleep(Duration::from_millis(50));
                }
                let result = backend.act(&plan, &check)?;
                self.undo.lock().unwrap().record(actor, &plan);
                self.state.lock().unwrap().observations.clear();
                check()?;
                Ok(result)
            }
        }
    }
}

pub fn tool_definition() -> Value {
    json!({"name":"computer_control","description":"Control one explicitly approved desktop app (macOS, Windows, or Linux X11). First observe its app id (macOS bundle id, Windows process name such as notepad.exe, or Linux app id), then use returned observation and element ids. Every click, double-click, right-click, key press, text change, focus, screenshot or app launch requires human approval in Desk. Read mode does not grant control; do not retry an uncertain action.","inputSchema":{"type":"object","oneOf":[
        {"type":"object","properties":{"action":{"const":"observe"},"app":{"type":"string"},"screenshot":{"type":"boolean"}},"required":["action","app"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"open"},"app":{"type":"string"}},"required":["action","app"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"click"},"observation":{"type":"string"},"element":{"type":"string"}},"required":["action","observation","element"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"doubleClick"},"observation":{"type":"string"},"element":{"type":"string"}},"required":["action","observation","element"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"rightClick"},"observation":{"type":"string"},"element":{"type":"string"}},"required":["action","observation","element"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"type"},"observation":{"type":"string"},"element":{"type":"string"},"text":{"type":"string","maxLength":2000}},"required":["action","observation","element","text"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"key"},"observation":{"type":"string"},"element":{"type":"string"},"key":{"type":"string","maxLength":64}},"required":["action","observation","element","key"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"scroll"},"observation":{"type":"string"},"element":{"type":"string"},"direction":{"enum":["up","down","left","right"]}},"required":["action","observation","element","direction"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"focus"},"observation":{"type":"string"},"element":{"type":"string"}},"required":["action","observation","element"],"additionalProperties":false}
    ]}})
}

#[cfg(test)]
mod tests;
