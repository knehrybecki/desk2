use super::{
    DiscoveredSkill, McpScope, McpSpec, Plugin, Value, files, read_optional_text,
};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use toml_edit::{Array, DocumentMut, Item, Table, value};

pub(super) const PROJECT_CONFIG: &str = ".grok/config.toml";

pub(super) fn user_dir(home: &Path) -> PathBuf {
    std::env::var_os("GROK_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .filter(|_| home == crate::env::home())
        .unwrap_or_else(|| home.join(".grok"))
}

fn read_config(path: &Path) -> Result<DocumentMut, String> {
    read_optional_text(path)?
        .parse()
        .map_err(|_| "Niepoprawna konfiguracja Grok.".into())
}

fn contains(array: Option<&Item>, name: &str) -> bool {
    array
        .and_then(Item::as_array)
        .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(name)))
}

pub(super) fn servers(home: &Path, projects: &[String]) -> Result<Vec<McpSpec>, String> {
    let user_config = user_dir(home).join("config.toml");
    let user = read_config(&user_config)?;
    let mut servers = Vec::new();
    let mut scan = |text: &str, project: Option<&String>| -> Result<(), String> {
        let config: toml::Value =
            toml::from_str(text).map_err(|_| "Niepoprawna konfiguracja MCP Grok.")?;
        if let Some(entries) = config.get("mcp_servers").and_then(toml::Value::as_table) {
            for (name, entry) in entries {
                let mut config =
                    serde_json::to_value(entry).map_err(|_| "Niepoprawny serwer MCP Grok.")?;
                if !config.is_object()
                    || (config.get("url").is_none() && config.get("command").is_none())
                {
                    continue;
                }
                if contains(user.get("disabled_mcp_servers"), name) {
                    config["enabled"] = Value::Bool(false);
                }
                servers.push(McpSpec {
                    name: name.clone(),
                    config,
                    source: "grok".into(),
                    scope: if project.is_some() {
                        McpScope::Project
                    } else {
                        McpScope::Global
                    },
                    project_path: project.cloned(),
                });
            }
        }
        Ok(())
    };
    scan(&user.to_string(), None)?;
    for project in projects {
        // One project with a damaged file does not hide the servers of the others.
        let _ = read_optional_text(&Path::new(project).join(PROJECT_CONFIG))
            .and_then(|text| scan(&text, Some(project)));
    }
    Ok(servers)
}

pub(super) fn extend_skills(
    home: &Path,
    projects: &[String],
    rows: &mut Vec<DiscoveredSkill>,
) {
    let user = user_dir(home);
    // The skills are there also when the settings beside them are damaged.
    let config = read_config(&user.join("config.toml")).unwrap_or_default();
    let preferences = config.get("skills");
    let mut seen = HashSet::new();
    let first = rows.len();
    let mut scan = |dir: &Path, project: Option<&String>| {
        let name = if project.is_some() {
            "grok-project"
        } else {
            "grok-global"
        };
        crate::claude_import::scan_skills_dir(dir, name, project.cloned(), rows, &mut seen);
    };
    scan(&user.join("skills"), None);
    if let Some(paths) = preferences
        .and_then(|table| table.get("paths"))
        .and_then(Item::as_array)
    {
        for path in paths.iter().filter_map(toml_edit::Value::as_str) {
            let path = path
                .strip_prefix("~/")
                .map(|path| home.join(path))
                .unwrap_or_else(|| PathBuf::from(path));
            if path.is_absolute() {
                scan(&path, None);
            }
        }
    }
    for project in projects {
        scan(&Path::new(project).join(".grok/skills"), Some(project));
    }
    for row in &mut rows[first..] {
        let disabled = contains(
            preferences.and_then(|table| table.get("disabled")),
            &row.name,
        );
        row.synced_agents = if disabled {
            vec![]
        } else {
            vec!["grok".into()]
        };
    }
}

pub(super) fn extend_plugins(home: &Path, rows: &mut Vec<Plugin>) -> Result<(), String> {
    let user = user_dir(home);
    let config = read_config(&user.join("config.toml"))?;
    let disabled = config
        .get("plugins")
        .and_then(|table| table.get("disabled"));
    let Ok(entries) = std::fs::read_dir(user.join("plugins")) else {
        return Ok(());
    };
    for entry in entries.flatten().take(500) {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let manifest = [
            ".grok-plugin/plugin.json",
            "plugin.json",
            ".claude-plugin/plugin.json",
        ]
        .into_iter()
        .find_map(|file| {
            crate::project::read_regular(&path, Path::new(file), 64 * 1024)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        });
        let name = manifest
            .as_ref()
            .and_then(|manifest| manifest["name"].as_str())
            .or_else(|| path.file_name().and_then(|name| name.to_str()))
            .unwrap_or("");
        let has_components = [
            "skills",
            "commands",
            "agents",
            "hooks",
            ".mcp.json",
            ".lsp.json",
        ]
        .iter()
        .any(|component| path.join(component).exists());
        if name.is_empty() || (manifest.is_none() && !has_components) {
            continue;
        }
        let version = manifest
            .as_ref()
            .and_then(|manifest| manifest["version"].as_str())
            .unwrap_or("");
        rows.push(Plugin {
            id: format!("grok:{}", path.display()),
            name: name.into(),
            agent: "grok".into(),
            path: path.display().to_string(),
            enabled: !contains(disabled, name),
            version: version.into(),
        });
    }
    Ok(())
}

fn disabled_names(
    table: &mut dyn toml_edit::TableLike,
    key: &str,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    let list = table
        .entry(key)
        .or_insert(Item::Value(toml_edit::Value::Array(Array::new())))
        .as_array_mut()
        .ok_or("Niepoprawna lista wyłączeń w konfiguracji Grok.")?;
    list.retain(|entry| entry.as_str() != Some(name));
    if !enabled {
        list.push(name);
    }
    Ok(())
}

fn edit(
    support: &Path,
    home: &Path,
    update: impl FnOnce(&mut Table) -> Result<(), String>,
) -> Result<(), String> {
    let path = user_dir(home).join("config.toml");
    let mut config = read_config(&path)?;
    update(config.as_table_mut())?;
    files::save(support, "grok", &path, &config.to_string())
}

pub(super) fn set_mcp(
    support: &Path,
    home: &Path,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    edit(support, home, |root| {
        let server = root
            .get_mut("mcp_servers")
            .and_then(|table| table.get_mut(name))
            .and_then(Item::as_table_like_mut)
            .ok_or("Nie znaleziono serwera w konfiguracji Grok.")?;
        server.insert("enabled", value(enabled));
        disabled_names(root, "disabled_mcp_servers", name, enabled)
    })
}

pub(super) fn skill_enabled(home: &Path, name: &str) -> Result<bool, String> {
    let config = read_config(&user_dir(home).join("config.toml"))?;
    Ok(!contains(config.get("skills").and_then(|table| table.get("disabled")), name))
}

pub(super) fn set_skill(
    support: &Path,
    home: &Path,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    edit(support, home, |root| {
        let skills = root
            .entry("skills")
            .or_insert(Item::Table(Table::new()))
            .as_table_like_mut()
            .ok_or("Niepoprawna sekcja skills w konfiguracji Grok.")?;
        disabled_names(skills, "disabled", name, enabled)
    })
}
