//! In-memory undo journal for computer-control steps (Bungee pattern + Desk safety brake).
//!
//! Rules:
//! - Lives strictly in process RAM per session, expires after 30 minutes, never written to disk or logs.
//! - Password fields (`AXSecureTextField` / `password`) and secret-keeping apps never store field values.
//! - Irreversible steps (send, pay, publish, permanent delete) form a hard undo boundary.
//! - Undo is triggered ONLY by a human in Desk UI (never exposed as an MCP tool).
//! - Every undo step verifies window/element state before and after; a mismatch stops the cascade immediately.

use super::{Action, Backend, Direction, Element, Plan, Target, native};
use crate::screen::quick::judge::{self, Kind as BrakeKind};
use serde::{Deserialize, Serialize};
use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const STEP_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_STEPS_PER_SESSION: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepKind {
    Type,
    Toggle,
    SwitchTabOrWindow,
    Scroll,
    SaveFile,
    Key,
    Click,
    Brake,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepState {
    Done,
    Undone,
    Failed,
    Brake,
    Locked,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UndoRecipe {
    /// Send platform undo shortcut (`cmd+z` on macOS, `ctrl+z` elsewhere) to the observed element.
    UndoShortcut { element_id: String, expected_mark: String },
    /// Click the same toggle/checkbox/switch control again to flip it back.
    ToggleBack { element_id: String, expected_mark: String },
    /// Scroll in the opposite direction on the same container.
    ScrollBack { element_id: String, direction: Direction, expected_mark: String },
    /// Return focus to the previously active application.
    FocusBack { previous_app: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reversibility {
    Reversible(UndoRecipe),
    Irreversible { brake_kind: String },
}

#[derive(Clone, Debug)]
struct RecordedStep {
    id: String,
    session_id: String,
    kind: StepKind,
    title: String,
    app_label: String,
    old_preview: Option<String>,
    new_preview: Option<String>,
    target: Target,
    element: Option<Element>,
    reversibility: Reversibility,
    state: StepState,
    created_at: Instant,
    timestamp_ms: u64,
    error_reason: Option<String>,
}

/// Public, log-safe view of a recorded step sent to the Desk UI.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UndoStepView {
    pub id: String,
    pub session_id: String,
    pub kind: StepKind,
    pub title: String,
    pub app_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_preview: Option<String>,
    pub reversible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brake_kind: Option<String>,
    pub state: StepState,
    pub timestamp_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UndoResult {
    pub verified: bool,
    pub undone_count: usize,
    pub stopped_at_brake: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed_step_id: Option<String>,
    pub message: String,
    pub steps: Vec<UndoStepView>,
}

#[derive(Default)]
pub struct UndoJournal {
    steps: Vec<RecordedStep>,
    seq: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn is_secret_element(element: Option<&Element>) -> bool {
    let Some(el) = element else { return false };
    let role = el.role.to_ascii_lowercase();
    let title = el.title.to_ascii_lowercase();
    role.contains("secure")
        || role.contains("password")
        || title.contains("hasło")
        || title.contains("haslo")
        || title.contains("password")
}

pub fn element_mark(target: &Target, element: &Element) -> String {
    let mut hasher = DefaultHasher::new();
    target.app.hash(&mut hasher);
    element.id.hash(&mut hasher);
    element.role.hash(&mut hasher);
    element.title.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn brake_kind_label(kind: BrakeKind) -> &'static str {
    match kind {
        BrakeKind::Send => "send",
        BrakeKind::Buy => "pay",
        BrakeKind::Publish => "publish",
        BrakeKind::Delete => "delete",
        BrakeKind::Other => "other",
        BrakeKind::Unnamed => "unnamed",
    }
}

fn opposite_direction(dir: Direction) -> Direction {
    match dir {
        Direction::Up => Direction::Down,
        Direction::Down => Direction::Up,
        Direction::Left => Direction::Right,
        Direction::Right => Direction::Left,
    }
}

fn undo_shortcut_key() -> String {
    #[cfg(target_os = "macos")]
    {
        "cmd+z".into()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "ctrl+z".into()
    }
}

fn clip_preview(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        text.to_string()
    } else {
        let mut s: String = text.chars().take(max_chars.saturating_sub(1)).collect();
        s.push('…');
        s
    }
}

fn classify_plan(plan: &Plan, previous_app: Option<&str>) -> (StepKind, String, Option<String>, Option<String>, Reversibility) {
    let secret = native::keeps_secrets(&plan.target.app)
        || native::protected_app(&plan.target.app)
        || is_secret_element(plan.element.as_ref());

    if let Some(el) = &plan.element {
        if let Some(risk) = judge::words_risk(&el.title) {
            return (
                StepKind::Brake,
                format!("Kliknięcie „{}”", clip_preview(&el.title, 48)),
                None,
                Some(plan.target.name.clone()),
                Reversibility::Irreversible {
                    brake_kind: brake_kind_label(risk).into(),
                },
            );
        }
    }

    match &plan.action {
        Action::Type { text, .. } => {
            let title = match &plan.element {
                Some(el) if !el.title.is_empty() => format!("Wpisanie tekstu w polu „{}”", clip_preview(&el.title, 40)),
                _ => "Wpisanie tekstu".into(),
            };
            if secret {
                return (
                    StepKind::Type,
                    title,
                    None,
                    None,
                    Reversibility::Irreversible {
                        brake_kind: "secret".into(),
                    },
                );
            }
            let Some(el) = &plan.element else {
                return (
                    StepKind::Type,
                    title,
                    None,
                    Some(clip_preview(text, 48)),
                    Reversibility::Irreversible {
                        brake_kind: "unknown".into(),
                    },
                );
            };
            let recipe = UndoRecipe::UndoShortcut {
                element_id: el.id.clone(),
                expected_mark: element_mark(&plan.target, el),
            };
            (
                StepKind::Type,
                title,
                Some("poprzednia treść".into()),
                Some(clip_preview(text, 48)),
                Reversibility::Reversible(recipe),
            )
        }
        Action::Click { .. } => {
            let Some(el) = &plan.element else {
                return (
                    StepKind::Click,
                    "Kliknięcie elementu".into(),
                    None,
                    None,
                    Reversibility::Irreversible {
                        brake_kind: "unknown".into(),
                    },
                );
            };
            let role = el.role.to_ascii_lowercase();
            let is_toggle = role.contains("checkbox") || role.contains("switch") || role.contains("toggle");
            if is_toggle {
                let title = if el.title.is_empty() {
                    "Zmiana przełącznika".into()
                } else {
                    format!("Zmiana pola „{}”", clip_preview(&el.title, 40))
                };
                return (
                    StepKind::Toggle,
                    title,
                    Some("poprzedni stan".into()),
                    Some("zmieniony".into()),
                    Reversibility::Reversible(UndoRecipe::ToggleBack {
                        element_id: el.id.clone(),
                        expected_mark: element_mark(&plan.target, el),
                    }),
                );
            }
            let title = if el.title.is_empty() {
                "Kliknięcie elementu".into()
            } else {
                format!("Kliknięcie „{}”", clip_preview(&el.title, 40))
            };
            (
                StepKind::Click,
                title,
                None,
                None,
                Reversibility::Reversible(UndoRecipe::UndoShortcut {
                    element_id: el.id.clone(),
                    expected_mark: element_mark(&plan.target, el),
                }),
            )
        }
        Action::Scroll { direction, .. } => {
            let Some(el) = &plan.element else {
                return (
                    StepKind::Scroll,
                    "Przewinięcie okna".into(),
                    None,
                    None,
                    Reversibility::Irreversible {
                        brake_kind: "unknown".into(),
                    },
                );
            };
            (
                StepKind::Scroll,
                "Przewinięcie widoku".into(),
                None,
                None,
                Reversibility::Reversible(UndoRecipe::ScrollBack {
                    element_id: el.id.clone(),
                    direction: opposite_direction(*direction),
                    expected_mark: element_mark(&plan.target, el),
                }),
            )
        }
        Action::Open { .. } | Action::Focus { .. } => {
            let title = format!("Przełączenie na {}", plan.target.name);
            let rev = if let Some(prev) = previous_app.filter(|p| !p.is_empty() && *p != plan.target.name.as_str()) {
                Reversibility::Reversible(UndoRecipe::FocusBack {
                    previous_app: prev.to_string(),
                })
            } else {
                Reversibility::Irreversible {
                    brake_kind: "no-previous-window".into(),
                }
            };
            (
                StepKind::SwitchTabOrWindow,
                title,
                previous_app.map(|s| s.to_string()),
                Some(plan.target.name.clone()),
                rev,
            )
        }
        Action::Key { key, .. } => {
            let lower = key.to_ascii_lowercase();
            let is_save = lower == "cmd+s" || lower == "ctrl+s";
            let kind = if is_save { StepKind::SaveFile } else { StepKind::Key };
            let title = if is_save {
                format!("Zapis w programie {}", plan.target.name)
            } else {
                format!("Skrót klawiszowy {}", key)
            };
            let rev = if !secret && !is_save {
                if let Some(el) = &plan.element {
                    Reversibility::Reversible(UndoRecipe::UndoShortcut {
                        element_id: el.id.clone(),
                        expected_mark: element_mark(&plan.target, el),
                    })
                } else {
                    Reversibility::Irreversible {
                        brake_kind: "unknown".into(),
                    }
                }
            } else {
                Reversibility::Irreversible {
                    brake_kind: if is_save { "save" } else { "secret" }.into(),
                }
            };
            (kind, title, None, None, rev)
        }
        Action::DoubleClick { .. } | Action::RightClick { .. } => (
            StepKind::Click,
            "Kliknięcie w oknie".into(),
            None,
            None,
            Reversibility::Irreversible {
                brake_kind: "pointer".into(),
            },
        ),
        Action::Observe { .. } => unreachable!("Observe is never recorded as an undoable step"),
    }
}

impl UndoJournal {
    pub fn prune_expired(&mut self) {
        self.steps.retain(|s| s.created_at.elapsed() < STEP_TTL);
    }

    pub fn clear_session(&mut self, session_id: &str) {
        self.steps.retain(|s| s.session_id != session_id);
    }

    /// Record a step that just succeeded. Returns the step id (or None for read-only Observe).
    pub fn record(&mut self, session_id: &str, plan: &Plan) -> Option<String> {
        if matches!(plan.action, Action::Observe { .. }) {
            return None;
        }
        self.prune_expired();
        let previous_app = self
            .steps
            .iter()
            .rev()
            .find(|s| s.session_id == session_id)
            .map(|s| s.target.app.clone());

        let (kind, title, old_preview, new_preview, reversibility) =
            classify_plan(plan, previous_app.as_deref());
        let is_brake = matches!(reversibility, Reversibility::Irreversible { .. });

        self.seq += 1;
        let id = format!("undo-{}", self.seq);
        let step = RecordedStep {
            id: id.clone(),
            session_id: session_id.to_string(),
            kind,
            title,
            app_label: plan.target.name.clone(),
            old_preview,
            new_preview,
            target: plan.target.clone(),
            element: plan.element.clone(),
            reversibility,
            state: if is_brake { StepState::Brake } else { StepState::Done },
            created_at: Instant::now(),
            timestamp_ms: now_ms(),
            error_reason: None,
        };

        // If this step is an irreversible brake boundary, mark earlier steps of the session as locked.
        if is_brake {
            for prev in self.steps.iter_mut().filter(|s| s.session_id == session_id) {
                if prev.state == StepState::Done {
                    prev.state = StepState::Locked;
                }
            }
        }

        self.steps.push(step);
        // Cap per-session length in RAM.
        let count = self.steps.iter().filter(|s| s.session_id == session_id).count();
        if count > MAX_STEPS_PER_SESSION {
            if let Some(pos) = self.steps.iter().position(|s| s.session_id == session_id) {
                self.steps.remove(pos);
            }
        }
        Some(id)
    }

    /// Return steps newest-first for UI display.
    pub fn list(&mut self, session_id: Option<&str>) -> Vec<UndoStepView> {
        self.prune_expired();
        self.steps
            .iter()
            .rev()
            .filter(|s| session_id.is_none_or(|id| s.session_id == id))
            .map(|s| {
                let (reversible, brake_kind) = match &s.reversibility {
                    Reversibility::Reversible(_) => (true, None),
                    Reversibility::Irreversible { brake_kind } => (false, Some(brake_kind.clone())),
                };
                UndoStepView {
                    id: s.id.clone(),
                    session_id: s.session_id.clone(),
                    kind: s.kind,
                    title: s.title.clone(),
                    app_label: s.app_label.clone(),
                    old_preview: s.old_preview.clone(),
                    new_preview: s.new_preview.clone(),
                    reversible,
                    brake_kind,
                    state: s.state,
                    timestamp_ms: s.timestamp_ms,
                    error_reason: s.error_reason.clone(),
                }
            })
            .collect()
    }

    /// Execute undo in LIFO order up to `target_step_id` (or all reversible steps up to the brake boundary when `None`).
    pub fn undo(
        &mut self,
        session_id: Option<&str>,
        target_step_id: Option<&str>,
        backend: &dyn Backend,
        check: &dyn Fn() -> Result<(), String>,
    ) -> UndoResult {
        self.prune_expired();

        // Collect indices (newest-first) that belong to the target scope, stopping at the first brake boundary.
        let mut queue: Vec<usize> = Vec::new();
        let mut stopped_at_brake = false;
        let mut found_target = target_step_id.is_none();

        for idx in (0..self.steps.len()).rev() {
            let s = &self.steps[idx];
            if let Some(sid) = session_id {
                if s.session_id != sid {
                    continue;
                }
            }
            if matches!(s.reversibility, Reversibility::Irreversible { .. }) || s.state == StepState::Brake || s.state == StepState::Locked {
                stopped_at_brake = true;
                break;
            }
            if s.state == StepState::Done || s.state == StepState::Failed {
                queue.push(idx);
            }
            if let Some(tid) = target_step_id {
                if s.id == tid {
                    found_target = true;
                    break;
                }
            }
        }

        if let Some(tid) = target_step_id {
            if !found_target {
                return UndoResult {
                    verified: false,
                    undone_count: 0,
                    stopped_at_brake,
                    failed_step_id: Some(tid.to_string()),
                    message: "Nie można cofnąć tego kroku — znajduje się za granicą hamulca lub już nie istnieje.".into(),
                    steps: self.list(session_id),
                };
            }
        }

        if queue.is_empty() {
            return UndoResult {
                verified: true,
                undone_count: 0,
                stopped_at_brake,
                failed_step_id: None,
                message: if stopped_at_brake {
                    "Zatrzymano na granicy hamulca — brak dalszych kroków do cofnięcia.".into()
                } else {
                    "Brak kroków do cofnięcia.".into()
                },
                steps: self.list(session_id),
            };
        }

        let mut undone_count = 0;
        for idx in queue {
            let step_snapshot = self.steps[idx].clone();
            match execute_recipe(&step_snapshot, backend, check) {
                Ok(()) => {
                    self.steps[idx].state = StepState::Undone;
                    self.steps[idx].error_reason = None;
                    undone_count += 1;
                }
                Err(reason) => {
                    self.steps[idx].state = StepState::Failed;
                    self.steps[idx].error_reason = Some(reason.clone());
                    return UndoResult {
                        verified: false,
                        undone_count,
                        stopped_at_brake: false,
                        failed_step_id: Some(step_snapshot.id),
                        message: reason,
                        steps: self.list(session_id),
                    };
                }
            }
        }

        UndoResult {
            verified: true,
            undone_count,
            stopped_at_brake,
            failed_step_id: None,
            message: format!(
                "Cofnięto i sprawdzone ({} {}).",
                undone_count,
                if undone_count == 1 { "krok" } else { "kroki" }
            ),
            steps: self.list(session_id),
        }
    }
}

fn execute_recipe(
    step: &RecordedStep,
    backend: &dyn Backend,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(), String> {
    let Reversibility::Reversible(recipe) = &step.reversibility else {
        return Err("Nie da się cofnąć — krok wymagał zgody hamulca.".into());
    };

    match recipe {
        UndoRecipe::FocusBack { previous_app } => {
            let target = backend
                .target(previous_app)
                .map_err(|_| "Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie.".to_string())?;
            let plan = Plan {
                action: Action::Open {
                    app: previous_app.clone(),
                },
                target,
                element: None,
            };
            backend.act(&plan, check)?;
            Ok(())
        }
        UndoRecipe::UndoShortcut { element_id, expected_mark }
        | UndoRecipe::ToggleBack { element_id, expected_mark }
        | UndoRecipe::ScrollBack { element_id, expected_mark, .. } => {
            // 1. Pre-verify that the window and element still match the recorded mark.
            let (elements, _) = backend
                .observe(&step.target, false, check)
                .map_err(|_| "Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie.".to_string())?;
            let Some(current_el) = elements.iter().find(|e| e.id == *element_id) else {
                return Err("Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie.".into());
            };
            if element_mark(&step.target, current_el) != *expected_mark {
                return Err("Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie.".into());
            }

            // 2. Execute the inverse action.
            let action = match recipe {
                UndoRecipe::UndoShortcut { .. } => Action::Key {
                    observation: "undo".into(),
                    element: element_id.clone(),
                    key: undo_shortcut_key(),
                },
                UndoRecipe::ToggleBack { .. } => Action::Click {
                    observation: "undo".into(),
                    element: element_id.clone(),
                },
                UndoRecipe::ScrollBack { direction, .. } => Action::Scroll {
                    observation: "undo".into(),
                    element: element_id.clone(),
                    direction: *direction,
                },
                UndoRecipe::FocusBack { .. } => unreachable!(),
            };
            let plan = Plan {
                action,
                target: step.target.clone(),
                element: Some(current_el.clone()),
            };
            backend.act(&plan, check)?;

            // 3. Post-verify window is still observable after undo.
            backend
                .observe(&step.target, false, check)
                .map_err(|_| "Nie udało się sprawdzić okna po cofnięciu — sprawdź ręcznie.".to_string())?;
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::computer::Permissions;
    use serde_json::{Value, json};
    use std::sync::Mutex;

    struct FakeBackend {
        elements: Mutex<Vec<Element>>,
        acted: Mutex<Vec<String>>,
    }

    impl FakeBackend {
        fn new(elements: Vec<Element>) -> Self {
            Self {
                elements: Mutex::new(elements),
                acted: Mutex::new(Vec::new()),
            }
        }
    }

    impl Backend for FakeBackend {
        fn permissions(&self) -> Permissions {
            Permissions {
                supported: true,
                accessibility: true,
                screen_recording: true,
            }
        }
        fn target(&self, app: &str) -> Result<Target, String> {
            Ok(Target {
                app: app.to_string(),
                name: app.to_string(),
                pid: 42,
            })
        }
        fn observe(
            &self,
            _target: &Target,
            _screenshot: bool,
            _check: &dyn Fn() -> Result<(), String>,
        ) -> Result<(Vec<Element>, Option<String>), String> {
            Ok((self.elements.lock().unwrap().clone(), None))
        }
        fn act(
            &self,
            plan: &Plan,
            _check: &dyn Fn() -> Result<(), String>,
        ) -> Result<Value, String> {
            let label = plan
                .element
                .as_ref()
                .map(|e| e.id.clone())
                .unwrap_or_else(|| plan.target.app.clone());
            self.acted.lock().unwrap().push(label);
            Ok(json!({"ok": true}))
        }
    }

    fn el(id: &str, role: &str, title: &str) -> Element {
        Element {
            id: id.into(),
            role: role.into(),
            title: title.into(),
            x: 10.0,
            y: 10.0,
            w: 100.0,
            h: 28.0,
        }
    }

    fn target(app: &str) -> Target {
        Target {
            app: app.into(),
            name: app.into(),
            pid: 42,
        }
    }

    #[test]
    fn lifo_order_and_verified() {
        let e1 = el("e1", "AXCheckBox", "Rabat 5%");
        let e2 = el("e2", "AXTextField", "Notatka");
        let backend = FakeBackend::new(vec![e1.clone(), e2.clone()]);
        let mut journal = UndoJournal::default();

        journal.record(
            "s1",
            &Plan {
                action: Action::Click { observation: "o".into(), element: "e1".into() },
                target: target("com.example.Notes"),
                element: Some(e1),
            },
        );
        journal.record(
            "s1",
            &Plan {
                action: Action::Type { observation: "o".into(), element: "e2".into(), text: "Hej".into() },
                target: target("com.example.Notes"),
                element: Some(e2),
            },
        );

        let res = journal.undo(Some("s1"), None, &backend, &|| Ok(()));
        assert!(res.verified);
        assert_eq!(res.undone_count, 2);
        assert_eq!(*backend.acted.lock().unwrap(), vec!["e2", "e1"]);
        assert!(res.steps.iter().all(|s| s.state == StepState::Undone));
    }

    #[test]
    fn stops_at_brake_boundary() {
        let e1 = el("e1", "AXCheckBox", "Rabat 5%");
        let e_send = el("e2", "AXButton", "Wyślij");
        let e3 = el("e3", "AXTextField", "Notatka");
        let backend = FakeBackend::new(vec![e1.clone(), e_send.clone(), e3.clone()]);
        let mut journal = UndoJournal::default();

        let id1 = journal
            .record(
                "s1",
                &Plan {
                    action: Action::Click { observation: "o".into(), element: "e1".into() },
                    target: target("com.example.Mail"),
                    element: Some(e1),
                },
            )
            .unwrap();
        journal.record(
            "s1",
            &Plan {
                action: Action::Click { observation: "o".into(), element: "e2".into() },
                target: target("com.example.Mail"),
                element: Some(e_send),
            },
        );
        journal.record(
            "s1",
            &Plan {
                action: Action::Type { observation: "o".into(), element: "e3".into(), text: "Notatka".into() },
                target: target("com.example.Mail"),
                element: Some(e3),
            },
        );

        // Undo all stops at the brake boundary (only e3 is undone).
        let res = journal.undo(Some("s1"), None, &backend, &|| Ok(()));
        assert!(res.verified);
        assert_eq!(res.undone_count, 1);
        assert!(res.stopped_at_brake);
        assert_eq!(*backend.acted.lock().unwrap(), vec!["e3"]);

        // Trying to undo step before the brake boundary is refused.
        let blocked = journal.undo(Some("s1"), Some(&id1), &backend, &|| Ok(()));
        assert!(!blocked.verified);
        assert_eq!(blocked.undone_count, 0);
    }

    #[test]
    fn stops_cascade_when_window_changed() {
        let e1 = el("e1", "AXCheckBox", "Rabat 5%");
        let e2 = el("e2", "AXTextField", "Notatka");
        // Backend returns only e1 — e2 disappeared (window changed).
        let backend = FakeBackend::new(vec![e1.clone()]);
        let mut journal = UndoJournal::default();

        journal.record(
            "s1",
            &Plan {
                action: Action::Click { observation: "o".into(), element: "e1".into() },
                target: target("com.example.Notes"),
                element: Some(e1),
            },
        );
        journal.record(
            "s1",
            &Plan {
                action: Action::Type { observation: "o".into(), element: "e2".into(), text: "Hej".into() },
                target: target("com.example.Notes"),
                element: Some(e2),
            },
        );

        let res = journal.undo(Some("s1"), None, &backend, &|| Ok(()));
        assert!(!res.verified);
        assert_eq!(res.undone_count, 0);
        assert!(res.failed_step_id.is_some());
        assert!(backend.acted.lock().unwrap().is_empty());
    }

    #[test]
    fn never_stores_secret_field_values() {
        let secret_el = el("p1", "AXSecureTextField", "Hasło");
        let mut journal = UndoJournal::default();
        journal.record(
            "s1",
            &Plan {
                action: Action::Type {
                    observation: "o".into(),
                    element: "p1".into(),
                    text: "SuperTajneHaslo123!".into(),
                },
                target: target("com.example.App"),
                element: Some(secret_el),
            },
        );
        let list = journal.list(Some("s1"));
        assert_eq!(list.len(), 1);
        assert!(!list[0].reversible);
        assert!(list[0].old_preview.is_none());
        assert!(list[0].new_preview.is_none());
    }
}
