//! Turning one skill off in the settings of one agent, where taking the link away is not enough:
//! the agent also finds the skill in a folder that it shares with others.
use super::super::*;
use toml_edit::{Array, ArrayOfTables, DocumentMut, Item, Table};

fn document(path: &Path) -> Result<DocumentMut, String> {
    read_optional_text(path)?.parse().map_err(|_| tr!("Plik ustawień agenta jest uszkodzony.", "The settings file of the agent is damaged.").to_string())
}

/// Codex takes the name of a skill or the path of its `SKILL.md`. A path of the folder, which Desk used to write, says nothing to it.
fn is_about(rule: &Table, name: &str, dirs: &[PathBuf]) -> bool {
    let text = |key: &str| rule.get(key).and_then(Item::as_str);
    text("name") == Some(name) || text("path").is_some_and(|path| dirs.iter().any(|dir| Path::new(path) == dir || Path::new(path) == dir.join("SKILL.md")))
}

pub(in super::super) fn codex_text(path: &Path, name: &str, dirs: &[PathBuf], enabled: bool) -> Result<String, String> {
    let mut root = document(path)?;
    if let Some(rules) = root.get_mut("skills").and_then(|skills| skills.get_mut("config")).and_then(Item::as_array_of_tables_mut) {
        rules.retain(|rule| !is_about(rule, name, dirs));
    }
    if !enabled {
        let refused = || tr!("Listy skilli w ustawieniach Codex nie da się bezpiecznie zmienić.", "The list of skills in the settings of Codex cannot be changed safely.").to_string();
        let mut section = Table::new();
        section.set_implicit(true);
        let skills = root.entry("skills").or_insert(Item::Table(section)).as_table_mut().ok_or_else(refused)?;
        let rules = skills.entry("config").or_insert(Item::ArrayOfTables(ArrayOfTables::new())).as_array_of_tables_mut().ok_or_else(refused)?;
        let mut rule = Table::new();
        rule.insert("name", toml_edit::value(name));
        rule.insert("enabled", toml_edit::value(false));
        rules.push(rule);
    }
    Ok(root.to_string())
}

pub(in super::super) fn codex_allows(path: &Path, name: &str, dirs: &[PathBuf]) -> Result<bool, String> {
    let root = document(path)?;
    let Some(rules) = root.get("skills").and_then(|skills| skills.get("config")).and_then(Item::as_array_of_tables) else { return Ok(true) };
    Ok(rules.iter()
        .filter(|rule| rule.get("name").and_then(Item::as_str) == Some(name)
            || rule.get("path").and_then(Item::as_str).is_some_and(|path| dirs.iter().any(|dir| Path::new(path) == dir.join("SKILL.md"))))
        .last().is_none_or(|rule| rule.get("enabled").and_then(Item::as_bool) != Some(false)))
}

pub(in super::super) fn vibe_dir(home: &Path) -> PathBuf {
    std::env::var_os("VIBE_HOME").map(PathBuf::from).filter(|dir| dir.is_absolute() && home == crate::env::home())
        .unwrap_or_else(|| home.join(".vibe"))
}

fn listed(root: &DocumentMut, key: &str, name: &str) -> bool {
    root.get(key).and_then(Item::as_array).is_some_and(|names| names.iter().any(|item| item.as_str() == Some(name)))
}

fn vibe_allows(home: &Path, name: &str) -> Result<bool, String> {
    let root = document(&vibe_dir(home).join("config.toml"))?;
    let only = root.get("enabled_skills").and_then(Item::as_array).is_some_and(|names| !names.is_empty());
    Ok(!listed(&root, "disabled_skills", name) && (!only || listed(&root, "enabled_skills", name)))
}

fn vibe_set(support: &Path, home: &Path, name: &str, enabled: bool) -> Result<(), String> {
    let path = vibe_dir(home).join("config.toml");
    let mut root = document(&path)?;
    let names = root.entry("disabled_skills").or_insert(toml_edit::value(Array::new())).as_array_mut()
        .ok_or_else(|| tr!("Niepoprawna lista wyłączonych skilli Vibe.", "The list of skills turned off in Vibe is not valid.").to_string())?;
    names.retain(|item| item.as_str() != Some(name));
    if !enabled { names.push(name); }
    files::save(support, "mistral-vibe", &path, &root.to_string())
}

/// Whether the settings of the agent let it use the skill, wherever it finds it.
pub(super) fn allows(support: &Path, home: &Path, agent: &str, skill: &DiscoveredSkill) -> Result<bool, String> {
    match agent {
        "codex" | "gemini" | "opencode" => {
            for path in config_paths(support, home, agent)? {
                if !skill_allowed(&path, skill, agent)? { return Ok(false); }
            }
            Ok(true)
        }
        "grok" => grok::skill_enabled(home, &skill.name),
        "mistral-vibe" => vibe_allows(home, &skill.name),
        _ => Ok(true),
    }
}

pub(super) fn set(support: &Path, home: &Path, agent: &str, skill: &DiscoveredSkill, enabled: bool) -> Result<(), String> {
    match agent {
        "codex" | "gemini" | "opencode" => skill_config(support, home, skill, agent, enabled)?,
        "grok" => grok::set_skill(support, home, &skill.name, enabled)?,
        "mistral-vibe" => vibe_set(support, home, &skill.name, enabled)?,
        _ => return Err(tr!("Antigravity czyta ten skill ze wspólnego folderu ~/.agents/skills i nie umie go pominąć.", "Antigravity reads this skill from the shared folder ~/.agents/skills and cannot skip it.").into()),
    }
    if enabled && !allows(support, home, agent, skill)? {
        return Err(tr!("Ustawienia tego agenta wyłączają ten skill inną regułą.", "Another rule in the settings of this agent turns this skill off.").into());
    }
    Ok(())
}
