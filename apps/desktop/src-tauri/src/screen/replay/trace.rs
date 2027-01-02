//! Pure trace cleaner for "Powtórki z pracy agenta" (docs/badania/powtorki-z-pracy-agenta.md).
//!
//! Turns a completed RAM-only `browser_tool::TurnTrace` into a clean, privacy-safe `AgentReplayDraft`:
//! - refuses failed or incomplete turns (hard invariant),
//! - drops failed steps, redundant reloads, replaced navigations, backtracks (`click -> back`),
//!   reverted toggles, and consecutive typo corrections in the same field,
//! - detects variable fields (dates, search, amounts, references, dropdowns) as "Zapytaj przed startem",
//! - enforces `sensitive.rs` rules: passwords/PIN/CVV/SMS become `Act::Yourself`, and customer PII /
//!   card / IBAN / PESEL / NIP / email / phone values are stripped to empty defaults with `ask: true`,
//! - appends a post-submit `Act::Verify` step when a confirmation text, URL change, or download was observed.
use super::{
    Act, Step, VerifyExpect, sensitive,
    target::{Site, Target},
};
use crate::browser_tool::{TraceStep, TurnTrace};
use crate::screen::quick::judge::norm;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CleanedItem {
    pub action: String,
    pub reason: String,
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DraftStepMeta {
    pub step_index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variable_reason: Option<String>,
    #[serde(default)]
    pub redacted: bool,
    #[serde(default)]
    pub secret_masked: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentReplayDraft {
    pub suggested_name: String,
    pub site: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    pub steps: Vec<Step>,
    pub step_meta: Vec<DraftStepMeta>,
    pub cleaned: Vec<CleanedItem>,
    pub skipped_reads: usize,
    pub has_verify: bool,
}

fn same_target(a: &Option<Target>, b: &Option<Target>) -> bool {
    match (a, b) {
        (Some(ta), Some(tb)) => {
            ta.site == tb.site
                && ta.role == tb.role
                && ta.names.first().map(|s| norm(s)) == tb.names.first().map(|s| norm(s))
                && !ta.names.is_empty()
        }
        _ => false,
    }
}

fn normalize_browser_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mapped = match trimmed.to_ascii_lowercase().as_str() {
        "enter" | "return" => "return",
        "tab" => "tab",
        "escape" | "esc" => return None,
        "space" | " " => "space",
        "arrowup" | "up" => "up",
        "arrowdown" | "down" => "down",
        "arrowleft" | "left" => "left",
        "arrowright" | "right" => "right",
        "pageup" => "pageup",
        "pagedown" => "pagedown",
        "home" => "home",
        "end" => "end",
        "backspace" | "delete" => "backspace",
        other => {
            return crate::screen::keys::parse_combo(other).ok().map(|_| other.to_string());
        }
    };
    Some(mapped.to_string())
}

fn looks_like_date_value(text: &str) -> bool {
    let t = text.trim();
    if t.len() < 6 || t.len() > 32 {
        return false;
    }
    // ISO YYYY-MM-DD or PL DD.MM.YYYY / DD-MM-YYYY / DD/MM/YYYY
    let b = t.as_bytes();
    if b.len() == 10
        && ((b[4] == b'-' && b[7] == b'-')
            || (b[2] == b'.' && b[5] == b'.')
            || (b[2] == b'/' && b[5] == b'/')
            || (b[2] == b'-' && b[5] == b'-'))
        && b.iter().filter(|c| c.is_ascii_digit()).count() == 8
    {
        return true;
    }
    let n = norm(t);
    const MONTHS: &[&str] = &[
        "styczen", "luty", "marzec", "kwiecien", "maj", "czerwiec", "lipiec", "sierpien",
        "wrzesien", "pazdziernik", "listopad", "grudzien", "january", "february", "march",
        "april", "may", "june", "july", "august", "september", "october", "november", "december",
    ];
    MONTHS.iter().any(|m| n.split(' ').any(|w| w == *m))
}

fn detect_variable_reason(target: &Target, field_type: &str, text: &str) -> Option<&'static str> {
    if matches!(field_type, "date" | "month" | "week" | "time" | "datetime-local") || looks_like_date_value(text) {
        return Some("date");
    }
    if target.role == "AXSearchField" {
        return Some("search");
    }
    let joined = target.names.iter().map(|n| norm(n)).collect::<Vec<_>>().join(" ");
    let has_word = |words: &[&str]| joined.split(' ').any(|w| words.contains(&w));
    if has_word(&["data", "date", "miesiac", "month", "rok", "year", "okres", "termin", "od", "do", "from", "to"]) {
        return Some("date");
    }
    if has_word(&["szukaj", "search", "filtr", "filter", "fraza", "query"]) {
        return Some("search");
    }
    if has_word(&["kwota", "cena", "ilosc", "liczba", "waga", "rabat", "amount", "price", "weight", "qty", "quantity"]) {
        return Some("amount");
    }
    if has_word(&["numer", "nr", "faktura", "faktury", "zamowienie", "zamowienia", "przesylka", "tytul", "uwagi", "notatka", "order", "invoice", "note", "comment"]) {
        return Some("reference");
    }
    None
}

fn is_submit_like_button(names: &[String]) -> bool {
    const SUBMIT_STARTS: &[&str] = &[
        "zapisz", "wysl", "zatwierdz", "potwierdz", "zloz", "utworz", "dodaj", "zamow", "kup",
        "zaplac", "oplac", "eksport", "pobierz", "generuj", "opublik", "save", "send", "submit",
        "confirm", "create", "order", "buy", "pay", "export", "download", "publish",
    ];
    names.iter().any(|raw| {
        norm(raw)
            .split(' ')
            .any(|w| SUBMIT_STARTS.iter().any(|p| w.starts_with(p)))
    })
}

/// Strips volatile IDs/dates/numbers from a confirmation banner so it matches on subsequent runs.
fn stable_confirmation_phrase(raw: &str) -> Option<String> {
    let cleaned: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = cleaned.trim();
    if trimmed.chars().count() < 4 {
        return None;
    }
    // Keep the leading sentence/clause before any order number or colon with digits.
    let head = trimmed
        .split(['\n', '|'])
        .next()
        .unwrap_or(trimmed)
        .trim();
    // If the phrase contains a long tracking/order token (e.g. "DPD-2027-0102-8841"), drop tokens with >=4 digits.
    let stable_words: Vec<&str> = head
        .split_whitespace()
        .take_while(|w| w.bytes().filter(u8::is_ascii_digit).count() < 4)
        .collect();
    let out = stable_words
        .join(" ")
        .trim_end_matches(|c: char| matches!(c, ':' | '-' | '–' | '#' | ',' | '.'))
        .trim()
        .to_string();
    (out.chars().count() >= 4).then(|| out.chars().take(100).collect())
}

fn normalized_path_prefix(url_before: &str, url_after: &str) -> Option<String> {
    let a = url::Url::parse(url_before).ok()?;
    let b = url::Url::parse(url_after).ok()?;
    if a.host_str() != b.host_str() || a.path() == b.path() {
        return None;
    }
    let segments: Vec<&str> = b
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .take_while(|seg| {
            // Stop before dynamic numeric/UUID segments so `/orders/confirmation/8841` -> `/orders/confirmation`.
            let digits = seg.bytes().filter(u8::is_ascii_digit).count();
            digits < 3 && seg.len() < 24
        })
        .collect();
    if segments.is_empty() {
        return None;
    }
    Some(format!("/{}", segments.join("/")))
}

fn host_display(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
        .unwrap_or_default()
}

/// Cleans a completed `TurnTrace` into an `AgentReplayDraft`.
/// Returns `None` if the turn did not succeed or contains no repeatable steps.
pub(crate) fn clean_trace(trace: &TurnTrace) -> Option<AgentReplayDraft> {
    if !trace.succeeded || trace.steps.is_empty() {
        return None;
    }

    let mut cleaned: Vec<CleanedItem> = Vec::new();
    let mut kept: Vec<&TraceStep> = Vec::new();

    // Pass 1: drop failed attempts and collapse mistakes / backtracks.
    for step in &trace.steps {
        if !step.ok {
            cleaned.push(CleanedItem {
                action: step.action.clone(),
                reason: "failed".into(),
                detail: step
                    .target
                    .as_ref()
                    .and_then(|t| t.names.first().cloned())
                    .unwrap_or_else(|| step.action.clone()),
            });
            continue;
        }
        match step.action.as_str() {
            "open" => {
                // Consecutive `open` without any interaction on the first page -> replace with newer `open`.
                if let Some(prev) = kept.last()
                    && prev.action == "open"
                {
                    let dropped = kept.pop().unwrap();
                    cleaned.push(CleanedItem {
                        action: "open".into(),
                        reason: "replaced_navigation".into(),
                        detail: dropped.url_after.clone(),
                    });
                }
                kept.push(step);
            }
            "back" => {
                // Dead-end navigation (`click X -> back` returning to previous page): drop both.
                if let Some(prev) = kept.last()
                    && prev.action == "click"
                    && prev.url_before != prev.url_after
                {
                    let dropped = kept.pop().unwrap();
                    cleaned.push(CleanedItem {
                        action: "click".into(),
                        reason: "backtrack".into(),
                        detail: dropped
                            .target
                            .as_ref()
                            .and_then(|t| t.names.first().cloned())
                            .unwrap_or_else(|| dropped.url_after.clone()),
                    });
                } else {
                    cleaned.push(CleanedItem {
                        action: "back".into(),
                        reason: "backtrack".into(),
                        detail: step.url_before.clone(),
                    });
                }
            }
            "reload" => {
                cleaned.push(CleanedItem {
                    action: "reload".into(),
                    reason: "redundant_reload".into(),
                    detail: step.url_before.clone(),
                });
            }
            "type" => {
                // Consecutive typing into the same field -> keep only the final corrected text.
                if let Some(prev) = kept.last()
                    && prev.action == "type"
                    && !prev.submit
                    && same_target(&prev.target, &step.target)
                {
                    let dropped = kept.pop().unwrap();
                    cleaned.push(CleanedItem {
                        action: "type".into(),
                        reason: "typo_correction".into(),
                        detail: dropped
                            .target
                            .as_ref()
                            .and_then(|t| t.names.first().cloned())
                            .unwrap_or_default(),
                    });
                }
                kept.push(step);
            }
            "select" => {
                if let Some(prev) = kept.last()
                    && prev.action == "select"
                    && same_target(&prev.target, &step.target)
                {
                    let dropped = kept.pop().unwrap();
                    cleaned.push(CleanedItem {
                        action: "select".into(),
                        reason: "selection_changed".into(),
                        detail: dropped
                            .target
                            .as_ref()
                            .and_then(|t| t.names.first().cloned())
                            .unwrap_or_default(),
                    });
                }
                kept.push(step);
            }
            "click" => {
                // Toggle clicked on and immediately clicked back to its original state -> drop both.
                if let Some(prev) = kept.last()
                    && prev.action == "click"
                    && same_target(&prev.target, &step.target)
                    && prev.toggle_before.is_some()
                    && prev.toggle_before == step.toggle_after
                {
                    let dropped = kept.pop().unwrap();
                    cleaned.push(CleanedItem {
                        action: "click".into(),
                        reason: "reverted_toggle".into(),
                        detail: dropped
                            .target
                            .as_ref()
                            .and_then(|t| t.names.first().cloned())
                            .unwrap_or_default(),
                    });
                } else {
                    kept.push(step);
                }
            }
            "press" | "forward" => kept.push(step),
            _ => {}
        }
    }

    if kept.is_empty() {
        return None;
    }

    // Pass 2: convert cleaned trace steps into unified Replay `Step`s + draft metadata.
    let mut steps: Vec<Step> = Vec::new();
    let mut step_meta: Vec<DraftStepMeta> = Vec::new();
    let mut primary_site = String::new();
    let mut last_title = String::new();
    let mut pending_verify: Option<(Site, VerifyExpect)> = None;

    for raw in &kept {
        if primary_site.is_empty() {
            let h = host_display(&raw.url_after);
            if !h.is_empty() {
                primary_site = h;
            }
        }
        if !raw.title_after.trim().is_empty() {
            last_title = raw.title_after.trim().to_string();
        }
        match raw.action.as_str() {
            "open" => {
                let site = sensitive::site_from_url(&raw.url_after);
                if !site.known() {
                    continue;
                }
                steps.push(Step {
                    label: None,
                    act: Act::Navigate {
                        url: raw.url_after.clone(),
                        site,
                        reuse_tab: false,
                    },
                });
            }
            "type" => {
                let Some(mut target) = raw.target.clone() else { continue };
                if !target.site.known() {
                    continue;
                }
                let is_secret = target.secret || sensitive::is_password_field_name(&target.names);
                let idx = steps.len();
                if is_secret {
                    target.secret = true;
                    steps.push(Step { label: None, act: Act::Yourself { target } });
                    step_meta.push(DraftStepMeta {
                        step_index: idx,
                        variable_reason: None,
                        redacted: false,
                        secret_masked: true,
                        options: Vec::new(),
                    });
                    continue;
                }
                let val = raw.text.as_deref().unwrap_or("");
                let is_pii = sensitive::is_customer_pii_field_name(&target.names)
                    || sensitive::contains_customer_pii(val);
                let var_reason = if is_pii {
                    Some("pii")
                } else {
                    detect_variable_reason(&target, &raw.field_type, val)
                };
                let ask = is_pii || var_reason.is_some();
                let stored_text = if is_pii || !super::typable(val) {
                    String::new()
                } else {
                    val.to_string()
                };
                steps.push(Step {
                    label: None,
                    act: Act::Type {
                        target: target.clone(),
                        text: stored_text,
                        ask,
                        replace: raw.had_value || ask,
                    },
                });
                if ask || is_pii {
                    step_meta.push(DraftStepMeta {
                        step_index: idx,
                        variable_reason: var_reason.map(str::to_string),
                        redacted: is_pii,
                        secret_masked: false,
                        options: Vec::new(),
                    });
                }
                if raw.submit {
                    steps.push(Step {
                        label: None,
                        act: Act::Keys {
                            target: target.clone(),
                            combo: "return".into(),
                            quiet: false,
                        },
                    });
                    if let Some(expect) = extract_verify_expect(raw) {
                        pending_verify = Some((target.site.clone(), expect));
                    }
                }
            }
            "select" => {
                let Some(target) = raw.target.clone() else { continue };
                if !target.site.known() || target.secret {
                    continue;
                }
                let val = raw.text.as_deref().unwrap_or("");
                let is_pii = sensitive::is_customer_pii_field_name(&target.names)
                    || sensitive::contains_customer_pii(val);
                let stored_val = if is_pii || !super::typable(val) {
                    String::new()
                } else {
                    val.to_string()
                };
                let idx = steps.len();
                steps.push(Step {
                    label: None,
                    act: Act::Select {
                        target,
                        value: stored_val,
                        ask: true,
                        options: raw.select_options.clone(),
                    },
                });
                step_meta.push(DraftStepMeta {
                    step_index: idx,
                    variable_reason: Some(if is_pii { "pii" } else { "select" }.into()),
                    redacted: is_pii,
                    secret_masked: false,
                    options: raw.select_options.clone(),
                });
            }
            "click" => {
                let Some(mut target) = raw.target.clone() else { continue };
                if !target.site.known() {
                    continue;
                }
                if target.secret || sensitive::is_password_field_name(&target.names) {
                    target.secret = true;
                    // Clicking into a password field is handled by the subsequent `Yourself` step; skip redundant press.
                    continue;
                }
                let submit_like = is_submit_like_button(&target.names);
                steps.push(Step {
                    label: None,
                    act: Act::Press {
                        target: target.clone(),
                        to: raw.toggle_after,
                        quiet: false,
                    },
                });
                if submit_like
                    && let Some(expect) = extract_verify_expect(raw)
                {
                    pending_verify = Some((target.site.clone(), expect));
                }
            }
            "press" => {
                let Some(target) = raw.target.clone() else { continue };
                if !target.site.known() || target.secret {
                    continue;
                }
                let Some(combo) = raw.key.as_deref().and_then(normalize_browser_key) else {
                    continue;
                };
                let is_enter = combo == "return";
                steps.push(Step {
                    label: None,
                    act: Act::Keys {
                        target: target.clone(),
                        combo,
                        quiet: false,
                    },
                });
                if is_enter
                    && let Some(expect) = extract_verify_expect(raw)
                {
                    pending_verify = Some((target.site.clone(), expect));
                }
            }
            _ => {}
        }
    }

    if steps.is_empty() {
        return None;
    }

    let has_verify = if let Some((site, expect)) = pending_verify
        && site.known()
    {
        steps.push(Step {
            label: None,
            act: Act::Verify { site, expect },
        });
        true
    } else {
        false
    };

    let suggested_name = if !last_title.is_empty() && last_title.chars().count() <= 60 {
        last_title
    } else if !primary_site.is_empty() {
        format!("Powtórka: {primary_site}")
    } else {
        "Powtórka z przeglądarki".into()
    };

    Some(AgentReplayDraft {
        suggested_name,
        site: primary_site,
        agent: trace.agent.clone(),
        steps,
        step_meta,
        cleaned,
        skipped_reads: trace.skipped_reads,
        has_verify,
    })
}

fn extract_verify_expect(raw: &TraceStep) -> Option<VerifyExpect> {
    if let Some(file) = raw.downloaded_file.as_deref().filter(|f| !f.is_empty()) {
        let ext = std::path::Path::new(file)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        return Some(VerifyExpect::Download { ext });
    }
    for text in &raw.status_texts_after {
        if let Some(phrase) = stable_confirmation_phrase(text) {
            return Some(VerifyExpect::Text { text: phrase });
        }
    }
    if let Some(path) = normalized_path_prefix(&raw.url_before, &raw.url_after) {
        return Some(VerifyExpect::UrlPath { path });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn web_target(site: &str, role: &str, name: &str) -> Target {
        Target {
            app: "desk-browser".into(),
            site: Site::At(site.into()),
            window: "Nowe zlecenie".into(),
            modal: false,
            role: role.into(),
            names: vec![name.into()],
            id: String::new(),
            web: true,
            secret: role == "AXSecureTextField",
            path: vec!["form".into()],
            near: vec![],
        }
    }

    fn raw_step(action: &str) -> TraceStep {
        TraceStep {
            action: action.into(),
            ok: true,
            url_before: "https://nadaj.dpd.example/zlecenia/nowe".into(),
            url_after: "https://nadaj.dpd.example/zlecenia/nowe".into(),
            title_after: "Nowe zlecenie".into(),
            target: None,
            field_type: String::new(),
            text: None,
            submit: false,
            key: None,
            had_value: false,
            toggle_before: None,
            toggle_after: None,
            select_options: Vec::new(),
            status_texts_after: Vec::new(),
            downloaded_file: None,
            at_ms: 1,
        }
    }

    #[test]
    fn failed_turn_never_produces_a_replay_draft() {
        let trace = TurnTrace {
            chat: "seschat:a".into(),
            agent: Some("claude".into()),
            started_ms: 1,
            finished_ms: 2,
            succeeded: false,
            skipped_reads: 3,
            steps: vec![raw_step("open")],
        };
        assert!(clean_trace(&trace).is_none());
    }

    #[test]
    fn cleans_mistakes_redacts_customer_pii_and_passwords_and_adds_verify() {
        let site = "https://nadaj.dpd.example";
        let open1 = TraceStep { url_after: "https://nadaj.dpd.example/start".into(), ..raw_step("open") };
        let open2 = TraceStep { url_after: "https://nadaj.dpd.example/zlecenia/nowe".into(), ..raw_step("open") };
        let wrong_click = TraceStep {
            target: Some(web_target(site, "AXButton", "Anuluj")),
            url_after: "https://nadaj.dpd.example/lista".into(),
            ..raw_step("click")
        };
        let back = TraceStep {
            url_before: "https://nadaj.dpd.example/lista".into(),
            url_after: "https://nadaj.dpd.example/zlecenia/nowe".into(),
            ..raw_step("back")
        };
        let recipient_typo = TraceStep {
            target: Some(web_target(site, "AXTextField", "Odbiorca")),
            text: Some("Jan Kowalsk".into()),
            ..raw_step("type")
        };
        let recipient_final = TraceStep {
            target: Some(web_target(site, "AXTextField", "Odbiorca")),
            text: Some("Jan Kowalski".into()),
            ..raw_step("type")
        };
        let date_step = TraceStep {
            target: Some(web_target(site, "AXTextField", "Data nadania")),
            field_type: "date".into(),
            text: Some("2027-01-02".into()),
            ..raw_step("type")
        };
        let sms_step = TraceStep {
            target: Some(web_target(site, "AXTextField", "Kod z SMS")),
            text: Some("123456".into()),
            ..raw_step("type")
        };
        let submit = TraceStep {
            target: Some(web_target(site, "AXButton", "Zatwierdź i wyślij zlecenie")),
            url_after: "https://nadaj.dpd.example/zlecenia/potwierdzenie/8841".into(),
            status_texts_after: vec!["Zlecenie zostało utworzone: DPD-2027-0102-8841".into()],
            ..raw_step("click")
        };

        let trace = TurnTrace {
            chat: "seschat:dpd".into(),
            agent: Some("claude".into()),
            started_ms: 10,
            finished_ms: 20,
            succeeded: true,
            skipped_reads: 7,
            steps: vec![open1, open2, wrong_click, back, recipient_typo, recipient_final, date_step, sms_step, submit],
        };

        let draft = clean_trace(&trace).expect("draft");
        assert_eq!(draft.site, "nadaj.dpd.example");
        assert_eq!(draft.skipped_reads, 7);
        assert_eq!(draft.cleaned.len(), 3, "replaced_navigation + backtrack + typo_correction");
        assert!(draft.has_verify);

        // Steps: Navigate, Type(Odbiorca redacted), Type(Data ask), Yourself(Kod z SMS), Press(Submit), Verify
        assert_eq!(draft.steps.len(), 6);
        assert!(matches!(&draft.steps[0].act, Act::Navigate { reuse_tab: false, .. }));
        assert!(matches!(&draft.steps[1].act, Act::Type { text, ask: true, .. } if text.is_empty()));
        assert!(matches!(&draft.steps[2].act, Act::Type { text, ask: true, .. } if text == "2027-01-02"));
        assert!(matches!(&draft.steps[3].act, Act::Yourself { target } if target.secret));
        assert!(matches!(&draft.steps[4].act, Act::Press { target, .. } if target.names[0] == "Zatwierdź i wyślij zlecenie"));
        assert!(matches!(
            &draft.steps[5].act,
            Act::Verify { expect: VerifyExpect::Text { text }, .. } if text == "Zlecenie zostało utworzone"
        ));
    }
}
