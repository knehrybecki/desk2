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
    fn imported_account_is_not_polled_for_credentials() {
        let t = tempfile::tempdir().unwrap();
        let store = Store {
            accounts: vec![
                Stored { id: "external".into(), name: "Imported test".into(), agent: "claude".into(), dir: Some("/nonexistent/fixture".into()), api_provider: None, api_model: None },
                Stored { id: "managed".into(), name: "Managed test".into(), agent: "claude".into(), dir: None, api_provider: None, api_model: None },
            ],
            ..Store::default()
        };
        let accounts = pollable_usage_accounts(&store, t.path(), t.path());
        assert!(!accounts.iter().any(|a| a.id == "external"));
        assert!(accounts.iter().any(|a| a.id == "managed"));
        assert!(accounts.iter().any(|a| a.id == "claude-default"));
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
