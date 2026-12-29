//! „Give the others the same as Claude”: who has what, giving it with one click, and taking exactly that back.
//!
//! What „Undo” takes back: the last thing a person changed on this screen in what agents have, whether with the big button,
//! with the strip about a new connection, with a single switch, or by adding a connection. A click that changed nothing,
//! also because saving failed, is not a change, and the window that shows it has nothing to undo. The window names the
//! change it means by its number: when there is a newer one, nothing is undone.
//!
//! What Desk does by itself („Keep them the same”, `same.rs`) never stands in the place of something the person did. It
//! has an „Undo” of its own, one for each time. Only taking back the consent takes back all that came of it too.
//! Whatever is taken back stays so: Desk does not hand the same thing out by itself again.
use super::*;
mod links;
mod rules;
mod same;
mod skills;
mod watch;
pub(crate) use same::{Keep, News, news, run, set};
pub(crate) use watch::watch;
use same::{Before, Deed, Names, Same, Trouble, of_link, of_skill};
pub(super) use rules::{codex_allows, codex_text, vibe_dir};

/// Agents that can take skills and servers from Claude, in the order of the screen.
pub(crate) const AGENTS: [&str; 6] = ["codex", "agy", "opencode", "mistral-vibe", "grok", "gemini"];
const STATE: &str = "share.json";
/// How many changes can be undone.
const KEPT: usize = 5;

/// A switch that Desk only has to move back.
#[derive(Clone, Serialize, Deserialize)]
struct Flip { kind: String, id: String, agent: String, was: bool }

/// What one click changed, and nothing else.
#[derive(Clone, Default, Serialize, Deserialize)]
struct Op {
    id: u64,
    /// Only of a click that changed the consent: how it was before.
    #[serde(default)]
    was: Option<Before>,
    /// Only of what Desk did by itself: when, in seconds since 1970, and to what.
    #[serde(default)]
    at: u64,
    #[serde(default)]
    news: Names,
    /// What was given to whom. After „Undo” Desk by itself leaves it alone.
    #[serde(default)]
    items: Vec<(String, String)>,
    /// What the person decided for whom, and whether Desk had to leave it alone before.
    #[serde(default)]
    hands: Vec<(String, String, bool)>,
    /// Links and copies that were put there: agent, its folder, folder of the skill.
    #[serde(default)]
    skills: Vec<(String, String, String)>,
    /// The same, taken away.
    #[serde(default)]
    taken: Vec<(String, String, String, ManagedSkill)>,
    /// agent, folder of a skill, and whether the settings of the agent allowed it before.
    #[serde(default)]
    rules: Vec<(String, String, bool)>,
    #[serde(default)]
    links: Vec<mcp_entry::Change>,
    #[serde(default)]
    flips: Vec<Flip>,
    /// connection, agent, and the place for which there was a consent to its key before.
    #[serde(default)]
    consents: Vec<(String, String, Option<String>)>,
    /// A connection that was only for Claude before.
    #[serde(default)]
    only: Option<String>,
    /// A connection that was added on the screen.
    #[serde(default)]
    added: Option<String>,
}

impl Op {
    /// A consent to one key is not a change: it goes together with an entry in the settings of an agent.
    fn is_empty(&self) -> bool {
        self.was.is_none() && self.skills.is_empty() && self.taken.is_empty() && self.rules.is_empty() && self.links.is_empty() && self.flips.is_empty() && self.added.is_none()
    }

    fn names(&self) -> Vec<String> {
        let plain = |id: &str| id.rsplit("::").find(|part| *part != "global").unwrap_or(id).to_string();
        let names: BTreeSet<String> = self.skills.iter().map(|(_, _, folder)| folder.clone())
            .chain(self.taken.iter().map(|(_, _, folder, _)| folder.clone()))
            .chain(self.rules.iter().map(|(_, folder, _)| folder.clone()))
            .chain(self.links.iter().map(|change| change.key.clone()))
            .chain(self.flips.iter().map(|flip| plain(flip.id.trim_end_matches("SKILL.md").trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(&flip.id))))
            .chain(self.added.clone()).collect();
        names.into_iter().collect()
    }
}

/// The person agreed that these agents get the key of a connection, at this place and no other.
#[derive(Clone, Default, Serialize, Deserialize)]
struct Consent { place: String, agents: BTreeSet<String> }

/// It can hold the key of an entry that was replaced, so that it can be put back. It never goes to the window.
#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    #[serde(default, rename = "changes")]
    done: Vec<Op>,
    /// The number of the last change.
    #[serde(default)]
    last: u64,
    /// The consent to keep the others the same as Claude. An earlier Desk asked only about new skills, and a consent to
    /// the key of one connection is about that one, so neither of them counts as this.
    #[serde(default)]
    same: Option<Same>,
    /// „Keep them the same” was turned off: Desk by itself touches nothing.
    #[serde(default)]
    off: bool,
    /// The person has answered, in whatever way. Desk does not ask again.
    #[serde(default)]
    asked: bool,
    /// Agents that the person left out in the window „Give”.
    #[serde(default)]
    left_out: BTreeSet<String>,
    /// What Desk by itself leaves alone, and at whom: turned off, removed there, or taken back.
    #[serde(default)]
    hands_off: BTreeSet<(String, String)>,
    /// What Desk did by itself. It can hold a key too, like `done`.
    #[serde(default)]
    by_itself: Vec<Op>,
    #[serde(default)]
    trouble: Vec<Trouble>,
    /// Connections that wait for a consent to their key: id and name.
    #[serde(default)]
    held: BTreeMap<String, String>,
    /// What the window has already said.
    #[serde(default)]
    told: BTreeSet<String>,
    /// Ids of connections that the person has already decided about.
    #[serde(default)]
    known_links: BTreeSet<String>,
    #[serde(default)]
    only_claude: BTreeSet<String>,
    #[serde(default)]
    consents: BTreeMap<String, Consent>,
}

impl State {
    fn read(support: &Path) -> Result<Self, String> {
        let text = read_optional_text(&support.join(STATE))?;
        if text.is_empty() { return Ok(Self::default()); }
        serde_json::from_str(&text).map_err(|_| "Nie można odczytać zapisu wspólnych skilli.".into())
    }

    fn write(&self, support: &Path) -> Result<(), String> {
        write_atomic(&support.join(STATE), &serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?)
    }

    fn consent(&mut self, id: &str, place: &str, agent: &str) {
        let consent = self.consents.entry(id.into()).or_default();
        if consent.place != place { *consent = Consent { place: place.into(), agents: BTreeSet::new() }; }
        consent.agents.insert(agent.into());
    }

    fn agree(&mut self, id: &str, place: &str, agent: &str, op: &mut Op) {
        let before = self.consents.get(id).filter(|consent| consent.agents.contains(agent)).map(|consent| consent.place.clone());
        if before.as_deref() == Some(place) { return; }
        op.consents.push((id.into(), agent.into(), before));
        self.consent(id, place, agent);
    }

    /// The place that the consent was for, if there was one.
    fn withdraw(&mut self, id: &str, agent: &str) -> Option<String> {
        let consent = self.consents.get_mut(id)?;
        let place = consent.agents.remove(agent).then(|| consent.place.clone());
        if consent.agents.is_empty() { self.consents.remove(id); }
        place
    }

    /// The number of the change, or nothing when nothing changed.
    fn remember(&mut self, mut op: Op) -> Option<u64> {
        if op.is_empty() { return None; }
        if op.id == 0 { self.last += 1; op.id = self.last; }
        let id = op.id;
        self.done.push(op);
        let old = self.done.len().saturating_sub(KEPT);
        self.done.drain(..old);
        Some(id)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRow {
    pub id: String,
    pub name: String,
    pub about: String,
    pub path: String,
    pub scripts: bool,
    /// "claude", "shared", "builtin", "grok" or "project".
    pub kind: &'static str,
    pub project: Option<String>,
    /// Claude uses it now.
    pub claude: bool,
    pub on: Vec<String>,
    /// Agents whose switch cannot be moved here.
    pub locked: Vec<String>,
    /// The whole text of a skill that comes with Desk.
    pub content: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// Agents on this computer, and those that are not.
    pub agents: Vec<String>,
    pub missing: Vec<String>,
    pub skills: Vec<SkillRow>,
    pub links: Vec<links::LinkRow>,
    /// Agents whose settings cannot be read.
    pub damaged: Vec<files::Damaged>,
    /// Names of what stays with Claude: connectors of its account, and plugins with more than skills.
    pub connectors: Vec<String>,
    pub plugins: Vec<String>,
    /// What „Undo” would take back now.
    pub undo: Option<Undo>,
    pub keep: bool,
    /// The consent covers keys.
    pub keys: bool,
    /// The person has already decided about it, one way or the other.
    pub asked: bool,
    /// The last thing that Desk did by itself.
    pub deed: Option<Deed>,
    /// Agents that could not be brought up to date, and are not `damaged`.
    pub trouble: Vec<Trouble>,
    /// Connections with a key that came to Claude later, when the consent does not cover keys.
    pub waiting: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Undo {
    pub id: u64,
    pub names: Vec<String>,
}

/// One connection of a click on „Give”.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    pub id: String,
    /// What the person saw, so that a change in the meantime does not get their consent.
    pub place: String,
    pub key: bool,
    /// Agents where the settings of Claude take the place of their own.
    pub replace: Vec<String>,
}

/// What one agent got.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Given {
    pub agent: String,
    pub skills: usize,
    pub links: usize,
    pub error: Option<String>,
    /// The settings file that could not be changed, for „Show the file”.
    pub file: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Done {
    pub rows: Vec<Given>,
    /// The number of this change for „Undo”; nothing when nothing was saved.
    pub undo: Option<u64>,
}

/// Agents whose program is on this computer.
pub(crate) fn installed() -> Vec<&'static str> {
    AGENTS.into_iter().filter(|id| {
        let entry = if *id == "agy" { "antigravity" } else { *id };
        crate::agent_catalog::CATALOG.iter().find(|agent| agent.id == entry).is_some_and(|agent| crate::agents::which(agent.cmd).is_some())
    }).collect()
}

fn known(agent: &str) -> Result<&'static str, String> {
    AGENTS.into_iter().find(|id| *id == agent).ok_or_else(|| "Ten agent nie ma obsługiwanej ścieżki zapisu konfiguracji.".into())
}

/// Connections that Desk can test, also those of plugins.
pub(super) fn specs(support: &Path, home: &Path) -> Result<Vec<McpSpec>, String> {
    Ok(links::sources(support, home)?.into_iter().map(|source| source.spec).collect())
}

/// A conversation where a connection was turned off must not start while the agent has it in its own settings.
pub(crate) fn check_turned_off(support: &Path, home: &Path, cwd: &Path, agent: &str, names: &[String]) -> Result<(), String> {
    if names.is_empty() || !AGENTS.contains(&agent) { return Ok(()); }
    match mcp_entry::reachable(support, home, cwd, agent, names)? {
        None => Ok(()),
        Some(name) => Err(tr!("W tej rozmowie wyłączono połączenie {name}, a ten agent nie umie wyłączyć go tylko tutaj. Włącz je w tej rozmowie albo wyłącz temu agentowi na ekranie „Skille i połączenia”.", "The connection {name} is turned off in this conversation, and this agent cannot turn it off only here. Turn it on in this conversation, or turn it off for this agent on the screen “Skills & connections”.").replace("{name}", name)),
    }
}

/// What an account of claude.ai has, as Claude itself wrote it down.
fn connectors(home: &Path) -> Vec<String> {
    let root = read_json_object(&home.join(".claude.json")).unwrap_or_default();
    let mut names: Vec<String> = root.get("claudeAiMcpEverConnected").and_then(Value::as_array).into_iter().flatten()
        .filter_map(Value::as_str).map(|name| name.trim_start_matches("claude.ai ").to_string()).collect();
    names.sort();
    names.dedup();
    names
}

/// Plugins with commands, hooks, helpers or servers of their own kind, which only Claude can use.
fn whole_plugins(home: &Path) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for dir in skills::plugin_dirs(home)? {
        let own_server = read_optional_text(&dir.join(".mcp.json")).is_ok_and(|text| text.contains("CLAUDE_PLUGIN"));
        if !own_server && !["commands", "hooks", "agents", ".lsp.json"].iter().any(|part| dir.join(part).exists()) { continue; }
        let manifest = read_json_object(&dir.join(".claude-plugin/plugin.json")).unwrap_or_default();
        names.extend(manifest.get("name").and_then(Value::as_str).map(str::to_string));
    }
    names.sort();
    names.dedup();
    Ok(names)
}

pub(crate) fn overview(support: &Path, home: &Path, projects: &[String], here: &[&str]) -> Result<Overview, String> {
    files::check_claude(home)?;
    // One damaged file does not take the screen down: its agent has a message instead of switches.
    let mut damaged: BTreeMap<String, files::Damaged> = BTreeMap::new();
    for agent in here { damaged.extend(files::trouble(support, home, agent)?.map(|bad| (agent.to_string(), bad))); }
    let fit: Vec<&str> = here.iter().copied().filter(|agent| !damaged.contains_key(*agent)).collect();
    let unfit = |fit: &[&str]| here.iter().filter(|agent| !fit.contains(agent)).map(|agent| agent.to_string()).collect::<Vec<_>>();
    let mut rows = Vec::new();
    let sources = skills::sources(support, home)?;
    let own: HashSet<PathBuf> = sources.iter().filter_map(|source| source.dir.canonicalize().ok()).collect();
    let manifest = load_manifest(support)?;
    for source in sources {
        let mut on = Vec::new();
        for agent in &fit { if skills::is_on(support, home, agent, &source)? { on.push(agent.to_string()); } }
        rows.push(SkillRow {
            id: format!("skill::{}", source.folder),
            name: source.skill.name.clone(),
            about: source.skill.description.clone(),
            path: source.skill.path.clone(),
            scripts: source.skill.has_scripts,
            kind: if source.skill.source == "agents-global" && !source.claude { "shared" } else { "claude" },
            project: None,
            claude: source.claude,
            on,
            locked: unfit(&fit),
            content: None,
        });
    }
    // Skills of Desk have switches of their own, and those of a project stay in the project.
    let shown = |agent: &&str| fit.contains(agent);
    for skill in super::skills(support, home, projects, claude_import::discover_all(home, projects).skills)? {
        let kind = match skill.source.as_str() {
            builtin::SOURCE => "builtin",
            "grok-global" if here.contains(&"grok") && !skills::is_given(&manifest, &own, &skill.path) => "grok",
            "claude-project" | "grok-project" => "project",
            _ => continue,
        };
        rows.push(SkillRow {
            claude: skill.source == "claude-project" || kind == "builtin" && skill.synced_agents.iter().any(|agent| agent == "claude"),
            on: match kind {
                "project" if skill.source == "claude-project" => vec![],
                _ => skill.synced_agents.iter().map(String::as_str).filter(shown).map(str::to_string).collect(),
            },
            locked: match kind { "builtin" => unfit(&fit), "grok" if fit.contains(&"grok") => unfit(&["grok"]), _ => unfit(&[]) },
            id: skill.id, name: skill.name, about: skill.description, path: skill.path, scripts: skill.has_scripts, kind, project: skill.project_path, content: skill.content,
        });
    }
    let state = State::read(support)?;
    let (links, unreadable) = links::rows(support, home, projects, &fit, &state.only_claude)?;
    for bad in unreadable {
        let file = settings_file(support, home, &bad.agent).unwrap_or_default();
        damaged.insert(bad.agent.clone(), files::Damaged { agent: bad.agent, why: bad.why, file });
    }
    let waiting = if state.same != Some(Same { keys: false }) { vec![] } else {
        links.iter().filter(|row| row.kind == "claude" && row.claude && row.key && !row.only_claude && !state.known_links.contains(&row.id)).map(|row| row.id.clone()).collect()
    };
    let trouble = state.trouble.iter().filter(|trouble| here.contains(&trouble.agent.as_str()) && !damaged.contains_key(&trouble.agent)).cloned().collect();
    Ok(Overview {
        agents: here.iter().map(|agent| agent.to_string()).collect(),
        missing: AGENTS.into_iter().filter(|agent| !here.contains(agent) && !matches!(*agent, "grok" | "gemini")).map(str::to_string).collect(),
        skills: rows,
        links,
        damaged: damaged.into_values().collect(),
        connectors: connectors(home),
        plugins: whole_plugins(home)?,
        undo: state.done.last().map(|op| {
            let mut names = op.names();
            if op.was.is_some() { names.extend(state.by_itself.iter().filter(|later| later.id > op.id).flat_map(|later| later.news.given.iter().chain(&later.news.changed).cloned())); }
            names.sort();
            names.dedup();
            Undo { id: op.id, names }
        }),
        keep: state.same.is_some(),
        keys: state.same.as_ref().is_some_and(|same| same.keys),
        asked: state.asked,
        deed: state.by_itself.last().map(same::deed),
        trouble,
        waiting,
    })
}

/// The settings file of the agent, for „Show the file”.
fn settings_file(support: &Path, home: &Path, agent: &str) -> Option<String> {
    mcp_entry::files(support, home, agent).ok()?.into_iter().find(|file| file.is_file()).map(|file| file.display().to_string())
}

/// Everything that Claude has and `agents` lack. An agent that cannot be changed does not stop the others.
pub(crate) fn give(support: &Path, home: &Path, agents: &[String], choices: &[Choice], keep: &Keep) -> Result<Done, String> {
    let agents = agents.iter().map(|agent| known(agent)).collect::<Result<Vec<_>, _>>()?;
    with_store_lock(support, "accounts.json", || {
        // Its files may have gone wrong since the window was opened.
        files::check_claude(home)?;
        let mut state = State::read(support)?;
        let sources = skills::sources(support, home)?;
        let connections = links::sources(support, home)?;
        let mut op = Op::default();
        let mut out = Vec::new();
        for agent in &agents {
            let mut row = Given { agent: (*agent).into(), skills: 0, links: 0, error: None, file: None };
            if let Err(problem) = files::check(support, home, agent) {
                row.error = Some(problem);
                row.file = settings_file(support, home, agent);
                out.push(row);
                continue;
            }
            for source in sources.iter().filter(|source| source.claude) {
                match skills::give(support, home, agent, source, &mut op) {
                    Ok(changed) => {
                        row.skills += usize::from(changed);
                        let item = of_skill(&source.folder);
                        state.decide(&item, agent, false, &mut op);
                        if changed { op.items.push((item, (*agent).into())); }
                    }
                    Err(problem) => { row.error.get_or_insert(problem); }
                }
            }
            for choice in choices {
                let Some(source) = connections.iter().find(|source| source.claude && source.spec.id() == choice.id) else { continue };
                // What the agent cannot have at all was said in the preview.
                if mcp_entry::refusal(&source.spec, agent).is_some() { continue; }
                match links::give(support, home, agent, source, &choice.place, choice.key, choice.replace.iter().any(|to| to == agent), &mut op) {
                    Ok(changed) => {
                        row.links += usize::from(changed);
                        let item = of_link(&choice.id);
                        state.decide(&item, agent, false, &mut op);
                        if changed { op.items.push((item, (*agent).into())); }
                        if changed && choice.key { state.agree(&choice.id, &choice.place, agent, &mut op); }
                    }
                    Err(problem) => {
                        if row.file.is_none() { row.file = settings_file(support, home, agent); }
                        row.error.get_or_insert(problem);
                    }
                }
            }
            out.push(row);
        }
        // When all of it failed, everything stays as before the click, also what Desk keeps the same.
        let failed = op.is_empty() && out.iter().any(|row| row.error.is_some());
        let mut undo = None;
        if !failed {
            let was = state.before();
            state.agree_to(keep.on.then_some(Same { keys: keep.keys }));
            if keep.on {
                state.left_out = keep.left.iter().filter(|agent| known(agent).is_ok()).cloned().collect();
                // Nobody who lacks it now gets it later either, also an agent that is not installed yet.
                for source in connections.iter().filter(|source| keep.skipped.contains(&source.spec.id())) {
                    for agent in AGENTS {
                        if mcp_entry::lacks(support, home, &source.spec, agent).unwrap_or(true) { state.decide(&of_link(&source.spec.id()), agent, true, &mut op); }
                    }
                }
                if was != state.before() { op.was = Some(was); }
            }
            state.known_links.extend(connections.iter().filter(|source| source.claude).map(|source| source.spec.id()));
            undo = state.remember(op);
            state.write(support)?;
        }
        Ok(Done { rows: out, undo })
    })
}

/// Takes back one change. What somebody changed since then stays. What could not be taken back is returned.
fn take_back(support: &Path, home: &Path, state: &mut State, op: Op, problems: &mut Vec<String>) -> Op {
    let mut left = Op { id: op.id, at: op.at, news: op.news, ..Op::default() };
    for change in op.links.into_iter().rev() {
        if let Err(problem) = files::check(support, home, &change.agent).and_then(|()| mcp_entry::undo(support, &change)) { problems.push(problem); left.links.insert(0, change); }
    }
    for (agent, dir, folder) in op.skills {
        if let Err(problem) = skills::remove(support, &agent, &dir, &folder) { problems.push(problem); left.skills.push((agent, dir, folder)); }
    }
    for (agent, dir, folder, was) in op.taken {
        if let Err(problem) = skills::put_back(support, &agent, &dir, &folder, &was) { problems.push(problem); left.taken.push((agent, dir, folder, was)); }
    }
    if !op.rules.is_empty() {
        match files::check_claude(home).and_then(|()| skills::sources(support, home)) {
            Err(problem) => { problems.push(problem); left.rules = op.rules; }
            Ok(sources) => for (agent, folder, was) in op.rules {
                let Some(source) = sources.iter().find(|source| source.folder == folder) else { continue };
                let done = files::check(support, home, &agent).and_then(|()| {
                    if rules::allows(support, home, &agent, &source.skill)? == was { Ok(()) } else { rules::set(support, home, &agent, &source.skill, was) }
                });
                if let Err(problem) = done { problems.push(problem); left.rules.push((agent, folder, was)); }
            },
        }
    }
    for flip in op.flips.into_iter().rev() {
        let done = match switched(support, home, &[], &flip.kind, &flip.id, &flip.agent) {
            Ok(now) if now != flip.was => switch(support, home, &[], &flip.kind, &flip.id, &flip.agent, flip.was),
            // It is so already, or it is gone.
            _ => Ok(()),
        };
        if let Err(problem) = done { problems.push(problem); left.flips.insert(0, flip); }
    }
    for (link, agent, before) in op.consents.into_iter().rev() {
        match before {
            // Without the entry in its settings the agent has no use of the key, and Desk may not bring it back.
            None => { state.withdraw(&link, &agent); }
            Some(place) if left.links.is_empty() => state.consent(&link, &place, &agent),
            Some(place) => left.consents.push((link, agent, Some(place))),
        }
    }
    if let Some(name) = op.added {
        let done = if !left.links.is_empty() { Err(None) } else {
            read_store(support).and_then(|mut store| {
                store.servers.retain(|server| server.name != name);
                write_store(&support.join("skills-hub.json"), &store)
            }).map_err(Some)
        };
        if let Err(problem) = done { problems.extend(problem); left.added = Some(name); }
    }
    for (item, agent, was) in op.hands.into_iter().rev() {
        if was { state.hands_off.insert((item, agent)); } else { state.hands_off.remove(&(item, agent)); }
    }
    state.only_claude.extend(op.only);
    // Otherwise Desk would hand it out again in half a minute.
    if state.same.is_some() { state.hands_off.extend(op.items); }
    left
}

/// Take back the last change of the person, or one thing that Desk did by itself. The window knows them by their numbers.
pub(crate) fn undo(support: &Path, home: &Path, id: u64) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        let mut problems = Vec::new();
        if let Some(mut op) = state.done.pop_if(|op| op.id == id) {
            if let Some(was) = op.was.take() {
                state.go_back(was);
                // Everything that came of the consent, the latest first.
                let from = state.by_itself.partition_point(|later| later.id < id);
                let mut kept = Vec::new();
                for later in state.by_itself.split_off(from).into_iter().rev() {
                    let left = take_back(support, home, &mut state, later, &mut problems);
                    if !left.is_empty() { kept.insert(0, left); }
                }
                state.by_itself.extend(kept);
            }
            let left = take_back(support, home, &mut state, op, &mut problems);
            // What could not be taken back can be tried again.
            state.remember(left);
        } else if let Some(at) = state.by_itself.iter().position(|op| op.id == id) {
            let op = state.by_itself.remove(at);
            let left = take_back(support, home, &mut state, op, &mut problems);
            if !left.is_empty() { state.by_itself.insert(at, left); }
        } else {
            return Err(tr!("Od tego czasu zmieniło się tu coś jeszcze. Desk nic nie cofnął. Odśwież i spróbuj ponownie.", "Something else has changed here since then. Desk undid nothing. Refresh and try again.").into());
        }
        state.write(support)?;
        problems.dedup();
        if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
    })
}

/// Moves a switch that has only two positions. The caller holds the lock of the accounts.
fn switch(support: &Path, home: &Path, projects: &[String], kind: &str, id: &str, agent: &str, on: bool) -> Result<(), String> {
    if kind != "claude-skill" { return toggle_held(support, home, projects, kind, id, agent, on); }
    skill_config(support, home, &source_of(support, home, id)?.skill, agent, on)
}

fn switched(support: &Path, home: &Path, projects: &[String], kind: &str, id: &str, agent: &str) -> Result<bool, String> {
    let gone = || "Nie znaleziono tej pozycji. Odśwież listę.".to_string();
    match kind {
        "claude-skill" => Ok(source_of(support, home, id)?.claude),
        "skill" => super::skills(support, home, projects, claude_import::discover_all(home, projects).skills)?.into_iter()
            .find(|skill| skill.id == id).map(|skill| skill.synced_agents.iter().any(|on| on == agent)).ok_or_else(gone),
        _ if agent == "claude" => links::sources(support, home)?.into_iter().find(|source| source.spec.id() == id).map(|source| source.claude).ok_or_else(gone),
        _ => super::specs(support, home, projects)?.into_iter().find(|spec| spec.id() == id).map(|spec| spec.config["enabled"] != false).ok_or_else(gone),
    }
}

fn source_of(support: &Path, home: &Path, folder: &str) -> Result<skills::Source, String> {
    skills::sources(support, home)?.into_iter().find(|source| source.folder == folder).ok_or_else(|| "Nie znaleziono skilla. Odśwież listę.".into())
}

fn flip(support: &Path, home: &Path, projects: &[String], kind: &str, id: &str, agent: &str, on: bool, op: &mut Op) -> Result<(), String> {
    if agent == "claude" { files::check_claude(home)?; } else { files::check(support, home, known(agent)?)?; }
    if switched(support, home, projects, kind, id, agent)? == on { return Ok(()); }
    switch(support, home, projects, kind, id, agent, on)?;
    op.flips.push(Flip { kind: kind.into(), id: id.into(), agent: agent.into(), was: !on });
    Ok(())
}

/// The end of every click on a switch: what was done can be undone, also when a part of it failed.
fn finish(support: &Path, mut state: State, op: Op, mut problems: Vec<String>) -> Result<(), String> {
    state.remember(op);
    state.write(support)?;
    problems.dedup();
    if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
}

/// A connection that was added on the screen. The caller holds the lock of the accounts.
pub(super) fn added(support: &Path, name: &str, links: Vec<mcp_entry::Change>) -> Result<(), String> {
    finish(support, State::read(support)?, Op { added: Some(name.into()), links, ..Op::default() }, vec![])
}

/// The switch of one skill, for one agent or for all of them at once. `claude` is the switch in Claude itself.
pub(crate) fn set_skill(support: &Path, home: &Path, projects: &[String], id: &str, agents: &[String], enabled: bool) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        files::check_claude(home)?;
        let mut state = State::read(support)?;
        let (mut op, mut problems) = (Op::default(), Vec::new());
        let source = id.strip_prefix("skill::").map(|folder| source_of(support, home, folder)).transpose()?;
        for agent in agents {
            let done = match &source {
                None => flip(support, home, projects, "skill", id, agent, enabled, &mut op),
                Some(source) if agent == "claude" => flip(support, home, projects, "claude-skill", &source.folder, agent, enabled, &mut op),
                Some(source) => known(agent).and_then(|agent| {
                    files::check(support, home, agent)?;
                    if enabled { skills::give(support, home, agent, source, &mut op).map(|_| ()) } else { skills::take(support, home, agent, source, &mut op) }
                }),
            };
            if let Err(problem) = done { problems.push(problem); continue; }
            if let Some(source) = source.as_ref().filter(|_| agent != "claude") {
                let item = of_skill(&source.folder);
                state.decide(&item, agent, !enabled, &mut op);
                if enabled { op.items.push((item, agent.clone())); }
            }
        }
        finish(support, state, op, problems)
    })
}

/// The switch of one connection. `key`: the person agreed to hand over its key now. `claude` is the switch in Claude itself.
pub(crate) fn set_link(support: &Path, home: &Path, projects: &[String], choice: &Choice, agents: &[String], enabled: bool) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        files::check_claude(home)?;
        let mut state = State::read(support)?;
        let (mut op, mut problems) = (Op::default(), Vec::new());
        let left = choice.id.strip_prefix("left::");
        let source = if left.is_some() || choice.id.starts_with("grok::") { None } else {
            Some(links::sources(support, home)?.into_iter().find(|source| source.spec.id() == choice.id).ok_or("Nie znaleziono serwera MCP. Odśwież listę.")?)
        };
        for agent in agents {
            let Some(source) = source.as_ref().filter(|_| agent != "claude") else {
                let done = match left {
                    Some(_) if enabled => Ok(()),
                    Some(name) => known(agent).and_then(|agent| { files::check(support, home, agent)?; mcp_entry::drop_left(support, home, agent, name, &mut op.links) }),
                    None => flip(support, home, projects, "mcp", &choice.id, agent, enabled, &mut op),
                };
                problems.extend(done.err());
                continue;
            };
            let done = known(agent).and_then(|agent| {
                files::check(support, home, agent)?;
                if enabled { links::give(support, home, agent, source, &choice.place, choice.key, false, &mut op) } else { links::take(support, home, agent, source, &mut op).map(|()| true) }
            });
            if done.is_ok() {
                let item = of_link(&choice.id);
                state.decide(&item, agent, !enabled, &mut op);
                if enabled { op.items.push((item, agent.clone())); }
            }
            match done {
                Ok(changed) if enabled => if changed && choice.key { state.agree(&choice.id, &choice.place, agent, &mut op); },
                Ok(_) => if let Some(place) = state.withdraw(&choice.id, agent) { op.consents.push((choice.id.clone(), agent.clone(), Some(place))); },
                Err(problem) => problems.push(problem),
            }
        }
        // After a failure the strip about a new connection stays, so that it can be tried again.
        if source.is_some() && problems.is_empty() && agents.iter().any(|agent| agent != "claude") {
            state.known_links.insert(choice.id.clone());
            if enabled && state.only_claude.remove(&choice.id) {
                // It is for Claude and these agents now, and still not for the others.
                for other in AGENTS.into_iter().filter(|other| !agents.iter().any(|agent| agent == other)) { state.decide(&of_link(&choice.id), other, true, &mut op); }
                op.only = Some(choice.id.clone());
            }
        }
        finish(support, state, op, problems)
    })
}

/// „Only for Claude”: the screen does not ask about this connection again.
pub(crate) fn only_claude(support: &Path, id: &str) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        state.known_links.insert(id.into());
        state.only_claude.insert(id.into());
        state.write(support)
    })
}

#[cfg(test)]
mod tests;
