//! Standalone desktop remote endpoint for testing the phone app without the
//! Desk app: serves the real `remote::Core` over iroh (ALPN `desk/1`) with a
//! fake session bridge, on loopback only (no relay, no discovery).
//!
//!     cargo run --example remote_endpoint
//!
//! Prints a pairing code (`desk://pair/...`, same format as the QR code, plus an
//! optional `addrs` list the phone uses to dial loopback). Open it in the
//! simulator with `xcrun simctl openurl booted '<code>'`. Stop it by killing the process.

use base64::Engine;
use desk_lib::accounts::AccountUsage;
use desk_lib::automations::{Bot, BotSpec};
use desk_lib::discovery::Project;
use desk_lib::evening::Act;
use desk_lib::mcp::{BotPatch, McpEngine, McpHost, NO_SUCH_APPROVAL, OpenSessionRequest, WorkflowSummary};
use desk_lib::owner_events::What;
use desk_lib::phone::Action;
use desk_lib::remote::{
    Bridge, Core, DeviceStore, PendingCall, PendingCalls, PermissionRequest, Remote, RemoteSession,
    StartedCall, now,
};
use desk_lib::review::PrCheck;
use iroh::endpoint::presets;
use iroh::{Endpoint, RelayMode, SecretKey};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/// A made-up report of a bot, with the header that Desk writes before the answer.
const DEMO_REPORT: &str = "claude / opus / high: auto\nTokeny: 61400\nSklep działa, ale płatności wymagają reakcji dziś.\n\n## Pilne\n- **Płatność kartą odrzuca klientów.** Od rana 14 nieudanych prób u jednego operatora. Zrób: włącz zapasową bramkę. `shop gateway use backup` [Panel płatności](https://example.com/payments)\n- **Certyfikat strony wygasa za 2 dni.** Odnowienie automatyczne nie zadziałało. Zrób: odnów go ręcznie.\n\n## Ważne\n- **Kolejka maili rośnie.** 120 wiadomości czeka od godziny.\n\n## Do wiadomości\n- Kopia zapasowa z nocy przeszła.\n\n## Liczby z dnia\n| Wskaźnik | Dziś | Wczoraj |\n|---|---|---|\n| Zamówienia | 41 | 58 |\n| Nieudane płatności | 14 | 1 |\n\n## Źródła\nLogi bramki i [panel płatności](https://example.com/payments/logs).";

/// The real MCP server of Desk with nothing behind it but one empty project: `add_plan_item` waits
/// for the phone. Its address and the token of a pretend agent are printed at the start.
struct DemoHost(String);

const NO: &str = "not in the demo";

impl McpHost for DemoHost {
    fn list_projects(&self) -> Vec<Project> {
        vec![Project { path: self.0.clone(), name: "demo".into(), last_active_ms: 0, is_git: false, worktree_of: None, claude_sessions: 0 }]
    }
    fn is_known_project(&self, path: &str) -> bool { path == self.0 }
    fn list_sessions(&self) -> Vec<RemoteSession> { vec![] }
    fn list_bots(&self) -> Vec<Bot> { vec![] }
    fn list_workflows(&self) -> Vec<WorkflowSummary> { vec![] }
    fn account_limits(&self, _: &[String]) -> Vec<AccountUsage> { vec![] }
    fn ci_status(&self, _: &str, _: Option<u64>) -> Result<Vec<PrCheck>, String> { Err(NO.into()) }
    fn is_locked(&self) -> bool { false }
    fn is_agent_installed(&self, _: &str) -> bool { false }
    fn create_bot(&self, _: BotSpec) -> Result<Bot, String> { Err(NO.into()) }
    fn update_bot(&self, _: &str, _: BotPatch) -> Result<Bot, String> { Err(NO.into()) }
    fn run_workflow(&self, _: &str) -> Result<(), String> { Err(NO.into()) }
    fn open_session(&self, _: OpenSessionRequest) -> Result<String, String> { Err(NO.into()) }
    fn create_worktree(&self, _: &str, _: &str, _: &str) -> Result<PathBuf, String> { Err(NO.into()) }
    fn notify_owner(&self, _: &str, _: &str, _: &str, _: &str) -> Result<(), String> { Err(NO.into()) }
}

/// A fake agent for voice calls: answers every sentence with an echo. A sentence
/// containing "wolno" makes the first wait time out, like a long agent turn, and the
/// phone's follow-up wait (empty text) collects the answer.
#[derive(Default)]
struct DemoBridge {
    rings: PendingCalls,
    next: AtomicU32,
    late: Mutex<Option<String>>,
    said: Mutex<Vec<String>>,
    mcp: OnceLock<Arc<McpEngine>>,
    /// What the phone changed in the first session and in the mockups. `changes` counts it all.
    permission: Mutex<Option<serde_json::Value>>,
    /// The Claude account that the phone chose; none: the first one of `Usage`.
    account: Mutex<Option<String>>,
    queue: Mutex<Option<Vec<serde_json::Value>>>,
    decided: Mutex<std::collections::HashMap<String, (serde_json::Value, String)>>,
    changes: AtomicU32,
    /// The hour until which it is silent, and whether it works with the lid closed.
    evening: Mutex<(Option<u32>, bool)>,
    /// When the work that never ends began, Unix ms.
    began: u64,
}

/// DEMO_EMPTY=1: a computer where nothing has been done yet.
fn empty() -> bool { std::env::var_os("DEMO_EMPTY").is_some() }

const COLORS: [(&str, &str); 3] = [("desk_2.0", "#e0a458"), ("shop-api", "#7fb685"), ("docs", "#6fa8dc")];

fn demo_project(name: &str) -> serde_json::Value {
    let color = COLORS.iter().find(|(n, _)| *n == name).map_or("#999999", |(_, c)| c);
    serde_json::json!({ "path": format!("/Users/dev/projects/{name}"), "name": name, "color": color, "group": null })
}

/// A page wider than a phone, with a script and with what must not work there: an address outside and a way out.
fn demo_page(title: &str, version: u32) -> String {
    format!(
        "<!doctype html><meta charset=\"utf-8\"><title>{title}</title><style>body{{margin:0;font:18px sans-serif;background:#f4f1ea;color:#222;min-width:1200px}}\
         header{{display:flex;justify-content:space-between;padding:28px 48px;background:#22303c;color:#fff}}main{{display:grid;grid-template-columns:2fr 1fr;gap:32px;padding:48px}}\
         section{{background:#fff;border-radius:16px;padding:28px}}button{{font:inherit;padding:14px 28px;border:0;border-radius:10px;background:#b5522b;color:#fff}}</style>\
         <header><b>Sklep</b><span>Koszyk (2)</span></header><main><section><h1>{title}</h1><p>Wersja {version}. Zażółć gęślą jaźń.</p><ul id=\"l\"></ul></section>\
         <section><h2>Razem</h2><p>1 249,00 zł</p><button>Do kasy</button></section></main>\
         <script>for (const x of ['Krzesło dębowe', 'Stolik kawowy']) l.innerHTML += '<li>' + x + '</li>';\
         const tell = (t) => l.insertAdjacentHTML('beforeend', '<li>' + t + '</li>');\
         fetch('https://example.com').then(() => tell('NETWORK OPEN'), () => tell('network closed')); try {{ top.location = 'https://example.com' }} catch {{}}\
         tell('calls: ' + typeof RTCPeerConnection); addEventListener('message', (e) => tell('calls in a frame: ' + e.data));\
         const f = document.createElement('iframe'); f.srcdoc = '<script>parent.postMessage(typeof RTCPeerConnection, \"*\")<\\/script>'; f.hidden = true; document.body.append(f);</script>"
    )
}

impl DemoBridge {
    fn approvals(&self) -> Vec<PermissionRequest> {
        self.mcp.get().map(|m| m.pending_as_remote_permissions()).unwrap_or_default()
    }
}

fn demo_queue() -> Vec<serde_json::Value> {
    vec![serde_json::json!({ "id": "q1", "text": "Potem sprawdź to samo na LTE.", "mode": "after" }), serde_json::json!({ "id": "q2", "text": "Dopisz test na słaby zasięg.", "mode": "later" })]
}

fn demo_agents() -> serde_json::Value {
    serde_json::json!([
        { "id": "claude", "name": "Claude Code", "models": [
            { "id": "claude-opus-5-6", "name": "Opus 5.6", "efforts": ["low", "medium", "high"] }, { "id": "claude-sonnet-5-6", "name": "Sonnet 5.6", "efforts": ["low", "high"] },
        ] },
        { "id": "codex", "name": "Codex", "models": [{ "id": "gpt-6.3-astra", "name": "GPT 6.3 Astra", "efforts": ["high", "max"] }] },
    ])
}

fn demo_form(name: &str, prompt: &str) -> serde_json::Value {
    serde_json::json!({
        "name": name, "prompt": prompt, "avatar": "bot-blob-yellow", "agent": "claude", "model": "claude-opus-5-6", "effort": "high", "accountId": "", "permission": "yolo",
        "projectPath": "", "when": { "kind": "schedule", "cron": "0 7 * * *" }, "replies": "phone", "emailTo": "", "fallback": "",
    })
}

impl Bridge for DemoBridge {
    fn call_start(&self, project: Option<&str>, incoming_id: Option<&str>) -> Result<StartedCall, String> {
        let n = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let ring = incoming_id.and_then(|id| self.rings.take(id, now()));
        Ok(StartedCall {
            call_id: format!("demo-call-{n}"),
            project: ring.as_ref().and_then(|r| r.project.clone()).or(project.map(Into::into)),
            greeting: Some(
                ring.map(|r| r.reason)
                    .unwrap_or_else(|| "Cześć, tu agent. W czym mogę pomóc?".to_string()),
            ),
        })
    }
    fn call_say(&self, _call_id: &str, text: &str) -> Result<String, String> {
        if text.trim().is_empty() {
            return self.late.lock().unwrap().take().ok_or_else(|| "no turn is running".to_string());
        }
        let reply = format!("Słyszę: {text}. To jest odpowiedź testowego agenta. Wszystko działa.");
        if text.contains("wolno") {
            *self.late.lock().unwrap() = Some(reply);
            return Err("timeout".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(600));
        Ok(reply)
    }
    fn call_end(&self, call_id: &str) {
        eprintln!("call ended: {call_id}");
    }
    fn pending_calls(&self) -> Vec<PendingCall> {
        self.rings.list(now())
    }
    /// DEMO_IDLE=<file>: nothing works on this computer while the file is there.
    fn idle(&self) -> bool {
        std::env::var_os("DEMO_IDLE").is_some_and(|p| std::path::Path::new(&p).exists())
    }

    fn decline_pending_call(&self, id: &str) -> bool {
        self.rings.take(id, now()).is_some()
    }

    /// DEMO_SCREEN=<jpeg>: the picture of the computer's screen.
    fn phone(&self, _node: &str, action: Action) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let ms = now() * 1000;
        // DEMO_ANSWERS=<folder>: `<kind>.json` there is the answer to that action, for example `swarms.json`.
        if let Some(dir) = std::env::var_os("DEMO_ANSWERS") {
            let kind = serde_json::to_value(&action).ok().and_then(|v| v["kind"].as_str().map(String::from)).unwrap_or_default();
            if let Some(told) = std::fs::read(PathBuf::from(dir).join(format!("{kind}.json"))).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
                return Ok(told);
            }
        }
        Ok(match action {
            Action::Swarms => json!({ "runs": [], "plans": [], "ready": { "stopOne": true, "merge": true, "fix": true, "diff": true, "options": true } }),
            // DEMO_BATTERY=64: it works on its battery, with that much left.
            Action::Computer => {
                let battery = std::env::var("DEMO_BATTERY").ok().and_then(|p| p.parse::<u8>().ok());
                let (hour, lid) = *self.evening.lock().unwrap();
                json!({
                    "name": "Mac Studio", "os": "macos", "locked": false, "battery": { "percent": battery.unwrap_or(82), "charging": battery.is_none() }, "celsius": 54,
                    "awake": true, "seesScreen": true, "controls": true,
                    "network": [{ "mac": "aa:bb:cc:dd:ee:ff", "ip": "192.168.1.5", "broadcast": "192.168.1.255" }],
                    "evening": { "night": hour.map(|hour| json!({ "since": now() - 60, "until": now() + 8 * 3600, "hour": hour })), "lid": lid, "lidAsks": false },
                })
            }
            Action::Evening { act: Act::Start { hour, lid, .. } } => {
                let mut evening = self.evening.lock().unwrap();
                *evening = (Some(hour.unwrap_or(8)), lid.unwrap_or(evening.1));
                json!({})
            }
            Action::Evening { act: Act::End } => {
                self.evening.lock().unwrap().0 = None;
                json!({})
            }
            Action::Overview => {
                let told = [
                    ("Szybsze łączenie telefonu", "Sprawdzam, czemu pierwsze połączenie trwa 3 sekundy.", "desk_2.0", "main", "Opus 5.6 · Wysoki"),
                    ("Testy koszyka", "Chcę uruchomić pnpm test.", "shop-api", "fix/koszyk", "GPT 6.3 Astra · Maks."),
                    ("Opis instalacji", "Gotowe. Dodałem rozdział o iPhonie.", "docs", "main", "Sonnet 5.6 · Niski"),
                    ("Pomiar na LTE", "Mierzę drugą próbę.", "desk_2.0", "main", "Sonnet 5.6 · Niski"),
                ];
                let rows: Vec<_> = self.sessions().iter().zip(told).enumerate().map(|(i, (s, (title, said, project, branch, uses)))| {
                    let mut row = serde_json::to_value(s).unwrap();
                    row["title"] = json!(title);
                    row["said"] = json!(said);
                    row["lastActiveTs"] = json!(now() - 60 * (1 + 40 * i as u64));
                    row["project"] = demo_project(project);
                    row["branch"] = json!(branch);
                    row["uses"] = json!(uses);
                    if i == 0 { row["manager"] = json!(true); }
                    if i == 3 { row["parent"] = json!("desk-iroh-1"); }
                    row
                }).collect();
                let places: Vec<_> = if empty() { vec![] } else {
                    [("desk_2.0", vec!["main"]), ("shop-api", vec!["main", "fix/koszyk"]), ("docs", vec!["main"])].into_iter().map(|(name, branches)| {
                        let mut place = demo_project(name);
                        place["branches"] = json!(branches.iter().map(|b| json!({ "name": b, "main": *b == "main" })).collect::<Vec<_>>());
                        place
                    }).collect()
                };
                json!({ "sessions": rows, "owner": "Ala", "places": places, "permission": "yolo", "accounts": true })
            }
            Action::SetPermission { permission, .. } => {
                *self.permission.lock().unwrap() = Some(json!(permission));
                self.changes.fetch_add(1, Ordering::SeqCst);
                json!({})
            }
            Action::Queue { id, mode, .. } => {
                let mut queue = self.queue.lock().unwrap();
                let queue = queue.get_or_insert_with(demo_queue);
                let at = queue.iter().position(|m| m["id"] == json!(id)).ok_or("Agent dostał już tę wiadomość.")?;
                self.changes.fetch_add(1, Ordering::SeqCst);
                if json!(mode) == json!("remove") { return Ok(json!({ "text": queue.remove(at)["text"] })); }
                queue[at]["mode"] = json!(mode);
                json!({})
            }
            Action::Mockups => {
                let decided = self.decided.lock().unwrap();
                let rows: Vec<_> = [("koszyk", "Koszyk na telefonie", "shop-api", 2, json!(null)), ("start", "Ekran Start", "desk_2.0", 1, json!("accepted")), ("kontakt", "Formularz kontaktu", "docs", 1, json!("changes"))]
                    .into_iter().take(if empty() { 0 } else { 3 }).enumerate().map(|(i, (id, title, project, versions, verdict))| {
                        let (verdict, note) = decided.get(id).cloned().unwrap_or((verdict, if id == "kontakt" { "Większe pola".into() } else { String::new() }));
                        json!({
                            "id": id, "title": title, "project": project, "agent": "claude", "slug": (i == 0).then_some("desk-iroh-1"), "at": ms - 3_600_000 * (i as u64 + 1),
                            "versions": (1..=versions).map(|n| json!({ "n": n, "at": ms - 3_600_000 * (i as u64 + 1) - 600_000 * (versions - n) })).collect::<Vec<_>>(), "verdict": verdict, "note": note,
                        })
                    }).collect();
                json!({ "mockups": rows })
            }
            Action::Mockup { id, version, .. } => {
                let page = demo_page(match id.as_str() { "koszyk" => "Koszyk", "start" => "Start", _ => "Kontakt" }, version);
                json!({ "size": page.len(), "data": page, "next": null })
            }
            Action::DecideMockup { id, verdict, note, .. } => {
                self.decided.lock().unwrap().insert(id, (json!(verdict), note));
                json!({})
            }
            // Chats of the window: a bot that asks a question, the team, and one that asks for a permission.
            Action::Chat { slug, .. } if slug.contains(':') => {
                let turn = |by: &str, user: &str, text: &str| json!({
                    "by": by, "user": user, "started": ms - 90_000, "ended": ms - 60_000, "files": [], "blocks": [{ "kind": "text", "text": text }],
                });
                let mut turns = match slug.as_str() {
                    "team:" => vec![turn("Poranny raport", "@Poranny raport co nowego?", "3 nowe zamówienia, 1 zwrot."), turn("Pilnuje testów", "", "Testy przechodzą od rana.")],
                    "talk:2" => vec![],
                    _ => vec![turn("", "Co dziś na obiad?", "Proponuję **zupę dyniową**. Potrzebujesz dyni, cebuli i imbiru.")],
                };
                let said = self.said.lock().unwrap();
                turns.extend(said.iter().map(|text| turn("", text, &format!("Odpowiadam na: {text}"))));
                let pending = match slug.as_str() {
                    "bot:2" => json!({ "id": "q", "title": "Pilnuje testów pyta", "text": "", "cut": false, "questions": [
                        { "question": "Które testy uruchomić?", "header": "Testy", "options": ["Wszystkie", "Tylko koszyk"], "details": ["Pełna próba, około 4 minut.", "Szybciej, bez płatności."], "multi": false },
                    ] }),
                    "talk:3" => json!({ "id": "p", "title": "Claude chce uruchomić polecenie", "text": "ls ~/Dokumenty", "cut": false, "questions": [], "always": "Zawsze zezwalaj na: ls ~/Dokumenty" }),
                    _ => json!(null),
                };
                json!({
                    "rev": format!("{slug}{}", said.len()), "state": if pending.is_null() { "idle" } else { "waiting" }, "agent": "claude", "title": null, "found": true, "cut": false,
                    "model": "claude-opus-5-6", "effort": "high", "permission": "yolo", "turns": turns, "window": true, "pending": pending, "queued": [], "error": null,
                })
            }
            Action::Talks { .. } if empty() => json!({ "talks": [] }),
            Action::Bots if empty() => json!({ "bots": [], "dot": null }),
            Action::Usage if empty() => json!({ "accounts": [] }),
            Action::Talks { .. } => json!({ "talks": [
                { "id": "talk:1", "title": "Obiad na dziś", "agent": "claude", "at": ms - 300_000, "state": "idle", "said": "Proponuję zupę dyniową.", "project": "", "canDelete": true },
                { "id": "talk:3", "title": "Porządek w dokumentach", "agent": "codex", "at": ms - 4_000_000, "state": "waiting", "said": "", "project": "docs", "canDelete": false },
            ] }),
            Action::NewTalk { text, .. } => {
                self.said.lock().unwrap().push(text);
                json!({ "id": "talk:2" })
            }
            Action::Models { .. } => json!({ "agent": "claude", "model": "claude-opus-5-6", "effort": "high", "agents": demo_agents() }),
            Action::BotChoices => json!({
                "agents": demo_agents(), "accounts": [{ "id": "praca", "agent": "claude", "name": "Praca" }],
                "projects": [{ "path": "/Users/dev/projects/desk_2.0", "name": "desk_2.0" }, { "path": "/Users/dev/projects/docs", "name": "docs" }],
                "avatars": ["bot-blob-yellow", "bot-blob-blue", "bot-blob-pink"],
                "templates": [{ "id": "t", "note": "Codziennie o 7:00", "form": demo_form("Poranny raport", "Zbierz zamówienia z nocy i opisz je krótko.") }],
            }),
            Action::BotMemory { .. } => json!({ "text": "Raport ma mieć najwyżej 5 zdań." }),
            Action::SaveBot { bot, .. } => json!({ "id": "1", "form": bot }),
            Action::Chat { slug, after, have, .. } => {
                let said = self.said.lock().unwrap();
                let state = self.sessions().into_iter().find(|s| s.slug == slug).and_then(|s| s.state);
                let rev = format!("{}.{}.{state:?}", said.len(), self.changes.load(Ordering::SeqCst));
                if after.as_deref() == Some(&rev) {
                    return Ok(json!({ "rev": rev, "same": true, "state": state }));
                }
                let mut turns = vec![json!({
                    "user": "Popraw pierwsze połączenie z telefonem. Trwa za długo.", "started": self.began - 400_000, "ended": self.began - 266_000,
                    "blocks": [
                        { "kind": "text", "text": "Zaczynam od **pomiaru**. Potem sprawdzę `remote.rs`." },
                        { "kind": "step", "name": "Read", "detail": "src/remote.rs" }, { "kind": "step", "name": "Read", "detail": "src/stary.rs", "state": "failed" },
                        { "kind": "step", "name": "Bash", "detail": "cargo test --lib remote", "command": true, "state": "done", "ms": 8400, "id": "c1" },
                        { "kind": "text", "text": "Tak wygląda pomiar:\n\n![Pomiar przed i po](/Users/dev/projects/desk_2.0/pomiar.png)\n\n![Stary zrzut](stary.png)\n\n## Przyczyna\n\nTelefon czekał na przekaźnik, zanim spróbował sieci lokalnej.\n\n- pierwsze połączenie: 3,1 s\n- po zmianie: 0,4 s\n\n```rust\nlet limit = Duration::from_millis(400);\n```\n\n| próba | przed | po |\n|---|---|---|\n| Wi-Fi | 3,1 s | 0,4 s |\n| LTE | 3,4 s | 1,2 s |" },
                    ],
                    "files": [{ "path": "/Users/dev/projects/desk_2.0/src/remote.rs", "added": 2, "removed": 1, "lines": [
                        " fn connect(&self) -> Result<Link> {", "-    let limit = Duration::from_secs(3);", "+    let limit = Duration::from_millis(400);", " ", "     self.local().or_else(|_| self.relay())", "+    // Najpierw sieć lokalna, potem przekaźnik.",
                    ], "parts": [{ "from": 0, "old": 118, "new": 118 }, { "from": 4, "old": 140, "new": 140 }] }],
                })];
                turns.extend(said.iter().map(|text| json!({
                    "user": text, "started": ms, "ended": ms, "files": [], "blocks": [{ "kind": "text", "text": format!("Robię: {text}") }],
                })));
                if slug == "desk-iroh-1" && state.as_deref() == Some("working") {
                    turns.push(json!({
                        "user": "Zmierz to jeszcze raz.", "started": self.began, "ended": 0, "files": [],
                        "plan": [
                            { "text": "Znaleźć pomiar czasu", "status": "done" }, { "text": "Poprawić stary test", "status": "done" },
                            { "text": "Zmierzyć w sieci lokalnej", "status": "running" }, { "text": "Zmierzyć przez LTE", "status": "pending" },
                        ],
                        "helpers": [{ "id": "h1", "name": "Explore", "task": "Szuka innych limitów czasu", "status": "running" }, { "id": "h2", "name": "Explore", "task": "Znalazł stare testy", "status": "done" }],
                        "blocks": [
                            { "kind": "step", "name": "Read", "detail": "src/remote.rs" }, { "kind": "step", "name": "Grep", "detail": "Duration::from" },
                            { "kind": "step", "name": "Bash", "detail": "cargo test --lib remote", "command": true, "state": "failed", "ms": 8400, "id": "c2" },
                            { "kind": "text", "text": "Jeden test zakładał stary czas. Poprawiam go i mierzę od nowa." },
                            { "kind": "step", "name": "Bash", "detail": "cargo test --lib remote", "command": true, "state": "running" },
                        ],
                    }));
                }
                let mut chat = json!({
                    "rev": rev, "state": state, "agent": "claude", "title": null, "found": true, "cut": false,
                    "model": "claude-opus-5-6", "effort": "high", "permission": "auto", "turns": turns, "can": ["picture"],
                });
                // The first session is a chat of the window; the others work in a terminal.
                if slug == "desk-iroh-1" {
                    chat["window"] = json!(true);
                    chat["pending"] = json!(null);
                    // DEMO_ERROR=<file>: what went wrong with the last answer, for example a used up limit.
                    chat["error"] = json!(std::env::var("DEMO_ERROR").ok().and_then(|p| std::fs::read_to_string(p).ok()));
                    chat["context"] = json!(19);
                    chat["permission"] = self.permission.lock().unwrap().clone().unwrap_or(json!("yolo"));
                    chat["queue"] = json!(self.queue.lock().unwrap().get_or_insert_with(demo_queue));
                }
                desk_lib::phone::only_new(&mut chat, have.as_ref());
                chat
            }
            Action::Step { id, .. } => {
                std::thread::sleep(std::time::Duration::from_millis(500));
                let tests: String = (1..=60).map(|n| format!("test remote::tests::proba_numer_{n} ... ok\n")).collect();
                let end = if id == "c2" { "test remote::tests::stary_limit ... FAILED\n\nassertion failed: limit == Duration::from_secs(3)\n\ntest result: FAILED. 60 passed; 1 failed" } else { "\ntest result: ok. 60 passed; 0 failed" };
                json!({ "text": format!("   Compiling desk v2.0.11\n    Finished `test` profile in 6.12s\n{tests}{end}"), "cut": id == "c2" })
            }
            // DEMO_PICTURE=<file>: the picture in the first answer. The other one there is not in the folders of the phone.
            Action::Picture { path, width, offset, .. } => {
                let file = std::env::var_os("DEMO_PICTURE").filter(|_| path.ends_with("pomiar.png")).ok_or_else(desk_lib::phone::picture::missing)?;
                desk_lib::phone::picture::piece(std::path::Path::new(&file), width, offset)?
            }
            // An agent that works gets it later, like in the window.
            Action::Say { slug, text, .. } if slug == "desk-iroh-1" && self.sessions().first().is_some_and(|s| s.state.as_deref() == Some("working")) => {
                let n = self.changes.fetch_add(1, Ordering::SeqCst);
                self.queue.lock().unwrap().get_or_insert_with(demo_queue).push(json!({ "id": format!("s{n}"), "text": text, "mode": "during" }));
                json!({})
            }
            Action::Say { text, .. } => {
                self.said.lock().unwrap().push(text);
                json!({})
            }
            Action::Choices => json!({
                "projects": [{ "path": "/Users/dev/projects/desk_2.0", "name": "desk_2.0", "git": true, "active": true, "account": "work" }, { "path": "/Users/dev/projects/shop-api", "name": "shop-api", "git": true, "active": false, "account": "study" }],
                "agents": [{ "id": "claude", "name": "Claude Code" }, { "id": "codex", "name": "Codex" }, { "id": "shell", "name": "Terminal" }],
            }),
            Action::NewSession { .. } => json!({ "slug": "desk-iroh-1" }),
            Action::Bots => json!({ "bots": [
                { "id": "1", "name": "Poranny raport", "avatar": "bot-blob-yellow", "agent": "claude", "schedule": "Codziennie o 7:00", "paused": false, "state": "idle",
                  "routines": ["Codziennie o 7:00"], "form": demo_form("Poranny raport", "Zbierz zamówienia z nocy i opisz je krótko."), "last": { "status": "ok", "started": ms - 7_300_000, "ended": ms - 7_200_000, "summary": DEMO_REPORT, "state": "urgent", "title": "2 sprawy pilne", "lead": "Sklep działa, ale płatności wymagają reakcji dziś." } },
                { "id": "2", "name": "Pilnuje testów", "avatar": "bot-blob-blue", "agent": "codex", "schedule": "Ręcznie", "paused": false, "state": "waiting",
                  "routines": [], "form": demo_form("Pilnuje testów", "Uruchamiaj testy."), "last": null },
            ], "dot": { "id": "dot-1", "name": "Dot", "connected": true } }),
            Action::BotRun { .. } => json!({ "run": {
                "id": "demo-run", "status": "ok", "trigger": "Harmonogram", "started": ms - 60_000, "ended": ms - 30_000, "summary": DEMO_REPORT, "title": "2 sprawy pilne", "notes": [],
            } }),
            Action::Usage => {
                let used = |five: f64, week: f64| json!([{ "label": "5h", "usedPercent": five, "resetsAt": now() + 6000 }, { "label": "7d", "usedPercent": week, "resetsAt": now() + 260_000 }]);
                json!({ "accounts": [
                    { "agent": "claude", "account": "work", "name": "Praca", "windows": used(42.0, 81.0) },
                    { "agent": "claude", "account": "spare", "name": "Zapas", "windows": used(100.0, 63.0) },
                    { "agent": "claude", "account": "home", "name": "Domowe", "windows": [], "problem": "signedOut" },
                    { "agent": "claude", "account": "study", "name": "Nauka", "windows": used(0.0, 7.0) },
                ] })
            }
            Action::ChatAccount { slug } => json!({ "id": self.account.lock().unwrap().clone().unwrap_or("work".into()), "restarts": !slug.contains(':') }),
            // The signed-out one does not take a conversation, to show a change that failed.
            Action::SetChatAccount { account, .. } if account == "home" => return Err("To konto jest wylogowane. Zaloguj je na komputerze.".into()),
            Action::SetChatAccount { slug, account } => {
                *self.account.lock().unwrap() = Some(account);
                json!({ "slug": slug })
            }
            Action::Screen { width, .. } => {
                let jpeg = std::env::var("DEMO_SCREEN").ok().and_then(|p| std::fs::read(p).ok()).ok_or("DEMO_SCREEN is not set")?;
                json!({
                    "id": "demo", "jpeg": base64::engine::general_purpose::STANDARD.encode(jpeg), "width": width, "height": width * 10 / 16,
                    "screen": { "w": 1728, "h": 1080 }, "pointer": { "x": 800, "y": 500 },
                })
            }
            Action::Files { path } => json!({
                "path": path, "cut": false, "entries": [{ "name": "src", "folder": true, "size": 0 }, { "name": "README.md", "folder": false, "size": 2048 }],
            }),
            Action::ReadFile { path } => json!({ "path": path, "size": 2048, "text": "# Desk\n\nPlik z komputera.", "cut": false }),
            // DEMO_INBOX=1: a question, stopped work and two finished ones are in the list.
            Action::Inbox { .. } => {
                let row = |id: &str, kind: &str, part: &str, name: &str, text: &str| json!({
                    "id": id, "chat": format!("demo-{id}"), "kind": kind, "name": name, "project": "/x/docs", "agent": "claude", "child": false, "at": now() - 600,
                    "text": text, "command": "", "answers": [], "request": "", "via": "chat", "cut": false, "fresh": true, "done": null, "part": part, "card": false, "muted": false,
                });
                let rows = if std::env::var_os("DEMO_INBOX").is_none() { vec![] } else {
                    vec![
                        row("1", "question", "waiting", "Porządek w dokumentach", "Który układ zostawić?"), row("2", "failed", "waiting", "Testy koszyka", "Skończył się limit konta."),
                        row("3", "finished", "finished", "Opis instalacji", "Opis jest gotowy."), row("4", "finished", "finished", "Poranny raport", "Raport jest gotowy."),
                    ]
                };
                json!({ "locked": false, "rows": rows, "dots": [], "muted": [], "off": [] })
            }
            Action::Clipboard => json!({ "text": "tekst ze schowka komputera" }),
            Action::Upload { name, .. } => json!({ "path": format!("/tmp/{name}") }),
            other => {
                eprintln!("{other:?}");
                json!({})
            }
        })
    }

    fn sessions(&self) -> Vec<RemoteSession> {
        // DEMO_STATE=<file>: the state of the first session, to make an agent finish on demand.
        let first = std::env::var("DEMO_STATE").ok().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or("working".into());
        let s = |slug: &str, path: &str, agent: &str, state: &str| RemoteSession {
            slug: slug.into(),
            path: path.into(),
            agent: agent.into(),
            instance: 0,
            state: Some(state.into()),
            branch: None,
            last_active_ts: None,
        };
        if empty() { return vec![]; }
        vec![
            s("desk-iroh-1", "/Users/dev/projects/desk_2.0", "claude", first.trim()),
            s("shop-api-2", "/Users/dev/projects/shop-api", "codex", "waiting"),
            s("docs-3", "/Users/dev/projects/docs", "claude", "idle"),
            s("desk-lte-4", "/Users/dev/projects/desk_2.0", "claude", "working"),
        ]
    }
    fn read_lines(&self, slug: &str, lines: u32) -> Result<String, String> {
        Ok(format!("[{slug}] last {lines} lines from the real desktop endpoint"))
    }
    fn send_text(&self, _slug: &str, _text: &str) -> Result<(), String> {
        Ok(())
    }
    fn permissions(&self) -> Vec<PermissionRequest> {
        let mut all = self.approvals();
        if empty() { return all; }
        all.push(PermissionRequest {
            id: "shop-api-2".into(),
            slug: "shop-api-2".into(),
            message: Some("Bash\ncommand: pnpm test".into()),
            tool: Some("Bash".into()),
            input: Some("command: pnpm test".into()),
            input_truncated: false,
            ts: now(),
            agent: None,
            expires_at: None,
        });
        all
    }
    fn answer_permission(&self, id: &str, allow: bool) -> Result<(), String> {
        match self.mcp.get() {
            Some(mcp) if id.starts_with("mcp-") => mcp.answer_approval(id, allow, "phone").map_err(|e| if e == NO_SUCH_APPROVAL { "stale".into() } else { e }),
            _ => Ok(()),
        }
    }
}

#[tokio::main]
async fn main() {
    let dir = tempfile::tempdir().expect("temp dir");
    let bridge = Arc::new(DemoBridge { began: now() * 1000 - 130_000, ..Default::default() });
    {
        let project = dir.path().canonicalize().unwrap().join("demo");
        std::fs::create_dir(&project).unwrap();
        let project = project.display().to_string();
        let mcp = McpEngine::new(dir.path().join("mcp"), Arc::new(DemoHost(project.clone())), true, 100);
        let (listener, _) = mcp.bind_loopback().expect("mcp");
        tokio::spawn(mcp.clone().serve(listener));
        // Its name is on no list, like a chat's.
        let agent = mcp.register_tile_session_at_depth("elsewhere", "claude", &project, dir.path(), &[], &[], 0).expect("agent").expect("agent");
        eprintln!("mcp {} {project}", agent.env.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(" ").replace("Bearer ", ""));
        let _ = bridge.mcp.set(mcp);
    }
    // DEMO_RING_AFTER_SECS=N: the "desktop" rings the phone after N seconds.
    if let Some(secs) = std::env::var("DEMO_RING_AFTER_SECS").ok().and_then(|v| v.parse::<u64>().ok()) {
        let b = bridge.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(secs));
            b.rings.push(PendingCall {
                id: "demo-ring".into(),
                agent: "claude".into(),
                title: "Claude dzwoni · desk_2.0".into(),
                reason: "Skończyłem refaktor. Chcesz, żebym puścił testy?".into(),
                project: None,
                initial_prompt: None,
                ts: now(),
                bot_openai_consent_needed: None,
                bot_words_need_openai: None,
            });
        });
    }
    let core = Core::new(
        DeviceStore::load(&dir.path().join("devices.json")),
        bridge.clone(),
        Box::new(|d| eprintln!("devices: {}", d.len())),
    );
    // What the app does every 5 s, and "send a test" whenever the file DEMO_TEST appears.
    {
        let core = core.clone();
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                for p in bridge.approvals() {
                    let _ = core.push.tell(&format!("permission:{}:{}", p.id, p.ts), What::Approval, &p.slug, now());
                }
                // DEMO_TELL=<file>: "finished desk-iroh-1", what happened and in which conversation.
                if let Some((what, chat)) = std::env::var("DEMO_TELL").ok().and_then(|p| {
                    let text = std::fs::read_to_string(&p).ok()?;
                    let _ = std::fs::remove_file(&p);
                    let (what, chat) = text.trim().split_once(' ')?;
                    Some((serde_json::from_value::<What>(what.into()).ok()?, chat.to_string()))
                }) {
                    eprintln!("tell: {:?}", core.push.tell(&format!("demo:{}:{what:?}:{chat}", now()), what, &chat, now()));
                }
                if std::env::var("DEMO_TEST").is_ok_and(|p| std::fs::remove_file(p).is_ok()) {
                    let paired: Vec<_> = core.status().into_iter().map(|d| (d.device.node_id.clone(), d.device.paired_at, d.device.rights().into())).collect();
                    struct Nowhere;
                    impl desk_lib::remote_delivery::Sender for Nowhere {
                        fn send(&self, _: &desk_lib::remote_delivery::Outbound) -> Result<(), String> {
                            Err("DEMO".into())
                        }
                        fn apple(&self, _: &desk_lib::apns::Alert) -> Result<bool, desk_lib::apns::AlertError> {
                            Err(desk_lib::apns::AlertError::NoKey)
                        }
                    }
                    eprintln!("test: {:?}", core.push.test(&paired, 0, now(), std::time::Duration::from_secs(10), &Nowhere));
                }
            }
        });
    }
    let endpoint = Endpoint::builder(presets::Minimal)
        .secret_key(SecretKey::generate())
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .unwrap()
        .bind()
        .await
        .expect("bind");
    // DEMO_HOST=10.0.2.2: where the Android emulator sees the loopback of this computer.
    let host = std::env::var("DEMO_HOST").unwrap_or("127.0.0.1".into());
    let addrs: Vec<String> = endpoint.addr().ip_addrs().map(|a| format!("{host}:{}", a.port())).collect();
    let (token, _) = core.issue_token(now());
    let remote = Remote::serve(endpoint, core.clone());
    let codes = core.clone();
    // Reading session output needs per-device terminal access (a desktop setting);
    // grant it to whoever pairs so the phone can show previews.
    tokio::spawn(async move {
        loop {
            for d in core.status() {
                if !d.device.terminal_access {
                    let _ = core.set_terminal_access(&d.device.node_id, true);
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
    });
    let link = |token: String| {
        let mut payload = serde_json::to_value(remote.payload(token, desk_lib::peer::DeviceKind::Phone)).unwrap();
        payload["addrs"] = serde_json::json!(addrs);
        format!("desk://pair/{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap()))
    };
    println!("{}", link(token));
    eprintln!("remote endpoint ready on {addrs:?}");
    // DEMO_CODE=<file>: a new code is written there whenever the file is missing, to pair again with the same computer.
    let Some(file) = std::env::var_os("DEMO_CODE") else { return std::future::pending().await };
    loop {
        if !std::path::Path::new(&file).exists() {
            let _ = std::fs::write(&file, link(codes.issue_token(now()).0));
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
}
