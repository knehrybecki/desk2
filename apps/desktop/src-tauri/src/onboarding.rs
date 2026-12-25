//! First-run preferences and explicit, read-only discovery. No agent process is started here.
pub mod permissions;

use serde::{Deserialize, Serialize};
use std::{io::{Read, Write}, path::Path, sync::{Mutex, OnceLock}};

const MAX_FILE: u64 = 1024 * 1024;
static WRITER: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub shown: bool,
    pub owner_name: String,
    pub agent: String,
    pub project_path: String,
    pub permissions_reviewed: bool,
    pub voice_enabled: Option<bool>,
    pub gestures_enabled: Option<bool>,
    pub window_theme: String,
    pub phone: Decision,
    pub legacy: Decision,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision { #[default] Pending, Skipped, Done }

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Patch {
    pub owner_name: Option<String>,
    pub agent: Option<String>,
    pub project_path: Option<String>,
    pub permissions_reviewed: Option<bool>,
    pub voice_enabled: Option<bool>,
    pub gestures_enabled: Option<bool>,
    pub window_theme: Option<String>,
    pub phone: Option<Decision>,
    pub legacy: Option<Decision>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub agent: String,
    pub name: String,
    /// Directory detection is not a claim that the provider accepted a login.
    pub present: bool,
    pub login_hint: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub state: Settings,
    pub system_name: Option<String>,
    pub project_exists: bool,
    pub agents: Vec<crate::agents::AgentInfo>,
    pub accounts: Vec<Account>,
    pub permissions: permissions::Statuses,
    pub legacy: &'static str,
    pub paired: bool,
    pub platform: &'static str,
}

fn read_bounded(path: &Path) -> Result<Option<String>, String> {
    let meta = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.file_type().is_file() || meta.len() > MAX_FILE {
        return Err(tr!("Nieprawidłowy plik ustawień.", "Invalid settings file.").into());
    }
    let mut value = String::new();
    std::fs::File::open(path).map_err(|e| e.to_string())?.take(MAX_FILE + 1)
        .read_to_string(&mut value).map_err(|e| e.to_string())?;
    if value.len() as u64 > MAX_FILE { return Err("Settings file is too large".into()); }
    Ok(Some(value))
}

pub fn load(support: &Path) -> Result<Settings, String> {
    match read_bounded(&support.join("desk2-onboarding.json"))? {
        None => Ok(Settings::default()),
        Some(text) => serde_json::from_str(&text).map_err(|_| tr!(
            "Nie można odczytać ustawień pierwszego uruchomienia. Plik pozostał bez zmian.",
            "Cannot read first-run settings. The file was left unchanged."
        ).into()),
    }
}

fn write(support: &Path, settings: &Settings) -> Result<(), String> {
    std::fs::create_dir_all(support).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(support).map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(support.join("desk2-onboarding.json")).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn mark_shown(support: &Path) -> Result<Settings, String> {
    let _guard = WRITER.lock().map_err(|_| "Settings busy")?;
    let mut state = load(support)?;
    state.shown = true;
    write(support, &state)?;
    Ok(state)
}

fn valid_name(value: &str) -> Option<String> {
    let name = value.trim();
    (!name.is_empty() && name.chars().count() <= 80 && !name.chars().any(char::is_control))
        .then(|| name.to_owned())
}

pub fn save(support: &Path, layout_path: &Path, patch: Patch, agents: &[crate::agents::AgentInfo], paired: bool) -> Result<Settings, String> {
    let _guard = WRITER.lock().map_err(|_| "Settings busy")?;
    let mut state = load(support)?;
    if let Some(name) = patch.owner_name {
        state.owner_name = valid_name(&name).ok_or_else(|| tr!("Wpisz imię (do 80 znaków).", "Enter your name (up to 80 characters)."))?;
    }
    if let Some(agent) = patch.agent {
        if !agents.iter().any(|a| a.id == agent && a.installed) {
            return Err(tr!("Najpierw zainstaluj wybranego agenta albo wybierz terminal.", "Install the selected agent first or choose the terminal.").into());
        }
        state.agent = agent;
    }
    let project = if let Some(path) = patch.project_path {
        let path = Path::new(&path);
        if !path.is_absolute() || !path.is_dir() {
            return Err(tr!("Wybierz istniejący folder projektu.", "Choose an existing project folder.").into());
        }
        let path = path.canonicalize().map_err(|e| e.to_string())?.display().to_string();
        state.project_path = path.clone();
        Some(path)
    } else { None };
    if let Some(value) = patch.permissions_reviewed { state.permissions_reviewed = value; }
    if let Some(value) = patch.voice_enabled { state.voice_enabled = Some(value); }
    if let Some(value) = patch.gestures_enabled { state.gestures_enabled = Some(value); }
    if let Some(theme) = patch.window_theme {
        if !["obsidian", "zorza", "zachod", "glebia", "neon", "tokyo", "las", "grafit", "light", "mgla", "sakura", "kontrast"].contains(&theme.as_str()) {
            return Err(tr!("Nieznany motyw.", "Unknown theme.").into());
        }
        state.window_theme = theme;
    }
    if let Some(choice) = patch.phone {
        if choice == Decision::Done && !paired {
            return Err(tr!("Telefon nie jest jeszcze połączony.", "The phone is not paired yet.").into());
        }
        state.phone = choice;
    }
    if let Some(choice) = patch.legacy {
        if choice == Decision::Done {
            return Err(tr!("Użyj przycisku importowania.", "Use the import button.").into());
        }
        state.legacy = choice;
    }
    if let Some(project) = project {
        // Do not call the recovering loader: a malformed layout must not be overwritten.
        let mut layout = read_layout(layout_path)?;
        if !layout.extra_folders.contains(&project) { layout.extra_folders.push(project); }
        crate::layout::save(layout_path, &layout).map_err(|e| e.to_string())?;
    }
    write(support, &state)?;
    Ok(state)
}

pub fn read_layout(path: &Path) -> Result<crate::layout::Layout, String> {
    match read_bounded(path)? {
        None => Ok(crate::layout::Layout::default()),
        Some(text) => serde_json::from_str(&text).map_err(|_| tr!("Nie można odczytać układu. Nic nie nadpisano.", "Cannot read the layout. Nothing was overwritten.").into()),
    }
}

/// Import only compatible UI preferences and folder references, never credentials,
/// runtime files, hooks, account stores, commands or automatic session starts.
pub fn import_legacy(support: &Path, layout_path: &Path) -> Result<Settings, String> {
    let _guard = WRITER.lock().map_err(|_| "Settings busy")?;
    let mut state = load(support)?;
    let legacy_path = support.join("layout.json");
    if legacy_path == layout_path || !legacy_path.is_file() {
        return Err(tr!("Nie znaleziono danych poprzedniego Desku.", "No previous Desk data was found.").into());
    }
    let old = read_layout(&legacy_path)?;
    let mut current = read_layout(layout_path)?;
    for path in old.extra_folders {
        if Path::new(&path).is_absolute() && Path::new(&path).is_dir() && !current.extra_folders.contains(&path) {
            current.extra_folders.push(path);
        }
    }
    // Keep settings the person has already changed in the new app.
    let defaults = crate::layout::Layout::default();
    if current.theme == defaults.theme { current.theme = old.theme; }
    if current.language.is_empty() && ["pl", "en"].contains(&old.language.as_str()) { current.language = old.language; }
    if current.font_size == defaults.font_size && (8.0..=32.0).contains(&old.font_size) { current.font_size = old.font_size; }
    crate::layout::save(layout_path, &current).map_err(|e| e.to_string())?;
    state.legacy = Decision::Done;
    write(support, &state)?;
    Ok(state)
}

pub fn snapshot(support: &Path, home: &Path, layout: &crate::layout::Layout, paired: bool) -> Result<Snapshot, String> {
    let state = load(support)?;
    let accounts = crate::accounts::list(support, home).into_iter().map(|account| Account {
        present: Path::new(&account.dir).is_dir(),
        login_hint: crate::accounts::login_command(&account),
        id: account.id, agent: account.agent, name: account.name,
    }).collect();
    Ok(Snapshot {
        system_name: system_name(), project_exists: !state.project_path.is_empty() && Path::new(&state.project_path).is_dir(),
        agents: crate::agents::list_available(&layout.agents), accounts,
        permissions: permissions::statuses(),
        legacy: if support.join("layout.json").is_file() { "available" } else { "missing" },
        paired, platform: std::env::consts::OS, state,
    })
}

fn system_name() -> Option<String> {
    static NAME: OnceLock<Option<String>> = OnceLock::new();
    NAME.get_or_init(|| {
        #[cfg(all(target_os = "macos", not(test)))]
        {
            let result = std::process::Command::new("/usr/bin/id").arg("-F")
                .stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output().ok()?;
            if !result.status.success() { return None; }
            let full = String::from_utf8(result.stdout).ok()?;
            return full.split_whitespace().next().and_then(valid_name);
        }
        #[cfg(any(not(target_os = "macos"), test))]
        None
    }).clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent() -> crate::agents::AgentInfo {
        crate::agents::AgentInfo { id: "claude".into(), name: "Claude Code".into(), command: "claude".into(), installed: true, installable: false, builtin: true, acp: false, acp_modes: false, brake: None, install_hint: String::new() }
    }

    #[test]
    fn first_run_is_claimed_once_and_choices_survive_restart() {
        let root = tempfile::tempdir().unwrap();
        let path = crate::layout::desk2_path(root.path());
        assert!(!load(root.path()).unwrap().shown);
        mark_shown(root.path()).unwrap();
        save(root.path(), &path, Patch { owner_name: Some("  Zofia  ".into()), voice_enabled: Some(false), gestures_enabled: Some(false), ..Default::default() }, &[], false).unwrap();
        let state = load(root.path()).unwrap();
        assert!(state.shown);
        assert_eq!(state.owner_name, "Zofia");
        assert_eq!(state.voice_enabled, Some(false));
        assert_eq!(state.gestures_enabled, Some(false));
    }

    #[test]
    fn saved_folder_is_added_to_actual_layout_without_starting_a_session() {
        let root = tempfile::tempdir().unwrap();
        let path = crate::layout::desk2_path(root.path());
        let project = root.path().join("Project with spaces");
        std::fs::create_dir(&project).unwrap();
        for _ in 0..2 {
            save(root.path(), &path, Patch { agent: Some("claude".into()), project_path: Some(project.display().to_string()), ..Default::default() }, &[agent()], false).unwrap();
        }
        let layout = read_layout(&path).unwrap();
        assert_eq!(layout.extra_folders.len(), 1);
        assert!(layout.autostart.is_empty());
        assert!(layout.lanes.iter().all(Vec::is_empty));
    }

    #[test]
    fn rejects_unknown_agent_missing_folder_fake_pairing_or_import() {
        let root = tempfile::tempdir().unwrap();
        let path = crate::layout::desk2_path(root.path());
        for patch in [
            Patch { agent: Some("missing".into()), ..Default::default() },
            Patch { project_path: Some(root.path().join("missing").display().to_string()), ..Default::default() },
            Patch { phone: Some(Decision::Done), ..Default::default() },
            Patch { legacy: Some(Decision::Done), ..Default::default() },
        ] { assert!(save(root.path(), &path, patch, &[], false).is_err()); }
        assert_eq!(load(root.path()).unwrap(), Settings::default());
        assert!(!path.exists());
    }

    #[test]
    fn broken_settings_and_layout_are_never_silently_overwritten() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("desk2-onboarding.json");
        std::fs::write(&file, "broken").unwrap();
        assert!(mark_shown(root.path()).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "broken");
    }

    #[test]
    fn legacy_import_is_opt_in_selective_idempotent_and_read_only() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("Example project");
        std::fs::create_dir(&project).unwrap();
        let old = serde_json::json!({"extraFolders":[project],"theme":"light","language":"pl","fontSize":14,"autostart":["forbidden"],"runs":{"x":"do-not-run"},"secret":"not-copied"}).to_string();
        let old_path = root.path().join("layout.json");
        std::fs::write(&old_path, &old).unwrap();
        let path = crate::layout::desk2_path(root.path());
        assert_eq!(load(root.path()).unwrap().legacy, Decision::Pending);
        assert!(!path.exists());
        for _ in 0..2 { import_legacy(root.path(), &path).unwrap(); }
        let layout = read_layout(&path).unwrap();
        assert_eq!(layout.extra_folders.len(), 1);
        assert!(layout.autostart.is_empty());
        assert!(layout.runs.is_empty());
        assert_eq!(layout.theme, "light");
        assert_eq!(std::fs::read_to_string(old_path).unwrap(), old);
        assert!(!std::fs::read_to_string(path).unwrap().contains("not-copied"));
        assert_eq!(load(root.path()).unwrap().legacy, Decision::Done);
    }
}
