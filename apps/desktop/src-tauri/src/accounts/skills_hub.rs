//! Explicit, per-agent configuration changes for the Skills hub.
//! Discovery is read-only. Mutations use the account writers and keep backups.
use super::*;
use crate::claude_import::{ClaudeImportSummary, DiscoveredSkill, McpScope};
mod grok;

const AGENT_TARGETS: [&str; 4] = ["claude", "codex", "gemini", "opencode"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub id: String,
    pub name: String,
    pub agent: String,
    pub path: String,
    pub enabled: bool,
    pub version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    pub summary: ClaudeImportSummary,
    pub plugins: Vec<Plugin>,
}

#[derive(Clone, Serialize, Deserialize)]
struct AddedServer {
    name: String,
    config: Value,
    #[serde(default)]
    claude_enabled: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct HubStore {
    #[serde(default)]
    servers: Vec<AddedServer>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddInput {
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub env_names: Vec<String>,
    pub agent: String,
}

fn read_store(support: &Path) -> Result<HubStore, String> {
    let text = read_optional_text(&support.join("skills-hub.json"))?;
    if text.is_empty() { return Ok(HubStore::default()); }
    serde_json::from_str(&text).map_err(|_| "Nie można odczytać konfiguracji centrum skilli.".into())
}

fn write_store(path: &Path, store: &HubStore) -> Result<(), String> {
    write_atomic(path, &serde_json::to_vec_pretty(store).map_err(|e| e.to_string())?)
}

/// Only servers explicitly enabled in the hub are injected into Desk launches.
pub(crate) fn claude_session_servers(support: &Path) -> Result<serde_json::Map<String, Value>, String> {
    Ok(read_store(support)?.servers.into_iter()
        .filter(|server| server.claude_enabled)
        .map(|server| (server.name, server.config))
        .collect())
}

fn added_spec(server: &AddedServer) -> McpSpec {
    McpSpec { name: server.name.clone(), config: server.config.clone(), source: "desk".into(), scope: McpScope::Global, project_path: None }
}

fn specs(support: &Path, home: &Path, projects: &[String]) -> Result<Vec<McpSpec>, String> {
    let mut items = claude_import::read_mcp_specs(home, projects);
    items.extend(read_store(support)?.servers.iter().map(added_spec));
    items.extend(grok::servers(home, projects)?);
    Ok(items)
}

fn skills(home: &Path, projects: &[String], mut skills: Vec<DiscoveredSkill>) -> Result<Vec<DiscoveredSkill>, String> {
    grok::extend_skills(home, projects, &mut skills)?;
    Ok(skills)
}

fn config_paths(support: &Path, home: &Path, agent: &str) -> Result<Vec<PathBuf>, String> {
    if !AGENT_TARGETS.contains(&agent) {
        return Err("Ten agent nie ma obsługiwanej ścieżki zapisu konfiguracji.".into());
    }
    // Discovery identifies the original user's Claude configuration. Its switch
    // changes only that source's preferences, never another account's secrets.
    if agent == "claude" { return Ok(vec![home.join(".claude/settings.json")]); }
    if agent == "opencode" { return Ok(vec![opencode_file(support)]); }
    let store = load_strict(support)?;
    let mut paths: Vec<_> = accounts_from_store(&store, support, home).into_iter()
        .filter(|a| a.agent == agent)
        .map(|a| if agent == "codex" { PathBuf::from(a.dir).join("config.toml") } else { PathBuf::from(a.dir).join(".gemini/settings.json") })
        .collect();
    paths.sort(); paths.dedup();
    Ok(paths)
}

fn codex_key(spec: &McpSpec) -> Result<String, String> {
    let generated = claude_import::try_to_codex_toml(std::slice::from_ref(spec))?;
    let value: toml::Value = toml::from_str(&generated).map_err(|_| "Niepoprawna konfiguracja MCP.".to_string())?;
    value.get("mcp_servers").and_then(toml::Value::as_table).and_then(|v| v.keys().next()).cloned()
        .ok_or_else(|| "Brak konfiguracji MCP.".into())
}

fn config_has(path: &Path, agent: &str, spec: &McpSpec) -> Result<bool, String> {
    if agent == "claude" {
        let root = read_json_object(path)?;
        return Ok(spec.source != "desk" && spec.config["enabled"].as_bool() != Some(false) && spec.config["disabled"].as_bool() != Some(true) && !claude_denied(&root,spec));
    }
    if agent == "codex" {
        let text = read_optional_text(path)?;
        if text.trim().is_empty() { return Ok(false); }
        let root: toml::Value = toml::from_str(&text).map_err(|_| "Niepoprawny plik konfiguracji Codex.".to_string())?;
        let key = codex_key(spec)?;
        return Ok(root.get("mcp_servers").and_then(|v| v.get(&key)).is_some_and(|v| v.get("enabled").and_then(toml::Value::as_bool) != Some(false)));
    }
    let root = read_json_object(path)?;
    let section = if agent == "opencode" { "mcp" } else { "mcpServers" };
    Ok(root.get(section).and_then(|v| v.get(&spec.name)).is_some_and(|v| v.get("enabled").and_then(Value::as_bool) != Some(false) && v.get("disabled").and_then(Value::as_bool) != Some(true)))
}

fn glob_matches(pattern: &str, value: &str) -> bool {
    let parts: Vec<_> = pattern.split('*').collect();
    if parts.len() == 1 { return pattern == value; }
    let Some(mut rest) = value.strip_prefix(parts[0]) else { return false; };
    for part in &parts[1..parts.len()-1] {
        let Some((_,tail))=rest.split_once(part) else { return false; }; rest=tail;
    }
    rest.ends_with(parts[parts.len()-1])
}

fn claude_denied(root: &serde_json::Map<String,Value>, spec: &McpSpec) -> bool {
    root.get("deniedMcpServers").and_then(Value::as_array).is_some_and(|items| items.iter().any(|entry| {
        entry["serverName"].as_str() == Some(&spec.name)
            || entry["serverUrl"].as_str().zip(spec.config["url"].as_str()).is_some_and(|(pattern,url)|glob_matches(pattern,url))
            || entry["serverCommand"].as_array().is_some_and(|values| {
                let mut command=vec![spec.config["command"].clone()];
                command.extend(spec.config["args"].as_array().cloned().unwrap_or_default());
                !command[0].is_null() && values == &command
            })
    }))
}

fn set_claude_mcp(home: &Path, spec: &McpSpec, enabled: bool) -> Result<(),String> {
    if spec.source == "desk" { return Err("Ten serwer nie jest zapisany w źródłowej konfiguracji Claude. Wybierz innego agenta.".into()); }
    let path=home.join(".claude/settings.json"); let mut root=read_json_object(&path)?;
    let denied=root.entry("deniedMcpServers").or_insert_with(||serde_json::json!([])).as_array_mut().ok_or("Niepoprawna lista deniedMcpServers.")?;
    // The user's exact named selection is the only rule changed here. A broader
    // command/URL restriction is never removed implicitly.
    denied.retain(|entry| !(entry.as_object().is_some_and(|v|v.len()==1) && entry["serverName"].as_str()==Some(&spec.name)));
    if !enabled { denied.push(serde_json::json!({"serverName":spec.name})); }
    if enabled && claude_denied(&root,spec) { return Err("Serwer pozostaje wyłączony przez regułę polecenia lub URL w konfiguracji Claude.".into()); }
    let mut edits=McpEdits::default(); edits.json.push((path.clone(),Value::Object(root),BTreeSet::new()));
    backup(&path)?; edits.commit(None)?; Ok(())
}

/// Config backups remain beside the original, with the same private mode as account writes.
fn backup(path: &Path) -> Result<(), String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            let copy = path.with_file_name(format!("{name}.desk-backup-{:016x}", rand::random::<u64>()));
            write_atomic(&copy, &bytes)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Nie można utworzyć kopii konfiguracji agenta.".into()),
    }
}

/// Remove just one selected server table, preserving comments and unrelated config.
fn without_codex_table(text: &str, key: &str) -> Result<String, String> {
    let prefix = format!("mcp_servers.{key}");
    let mut dropping = false;
    let mut out = String::new();
    for line in text.split_inclusive('\n') {
        let trim = line.trim();
        if trim.starts_with('[') {
            let header = trim.split('#').next().unwrap_or(trim).trim().trim_start_matches('[').trim_end_matches(']');
            dropping = header == prefix || header.starts_with(&format!("{prefix}."));
        }
        if !dropping { out.push_str(line); }
    }
    let root: toml::Value = toml::from_str(&out).map_err(|_| "Nie można bezpiecznie zmienić konfiguracji Codex.".to_string())?;
    if root.get("mcp_servers").and_then(|v| v.get(key)).is_some() {
        return Err("Ten zapis serwera w TOML wymaga zmiany w edytorze konfiguracji.".into());
    }
    Ok(out)
}

fn set_mcp(support: &Path, home: &Path, spec: &McpSpec, agent: &str, enabled: bool) -> Result<(), String> {
    if !spec.is_global() { return Err("Serwer projektu pozostaje przypisany do projektu. Zmień jego plik .mcp.json.".into()); }
    if agent == "claude" { return set_claude_mcp(home,spec,enabled); }
    claude_import::validate_exportable(std::slice::from_ref(spec))?;
    let paths = config_paths(support, home, agent)?;
    let mut edits = McpEdits::default();
    for path in &paths {
        if agent == "codex" {
            let old = read_optional_text(path)?;
            if !old.trim().is_empty() { let _: toml::Value = toml::from_str(&old).map_err(|_| "Niepoprawny plik konfiguracji Codex.".to_string())?; }
            let key = codex_key(spec)?;
            let mut next = without_codex_table(&old, &key)?;
            if enabled {
                next.push('\n');
                next.push_str(&claude_import::try_to_codex_toml(std::slice::from_ref(spec))?);
            }
            let _: toml::Value = toml::from_str(&next).map_err(|_| "Niepoprawna nowa konfiguracja Codex.".to_string())?;
            edits.toml.push((path.clone(), next));
        } else {
            let section = if agent == "opencode" { "mcp" } else { "mcpServers" };
            let converted = if agent == "opencode" { claude_import::try_to_opencode_json(std::slice::from_ref(spec))? } else { claude_import::try_to_gemini_json(std::slice::from_ref(spec))? };
            let mut root = read_json_object(path)?;
            let map = root.entry(section).or_insert_with(|| serde_json::json!({})).as_object_mut().ok_or("Niepoprawna sekcja MCP w konfiguracji agenta.")?;
            if enabled { map.insert(spec.name.clone(), converted.get(&spec.name).cloned().ok_or("Brak serwera MCP.")?); }
            else { map.remove(&spec.name); }
            edits.json.push((path.clone(), Value::Object(root), BTreeSet::new()));
        }
    }
    for path in &paths { backup(path)?; }
    edits.commit(None)?;
    Ok(())
}

fn skill_dirs(support: &Path, home: &Path, agent: &str) -> Result<Vec<PathBuf>, String> {
    if agent == "opencode" { return Ok(vec![home.join(".config/opencode/skills")]); }
    let paths = config_paths(support, home, agent)?;
    // Both Gemini and Codex read their native skills folder beside the config.
    Ok(paths.into_iter().map(|p| p.parent().unwrap().join("skills")).collect())
}

fn skill_config(support: &Path, home: &Path, skill: &claude_import::DiscoveredSkill, agent: &str, enabled: bool) -> Result<(), String> {
    let paths = config_paths(support, home, agent)?;
    let mut edits = McpEdits::default();
    for path in &paths {
        if agent == "codex" {
            let old = read_optional_text(path)?;
            let _: toml::Value = toml::from_str(&old).map_err(|_| "Niepoprawny plik konfiguracji Codex.".to_string())?;
            // A stable path-specific block does not overwrite unrelated skill preferences.
            let source = Path::new(&skill.path).parent().ok_or("Brak folderu skilla.")?;
            let name = source.file_name().unwrap_or_default().to_string_lossy();
            let begin = format!("# >>> desk skill {name}"); let end = format!("# <<< desk skill {name}");
            let target = path.parent().unwrap().join("skills").join(name.as_ref());
            let block = [source, target.as_path()].into_iter().map(|dir| format!("[[skills.config]]\npath = {}\nenabled = {enabled}\n",serde_json::to_string(&dir.display().to_string()).unwrap())).collect::<String>();
            let next = replace_named_block(&old,&block,&begin,&end)?;
            let _: toml::Value = toml::from_str(&next).map_err(|_| "Niepoprawna konfiguracja skilli Codex.".to_string())?;
            edits.toml.push((path.clone(),next));
        } else {
            let mut root = read_json_object(path)?;
            if agent == "claude" {
                if !matches!(skill.source.as_str(),"claude-global"|"agents-global") { return Err("Skill wtyczki pozostaje zarządzany przez konfigurację wtyczki Claude.".into()); }
                let overrides=root.entry("skillOverrides").or_insert_with(||serde_json::json!({})).as_object_mut().ok_or("Niepoprawna sekcja skillOverrides.")?;
                overrides.insert(skill.name.clone(),Value::String(if enabled {"on"} else {"off"}.into()));
            } else if agent == "gemini" {
                let skills = root.entry("skills").or_insert_with(|| serde_json::json!({})).as_object_mut().ok_or("Niepoprawna sekcja skills.")?;
                let disabled = skills.entry("disabled").or_insert_with(|| serde_json::json!([])).as_array_mut().ok_or("Niepoprawna lista wyłączonych skilli.")?;
                disabled.retain(|v| v.as_str() != Some(&skill.name));
                if !enabled { disabled.push(Value::String(skill.name.clone())); }
            } else {
                let name = Path::new(&skill.path).parent().and_then(Path::file_name).and_then(|v|v.to_str()).ok_or("Brak nazwy skilla.")?;
                let effect = if enabled { "allow" } else { "deny" };
                if root.contains_key("permission") {
                    // Existing V1 configurations retain their native schema.
                    let permission = root.get_mut("permission").and_then(Value::as_object_mut).ok_or("Niepoprawna sekcja permission.")?;
                    let skills = permission.entry("skill").or_insert_with(|| serde_json::json!({})).as_object_mut().ok_or("Globalna reguła skill wymaga zmiany w edytorze konfiguracji.")?;
                    skills.insert(name.into(),Value::String(effect.into()));
                } else {
                    let rules = root.entry("permissions").or_insert_with(|| serde_json::json!([])).as_array_mut().ok_or("Niepoprawna lista permissions.")?;
                    rules.retain(|v| !(v["action"] == "skill" && v["resource"] == name));
                    rules.push(serde_json::json!({"action":"skill","resource":name,"effect":effect}));
                }
            }
            edits.json.push((path.clone(),Value::Object(root),BTreeSet::new()));
        }
    }
    for path in &paths { backup(path)?; }
    edits.commit(None)?;
    Ok(())
}

fn skill_allowed(path: &Path, skill: &claude_import::DiscoveredSkill, agent: &str) -> Result<bool, String> {
    if agent == "codex" {
        let text = read_optional_text(path)?;
        let root: toml::Value = toml::from_str(&text).map_err(|_| "Niepoprawny plik konfiguracji Codex.".to_string())?;
        let source = Path::new(&skill.path).parent().unwrap();
        let target = path.parent().unwrap().join("skills").join(source.file_name().unwrap());
        let mut allowed = true;
        if let Some(entries) = root.get("skills").and_then(|v|v.get("config")).and_then(toml::Value::as_array) {
            for entry in entries {
                if entry.get("path").and_then(toml::Value::as_str).is_some_and(|v| Path::new(v)==source || Path::new(v)==target) {
                    allowed = entry.get("enabled").and_then(toml::Value::as_bool).unwrap_or(true);
                }
            }
        }
        return Ok(allowed);
    }
    let root = read_json_object(path)?;
    if agent == "claude" { return Ok(root.get("skillOverrides").and_then(|v|v.get(&skill.name)).and_then(Value::as_str) != Some("off")); }
    if agent == "gemini" { return Ok(!root.get("skills").and_then(|v|v.get("disabled")).and_then(Value::as_array).is_some_and(|v|v.iter().any(|v|v==&skill.name))); }
    let name = Path::new(&skill.path).parent().and_then(Path::file_name).and_then(|v|v.to_str()).unwrap_or("");
    if let Some(rule) = root.get("permission").and_then(|v|v.get("skill")) {
        return Ok(rule.get(name).or_else(||rule.get("*")).and_then(Value::as_str).unwrap_or("allow") != "deny");
    }
    let mut allowed=true;
    if let Some(rules)=root.get("permissions").and_then(Value::as_array) {
        for rule in rules { if rule["action"] == "skill" && (rule["resource"] == name || rule["resource"] == "*") { allowed = rule["effect"] != "deny"; } }
    }
    Ok(allowed)
}

fn set_skill(support: &Path, home: &Path, skill: &claude_import::DiscoveredSkill, agent: &str, enabled: bool) -> Result<(), String> {
    if skill.project_path.is_some() { return Err("Skill projektu nie może być udostępniony globalnie.".into()); }
    if agent == "claude" { return skill_config(support,home,skill,agent,enabled); }
    let src = Path::new(&skill.path).parent().ok_or("Brak folderu skilla.")?;
    let name = src.file_name().and_then(|v| v.to_str()).ok_or("Niepoprawna nazwa skilla.")?;
    let dirs = skill_dirs(support, home, agent)?;
    let mut manifest = load_manifest(support)?;
    for dir in &dirs {
        let key = normalize_key(dir);
        let dst = dir.join(name);
        let previous = manifest.skill_targets.get(&key).and_then(|m| m.get(name));
        if enabled && dst.symlink_metadata().is_ok() && previous.is_none() {
            return Err("Folder skilla został utworzony poza Desk. Nie zostanie nadpisany ani usunięty.".into());
        }
    }
    skill_config(support,home,skill,agent,enabled)?;
    backup(&manifest_path(support))?;
    for dir in dirs {
        std::fs::create_dir_all(&dir).map_err(|_| "Nie można utworzyć folderu skilli.".to_string())?;
        let key = normalize_key(&dir);
        let dst = dir.join(name);
        let previous = manifest.skill_targets.get(&key).and_then(|m| m.get(name)).cloned();
        if enabled {
            let next = sync_skill_entry(src, &dst, previous.as_ref(), cfg!(unix))?.ok_or("Folder skilla zajęty.")?;
            manifest.skill_targets.entry(key).or_default().insert(name.into(), next);
        } else if let Some(previous) = previous {
            // A disabled copy is retained outside every agent's discovery directory.
            let disabled = support.join("disabled-skills").join(format!("{agent}-{name}-{:016x}", rand::random::<u64>()));
            std::fs::create_dir_all(disabled.parent().unwrap()).map_err(|e| e.to_string())?;
            if dst.symlink_metadata().is_ok() { std::fs::rename(&dst, disabled).map_err(|e| e.to_string())?; }
            let _ = previous;
            manifest.skill_targets.entry(key).or_default().remove(name);
        }
    }
    save_manifest(support, &manifest)?;
    Ok(())
}

pub fn toggle(support: &Path, home: &Path, projects: &[String], kind: &str, id: &str, agent: &str, enabled: bool) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        match kind {
            "mcp" => {
                let spec = specs(support, home, projects)?.into_iter().find(|s| s.id() == id).ok_or("Nie znaleziono serwera MCP. Odśwież listę.")?;
                if spec.source == "grok" {
                    if agent == "grok" && spec.is_global() {
                        return grok::set_mcp(home, &spec.name, enabled);
                    }
                    return Err("Zmień serwer w jego źródłowej konfiguracji Grok.".into());
                }
                if spec.source == "desk" && agent == "claude" {
                    let mut store = read_store(support)?;
                    let entry = store.servers.iter_mut().find(|entry| entry.name == spec.name)
                        .ok_or("Nie znaleziono serwera MCP w konfiguracji Desk.")?;
                    entry.claude_enabled = enabled;
                    let path = support.join("skills-hub.json");
                    backup(&path)?;
                    return write_store(&path, &store);
                }
                set_mcp(support, home, &spec, agent, enabled)
            }
            "skill" => {
                let skill = skills(home, projects, claude_import::discover_all(home, projects).skills)?
                    .into_iter().find(|s| s.id == id).ok_or("Nie znaleziono skilla. Odśwież listę.")?;
                if skill.source.starts_with("grok-") {
                    if agent == "grok" && skill.project_path.is_none() {
                        return grok::set_skill(home, &skill.name, enabled);
                    }
                    return Err("Zmień skill w jego źródłowym pliku.".into());
                }
                set_skill(support, home, &skill, agent, enabled)
            }
            _ => Err("Nieznany rodzaj integracji.".into()),
        }
    })
}

fn word_list(input: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new(); let mut word = String::new(); let mut quote = None; let mut escape = false;
    for c in input.chars() {
        if escape { word.push(c); escape = false; continue; }
        if c == '\\' && quote != Some('\'') { escape = true; continue; }
        if let Some(q) = quote { if c == q { quote = None; } else { word.push(c); } continue; }
        match c {
            '\'' | '"' => quote = Some(c),
            ';' | '|' | '&' | '`' | '<' | '>' | '$' => return Err("Podaj program i argumenty, bez operatorów powłoki.".into()),
            c if c.is_whitespace() => { if !word.is_empty() { words.push(std::mem::take(&mut word)); } }
            _ => word.push(c),
        }
    }
    if quote.is_some() || escape { return Err("Domknij cudzysłów lub ścieżkę w poleceniu.".into()); }
    if !word.is_empty() { words.push(word); }
    if words.is_empty() { return Err("Podaj polecenie serwera.".into()); }
    Ok(words)
}

fn input_spec(input: &AddInput) -> Result<AddedServer, String> {
    let name = input.name.trim();
    if name.is_empty() || name.len() > 80 || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err("Nazwa serwera: 1-80 liter, cyfr, '-' lub '_'.".into());
    }
    let command = input.command.trim();
    if command.len() > 4096 { return Err("Polecenie jest zbyt długie.".into()); }
    let mut config = if command.starts_with("https://") || command.starts_with("http://") {
        let url = url::Url::parse(command).map_err(|_| "Niepoprawny URL serwera.".to_string())?;
        if !url.username().is_empty() || url.password().is_some() { return Err("Nie umieszczaj poświadczeń w URL.".into()); }
        serde_json::json!({"type":"http","url":command})
    } else {
        let words = word_list(command)?;
        serde_json::json!({"type":"stdio","command":words[0],"args":words[1..]})
    };
    let mut env = serde_json::Map::new();
    for key in &input.env_names {
        if key.is_empty() || key.len() > 128 || !key.chars().enumerate().all(|(i,c)| c == '_' || c.is_ascii_alphabetic() || (i > 0 && c.is_ascii_digit())) {
            return Err("Niepoprawna nazwa zmiennej środowiskowej.".into());
        }
        env.insert(key.clone(), Value::String(format!("${{{key}}}")));
    }
    if config["type"] == "stdio" {
        config["env"] = Value::Object(env);
    } else if !env.is_empty() {
        return Err("Zmienne środowiskowe w tym formularzu dotyczą serwerów stdio.".into());
    }
    let server = AddedServer { name: name.into(), config, claude_enabled: input.agent == "claude" };
    claude_import::validate_exportable(&[added_spec(&server)])?;
    Ok(server)
}

pub fn add(support: &Path, home: &Path, projects: &[String], input: AddInput) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let entry = input_spec(&input)?;
        if !AGENT_TARGETS.contains(&input.agent.as_str()) {
            return Err("Ten agent nie ma obsługiwanej ścieżki zapisu konfiguracji.".into());
        }
        let name = entry.name.to_ascii_lowercase();
        if name == "desk" || name == "desk-browser" || name.starts_with("desk-browser-") {
            return Err("Ta nazwa jest zarezerwowana dla integracji Desk.".into());
        }
        if specs(support, home, projects)?.iter().any(|s| s.name.eq_ignore_ascii_case(&entry.name)) { return Err("Serwer o tej nazwie już istnieje.".into()); }
        let previous = read_store(support)?;
        let mut store = previous.clone();
        // Store only validated commands and environment references, never values.
        store.servers.push(entry.clone());
        let path = support.join("skills-hub.json");
        backup(&path)?;
        write_store(&path, &store)?;
        if input.agent != "claude"
            && let Err(error) = set_mcp(support, home, &added_spec(&entry), &input.agent, true)
        {
            write_store(&path, &previous)?;
            return Err(error);
        }
        Ok(())
    })
}

fn plugin_rows(support: &Path, home: &Path) -> Result<Vec<Plugin>, String> {
    let mut rows = Vec::new(); let mut seen = BTreeSet::new();
    for account in list(support, home).into_iter().filter(|a| a.agent == "claude" || a.agent == "codex") {
        let base = PathBuf::from(&account.dir);
        let file = base.join("plugins/installed_plugins.json");
        let root = read_json_object(&file)?;
        let settings = read_json_object(&base.join("settings.json"))?;
        if let Some(plugins) = root.get("plugins").and_then(Value::as_object) {
            for (id, entries) in plugins {
                let entries: Vec<&Value> = entries.as_array().map(|v| v.iter().collect()).unwrap_or_else(|| vec![entries]);
                for entry in entries {
                    let path = entry["installPath"].as_str().unwrap_or("");
                    let key = format!("{}:{id}:{path}", account.agent);
                    if seen.insert(key.clone()) {
                        rows.push(Plugin { id:key, name:id.clone(), agent:account.agent.clone(), path:path.into(), enabled:settings.get("enabledPlugins").and_then(|v| v.get(id)).and_then(Value::as_bool).unwrap_or(false), version:entry["version"].as_str().unwrap_or("").into() });
                    }
                }
            }
        }
    }
    for account in list(support, home).into_iter().filter(|a| a.agent == "gemini") {
        let dir = Path::new(&account.dir).join(".gemini/extensions");
        let Ok(entries) = std::fs::read_dir(dir) else { continue };
        for entry in entries.flatten().take(500) {
            if !entry.file_type().is_ok_and(|t| t.is_dir()) { continue; }
            let file = entry.path().join("gemini-extension.json");
            let root = read_json_object(&file)?;
            if let Some(name) = root.get("name").and_then(Value::as_str) {
                rows.push(Plugin { id:file.display().to_string(), name:name.into(), agent:"gemini".into(), path:entry.path().display().to_string(), enabled:!root.get("disabled").and_then(Value::as_bool).unwrap_or(false), version:root.get("version").and_then(Value::as_str).unwrap_or("").into() });
            }
        }
    }
    let root = read_json_object(&opencode_file(support))?;
    if let Some(plugins) = root.get("plugin").and_then(Value::as_array) {
        for name in plugins.iter().filter_map(Value::as_str) { rows.push(Plugin { id:format!("opencode:{name}"), name:name.into(), agent:"opencode".into(), path:opencode_file(support).display().to_string(), enabled:true, version:String::new() }); }
    }
    rows.sort_by(|a,b| a.name.cmp(&b.name));
    Ok(rows)
}

pub fn load(support: &Path, home: &Path, projects: &[String]) -> Result<Inventory, String> {
    let mut summary = claude_import::discover_all(home, projects);
    let all_specs = specs(support, home, projects)?;
    let store = read_store(support)?;
    let claude_enabled: BTreeSet<_> = store.servers.iter().filter(|entry| entry.claude_enabled).map(|entry| entry.name.as_str()).collect();
    summary.mcp_servers.extend(all_specs.iter()
        .filter(|spec| matches!(spec.source.as_str(), "desk" | "grok"))
        .map(McpSpec::discovered));
    summary.mcp_servers.sort_by_cached_key(|server| server.name.to_lowercase());
    for server in &mut summary.mcp_servers {
        server.synced_agents = vec![];
        if let Some(spec) = all_specs.iter().find(|s| s.id() == server.id) {
            if spec.source == "grok" {
                server.enabled = spec.config["enabled"] != false;
                if server.enabled { server.synced_agents.push("grok".into()); }
                continue;
            }
            for agent in AGENT_TARGETS {
                if agent == "claude" && spec.source == "desk" {
                    if claude_enabled.contains(spec.name.as_str()) { server.synced_agents.push(agent.into()); }
                    continue;
                }
                let paths = config_paths(support, home, agent)?;
                if !paths.is_empty() && paths.iter().map(|p| config_has(p, agent, spec)).collect::<Result<Vec<_>,_>>()?.iter().all(|yes| *yes) {
                    server.synced_agents.push(agent.into());
                }
            }
        }
        server.enabled = !server.synced_agents.is_empty();
    }
    summary.skills = skills(home, projects, summary.skills)?;
    summary.skills.sort_by_cached_key(|skill| skill.name.to_lowercase());
    for skill in &mut summary.skills {
        if skill.source.starts_with("grok-") { continue; }
        skill.synced_agents = vec![]; skill.inject_mode = "auto-inject".into();
        if let Some(name) = Path::new(&skill.path).parent().and_then(Path::file_name) {
            for agent in AGENT_TARGETS {
                let dirs = skill_dirs(support, home, agent)?;
                let native_alias = agent == "claude" || (agent == "opencode" && (skill.source == "claude-global" || skill.source == "agents-global")) || (agent == "gemini" && skill.source == "agents-global");
                let present = native_alias || (!dirs.is_empty() && dirs.iter().all(|d| d.join(name).join("SKILL.md").is_file()));
                let permitted = config_paths(support,home,agent)?.iter().map(|p|skill_allowed(p,skill,agent)).collect::<Result<Vec<_>,_>>()?.iter().all(|yes|*yes);
                if present && permitted { skill.synced_agents.push(agent.into()); }
            }
        }
    }
    let mut plugins = plugin_rows(support, home)?;
    grok::extend_plugins(home, &mut plugins)?;
    plugins.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Inventory { summary, plugins })
}

pub fn test_config(support: &Path, home: &Path, projects: &[String], id: &str) -> Result<Value, String> {
    specs(support, home, projects)?.into_iter().find(|s| s.id() == id).map(|s| s.config).ok_or_else(|| "Nie znaleziono serwera MCP. Odśwież listę.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let t = tempdir().unwrap(); let home = t.path().join("home"); let support = t.path().join("support");
        std::fs::create_dir_all(&home).unwrap();
        write_json(&home.join(".claude.json"), &serde_json::json!({"mcpServers":{"local":{"command":"node","args":["fixture.js"]}}})).unwrap();
        (t, support, home)
    }
    #[test]
    fn grok_sources_keep_global_and_project_identity_and_native_preferences() {
        let (temp, support, home) = fixture();
        let project = temp.path().join("project");
        let projects = vec![project.to_string_lossy().into_owned()];
        let config = home.join(".grok/config.toml");
        write_atomic(&config, br#"# model preference
model = "example"
disabled_mcp_servers = ["other", "local"]
[mcp_servers.local]
command = "native-mcp"
env = { TOKEN = "private-fixture" }
[plugins]
disabled = ["example-addon"]
"#).unwrap();
        write_atomic(&home.join(".grok/plugins/example-addon/.grok-plugin/plugin.json"),
            br#"{"name":"example-addon","version":"1.0"}"#).unwrap();
        write_atomic(&project.join(".grok/config.toml"), br#"[mcp_servers.local]
url = "https://example.test/mcp"
"#).unwrap();
        for root in [&home, &project] {
            write_atomic(&root.join(".grok/skills/example/SKILL.md"), b"---\nname: example\n---\n# Example").unwrap();
        }

        let inventory = load(&support, &home, &projects).unwrap();
        let native: Vec<_> = inventory.summary.mcp_servers.iter().filter(|row| row.source == "grok").collect();
        assert_eq!(native.len(), 2);
        assert!(!native[0].enabled && !native[1].enabled);
        assert_ne!(native[0].id, native[1].id);
        assert_eq!(native[0].env_keys, ["TOKEN"]);
        assert!(!serde_json::to_string(&inventory).unwrap().contains("private-fixture"));
        let plugin = inventory.plugins.iter().find(|row| row.agent == "grok").unwrap();
        assert_eq!(plugin.name, "example-addon");
        assert!(!plugin.enabled);
        assert_eq!(inventory.summary.skills.len(), 2);
        let global_skill = inventory.summary.skills.iter().find(|row| row.source == "grok-global").unwrap();
        assert_eq!(global_skill.synced_agents, ["grok"]);
        toggle(&support, &home, &projects, "skill", &global_skill.id, "grok", false).unwrap();
        toggle(&support, &home, &projects, "mcp", &native[0].id, "grok", true).unwrap();

        let inventory = load(&support, &home, &projects).unwrap();
        let native = inventory.summary.mcp_servers.iter().find(|row| row.id == "grok::global::local").unwrap();
        assert_eq!(native.synced_agents, ["grok"]);
        assert!(inventory.summary.skills.iter().all(|row| row.synced_agents.is_empty()));
        let text = std::fs::read_to_string(config).unwrap();
        assert!(text.contains("# model preference") && text.contains("\"other\"") && text.contains("private-fixture"));
    }

    #[test]
    fn no_invented_access_and_toggle_writes_config_with_backup_and_preserves_neighbors() {
        let (_t,s,h) = fixture();
        let c = h.join(".codex/config.toml"); write_atomic(&c,b"model = \"test\"\n[mcp_servers.other]\ncommand = \"other\"\n").unwrap();
        assert_eq!(load(&s,&h,&[]).unwrap().summary.mcp_servers[0].synced_agents, vec!["claude"]);
        toggle(&s,&h,&[],"mcp","local::global","codex",true).unwrap();
        assert!(std::fs::read_to_string(&c).unwrap().contains("[mcp_servers.local]"));
        assert!(load(&s,&h,&[]).unwrap().summary.mcp_servers[0].synced_agents.contains(&"codex".into()));
        assert!(std::fs::read_dir(c.parent().unwrap()).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("desk-backup")));
        toggle(&s,&h,&[],"mcp","local::global","codex",false).unwrap();
        let txt = std::fs::read_to_string(&c).unwrap(); assert!(!txt.contains("[mcp_servers.local]")); assert!(txt.contains("[mcp_servers.other]")); assert!(txt.contains("model = \"test\""));
        assert!(h.join(".claude.json").exists());
    }
    #[test]
    fn json_toggle_preserves_unrelated_config_and_is_real_after_reload() {
        let (_t,s,h) = fixture(); let g = h.join(".gemini/settings.json");
        write_json(&g,&serde_json::json!({"theme":"dark","mcpServers":{"other":{"command":"other"}}})).unwrap();
        toggle(&s,&h,&[],"mcp","local::global","gemini",true).unwrap();
        toggle(&s,&h,&[],"mcp","local::global","gemini",false).unwrap();
        let v = read_json_object(&g).unwrap(); assert_eq!(v["theme"],"dark"); assert!(v["mcpServers"].get("other").is_some()); assert!(v["mcpServers"].get("local").is_none());
    }
    #[test]
    fn add_persists_reference_only_and_does_not_run_process() {
        let (_t,s,h) = fixture();
        add(&s,&h,&[],AddInput {name:"added".into(), command:"node 'path with spaces/server.js'".into(), env_names:vec!["EXAMPLE_KEY".into()], agent:"codex".into()}).unwrap();
        let all = load(&s,&h,&[]).unwrap(); assert!(all.summary.mcp_servers.iter().any(|v| v.name == "added" && v.synced_agents.contains(&"codex".into())));
        let raw = std::fs::read_to_string(s.join("skills-hub.json")).unwrap(); assert!(raw.contains("${EXAMPLE_KEY}"));
        assert!(input_spec(&AddInput {name:"bad".into(),command:"node a; touch bad".into(),env_names:vec![],agent:"codex".into()}).is_err());
    }
    #[test]
    fn skill_toggle_changes_native_folder_and_refuses_unmanaged_overwrite() {
        let (_t,s,h) = fixture(); let skill = h.join(".claude/skills/example/SKILL.md"); write_atomic(&skill,b"---\nname: example\ndescription: test\n---\n# Example").unwrap();
        let id = claude_import::discover_all(&h,&[]).skills[0].id.clone();
        toggle(&s,&h,&[],"skill",&id,"codex",true).unwrap(); assert!(h.join(".codex/skills/example/SKILL.md").is_file());
        toggle(&s,&h,&[],"skill",&id,"codex",false).unwrap(); assert!(!h.join(".codex/skills/example/SKILL.md").is_file()); assert!(skill.is_file());
        write_atomic(&h.join(".codex/skills/example/SKILL.md"),b"personal").unwrap();
        assert!(toggle(&s,&h,&[],"skill",&id,"codex",true).is_err());
        assert_eq!(std::fs::read_to_string(h.join(".codex/skills/example/SKILL.md")).unwrap(),"personal");
    }
    #[test]
    fn plugin_inventory_reads_only_metadata_and_never_credential_files() {
        let (_t,s,h) = fixture();
        write_json(&h.join(".claude/plugins/installed_plugins.json"), &serde_json::json!({"plugins":{"example@local":[{"installPath":"/fixture/plugin","version":"1"}]}})).unwrap();
        write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins":{"example@local":true}})).unwrap();
        write_atomic(&h.join(".claude/.credentials.json"), b"not JSON and never read").unwrap();
        let rows = load(&s,&h,&[]).unwrap().plugins; assert_eq!(rows.len(),1); assert!(rows[0].enabled); assert_eq!(rows[0].version,"1");
    }
    #[test]
    fn claude_switch_uses_native_overrides_without_editing_source_or_neighbor_rules() {
        let (_t,s,h) = fixture();
        let source = h.join(".claude.json"); let before = std::fs::read(&source).unwrap();
        let settings = h.join(".claude/settings.json");
        write_json(&settings,&serde_json::json!({"theme":"dark","deniedMcpServers":[{"serverName":"other"}],"skillOverrides":{"other":"name-only"}})).unwrap();
        toggle(&s,&h,&[],"mcp","local::global","claude",false).unwrap();
        assert!(!load(&s,&h,&[]).unwrap().summary.mcp_servers[0].synced_agents.contains(&"claude".into()));
        toggle(&s,&h,&[],"mcp","local::global","claude",true).unwrap();
        assert!(load(&s,&h,&[]).unwrap().summary.mcp_servers[0].synced_agents.contains(&"claude".into()));
        assert_eq!(std::fs::read(&source).unwrap(),before);
        let skill = h.join(".claude/skills/example/SKILL.md"); write_atomic(&skill,b"---\nname: example\ndescription: test\n---\n# Example").unwrap();
        let id = claude_import::discover_all(&h,&[]).skills[0].id.clone();
        toggle(&s,&h,&[],"skill",&id,"claude",false).unwrap();
        assert!(!load(&s,&h,&[]).unwrap().summary.skills[0].synced_agents.contains(&"claude".into()));
        assert_eq!(read_json_object(&settings).unwrap()["skillOverrides"]["example"],"off");
        toggle(&s,&h,&[],"skill",&id,"claude",true).unwrap();
        assert!(load(&s,&h,&[]).unwrap().summary.skills[0].synced_agents.contains(&"claude".into()));
        let saved=read_json_object(&settings).unwrap();
        assert_eq!(saved["theme"],"dark"); assert_eq!(saved["skillOverrides"]["other"],"name-only");
        assert_eq!(saved["deniedMcpServers"],serde_json::json!([{"serverName":"other"}]));
        assert!(skill.is_file());
    }
    #[test]
    fn native_aliases_respect_disabled_skills_after_reload() {
        let (_t,s,h) = fixture();
        let skill = h.join(".agents/skills/example/SKILL.md"); write_atomic(&skill,b"---\nname: example\ndescription: test\n---\n# Example").unwrap();
        let id = claude_import::discover_all(&h,&[]).skills[0].id.clone();
        for agent in ["gemini","opencode"] {
            assert!(load(&s,&h,&[]).unwrap().summary.skills[0].synced_agents.contains(&agent.into()));
            toggle(&s,&h,&[],"skill",&id,agent,false).unwrap();
            assert!(!load(&s,&h,&[]).unwrap().summary.skills[0].synced_agents.contains(&agent.into()));
            toggle(&s,&h,&[],"skill",&id,agent,true).unwrap();
            assert!(load(&s,&h,&[]).unwrap().summary.skills[0].synced_agents.contains(&agent.into()));
        }
        assert!(skill.is_file());
    }
}
