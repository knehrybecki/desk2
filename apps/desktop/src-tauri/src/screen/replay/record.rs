//! Platform-independent recording state machine for "Pokaż raz, Desk powtórzy".
//!
//! Turns high-level pointer/focus/shortcut observations into `Step`s while enforcing all 7
//! password & sensitive-data rules:
//! 1. No single typed characters ever reach this module (`TypingActivity` carries no keycode/char).
//! 2. Protected fields (`AXSecureTextField`, `AXProtectedContent`, `IsSecureEventInputEnabled`) are never read.
//! 3. Unreadable / unanswered fields fail closed as passwords (`Act::Yourself`).
//! 4. Password/PIN/CVV/SMS/token field names fail closed as `Act::Yourself`.
//! 5. Card numbers (Luhn), IBAN/NRB (Mod 97) and PESEL (date + checksum) are wiped immediately
//!    and turned into `ask: true` steps with an empty value.
//! 6. Forbidden apps (password managers, system consents, terminals, Desk) are skipped completely.
//! 7. Button screenshots are only accepted for non-field, non-secret controls.
use super::{
    Act, MOST_STEPS, Step,
    sensitive::{
        contains_sensitive_data, is_forbidden_app, is_password_field_name, wipe_bytes, wipe_string,
    },
    target::Target,
    typable,
};
use crate::screen::{frame::Rect, keys};
use serde::Serialize;
use std::{collections::HashMap, time::Duration};

/// Stops recording automatically after 10 minutes with no recorded step.
pub(crate) const IDLE_LIMIT: Duration = Duration::from_secs(600);
/// A hover pre-read stays valid for a click within this window.
pub(crate) const HOVER_FRESH: Duration = Duration::from_secs(2);
/// Pointer movement while left button is held beyond this distance (in points) is a drag, not a click.
pub(crate) const DRAG_THRESHOLD: f64 = 8.0;

/// Events delivered from the OS monitor callback to the background recorder thread.
/// Printable characters NEVER enter this enum — they are dropped inside the monitor callback.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum RawEvent {
    PointerMoved { x: f64, y: f64 },
    MouseDown { x: f64, y: f64 },
    MouseUp { x: f64, y: f64 },
    MouseDragged { x: f64, y: f64 },
    KeyCombo(String),
    TypingActivity,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum StopReason {
    Finished,
    Cancelled,
    Escape,
    DeskLocked,
    ScreenLocked,
    IdleTimeout,
}

/// What was read from a field when the person left it.
#[derive(Debug, PartialEq)]
pub(crate) enum FieldRead {
    /// Protected control, Secure Input enabled, password-like name, or unreadable/no answer (Rule 2-4).
    Secret,
    /// Readable non-secret field text (still checked by Rule 5 before keeping).
    Text(String),
}

/// Pre-read control cached when the pointer slows down over it, solving the disappearing-window race.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct HoveredControl {
    pub app: String,
    pub app_name: String,
    pub rect: Rect,
    pub target: Option<Target>,
    pub is_field: bool,
    pub secret: bool,
    pub had_text: bool,
    pub initial_field: Option<(u64, usize)>,
    pub at: Duration,
}

/// Snapshot of a focused field when typing begins or a click enters a field.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FocusInfo {
    pub app: String,
    pub app_name: String,
    pub target: Option<Target>,
    pub is_field: bool,
    pub secret: bool,
    pub had_text: bool,
    pub initial_field: Option<(u64, usize)>,
}

/// Outcome of resolving a click (from hover pre-read cache or immediate AX read).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ClickOutcome {
    pub app: String,
    pub app_name: String,
    pub target: Option<Target>,
    pub is_field: bool,
    pub secret: bool,
    pub had_text: bool,
    pub initial_field: Option<(u64, usize)>,
    /// Final checkbox/switch/tab state after the press, when applicable.
    pub to: Option<i64>,
    /// True when no visible change followed the press.
    pub quiet: bool,
    /// Optional cropped PNG of a non-field, non-secret button (Rule 7).
    pub button_png: Option<Vec<u8>>,
    /// Optional specific reason when `target` is None (e.g. unnamed button without neighbours).
    pub reason: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordedStep {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<Step>,
    pub needs_target: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub has_image: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordDraft {
    pub steps: Vec<RecordedStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped_reason: Option<StopReason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_notice: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordStatus {
    pub active: bool,
    pub step_count: usize,
    pub steps: Vec<RecordedStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_notice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped_reason: Option<StopReason>,
}

#[derive(Clone, Debug)]
struct ActiveField {
    app: String,
    app_name: String,
    target: Option<Target>,
    secret: bool,
    had_text: bool,
    typed: bool,
    initial_field: Option<(u64, usize)>,
}

#[derive(Default)]
pub(crate) struct Recorder {
    active: bool,
    started_at: Duration,
    last_step_at: Duration,
    last_app: Option<String>,
    hovered: Option<HoveredControl>,
    mouse_down: Option<(f64, f64, bool)>,
    active_field: Option<ActiveField>,
    steps: Vec<RecordedStep>,
    images: HashMap<usize, Vec<u8>>,
    last_notice: Option<String>,
    stopped_reason: Option<StopReason>,
}

fn rect_contains(rect: &Rect, x: f64, y: f64) -> bool {
    x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h
}

fn wipe_target(target: &mut Target) {
    wipe_string(&mut target.app);
    wipe_string(&mut target.window);
    wipe_string(&mut target.role);
    for name in &mut target.names {
        wipe_string(name);
    }
    target.names.clear();
    wipe_string(&mut target.id);
    for p in &mut target.path {
        wipe_string(p);
    }
    target.path.clear();
    for n in &mut target.near {
        wipe_string(n);
    }
    target.near.clear();
    if let super::target::Site::At(ref mut s) = target.site {
        wipe_string(s);
    }
}

fn wipe_step(step: &mut Step) {
    if let Some(ref mut label) = step.label {
        wipe_string(label);
    }
    match &mut step.act {
        Act::Open { app } => wipe_string(app),
        Act::Navigate { url, .. } => wipe_string(url),
        Act::Press { target, .. } => wipe_target(target),
        Act::Type { target, text, .. } => {
            wipe_target(target);
            wipe_string(text);
        }
        Act::Select { target, value, options, .. } => {
            wipe_target(target);
            wipe_string(value);
            for opt in options {
                wipe_string(opt);
            }
        }
        Act::Keys { target, combo, .. } => {
            wipe_target(target);
            wipe_string(combo);
        }
        Act::Yourself { target } => wipe_target(target),
        Act::Verify { .. } => {}
    }
}

impl Recorder {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn is_active(&self) -> bool {
        self.active
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) fn has_active_field(&self) -> bool {
        self.active_field.is_some()
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) fn active_field_is_secret(&self) -> bool {
        self.active_field.as_ref().is_some_and(|f| f.secret)
    }

    /// Explicitly starts a new recording session; wipes any leftover state first.
    pub(crate) fn start(&mut self, now: Duration) {
        self.clear_and_wipe();
        self.active = true;
        self.started_at = now;
        self.last_step_at = now;
        self.stopped_reason = None;
    }

    pub(crate) fn status(&self) -> RecordStatus {
        RecordStatus {
            active: self.active,
            step_count: self.steps.len(),
            steps: self.steps.clone(),
            last_notice: self.last_notice.clone(),
            stopped_reason: self.stopped_reason,
        }
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) fn take_images(&mut self) -> HashMap<usize, Vec<u8>> {
        std::mem::take(&mut self.images)
    }

    /// Stops recording after 10 minutes with no recorded step.
    pub(crate) fn check_timeout(&mut self, now: Duration) -> Option<StopReason> {
        if self.active && now.saturating_sub(self.last_step_at) >= IDLE_LIMIT {
            self.active = false;
            self.stopped_reason = Some(StopReason::IdleTimeout);
            self.wipe_working_buffers();
            return Some(StopReason::IdleTimeout);
        }
        None
    }

    /// Caches a control read when the pointer slowed down over it.
    pub(crate) fn on_hover(&mut self, hovered: HoveredControl) {
        if !self.active || is_forbidden_app(&hovered.app, &hovered.app_name) {
            return;
        }
        self.hovered = Some(hovered);
    }

    /// Returns a matching fresh hover pre-read if `(x, y)` still lies inside the cached control's rect.
    pub(crate) fn match_hover(&self, app: &str, x: f64, y: f64, now: Duration) -> Option<HoveredControl> {
        if !self.active {
            return None;
        }
        let h = self.hovered.as_ref()?;
        if h.app != app || now.saturating_sub(h.at) > HOVER_FRESH {
            return None;
        }
        rect_contains(&h.rect, x, y).then(|| h.clone())
    }

    pub(crate) fn on_mouse_down(&mut self, x: f64, y: f64) {
        if !self.active {
            return;
        }
        self.mouse_down = Some((x, y, false));
    }

    pub(crate) fn on_mouse_dragged(&mut self, x: f64, y: f64) {
        if !self.active {
            return;
        }
        if let Some((sx, sy, ref mut dragged)) = self.mouse_down
            && (x - sx).hypot(y - sy) > DRAG_THRESHOLD
        {
            *dragged = true;
        }
    }

    /// Returns true if the current press turned into a drag (and clears mouse_down state).
    pub(crate) fn finish_drag_check(&mut self, x: f64, y: f64) -> bool {
        let Some((sx, sy, mut dragged)) = self.mouse_down.take() else {
            return false;
        };
        if (x - sx).hypot(y - sy) > DRAG_THRESHOLD {
            dragged = true;
        }
        if dragged {
            self.last_notice = Some(
                tr!(
                    "Przeciągania i rysowania Desk jeszcze nie powtarza.",
                    "Desk does not repeat dragging or drawing yet."
                )
                .into(),
            );
        }
        dragged
    }

    /// Rule 1: records only that the person typed (NEVER which character).
    pub(crate) fn on_typing(&mut self, focus: Option<FocusInfo>, now: Duration) {
        if !self.active {
            return;
        }
        let Some(focus) = focus else {
            return;
        };
        if is_forbidden_app(&focus.app, &focus.app_name) {
            return;
        }
        if !focus.is_field && !focus.secret {
            return;
        }
        let name_secret = focus.target.as_ref().is_some_and(|t| t.secret || is_password_field_name(&t.names));
        let is_secret = focus.secret || name_secret;
        let same_active = self.active_field.as_ref().is_some_and(|f| {
            f.app == focus.app && f.target.is_some() && f.target == focus.target
        });
        if same_active {
            if let Some(ref mut f) = self.active_field {
                f.typed = true;
                f.secret |= is_secret;
                if f.secret {
                    if let Some(ref mut t) = f.target {
                        t.secret = true;
                    }
                }
            }
        } else {
            let mut target = focus.target;
            if is_secret {
                if let Some(ref mut t) = target {
                    t.secret = true;
                }
            }
            self.active_field = Some(ActiveField {
                app: focus.app,
                app_name: focus.app_name,
                target,
                secret: is_secret,
                had_text: focus.had_text,
                typed: true,
                initial_field: focus.initial_field,
            });
        }
        self.last_step_at = now;
    }

    /// Called when leaving a field (focus moved, click elsewhere, Tab/Return/shortcut, app switch, or finish).
    pub(crate) fn flush_field(&mut self, read: Option<FieldRead>, now: Duration) {
        let Some(mut field) = self.active_field.take() else {
            if let Some(FieldRead::Text(mut stray)) = read {
                wipe_string(&mut stray);
            }
            return;
        };
        if is_forbidden_app(&field.app, &field.app_name) {
            if let Some(FieldRead::Text(mut stray)) = read {
                wipe_string(&mut stray);
            }
            self.wipe_active_field_value(&mut field);
            return;
        }
        let name_secret = field.target.as_ref().is_some_and(|t| t.secret || is_password_field_name(&t.names));
        let force_secret = field.secret || name_secret;

        // Rules 2, 3, 4: protected, secure-input, password-named, or unreadable/no-answer -> Act::Yourself.
        if force_secret || matches!(read, None | Some(FieldRead::Secret)) {
            if let Some(FieldRead::Text(mut stray)) = read {
                wipe_string(&mut stray);
            }
            if !field.typed && !force_secret {
                // Unanswered read when nothing was typed — do not record bogus step.
                self.wipe_active_field_value(&mut field);
                return;
            }
            self.maybe_record_open(&field.app, now);
            match field.target.take() {
                Some(mut target) => {
                    target.secret = true;
                    if target.on_site() && !target.site.known() {
                        self.push_needs_target(
                            Some(tr!("Nie wiadomo, jaka to strona — pokaż pole jeszcze raz.", "Unknown page — show the field again.").into()),
                            now,
                        );
                    } else {
                        self.push_step(
                            Step { label: None, act: Act::Yourself { target } },
                            Some(tr!("Wpisujesz Ty (pole chronione)", "You type this (protected field)").into()),
                            None,
                            now,
                        );
                    }
                }
                None => {
                    self.push_needs_target(
                        Some(tr!("Pokaż pole hasła jeszcze raz.", "Show the password field again.").into()),
                        now,
                    );
                }
            }
            self.wipe_active_field_value(&mut field);
            return;
        }

        let Some(FieldRead::Text(mut text)) = read else {
            self.wipe_active_field_value(&mut field);
            return;
        };

        // Ignore field click + leave without typing if the text did not change.
        if !field.typed {
            let unchanged = field.initial_field.is_some_and(|(h, len)| {
                let utf16_len = text.encode_utf16().count();
                utf16_len == len && field_hash(&text) == h
            });
            if unchanged || text.is_empty() {
                wipe_string(&mut text);
                self.wipe_active_field_value(&mut field);
                return;
            }
        }

        self.maybe_record_open(&field.app, now);
        let Some(target) = field.target.take() else {
            wipe_string(&mut text);
            self.push_needs_target(
                Some(tr!("Pokaż pole tekstowe jeszcze raz.", "Show the text field again.").into()),
                now,
            );
            self.wipe_active_field_value(&mut field);
            return;
        };
        if target.on_site() && !target.site.known() {
            wipe_string(&mut text);
            self.push_needs_target(
                Some(tr!("Nie wiadomo, jaka to strona — pokaż pole jeszcze raz.", "Unknown page — show the field again.").into()),
                now,
            );
            self.wipe_active_field_value(&mut field);
            return;
        }

        // Rule 5: card number, IBAN/NRB or PESEL (valid checksum) -> wipe value immediately, ask before start without hint!
        if contains_sensitive_data(&text) {
            wipe_string(&mut text);
            self.push_step(
                Step {
                    label: None,
                    act: Act::Type { target, text: String::new(), ask: true, replace: field.had_text },
                },
                Some(
                    tr!(
                        "Zapytaj przed startem (dane wrażliwe nie zostały zapisane)",
                        "Ask before start (sensitive data was not saved)"
                    )
                    .into(),
                ),
                None,
                now,
            );
            self.wipe_active_field_value(&mut field);
            return;
        }

        // Control chars (newlines/tabs) or overly long text cannot be stored as plain Act::Type: ask before start.
        if !typable(&text) {
            wipe_string(&mut text);
            self.push_step(
                Step {
                    label: None,
                    act: Act::Type { target, text: String::new(), ask: true, replace: field.had_text },
                },
                Some(
                    tr!(
                        "Zapytaj przed startem (tekst wieloliniowy lub za długi)",
                        "Ask before start (multiline or too long text)"
                    )
                    .into(),
                ),
                None,
                now,
            );
            self.wipe_active_field_value(&mut field);
            return;
        }

        self.push_step(
            Step {
                label: None,
                act: Act::Type { target, text, ask: false, replace: field.had_text },
            },
            None,
            None,
            now,
        );
        self.wipe_active_field_value(&mut field);
    }

    /// Processes a resolved click (after `finish_drag_check` confirmed it was not a drag).
    pub(crate) fn on_click_resolved(&mut self, mut click: ClickOutcome, now: Duration) {
        if !self.active || is_forbidden_app(&click.app, &click.app_name) {
            if let Some(ref mut png) = click.button_png {
                wipe_bytes(png);
            }
            return;
        }
        let name_secret = click
            .target
            .as_ref()
            .is_some_and(|t| t.secret || is_password_field_name(&t.names));
        let is_secret = click.secret || name_secret;

        // Rule 7: NEVER keep an image for a text field or a password field.
        if click.is_field || is_secret {
            if let Some(ref mut png) = click.button_png {
                wipe_bytes(png);
            }
            click.button_png = None;
        }

        // Clicking a field enters typing tracking rather than recording a bare Press.
        if click.is_field {
            let mut target = click.target;
            if is_secret {
                if let Some(ref mut t) = target {
                    t.secret = true;
                }
            }
            self.active_field = Some(ActiveField {
                app: click.app,
                app_name: click.app_name,
                target,
                secret: is_secret,
                had_text: click.had_text,
                typed: false,
                initial_field: click.initial_field,
            });
            self.last_step_at = now;
            return;
        }

        self.maybe_record_open(&click.app, now);
        match click.target {
            Some(mut target) => {
                if is_secret {
                    target.secret = true;
                    if target.on_site() && !target.site.known() {
                        self.push_needs_target(
                            Some(tr!("Nie wiadomo, jaka to strona — pokaż cel jeszcze raz.", "Unknown page — show target again.").into()),
                            now,
                        );
                    } else {
                        self.push_step(
                            Step { label: None, act: Act::Yourself { target } },
                            Some(tr!("Wpisujesz Ty (pole chronione)", "You type this (protected field)").into()),
                            None,
                            now,
                        );
                    }
                    return;
                }
                if target.on_site() && !target.site.known() {
                    if let Some(ref mut png) = click.button_png {
                        wipe_bytes(png);
                    }
                    self.push_needs_target(
                        Some(tr!("Nie wiadomo, jaka to strona — pokaż cel jeszcze raz.", "Unknown page — show target again.").into()),
                        now,
                    );
                    return;
                }
                self.push_step(
                    Step { label: None, act: Act::Press { target, to: click.to, quiet: click.quiet } },
                    None,
                    click.button_png,
                    now,
                );
            }
            None => {
                if let Some(ref mut png) = click.button_png {
                    wipe_bytes(png);
                }
                let reason = click.reason.unwrap_or_else(|| {
                    tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()
                });
                self.push_needs_target(Some(reason), now);
            }
        }
    }

    /// Records a shortcut or control key (`cmd+c`, `cmd+v`, `return`, `tab`, arrows, etc.).
    pub(crate) fn on_key_combo(
        &mut self,
        combo: String,
        app: &str,
        app_name: &str,
        target: Option<Target>,
        quiet: bool,
        now: Duration,
    ) {
        if !self.active || is_forbidden_app(app, app_name) {
            return;
        }
        if keys::parse_combo(&combo).is_err() {
            return;
        }
        self.maybe_record_open(app, now);
        match target {
            Some(target) if !target.secret && target.site.known() => {
                self.push_step(
                    Step { label: None, act: Act::Keys { target, combo, quiet } },
                    None,
                    None,
                    now,
                );
            }
            Some(target) if target.secret => {
                // Never record keys targeted at a password field!
                self.last_notice = Some(
                    tr!("Skrót w polu hasła został pominięty.", "Shortcut in a password field was skipped.").into(),
                );
            }
            _ => {
                self.push_needs_target(
                    Some(
                        tr!(
                            "Nie udało się przypiąć skrótu do okna/strony — pokaż cel jeszcze raz.",
                            "Could not bind shortcut to window/page — show target again."
                        )
                        .into(),
                    ),
                    now,
                );
            }
        }
    }

    /// Stops recording. On Cancel / DeskLocked / ScreenLocked all recorded steps & buffers are wiped immediately.
    /// On Finished / Escape / IdleTimeout working buffers are wiped and the draft is returned; call `clear_and_wipe()`
    /// once the caller no longer needs the draft in the recorder.
    pub(crate) fn stop(&mut self, reason: StopReason) -> RecordDraft {
        self.active = false;
        self.stopped_reason = Some(reason);
        self.wipe_working_buffers();
        let discard = matches!(reason, StopReason::Cancelled | StopReason::DeskLocked | StopReason::ScreenLocked);
        if discard {
            self.clear_and_wipe();
            return RecordDraft {
                steps: Vec::new(),
                stopped_reason: Some(reason),
                last_notice: None,
            };
        }
        RecordDraft {
            steps: self.steps.clone(),
            stopped_reason: Some(reason),
            last_notice: self.last_notice.clone(),
        }
    }

    /// Zeroes and clears every string and image buffer held by the recorder.
    pub(crate) fn clear_and_wipe(&mut self) {
        self.active = false;
        self.wipe_working_buffers();
        if let Some(ref mut app) = self.last_app {
            wipe_string(app);
        }
        self.last_app = None;
        if let Some(ref mut notice) = self.last_notice {
            wipe_string(notice);
        }
        self.last_notice = None;
        for item in &mut self.steps {
            if let Some(ref mut step) = item.step {
                wipe_step(step);
            }
            if let Some(ref mut note) = item.note {
                wipe_string(note);
            }
        }
        self.steps.clear();
        for (_, mut png) in self.images.drain() {
            wipe_bytes(&mut png);
        }
    }

    fn wipe_working_buffers(&mut self) {
        self.mouse_down = None;
        if let Some(mut h) = self.hovered.take() {
            wipe_string(&mut h.app);
            wipe_string(&mut h.app_name);
            if let Some(ref mut t) = h.target {
                wipe_target(t);
            }
        }
        if let Some(mut f) = self.active_field.take() {
            self.wipe_active_field_value(&mut f);
        }
    }

    fn wipe_active_field_value(&self, field: &mut ActiveField) {
        wipe_string(&mut field.app);
        wipe_string(&mut field.app_name);
        if let Some(ref mut t) = field.target {
            wipe_target(t);
        }
    }

    fn maybe_record_open(&mut self, app: &str, now: Duration) {
        if app.trim().is_empty() || self.last_app.as_deref() == Some(app) {
            return;
        }
        self.last_app = Some(app.to_string());
        self.push_step(Step { label: None, act: Act::Open { app: app.to_string() } }, None, None, now);
    }

    fn push_step(&mut self, step: Step, note: Option<String>, button_png: Option<Vec<u8>>, now: Duration) {
        if self.steps.len() >= MOST_STEPS {
            if let Some(mut png) = button_png {
                wipe_bytes(&mut png);
            }
            self.last_notice = Some(
                tr!("Osiągnięto maksymalną liczbę kroków nagrania.", "Maximum number of recorded steps reached.").into(),
            );
            return;
        }
        let index = self.steps.len();
        let has_image = if let Some(png) = button_png {
            self.images.insert(index, png);
            true
        } else {
            false
        };
        if let Some(ref n) = note {
            self.last_notice = Some(n.clone());
        }
        self.steps.push(RecordedStep {
            index,
            step: Some(step),
            needs_target: false,
            note,
            has_image,
        });
        self.last_step_at = now;
    }

    fn push_needs_target(&mut self, note: Option<String>, now: Duration) {
        if self.steps.len() >= MOST_STEPS {
            return;
        }
        let index = self.steps.len();
        if let Some(ref n) = note {
            self.last_notice = Some(n.clone());
        }
        self.steps.push(RecordedStep {
            index,
            step: None,
            needs_target: true,
            note,
            has_image: false,
        });
        self.last_step_at = now;
    }
}

pub(crate) fn field_hash(text: &str) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::replay::target::Site;

    fn sample_target(app: &str, role: &str, name: &str, secret: bool) -> Target {
        Target {
            app: app.into(),
            site: Site::Nowhere,
            window: "Faktury".into(),
            modal: false,
            role: role.into(),
            names: vec![name.into()],
            id: String::new(),
            web: false,
            secret,
            path: vec![],
            near: vec![],
        }
    }

    #[test]
    fn ignores_everything_until_explicitly_started_and_stops_on_10min_idle() {
        let mut rec = Recorder::new();
        let btn = sample_target("com.example.app", "AXButton", "Eksportuj", false);
        rec.on_click_resolved(
            ClickOutcome {
                app: "com.example.app".into(),
                app_name: "App".into(),
                target: Some(btn.clone()),
                is_field: false,
                secret: false,
                had_text: false,
                initial_field: None,
                to: None,
                quiet: false,
                button_png: Some(vec![1, 2, 3]),
                reason: None,
            },
            Duration::from_secs(1),
        );
        assert!(rec.status().steps.is_empty(), "must not record before explicit start");

        rec.start(Duration::from_secs(10));
        assert!(rec.is_active());
        assert_eq!(rec.check_timeout(Duration::from_secs(609)), None);
        assert_eq!(rec.check_timeout(Duration::from_secs(610)), Some(StopReason::IdleTimeout));
        assert!(!rec.is_active());
    }

    #[test]
    fn login_recording_never_stores_passwords_and_wipes_sensitive_data() {
        let mut rec = Recorder::new();
        rec.start(Duration::from_secs(0));

        // 1. User clicks "Email" field and types (no characters passed to Recorder!).
        let email = sample_target("com.example.mail", "AXTextField", "Email", false);
        rec.on_click_resolved(
            ClickOutcome {
                app: "com.example.mail".into(),
                app_name: "Mail".into(),
                target: Some(email.clone()),
                is_field: true,
                secret: false,
                had_text: false,
                initial_field: Some((field_hash(""), 0)),
                to: None,
                quiet: false,
                // Even if caller mistakenly passes PNG for a field, Rule 7 drops it!
                button_png: Some(vec![9, 9, 9]),
                reason: None,
            },
            Duration::from_secs(1),
        );
        rec.on_typing(
            Some(FocusInfo {
                app: "com.example.mail".into(),
                app_name: "Mail".into(),
                target: Some(email.clone()),
                is_field: true,
                secret: false,
                had_text: false,
                initial_field: Some((field_hash(""), 0)),
            }),
            Duration::from_secs(2),
        );
        assert!(rec.images.is_empty(), "Rule 7: never keep image for a field");
        // User leaves Email field -> text read once.
        rec.flush_field(Some(FieldRead::Text("jan@example.com".into())), Duration::from_secs(3));

        // 2. User enters password field (Rule 2: secure = true) -> Act::Yourself, zero value.
        let pwd = sample_target("com.example.mail", "AXTextField", "Hasło", true);
        rec.on_typing(
            Some(FocusInfo {
                app: "com.example.mail".into(),
                app_name: "Mail".into(),
                target: Some(pwd.clone()),
                is_field: true,
                secret: true,
                had_text: false,
                initial_field: None,
            }),
            Duration::from_secs(4),
        );
        rec.flush_field(Some(FieldRead::Secret), Duration::from_secs(5));

        // 3. User enters a non-secure "Kod z SMS" field (Rule 4: name-based!) -> Act::Yourself even if Text passed!
        let sms = sample_target("com.example.mail", "AXTextField", "Kod z SMS", false);
        rec.on_typing(
            Some(FocusInfo {
                app: "com.example.mail".into(),
                app_name: "Mail".into(),
                target: Some(sms.clone()),
                is_field: true,
                secret: false,
                had_text: false,
                initial_field: None,
            }),
            Duration::from_secs(6),
        );
        rec.flush_field(Some(FieldRead::Text("123456".into())), Duration::from_secs(7));

        // 4. User enters an unreadable field (Rule 3: None = password) -> Act::Yourself!
        let mystery = sample_target("com.example.mail", "AXTextField", "Kod", false);
        rec.on_typing(
            Some(FocusInfo {
                app: "com.example.mail".into(),
                app_name: "Mail".into(),
                target: Some(mystery.clone()),
                is_field: true,
                secret: false,
                had_text: false,
                initial_field: None,
            }),
            Duration::from_secs(8),
        );
        rec.flush_field(None, Duration::from_secs(9));

        // 5. User enters a card number / IBAN / PESEL in a plain field (Rule 5) -> ask: true, empty text!
        for (field_name, value) in [
            ("Karta", "4111 1111 1111 1111"),
            ("Rachunek", "PL61 1090 1014 0000 0712 1981 2874"),
            ("Numer", "44051401359"),
        ] {
            let f = sample_target("com.example.mail", "AXTextField", field_name, false);
            rec.on_typing(
                Some(FocusInfo {
                    app: "com.example.mail".into(),
                    app_name: "Mail".into(),
                    target: Some(f),
                    is_field: true,
                    secret: false,
                    had_text: true,
                    initial_field: None,
                }),
                Duration::from_secs(10),
            );
            rec.flush_field(Some(FieldRead::Text(value.into())), Duration::from_secs(11));
        }

        // 6. User switches to 1Password (Rule 6) -> skipped completely!
        let op = sample_target("com.1password.1password", "AXButton", "Kopiuj", false);
        rec.on_click_resolved(
            ClickOutcome {
                app: "com.1password.1password".into(),
                app_name: "1Password".into(),
                target: Some(op),
                is_field: false,
                secret: false,
                had_text: false,
                initial_field: None,
                to: None,
                quiet: false,
                button_png: Some(vec![7, 7]),
                reason: None,
            },
            Duration::from_secs(12),
        );

        let draft = rec.stop(StopReason::Finished);
        let serialized = serde_json::to_string(&draft).unwrap();
        // Verify none of the secrets appear anywhere in the recorded draft JSON.
        for forbidden in ["123456", "4111", "PL61", "44051401359", "1password"] {
            assert!(!serialized.contains(forbidden), "leaked {forbidden} into {serialized}");
        }
        // Verify steps: Open, Type(email), Yourself(pwd), Yourself(sms), Yourself(mystery), 3x Type(ask:true, empty).
        let acts: Vec<&Act> = draft.steps.iter().filter_map(|s| s.step.as_ref().map(|st| &st.act)).collect();
        assert_eq!(acts.len(), 8);
        assert!(matches!(acts[0], Act::Open { app } if app == "com.example.mail"));
        assert!(matches!(acts[1], Act::Type { text, ask: false, .. } if text == "jan@example.com"));
        assert!(matches!(acts[2], Act::Yourself { target } if target.secret));
        assert!(matches!(acts[3], Act::Yourself { target } if target.secret));
        assert!(matches!(acts[4], Act::Yourself { target } if target.secret));
        for sensitive_step in &acts[5..8] {
            assert!(
                matches!(sensitive_step, Act::Type { text, ask: true, replace: true, .. } if text.is_empty()),
                "expected ask:true with empty text, got {sensitive_step:?}"
            );
        }

        // After clearing, memory buffers are empty.
        rec.clear_and_wipe();
        assert!(rec.status().steps.is_empty());
        assert!(rec.images.is_empty());
        assert!(rec.active_field.is_none());
        assert!(rec.hovered.is_none());
    }

    #[test]
    fn hover_cache_handles_disappearing_window_and_uncertain_clicks_never_guess() {
        let mut rec = Recorder::new();
        rec.start(Duration::from_secs(0));
        let save = sample_target("com.example.app", "AXButton", "Zapisz", false);
        rec.on_hover(HoveredControl {
            app: "com.example.app".into(),
            app_name: "App".into(),
            rect: Rect { x: 100., y: 200., w: 80., h: 28. },
            target: Some(save.clone()),
            is_field: false,
            secret: false,
            had_text: false,
            initial_field: None,
            at: Duration::from_secs(1),
        });
        // Click inside cached rect within freshness window -> hit!
        assert!(rec.match_hover("com.example.app", 140., 210., Duration::from_secs(2)).is_some());
        // Click outside rect or stale -> miss!
        assert!(rec.match_hover("com.example.app", 10., 10., Duration::from_secs(2)).is_none());
        assert!(rec.match_hover("com.example.app", 140., 210., Duration::from_secs(5)).is_none());

        // When neither cache nor AX yields a unique target -> needs_target marker, never guessed!
        rec.on_click_resolved(
            ClickOutcome {
                app: "com.example.app".into(),
                app_name: "App".into(),
                target: None,
                is_field: false,
                secret: false,
                had_text: false,
                initial_field: None,
                to: None,
                quiet: false,
                button_png: Some(vec![1, 2]),
                reason: None,
            },
            Duration::from_secs(3),
        );
        let status = rec.status();
        let last = status.steps.last().unwrap();
        assert!(last.needs_target && last.step.is_none() && !last.has_image);
        assert!(rec.images.is_empty());

        // Dragging cancels click and sets notice.
        rec.on_mouse_down(10., 10.);
        rec.on_mouse_dragged(50., 10.);
        assert!(rec.finish_drag_check(50., 10.));
        assert!(rec.status().last_notice.is_some());
    }

    #[test]
    fn lock_or_cancel_immediately_wipes_all_recorded_steps_and_images() {
        let mut rec = Recorder::new();
        rec.start(Duration::from_secs(0));
        let btn = sample_target("com.example.app", "AXButton", "Eksportuj", false);
        rec.on_click_resolved(
            ClickOutcome {
                app: "com.example.app".into(),
                app_name: "App".into(),
                target: Some(btn),
                is_field: false,
                secret: false,
                had_text: false,
                initial_field: None,
                to: None,
                quiet: false,
                button_png: Some(vec![0x89, 0x50, 0x4E, 0x47]),
                reason: None,
            },
            Duration::from_secs(1),
        );
        assert_eq!(rec.status().step_count, 2);
        assert_eq!(rec.images.len(), 1);

        let draft = rec.stop(StopReason::DeskLocked);
        assert!(draft.steps.is_empty());
        assert!(rec.status().steps.is_empty());
        assert!(rec.images.is_empty());
        assert!(!rec.is_active());
    }

    #[test]
    fn unknown_site_blocks_recording_of_web_clicks_and_keys() {
        let mut rec = Recorder::new();
        rec.start(Duration::from_secs(0));
        let mut web_btn = sample_target("com.google.Chrome", "AXButton", "Zapisz", false);
        web_btn.web = true;
        web_btn.site = Site::Unknown;
        rec.on_click_resolved(
            ClickOutcome {
                app: "com.google.Chrome".into(),
                app_name: "Google Chrome".into(),
                target: Some(web_btn.clone()),
                is_field: false,
                secret: false,
                had_text: false,
                initial_field: None,
                to: None,
                quiet: false,
                button_png: Some(vec![1, 2, 3]),
                reason: None,
            },
            Duration::from_secs(1),
        );
        assert!(rec.status().steps.last().unwrap().needs_target);
        assert!(rec.images.is_empty());

        rec.on_key_combo("cmd+c".into(), "com.google.Chrome", "Google Chrome", Some(web_btn), true, Duration::from_secs(2));
        assert!(rec.status().steps.last().unwrap().needs_target);
    }
}
