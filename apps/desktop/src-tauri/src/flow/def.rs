//! What a workflow is: sessions, the links between them and when it ends.
use crate::orchestrator::safe_id;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub const VERSION: u32 = 1;
/// Agents that get the Desk tools, so they can hand work over.
pub const AGENTS: &[&str] = &["claude", "codex", "gemini"];
const MAX_BYTES: usize = 128 * 1024;
const MAX_ROLES: usize = 24;
const MAX_LINKS: usize = 200;
const MAX_TASK: usize = 8000;
const DEFAULT_COPY: &str = "wspolna";
/// Branches with set-aside changes: they stand next to the branches of the copies.
pub const ASIDE: &str = "odlozone-";
const DEFAULT_RESULT: &str = "ok";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    pub version: u32,
    pub id: String,
    pub name: String,
    pub goal: String,
    pub start: Vec<String>,
    pub roles: Vec<Role>,
    pub links: Vec<Link>,
    pub end: End,
    pub stuck: Stuck,
    pub main: MainRule,
    /// Sessions that work at the same time.
    pub max_sessions: u8,
    /// Times one case may go back over the same link.
    pub max_tries: u8,
    /// What the agent assumed instead of asking; shown above the diagram.
    pub assumptions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Role {
    pub id: String,
    pub name: String,
    pub agent: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub account: Option<String>,
    pub task: String,
    pub access: Access,
    /// Sessions with the same copy see each other's changes.
    pub copy: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub from: String,
    pub to: String,
    pub on: String,
    pub label: String,
    /// Cases are dealt out between the targets instead of each getting all.
    pub split: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct End {
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub hours: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub rounds: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub empty_rounds: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Access {
    Czyta,
    Zmienia,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Stuck {
    Odloz,
    Zapytaj,
    Zdecyduj,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MainRule {
    CzekaNaWlasciciela,
}

impl Definition {
    /// Fingerprint of what the owner saw on the card.
    pub fn hash(&self) -> String {
        let bytes = serde_json::to_vec(self).unwrap_or_default();
        Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn role(&self, id: &str) -> Option<&Role> {
        self.roles.iter().find(|r| r.id == id)
    }

    /// Results this session may report, in the order of its links. With one way
    /// out or none it may also say "ok", which ends the work there.
    pub fn results(&self, role: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for l in self.links.iter().filter(|l| l.from == role) {
            if !out.contains(&l.on) {
                out.push(l.on.clone());
            }
        }
        if out.len() < 2 && !out.iter().any(|r| r == DEFAULT_RESULT) {
            out.push(DEFAULT_RESULT.into());
        }
        out
    }

    /// Sessions work can reach from `from` (without `from` itself, unless work returns to it).
    fn reach(&self, from: &str) -> BTreeSet<&str> {
        let mut seen = BTreeSet::new();
        let mut open = vec![from];
        while let Some(at) = open.pop() {
            for l in self.links.iter().filter(|l| l.from == at) {
                if seen.insert(l.to.as_str()) {
                    open.push(&l.to);
                }
            }
        }
        seen
    }

    pub fn loops(&self) -> bool {
        self.roles.iter().any(|r| self.reach(&r.id).contains(r.id.as_str()))
    }
}

/// Lower-case ascii words joined with hyphens: ids and result names.
pub fn slug(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'ą' => 'a',
            'ć' => 'c',
            'ę' => 'e',
            'ł' => 'l',
            'ń' => 'n',
            'ó' => 'o',
            'ś' => 's',
            'ź' | 'ż' => 'z',
            c => c,
        };
        if c.is_ascii_alphanumeric() || c == '_' {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= 48 {
            break;
        }
    }
    out.trim_matches(['-', '_']).to_string()
}

/// What the design promises for later stages: say so instead of "unknown field".
fn not_yet(key: &str) -> Option<String> {
    let what = match key {
        "limitSwitch" | "accounts" => tr!("zmieniać konta przy limicie", "switch accounts at a limit"),
        "forEach" => tr!("otwierać osobnej sesji dla każdej pozycji", "open a separate session for every item"),
        "leader" => tr!("dać jednej sesji rozdawania zadań w trakcie", "let one session hand out tasks as it goes"),
        "startAt" | "schedule" => tr!("uruchamiać workflow o godzinie", "start a workflow at a set time"),
        _ => return None,
    };
    Some(tr!(
        format!("Desk nie umie jeszcze {what}. Ułóż workflow bez tego i powiedz o tym właścicielowi."),
        format!("Desk cannot {what} yet. Build the workflow without it and tell the owner.")
    ))
}

/// Reads fields and collects every mistake, so the agent can fix them in one go.
#[derive(Default)]
pub(super) struct Reader {
    errors: Vec<String>,
}

impl Reader {
    fn push(&mut self, e: String) {
        if !self.errors.contains(&e) {
            self.errors.push(e);
        }
    }

    /// Every mistake so far, one in a line.
    pub fn done(&self) -> Result<(), String> {
        if self.errors.is_empty() { Ok(()) } else { Err(self.errors.join("\n")) }
    }

    pub fn keys(&mut self, map: &Map<String, Value>, known: &[&str]) {
        for k in map.keys().filter(|k| !known.contains(&k.as_str())) {
            let e = not_yet(k).unwrap_or_else(|| {
                tr!(
                    format!("Pole „{k}” nie jest znane w tym miejscu. Zobacz workflow_guide."),
                    format!("The field \"{k}\" is not known here. See workflow_guide.")
                )
            });
            self.push(e);
        }
    }

    pub fn text(&mut self, map: &Map<String, Value>, key: &str, max: usize) -> String {
        match map.get(key) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) if s.chars().count() <= max => s.trim().to_string(),
            Some(Value::String(_)) => {
                self.push(tr!(
                    format!("Pole „{key}” jest za długie (najwyżej {max} znaków)."),
                    format!("The field \"{key}\" is too long (at most {max} characters).")
                ));
                String::new()
            }
            Some(_) => {
                self.push(tr!(format!("Pole „{key}” musi być tekstem."), format!("The field \"{key}\" must be text.")));
                String::new()
            }
        }
    }

    fn optional(&mut self, map: &Map<String, Value>, key: &str) -> Option<String> {
        Some(self.text(map, key, 120)).filter(|s| !s.is_empty())
    }

    fn number(&mut self, map: &Map<String, Value>, key: &str, min: u32, max: u32) -> Option<u32> {
        let v = map.get(key).filter(|v| !v.is_null())?;
        let n = v.as_u64().and_then(|n| u32::try_from(n).ok()).filter(|n| (min..=max).contains(n));
        if n.is_none() {
            self.push(tr!(
                format!("Pole „{key}” musi być liczbą od {min} do {max}."),
                format!("The field \"{key}\" must be a number from {min} to {max}.")
            ));
        }
        n
    }

    pub fn list<'a>(&mut self, map: &'a Map<String, Value>, key: &str) -> &'a [Value] {
        match map.get(key) {
            None | Some(Value::Null) => &[],
            Some(Value::Array(a)) => a,
            Some(_) => {
                self.push(tr!(format!("Pole „{key}” musi być listą."), format!("The field \"{key}\" must be a list.")));
                &[]
            }
        }
    }

    pub fn object<'a>(&mut self, v: &'a Value, what: &str) -> Option<&'a Map<String, Value>> {
        let o = v.as_object();
        if o.is_none() {
            self.push(tr!(format!("Każdy wpis w „{what}” musi być obiektem."), format!("Every entry of \"{what}\" must be an object.")));
        }
        o
    }

    fn choice<T: for<'de> Deserialize<'de>>(&mut self, map: &Map<String, Value>, key: &str, all: &[&str], default: T) -> T {
        let Some(v) = map.get(key).filter(|v| !v.is_null()) else { return default };
        serde_json::from_value(v.clone()).unwrap_or_else(|_| {
            let all = all.join(", ");
            self.push(tr!(
                format!("Pole „{key}” może mieć wartość: {all}."),
                format!("The field \"{key}\" can be: {all}.")
            ));
            default
        })
    }

    fn role(&mut self, v: &Value) -> Option<Role> {
        let m = self.object(v, "roles")?;
        self.keys(m, &["id", "name", "agent", "model", "effort", "account", "task", "access", "copy"]);
        let mut name = self.text(m, "name", 60);
        let mut id = self.text(m, "id", 64);
        if id.is_empty() {
            id = slug(&name);
        }
        if name.is_empty() {
            name.clone_from(&id);
        }
        if !safe_id(&id) {
            self.push(tr!(
                format!("Identyfikator sesji „{id}” może mieć tylko litery bez ogonków, cyfry i myślnik."),
                format!("The session id \"{id}\" may only have plain letters, digits and hyphens.")
            ));
        }
        let task = self.text(m, "task", MAX_TASK);
        if task.is_empty() {
            self.push(tr!(
                format!("Sesja „{name}” nie ma opisu zadania (task)."),
                format!("The session \"{name}\" has no task.")
            ));
        }
        let given = self.text(m, "agent", 40).to_lowercase();
        let agent = match given.as_str() {
            // Desk's gemini runs Antigravity where that is installed.
            "antigravity" | "agy" => "gemini".to_string(),
            _ => given,
        };
        let (model, effort) = (self.optional(m, "model"), self.optional(m, "effort"));
        if !AGENTS.contains(&agent.as_str()) {
            self.push(tr!(
                format!("Sesja „{name}”: agent „{agent}” nie może brać udziału. Wybierz claude, codex albo gemini."),
                format!("The session \"{name}\": the agent \"{agent}\" cannot take part. Choose claude, codex or gemini.")
            ));
        } else if let Err(e) = crate::agents::selected_command(&agent, &agent, model.as_deref(), effort.as_deref()) {
            self.push(tr!(format!("Sesja „{name}”: {e}"), format!("The session \"{name}\": {e}")));
        }
        let copy = slug(&self.text(m, "copy", 48));
        if copy.starts_with(ASIDE) {
            self.push(tr!(
                format!("Sesja „{name}”: kopia nie może się nazywać „{copy}”, bo tak Desk nazywa gałęzie z odłożonymi zmianami. Wybierz inną nazwę."),
                format!("The session \"{name}\": a copy cannot be named \"{copy}\", because Desk names the branches with set-aside changes that way. Choose another name.")
            ));
        }
        Some(Role {
            id,
            name,
            agent,
            model,
            effort,
            account: self.optional(m, "account"),
            task,
            access: self.choice(m, "access", &["czyta", "zmienia"], Access::Czyta),
            copy: if copy.is_empty() { DEFAULT_COPY.into() } else { copy },
        })
    }

    fn link(&mut self, v: &Value) -> Option<Link> {
        let m = self.object(v, "links")?;
        self.keys(m, &["from", "to", "on", "label", "split"]);
        let on = slug(&self.text(m, "on", 60));
        let split = match m.get("split") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => {
                self.push(tr!("Pole „split” musi mieć wartość true albo false.", "The field \"split\" must be true or false.").into());
                false
            }
        };
        Some(Link {
            from: self.text(m, "from", 64),
            to: self.text(m, "to", 64),
            on: if on.is_empty() { DEFAULT_RESULT.into() } else { on },
            label: self.text(m, "label", 60),
            split,
        })
    }

    fn end(&mut self, map: &Map<String, Value>) -> End {
        let Some(v) = map.get("end").filter(|v| !v.is_null()) else { return End::default() };
        let Some(m) = self.object(v, "end") else { return End::default() };
        self.keys(m, &["at", "hours", "rounds", "emptyRounds"]);
        let at = self.optional(m, "at");
        if let Some(at) = &at
            && minute_of_day(at).is_none()
        {
            self.push(tr!(
                format!("Godzina końca „{at}” jest nieprawidłowa. Podaj ją jako GG:MM."),
                format!("The end time \"{at}\" is not valid. Write it as HH:MM.")
            ));
        }
        let hours = m.get("hours").filter(|v| !v.is_null()).and_then(|v| {
            let h = v.as_f64().filter(|h| *h > 0.0 && *h <= 72.0);
            if h.is_none() {
                self.push(tr!("Pole „hours” musi być liczbą godzin, najwyżej 72.", "The field \"hours\" must be a number of hours, at most 72.").into());
            }
            h
        });
        End { at, hours, rounds: self.number(m, "rounds", 1, 1000), empty_rounds: self.number(m, "emptyRounds", 1, 100) }
    }
}

/// `"07:30"` as minutes after midnight.
pub fn minute_of_day(text: &str) -> Option<u16> {
    let (h, m) = text.split_once(':')?;
    let digits = |s: &str| (1..=2).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(h) || m.len() != 2 || !digits(m) {
        return None;
    }
    let (h, m): (u16, u16) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

pub fn parse(v: &Value) -> Result<Definition, Vec<String>> {
    let Some(map) = v.as_object() else {
        return Err(vec![tr!("Workflow musi być obiektem JSON.", "A workflow must be a JSON object.").into()]);
    };
    if v.to_string().len() > MAX_BYTES {
        return Err(vec![tr!("Workflow jest za duży (najwyżej 128 KB).", "The workflow is too large (at most 128 KB).").into()]);
    }
    let mut r = Reader::default();
    r.keys(map, &["version", "id", "name", "goal", "start", "roles", "links", "end", "stuck", "main", "maxSessions", "maxTries", "assumptions"]);
    if map.get("version").is_some_and(|v| v.as_u64() != Some(VERSION.into())) {
        r.push(tr!("Ten Desk zna tylko wersję 1 zapisu workflow.", "This Desk only knows version 1 of the workflow format.").into());
    }
    let name = r.text(map, "name", 80);
    if name.is_empty() {
        r.push(tr!("Workflow nie ma nazwy (name).", "The workflow has no name.").into());
    }
    let mut id = r.text(map, "id", 64);
    if id.is_empty() {
        id = slug(&name);
    }
    if !name.is_empty() && !safe_id(&id) {
        r.push(tr!(
            format!("Identyfikator workflow „{id}” może mieć tylko litery bez ogonków, cyfry i myślnik."),
            format!("The workflow id \"{id}\" may only have plain letters, digits and hyphens.")
        ));
    }
    let main = if map.get("main").and_then(Value::as_str) == Some("scal-po-sprawdzeniu") {
        r.push(tr!("Desk nie umie jeszcze sam scalać do main. Zmiany poczekają na właściciela.", "Desk cannot merge into main by itself yet. The changes will wait for the owner.").into());
        MainRule::CzekaNaWlasciciela
    } else {
        r.choice(map, "main", &["czeka-na-wlasciciela"], MainRule::CzekaNaWlasciciela)
    };
    let (roles, links) = (r.list(map, "roles"), r.list(map, "links"));
    if roles.is_empty() {
        r.push(tr!("Workflow nie ma żadnej sesji (roles).", "The workflow has no sessions (roles).").into());
    }
    if roles.len() > MAX_ROLES || links.len() > MAX_LINKS {
        r.push(if roles.len() > MAX_ROLES {
            tr!(format!("Workflow może mieć najwyżej {MAX_ROLES} sesje."), format!("A workflow can have at most {MAX_ROLES} sessions."))
        } else {
            tr!(format!("Workflow może mieć najwyżej {MAX_LINKS} połączeń."), format!("A workflow can have at most {MAX_LINKS} links."))
        });
        return Err(r.errors);
    }
    let roles: Vec<Role> = roles.iter().filter_map(|v| r.role(v)).collect();
    let links: Vec<Link> = links.iter().filter_map(|v| r.link(v)).collect();
    let mut start = Vec::new();
    for v in r.list(map, "start") {
        match v.as_str() {
            Some(s) => start.push(s.trim().to_string()),
            None => r.push(tr!("Pole „start” musi być listą identyfikatorów sesji.", "The field \"start\" must be a list of session ids.").into()),
        }
    }
    let mut assumptions = Vec::new();
    for v in r.list(map, "assumptions") {
        match v.as_str().map(str::trim) {
            Some(s) if s.chars().count() <= 300 && assumptions.len() < 20 => assumptions.push(s.to_string()),
            _ => r.push(tr!("Pole „assumptions” to najwyżej 20 krótkich zdań.", "The field \"assumptions\" takes at most 20 short sentences.").into()),
        }
    }
    let mut d = Definition {
        version: VERSION,
        id,
        name,
        goal: r.text(map, "goal", 400),
        start,
        roles,
        links,
        end: r.end(map),
        stuck: r.choice(map, "stuck", &["odloz", "zapytaj", "zdecyduj"], Stuck::Odloz),
        main,
        max_sessions: r.number(map, "maxSessions", 1, 8).unwrap_or(3) as u8,
        max_tries: r.number(map, "maxTries", 1, 10).unwrap_or(3) as u8,
        assumptions,
    };
    connections(&mut d, &mut r);
    if r.errors.is_empty() { Ok(d) } else { Err(r.errors) }
}

/// Checks how the sessions are joined and fills in the start and the end.
fn connections(d: &mut Definition, r: &mut Reader) {
    let ids: Vec<String> = d.roles.iter().map(|x| x.id.clone()).collect();
    let all = ids.join(", ");
    for (i, id) in ids.iter().enumerate() {
        if ids[..i].contains(id) {
            r.push(tr!(format!("Dwie sesje mają ten sam identyfikator „{id}”."), format!("Two sessions have the same id \"{id}\".")));
        }
    }
    let before = r.errors.len();
    for l in &d.links {
        if !ids.contains(&l.from) {
            r.push(tr!(
                format!("Połączenie zaczyna się w „{}”, a takiej sesji nie ma. Są: {all}.", l.from),
                format!("A link starts at \"{}\", but there is no such session. There are: {all}.", l.from)
            ));
        }
        if !ids.contains(&l.to) {
            r.push(tr!(
                format!("Połączenie z „{}” prowadzi do „{}”, a takiej sesji nie ma. Są: {all}.", l.from, l.to),
                format!("A link from \"{}\" leads to \"{}\", but there is no such session. There are: {all}.", l.from, l.to)
            ));
        }
    }
    for s in d.start.iter().filter(|s| !ids.contains(s)) {
        r.push(tr!(
            format!("Start wskazuje „{s}”, a takiej sesji nie ma. Są: {all}."),
            format!("Start names \"{s}\", but there is no such session. There are: {all}.")
        ));
    }
    if r.errors.len() > before || ids.is_empty() {
        return;
    }
    if d.start.is_empty() {
        d.start = ids.iter().filter(|id| !d.links.iter().any(|l| l.to == **id)).cloned().collect();
        if d.start.is_empty() {
            d.start = vec![ids[0].clone()];
        }
    }
    let mut seen = BTreeSet::new();
    d.start.retain(|s| seen.insert(s.clone()));
    let mut seen = BTreeSet::new();
    d.links.retain(|l| seen.insert((l.from.clone(), l.to.clone(), l.on.clone())));
    let reached: BTreeSet<&str> = d.start.iter().flat_map(|s| d.reach(s)).collect();
    for role in d.roles.iter().filter(|x| !d.start.contains(&x.id) && !reached.contains(x.id.as_str())) {
        r.push(tr!(
            format!("Do sesji „{}” nic nie prowadzi. Dodaj połączenie albo wpisz ją w start.", role.name),
            format!("Nothing leads to the session \"{}\". Add a link or put it in start.", role.name)
        ));
    }
    if d.loops() && d.end == End::default() {
        d.end = End { empty_rounds: Some(2), hours: Some(8.0), ..End::default() };
    }
}

/// Answer of the `workflow_guide` tool: read only when an agent builds a workflow.
pub fn guide() -> String {
    r#"# Własny workflow w Desku

Właściciel opisuje słowami, jak sesje mają pracować i przekazywać sobie pracę. Ty zapisujesz to jako definicję i wysyłasz ją narzędziem workflow_draft. Desk pokazuje wtedy kartę ze schematem. Uruchamia wyłącznie właściciel, kliknięciem na karcie. Desk, nie model, pilnuje kolejności, pętli i końca.

## Jak rozmawiać
- Pytaj tylko o to, czego nie da się rozsądnie założyć. Swoje założenia wpisz w `assumptions` (krótkie zdania).
- Nie proponuj gotowych workflow. Układasz dokładnie to, co właściciel opisał, także duże workflow.
- Nazwy, zadania i podpisy pisz językiem właściciela. Nie używaj przy nim słów z tego opisu, takich jak „rola” czy „split”.
- Po poprawce wyślij całą definicję jeszcze raz z tym samym `id`. Karta się odświeży.
- Zadanie sesji (`task`) ma być samodzielne: co zrobić w tym projekcie, gdzie szukać, jak sprawdzić, czego nie ruszać. Nie opisuj w nim przekazywania pracy, bo to robi Desk.

## Format
```json
{
  "version": 1,
  "id": "nocne-bledy",
  "name": "Nocne szukanie błędów",
  "goal": "Znaleźć błędy w koszyku i naprawić je do rana",
  "assumptions": ["Każda poprawka ma mieć test."],
  "start": ["szuka"],
  "roles": [
    {"id": "szuka", "name": "Szuka", "agent": "claude", "task": "Szukaj błędów w koszyku…", "access": "czyta"},
    {"id": "naprawia", "name": "Naprawia", "agent": "codex", "task": "Napraw podany błąd i dopisz test…", "access": "zmienia"},
    {"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Uruchom testy i przejrzyj poprawkę…", "access": "czyta"}
  ],
  "links": [
    {"from": "szuka", "to": "naprawia", "on": "ok", "label": "lista błędów"},
    {"from": "naprawia", "to": "sprawdza", "on": "ok", "label": "poprawka"},
    {"from": "sprawdza", "to": "naprawia", "on": "nie-przeszlo", "label": "do poprawy"},
    {"from": "sprawdza", "to": "szuka", "on": "ok", "label": "następna runda"}
  ],
  "end": {"at": "07:00", "emptyRounds": 2},
  "stuck": "odloz",
  "maxSessions": 3,
  "maxTries": 3
}
```

## Sesje (`roles`, najwyżej 24)
- `agent`: claude, codex albo gemini. Opcjonalnie `model`, `effort` (minimal, low, medium, high, xhigh, max) i `account` (identyfikator konta w Desku).
- `access`: `czyta` albo `zmienia`.
- `copy`: nazwa kopii kodu. Sesje z tą samą nazwą widzą swoje zmiany i pracują w niej po kolei. Bez tego pola wszystkie mają jedną wspólną kopię. Daj osobne nazwy tylko sesjom, które mają zmieniać kod równocześnie.
- Każda sesja to zwykła sesja Deska i zostaje otwarta między rundami, więc pamięta, co robiła.

## Połączenia (`links`)
- `on` to wynik, po którym praca idzie tą drogą, np. `ok` albo `nie-przeszlo`. Sesja wybiera jeden z wyników swoich połączeń. Gdy ma tylko jedno i nie jest to `ok`, może też oddać `ok`, co kończy sprawę.
- Połączenie może iść wstecz i tworzy wtedy pętlę. Ta sama sprawa wraca do jednej sesji najwyżej `maxTries` razy.
- Powrót do sesji ze `start` kończy rundę i zaczyna następną.
- Sesja ze `start` może oddać listę pozycji. Każda nowa pozycja idzie dalej osobno, po kolei, a po powrocie Desk zapisuje ją jako jeden commit.
- Kilka połączeń z tym samym `on`: każda sesja dostaje całość. Z `"split": true` pozycje dzielą się między nie.
- Gdy kilka sesji dostaje naraz jedną poprawkę (np. dwie sprawdzają), Desk czeka na wszystkie. Zapisuje ją, gdy żadna nie odeśle jej do poprawy.

## Koniec (`end`)
- `at` (GG:MM), `hours`, `rounds`, `emptyRounds` (rundy pod rząd bez nowych pozycji). Wystarczy pierwszy spełniony.
- Pętla bez końca dostaje 2 puste rundy albo 8 godzin.

## Gdy sesja utknie (`stuck`)
- `odloz`: sprawa czeka na właściciela, reszta idzie dalej (domyślnie). `zapytaj`: to samo i powiadomienie. `zdecyduj`: sesja raz decyduje sama.

## Czego Desk jeszcze nie umie
Zmiany konta przy limicie, osobnej sesji dla każdej pozycji, sesji rozdającej zadania w trakcie, startu o godzinie, scalania do main. Gdy właściciel o to prosi, powiedz mu to wprost i zaproponuj, co da się ułożyć teraz.
"#
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn bugs() -> Value {
        json!({
            "name": "Nocne szukanie błędów",
            "goal": "Znaleźć i naprawić błędy",
            "roles": [
                {"id": "szuka", "name": "Szuka", "agent": "claude", "task": "Znajdź błędy."},
                {"id": "naprawia", "name": "Naprawia", "agent": "codex", "task": "Napraw błąd.", "access": "zmienia"},
                {"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Sprawdź poprawkę."}
            ],
            "links": [
                {"from": "szuka", "to": "naprawia", "label": "lista błędów"},
                {"from": "naprawia", "to": "sprawdza"},
                {"from": "sprawdza", "to": "naprawia", "on": "nie przeszło"},
                {"from": "sprawdza", "to": "szuka"}
            ]
        })
    }

    fn chain() -> Value {
        let mut v = bugs();
        v["links"].as_array_mut().unwrap().truncate(2);
        v
    }

    fn errors(v: &Value) -> Vec<String> {
        parse(v).expect_err("the definition should be refused")
    }

    #[test]
    fn defaults_are_filled() {
        let d = parse(&bugs()).unwrap();
        assert_eq!((d.version, d.id.as_str()), (1, "nocne-szukanie-bledow"));
        assert_eq!(d.start, ["szuka"]);
        assert_eq!((d.max_sessions, d.max_tries), (3, 3));
        assert_eq!((d.stuck, d.main), (Stuck::Odloz, MainRule::CzekaNaWlasciciela));
        assert_eq!((d.roles[0].access, d.roles[1].access), (Access::Czyta, Access::Zmienia));
        assert!(d.roles.iter().all(|r| r.copy == "wspolna"));
        assert_eq!((d.links[0].on.as_str(), d.links[0].split), ("ok", false));
        assert_eq!(d.links[2].on, "nie-przeszlo");
    }

    #[test]
    fn a_chain_starts_where_nothing_leads() {
        let mut v = chain();
        v["roles"].as_array_mut().unwrap().reverse();
        assert_eq!(parse(&v).unwrap().start, ["szuka"]);
    }

    #[test]
    fn a_loop_without_an_end_gets_two_empty_rounds_or_eight_hours() {
        let d = parse(&bugs()).unwrap();
        assert!(d.loops());
        assert_eq!(d.end, End { empty_rounds: Some(2), hours: Some(8.0), ..End::default() });
        let mut v = bugs();
        v["end"] = json!({"rounds": 5});
        assert_eq!(parse(&v).unwrap().end, End { rounds: Some(5), ..End::default() });
    }

    #[test]
    fn a_chain_without_a_loop_gets_no_end() {
        let d = parse(&chain()).unwrap();
        assert!(!d.loops());
        assert_eq!(d.end, End::default());
    }

    #[test]
    fn hash_changes_with_the_task_and_not_with_key_order() {
        let a = parse(&bugs()).unwrap();
        let reordered = r#"{"links":LINKS,"roles":ROLES,"goal":"Znaleźć i naprawić błędy","name":"Nocne szukanie błędów"}"#
            .replace("LINKS", &bugs()["links"].to_string())
            .replace("ROLES", &bugs()["roles"].to_string());
        let b = parse(&serde_json::from_str(&reordered).unwrap()).unwrap();
        assert_eq!(a.hash(), b.hash());
        let mut v = bugs();
        v["roles"][0]["task"] = json!("Znajdź luki.");
        assert_ne!(a.hash(), parse(&v).unwrap().hash());
    }

    #[test]
    fn a_saved_definition_reads_back_the_same() {
        let a = parse(&bugs()).unwrap();
        let b = parse(&serde_json::to_value(&a).unwrap()).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.hash(), b.hash());
    }

    #[test]
    fn results_come_from_the_links() {
        let d = parse(&bugs()).unwrap();
        assert_eq!(d.results("sprawdza"), ["nie-przeszlo", "ok"]);
        assert_eq!(parse(&chain()).unwrap().results("sprawdza"), ["ok"]);
    }

    #[test]
    fn a_session_with_only_a_way_back_may_also_end_the_work() {
        let mut v = bugs();
        v["links"].as_array_mut().unwrap().pop();
        assert_eq!(parse(&v).unwrap().results("sprawdza"), ["nie-przeszlo", "ok"]);
        v["links"].as_array_mut().unwrap().push(json!({"from": "sprawdza", "to": "szuka", "on": "przeszło"}));
        assert_eq!(parse(&v).unwrap().results("sprawdza"), ["nie-przeszlo", "przeszlo"]);
    }

    #[test]
    fn mistakes_are_explained_in_plain_sentences() {
        let cases: Vec<(fn(&mut Value), &str)> = vec![
            (|v| v["roles"][0]["agent"] = json!("cursor"), "Sesja „Szuka”: agent „cursor” nie może brać udziału. Wybierz claude, codex albo gemini."),
            (|v| v["links"][0]["to"] = json!("naprawa"), "Połączenie z „szuka” prowadzi do „naprawa”, a takiej sesji nie ma. Są: szuka, naprawia, sprawdza."),
            (|v| v["links"][0]["from"] = json!("szukacz"), "Połączenie zaczyna się w „szukacz”, a takiej sesji nie ma. Są: szuka, naprawia, sprawdza."),
            (|v| v["roles"][1]["copy"] = json!("Odłożone 1"), "Sesja „Naprawia”: kopia nie może się nazywać „odlozone-1”, bo tak Desk nazywa gałęzie z odłożonymi zmianami. Wybierz inną nazwę."),
            (|v| v["roles"][0]["kolor"] = json!("red"), "Pole „kolor” nie jest znane w tym miejscu. Zobacz workflow_guide."),
            (|v| v["limitSwitch"] = json!({"at": 90}), "Desk nie umie jeszcze zmieniać konta przy limicie. Ułóż workflow bez tego i powiedz o tym właścicielowi."),
            (|v| v["roles"][1]["forEach"] = json!(true), "Desk nie umie jeszcze otwierać osobnej sesji dla każdej pozycji. Ułóż workflow bez tego i powiedz o tym właścicielowi."),
            (|v| v["main"] = json!("scal-po-sprawdzeniu"), "Desk nie umie jeszcze sam scalać do main. Zmiany poczekają na właściciela."),
            (|v| v["roles"][0]["task"] = json!("  "), "Sesja „Szuka” nie ma opisu zadania (task)."),
            (|v| v["end"] = json!({"at": "25:00"}), "Godzina końca „25:00” jest nieprawidłowa. Podaj ją jako GG:MM."),
            (|v| v["name"] = json!(""), "Workflow nie ma nazwy (name)."),
            (|v| v["roles"] = json!([]), "Workflow nie ma żadnej sesji (roles)."),
            (|v| v["roles"][1]["id"] = json!("szuka"), "Dwie sesje mają ten sam identyfikator „szuka”."),
            (|v| v["stuck"] = json!("czekaj"), "Pole „stuck” może mieć wartość: odloz, zapytaj, zdecyduj."),
            (|v| v["maxSessions"] = json!(40), "Pole „maxSessions” musi być liczbą od 1 do 8."),
            (|v| v["start"] = json!(["ktos"]), "Start wskazuje „ktos”, a takiej sesji nie ma. Są: szuka, naprawia, sprawdza."),
            (|v| v["version"] = json!(2), "Ten Desk zna tylko wersję 1 zapisu workflow."),
            (|v| v["links"][0]["split"] = json!("tak"), "Pole „split” musi mieć wartość true albo false."),
        ];
        for (change, want) in cases {
            let mut v = bugs();
            change(&mut v);
            let got = errors(&v);
            assert!(got.iter().any(|e| e == want), "want: {want}\ngot: {got:#?}");
        }
    }

    #[test]
    fn a_session_nothing_leads_to_is_reported() {
        let mut v = bugs();
        v["roles"].as_array_mut().unwrap().push(json!({"id": "osobno", "name": "Osobno", "agent": "claude", "task": "x"}));
        v["start"] = json!(["szuka"]);
        assert_eq!(errors(&v), ["Do sesji „Osobno” nic nie prowadzi. Dodaj połączenie albo wpisz ją w start."]);
    }

    #[test]
    fn all_mistakes_come_at_once() {
        let mut v = bugs();
        v["roles"][0]["task"] = json!("");
        v["roles"][1]["agent"] = json!("cursor");
        assert_eq!(errors(&v).len(), 2);
    }

    #[test]
    fn a_huge_workflow_fits_and_a_larger_one_is_refused() {
        let build = |n: usize| {
            let roles: Vec<Value> = (0..n).map(|i| json!({"id": format!("r{i}"), "name": format!("R{i}"), "agent": "claude", "task": "x"})).collect();
            let links: Vec<Value> = (1..n).map(|i| json!({"from": "r0", "to": format!("r{i}")})).collect();
            json!({"name": "Duży", "roles": roles, "links": links})
        };
        assert_eq!(parse(&build(24)).unwrap().roles.len(), 24);
        assert_eq!(errors(&build(25)), ["Workflow może mieć najwyżej 24 sesje."]);
    }

    #[test]
    fn the_guide_example_is_a_valid_definition() {
        let text = guide();
        let start = text.find("```json").expect("an example") + "```json".len();
        let end = start + text[start..].find("```").unwrap();
        let d = parse(&serde_json::from_str(&text[start..end]).unwrap()).unwrap();
        assert!(d.loops());
    }

    #[test]
    fn slugs_drop_polish_letters_and_punctuation() {
        assert_eq!(slug("Nie przeszło!"), "nie-przeszlo");
        assert_eq!(slug("  ŻÓŁĆ / 2  "), "zolc-2");
        assert_eq!(slug("…"), "");
    }
}
