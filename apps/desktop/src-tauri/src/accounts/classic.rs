//! One-time, metadata-only import from classic Desk. No account folder is opened.
use super::*;
use crate::{layout, tmux::SessionInfo};

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Classic {
    claude_accounts: Vec<ClassicAccount>,
    tile_accounts: BTreeMap<String, String>,
    project_accounts: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct ClassicAccount { id: String, name: String, dir: String }

fn external_dir(dir: &str, home: &Path) -> Option<String> {
    let path = if dir == "~" { home.to_path_buf() }
        else if let Some(rest) = dir.strip_prefix("~/") { home.join(rest) }
        else { PathBuf::from(dir) };
    path.is_absolute().then(|| path.to_string_lossy().into_owned())
}

pub fn import_classic(support: &Path, home: &Path, layout: &mut layout::Layout) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut store = load_strict(support)?;
        if store.classic_imported { return Ok(()); }
        let path = support.join("layout.json");
        let data = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("read classic account metadata: {e}")),
        };
        // Classic Desk owns recovery of malformed files. Leave it byte-for-byte unchanged.
        let Ok(old) = serde_json::from_str::<Classic>(&data) else { return Ok(()); };
        let mut ids = BTreeMap::new();
        let mut first = None;
        for account in old.claude_accounts {
            if account.id.is_empty() || ids.contains_key(&account.id) { continue; }
            let Ok(name) = clean_name(&account.name) else { continue; };
            let id = if account.dir.is_empty() {
                store.builtin_names.entry("claude".into()).or_insert(name);
                builtin_id("claude")
            } else {
                let Some(dir) = external_dir(&account.dir, home) else { continue; };
                if let Some(existing) = store.accounts.iter().find(|a| a.agent == "claude" && a.dir.as_deref() == Some(&dir)) {
                    existing.id.clone()
                } else {
                    let safe = account.id.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') && account.id.len() <= 100;
                    let base = if safe { account.id.clone() } else { format!("claude-classic-{}", slug(&name)) };
                    let mut id = base.clone();
                    let mut n = 2;
                    while store.accounts.iter().any(|a| a.id == id) || AGENTS.iter().any(|a| builtin_id(a) == id) {
                        id = format!("{base}-{n}"); n += 1;
                    }
                    store.accounts.push(Stored { id: id.clone(), agent: "claude".into(), name, dir: Some(dir), api_provider: None, api_model: None });
                    id
                }
            };
            if first.is_none() { first = Some(id.clone()); }
            ids.insert(account.id, id);
        }
        // Fill holes only. Desk 2 changes always win, including choices created before this migration.
        for (key, value) in old.tile_accounts {
            if let Some(id) = ids.get(&value) { layout.tile_accounts.entry(key).or_insert_with(|| id.clone()); }
        }
        for (key, value) in old.project_accounts {
            if let Some(id) = ids.get(&value) { layout.project_accounts.entry(key).or_insert_with(|| id.clone()); }
        }
        for value in layout.tile_accounts.values_mut().chain(layout.project_accounts.values_mut()) {
            if !store.accounts.iter().any(|a| a.id == *value) && *value != builtin_id("claude") {
                if let Some(id) = ids.get(value) { *value = id.clone(); }
            }
        }
        if let Some(first) = first { store.defaults.entry("claude".into()).or_insert(first); }
        // Only unambiguous aliases apply to live tmux tags, which hold no directory metadata.
        store.classic_ids = ids.into_iter().filter(|(old, new)| old == new || !store.accounts.iter().any(|a| &a.id == old)).collect();
        layout::save(&layout::desk2_path(support), layout).map_err(|e| e.to_string())?;
        store.classic_imported = true;
        save(support, &store)
    })
}

/// Imported tags are normalized for display and identity matching, not rewritten in tmux.
pub fn session_accounts(support: &Path, mut sessions: Vec<SessionInfo>) -> Vec<SessionInfo> {
    let ids = load_strict(support).map(|s| s.classic_ids).unwrap_or_default();
    for session in &mut sessions {
        if session.agent == "claude" {
            if let Some(id) = ids.get(&session.account) { session.account = id.clone(); }
        }
    }
    sessions
}

/// Explicit choice, saved tile, saved project, then the agent default in resolve_env.
pub fn session_choice(layout: &layout::Layout, path: &str, agent: &str, instance: u32, explicit: Option<String>) -> Option<String> {
    explicit.or_else(|| {
        if agent != "claude" { return None; }
        let key = if instance == 0 { path.to_string() } else { format!("claude#{instance}:{path}") };
        layout.tile_accounts.get(&key).or_else(|| layout.project_accounts.get(path)).cloned()
    })
}

/// Whose choice the account of a delegated session is. Nobody chose the default one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Whose {
    Lead,
    Project,
    Default,
}

/// For a session that another one gives work to: the account of that `lead` (agent and account), then the project's,
/// then the agent's default. A tile that was in the same place before has no say, its account may be used up.
pub fn delegated_choice(
    layout: &layout::Layout, accounts: &[Account], path: &str, agent: &str, lead: Option<(&str, &str)>, is_worktree_of: impl Fn(&Path, &Path) -> bool,
) -> Option<(String, Whose)> {
    let there = |id: &&str| accounts.iter().any(|a| a.agent == agent && a.id == *id);
    let of_project = || {
        let own = &layout.project_accounts;
        own.get(path).or_else(|| own.iter().find(|(project, _)| is_worktree_of(Path::new(project), Path::new(path))).map(|(_, id)| id)).map(String::as_str)
    };
    lead.filter(|(of, _)| *of == agent).map(|(_, id)| id).filter(there).map(|id| (id, Whose::Lead))
        .or_else(|| (agent == "claude").then(of_project).flatten().filter(there).map(|id| (id, Whose::Project)))
        .or_else(|| accounts.iter().find(|a| a.agent == agent && a.is_default).map(|a| (a.id.as_str(), Whose::Default)))
        .map(|(id, whose)| (id.to_string(), whose))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_tilde_without_opening_or_creating_the_directory() {
        let t = tempfile::tempdir().unwrap();
        let support = t.path().join("support");
        let home = t.path().join("fictional-home");
        std::fs::create_dir_all(&support).unwrap();
        std::fs::write(support.join("layout.json"), r#"{"claudeAccounts":[{"id":"office","name":"Biuro test","dir":"~/.claude-biuro test"}],"projectAccounts":{"/p":"office"}}"#).unwrap();
        let mut layout = layout::Layout::default();
        import_classic(&support, &home, &mut layout).unwrap();
        assert_eq!(list(&support, &home)[1].dir, home.join(".claude-biuro test").display().to_string());
        assert!(!home.exists());
        assert_eq!(session_choice(&layout, "/p", "claude", 2, None).as_deref(), Some("office"));
        assert_eq!(session_choice(&layout, "/p", "codex", 2, None), None);
        assert_eq!(session_choice(&layout, "/p", "claude", 2, Some("claude-default".into())).as_deref(), Some("claude-default"));
        layout.project_accounts.insert("/p".into(), "claude-default".into());
        import_classic(&support, &home, &mut layout).unwrap();
        assert_eq!(layout.project_accounts["/p"], "claude-default");
        remove(&support, "office").unwrap();
        import_classic(&support, &home, &mut layout).unwrap();
        assert!(list(&support, &home).iter().all(|a| a.id != "office"));
        assert!(!home.exists());
    }

    #[test]
    fn a_delegated_session_never_takes_the_account_of_a_tile_that_was_there_before() {
        let all: Vec<Account> = [("claude-default", "claude", true), ("firma2", "claude", false), ("codex-default", "codex", true)].map(|(id, agent, is_default)| Account {
            id: id.into(), agent: agent.into(), name: id.into(), dir: String::new(), builtin: is_default, is_default, api_provider: None, api_model: None,
        }).into();
        let mut layout = layout::Layout::default();
        layout.tile_accounts.insert("claude#2:/p".into(), "firma2".into());
        let choose = |layout: &layout::Layout, path: &str, agent: &str, lead| delegated_choice(layout, &all, path, agent, lead, |project, dir| project == Path::new("/p") && dir == Path::new("/copy")).map(|(id, _)| id);
        // The account goes on explicitly, so `session_choice` does not look at the tile.
        assert_eq!(choose(&layout, "/p", "claude", None).as_deref(), Some("claude-default"));
        layout.project_accounts.insert("/p".into(), "firma2".into());
        assert_eq!(choose(&layout, "/p", "claude", None).as_deref(), Some("firma2"));
        assert_eq!(choose(&layout, "/copy", "claude", None).as_deref(), Some("firma2"), "a worktree is the same project");
        assert_eq!(choose(&layout, "/other", "claude", None).as_deref(), Some("claude-default"));
        assert_eq!(choose(&layout, "/p", "claude", Some(("claude", "claude-default"))).as_deref(), Some("claude-default"), "the lead comes first");
        assert_eq!(choose(&layout, "/p", "codex", Some(("claude", "firma2"))).as_deref(), Some("codex-default"), "another agent signs in on its own");
        assert_eq!(choose(&layout, "/p", "claude", Some(("claude", "removed"))).as_deref(), Some("firma2"));
        assert_eq!(choose(&layout, "/p", "opencode", None), None);
        let whose = |path: &str, agent: &str, lead| delegated_choice(&layout, &all, path, agent, lead, |_, _| false).unwrap().1;
        assert_eq!([whose("/p", "claude", Some(("claude", "claude-default"))), whose("/p", "claude", None), whose("/other", "claude", None), whose("/p", "codex", Some(("claude", "firma2")))],
            [Whose::Lead, Whose::Project, Whose::Default, Whose::Default]);
    }

    /// An account taken over from the classic Desk has its limits shown like any other, from its own folder.
    #[test]
    fn imported_account_shows_its_own_limits_or_says_why_not() {
        use crate::usage::{Problem, fake};
        let t = tempfile::tempdir().unwrap();
        let (support, home, state) = (t.path().join("s"), t.path().join("h"), t.path().join("state"));
        let external = home.join(".claude-two");
        let store = Store {
            accounts: vec![Stored { id: "external".into(), name: "Imported test".into(), agent: "claude".into(), dir: Some(external.display().to_string()), api_provider: None, api_model: None }],
            ..Store::default()
        };
        std::fs::create_dir_all(&support).unwrap();
        save(&support, &store).unwrap();
        let of = |id: &str| report(&support, &home, &state, &["claude".into()]).into_iter().find(|r| r.usage.account_id == id).unwrap();
        let out = of("external");
        assert_eq!((out.problem, out.usage.windows.len()), (Some(Problem::SignedOut), 0));
        assert!(out.login_command.unwrap().contains(".claude-two"));
        assert!(usage(&support, &home, &state, &["claude".into()]).is_empty(), "no reading is no row for the others");
        fake::login(&external);
        fake::answer(Some(serde_json::json!({"five_hour": null, "seven_day": {"utilization": 41.0, "resets_at": fake::iso(fake::clock() + 86_400)}})));
        fake::wait(300);
        let before = fake::clock();
        let back = of("external");
        assert_eq!((back.problem, back.login_command, back.usage.windows[0].used_percent), (None, None, 41.0));
        // The clock may pass a second meanwhile.
        assert!(back.checked_at.is_some_and(|at| (before..=fake::clock()).contains(&at)));
    }

    #[test]
    fn imported_live_sessions_reuse_the_same_account_only() {
        let t = tempfile::tempdir().unwrap();
        let mut store = Store::default();
        store.classic_ids.insert("main".into(), "claude-default".into());
        save(t.path(), &store).unwrap();
        let sessions = session_accounts(t.path(), vec![
            SessionInfo { slug: "classic-main".into(), path: "/p".into(), agent: "claude".into(), instance: 0, account: "main".into() },
            SessionInfo { slug: "classic-work".into(), path: "/p".into(), agent: "claude".into(), instance: 1, account: "studio".into() },
        ]);
        assert_eq!(crate::tmux::existing_session(&sessions, "/p", "claude", 0, "new", "claude-default").unwrap().slug, "classic-main");
        assert_eq!(crate::tmux::existing_session(&sessions, "/p", "claude", 1, "new", "studio").unwrap().slug, "classic-work");
        assert!(crate::tmux::existing_session(&sessions, "/p", "claude", 1, "new", "other").is_none());
    }
}
