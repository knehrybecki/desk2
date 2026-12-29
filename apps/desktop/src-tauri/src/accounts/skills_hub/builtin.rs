//! Skills that come with Desk. Their files live in Desk's own folder, and each
//! agent gets a link (a copy on Windows) in the folder where it looks for skills.
//! What a person keeps there under the same name is never changed or removed.
use super::*;

struct Shipped {
    name: &'static str,
    /// `SKILL.md` comes first, then what lies beside it.
    files: &'static [(&'static str, &'static str)],
    /// One of the design skills, which have a switch of their own in Options.
    design: bool,
}

impl Shipped {
    fn text(&self) -> &'static str { self.files[0].1 }
}

/// A skill by Emil Kowalski, with the license and the origin beside it wherever it goes.
macro_rules! emil {
    ($name:literal $(, $file:literal)*) => {
        Shipped {
            name: $name,
            files: &[
                ("SKILL.md", include_str!(concat!("../../../skills/emil/", $name, "/SKILL.md"))),
                $(($file, include_str!(concat!("../../../skills/emil/", $name, "/", $file))),)*
                ("LICENSE", include_str!("../../../skills/emil/LICENSE")),
                ("SOURCE.md", include_str!("../../../skills/emil/SOURCE.md")),
            ],
            design: true,
        }
    };
}

const SHIPPED: &[Shipped] = &[
    Shipped { name: MOCKUPS, files: &[("SKILL.md", include_str!("../../../skills/desk-mockups/SKILL.md"))], design: false },
    emil!("emil-design-eng", "RECIPES.md", "TECHNIQUES.md"),
    emil!("improve-animations", "AUDIT.md", "FIND.md", "INTERRUPT.md", "PERFORMANCE.md", "PLAN-TEMPLATE.md", "REMOVE.md", "REVIEW.md", "RULES.md"),
    emil!("apple-design"),
    emil!("choreograph", "RECIPES.md"),
    emil!("gestures"),
    emil!("animation-vocabulary"),
    emil!("break-ui", "CATALOG.md"),
    emil!("fix-layout-shift", "CATALOG.md"),
    emil!("mobile-native"),
    emil!("animate-expo", "RECIPES.md"),
];

/// Where the design skills come from. `skills/emil/SOURCE.md` tells what Desk changed in them.
const DESIGN_AUTHOR: &str = "Emil Kowalski";
const DESIGN_SOURCE: &str = "https://github.com/emilkowalski/skills";
const DESIGN_COMMIT: &str = "3ee2f065beba5b627beba0217d79d17b9c2a8423";

/// Named in the description of `save_artifact`, for agents that have no skills.
pub(crate) const MOCKUPS: &str = "desk-mockups";
pub(super) const SOURCE: &str = "desk-builtin";
const ROOT: &str = "builtin-skills";
const STATE: &str = "builtin-skills.json";
const AGENTS: [&str; 7] = ["claude", "codex", "gemini", "agy", "grok", "opencode", "mistral-vibe"];

#[derive(Default, Serialize, Deserialize)]
struct State {
    /// skill -> agents it is turned off for. Kept over updates.
    #[serde(default)]
    off: BTreeMap<String, BTreeSet<String>>,
    /// Options: the whole set of design skills is turned off.
    #[serde(default)]
    design_off: bool,
    /// Options: design skills turned off one by one, for every agent.
    #[serde(default)]
    stopped: BTreeSet<String>,
    /// skills folder -> skill -> what Desk put there.
    #[serde(default)]
    placed: BTreeMap<String, BTreeMap<String, ManagedSkill>>,
}

impl State {
    fn read(support: &Path) -> Result<Self, String> {
        let text = read_optional_text(&support.join(STATE))?;
        if text.is_empty() { return Ok(Self::default()); }
        serde_json::from_str(&text).map_err(|_| "Nie można odczytać ustawień wbudowanych skilli.".into())
    }

    fn write(&self, support: &Path) -> Result<(), String> {
        write_atomic(&support.join(STATE), &serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?)
    }

    /// Turned off in Options, whatever the Skills screen says about single agents.
    fn is_stopped(&self, skill: &str) -> bool {
        self.stopped.contains(skill) || self.design_off && SHIPPED.iter().any(|s| s.design && s.name == skill)
    }

    fn is_off(&self, skill: &str, agent: &str) -> bool {
        self.is_stopped(skill) || self.off.get(skill).is_some_and(|agents| agents.contains(agent))
    }

    fn placed(&self, dir: &Path, name: &str) -> Option<&ManagedSkill> {
        self.placed.get(&normalize_key(dir))?.get(name)
    }
}

fn source(support: &Path, name: &str) -> PathBuf {
    support.join(ROOT).join(name)
}

/// Whether a discovered skill is Desk's own, also when it was found through the folder of an agent.
pub(crate) fn is_own(support: &Path, skill_md: &str) -> bool {
    let Some(dir) = Path::new(skill_md).parent() else { return false };
    let Some(name) = dir.file_name().and_then(|n| n.to_str()) else { return false };
    if !SHIPPED.iter().any(|s| s.name == name) { return false; }
    let state = State::read(support).unwrap_or_default();
    dir.parent().is_some_and(|skills| ours(dir, name, state.placed(skills, name)).is_some())
}

/// What Desk itself put at `dst`, or `None` when nothing is there or it belongs to the person.
fn ours(dst: &Path, name: &str, placed: Option<&ManagedSkill>) -> Option<ManagedSkill> {
    let kind = dst.symlink_metadata().ok()?.file_type();
    if kind.is_symlink() {
        let target = std::fs::read_link(dst).ok()?;
        return target.ends_with(Path::new(ROOT).join(name))
            .then(|| ManagedSkill { source: target.display().to_string(), fingerprint: String::new(), symlink: true });
    }
    // A copy somebody has changed since is theirs now.
    placed.filter(|p| !p.symlink && dir_fingerprint(dst).is_ok_and(|now| now == p.fingerprint)).cloned()
}

/// The folders with the settings of `agent`, one for each account.
fn roots(support: &Path, home: &Path, agent: &str) -> Vec<PathBuf> {
    let accounts = |agent: &str| list(support, home).into_iter().filter(|a| a.agent == agent).map(|a| PathBuf::from(a.dir)).collect::<Vec<_>>();
    match agent {
        "claude" | "codex" => accounts(agent),
        "gemini" => accounts(agent).into_iter().map(|dir| dir.join(".gemini")).collect(),
        "agy" => vec![home.join(".gemini/config")],
        "grok" => vec![grok::user_dir(home)],
        // An API account has a configuration folder of its own.
        "opencode" => std::iter::once(home.join(".config/opencode"))
            .chain(accounts(agent).into_iter().map(|dir| dir.join("config/opencode"))).collect(),
        "mistral-vibe" => vec![share::vibe_dir(home)],
        _ => vec![],
    }
}

fn skills_in(roots: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = roots.into_iter().map(|root| root.join("skills")).collect();
    dirs.sort();
    dirs.dedup();
    dirs
}

/// The skills folders of `agent`, only where the agent has already been set up.
fn folders(support: &Path, home: &Path, agent: &str) -> Vec<PathBuf> {
    skills_in(roots(support, home, agent).into_iter().filter(|root| root.is_dir()).collect())
}

/// The same, also before the first start of the agent.
pub(super) fn own_folders(support: &Path, home: &Path, agent: &str) -> Vec<PathBuf> {
    skills_in(roots(support, home, agent))
}

fn all_folders(support: &Path, home: &Path) -> Vec<(&'static str, Vec<PathBuf>)> {
    AGENTS.into_iter().map(|agent| (agent, folders(support, home, agent))).collect()
}

/// Folders that `agent` reads besides its own. Next to a skill of the person there,
/// one of Desk with the same name would double it or take its place.
pub(super) fn also_reads(home: &Path, agent: &str) -> Vec<PathBuf> {
    let (claude, shared) = (home.join(".claude/skills"), home.join(".agents/skills"));
    match agent {
        "codex" | "gemini" | "agy" | "mistral-vibe" => vec![shared],
        "opencode" | "grok" => vec![claude, shared],
        _ => vec![],
    }
}

/// Whether the person has something of their own under this name in one of the folders.
fn taken(state: &State, name: &str, dirs: &[PathBuf]) -> bool {
    dirs.iter().any(|dir| {
        let dst = dir.join(name);
        dst.symlink_metadata().is_ok() && ours(&dst, name, state.placed(dir, name)).is_none()
    })
}

/// Put the skill in the folder. Returns whether it is there now: what belongs to the person stays.
fn place(support: &Path, state: &mut State, name: &str, dir: &Path) -> Result<bool, String> {
    std::fs::create_dir_all(dir).map_err(|_| "Nie można utworzyć folderu skilli.".to_string())?;
    let dst = dir.join(name);
    let previous = ours(&dst, name, state.placed(dir, name));
    let key = normalize_key(dir);
    if let Some(now) = sync_skill_entry(&source(support, name), &dst, previous.as_ref(), cfg!(unix))? {
        state.placed.entry(key).or_default().insert(name.into(), now);
        return Ok(true);
    }
    if let Some(skills) = state.placed.get_mut(&key) { skills.remove(name); }
    Ok(false)
}

fn take_away(state: &mut State, dir: &Path, name: &str) -> Result<(), String> {
    let dst = dir.join(name);
    if let Some(own) = ours(&dst, name, state.placed(dir, name)) { remove_managed_skill(&dst, &own)?; }
    if let Some(skills) = state.placed.get_mut(&normalize_key(dir)) { skills.remove(name); }
    Ok(())
}

/// Every folder gets the skills that one of its agents should have, and loses the others.
/// One folder that cannot be written does not keep the others from theirs.
fn apply(support: &Path, home: &Path, state: &mut State) -> Vec<String> {
    // Two agents can share one folder through a link.
    let mut places: BTreeMap<String, (PathBuf, Vec<&str>)> = BTreeMap::new();
    for (agent, dirs) in all_folders(support, home) {
        for dir in dirs { places.entry(normalize_key(&dir)).or_insert_with(|| (dir, vec![])).1.push(agent); }
    }
    let mut problems = Vec::new();
    for (dir, agents) in places.into_values() {
        for skill in SHIPPED {
            let wanted = agents.iter().any(|agent| !state.is_off(skill.name, agent) && !taken(state, skill.name, &also_reads(home, agent)));
            let done = if wanted { place(support, state, skill.name, &dir).map(|_| ()) } else { take_away(state, &dir, skill.name) };
            problems.extend(done.err());
        }
    }
    problems.dedup();
    problems
}

fn write_sources(support: &Path) -> Result<(), String> {
    for skill in SHIPPED {
        for (name, text) in skill.files {
            let file = source(support, skill.name).join(name);
            if read_optional_text(&file).ok().as_deref() != Some(*text) { write_atomic(&file, text.as_bytes())?; }
        }
    }
    Ok(())
}

/// On the start of Desk and after a new account: every agent gets the skills that are not turned off.
pub(crate) fn install(support: &Path, home: &Path) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        write_sources(support)?;
        let mut state = State::read(support)?;
        // A skill that this version no longer brings.
        let gone: Vec<(String, String)> = state.placed.iter()
            .flat_map(|(dir, skills)| skills.keys().map(|name| (dir.clone(), name.clone())))
            .filter(|(_, name)| !SHIPPED.iter().any(|s| s.name == name)).collect();
        let mut problems = Vec::new();
        for (dir, name) in gone { problems.extend(take_away(&mut state, Path::new(&dir), &name).err()); }
        problems.extend(apply(support, home, &mut state));
        state.write(support)?;
        if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
    })
}

/// The design skills as Options shows them.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSkills {
    /// The switch of the whole set. The switches of single skills keep their own state below it.
    pub enabled: bool,
    pub author: &'static str,
    pub source: &'static str,
    pub commit: &'static str,
    /// This Desk hands skills out to agents. A development build only remembers the choice.
    pub active: bool,
    pub skills: Vec<DesignSkill>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSkill {
    pub name: &'static str,
    pub enabled: bool,
    /// Agents that have it from Desk now.
    pub agents: Vec<&'static str>,
    /// Agents where the person has a skill of their own under this name.
    pub taken: Vec<&'static str>,
}

pub(crate) fn design(support: &Path, home: &Path, active: bool) -> Result<DesignSkills, String> {
    let state = State::read(support)?;
    let folders = all_folders(support, home);
    let skills = SHIPPED.iter().filter(|s| s.design).map(|s| {
        let mut row = DesignSkill { name: s.name, enabled: !state.stopped.contains(s.name), agents: vec![], taken: vec![] };
        for (agent, dirs) in &folders {
            // An agent that is not on this computer has no folder, and so no conflict either.
            if dirs.is_empty() { continue; }
            if !state.is_off(s.name, agent) && has(&state, s.name, dirs) { row.agents.push(*agent); }
            if taken(&state, s.name, dirs) || taken(&state, s.name, &also_reads(home, agent)) { row.taken.push(*agent); }
        }
        row
    }).collect();
    Ok(DesignSkills { enabled: !state.design_off, author: DESIGN_AUTHOR, source: DESIGN_SOURCE, commit: DESIGN_COMMIT, active, skills })
}

/// The switches in Options; without a name, the one of the whole set. They write nothing to the settings
/// of agents, and what the Skills screen keeps for single agents comes back as it was.
pub(crate) fn set_design(support: &Path, home: &Path, active: bool, name: Option<&str>, enabled: bool) -> Result<DesignSkills, String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        match name {
            None => state.design_off = !enabled,
            Some(name) if !SHIPPED.iter().any(|s| s.design && s.name == name) => return Err("Nie znaleziono skilla. Odśwież listę.".into()),
            Some(name) if enabled => { state.stopped.remove(name); }
            Some(name) => { state.stopped.insert(name.into()); }
        }
        // The choice first: what cannot be done in a folder now is done on the next start.
        state.write(support)?;
        if active {
            write_sources(support)?;
            let problems = apply(support, home, &mut state);
            state.write(support)?;
            if !problems.is_empty() { return Err(problems.join(" ")); }
        }
        design(support, home, active)
    })
}

/// Whether one of the folders has the skill from Desk.
fn has(state: &State, name: &str, dirs: &[PathBuf]) -> bool {
    dirs.iter().any(|dir| ours(&dir.join(name), name, state.placed(dir, name)).is_some())
}

/// OpenCode and Grok also read the folder of Claude, so for them a rule in their configuration decides too.
fn reads_claude(agent: &str) -> bool {
    matches!(agent, "opencode" | "grok")
}

fn allowed(support: &Path, home: &Path, skill: &DiscoveredSkill, agent: &str) -> Result<bool, String> {
    match agent {
        "opencode" => skill_allowed(&opencode_file(support), skill, agent),
        "grok" => grok::skill_enabled(home, &skill.name),
        _ => Ok(true),
    }
}

/// The rows of the Skills screen, in place of the links that were found in the folders of agents.
pub(super) fn rows(support: &Path, home: &Path, found: &mut Vec<DiscoveredSkill>) -> Result<(), String> {
    found.retain(|skill| !is_own(support, &skill.path));
    let state = State::read(support)?;
    let folders = all_folders(support, home);
    for shipped in SHIPPED {
        let (_, description) = claude_import::parse_skill_frontmatter(shipped.text());
        let mut row = DiscoveredSkill {
            id: format!("{SOURCE}::{}", shipped.name),
            name: shipped.name.into(),
            description: description.unwrap_or_default(),
            path: source(support, shipped.name).join("SKILL.md").display().to_string(),
            source: SOURCE.into(),
            project_path: None,
            has_scripts: false,
            synced_agents: vec![],
            inject_mode: "auto-inject".into(),
            content: Some(shipped.text().into()),
        };
        for (agent, dirs) in &folders {
            if !state.is_off(shipped.name, agent) && has(&state, shipped.name, dirs) && allowed(support, home, &row, agent).unwrap_or(true) {
                row.synced_agents.push(agent.to_string());
            }
        }
        found.push(row);
    }
    Ok(())
}

/// The switch of one agent. The caller holds the lock of the accounts.
pub(super) fn set(support: &Path, home: &Path, skill: &DiscoveredSkill, agent: &str, enabled: bool) -> Result<(), String> {
    if !AGENTS.contains(&agent) { return Err("Ten agent nie ma obsługiwanej ścieżki zapisu konfiguracji.".into()); }
    let name = skill.name.as_str();
    let mut state = State::read(support)?;
    if enabled {
        if state.is_stopped(name) { return Err("Ten skill jest wyłączony w Opcjach → Agenci. Włącz go najpierw tam.".into()); }
        write_sources(support)?;
        let dirs = folders(support, home, agent);
        let elsewhere = taken(&state, name, &also_reads(home, agent));
        let mut placed = false;
        if !elsewhere {
            for dir in &dirs {
                files::check_writable(agent, dir)?;
                placed |= place(support, &mut state, name, dir).map_err(|_| files::cannot_write(agent, dir))?;
            }
        }
        if !placed {
            return Err(if elsewhere || taken(&state, name, &dirs) { "Folder skilla został utworzony poza Desk. Nie zostanie nadpisany ani usunięty." } else { "Tego agenta nie ma jeszcze na tym komputerze." }.into());
        }
        if let Some(agents) = state.off.get_mut(name) { agents.remove(agent); }
    } else {
        // Two agents can share one folder through a link. It stays while the other one uses it.
        let used: BTreeSet<String> = AGENTS.into_iter().filter(|other| *other != agent && !state.is_off(name, other))
            .flat_map(|other| folders(support, home, other)).map(|dir| normalize_key(&dir)).collect();
        let (shared, own): (Vec<_>, Vec<_>) = folders(support, home, agent).into_iter().partition(|dir| used.contains(&normalize_key(dir)));
        if !shared.is_empty() && !reads_claude(agent) {
            return Err("Ten agent ma wspólny folder skilli z innym agentem. Wyłącz skill najpierw u tamtego.".into());
        }
        for dir in own {
            files::check_writable(agent, &dir)?;
            take_away(&mut state, &dir, name).map_err(|_| files::cannot_write(agent, &dir))?;
        }
        state.off.entry(name.into()).or_default().insert(agent.into());
    }
    state.write(support)?;
    if reads_claude(agent) && allowed(support, home, skill, agent)? != enabled {
        return if agent == "grok" { grok::set_skill(support, home, name, enabled) } else { skill_config(support, home, skill, agent, enabled) };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const ID: &str = "desk-builtin::desk-mockups";

    /// A temporary home where every agent has been set up.
    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("support"), t.path().join("home"));
        for dir in [".claude", ".codex", ".gemini/config", ".grok", ".config/opencode", ".vibe"] {
            std::fs::create_dir_all(home.join(dir)).unwrap();
        }
        (t, support, home)
    }

    fn at(home: &Path, agent: &str) -> PathBuf {
        home.join(match agent {
            "claude" => ".claude",
            "codex" => ".codex",
            "gemini" => ".gemini",
            "agy" => ".gemini/config",
            "grok" => ".grok",
            "opencode" => ".config/opencode",
            _ => ".vibe",
        }).join("skills").join(MOCKUPS)
    }

    fn row(support: &Path, home: &Path) -> DiscoveredSkill {
        let mut all = load(support, home, &[]).unwrap().summary.skills;
        all.retain(|s| s.id == ID);
        assert_eq!(all.len(), 1);
        all.remove(0)
    }

    #[test]
    fn every_agent_gets_the_skill_where_it_looks_for_skills() {
        let (_t, support, home) = fixture();
        let second = super::super::super::add(&support, &home, "claude", "Second").unwrap().account.dir;
        install(&support, &home).unwrap();
        for agent in AGENTS {
            let text = std::fs::read_to_string(at(&home, agent).join("SKILL.md")).unwrap();
            assert_eq!(text, SHIPPED[0].text(), "{agent}");
        }
        assert!(Path::new(&second).join("skills").join(MOCKUPS).join("SKILL.md").is_file());
        let row = row(&support, &home);
        assert_eq!(row.synced_agents, AGENTS);
        assert_eq!(row.content.as_deref(), Some(SHIPPED[0].text()));
        // The links in the folders of agents are not listed again as skills of the person.
        assert_eq!(load(&support, &home, &[]).unwrap().summary.skills.len(), SHIPPED.len());
    }

    #[test]
    fn an_agent_that_was_never_set_up_gets_no_folder() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("support"), t.path().join("home"));
        std::fs::create_dir_all(home.join(".vibe")).unwrap();
        install(&support, &home).unwrap();
        let there: Vec<_> = std::fs::read_dir(&home).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(there, [".vibe"]);
        assert_eq!(row(&support, &home).synced_agents, ["mistral-vibe"]);
        assert!(toggle(&support, &home, &[], "skill", ID, "codex", true).is_err());
    }

    #[test]
    fn turned_off_for_one_agent_stays_off_after_an_update_and_comes_back() {
        let (_t, support, home) = fixture();
        install(&support, &home).unwrap();
        for agent in AGENTS {
            toggle(&support, &home, &[], "skill", ID, agent, false).unwrap();
            // The next version brings another text and installs again.
            std::fs::write(source(&support, MOCKUPS).join("SKILL.md"), "an older text").unwrap();
            install(&support, &home).unwrap();
            assert!(at(&home, agent).symlink_metadata().is_err(), "{agent}");
            let on = row(&support, &home).synced_agents;
            assert!(!on.contains(&agent.to_string()) && on.len() == AGENTS.len() - 1, "{agent}: {on:?}");
            toggle(&support, &home, &[], "skill", ID, agent, true).unwrap();
            assert_eq!(row(&support, &home).synced_agents, AGENTS, "{agent}");
            assert_eq!(std::fs::read_to_string(at(&home, agent).join("SKILL.md")).unwrap(), SHIPPED[0].text());
        }
    }

    #[test]
    fn agents_that_also_read_the_folder_of_claude_are_told_no_in_their_configuration() {
        let (_t, support, home) = fixture();
        install(&support, &home).unwrap();
        assert!(!opencode_file(&support).exists() && !home.join(".grok/config.toml").exists(), "installing edits no configuration");
        toggle(&support, &home, &[], "skill", ID, "opencode", false).unwrap();
        toggle(&support, &home, &[], "skill", ID, "grok", false).unwrap();
        assert!(at(&home, "claude").join("SKILL.md").is_file());
        assert_eq!(opencode_skill_rules(&support).unwrap()[MOCKUPS], "deny");
        assert!(std::fs::read_to_string(home.join(".grok/config.toml")).unwrap().contains(MOCKUPS));
    }

    #[test]
    fn a_skill_of_the_person_under_the_same_name_is_left_alone() {
        let (t, support, home) = fixture();
        write_atomic(&at(&home, "claude").join("SKILL.md"), b"mine").unwrap();
        install(&support, &home).unwrap();
        assert!(toggle(&support, &home, &[], "skill", ID, "claude", true).is_err());
        toggle(&support, &home, &[], "skill", ID, "claude", false).unwrap();
        assert_eq!(std::fs::read_to_string(at(&home, "claude").join("SKILL.md")).unwrap(), "mine");
        let all = load(&support, &home, &[]).unwrap().summary.skills;
        assert_eq!(all.iter().filter(|s| s.source == "claude-global").count(), 1);

        // The person put a skill of their own in place of the one of Desk.
        let own = t.path().join("own");
        write_atomic(&own.join("SKILL.md"), b"also mine").unwrap();
        let dst = at(&home, "codex");
        if cfg!(unix) { std::fs::remove_file(&dst).unwrap() } else { std::fs::remove_dir_all(&dst).unwrap() }
        if cfg!(unix) { create_symlink(&own, &dst).unwrap() } else { copy_dir_contents(&own, &dst).unwrap() }
        install(&support, &home).unwrap();
        toggle(&support, &home, &[], "skill", ID, "codex", false).unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("SKILL.md")).unwrap(), "also mine");
    }

    #[test]
    fn sharing_the_skills_of_claude_does_not_bring_it_back() {
        let (_t, support, home) = fixture();
        let codex = PathBuf::from(super::super::super::add(&support, &home, "codex", "Second").unwrap().account.dir);
        install(&support, &home).unwrap();
        assert_eq!(sync_shared(&support, &home, &[]).unwrap().skills, 0);
        assert!(codex.join("skills").join(MOCKUPS).join("SKILL.md").is_file());
        toggle(&support, &home, &[], "skill", ID, "codex", false).unwrap();
        sync_shared(&support, &home, &[]).unwrap();
        assert!(codex.join("skills").join(MOCKUPS).symlink_metadata().is_err());
    }

    fn design_row(support: &Path, home: &Path, name: &str) -> DesignSkill {
        design(support, home, true).unwrap().skills.into_iter().find(|s| s.name == name).unwrap()
    }

    #[test]
    fn the_switches_in_options_take_the_design_skills_away_and_bring_back_the_choice_for_each_agent() {
        let (_t, support, home) = fixture();
        install(&support, &home).unwrap();
        let skill = |dir: &str, name: &str| home.join(dir).join("skills").join(name).join("SKILL.md").is_file();
        assert_eq!(design_row(&support, &home, "gestures").agents, AGENTS);
        toggle(&support, &home, &[], "skill", "desk-builtin::gestures", "codex", false).unwrap();

        set_design(&support, &home, true, Some("break-ui"), false).unwrap();
        set_design(&support, &home, true, None, false).unwrap();
        // The next version starts and installs again.
        install(&support, &home).unwrap();
        for dir in [".claude", ".codex", ".gemini", ".gemini/config", ".grok", ".config/opencode", ".vibe"] {
            for shipped in SHIPPED {
                assert_eq!(skill(dir, shipped.name), !shipped.design, "{dir} {}", shipped.name);
            }
        }
        assert!(toggle(&support, &home, &[], "skill", "desk-builtin::gestures", "claude", true).is_err());

        let back = set_design(&support, &home, true, None, true).unwrap();
        assert!(back.enabled && back.skills.iter().all(|s| s.enabled == (s.name != "break-ui")));
        assert!(skill(".claude", "gestures") && !skill(".codex", "gestures") && !skill(".claude", "break-ui"));
        set_design(&support, &home, true, Some("break-ui"), true).unwrap();
        assert_eq!(design_row(&support, &home, "break-ui").agents, AGENTS);
        for settings in [".claude/settings.json", ".codex/config.toml", ".grok/config.toml"] {
            assert!(!home.join(settings).exists(), "{settings}");
        }
    }

    #[test]
    fn a_design_skill_of_the_person_stays_as_it_is_and_options_say_whose_it_is() {
        let (_t, support, home) = fixture();
        let mine = home.join(".claude/skills/apple-design/SKILL.md");
        let shared = home.join(".agents/skills/gestures/SKILL.md");
        for file in [&mine, &shared] { write_atomic(file, b"mine").unwrap(); }
        install(&support, &home).unwrap();
        for enabled in [false, true] {
            set_design(&support, &home, true, None, enabled).unwrap();
            for file in [&mine, &shared] { assert_eq!(std::fs::read_to_string(file).unwrap(), "mine"); }
        }
        // OpenCode and Grok read the folder of Claude too, and the shared folder is read by all but Claude.
        let row = design_row(&support, &home, "apple-design");
        assert_eq!((row.taken, row.agents), (vec!["claude", "grok", "opencode"], vec!["codex", "gemini", "agy", "mistral-vibe"]));
        let row = design_row(&support, &home, "gestures");
        assert_eq!((row.taken, row.agents), (vec!["codex", "gemini", "agy", "grok", "opencode", "mistral-vibe"], vec!["claude"]));
        assert!(toggle(&support, &home, &[], "skill", "desk-builtin::apple-design", "opencode", true).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_two_agents_share_keeps_the_skill_while_one_of_them_uses_it() {
        let (_t, support, home) = fixture();
        std::fs::create_dir_all(home.join(".claude/skills")).unwrap();
        create_symlink(&home.join(".claude/skills"), &home.join(".codex/skills")).unwrap();
        install(&support, &home).unwrap();
        assert!(toggle(&support, &home, &[], "skill", ID, "codex", false).is_err());
        assert!(at(&home, "claude").join("SKILL.md").is_file());
        assert_eq!(row(&support, &home).synced_agents, AGENTS);
    }

    #[cfg(unix)]
    #[test]
    fn a_dead_link_of_an_earlier_desk_is_repaired_and_a_dropped_skill_is_removed() {
        let (t, support, home) = fixture();
        std::fs::create_dir_all(home.join(".claude/skills")).unwrap();
        create_symlink(&t.path().join("old").join(ROOT).join(MOCKUPS), &at(&home, "claude")).unwrap();
        let dropped = home.join(".claude/skills/desk-old");
        create_symlink(&source(&support, "desk-old"), &dropped).unwrap();
        let mut state = State::default();
        state.placed.entry(normalize_key(&home.join(".claude/skills"))).or_default()
            .insert("desk-old".into(), ManagedSkill { source: String::new(), fingerprint: String::new(), symlink: true });
        state.write(&support).unwrap();
        install(&support, &home).unwrap();
        assert!(at(&home, "claude").join("SKILL.md").is_file());
        assert!(dropped.symlink_metadata().is_err());
    }

    /// Prepares a home to ask the real programs of agents what they see in it:
    /// `DESK_SKILLS_HOME=<empty folder> DESK_SKILLS_OFF=opencode,grok cargo test --lib skills_for_real_agents -- --ignored`
    #[test]
    #[ignore = "writes to the folder in DESK_SKILLS_HOME"]
    fn skills_for_real_agents() {
        let home = PathBuf::from(std::env::var("DESK_SKILLS_HOME").unwrap());
        assert_ne!(home, crate::env::home());
        let support = home.join("desk");
        for dir in [".claude", ".codex", ".gemini/config", ".grok", ".config/opencode", ".vibe"] {
            std::fs::create_dir_all(home.join(dir)).unwrap();
        }
        install(&support, &home).unwrap();
        for agent in std::env::var("DESK_SKILLS_OFF").unwrap_or_default().split(',').filter(|a| !a.is_empty()) {
            toggle(&support, &home, &[], "skill", ID, agent, false).unwrap();
        }
    }

    #[test]
    fn the_shipped_text_is_short_and_has_what_agents_choose_a_skill_by() {
        let text = SHIPPED[0].text();
        let (name, description) = claude_import::parse_skill_frontmatter(text);
        assert_eq!(name.as_deref(), Some(MOCKUPS));
        let description = description.unwrap();
        assert!(description.len() < 1024 && ["mockup", "makieta", "new screen", "redesign"].iter().all(|w| description.contains(w)));
        assert!(text.lines().count() <= 60);
        for page in [
            "https://developer.apple.com/design/human-interface-guidelines/layout",
            "https://m3.material.io/foundations/layout/canonical-examples/overview",
            "https://ant.design/docs/spec/layout",
            "https://fluent2.microsoft.design/layout",
            "https://atlassian.design/foundations/spacing",
            "https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview",
        ] {
            assert_eq!(text.lines().filter(|l| l.starts_with("- ") && l.contains(page)).count(), 1, "{page}");
        }
    }

    #[test]
    fn a_design_skill_has_its_license_and_every_file_it_sends_the_agent_to() {
        for skill in SHIPPED.iter().filter(|s| s.design) {
            let has = |name: &str| skill.files.iter().any(|(file, _)| *file == name);
            let (name, description) = claude_import::parse_skill_frontmatter(skill.text());
            assert_eq!(name.as_deref(), Some(skill.name));
            assert!((1..=1024).contains(&description.unwrap().len()), "{}", skill.name);
            assert!(has("LICENSE") && has("SOURCE.md"));
            for (file, text) in skill.files {
                for link in text.split("](").skip(1).filter_map(|rest| rest.split_once(')')).map(|(link, _)| link).filter(|l| l.ends_with(".md")) {
                    assert!(has(link), "{}/{file} -> {link}", skill.name);
                }
            }
        }
        assert!(include_str!("../../../skills/emil/SOURCE.md").contains(DESIGN_COMMIT));
    }
}
