//! Browser playback hands (`BrowserHands`) for "Powtórki z pracy agenta" (docs/badania/powtorki-z-pracy-agenta.md).
//!
//! Runs saved browser replays directly on Desk's native embedded browser (`native_browser.rs`) via
//! `browser_page.js` — zero LLM calls, zero quota usage, works identically on macOS, Windows and Linux
//! (including Wayland), and enforces Desk's safety brake (`brake::page::check` + `asChecked()`).
use super::{
    VerifyExpect,
    play::{Check, Hands, VerifyOutcome},
    sensitive,
    target::{Looked, Site},
};
use crate::brake::Kind as BrakeKind;
use crate::native_browser::{self as pages, OWNER_SESSION};
use crate::screen::{
    frame::Rect,
    quick::judge::{Kind, Thing, Value, View, Window, norm},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

const EVAL_TIMEOUT: Duration = Duration::from_secs(8);
const LOAD_TIMEOUT: Duration = Duration::from_secs(20);
const RESTLESS: Duration = Duration::from_millis(2500);
const POLL: Duration = Duration::from_millis(120);

/// Last tab used by a browser replay so "Otwórz kartę przeglądarki" can focus it after a stop.
static LAST_REPLAY_TAB: LazyLock<Mutex<Option<String>>> = LazyLock::new(Default::default);

pub(crate) fn remember_replay_tab(tab_id: Option<String>) {
    *LAST_REPLAY_TAB.lock().unwrap_or_else(|e| e.into_inner()) = tab_id;
}

pub(crate) fn open_last_replay_tab(app: &AppHandle) -> Result<(), String> {
    let tab_id = LAST_REPLAY_TAB
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or_else(|| tr!("Brak otwartej karty powtórki.", "No replay browser tab is open.").to_string())?;
    pages::activate(app, &tab_id)?;
    let _ = app.emit_to(
        "main",
        crate::browser_tool::EVENT_BESIDE,
        json!({ "chat": OWNER_SESSION, "session": OWNER_SESSION, "tab": tab_id }),
    );
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserControlHint {
    pub role: String,
    pub name: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub near: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserControlsSnapshot {
    pub url: String,
    pub title: String,
    pub controls: Vec<BrowserControlHint>,
}

fn js_literal(value: &JsonValue) -> String {
    value
        .to_string()
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn eval_page(app: &AppHandle, tab_id: &str, mut input: JsonValue) -> Result<String, String> {
    let page = pages::tabs(OWNER_SESSION)
        .into_iter()
        .find(|t| t.id == tab_id)
        .map(|t| t.page)
        .ok_or_else(|| tr!("Karta przeglądarki została zamknięta.", "The browser tab was closed.").to_string())?;
    input["page"] = json!(page);
    let script = format!("({})({})", crate::browser_tool::PAGE, js_literal(&input));
    let out = pages::evaluate(app, tab_id, script, EVAL_TIMEOUT)?;
    match out.split_at_checked(1) {
        Some(("+", text)) => Ok(text.to_string()),
        Some(("?", text)) => Ok(text.to_string()),
        Some(("!", reason)) => Err(reason.to_string()),
        _ => Err(tr!("Strona nie odpowiedziała.", "The page did not respond.").into()),
    }
}

/// Reads interactive control metadata (never field values, never passwords) from the active or matching browser tab.
/// Used by Etap 4 ("Wskaż na stronie" / privacy-scoped "Zapytaj agenta").
pub(crate) fn read_controls(app: &AppHandle, site_filter: Option<&str>) -> Result<BrowserControlsSnapshot, String> {
    let tabs = pages::tabs(OWNER_SESSION);
    let wanted_site = site_filter.map(sensitive::site_from_url);
    let preferred_id = LAST_REPLAY_TAB.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let tab = preferred_id
        .as_deref()
        .and_then(|id| tabs.iter().find(|t| t.id == id && !t.failed))
        .or_else(|| {
            wanted_site.as_ref().and_then(|site| {
                if !site.known() {
                    return None;
                }
                tabs.iter()
                    .find(|t| !t.failed && sensitive::site_from_url(&t.url) == *site)
            })
        })
        .or_else(|| tabs.iter().find(|t| t.current && !t.failed))
        .ok_or_else(|| {
            tr!(
                "Brak otwartej karty przeglądarki z tą stroną.",
                "No open browser tab matches this website."
            )
            .to_string()
        })?;
    let raw = eval_page(app, &tab.id, json!({ "action": "replay_controls" }))?;
    serde_json::from_str::<BrowserControlsSnapshot>(&raw).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawWindow {
    title: String,
    modal: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawThing {
    #[serde(rename = "ref")]
    r#ref: String,
    role: String,
    names: Vec<String>,
    id: String,
    enabled: bool,
    secret: bool,
    window: usize,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    #[serde(default)]
    value_kind: String,
    #[serde(default)]
    value_state: i64,
    #[serde(default)]
    value_text: String,
    #[serde(default)]
    value_hash: u64,
    #[serde(default)]
    value_len: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawView {
    complete: bool,
    windows: Vec<RawWindow>,
    focused: Option<usize>,
    things: Vec<RawThing>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RawNotices {
    #[serde(default)]
    status_texts: Vec<String>,
    #[serde(default)]
    alert_texts: Vec<String>,
    #[serde(default)]
    headings: Vec<String>,
}

fn fnv_hash_str(s: &str) -> u64 {
    let mut h: u32 = 2166136261;
    for unit in s.encode_utf16() {
        h ^= u32::from(unit);
        h = h.wrapping_mul(16777619);
    }
    u64::from(h)
}

fn fnv_key(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn map_brake_kind(kind: BrakeKind) -> Kind {
    match kind {
        BrakeKind::Pay => Kind::Buy,
        BrakeKind::Delete => Kind::Delete,
        BrakeKind::Publish => Kind::Publish,
        BrakeKind::Send => Kind::Send,
        BrakeKind::ProjectRule => Kind::Other,
    }
}

fn browser_key_from_combo(combo: &str) -> String {
    match combo.trim().to_ascii_lowercase().as_str() {
        "return" | "enter" => "Enter".into(),
        "tab" => "Tab".into(),
        "space" => "Space".into(),
        "up" => "ArrowUp".into(),
        "down" => "ArrowDown".into(),
        "left" => "ArrowLeft".into(),
        "right" => "ArrowRight".into(),
        "pageup" => "PageUp".into(),
        "pagedown" => "PageDown".into(),
        "home" => "Home".into(),
        "end" => "End".into(),
        "backspace" => "Backspace".into(),
        other => other.to_string(),
    }
}

fn looks_like_error_alert(text: &str) -> bool {
    let n = norm(text);
    const ERR_WORDS: &[&str] = &[
        "blad", "error", "nie udalo", "failed", "failure", "nieprawidlow", "invalid", "odrzucon",
        "rejected", "wymagane", "required", "brak uprawnien", "forbidden", "expired", "wygasl",
    ];
    ERR_WORDS.iter().any(|w| n.contains(w))
}

pub(crate) struct BrowserHands<'a> {
    app: AppHandle,
    check: Check<'a>,
    started: Instant,
    tab_id: Option<String>,
    refs: HashMap<u64, String>,
    checked_pressed: Option<(String, String)>,
    last_action_at: Instant,
}

impl<'a> BrowserHands<'a> {
    pub fn new(app: AppHandle, check: Check<'a>) -> Self {
        Self {
            app,
            check,
            started: Instant::now(),
            tab_id: None,
            refs: HashMap::new(),
            checked_pressed: None,
            last_action_at: Instant::now(),
        }
    }

    fn settle(&self, tab_id: &str, before_page: Option<u64>) -> Result<(), String> {
        if before_page.is_some() {
            std::thread::sleep(POLL);
        }
        let began = Instant::now();
        let (mut last, mut quiet, mut ready) = (String::new(), 0usize, None::<Instant>);
        while began.elapsed() < LOAD_TIMEOUT {
            (self.check)()?;
            let tab = pages::tabs(OWNER_SESSION)
                .into_iter()
                .find(|t| t.id == tab_id)
                .ok_or_else(|| tr!("Karta przeglądarki została zamknięta.", "The browser tab was closed.").to_string())?;
            if tab.failed {
                return Err(tr!("Strona nie otworzyła się poprawnie.", "The web page failed to load.").into());
            }
            let loading = pages::is_loading(&self.app, &tab);
            if tab.page == 0 || (loading && before_page == Some(tab.page)) {
                std::thread::sleep(POLL);
                continue;
            }
            let state = eval_page(&self.app, tab_id, json!({ "action": "state" })).unwrap_or_default();
            if !state.starts_with("loading") && !state.is_empty() {
                let since = *ready.get_or_insert_with(Instant::now);
                quiet = if state == last { quiet + 1 } else { 0 };
                let enough = if loading { RESTLESS * 2 } else { RESTLESS };
                if (quiet >= 2 && !loading) || since.elapsed() > enough {
                    break;
                }
            }
            last = state;
            std::thread::sleep(POLL);
        }
        pages::refresh_url(&self.app, tab_id);
        Ok(())
    }

    fn active_tab(&self) -> Result<pages::Tab, String> {
        let tabs = pages::tabs(OWNER_SESSION);
        if let Some(id) = self.tab_id.as_deref() {
            if let Some(tab) = tabs.into_iter().find(|t| t.id == id) {
                return Ok(tab);
            }
            return Err(tr!("Karta przeglądarki została zamknięta.", "The browser tab was closed.").into());
        }
        tabs.into_iter()
            .find(|t| t.current)
            .ok_or_else(|| tr!("Brak otwartej karty przeglądarki.", "No browser tab is open.").into())
    }

    fn ref_of(&self, on: &Looked, i: usize) -> Result<String, String> {
        let key = on.view.things.get(i).map(|t| t.key).ok_or("Missing control index")?;
        self.refs
            .get(&key)
            .cloned()
            .ok_or_else(|| tr!("Element zniknął ze strony.", "The element disappeared from the page.").to_string())
    }
}

impl Hands for BrowserHands<'_> {
    fn now(&self) -> Duration {
        self.started.elapsed()
    }

    fn wait(&mut self, time: Duration) {
        std::thread::sleep(time);
    }

    fn read(&mut self) -> Result<Option<Looked>, String> {
        let tab = match self.active_tab() {
            Ok(tab) => tab,
            Err(_) => return Ok(None),
        };
        if tab.failed {
            return Ok(None);
        }
        pages::keep_awake(&self.app, &tab.id);
        let site = sensitive::site_from_url(&tab.url);
        let raw = match eval_page(&self.app, &tab.id, json!({ "action": "replay_view" })) {
            Ok(raw) => raw,
            Err(_) => return Ok(None),
        };
        let parsed: RawView = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(_) => return Ok(None),
        };
        self.refs.clear();
        let windows: Vec<Window> = parsed
            .windows
            .into_iter()
            .enumerate()
            .map(|(idx, w)| Window {
                key: (idx + 1) as u64,
                title: w.title,
                modal: w.modal,
            })
            .collect();
        let mut things = Vec::with_capacity(parsed.things.len());
        for (idx, item) in parsed.things.into_iter().enumerate() {
            let key = if !item.r#ref.is_empty() {
                fnv_key(&format!("{}:{}:{}", tab.id, tab.page, item.r#ref))
            } else {
                fnv_key(&format!("{}:static:{idx}", tab.id))
            };
            if !item.r#ref.is_empty() {
                self.refs.insert(key, item.r#ref);
            }
            let value = match item.value_kind.as_str() {
                "state" => Value::State(item.value_state),
                "text" => Value::Text(item.value_text),
                "field" => Value::Field {
                    hash: item.value_hash,
                    len: item.value_len,
                },
                _ => Value::None,
            };
            things.push(Thing {
                key,
                role: item.role,
                subrole: String::new(),
                names: item.names,
                id: item.id,
                value,
                rect: Rect {
                    x: item.x,
                    y: item.y,
                    w: item.w,
                    h: item.h,
                },
                enabled: item.enabled,
                secure: item.secret,
                window: item.window.min(windows.len().saturating_sub(1)),
                parent: None,
                web: true,
            });
        }
        Ok(Some(Looked {
            app: "desk-browser".into(),
            site,
            view: View {
                windows,
                things,
                focused: parsed.focused,
                complete: parsed.complete,
            },
        }))
    }

    fn open(&mut self, _app: &str) -> Result<(), String> {
        Ok(())
    }

    fn navigate(&mut self, url: &str, site: &Site, reuse_tab: bool) -> Result<(), String> {
        if !site.known() || sensitive::site_from_url(url) != *site {
            return Err(tr!("Nieprawidłowy adres strony w powtórce.", "Invalid web address in replay.").into());
        }
        let tabs = pages::tabs(OWNER_SESSION);
        let chosen = if reuse_tab {
            tabs.iter()
                .find(|t| !t.failed && sensitive::site_from_url(&t.url) == *site)
                .map(|t| (t.id.clone(), Some(t.page)))
        } else {
            None
        };
        let (tab_id, before_page) = match chosen {
            Some((id, page)) => {
                let _ = pages::activate(&self.app, &id);
                if pages::tabs(OWNER_SESSION).iter().find(|t| t.id == id).is_none_or(|t| t.url != url) {
                    pages::navigate(&self.app, &id, url)?;
                    (id, page)
                } else {
                    (id, None)
                }
            }
            None => {
                let id = pages::open_in(&self.app, OWNER_SESSION, url, true)?;
                (id, None)
            }
        };
        self.tab_id = Some(tab_id.clone());
        remember_replay_tab(Some(tab_id.clone()));
        let _ = self.app.emit_to(
            "main",
            crate::browser_tool::EVENT_BESIDE,
            json!({ "chat": OWNER_SESSION, "session": OWNER_SESSION, "tab": tab_id }),
        );
        self.last_action_at = Instant::now();
        self.settle(&tab_id, before_page)
    }

    fn page_risk(&mut self, on: &Looked, i: usize) -> Option<(Kind, String)> {
        let tab = self.active_tab().ok()?;
        let r#ref = self.ref_of(on, i).ok()?;
        let seen = eval_page(
            &self.app,
            &tab.id,
            json!({ "action": "pressed", "of": "click", "ref": r#ref }),
        )
        .ok()?;
        let (address, names) = seen.split_once('\n')?;
        self.checked_pressed = Some((address.to_string(), names.to_string()));
        let host = url::Url::parse(address)
            .ok()
            .and_then(|u| u.host_str().map(String::from))
            .unwrap_or_default();
        let hit = crate::brake::page::check(names, &host)?;
        let label = names
            .lines()
            .next()
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| on.view.things.get(i).and_then(|t| t.names.first().cloned()))
            .unwrap_or_default();
        Some((map_brake_kind(hit.kind), label))
    }

    fn press(&mut self, on: &Looked, i: usize) -> Result<(), String> {
        let tab = self.active_tab()?;
        let r#ref = self.ref_of(on, i)?;
        let mut payload = json!({ "action": "click", "ref": r#ref });
        if let Some((address, names)) = self.checked_pressed.take() {
            payload["of"] = json!("click");
            payload["address"] = json!(address);
            payload["pressed"] = json!(names);
        }
        self.last_action_at = Instant::now();
        eval_page(&self.app, &tab.id, payload)?;
        let _ = self.settle(&tab.id, Some(tab.page));
        Ok(())
    }

    fn holds(&mut self, on: &Looked, i: usize, text: &str) -> bool {
        let Some(thing) = on.view.things.get(i) else { return false };
        match &thing.value {
            Value::Field { hash, len } => *len == text.encode_utf16().count() && *hash == fnv_hash_str(text),
            Value::Text(current) => norm(current) == norm(text),
            _ => false,
        }
    }

    fn write(&mut self, on: &Looked, i: usize, text: &str) -> Result<(), String> {
        let tab = self.active_tab()?;
        let r#ref = self.ref_of(on, i)?;
        self.last_action_at = Instant::now();
        eval_page(
            &self.app,
            &tab.id,
            json!({ "action": "type", "ref": r#ref, "text": text, "submit": false }),
        )?;
        Ok(())
    }

    fn select(&mut self, on: &Looked, i: usize, value: &str) -> Result<(), String> {
        let tab = self.active_tab()?;
        let r#ref = self.ref_of(on, i)?;
        self.last_action_at = Instant::now();
        eval_page(
            &self.app,
            &tab.id,
            json!({ "action": "select", "ref": r#ref, "value": value }),
        )?;
        Ok(())
    }

    fn keys(&mut self, combo: &str) -> Result<(), String> {
        let tab = self.active_tab()?;
        let key = browser_key_from_combo(combo);
        let mut payload = json!({ "action": "press", "key": key });
        if let Some((address, names)) = self.checked_pressed.take() {
            payload["of"] = json!(if key == "Enter" { "enter" } else { "space" });
            payload["address"] = json!(address);
            payload["pressed"] = json!(names);
        }
        self.last_action_at = Instant::now();
        eval_page(&self.app, &tab.id, payload)?;
        let _ = self.settle(&tab.id, Some(tab.page));
        Ok(())
    }

    fn key_risk(&mut self, combo: &str) -> Result<Option<(Kind, String)>, String> {
        let key = browser_key_from_combo(combo);
        let of = match key.as_str() {
            "Enter" => "enter",
            "Space" => "space",
            _ => return Ok(None),
        };
        let tab = self.active_tab()?;
        let seen = eval_page(&self.app, &tab.id, json!({ "action": "pressed", "of": of }))?;
        let Some((address, names)) = seen.split_once('\n') else { return Ok(None) };
        self.checked_pressed = Some((address.to_string(), names.to_string()));
        let host = url::Url::parse(address)
            .ok()
            .and_then(|u| u.host_str().map(String::from))
            .unwrap_or_default();
        let Some(hit) = crate::brake::page::check(names, &host) else {
            return Ok(None);
        };
        let label = names.lines().next().unwrap_or_default().to_string();
        Ok(Some((map_brake_kind(hit.kind), label)))
    }

    fn verify(&mut self, site: &Site, expect: &VerifyExpect) -> Result<VerifyOutcome, String> {
        let tab = self.active_tab()?;
        if tab.failed {
            return Ok(VerifyOutcome::Problem(
                tr!("Strona zgłosiła błąd ładowania.", "The page failed to load.").into(),
            ));
        }
        if sensitive::site_from_url(&tab.url) != *site {
            return Ok(VerifyOutcome::Waiting);
        }
        // Check page error alerts first so form validation errors stop immediately.
        if let Ok(raw) = eval_page(&self.app, &tab.id, json!({ "action": "notices" }))
            && let Ok(parsed) = serde_json::from_str::<RawNotices>(&raw)
        {
            if let Some(err) = parsed.alert_texts.iter().find(|t| looks_like_error_alert(t)) {
                return Ok(VerifyOutcome::Problem(err.clone()));
            }
            if let VerifyExpect::Text { text } = expect {
                let wanted = norm(text);
                if parsed
                    .status_texts
                    .iter()
                    .chain(&parsed.headings)
                    .any(|s| norm(s).contains(&wanted))
                {
                    return Ok(VerifyOutcome::Confirmed);
                }
            }
        }
        match expect {
            VerifyExpect::Text { text } => {
                if eval_page(&self.app, &tab.id, json!({ "action": "has", "text": text }))
                    .is_ok_and(|a| a == "yes")
                {
                    return Ok(VerifyOutcome::Confirmed);
                }
            }
            VerifyExpect::UrlPath { path } => {
                if let Ok(parsed) = url::Url::parse(&tab.url)
                    && parsed.path().to_ascii_lowercase().contains(&path.to_ascii_lowercase())
                {
                    return Ok(VerifyOutcome::Confirmed);
                }
            }
            VerifyExpect::Download { ext } => {
                let downloads = pages::downloads(&tab.id, self.last_action_at);
                if downloads.iter().any(|d| d.ok == Some(false)) {
                    return Ok(VerifyOutcome::Problem(
                        tr!("Nie udało się pobrać pliku ze strony.", "Could not download the file from the page.").into(),
                    ));
                }
                let ok = downloads.iter().any(|d| {
                    d.ok == Some(true)
                        && (ext.is_empty()
                            || d.path
                                .extension()
                                .and_then(|e| e.to_str())
                                .is_some_and(|e| e.eq_ignore_ascii_case(ext)))
                });
                if ok {
                    return Ok(VerifyOutcome::Confirmed);
                }
            }
        }
        Ok(VerifyOutcome::Waiting)
    }
}
