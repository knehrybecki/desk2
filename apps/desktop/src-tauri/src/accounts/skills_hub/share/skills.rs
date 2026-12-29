//! Skills of Claude in the folders of the other agents. There is one source: a link to the folder of Claude, and on
//! Windows, where a link asks for the rights of an administrator, a copy that Desk brings up to date.
use super::super::*;
use super::{Op, rules};

/// A skill that can be given to others, with the name of its folder.
pub(super) struct Source {
    pub folder: String,
    pub dir: PathBuf,
    pub skill: DiscoveredSkill,
    /// Claude has it and it is turned on there.
    pub claude: bool,
}

fn scan(dir: &Path, source: &str, seen: &mut HashSet<String>) -> Vec<DiscoveredSkill> {
    let mut found = Vec::new();
    claude_import::scan_skills_dir(dir, source, None, &mut found, seen);
    found.sort_by(|a, b| a.path.cmp(&b.path));
    found
}

/// Folders of the plugins that are turned on, each in the version in use.
pub(super) fn plugin_dirs(home: &Path) -> Result<Vec<PathBuf>, String> {
    let claude = home.join(".claude");
    let settings = read_json_object(&claude.join("settings.json"))?;
    let installed = read_json_object(&claude.join("plugins/installed_plugins.json"))?;
    let on = |id: &str| settings.get("enabledPlugins").and_then(|plugins| plugins.get(id)).and_then(Value::as_bool) == Some(true);
    let mut dirs = Vec::new();
    for (id, entries) in installed.get("plugins").and_then(Value::as_object).into_iter().flatten() {
        if !on(id) { continue; }
        let entries: Vec<&Value> = entries.as_array().map_or_else(|| vec![entries], |list| list.iter().collect());
        let user = entries.into_iter().find(|entry| matches!(entry["scope"].as_str(), None | Some("user" | "managed")));
        dirs.extend(user.and_then(|entry| entry["installPath"].as_str()).map(PathBuf::from));
    }
    // Plugins that the organisation of the account hands out.
    for account in std::fs::read_dir(claude.join("plugins/synced")).into_iter().flatten().flatten() {
        let root = read_json_object(&account.path().join("manifest.json")).unwrap_or_default();
        for plugin in root.get("plugins").and_then(Value::as_array).into_iter().flatten() {
            let Some(name) = plugin["name"].as_str().filter(|_| plugin["marketplaceKind"] == "org_marketplace") else { continue };
            if name.contains(['/', '\\']) || name.starts_with('.') { continue; }
            dirs.push(account.path().join(plugin["generation"].as_u64().map_or_else(|| name.to_string(), |n| format!("{name}~g{n}"))));
        }
    }
    Ok(dirs)
}

/// What can be given: first the skills of Claude, then those of the person in the folder that agents share.
pub(super) fn sources(support: &Path, home: &Path) -> Result<Vec<Source>, String> {
    let settings = home.join(".claude/settings.json");
    let mut seen = HashSet::new();
    let mut found = scan(&home.join(".claude/skills"), "claude-global", &mut seen);
    for dir in plugin_dirs(home)? { found.extend(scan(&dir.join("skills"), "claude-plugin", &mut seen)); }
    found.extend(scan(&home.join(".agents/skills"), "agents-global", &mut seen));
    let mut folders = HashSet::new();
    let mut out = Vec::new();
    for skill in found {
        if builtin::is_own(support, &skill.path) { continue; }
        let Some(dir) = Path::new(&skill.path).parent().map(Path::to_path_buf) else { continue };
        let Some(folder) = dir.file_name().and_then(|name| name.to_str()).map(str::to_string) else { continue };
        if !folders.insert(folder.clone()) { continue; }
        // A skill of the claude.ai account that somebody linked into the shared folder is still one of Claude.
        let of_claude = skill.source != "agents-global" || dir.canonicalize().is_ok_and(|dir| home.join(".claude").canonicalize().is_ok_and(|claude| dir.starts_with(claude)));
        let claude = of_claude && skill_allowed(&settings, &skill, "claude")?;
        out.push(Source { folder, dir, skill, claude });
    }
    Ok(out)
}

fn holds(dir: &Path, folder: &str) -> bool { dir.join(folder).join("SKILL.md").is_file() }

/// It is in a folder that the agent reads besides its own.
fn shared(home: &Path, agent: &str, folder: &str) -> bool {
    builtin::also_reads(home, agent).iter().any(|dir| holds(dir, folder))
}

fn present(support: &Path, home: &Path, agent: &str, folder: &str) -> bool {
    let own = builtin::own_folders(support, home, agent);
    shared(home, agent, folder) || !own.is_empty() && own.iter().all(|dir| holds(dir, folder))
}

pub(super) fn is_on(support: &Path, home: &Path, agent: &str, source: &Source) -> Result<bool, String> {
    Ok(present(support, home, agent, &source.folder) && rules::allows(support, home, agent, &source.skill)?)
}

/// Where one agent finds skills. Kept for a look at all of them, because the list of accounts is in a file.
pub(super) struct Folders { own: Vec<PathBuf>, shared: Vec<PathBuf> }

impl Folders {
    pub fn of(support: &Path, home: &Path, agent: &str) -> Self {
        Self { own: builtin::own_folders(support, home, agent), shared: builtin::also_reads(home, agent) }
    }

    /// There is room for the skill. Where something else stands under this name, Desk by itself does nothing.
    pub fn lack(&self, folder: &str) -> bool {
        !self.shared.iter().any(|dir| holds(dir, folder)) && self.own.iter().any(|dir| dir.join(folder).symlink_metadata().is_err())
    }

    /// Desk put the skill there and somebody else removed it or put another link in its place.
    /// A folder that is gone as a whole is a new start.
    pub fn taken_out(&self, manifest: &SyncManifest, folder: &str) -> bool {
        self.own.iter().filter(|dir| dir.is_dir()).any(|dir| {
            let dst = dir.join(folder);
            manifest.skill_targets.get(&normalize_key(dir)).and_then(|skills| skills.get(folder))
                .is_some_and(|managed| dst.symlink_metadata().is_err() || managed.symlink && !untouched(&dst, managed))
        })
    }
}

/// Still as Desk left it: a link to the same place, or a copy that nobody has changed.
fn untouched(dst: &Path, managed: &ManagedSkill) -> bool {
    let Ok(kind) = dst.symlink_metadata().map(|meta| meta.file_type()) else { return false };
    if managed.symlink { return kind.is_symlink() && std::fs::read_link(dst).is_ok_and(|to| to == Path::new(&managed.source)); }
    kind.is_dir() && dir_fingerprint(dst).is_ok_and(|now| now == managed.fingerprint)
}

/// The link or the copy alone, without the settings of the agent. `gentle`: a place that is taken is no error.
pub(super) fn put(support: &Path, home: &Path, agent: &str, source: &Source, gentle: bool, op: &mut Op) -> Result<bool, String> {
    let mut changed = false;
    if !present(support, home, agent, &source.folder) {
        let mut manifest = load_manifest(support)?;
        for dir in builtin::own_folders(support, home, agent) {
            if holds(&dir, &source.folder) || gentle && dir.join(&source.folder).symlink_metadata().is_ok() { continue; }
            files::check_writable(agent, &dir)?;
            std::fs::create_dir_all(&dir).map_err(|_| files::cannot_write(agent, &dir))?;
            let dst = dir.join(&source.folder);
            let Some(managed) = sync_skill_entry(&source.dir, &dst, None, cfg!(unix)).map_err(|_| files::cannot_write(agent, &dir))? else {
                return Err(tr!("Miejsce na skill {name} zajmuje coś innego. Desk tego nie zmienił.", "Something else stands in the place of the skill {name}. Desk left it alone.").replace("{name}", &source.folder));
            };
            let key = normalize_key(&dir);
            manifest.skill_targets.entry(key.clone()).or_default().insert(source.folder.clone(), managed);
            // One by one, so that a failure later does not leave a link that nobody remembers.
            save_manifest(support, &manifest)?;
            op.skills.push((agent.into(), key, source.folder.clone()));
            changed = true;
        }
    }
    Ok(changed)
}

pub(super) fn give(support: &Path, home: &Path, agent: &str, source: &Source, op: &mut Op) -> Result<bool, String> {
    let mut changed = put(support, home, agent, source, false, op)?;
    if !rules::allows(support, home, agent, &source.skill)? {
        rules::set(support, home, agent, &source.skill, true)?;
        op.rules.push((agent.into(), source.folder.clone(), false));
        changed = true;
    }
    Ok(changed)
}

/// Remove what Desk put in this folder, and tell what it was. What the person made of it stays, and Desk forgets about it.
pub(super) fn remove(support: &Path, agent: &str, dir: &str, folder: &str) -> Result<Option<ManagedSkill>, String> {
    let mut manifest = load_manifest(support)?;
    let Some(managed) = manifest.skill_targets.get_mut(dir).and_then(|skills| skills.remove(folder)) else { return Ok(None) };
    let dst = Path::new(dir).join(folder);
    let mine = untouched(&dst, &managed);
    if mine {
        files::check_writable(agent, Path::new(dir))?;
        remove_managed_skill(&dst, &managed).map_err(|_| files::cannot_write(agent, Path::new(dir)))?;
    }
    save_manifest(support, &manifest)?;
    Ok(mine.then_some(managed))
}

/// The other way round: what `remove` took away comes back, unless something else stands there now or Claude has lost it.
pub(super) fn put_back(support: &Path, agent: &str, dir: &str, folder: &str, was: &ManagedSkill) -> Result<(), String> {
    let (source, place) = (Path::new(&was.source), Path::new(dir));
    let dst = place.join(folder);
    if dst.symlink_metadata().is_ok() || !source.join("SKILL.md").is_file() { return Ok(()); }
    let mut manifest = load_manifest(support)?;
    files::check_writable(agent, place)?;
    std::fs::create_dir_all(place).map_err(|_| files::cannot_write(agent, place))?;
    let Some(managed) = sync_skill_entry(source, &dst, None, was.symlink).map_err(|_| files::cannot_write(agent, place))? else { return Ok(()) };
    manifest.skill_targets.entry(dir.into()).or_default().insert(folder.into(), managed);
    save_manifest(support, &manifest)
}

/// Desk's own link or copy in the folder of an agent, found there again. It is not one more skill.
pub(super) fn is_given(manifest: &SyncManifest, sources: &HashSet<PathBuf>, skill_md: &str) -> bool {
    let Some(dir) = Path::new(skill_md).parent() else { return false };
    if dir.canonicalize().is_ok_and(|dir| sources.contains(&dir)) { return true; }
    let (Some(skills), Some(name)) = (dir.parent(), dir.file_name().and_then(|name| name.to_str())) else { return false };
    manifest.skill_targets.get(&normalize_key(skills)).and_then(|given| given.get(name)).is_some_and(|managed| untouched(dir, managed))
}

pub(super) fn take(support: &Path, home: &Path, agent: &str, source: &Source, op: &mut Op) -> Result<(), String> {
    // Without a way to skip it nothing may be half done.
    if agent == "agy" && shared(home, agent, &source.folder) { return rules::set(support, home, agent, &source.skill, false); }
    for dir in builtin::own_folders(support, home, agent) {
        let key = normalize_key(&dir);
        if let Some(was) = remove(support, agent, &key, &source.folder)? { op.taken.push((agent.into(), key, source.folder.clone(), was)); }
    }
    if !present(support, home, agent, &source.folder) { return Ok(()); }
    if agent == "agy" {
        return Err(tr!("Ten skill dodano w Antigravity poza Deskiem. Usuń go w ~/.gemini/config/skills.", "This skill was added to Antigravity outside Desk. Remove it in ~/.gemini/config/skills.").into());
    }
    if rules::allows(support, home, agent, &source.skill)? {
        rules::set(support, home, agent, &source.skill, false)?;
        op.rules.push((agent.into(), source.folder.clone(), true));
    }
    Ok(())
}

/// The plugin that a skill comes from, without its version. A skill of the same name from anywhere else is another skill,
/// and nobody agreed to give that one.
fn plugin_of(home: &Path, dir: &Path) -> Option<PathBuf> {
    let version = dir.parent()?.parent()?;
    if !version.starts_with(home.join(".claude/plugins")) { return None; }
    let name = version.file_name()?.to_str()?;
    let synced = version.starts_with(home.join(".claude/plugins/synced"));
    Some(version.parent()?.join(if synced { name.split("~g").next()? } else { "" }))
}

/// What `refresh` came to.
#[derive(Default)]
pub(super) struct Tidy {
    /// Folders of the skills that went away with Claude's.
    pub gone: BTreeSet<String>,
    /// Agents whose folder could not be changed, and why.
    pub problems: Vec<(String, String)>,
}

/// After an update of a plugin its folder has another number, and a copy may be older than its source. What is gone from
/// Claude, or belongs to a plugin that is turned off, goes from the others too.
pub(super) fn refresh(support: &Path, home: &Path) -> Result<Tidy, String> {
    let mut manifest = load_manifest(support)?;
    let mut tidy = Tidy::default();
    if manifest.skill_targets.values().all(BTreeMap::is_empty) { return Ok(tidy); }
    // A folder that cannot be read now is not a folder without skills.
    std::fs::read_dir(home.join(".claude")).map_err(|_| "Nie można odczytać folderu Claude.".to_string())?;
    let current = sources(support, home)?;
    let before = serde_json::to_string(&manifest).map_err(|e| e.to_string())?;
    let whose: BTreeMap<String, &str> = super::AGENTS.into_iter()
        .flat_map(|agent| builtin::own_folders(support, home, agent).into_iter().map(move |dir| (normalize_key(&dir), agent))).collect();
    for (dir, skills) in &mut manifest.skill_targets {
        for (folder, managed) in std::mem::take(skills) {
            let dst = Path::new(dir).join(&folder);
            if !untouched(&dst, &managed) { continue; }
            let was = PathBuf::from(&managed.source);
            let now = match plugin_of(home, &was) {
                Some(plugin) => current.iter().find(|source| source.folder == folder && plugin_of(home, &source.dir).as_ref() == Some(&plugin)).map(|source| source.dir.clone()),
                None => was.join("SKILL.md").is_file().then(|| was.clone()),
            };
            let done = match now {
                Some(now) if normalize_key(&now) != normalize_key(&dst) => sync_skill_entry(&now, &dst, Some(&managed), cfg!(unix)),
                Some(_) => Ok(Some(managed.clone())),
                None => remove_managed_skill(&dst, &managed).map(|_| None),
            };
            match done {
                Ok(Some(managed)) => { skills.insert(folder, managed); }
                Ok(None) => { tidy.gone.insert(folder); }
                Err(_) => {
                    let agent = whose.get(dir).copied().unwrap_or("agent");
                    tidy.problems.push((agent.into(), files::cannot_write(agent, Path::new(dir))));
                    skills.insert(folder, managed);
                }
            }
        }
    }
    // A look that changed nothing writes nothing.
    if serde_json::to_string(&manifest).map_err(|e| e.to_string())? != before { save_manifest(support, &manifest)?; }
    Ok(tidy)
}
