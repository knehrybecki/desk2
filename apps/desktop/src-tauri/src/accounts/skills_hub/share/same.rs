//! Keeping the others the same as Claude, after one consent and without another click.
//!
//! What it may touch: only skills and connections of the person, never those of a project (`links::sources` and
//! `skills::sources` do not know them). It adds what is missing, changes what Desk itself wrote and nobody has changed
//! since, and removes what Desk gave and Claude has lost. An entry of the person, something turned off, and something
//! taken back with „Undo” stay as they are. A key goes along only when the consent covers keys.
use super::*;

/// The one consent. Without it nothing is handed out by itself.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Same {
    /// It covers keys too, also those of connections that come later.
    pub keys: bool,
}

/// What a change of the consent takes the place of.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct Before { pub same: Option<Same>, pub left_out: BTreeSet<String> }

/// What Desk did by itself, by the names that the person knows.
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Names { pub given: BTreeSet<String>, pub changed: BTreeSet<String>, pub gone: BTreeSet<String> }

impl Names {
    /// Some agents write a name their own way, and it is still one connection.
    fn gone(&mut self, name: String) {
        let plain = |name: &str| name.to_ascii_lowercase().replace('-', "_");
        if !self.gone.iter().any(|other| plain(other) == plain(&name)) { self.gone.insert(name); }
    }

    pub fn is_empty(&self) -> bool { self.given.is_empty() && self.changed.is_empty() && self.gone.is_empty() }
}

/// An agent whose settings could not be changed. Never a key: the messages carry names and places only.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Trouble {
    pub agent: String,
    pub why: String,
    /// In how many looks in a row, up to `TELL_AFTER`: a file that is just being written is no trouble.
    #[serde(default)]
    pub times: u8,
}

const TELL_AFTER: u8 = 2;

impl Trouble {
    pub fn lasts(&self) -> bool { self.times >= TELL_AFTER }
    fn token(&self) -> String { format!("trouble {} {}", self.agent, self.why) }
}

fn held_token(id: &str) -> String { format!("held {id}") }
fn done_token(id: u64) -> String { format!("done {id}") }

pub(super) fn of_skill(folder: &str) -> String { format!("skill::{folder}") }
pub(super) fn of_link(id: &str) -> String { format!("link::{id}") }

/// What the window „Give” says about the time after it.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Keep {
    pub on: bool,
    /// The consent to keys, also those of connections that come later.
    pub keys: bool,
    /// Agents that the person left out.
    pub left: Vec<String>,
    /// Connections that the person left out.
    pub skipped: Vec<String>,
}

impl State {
    pub(super) fn before(&self) -> Before { Before { same: self.same.clone(), left_out: self.left_out.clone() } }

    /// Every change of the consent goes through here.
    pub(super) fn agree_to(&mut self, to: Option<Same>) {
        self.asked = true;
        self.off = to.is_none() && (self.off || self.same.is_some());
        // „Without keys” also ends the consents to single keys: a new key of theirs goes nowhere by itself.
        if to == Some(Same { keys: false }) && self.same != to {
            self.consents.clear();
            // „Undo” of something older must not bring them back.
            for op in self.done.iter_mut().chain(&mut self.by_itself) { op.consents.clear(); }
        }
        self.same = to;
    }

    /// Back to an earlier consent, but never to a wider one than there is now.
    pub(super) fn go_back(&mut self, was: Before) {
        self.same = match (self.same.take(), was.same) {
            (Some(now), Some(was)) => Some(Same { keys: now.keys && was.keys }),
            _ => None,
        };
        self.left_out = was.left_out;
    }

    pub(super) fn is_off(&self, item: &str, agent: &str) -> bool { self.hands_off.contains(&(item.into(), agent.into())) }

    /// The person decided about this for this agent: `off` means that Desk by itself leaves it alone.
    pub(super) fn decide(&mut self, item: &str, agent: &str, off: bool, op: &mut Op) {
        let one = (item.to_string(), agent.to_string());
        let was = self.hands_off.contains(&one);
        if was == off { return; }
        if off { self.hands_off.insert(one.clone()); } else { self.hands_off.remove(&one); }
        op.hands.push((one.0, one.1, was));
    }

    fn may_have_key(&self, same: &Same, source: &links::Source, agent: &str) -> bool {
        same.keys || self.consents.get(&source.spec.id()).is_some_and(|consent| consent.place == mcp_entry::place(&source.spec) && consent.agents.contains(agent))
    }
}

struct Lack<'a> { skills: Vec<&'a skills::Source>, links: Vec<&'a links::Source> }

/// What this agent does not have, without what it cannot have, what is turned off there and what the person decided about.
fn lacks<'a>(support: &Path, home: &Path, state: &State, agent: &str, all: &'a [skills::Source], connections: &'a [links::Source]) -> Result<Lack<'a>, String> {
    files::check(support, home, agent)?;
    let folders = skills::Folders::of(support, home, agent);
    let mut lack = Lack { skills: vec![], links: vec![] };
    for source in all.iter().filter(|source| source.claude) {
        if state.is_off(&of_skill(&source.folder), agent) || !folders.lack(&source.folder) { continue; }
        if rules::allows(support, home, agent, &source.skill)? { lack.skills.push(source); }
    }
    for source in connections.iter().filter(|source| source.claude) {
        let id = source.spec.id();
        if state.is_off(&of_link(&id), agent) || state.only_claude.contains(&id) || agent == "grok" && source.grok { continue; }
        if mcp_entry::lacks(support, home, &source.spec, agent)? && mcp_entry::refusal(&source.spec, agent).is_none() { lack.links.push(source); }
    }
    Ok(lack)
}

/// The person removed in the settings of the agent what Desk had put there. That is a decision too.
fn note_taken_out(support: &Path, home: &Path, state: &mut State, agent: &str, all: &[skills::Source], connections: &[links::Source]) -> Result<(), String> {
    let folders = skills::Folders::of(support, home, agent);
    let manifest = load_manifest(support)?;
    for source in all {
        if folders.taken_out(&manifest, &source.folder) { state.hands_off.insert((of_skill(&source.folder), agent.into())); }
    }
    for source in connections {
        // A file that cannot be read says nothing.
        if mcp_entry::taken_out(support, home, &source.spec, agent).unwrap_or(false) { state.hands_off.insert((of_link(&source.spec.id()), agent.into())); }
    }
    Ok(())
}

/// One look: everything that it needs besides the agent.
struct Look<'a> { support: &'a Path, home: &'a Path, same: Same, skills: &'a [skills::Source], links: &'a [links::Source] }

/// Brings one agent up to date. What failed is told, and the rest is done all the same.
fn bring(look: &Look, state: &State, agent: &str, op: &mut Op, held: &mut BTreeMap<String, String>) -> Result<(), String> {
    let (support, home) = (look.support, look.home);
    let lack = lacks(support, home, state, agent, look.skills, look.links)?;
    let mut problem = None;
    for source in lack.skills {
        let from = op.skills.len();
        if let Err(why) = skills::put(support, home, agent, source, true, op) { problem.get_or_insert(why); }
        if op.skills.len() > from {
            op.items.push((of_skill(&source.folder), agent.into()));
            op.news.given.insert(source.skill.name.clone());
        }
    }
    for source in lack.links {
        let id = source.spec.id();
        let key = state.may_have_key(&look.same, source, agent);
        if !key && mcp_entry::needs_key(&source.spec) {
            // The person has seen this one and said no to its key.
            if !state.known_links.contains(&id) { held.insert(id, source.spec.name.clone()); }
            continue;
        }
        let from = op.links.len();
        let done = mcp_entry::set(support, home, &source.spec, agent, &mcp_entry::Ask { enabled: true, key, replace: false, gentle: true }, &mut op.links);
        if op.links.len() > from {
            op.items.push((of_link(&id), agent.into()));
            let new = op.links[from..].iter().any(mcp_entry::Change::is_new);
            if new { op.news.given.insert(source.spec.name.clone()); } else { op.news.changed.insert(source.spec.name.clone()); }
        }
        if let Err(why) = done { problem.get_or_insert(why); }
    }
    // Without the file of Claude there is no telling what is gone from it.
    if home.join(".claude.json").is_file() {
        let known: Vec<&McpSpec> = look.links.iter().map(|source| &source.spec).collect();
        for (name, _) in mcp_entry::left_behind(support, home, agent, &known)? {
            let from = op.links.len();
            if let Err(why) = mcp_entry::drop_left(support, home, agent, &name, &mut op.links) { problem.get_or_insert(why); }
            if op.links.len() > from { op.news.gone(name); }
        }
    }
    problem.map_or(Ok(()), Err)
}

/// What a look came to.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Outcome {
    /// There is something the person has not been told.
    pub news: bool,
    /// Something could not be done now and is worth another try later.
    pub again: bool,
}

/// On the start of Desk, when something changed in Claude, and when the screen opens.
/// `here`: agents on this computer, so one installed later gets the same as the others.
pub(crate) fn run(support: &Path, home: &Path, here: &[&str]) -> Result<Outcome, String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        if state.off || !home.join(".claude").is_dir() { return Ok(Outcome::default()); }
        let Some(same) = state.same.clone() else {
            // Nothing new without the consent. Only links to skills that the person gave one by one follow their plugin.
            files::check_claude(home)?;
            let tidy = skills::refresh(support, home)?;
            return if tidy.problems.is_empty() { Ok(Outcome::default()) } else { Err(tidy.problems.into_iter().map(|(_, why)| why).collect::<Vec<_>>().join(" ")) };
        };
        let before = serde_json::to_string(&state).map_err(|e| e.to_string())?;
        let mut trouble: Vec<(String, String)> = Vec::new();
        let mut held = BTreeMap::new();
        let mut op = Op::default();
        if let Err(why) = files::check_claude(home) {
            trouble.push(("claude".into(), why));
        } else {
            let (all, connections) = (skills::sources(support, home)?, links::sources(support, home)?);
            let mine: Vec<&str> = here.iter().copied().filter(|agent| !state.left_out.contains(*agent)).collect();
            // Before the links are tidied: that forgets the ones that somebody else has changed.
            for agent in &mine { note_taken_out(support, home, &mut state, agent, &all, &connections)?; }
            let tidy = skills::refresh(support, home)?;
            for folder in tidy.gone { op.news.gone(folder); }
            trouble.extend(tidy.problems);
            let look = Look { support, home, same, skills: &all, links: &connections };
            for agent in mine {
                if let Err(why) = bring(&look, &state, agent, &mut op, &mut held) { trouble.push((agent.into(), why)); }
            }
        }
        let mut agents = BTreeSet::new();
        trouble.retain(|(agent, _)| agents.insert(agent.clone()));
        let earlier = std::mem::take(&mut state.trouble);
        state.trouble = trouble.into_iter().map(|(agent, why)| {
            let times = earlier.iter().find(|old| old.agent == agent && old.why == why).map_or(0, |old| old.times);
            Trouble { agent, why, times: (times + 1).min(TELL_AFTER) }
        }).collect();
        state.held = held;
        if !op.is_empty() || !op.news.is_empty() {
            state.last += 1;
            op.id = state.last;
            op.at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
            state.by_itself.push(op);
            state.join_old();
        }
        state.forget_told();
        if serde_json::to_string(&state).map_err(|e| e.to_string())? != before { state.write(support)?; }
        Ok(Outcome { news: !state.untold().is_empty(), again: !state.trouble.is_empty() })
    })
}

impl State {
    fn tokens(&self) -> BTreeSet<String> {
        self.by_itself.iter().map(|op| done_token(op.id))
            .chain(self.trouble.iter().filter(|trouble| trouble.lasts()).map(Trouble::token))
            .chain(self.held.keys().map(|id| held_token(id))).collect()
    }

    fn untold(&self) -> BTreeSet<String> { self.tokens().difference(&self.told).cloned().collect() }

    /// Only the last few have an „Undo” of their own. What is older joins the consent it came of, so that taking the
    /// consent back still takes back all of it.
    fn join_old(&mut self) {
        while self.by_itself.len() > KEPT {
            let old = self.by_itself.remove(0);
            let Some(consent) = self.done.iter_mut().rev().find(|op| op.was.is_some() && op.id < old.id) else { continue };
            // The first change of an entry knows what stood there before Desk, and that is enough.
            for change in old.links { if !consent.links.iter().any(|other| other.same_place(&change)) { consent.links.push(change); } }
            for skill in old.skills { if !consent.skills.contains(&skill) { consent.skills.push(skill); } }
            for item in old.items { if !consent.items.contains(&item) { consent.items.push(item); } }
        }
    }

    /// What has ended may be told again when it comes back.
    fn forget_told(&mut self) {
        let now = self.tokens();
        self.told.retain(|token| now.contains(token));
    }
}

/// The switch on the screen, and the answer to the question of Desk. Turning it on or adding keys is a change that „Undo”
/// takes back together with everything that came of it; turning it off changes nothing at the agents.
pub(crate) fn set(support: &Path, home: &Path, here: &[&str], on: bool, keys: bool) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        let was = state.before();
        let wider = on && was.same.as_ref().is_none_or(|same| keys && !same.keys);
        if on && !keys {
            files::check_claude(home)?;
            // The person sees these now and says no to their keys. Only one that comes later is worth a question.
            let keyed: Vec<String> = links::sources(support, home)?.iter().filter(|source| source.claude && mcp_entry::needs_key(&source.spec)).map(|source| source.spec.id()).collect();
            state.known_links.extend(keyed);
        }
        state.agree_to(on.then_some(Same { keys }));
        if wider { state.remember(Op { was: Some(was), ..Op::default() }); }
        state.write(support)
    })?;
    if on { run(support, home, here)?; }
    Ok(())
}

/// The question that Desk asks once by itself.
#[derive(Debug, PartialEq, Serialize)]
pub struct Question {
    /// Those who lack something, and how much of it there is.
    pub agents: Vec<String>,
    pub skills: usize,
    pub links: usize,
    /// One of the connections uses a key.
    pub keys: bool,
}

fn question(support: &Path, home: &Path, state: &State, here: &[&str]) -> Result<Option<Question>, String> {
    files::check_claude(home)?;
    let (all, connections) = (skills::sources(support, home)?, links::sources(support, home)?);
    let mut found = Question { agents: vec![], skills: 0, links: 0, keys: false };
    let (mut folders, mut ids) = (BTreeSet::new(), BTreeSet::new());
    for agent in here {
        // One that cannot be read now does not stop the question about the others.
        let Ok(lack) = lacks(support, home, state, agent, &all, &connections) else { continue };
        if lack.skills.is_empty() && lack.links.is_empty() { continue; }
        found.agents.push(agent.to_string());
        folders.extend(lack.skills.iter().map(|source| source.folder.clone()));
        for source in lack.links {
            found.keys |= mcp_entry::needs_key(&source.spec);
            ids.insert(source.spec.id());
        }
    }
    (found.skills, found.links) = (folders.len(), ids.len());
    Ok((!found.agents.is_empty()).then_some(found))
}

/// One thing that Desk did by itself.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deed {
    pub id: u64,
    /// Seconds since 1970.
    pub at: u64,
    pub token: String,
    pub given: Vec<String>,
    pub changed: Vec<String>,
    pub gone: Vec<String>,
    /// A skill that is gone from Claude cannot be brought back: there is nothing to link to.
    pub undo: bool,
}

pub(super) fn deed(op: &Op) -> Deed {
    let list = |names: &BTreeSet<String>| names.iter().cloned().collect();
    Deed { id: op.id, at: op.at, token: done_token(op.id), given: list(&op.news.given), changed: list(&op.news.changed), gone: list(&op.news.gone), undo: !op.is_empty() }
}

/// Said once, with the token by which the window tells that it was shown.
#[derive(Debug, Serialize)]
pub struct Said { pub token: String, pub agent: Option<String>, pub text: String }

#[derive(Debug, Serialize)]
pub struct News {
    pub ask: Option<Question>,
    pub done: Vec<Deed>,
    pub trouble: Vec<Said>,
    /// Names of connections that wait for a consent to their key.
    pub held: Vec<Said>,
}

/// What the person has not been told yet. `seen`: tokens of what the window has just shown.
pub(crate) fn news(support: &Path, home: &Path, here: &[&str], may_ask: bool, seen: &[String]) -> Result<News, String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        let fresh = state.untold();
        let shown: Vec<String> = seen.iter().filter(|token| fresh.contains(*token)).cloned().collect();
        if !shown.is_empty() {
            state.told.extend(shown);
            state.write(support)?;
        }
        let fresh = state.untold();
        let is_new = |token: &String| fresh.contains(token);
        Ok(News {
            // A question that cannot be asked now is asked later.
            ask: if may_ask && !state.asked && state.same.is_none() { question(support, home, &state, here).unwrap_or(None) } else { None },
            done: state.by_itself.iter().map(deed).filter(|deed| is_new(&deed.token)).collect(),
            trouble: state.trouble.iter().map(|trouble| Said { token: trouble.token(), agent: Some(trouble.agent.clone()), text: trouble.why.clone() }).filter(|said| is_new(&said.token)).collect(),
            held: state.held.iter().map(|(id, name)| Said { token: held_token(id), agent: None, text: name.clone() }).filter(|said| is_new(&said.token)).collect(),
        })
    })
}
