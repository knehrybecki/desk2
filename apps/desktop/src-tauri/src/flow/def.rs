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
const LIMIT_AT: u8 = 90;
/// From here on nobody waits for the end of a turn, so a threshold above it means nothing.
pub const LAST_PERCENT: u8 = 97;
const MAX_RELAY: usize = 7;
/// Sessions that work at the same time on this computer, in all workflows together.
pub const MAX_SESSIONS: u8 = 12;
/// Between a session and the number of the part it works on: `naprawia~2`. No id has it.
const PART: char = '~';
const MAX_TESTS: usize = 5;
/// The result on which the session that hands out tasks gives them away.
pub const TASK: &str = "zadanie";
const TASKS: u32 = 20;
const MOST_TASKS: u32 = 100;
const MAX_VERSIONS: u32 = 5;
pub const MAX_FILES: usize = 40;
/// Names on the board that mean every session, and the one that divides the work.
pub const EVERYBODY: &[&str] = &["wszyscy", "all", "everyone"];
pub const LEADS: &[&str] = &["lider", "leader"];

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
    /// Percent of an account's limit at which the next one takes over. Left out when it
    /// is the usual one, so that a workflow from before keeps its fingerprint.
    #[serde(default = "usual_limit", skip_serializing_if = "is_usual_limit")]
    pub limit_at: u8,
    /// When the owner wants it started; the card offers that hour.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub start_at: Option<StartAt>,
    /// Commands that say whether the joined work is good; empty: the ones Desk finds itself.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub tests: Vec<String>,
    /// The work already divided before the start.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub tasks: Vec<Task>,
    /// So many tasks at most, also when a session hands them out as it goes.
    #[serde(skip_serializing_if = "is_usual_tasks", default = "usual_tasks")]
    pub max_tasks: u32,
    /// Optional measurement configuration for nightly improvement loops.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub measure: Option<super::measure::Measure>,
}

/// A piece of the work for one session.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Task {
    pub title: String,
    pub detail: String,
    /// The session that does it.
    pub to: String,
    /// Files and folders it changes: tasks that share one go one after another.
    pub files: Vec<String>,
    /// Numbers of earlier tasks it waits for, from 1.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub after: Vec<u32>,
}

fn usual_tasks() -> u32 {
    TASKS
}

fn is_usual_tasks(n: &u32) -> bool {
    *n == TASKS
}

/// The session of the definition behind one that works on a part of its own.
pub fn base(id: &str) -> &str {
    id.split(PART).next().unwrap_or(id)
}

/// The session `role` as it works on the part `no`.
pub fn on_part(role: &str, no: u32) -> String {
    format!("{role}{PART}{no}")
}

/// The number of the part, if the session works on one.
pub fn part_no(id: &str) -> Option<u32> {
    id.split_once(PART)?.1.parse().ok()
}

fn off(flag: &bool) -> bool {
    !flag
}

fn usual_limit() -> u8 {
    LIMIT_AT
}

fn is_usual_limit(percent: &u8) -> bool {
    *percent == LIMIT_AT
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartAt {
    pub at: String,
    pub daily: bool,
}

/// An agent on one account: who can sit down to the work of a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seat {
    pub agent: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub account: Option<String>,
}

impl Seat {
    /// The account whose limit it uses; without a name the default one of the agent.
    pub fn key(&self) -> String {
        format!("{}/{}", self.agent, self.account.as_deref().unwrap_or_default())
    }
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
    /// Who takes the work over at a limit, in order; after the last one comes the first again.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub relay: Vec<Seat>,
    /// Every case gets a session and a code copy of its own; `copy` is where they are joined.
    #[serde(skip_serializing_if = "off", default)]
    pub for_each: bool,
    /// It divides the work: hands out tasks while the workflow runs and gets their results.
    #[serde(skip_serializing_if = "off", default)]
    pub leader: bool,
    /// `@group` on the board reaches every session that has it.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub group: Option<String>,
    /// Every case is done so many times, each by a session and in a copy of its own...
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub versions: Option<u8>,
    /// ...and this session chooses the one that goes on.
    #[serde(skip_serializing_if = "off", default)]
    pub pick: bool,
    /// A session the owner has open already: it is asked, never opened or closed.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub session: Option<String>,
    /// Runs once on the joined copy after all parts are joined and tested.
    #[serde(skip_serializing_if = "off", default)]
    pub after_join: bool,
}

impl Role {
    /// Everyone who may do this work, its own agent first.
    pub fn seats(&self) -> Vec<Seat> {
        let own = Seat { agent: self.agent.clone(), model: self.model.clone(), effort: self.effort.clone(), account: self.account.clone() };
        std::iter::once(own).chain(self.relay.iter().cloned()).collect()
    }

    /// The same work in the hands of the given seat.
    pub fn at(&self, seat: usize) -> Self {
        match seat.checked_sub(1).and_then(|n| self.relay.get(n)).cloned() {
            Some(Seat { agent, model, effort, account }) => Self { agent, model, effort, account, ..self.clone() },
            None => self.clone(),
        }
    }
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
        self.roles.iter().find(|r| r.id == base(id))
    }

    /// Does this link end the case, so that a new round may begin? Work on parts never
    /// goes back to the start this way: a refused part returns to its author.
    pub fn is_back(&self, l: &Link) -> bool {
        self.start.contains(&l.to) && self.role(&l.to).is_none_or(|r| !r.for_each)
    }

    /// Sessions that may work on a part in a copy of its own.
    fn on_parts(&self) -> BTreeSet<&str> {
        let mut seen: BTreeSet<&str> = self.roles.iter().filter(|r| r.for_each).map(|r| r.id.as_str()).collect();
        let mut open: Vec<&str> = seen.iter().copied().collect();
        while let Some(at) = open.pop() {
            for l in self.links.iter().filter(|l| l.from == at && !self.is_back(l)) {
                if self.role(&l.to).is_some_and(|r| r.after_join) {
                    continue;
                }
                if seen.insert(l.to.as_str()) {
                    open.push(&l.to);
                }
            }
        }
        seen
    }

    /// Read-only roles that check the joined whole once after all parts are joined.
    pub fn whole_checks(&self) -> Vec<&Role> {
        self.roles.iter().filter(|r| r.after_join).collect()
    }

    /// It changes the code of a part, so another session has to see it before it is joined.
    fn needs_checker(&self, role: &str) -> bool {
        self.role(role).is_some_and(|r| r.access == Access::Zmienia) && self.on_parts().contains(base(role))
    }

    /// Several sessions work side by side and Desk joins what they did.
    pub fn is_swarm(&self) -> bool {
        self.roles.iter().any(|r| r.for_each)
    }

    /// The session that hands out tasks, if there is one.
    pub fn leader(&self) -> Option<&Role> {
        self.roles.iter().find(|r| r.leader)
    }

    /// Sessions that tasks can go to.
    pub fn task_targets(&self) -> Vec<&Role> {
        match self.leader() {
            Some(l) => self.links.iter().filter(|k| k.from == l.id && k.on == TASK).filter_map(|k| self.role(&k.to)).collect(),
            None => self.roles.iter().filter(|r| r.for_each).collect(),
        }
    }

    /// New tasks as they go out, with what was left out filled in. `known`: the titles of
    /// the ones before them. Every mistake at once, and then none of them counts.
    pub fn check_tasks(&self, mut given: Vec<Task>, known: &[&str]) -> Result<Vec<Task>, Vec<String>> {
        let (targets, mut errors) = (self.task_targets(), Vec::new());
        let names = targets.iter().map(|r| r.id.as_str()).collect::<Vec<_>>().join(", ");
        let (max, had) = (self.max_tasks, known.len());
        if had + given.len() > max as usize {
            let (more, left) = (given.len(), (max as usize).saturating_sub(had));
            errors.push(tr!(
                format!("Zadań może być najwyżej {max}, a jest ich już {had}. Możesz dodać {left}, nie {more}."),
                format!("There can be at most {max} tasks and there are {had} already. You can add {left}, not {more}.")
            ));
        }
        let mut titles: Vec<String> = known.iter().map(|t| same_title(t)).collect();
        for (n, t) in given.iter_mut().enumerate() {
            let (no, title) = (had + n + 1, t.title.trim().to_string());
            let key = same_title(&title);
            if key.is_empty() {
                errors.push(tr!(format!("Zadanie nr {no} nie ma nazwy (title)."), format!("Task no. {no} has no title.")));
            } else if titles.contains(&key) {
                errors.push(tr!(format!("Zadanie „{title}” już jest na liście. Dodaj tylko nowe."), format!("The task \"{title}\" is on the list already. Add only new ones.")));
            }
            titles.push(key);
            if let [only] = targets.as_slice()
                && t.to.is_empty()
            {
                t.to.clone_from(&only.id);
            }
            let to = targets.iter().find(|r| r.id == t.to);
            if to.is_none() {
                errors.push(tr!(
                    format!("Zadanie „{title}”: w „to” wpisz sesję, która je zrobi. Do wyboru: {names}."),
                    format!("The task \"{title}\": name the session that does it in \"to\". There are: {names}.")
                ));
            }
            for f in &t.files {
                if clean_path(f).is_none() {
                    errors.push(tr!(
                        format!("Zadanie „{title}”: „{f}” nie jest ścieżką w tym projekcie."),
                        format!("The task \"{title}\": \"{f}\" is not a path in this project.")
                    ));
                }
            }
            t.files = t.files.iter().filter(|f| !f.trim().is_empty()).filter_map(|f| clean_path(f)).take(MAX_FILES).collect();
            if to.is_some_and(|r| r.access == Access::Zmienia) && t.files.is_empty() {
                errors.push(tr!(
                    format!("Zadanie „{title}” zmienia kod. Wpisz w „files” pliki lub foldery, których dotknie, żeby Desk nie dał ich dwóm sesjom naraz."),
                    format!("The task \"{title}\" changes code. Put the files or folders it will touch in \"files\", so that Desk does not give them to two sessions at once.")
                ));
            }
            t.after.sort_unstable();
            t.after.dedup();
            if t.after.iter().any(|a| *a == 0 || *a as usize >= no) {
                errors.push(tr!(
                    format!("Zadanie „{title}” ma numer {no}, więc w „after” mogą być tylko numery wcześniejszych zadań."),
                    format!("The task \"{title}\" is number {no}, so \"after\" can only have the numbers of earlier tasks.")
                ));
            }
        }
        if errors.is_empty() { Ok(given) } else { Err(errors) }
    }

    /// What the owner should know before the click, from the definition alone.
    pub fn warnings(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(l) = self.leader() {
            let (name, max) = (&l.name, self.max_tasks);
            out.push(tr!(
                format!("„{name}” sama podzieli pracę i rozda najwyżej {max} zadań. Innych sesji, kont ani praw niż te na karcie dać nie może."),
                format!("\"{name}\" divides the work by itself and hands out at most {max} tasks. It cannot give any other sessions, accounts or rights than the ones on this card.")
            ));
        }
        for (name, n) in self.roles.iter().filter_map(|r| Some((&r.name, r.versions?))) {
            out.push(tr!(
                format!("„{name}” zrobi każdą sprawę w {n} wersjach, więc zużyje około {n} razy tyle limitu. Dalej pójdzie jedna, a pozostałe zostaną na swoich gałęziach."),
                format!("\"{name}\" does every case in {n} versions, so it uses about {n} times as much of the limit. One of them goes on, the others stay on their branches.")
            ));
        }
        for (name, slug) in self.roles.iter().filter_map(|r| Some((&r.name, r.session.as_ref()?))) {
            out.push(tr!(
                format!("„{name}” to Twoja otwarta już sesja „{slug}”. Desk wpisze w niej polecenia i będzie czekał, gdy sam w niej piszesz. Nie zamknie jej i nie zmieni jej konta."),
                format!("\"{name}\" is the session \"{slug}\" you have open already. Desk types prompts into it and waits while you write there yourself. It neither closes it nor changes its account.")
            ));
        }
        for author in self.roles.iter().filter(|r| self.needs_checker(&r.id)) {
            // Versions made by several agents are nobody's own work.
            if author.versions.is_some() && author.relay.iter().any(|s| s.agent != author.agent) {
                continue;
            }
            for l in self.links.iter().filter(|l| l.from == author.id) {
                let Some(checks) = self.role(&l.to).filter(|c| c.access == Access::Czyta) else { continue };
                if checks.seats().iter().all(|s| s.agent == author.agent) {
                    let (a, c) = (&author.name, &checks.name);
                    out.push(tr!(
                        format!("„{c}” sprawdza pracę „{a}”, a oba używają tego samego agenta. Agent innej firmy znajdzie więcej."),
                        format!("\"{c}\" checks the work of \"{a}\" and both use the same agent. An agent of another company finds more.")
                    ));
                }
            }
        }
        out
    }

    /// Results this session may report, in the order of its links. With one way
    /// out or none it may also say "ok", which ends the work there.
    pub fn results(&self, role: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        // Tasks go out by a tool of their own, while the work goes on.
        let leads = self.role(role).is_some_and(|r| r.leader);
        for l in self.links.iter().filter(|l| l.from == base(role) && !(leads && l.on == TASK)) {
            if !out.contains(&l.on) {
                out.push(l.on.clone());
            }
        }
        if self.role(role).is_some_and(|r| r.after_join) {
            if !out.iter().any(|r| r == DEFAULT_RESULT) {
                out.push(DEFAULT_RESULT.into());
            }
            if !out.iter().any(|r| r == "nie-przeszlo") {
                out.push("nie-przeszlo".into());
            }
        } else if out.is_empty() || !self.needs_checker(role) && out.len() < 2 && !out.iter().any(|r| r == DEFAULT_RESULT) {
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

/// Fields agents expect under another name.
fn elsewhere(key: &str) -> Option<String> {
    matches!(key, "limitSwitch" | "accounts").then(|| {
        tr!(
            format!("Pola „{key}” nie ma. Kolejne konta wpisz w „relay” przy sesji, a próg w „limitAt”. Zobacz workflow_guide."),
            format!("There is no field \"{key}\". Put the next accounts in \"relay\" of the session and the threshold in \"limitAt\". See workflow_guide.")
        )
    })
}

/// Two spellings of one title: case, spaces and punctuation do not matter.
pub(super) fn same_title(text: &str) -> String {
    text.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A file or folder inside the project, up to the first wildcard; empty: all of it.
pub(super) fn clean_path(text: &str) -> Option<String> {
    let text = text.trim().replace('\\', "/");
    if text.starts_with(['/', '~']) || text.contains('\n') || text.chars().count() > 400 {
        return None;
    }
    let mut out: Vec<&str> = Vec::new();
    for part in text.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            p if p.contains(['*', '?']) => break,
            p => out.push(p),
        }
    }
    Some(out.join("/"))
}

/// The path is this file or folder, or lies in it.
pub(super) fn lies_in(path: &str, folder: &str) -> bool {
    folder.is_empty() || path == folder || path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'))
}

/// One of the paths is the other one or lies in it.
pub(super) fn overlap(a: &str, b: &str) -> bool {
    lies_in(a, b) || lies_in(b, a)
}

pub(super) fn twice(name: &str) -> String {
    tr!(
        format!("Sesja „{name}”: to samo konto jest w kolejce dwa razy."),
        format!("The session \"{name}\": the same account takes over twice.")
    )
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
            let e = elsewhere(k).unwrap_or_else(|| {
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
        self.keys(m, &["id", "name", "agent", "model", "effort", "account", "relay", "task", "access", "copy", "forEach", "leader", "group", "versions", "pick", "session", "afterJoin"]);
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
        let own = self.seat(m, &name, None);
        let relay = self.relay(m, &name, &own);
        let copy = slug(&self.text(m, "copy", 48));
        if copy.starts_with(ASIDE) {
            self.push(tr!(
                format!("Sesja „{name}”: kopia nie może się nazywać „{copy}”, bo tak Desk nazywa gałęzie z odłożonymi zmianami. Wybierz inną nazwę."),
                format!("The session \"{name}\": a copy cannot be named \"{copy}\", because Desk names the branches with set-aside changes that way. Choose another name.")
            ));
        }
        let group = Some(slug(&self.text(m, "group", 48))).filter(|g| !g.is_empty());
        if let Some(g) = group.as_ref().filter(|g| EVERYBODY.contains(&g.as_str()) || LEADS.contains(&g.as_str())) {
            self.push(tr!(
                format!("Sesja „{name}”: grupa nie może się nazywać „{g}”, bo na tablicy ta nazwa znaczy co innego."),
                format!("The session \"{name}\": a group cannot be called \"{g}\", because that name means something else on the board.")
            ));
        }
        Some(Role {
            id,
            name,
            agent: own.agent,
            model: own.model,
            effort: own.effort,
            account: own.account,
            task,
            access: self.choice(m, "access", &["czyta", "zmienia"], Access::Czyta),
            copy: if copy.is_empty() { DEFAULT_COPY.into() } else { copy },
            relay,
            for_each: self.flag(m, "forEach"),
            leader: self.flag(m, "leader"),
            group,
            versions: self.number(m, "versions", 2, MAX_VERSIONS).map(|n| n as u8),
            pick: self.flag(m, "pick"),
            session: self.optional(m, "session"),
            after_join: self.flag(m, "afterJoin"),
        })
    }

    /// A list of tasks as an agent writes it; what is wrong with it `check_tasks` says.
    pub fn tasks(&mut self, map: &Map<String, Value>, key: &str) -> Vec<Task> {
        let mut out = Vec::new();
        for v in self.list(map, key) {
            if let Some(title) = v.as_str() {
                out.push(Task { title: title.trim().into(), ..Task::default() });
                continue;
            }
            let Some(m) = self.object(v, key) else { continue };
            self.keys(m, &["title", "detail", "to", "files", "after"]);
            let files = self.paths(m);
            let after = self.list(m, "after").iter().map(|n| n.as_u64().and_then(|n| u32::try_from(n).ok()).unwrap_or(0)).collect();
            out.push(Task { title: self.text(m, "title", 200), detail: self.text(m, "detail", MAX_TASK), to: self.text(m, "to", 64), files, after });
        }
        out
    }

    /// The field `files`: a list of paths, or one path.
    pub fn paths(&mut self, m: &Map<String, Value>) -> Vec<String> {
        if let Some(Value::String(one)) = m.get("files") {
            return vec![one.clone()];
        }
        self.list(m, "files").iter().filter_map(Value::as_str).map(str::to_string).collect()
    }

    /// The agent, its model and account, for the session called `name`. `same`: the agent when none is given.
    fn seat(&mut self, m: &Map<String, Value>, name: &str, same: Option<&str>) -> Seat {
        let given = self.text(m, "agent", 40).to_lowercase();
        let agent = match given.as_str() {
            // Desk's gemini runs Antigravity where that is installed.
            "antigravity" | "agy" => "gemini",
            "" => same.unwrap_or_default(),
            _ => &given,
        }
        .to_string();
        let (model, effort) = (self.optional(m, "model"), self.optional(m, "effort"));
        if !AGENTS.contains(&agent.as_str()) {
            self.push(tr!(
                format!("Sesja „{name}”: agent „{agent}” nie może brać udziału. Wybierz claude, codex albo gemini."),
                format!("The session \"{name}\": the agent \"{agent}\" cannot take part. Choose claude, codex or gemini.")
            ));
        } else if let Err(e) = crate::agents::selected_command(&agent, &agent, model.as_deref(), effort.as_deref()) {
            self.push(tr!(format!("Sesja „{name}”: {e}"), format!("The session \"{name}\": {e}")));
        }
        Seat { agent, model, effort, account: self.optional(m, "account") }
    }

    fn relay(&mut self, m: &Map<String, Value>, name: &str, own: &Seat) -> Vec<Seat> {
        let given = self.list(m, "relay");
        if given.len() > MAX_RELAY {
            self.push(tr!(
                format!("Sesja „{name}”: w kolejce może być najwyżej {MAX_RELAY} kolejnych kont."),
                format!("The session \"{name}\": at most {MAX_RELAY} further accounts can take over.")
            ));
            return vec![];
        }
        let mut all = vec![own.clone()];
        for v in given {
            let Some(m) = self.object(v, "relay") else { continue };
            self.keys(m, &["agent", "model", "effort", "account"]);
            let seat = self.seat(m, name, Some(&own.agent));
            if all.iter().any(|s| s.key() == seat.key()) {
                self.push(twice(name));
            }
            all.push(seat);
        }
        all.split_off(1)
    }

    fn start_at(&mut self, map: &Map<String, Value>) -> Option<StartAt> {
        let start = match map.get("startAt").filter(|v| !v.is_null())? {
            Value::String(at) => StartAt { at: at.trim().into(), daily: false },
            v => {
                let m = self.object(v, "startAt")?;
                self.keys(m, &["at", "daily"]);
                StartAt { at: self.text(m, "at", 10), daily: self.flag(m, "daily") }
            }
        };
        if minute_of_day(&start.at).is_none() {
            let at = &start.at;
            self.push(tr!(
                format!("Godzina startu „{at}” jest nieprawidłowa. Podaj ją jako GG:MM."),
                format!("The start time \"{at}\" is not valid. Write it as HH:MM.")
            ));
        }
        Some(start)
    }

    pub fn flag(&mut self, m: &Map<String, Value>, key: &str) -> bool {
        match m.get(key) {
            None | Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => {
                self.push(tr!(format!("Pole „{key}” musi mieć wartość true albo false."), format!("The field \"{key}\" must be true or false.")));
                false
            }
        }
    }

    fn link(&mut self, v: &Value) -> Option<Link> {
        let m = self.object(v, "links")?;
        self.keys(m, &["from", "to", "on", "label", "split"]);
        let on = slug(&self.text(m, "on", 60));
        let split = self.flag(m, "split");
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
    r.keys(map, &["version", "id", "name", "goal", "start", "roles", "links", "end", "stuck", "main", "maxSessions", "maxTries", "assumptions", "limitAt", "startAt", "tests", "tasks", "maxTasks"]);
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
    let mut tests = Vec::new();
    for v in r.list(map, "tests") {
        match v.as_str().map(str::trim) {
            Some(s) if !s.is_empty() && !s.contains('\n') && s.chars().count() <= 300 && tests.len() < MAX_TESTS => tests.push(s.to_string()),
            _ => r.push(tr!(
                format!("Pole „tests” to najwyżej {MAX_TESTS} poleceń, każde w jednym wierszu."),
                format!("The field \"tests\" takes at most {MAX_TESTS} commands, each in one line.")
            )),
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
        max_sessions: r.number(map, "maxSessions", 1, MAX_SESSIONS.into()).unwrap_or(3) as u8,
        max_tries: r.number(map, "maxTries", 1, 10).unwrap_or(3) as u8,
        assumptions,
        limit_at: r.number(map, "limitAt", 1, LAST_PERCENT.into()).map_or(LIMIT_AT, |n| n as u8),
        start_at: r.start_at(map),
        tests,
        tasks: r.tasks(map, "tasks"),
        max_tasks: r.number(map, "maxTasks", 1, MOST_TASKS).unwrap_or(TASKS),
        measure: match map.get("measure") {
            Some(Value::Null) | None => None,
            Some(v) => match serde_json::from_value::<super::measure::Measure>(v.clone()) {
                Ok(m) if !m.command.trim().is_empty() && !m.command.contains('\n') => Some(m),
                _ => {
                    r.push(tr!(
                        "Pole „measure” wymaga niepustego polecenia pomiaru w jednym wierszu.",
                        "The field \"measure\" requires a non-empty single-line measurement command."
                    ).into());
                    None
                }
            },
        },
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
    hands_out(d, r);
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
    whole_checks(d, r);
    let reached: BTreeSet<&str> = d.start.iter().flat_map(|s| d.reach(s)).collect();
    for role in d.roles.iter().filter(|x| !x.after_join && !d.start.contains(&x.id) && !reached.contains(x.id.as_str())) {
        r.push(tr!(
            format!("Do sesji „{}” nic nie prowadzi. Dodaj połączenie albo wpisz ją w start.", role.name),
            format!("Nothing leads to the session \"{}\". Add a link or put it in start.", role.name)
        ));
    }
    for role in d.roles.iter().filter(|x| d.needs_checker(&x.id)) {
        let goes_on = |on: &String| {
            d.links.iter().any(|l| {
                l.from == role.id
                    && l.on == *on
                    && l.to != role.id
                    && !d.is_back(l)
                    && d.role(&l.to).is_some_and(|target| !target.after_join)
            })
        };
        for on in d.results(&role.id).iter().filter(|on| !goes_on(on)) {
            let name = &role.name;
            r.push(tr!(
                format!("Sesja „{name}” zmienia kod w osobnej części, więc wynik „{on}” musi iść do innej sesji, która tę część sprawdzi. Dodaj takie połączenie."),
                format!("The session \"{name}\" changes code in a part of its own, so its result \"{on}\" has to go to another session that checks it. Add such a link.")
            ));
        }
    }
    if !d.tests.is_empty() {
        let writers: Vec<_> = d.roles.iter().filter(|role| role.access == Access::Zmienia).collect();
        if writers.is_empty() || writers.iter().any(|role| !d.needs_checker(&role.id)) {
            r.push(tr!(
                "Desk uruchamia „tests” po złączeniu części. Ustaw forEach: true przy autorze albo poprowadź do niego część z sesji forEach: true. Każda sesja pisząca musi pracować na takiej części.",
                "Desk runs \"tests\" after joining parts. Set forEach: true on the author or route a part to the author from a forEach: true role. Every writing role must work on such a part."
            ).into());
        }
    }
    versions(d, r);
    open_sessions(d, r);
    if !d.tasks.is_empty() {
        let given = std::mem::take(&mut d.tasks);
        match d.check_tasks(given, &[]) {
            Ok(tasks) => d.tasks = tasks,
            Err(_) if d.task_targets().is_empty() => r.push(tr!(
                "Zadania z „tasks” musi robić jakaś sesja z forEach: true, a takiej nie ma.",
                "The tasks in \"tasks\" need a session with forEach: true, and there is none."
            ).into()),
            Err(errors) => errors.into_iter().for_each(|e| r.push(e)),
        }
    }
    if d.loops() && d.end == End::default() {
        d.end = End { empty_rounds: Some(2), hours: Some(8.0), ..End::default() };
    }
}

/// Roles that check the joined whole (`afterJoin: true`) run once after all parts are joined.
/// A read-only role chained behind a per-part reviewer (e.g. `robi -> sprawdza -> calosc`) would
/// otherwise run separately for every part before joining: Desk promotes clean chains to `afterJoin`
/// and rejects misplaced whole-check roles with a clear reason.
fn looks_like_whole_check(role: &Role) -> bool {
    let text = format!("{} {}", role.id.to_lowercase(), role.name.to_lowercase());
    ["calosc", "całość", "całości", "po-zlaczeniu", "po złączeniu", "po scaleniu", "whole", "after-join", "after join", "after merge"]
        .iter()
        .any(|needle| text.contains(needle))
}

fn whole_checks(d: &mut Definition, r: &mut Reader) {
    if d.is_swarm() {
        let on_parts: BTreeSet<String> = d.on_parts().into_iter().map(str::to_string).collect();
        let mut promote: Vec<String> = Vec::new();
        for role in &d.roles {
            if role.after_join || role.for_each || role.leader || role.pick || d.start.contains(&role.id) {
                continue;
            }
            if !on_parts.contains(&role.id) {
                continue;
            }
            let incoming: Vec<&Link> = d.links.iter().filter(|l| l.to == role.id && !d.is_back(l)).collect();
            let from_writer = incoming.iter().any(|l| d.role(&l.from).is_some_and(|x| x.access == Access::Zmienia));
            let from_part_reader = incoming
                .iter()
                .any(|l| on_parts.contains(&l.from) && d.role(&l.from).is_some_and(|x| x.access == Access::Czyta && !x.leader));
            if from_part_reader && !from_writer {
                let outgoing_ok = d.links.iter().filter(|l| l.from == role.id).all(|l| {
                    l.on == "nie-przeszlo" && d.role(&l.to).is_some_and(|x| x.for_each && x.access == Access::Zmienia)
                });
                if role.access == Access::Czyta && role.session.is_none() && outgoing_ok {
                    promote.push(role.id.clone());
                } else {
                    let name = &role.name;
                    r.push(tr!(
                        format!("Sesja „{name}” stoi w łańcuchu za sprawdzającym pojedynczej części, więc uruchomiłaby się osobno dla każdej części przed złączeniem. Jeśli ma sprawdzić całość raz po złączeniu wszystkich części, ustaw przy niej \"afterJoin\": true i \"access\": \"czyta\" (bez forEach). Jeśli ma sprawdzać każdą część osobno, połącz ją prosto od autora."),
                        format!("The session \"{name}\" stands after a per-part reviewer, so it would run separately for every part before joining. To check the joined whole once after all parts are joined, set \"afterJoin\": true and \"access\": \"czyta\" (without forEach). To check each part separately, link it directly from the author.")
                    ));
                }
            } else if from_writer && role.access == Access::Czyta && looks_like_whole_check(role) {
                let name = &role.name;
                r.push(tr!(
                    format!("Sesja „{name}” ma sprawdzać całość, ale stoi na drodze pojedynczej części, więc zobaczyłaby tylko jedną kopię przed złączeniem. Zostaw osobną sesję sprawdzającą każdą część, a dla sprawdzenia całości po złączeniu dodaj sesję z \"afterJoin\": true (\"access\": \"czyta\")."),
                    format!("The session \"{name}\" is meant to check the whole, but it sits on a single part's path and would only see one copy before joining. Keep a separate per-part reviewer, and add a role with \"afterJoin\": true (\"access\": \"czyta\") to check the joined whole.")
                ));
            }
        }
        for id in promote {
            if let Some(role) = d.roles.iter_mut().find(|x| x.id == id) {
                role.after_join = true;
            }
        }
    }
    for role in d.roles.iter().filter(|x| x.after_join) {
        let name = &role.name;
        if !d.is_swarm() {
            r.push(tr!(
                format!("Sesja „{name}” ma afterJoin: true, ale w tym workflow nie ma części (forEach: true)."),
                format!("The session \"{name}\" has afterJoin: true, but this workflow has no parts (forEach: true).")
            ));
        }
        if role.access != Access::Czyta || role.for_each || role.leader || role.pick || d.start.contains(&role.id) {
            r.push(tr!(
                format!("Sesja „{name}” sprawdza całość po złączeniu (afterJoin), więc ma access: czyta, nie ma forEach, leader ani pick i nie stoi w start."),
                format!("The session \"{name}\" checks the joined whole (afterJoin), so it needs access: czyta, none of forEach/leader/pick, and must not be in start.")
            ));
        }
        for l in d.links.iter().filter(|l| l.from == role.id) {
            let valid_back = l.on == "nie-przeszlo" && d.role(&l.to).is_some_and(|x| x.for_each && x.access == Access::Zmienia);
            if !valid_back {
                r.push(tr!(
                    format!("Sesja „{name}” sprawdza całość po złączeniu (afterJoin), więc może odsyłać tylko wynikiem „nie-przeszlo” do autora z forEach."),
                    format!("The session \"{name}\" checks the joined whole (afterJoin), so it may only link back with \"nie-przeszlo\" to a forEach author.")
                ));
            }
        }
    }
}

/// Work done in several versions always meets a session that chooses one of them: without
/// that all of them would be joined.
fn versions(d: &Definition, r: &mut Reader) {
    let mut chosen: BTreeSet<&str> = BTreeSet::new();
    for author in d.roles.iter().filter(|x| x.versions.is_some()) {
        let name = &author.name;
        if !author.for_each || author.access != Access::Zmienia {
            r.push(tr!(
                format!("Sesja „{name}” ma robić kilka wersji (versions), więc musi mieć forEach: true i access: zmienia."),
                format!("The session \"{name}\" makes several versions, so it needs forEach: true and access: zmienia.")
            ));
            continue;
        }
        let (mut seen, mut open) = (BTreeSet::from([author.id.as_str()]), vec![author.id.as_str()]);
        let mut choosing: BTreeSet<&str> = BTreeSet::new();
        while let Some(at) = open.pop() {
            for on in d.results(at) {
                let next: Vec<&Link> = d.links.iter().filter(|l| l.from == at && l.on == on).collect();
                let picks: Vec<&str> = next.iter().filter(|l| d.role(&l.to).is_some_and(|x| x.pick)).map(|l| l.to.as_str()).collect();
                choosing.extend(&picks);
                let lost = next.is_empty() || next.iter().any(|l| d.is_back(l) || l.split);
                if lost || !picks.is_empty() && (next.len() > 1 || choosing.len() > 1) {
                    let who = d.role(at).map_or(at, |x| &x.name);
                    r.push(tr!(
                        format!("Wersje od „{name}” muszą spotkać się u jednej sesji, która wybiera (pick: true). Wynik „{on}” od „{who}” musi iść do niej, i tylko do niej, albo do sesji po drodze."),
                        format!("The versions of \"{name}\" have to meet at one session that chooses (pick: true). The result \"{on}\" of \"{who}\" has to go to it and nowhere else, or to a session on the way.")
                    ));
                }
                open.extend(next.iter().map(|l| l.to.as_str()).filter(|to| !picks.contains(to) && seen.insert(to)));
            }
        }
        chosen.append(&mut choosing);
    }
    for role in d.roles.iter().filter(|x| x.pick) {
        let name = &role.name;
        if role.access != Access::Czyta || role.for_each || role.leader || d.start.contains(&role.id) {
            r.push(tr!(
                format!("Sesja „{name}” wybiera jedną z wersji (pick), więc ma access: czyta, nie ma forEach ani leader i nie stoi w start."),
                format!("The session \"{name}\" chooses one of the versions (pick), so it has access: czyta, neither forEach nor leader, and is not in start.")
            ));
        } else if !chosen.contains(role.id.as_str()) {
            r.push(tr!(
                format!("Sesja „{name}” ma wybierać (pick), ale nie dochodzi do niej żadna praca robiona w kilku wersjach (versions)."),
                format!("The session \"{name}\" is to choose (pick), but no work done in several versions gets to it.")
            ));
        }
    }
}

/// A session that is open already is only one, and stays on its account.
fn open_sessions(d: &Definition, r: &mut Reader) {
    let (on_parts, mut seen) = (d.on_parts(), BTreeSet::new());
    for (role, session) in d.roles.iter().filter_map(|x| Some((x, x.session.as_ref()?))) {
        let name = &role.name;
        if !seen.insert(session) {
            r.push(tr!(
                format!("Otwarta sesja „{session}” jest w tym workflow dwa razy. Połącz te zadania w jedno."),
                format!("The open session \"{session}\" is in this workflow twice. Make one of these tasks.")
            ));
        }
        if !role.relay.is_empty() {
            r.push(tr!(
                format!("Sesja „{name}” jest już otwarta (session), więc nie zmieni konta. Usuń relay."),
                format!("The session \"{name}\" is open already (session), so it does not change its account. Remove relay.")
            ));
        }
        if on_parts.contains(role.id.as_str()) {
            r.push(tr!(
                format!("Sesja „{name}” jest już otwarta (session), a części robione obok siebie potrzebują osobnych sesji. Może dzielić pracę przed nimi albo robić sprawy po kolei, bez forEach."),
                format!("The session \"{name}\" is open already (session), and parts made side by side need sessions of their own. It can divide the work before them, or do cases one after another without forEach.")
            ));
        }
    }
}

/// The session that hands out tasks begins the work and only looks at the code.
fn hands_out(d: &mut Definition, r: &mut Reader) {
    let leaders: Vec<Role> = d.roles.iter().filter(|x| x.leader).cloned().collect();
    let Some(l) = leaders.first() else { return };
    let name = &l.name;
    if leaders.len() > 1 {
        r.push(tr!("Zadania może rozdawać tylko jedna sesja (leader).", "Only one session can hand out tasks (leader).").into());
    }
    if l.access == Access::Zmienia || l.for_each {
        r.push(tr!(
            format!("Sesja „{name}” rozdaje zadania, więc sama nie zmienia kodu: daj jej access: czyta i usuń forEach."),
            format!("The session \"{name}\" hands out tasks, so it does not change code itself: give it access: czyta and remove forEach.")
        ));
    }
    if d.start.is_empty() {
        d.start = vec![l.id.clone()];
    }
    if d.start != [l.id.clone()] {
        r.push(tr!(
            format!("Pracę zaczyna sesja, która rozdaje zadania. W start zostaw tylko „{}”.", l.id),
            format!("The session that hands out tasks begins the work. Leave only \"{}\" in start.", l.id)
        ));
    }
    if d.task_targets().iter().all(|t| t.id == l.id) {
        r.push(tr!(
            format!("Sesja „{name}” nie ma komu dawać zadań. Dodaj połączenie od niej z \"on\": \"{TASK}\"."),
            format!("The session \"{name}\" has nobody to give tasks to. Add a link from it with \"on\": \"{TASK}\".")
        ));
    } else if d.task_targets().iter().any(|t| t.id == l.id) {
        r.push(tr!(format!("Sesja „{name}” nie może dawać zadań sama sobie."), format!("The session \"{name}\" cannot give tasks to itself.")));
    }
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

    /// Cards the owner has already seen must not ask for a new click after an update of Desk.
    #[test]
    fn an_old_definition_keeps_its_hash() {
        assert_eq!(parse(&bugs()).unwrap().hash(), "4981e64bb302d13dba580edf7a31018a0d3d1cb34ba714af2d121ef7050fa63a");
    }

    fn with_relay(relay: Value) -> Value {
        let mut v = bugs();
        v["roles"][0]["relay"] = relay;
        v
    }

    #[test]
    fn relief_accounts_come_in_order() {
        let d = parse(&with_relay(json!([{"account": "firma2", "model": "opus"}, {"agent": "codex"}]))).unwrap();
        let role = &d.roles[0];
        assert_eq!(role.seats().iter().map(Seat::key).collect::<Vec<_>>(), ["claude/", "claude/firma2", "codex/"]);
        let (second, third) = (role.at(1), role.at(2));
        assert_eq!((second.account.as_deref(), second.model.as_deref()), (Some("firma2"), Some("opus")));
        assert_eq!((&second.task, &second.copy, second.id.as_str()), (&role.task, &role.copy, "szuka"));
        assert_eq!((third.agent.as_str(), third.account.as_deref()), ("codex", None));
        assert_eq!(role.at(0), *role);
        assert_eq!(role.at(9), *role, "a seat that is gone leads back to the first one");
        assert_eq!(parse(&serde_json::to_value(&d).unwrap()).unwrap(), d);
    }

    #[test]
    fn the_limit_is_ninety_percent_unless_said_otherwise() {
        assert_eq!(parse(&bugs()).unwrap().limit_at, 90);
        let mut v = bugs();
        v["limitAt"] = json!(75);
        let d = parse(&v).unwrap();
        assert_eq!(d.limit_at, 75);
        assert_eq!(parse(&serde_json::to_value(&d).unwrap()).unwrap(), d);
    }

    #[test]
    fn a_start_hour_is_read() {
        let start = |v: Value| {
            let mut d = bugs();
            d["startAt"] = v;
            parse(&d).unwrap().start_at.unwrap()
        };
        assert_eq!(start(json!({"at": "23:00", "daily": true})), StartAt { at: "23:00".into(), daily: true });
        assert_eq!(start(json!("23:00")), StartAt { at: "23:00".into(), daily: false });
        assert_eq!(parse(&bugs()).unwrap().start_at, None);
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
        type Mistake = (fn(&mut Value), &'static str);
        let cases: Vec<Mistake> = vec![
            (|v| v["roles"][0]["agent"] = json!("cursor"), "Sesja „Szuka”: agent „cursor” nie może brać udziału. Wybierz claude, codex albo gemini."),
            (|v| v["links"][0]["to"] = json!("naprawa"), "Połączenie z „szuka” prowadzi do „naprawa”, a takiej sesji nie ma. Są: szuka, naprawia, sprawdza."),
            (|v| v["links"][0]["from"] = json!("szukacz"), "Połączenie zaczyna się w „szukacz”, a takiej sesji nie ma. Są: szuka, naprawia, sprawdza."),
            (|v| v["roles"][1]["copy"] = json!("Odłożone 1"), "Sesja „Naprawia”: kopia nie może się nazywać „odlozone-1”, bo tak Desk nazywa gałęzie z odłożonymi zmianami. Wybierz inną nazwę."),
            (|v| v["roles"][0]["kolor"] = json!("red"), "Pole „kolor” nie jest znane w tym miejscu. Zobacz workflow_guide."),
            (|v| v["limitSwitch"] = json!({"at": 90}), "Pola „limitSwitch” nie ma. Kolejne konta wpisz w „relay” przy sesji, a próg w „limitAt”. Zobacz workflow_guide."),
            (|v| v["roles"][0]["accounts"] = json!(["a"]), "Pola „accounts” nie ma. Kolejne konta wpisz w „relay” przy sesji, a próg w „limitAt”. Zobacz workflow_guide."),
            (|v| v["roles"][0]["relay"] = json!([{"agent": "codex"}, {"agent": "codex"}]), "Sesja „Szuka”: to samo konto jest w kolejce dwa razy."),
            (|v| v["roles"][0]["relay"] = json!([{}]), "Sesja „Szuka”: to samo konto jest w kolejce dwa razy."),
            (|v| v["roles"][0]["relay"] = json!([{"agent": "cursor"}]), "Sesja „Szuka”: agent „cursor” nie może brać udziału. Wybierz claude, codex albo gemini."),
            (|v| v["roles"][0]["relay"] = json!((0..8).map(|n| json!({"account": format!("k{n}")})).collect::<Vec<_>>()), "Sesja „Szuka”: w kolejce może być najwyżej 7 kolejnych kont."),
            (|v| v["limitAt"] = json!(0), "Pole „limitAt” musi być liczbą od 1 do 97."),
            (|v| v["limitAt"] = json!(100), "Pole „limitAt” musi być liczbą od 1 do 97."),
            (|v| v["startAt"] = json!("25:00"), "Godzina startu „25:00” jest nieprawidłowa. Podaj ją jako GG:MM."),
            (|v| v["startAt"] = json!({"daily": true}), "Godzina startu „” jest nieprawidłowa. Podaj ją jako GG:MM."),
            (|v| v["roles"][1]["forEach"] = json!("tak"), "Pole „forEach” musi mieć wartość true albo false."),
            (|v| { v["start"] = json!(["szuka"]); v["roles"][1]["forEach"] = json!(true); v["links"][1]["to"] = json!("szuka"); },"Sesja „Naprawia” zmienia kod w osobnej części, więc wynik „ok” musi iść do innej sesji, która tę część sprawdzi. Dodaj takie połączenie."),
            (|v| v["tests"] = json!(["a\nb"]), "Pole „tests” to najwyżej 5 poleceń, każde w jednym wierszu."),
            (|v| v["tasks"] = json!([{"title": "Koszyk"}]), "Zadania z „tasks” musi robić jakaś sesja z forEach: true, a takiej nie ma."),
            (|v| v["roles"][0]["leader"] = json!(true), "Sesja „Szuka” nie ma komu dawać zadań. Dodaj połączenie od niej z \"on\": \"zadanie\"."),
            (|v| { v["roles"][1]["leader"] = json!(true); v["start"] = json!(["naprawia"]); }, "Sesja „Naprawia” rozdaje zadania, więc sama nie zmienia kodu: daj jej access: czyta i usuń forEach."),
            (|v| { v["roles"][0]["leader"] = json!(true); v["start"] = json!(["szuka", "sprawdza"]); }, "Pracę zaczyna sesja, która rozdaje zadania. W start zostaw tylko „szuka”."),
            (|v| { v["roles"][0]["leader"] = json!(true); v["roles"][2]["leader"] = json!(true); }, "Zadania może rozdawać tylko jedna sesja (leader)."),
            (|v| v["maxTasks"] = json!(500), "Pole „maxTasks” musi być liczbą od 1 do 100."),
            (|v| v["roles"][1]["versions"] = json!(9), "Pole „versions” musi być liczbą od 2 do 5."),
            (|v| v["roles"][1]["versions"] = json!(3), "Sesja „Naprawia” ma robić kilka wersji (versions), więc musi mieć forEach: true i access: zmienia."),
            (|v| { v["roles"][1]["versions"] = json!(3); v["roles"][1]["forEach"] = json!(true); }, "Wersje od „Naprawia” muszą spotkać się u jednej sesji, która wybiera (pick: true). Wynik „ok” od „Sprawdza” musi iść do niej, i tylko do niej, albo do sesji po drodze."),
            (|v| v["roles"][2]["pick"] = json!(true), "Sesja „Sprawdza” ma wybierać (pick), ale nie dochodzi do niej żadna praca robiona w kilku wersjach (versions)."),
            (|v| v["roles"][0]["pick"] = json!(true), "Sesja „Szuka” wybiera jedną z wersji (pick), więc ma access: czyta, nie ma forEach ani leader i nie stoi w start."),
            (|v| { v["roles"][0]["session"] = json!("sklep-2"); v["roles"][2]["session"] = json!("sklep-2"); }, "Otwarta sesja „sklep-2” jest w tym workflow dwa razy. Połącz te zadania w jedno."),
            (|v| { v["roles"][0]["session"] = json!("sklep-2"); v["roles"][0]["relay"] = json!([{"agent": "codex"}]); }, "Sesja „Szuka” jest już otwarta (session), więc nie zmieni konta. Usuń relay."),
            (|v| { v["roles"][2]["session"] = json!("sklep-2"); v["roles"][1]["forEach"] = json!(true); }, "Sesja „Sprawdza” jest już otwarta (session), a części robione obok siebie potrzebują osobnych sesji. Może dzielić pracę przed nimi albo robić sprawy po kolei, bez forEach."),
            (|v| v["main"] = json!("scal-po-sprawdzeniu"), "Desk nie umie jeszcze sam scalać do main. Zmiany poczekają na właściciela."),
            (|v| v["roles"][0]["task"] = json!("  "), "Sesja „Szuka” nie ma opisu zadania (task)."),
            (|v| v["end"] = json!({"at": "25:00"}), "Godzina końca „25:00” jest nieprawidłowa. Podaj ją jako GG:MM."),
            (|v| v["name"] = json!(""), "Workflow nie ma nazwy (name)."),
            (|v| v["roles"] = json!([]), "Workflow nie ma żadnej sesji (roles)."),
            (|v| v["roles"][1]["id"] = json!("szuka"), "Dwie sesje mają ten sam identyfikator „szuka”."),
            (|v| v["stuck"] = json!("czekaj"), "Pole „stuck” może mieć wartość: odloz, zapytaj, zdecyduj."),
            (|v| v["maxSessions"] = json!(40), "Pole „maxSessions” musi być liczbą od 1 do 12."),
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

    fn led() -> Value {
        json!({
            "name": "Z podziałem",
            "roles": [
                {"id": "dzieli", "name": "Dzieli", "agent": "claude", "task": "Podziel.", "leader": true},
                {"id": "robi", "name": "Robi", "agent": "codex", "task": "Zrób.", "access": "zmienia", "forEach": true},
                {"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Sprawdź."}
            ],
            "links": [
                {"from": "dzieli", "to": "robi", "on": "zadanie"},
                {"from": "robi", "to": "sprawdza"},
                {"from": "sprawdza", "to": "robi", "on": "nie-przeszlo"},
                {"from": "sprawdza", "to": "dzieli"}
            ]
        })
    }

    #[test]
    fn a_session_that_hands_out_tasks_begins_and_does_not_report_them() {
        let d = parse(&led()).unwrap();
        assert_eq!((d.start.as_slice(), d.results("dzieli"), d.max_tasks), (["dzieli".to_string()].as_slice(), vec!["ok".to_string()], 20));
        assert_eq!(d.task_targets().iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["robi"]);
        assert!(d.warnings()[0].contains("najwyżej 20 zadań"), "{:?}", d.warnings());
        assert_eq!(parse(&serde_json::to_value(&d).unwrap()).unwrap(), d);
    }

    #[test]
    fn several_versions_meet_at_one_session_that_chooses() {
        let mut v = led();
        v["roles"][1]["versions"] = json!(3);
        v["roles"][1]["relay"] = json!([{"agent": "claude"}]);
        v["roles"].as_array_mut().unwrap().push(json!({"id": "wybiera", "name": "Wybiera", "agent": "claude", "task": "Wybierz.", "pick": true}));
        v["links"][3] = json!({"from": "sprawdza", "to": "wybiera"});
        let d = parse(&v).unwrap();
        assert_eq!((d.roles[1].versions, d.roles[3].pick), (Some(3), true));
        assert!(d.warnings().iter().any(|w| w.contains("w 3 wersjach, więc zużyje około 3 razy tyle limitu")), "{:?}", d.warnings());
        assert_eq!(parse(&serde_json::to_value(&d).unwrap()).unwrap(), d);
        // Straight from the author is fine too, a second way next to it is not.
        v["links"][1] = json!({"from": "robi", "to": "wybiera"});
        v["links"].as_array_mut().unwrap().push(json!({"from": "robi", "to": "sprawdza"}));
        assert!(errors(&v)[0].contains("Wynik „ok” od „Robi” musi iść do niej, i tylko do niej"), "{:?}", errors(&v));
        v["links"].as_array_mut().unwrap().truncate(2);
        v["roles"].as_array_mut().unwrap().remove(2);
        parse(&v).unwrap();
    }

    #[test]
    fn tasks_are_checked_against_the_card() {
        let mut v = led();
        v["maxTasks"] = json!(3);
        let d = parse(&v).unwrap();
        let task = |title: &str, files: &[&str], after: &[u32]| Task { title: title.into(), files: files.iter().map(|f| (*f).into()).collect(), after: after.to_vec(), ..Task::default() };
        let ok = d.check_tasks(vec![task("Ekran", &["./src//cart/", "src/**/*.ts"], &[1])], &["Koszyk"]).unwrap();
        assert_eq!((ok[0].to.as_str(), ok[0].files.as_slice()), ("robi", ["src/cart".to_string(), "src".into()].as_slice()));
        let e = |t: Task| d.check_tasks(vec![t], &["Koszyk"]).unwrap_err();
        assert_eq!(e(task("koszyk!", &["a"], &[])), ["Zadanie „koszyk!” już jest na liście. Dodaj tylko nowe."]);
        assert!(e(task("Ekran", &[], &[]))[0].starts_with("Zadanie „Ekran” zmienia kod. Wpisz w „files”"));
        assert_eq!(e(task("Ekran", &["../inny"], &[]))[0], "Zadanie „Ekran”: „../inny” nie jest ścieżką w tym projekcie.");
        assert_eq!(e(task("Ekran", &["a"], &[2])), ["Zadanie „Ekran” ma numer 2, więc w „after” mogą być tylko numery wcześniejszych zadań."]);
        assert_eq!(e(Task { to: "sprawdza".into(), ..task("Ekran", &["a"], &[]) }), ["Zadanie „Ekran”: w „to” wpisz sesję, która je zrobi. Do wyboru: robi."]);
        let many = ["B", "C", "D"].map(|t| task(t, &["a"], &[])).to_vec();
        assert_eq!(d.check_tasks(many, &["A"]).unwrap_err(), ["Zadań może być najwyżej 3, a jest ich już 1. Możesz dodać 2, nie 3."]);
    }

    #[test]
    fn the_same_place_is_known_in_every_spelling() {
        for (a, b, same) in [("src", "src/cart.ts", true), ("src/cart.ts", "src/cart.ts", true), ("src/cart", "src/cart2", false), ("", "x", true), ("a/b", "a/c", false)] {
            assert_eq!((overlap(a, b), overlap(b, a)), (same, same), "{a} {b}");
        }
        assert_eq!((clean_path("."), clean_path("/etc"), clean_path("src\\a")), (Some(String::new()), None, Some("src/a".into())));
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
    fn the_guide_examples_are_valid_definitions() {
        let text = crate::flow::guide::guide();
        let examples: Vec<Definition> = text
            .split("```json")
            .skip(1)
            .map(|rest| parse(&serde_json::from_str(rest.split("```").next().unwrap()).unwrap()).unwrap())
            .collect();
        let [rounds, swarm] = examples.as_slice() else { panic!("{} examples", examples.len()) };
        assert!(rounds.loops() && !rounds.is_swarm());
        assert!(swarm.is_swarm() && swarm.tasks.len() == 2 && swarm.max_sessions == 2);
    }

    #[test]
    fn slugs_drop_polish_letters_and_punctuation() {
        assert_eq!(slug("Nie przeszło!"), "nie-przeszlo");
        assert_eq!(slug("  ŻÓŁĆ / 2  "), "zolc-2");
        assert_eq!(slug("…"), "");
    }
}
