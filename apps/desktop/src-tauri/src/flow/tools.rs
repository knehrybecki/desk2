//! What an agent can do with workflows: read how to write one, show it to the
//! owner, and hand its own work in. Nothing here starts anything.
use super::def::{AGENTS, Definition, Reader, guide, parse, twice};
use super::run::{Ask, Report, ReportItem};
use super::runner::{AccountName, Flows};
use serde_json::{Map, Value, json};
use std::path::Path;

pub const GUIDE: &str = "workflow_guide";
pub const DRAFT: &str = "workflow_draft";
pub const REPORT: &str = "workflow_report";

/// The tools as `tools/list` names them.
pub fn definitions() -> Vec<Value> {
    let tool = |name: &str, description: &str, properties: Value, required: &[&str]| {
        json!({
            "name": name,
            "description": description,
            "inputSchema": { "type": "object", "properties": properties, "required": required, "additionalProperties": false }
        })
    };
    vec![
        tool(
            GUIDE,
            "How to build a custom workflow in Desk: several agent sessions that hand work to each other, in a loop or overnight. Read it as soon as the owner describes how sessions should work together, or asks to change a workflow. Read-only, no approval.",
            json!({}),
            &[],
        ),
        tool(
            DRAFT,
            "Save a custom workflow of this project and show the owner its diagram on a card. Starts nothing: only the owner's click does. Send the whole definition again with the same id to correct it. Read workflow_guide first. No approval.",
            json!({ "definition": { "type": "object", "description": "The workflow in the format of workflow_guide." } }),
            &["definition"],
        ),
        tool(
            REPORT,
            "Hand in the result of the case a Desk workflow gave to this session. Only for sessions of a running workflow, when the prompt asks for it. End the turn after it. No approval.",
            json!({
                "result": { "type": "string", "description": "One of the results named in the prompt." },
                "summary": { "type": "string", "description": "What was done and what the next session must know." },
                "items": {
                    "type": "array",
                    "description": "Only when looking for or planning cases for others; each goes on by itself. Empty: nothing new. Otherwise leave it out.",
                    "items": {
                        "type": "object",
                        "properties": { "title": { "type": "string" }, "detail": { "type": "string" } },
                        "required": ["title"],
                        "additionalProperties": false
                    }
                },
                "question": {
                    "type": "object",
                    "description": "Only when the work cannot go on without the owner's decision.",
                    "properties": { "text": { "type": "string" }, "options": { "type": "array", "items": { "type": "string" } } },
                    "required": ["text"],
                    "additionalProperties": false
                },
                "handoff": { "type": "string", "description": "Only when Desk asks for it near the limit of the account, instead of the other fields: what is done, what is left and where the next session begins." }
            }),
            &[],
        ),
    ]
}

/// One call of `tool` by the session `slug`, which works in the folder `project`.
pub fn call(flows: &Flows, slug: &str, project: &Path, tool: &str, args: &Value) -> Result<Value, String> {
    let empty = Map::new();
    let args = args.as_object().unwrap_or(&empty);
    let mut r = Reader::default();
    match tool {
        GUIDE => {
            r.keys(args, &[]);
            r.done()?;
            let project = flows.project_of(slug, project);
            let known = flows.store.of_project(&project);
            let mut text = guide();
            text.push_str(&account_list(&flows.host.accounts()));
            if !known.is_empty() {
                text.push_str(tr!(
                    "\n## Workflow już ułożone w tym projekcie\nPrzeczytaj plik, zanim coś w nim zmienisz. Nowy workflow musi mieć inne id.\n",
                    "\n## Workflows this project already has\nRead the file before you change anything in it. A new workflow needs another id.\n"
                ));
                for (id, name) in known {
                    text.push_str(&format!("- `{id}`: {name} (.desk/workflows/{id}.json)\n"));
                }
            }
            Ok(Value::String(text))
        }
        DRAFT => {
            r.keys(args, &["definition"]);
            r.done()?;
            draft(flows, slug, project, args.get("definition").unwrap_or(&Value::Null))
        }
        REPORT => Ok(json!({ "next": flows.hand_in(slug, handed(args)?)? })),
        _ => Err(tr!(format!("Nie ma narzędzia „{tool}”."), format!("There is no tool \"{tool}\"."))),
    }
}

/// The accounts by agent, for the guide. A name with an address in it stays out.
fn account_list(all: &[AccountName]) -> String {
    let mut out = String::new();
    for agent in AGENTS {
        let own: Vec<String> = all
            .iter()
            .filter(|a| a.agent == *agent)
            .map(|a| {
                let name = (!a.name.contains('@') && a.name != a.id).then_some(a.name.as_str());
                let said: Vec<&str> = name.into_iter().chain(a.is_default.then_some(tr!("domyślne", "default"))).collect();
                if said.is_empty() { format!("`{}`", a.id) } else { format!("`{}` ({})", a.id, said.join(", ")) }
            })
            .collect();
        if !own.is_empty() {
            out.push_str(&format!("- {agent}: {}\n", own.join(", ")));
        }
    }
    if out.is_empty() { out } else { format!("{}{out}", tr!("\n## Konta w tym Desku\n", "\n## Accounts in this Desk\n")) }
}

/// A name nobody knows would come out only at night, when that account's turn comes.
fn known_accounts(def: &Definition, all: &[AccountName]) -> Result<(), String> {
    let mut errors: Vec<String> = Vec::new();
    for role in &def.roles {
        let who = &role.name;
        let mut taken: Vec<String> = Vec::new();
        for seat in role.seats() {
            let own: Vec<&AccountName> = all.iter().filter(|a| a.agent == seat.agent).collect();
            // An agent without accounts in Desk works on whatever it is signed in to.
            let Some(first) = own.iter().find(|a| a.is_default) else { continue };
            let id = seat.account.as_ref().unwrap_or(&first.id);
            if !own.iter().any(|a| a.id == *id) {
                let (agent, ids) = (&seat.agent, own.iter().map(|a| a.id.as_str()).collect::<Vec<_>>().join(", "));
                errors.push(tr!(
                    format!("Sesja „{who}”: agent „{agent}” nie ma w Desku konta „{id}”. Są: {ids}."),
                    format!("The session \"{who}\": the agent \"{agent}\" has no account \"{id}\" in Desk. There are: {ids}.")
                ));
            } else if taken.contains(id) {
                errors.push(twice(who));
            }
            taken.push(id.clone());
        }
    }
    if errors.is_empty() { Ok(()) } else { Err(errors.join("\n")) }
}

fn draft(flows: &Flows, slug: &str, project: &Path, given: &Value) -> Result<Value, String> {
    // Some agents send an object as its text.
    let read = given.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok());
    let given = read.as_ref().unwrap_or(given);
    if !given.is_object() {
        return Err(tr!("Pole „definition” musi być obiektem JSON z workflow.", "The field \"definition\" must be a JSON object with the workflow.").into());
    }
    let def = parse(given).map_err(|errors| errors.join("\n"))?;
    known_accounts(&def, &flows.host.accounts())?;
    let (view, runs) = flows.draft(slug, project, &def)?;
    let mut next = tr!(
        "Karta jest już pokazana właścicielowi. Nie uruchamiaj niczego sam; poprawki wyślij ponownie z tym samym id.",
        "The card is already shown to the owner. Do not start anything yourself; send corrections again with the same id."
    )
    .to_string();
    if runs {
        next.push_str(tr!(
            " Ten workflow teraz działa: zmiana zacznie obowiązywać, gdy właściciel zatwierdzi ją na karcie.",
            " This workflow is running now: the change counts once the owner accepts it on the card."
        ));
    }
    Ok(json!({
        "id": view.id, "hash": view.hash, "card": true, "project": view.project,
        "settings": { "start": def.start, "end": def.end, "stuck": def.stuck, "maxSessions": def.max_sessions, "maxTries": def.max_tries },
        "warnings": view.warnings,
        "next": next,
    }))
}

/// What a session hands in: the result of its case, or what the next one must know to finish it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Handed {
    Result(Report),
    Description(String),
}

/// The same as an agent gives it, in the tool or written in its answer.
fn handed(args: &Map<String, Value>) -> Result<Handed, String> {
    const LONG: usize = 60_000;
    let mut r = Reader::default();
    r.keys(args, &["result", "summary", "items", "question", "handoff"]);
    let description = r.text(args, "handoff", LONG);
    // Some agents fill every field in; a result says more than a description.
    if !description.is_empty() && r.text(args, "result", 200).is_empty() {
        r.done()?;
        return Ok(Handed::Description(description));
    }
    let mut items = Vec::new();
    for v in r.list(args, "items") {
        if let Some(title) = v.as_str() {
            items.push(ReportItem { title: title.into(), detail: String::new() });
        } else if let Some(m) = r.object(v, "items") {
            r.keys(m, &["title", "detail"]);
            items.push(ReportItem { title: r.text(m, "title", LONG), detail: r.text(m, "detail", LONG) });
        }
    }
    let question = match args.get("question") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(Ask { text: text.trim().into(), options: vec![] }),
        Some(v) => r.object(v, "question").map(|m| {
            r.keys(m, &["text", "options"]);
            let options = r.list(m, "options").iter().filter_map(Value::as_str).map(str::to_string).collect();
            Ask { text: r.text(m, "text", LONG), options }
        }),
    };
    let report = Report {
        result: r.text(args, "result", 200),
        summary: r.text(args, "summary", LONG),
        items: args.get("items").is_some_and(Value::is_array).then_some(items),
        question: question.filter(|q| !q.text.is_empty()),
    };
    r.done()?;
    Ok(Handed::Result(report))
}

/// The same at the end of an answer, for a session that has no Desk tools:
/// a code block named `workflow_report` with the same fields.
pub fn written(answer: &str) -> Option<Handed> {
    let fence = format!("```{REPORT}");
    let block = answer[answer.rfind(&fence)? + fence.len()..].trim_start();
    // The summary may itself hold a code block, so the JSON says where it ends.
    let read = |text: &str| {
        let mut all = serde_json::Deserializer::from_str(text).into_iter::<Value>();
        let value = all.next()?.ok()?;
        text[all.byte_offset()..].trim_start().starts_with("```").then_some(value)
    };
    let value = read(block).or_else(|| read(&one_line_strings(block)))?;
    handed(value.as_object()?).ok()
}

/// Models often break lines inside a JSON text, which JSON does not allow.
fn one_line_strings(json: &str) -> String {
    let (mut out, mut inside, mut escaped) = (String::with_capacity(json.len()), false, false);
    for c in json.chars() {
        match c {
            '\n' if inside => out.push_str("\\n"),
            '\t' if inside => out.push_str("\\t"),
            '\r' if inside => {}
            _ => out.push(c),
        }
        inside ^= c == '"' && !escaped;
        escaped = inside && c == '\\' && !escaped;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::run::{BusKind, Event, Limit, TurnState};
    use crate::flow::runner::AccountName;
    use crate::flow::runner::fake::{Desk, sample};

    fn use_tool(d: &Desk, slug: &str, tool: &str, args: Value) -> Result<Value, String> {
        call(&d.flows, slug, &d.project, tool, &args)
    }

    /// A run in which "Szuka" has just got its first task.
    fn running(def: Value) -> (Desk, String) {
        let d = Desk::new();
        let card = use_tool(&d, "claude-1", DRAFT, json!({ "definition": def })).unwrap();
        d.flows.start(&d.project, card["id"].as_str().unwrap(), card["hash"].as_str().unwrap()).unwrap();
        d.ticks(3);
        let slug = d.flows.runs()[0].roles["szuka"].slug.clone().unwrap();
        (d, slug)
    }

    #[test]
    fn a_draft_shows_a_card_and_starts_nothing() {
        let d = Desk::new();
        let out = use_tool(&d, "claude-1", DRAFT, json!({ "definition": sample() })).unwrap();
        assert_eq!((&out["id"], &out["card"], &out["project"]), (&json!("nocne-bledy"), &json!(true), &json!(d.project)));
        // What Desk filled in by itself, so the agent can say it.
        assert_eq!(out["settings"]["end"], json!({ "hours": 8.0, "emptyRounds": 2 }));
        assert!(out["next"].as_str().unwrap().starts_with("Karta jest już pokazana właścicielowi. Nie uruchamiaj niczego sam"));
        assert_eq!(d.flows.store.load(&d.project, "nocne-bledy").unwrap().hash(), out["hash"].as_str().unwrap());
        assert_eq!(d.flows.store.author(&d.project, "nocne-bledy").as_deref(), Some("claude-1"));
        assert_eq!(d.host.count("card nocne-bledy claude-1"), 1);
        assert!(d.flows.runs().is_empty());
        // Some agents send the definition as text.
        let text = use_tool(&d, "claude-1", DRAFT, json!({ "definition": sample().to_string() })).unwrap();
        assert_eq!(text["hash"], out["hash"]);
        assert_eq!(text["warnings"], out["warnings"]);
    }

    #[test]
    fn a_draft_says_every_mistake_at_once() {
        let d = Desk::new();
        let mut def = sample();
        def["roles"][0]["agent"] = json!("cursor");
        def["links"][0]["to"] = json!("nikt");
        let errors = use_tool(&d, "claude-1", DRAFT, json!({ "definition": def })).unwrap_err();
        assert!(errors.contains("„cursor”") && errors.contains("nikt") && errors.lines().count() >= 2, "{errors}");
        assert_eq!(d.host.count("card"), 0);
        for (args, says) in [
            (json!({ "definition": sample(), "project": "/inny" }), "„project”"),
            (json!({}), "definition"),
            (json!({ "definition": "{" }), "definition"),
        ] {
            let e = use_tool(&d, "claude-1", DRAFT, args).unwrap_err();
            assert!(e.contains(says), "{e}");
        }
    }

    #[test]
    fn taking_over_somebody_elses_workflow_is_said_aloud() {
        let d = Desk::new();
        let first = use_tool(&d, "claude-1", DRAFT, json!({ "definition": sample() })).unwrap();
        assert_eq!(first["warnings"], json!([]));
        let out = use_tool(&d, "codex-2", DRAFT, json!({ "definition": sample() })).unwrap();
        assert!(out["warnings"].to_string().contains("innej sesji"), "{out}");
        // From now on it is this session's own.
        let out = use_tool(&d, "codex-2", DRAFT, json!({ "definition": sample() })).unwrap();
        assert_eq!(out["warnings"], json!([]));
    }

    /// A session of the run works in a code copy; its workflow lives in the project.
    #[test]
    fn a_draft_from_a_session_of_the_run_changes_the_workflow_of_the_project() {
        let (d, slug) = running(sample());
        let copy = d.dir.path().join("kopia");
        std::fs::create_dir(&copy).unwrap();
        let mut def = sample();
        def["goal"] = json!("Inny cel");
        let out = call(&d.flows, &slug, &copy, DRAFT, &json!({ "definition": def })).unwrap();
        assert_eq!(out["project"], json!(d.project));
        assert!(!copy.join(".desk").exists());
        assert!(out["next"].as_str().unwrap().contains("teraz działa"), "{out}");
        assert_eq!(d.flows.runs()[0].def.goal, "", "the run itself changes only after the owner's click");
    }

    #[test]
    fn the_guide_names_the_workflows_already_there() {
        let d = Desk::new();
        use_tool(&d, "claude-1", DRAFT, json!({ "definition": sample() })).unwrap();
        let out = use_tool(&d, "codex-2", GUIDE, json!({})).unwrap();
        let text = out.as_str().unwrap();
        assert!(text.contains("## Format"));
        assert!(text.ends_with("- `nocne-bledy`: Nocne błędy (.desk/workflows/nocne-bledy.json)\n"), "{text}");
        assert!(!use_tool(&Desk::new(), "codex-2", GUIDE, json!({})).unwrap().as_str().unwrap().contains(".desk/workflows/"));
    }

    fn with_accounts() -> Desk {
        let d = Desk::new();
        let account = |agent: &str, id: &str, name: &str, is_default| AccountName { agent: agent.into(), id: id.into(), name: name.into(), is_default };
        *d.host.accounts.lock().unwrap() = vec![
            account("claude", "claude-default", "Główne", true),
            account("claude", "firma2", "Firma", false),
            account("claude", "k3", "ktos@example.com", false),
            account("codex", "codex-default", "Codex", true),
        ];
        d
    }

    #[test]
    fn an_unknown_account_is_named_at_once() {
        let d = with_accounts();
        let mut def = sample();
        def["roles"][0]["relay"] = json!([{ "account": "Firma" }, { "agent": "codex", "account": "firma2" }]);
        let e = use_tool(&d, "claude-1", DRAFT, json!({ "definition": def })).unwrap_err();
        assert_eq!(e, "Sesja „Szuka”: agent „claude” nie ma w Desku konta „Firma”. Są: claude-default, firma2, k3.\nSesja „Szuka”: agent „codex” nie ma w Desku konta „firma2”. Są: codex-default.");
        assert_eq!(d.host.count("card"), 0);
        def["roles"][0]["relay"] = json!([{ "account": "firma2" }, { "agent": "codex" }]);
        use_tool(&d, "claude-1", DRAFT, json!({ "definition": def })).unwrap();
    }

    #[test]
    fn the_default_account_named_twice_is_refused() {
        let d = with_accounts();
        let mut def = sample();
        def["roles"][0]["relay"] = json!([{ "account": "claude-default" }]);
        let e = use_tool(&d, "claude-1", DRAFT, json!({ "definition": def })).unwrap_err();
        assert_eq!(e, "Sesja „Szuka”: to samo konto jest w kolejce dwa razy.");
    }

    /// The owner calls an account by its name; an address is nobody's business.
    #[test]
    fn the_guide_names_the_accounts() {
        let out = use_tool(&with_accounts(), "codex-2", GUIDE, json!({})).unwrap();
        let text = out.as_str().unwrap();
        assert!(text.contains("\n## Konta w tym Desku\n- claude: `claude-default` (Główne, domyślne), `firma2` (Firma), `k3`\n- codex: `codex-default` (Codex, domyślne)\n"), "{text}");
        assert!(!text.contains('@'));
    }

    #[test]
    fn a_report_says_where_the_work_goes_now() {
        let (d, slug) = running(sample());
        let out = use_tool(&d, &slug, REPORT, json!({ "result": "ok", "summary": "Lista", "items": [{ "title": "Zły VAT" }, "Brak rabatu"] })).unwrap();
        assert_eq!(out["next"], "Przekazane do „Naprawia”. Zakończ turę.");
        d.host.turn(&slug, TurnState::Idle);
        d.ticks(3);
        let run = &d.flows.runs()[0];
        assert_eq!(run.items.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(), ["Zły VAT", "Brak rabatu"]);
        let fixes = run.roles["naprawia"].slug.clone().unwrap();
        let out = use_tool(&d, &fixes, REPORT, json!({ "question": "Który VAT jest właściwy?" })).unwrap();
        assert!(out["next"].as_str().unwrap().starts_with("Pytanie zapisane."), "{out}");
    }

    #[test]
    fn an_unknown_result_lists_the_allowed_ones() {
        let mut def = sample();
        def["links"][0]["on"] = json!("ok");
        def["links"].as_array_mut().unwrap().push(json!({ "from": "szuka", "to": "szuka", "on": "nie przeszło" }));
        let (d, slug) = running(def);
        let e = use_tool(&d, &slug, REPORT, json!({ "result": "done", "summary": "x" })).unwrap_err();
        assert_eq!(e, "Wynik „done” nie pasuje. Dozwolone: ok, nie-przeszlo.");
        let e = use_tool(&d, &slug, REPORT, json!({ "result": "ok", "summary": "x", "extra": 1 })).unwrap_err();
        assert!(e.contains("„extra”"), "{e}");
        let e = use_tool(&d, "obca", REPORT, json!({ "result": "ok", "summary": "x" })).unwrap_err();
        assert!(e.contains("nie ma teraz sprawy"), "{e}");
    }

    /// Antigravity has no Desk tools, so its session writes the result down.
    #[test]
    fn a_result_written_in_the_answer_counts_like_the_tool() {
        let mut def = sample();
        def["roles"][0]["agent"] = json!("gemini");
        let (d, slug) = running(def);
        d.host.says(&slug, "Znalazłem jeden błąd.\n```workflow_report\n{\"result\": \"ok\", \"summary\": \"Lista\", \"items\": [{\"title\": \"Zły VAT\"}]}\n```");
        d.ticks(3);
        let run = &d.flows.runs()[0];
        assert_eq!(run.items.len(), 1);
        assert!(run.bus.iter().any(|m| m.kind == BusKind::Handover && m.text.contains("Lista")), "{:?}", run.bus);
        assert!(run.roles["naprawia"].slug.is_some());
        // Without a result it is asked for one, the same as everybody.
        let (d, slug) = running({
            let mut def = sample();
            def["roles"][0]["agent"] = json!("gemini");
            def
        });
        d.host.says(&slug, "Znalazłem jeden błąd.");
        d.ticks(20);
        assert!(d.host.sent.lock().unwrap().iter().filter(|(s, t)| *s == slug && t.contains("workflow_report")).count() >= 2);
        // The others have the tool; what they write is only talk.
        let (d, slug) = running(sample());
        d.host.says(&slug, "```workflow_report\n{\"result\": \"ok\", \"summary\": \"Lista\", \"items\": [\"Zły VAT\"]}\n```");
        d.ticks(3);
        assert!(d.flows.runs()[0].items.is_empty());
    }

    #[test]
    fn a_description_for_the_next_session_goes_the_same_way_as_a_result() {
        let mut def = sample();
        def["roles"][0]["relay"] = json!([{ "agent": "gemini" }]);
        let (d, first) = running(def);
        let id = d.flows.runs()[0].id.clone();
        let used = |claude: f64, gemini: f64| {
            let limit = |used| Limit { used, resets_ms: i64::MAX };
            d.flows.event(&id, Event::Limits([("claude/".into(), limit(claude)), ("gemini/".into(), limit(gemini))].into())).unwrap();
        };
        let last = || d.host.sent.lock().unwrap().last().cloned().unwrap();
        let e = use_tool(&d, &first, REPORT, json!({ "handoff": "x" })).unwrap_err();
        assert!(e.starts_with("Nikt teraz nie przejmuje tej sprawy."), "{e}");

        used(95.0, 5.0);
        d.host.turn(&first, TurnState::Idle);
        d.ticks(8);
        assert!(last().0 == first && last().1.contains("handoff"), "{:?}", last());
        let out = use_tool(&d, &first, REPORT, json!({ "handoff": "Koszyk sprawdzony, został VAT." })).unwrap();
        assert_eq!(out["next"], "Opis przyjęty. Zakończ turę, sprawę dokończy następna sesja.");
        d.host.turn(&first, TurnState::Idle);
        d.ticks(4);
        let (second, prompt) = last();
        assert!(second != first && prompt.contains("Koszyk sprawdzony, został VAT.") && prompt.contains("```workflow_report"), "{prompt}");

        // The next one has no Desk tools: it writes its description down.
        used(5.0, 95.0);
        d.host.says(&second, "Nic więcej.");
        d.ticks(8);
        assert!(last().0 == second && last().1.contains("handoff"), "{:?}", last());
        d.host.says(&second, "```workflow_report\n{\"handoff\": \"Został sam VAT.\"}\n```");
        d.ticks(4);
        assert!(last().0 == first && last().1.contains("Został sam VAT."), "{:?}", last());
    }

    #[test]
    fn only_the_last_finished_block_of_an_answer_is_a_result() {
        let block = |s: &str| format!("```workflow_report\n{{\"result\": \"ok\", \"summary\": \"{s}\"}}\n```\n");
        let summary = |text: &str| match written(text) {
            Some(Handed::Result(r)) => Some(r.summary),
            _ => None,
        };
        assert_eq!(summary(&format!("Tak będzie wyglądać: {}\nA teraz: {}", block("wzór"), block("prawda"))).as_deref(), Some("prawda"));
        // A code block inside the summary does not end it.
        assert_eq!(summary("```workflow_report\n{\"result\":\"ok\",\"summary\":\"użyj ```rust\\nfn a(){}``` tu\"}\n```").as_deref(), Some("użyj ```rust\nfn a(){}``` tu"));
        // Models break lines inside a text, which strict JSON does not allow.
        assert_eq!(summary("```workflow_report\n{\"result\": \"ok\", \"summary\": \"raz\n\\\"dwa\\\"\n\ttrzy\"}\n```\nKoniec.").as_deref(), Some("raz\n\"dwa\"\n\ttrzy"));
        for none in ["Gotowe.", "```workflow_report\n{\"result\": \"ok\"", "```workflow_report\nok\n```", "```json\n{\"result\": \"ok\", \"summary\": \"x\"}\n```"] {
            assert_eq!(summary(none), None, "{none}");
        }
    }

    #[test]
    fn every_tool_is_described_with_a_closed_schema() {
        let all = definitions();
        assert_eq!(all.iter().map(|t| t["name"].as_str().unwrap()).collect::<Vec<_>>(), [GUIDE, DRAFT, REPORT]);
        assert!(all.iter().all(|t| t["inputSchema"]["additionalProperties"] == json!(false)));
    }
}
