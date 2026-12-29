//! Connections (MCP servers) of Claude for the other agents.
use super::super::*;
use super::{Op, skills};
use mcp_entry::{Ask, Found};

pub(super) struct Source {
    pub spec: McpSpec,
    /// Claude has it and it is turned on there.
    pub claude: bool,
    /// Grok reads the file of Claude by itself, with the keys. Desk cannot change that.
    pub grok: bool,
}

/// Servers of a plugin that work without the plugin around them.
fn of_plugins(home: &Path) -> Result<Vec<McpSpec>, String> {
    let mut out = Vec::new();
    for dir in skills::plugin_dirs(home)? {
        let root = read_json_object(&dir.join(".mcp.json")).unwrap_or_default();
        let servers = root.get("mcpServers").and_then(Value::as_object).unwrap_or(&root);
        for (name, config) in servers {
            if !config.is_object() || !(config["url"].is_string() || config["command"].is_string()) || config.to_string().contains("CLAUDE_PLUGIN") { continue; }
            out.push(McpSpec { name: name.clone(), config: config.clone(), source: "claude-plugin".into(), scope: McpScope::Global, project_path: None });
        }
    }
    Ok(out)
}

pub(super) fn sources(support: &Path, home: &Path) -> Result<Vec<Source>, String> {
    let store = read_store(support)?;
    let settings = home.join(".claude/settings.json");
    let mut specs: Vec<McpSpec> = claude_import::read_mcp_specs(home, &[]).into_iter().filter(McpSpec::is_global).collect();
    specs.extend(of_plugins(home)?);
    specs.extend(store.servers.iter().map(added_spec));
    let mut names = HashSet::new();
    let mut out = Vec::new();
    for spec in specs {
        // The servers of Desk itself are given to every session by Desk.
        let name = spec.name.to_ascii_lowercase();
        if browser_mcp::is_browser_spec(&spec) || name == "desk" || name.starts_with("desk-browser") || !names.insert(name) { continue; }
        let claude = if spec.source == "desk" { store.servers.iter().any(|entry| entry.name == spec.name && entry.claude_enabled) } else { config_has(&settings, "claude", &spec)? };
        let grok = spec.source == "~/.claude.json";
        out.push(Source { spec, claude, grok });
    }
    out.sort_by_key(|source| source.spec.name.to_lowercase());
    Ok(out)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub agent: String,
    /// What the agent has under this name. Never a key.
    pub theirs: String,
    /// The address is the same, only the key is another one.
    pub key: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cannot {
    pub agent: String,
    pub why: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRow {
    pub id: String,
    pub name: String,
    /// "claude", "desk" (added here and off in Claude), "left" (gone from Claude), "grok" or "project".
    pub kind: &'static str,
    pub project: Option<String>,
    /// It runs a program on this computer; without it, it connects to a site.
    pub program: bool,
    pub place: String,
    pub key: bool,
    pub claude: bool,
    pub on: Vec<String>,
    pub conflicts: Vec<Conflict>,
    pub cannot: Vec<Cannot>,
    /// The person keeps it for Claude alone.
    pub only_claude: bool,
}

pub(super) fn rows(support: &Path, home: &Path, projects: &[String], here: &[&str], only: &BTreeSet<String>) -> Result<(Vec<LinkRow>, Vec<Cannot>), String> {
    let sources = sources(support, home)?;
    let mut out = Vec::new();
    let mut unreadable: BTreeMap<String, String> = BTreeMap::new();
    for source in &sources {
        let spec = &source.spec;
        let mut row = LinkRow {
            id: spec.id(), name: spec.name.clone(), kind: if spec.source == "desk" && !source.claude { "desk" } else { "claude" }, project: None,
            program: !spec.config["url"].is_string(), place: mcp_entry::place(spec), key: mcp_entry::needs_key(spec), claude: source.claude,
            on: vec![], conflicts: vec![], cannot: vec![], only_claude: only.contains(&spec.id()),
        };
        for agent in here {
            let agent = agent.to_string();
            if agent == "grok" && source.grok {
                row.cannot.push(Cannot { agent: agent.clone(), why: tr!("Grok sam czyta połączenia Claude, razem z kluczami.", "Grok reads the connections of Claude by itself, with their keys.").into() });
                row.on.push(agent);
                continue;
            }
            match mcp_entry::find(support, home, spec, &agent) {
                Ok((found, on)) => {
                    if on && matches!(found, Found::Works | Found::Differs { .. }) { row.on.push(agent.clone()); }
                    match found {
                        Found::Differs { theirs, key } => row.conflicts.push(Conflict { agent, theirs, key }),
                        Found::Missing | Found::Old { .. } => if let Some(why) = mcp_entry::refusal(spec, &agent) { row.cannot.push(Cannot { agent, why }); },
                        Found::Works => {}
                    }
                }
                Err(why) => { unreadable.insert(agent, why); }
            }
        }
        out.push(row);
    }
    let known: Vec<&McpSpec> = sources.iter().map(|source| &source.spec).collect();
    let mut left: BTreeMap<String, LinkRow> = BTreeMap::new();
    for agent in here {
        for (name, place) in mcp_entry::left_behind(support, home, agent, &known).unwrap_or_default() {
            left.entry(name.clone()).or_insert_with(|| LinkRow { id: format!("left::{name}"), name, kind: "left", project: None, program: place.contains(' ') || !place.contains('.'), place, key: false, claude: false, on: vec![], conflicts: vec![], cannot: vec![], only_claude: true }).on.push(agent.to_string());
        }
    }
    for row in left.values_mut() {
        for agent in here { if !row.on.iter().any(|on| on == agent) { row.cannot.push(Cannot { agent: agent.to_string(), why: tr!("Claude nie ma już tego połączenia.", "Claude does not have this connection any more.").into() }); } }
    }
    out.extend(left.into_values());
    // Those of a project stay in the project, and those of Grok in Grok.
    for spec in specs(support, home, projects)? {
        let kind = if !spec.is_global() { "project" } else if spec.source == "grok" && here.contains(&"grok") && !out.iter().any(|row| row.name == spec.name) { "grok" } else { continue };
        let on = if spec.source == "grok" && spec.config["enabled"] != false && here.contains(&"grok") { vec!["grok".to_string()] } else { vec![] };
        let why = if kind == "project" { tr!("To połączenie zostaje w swoim projekcie.", "This connection stays in its project.") } else { tr!("To połączenie jest tylko w Grok.", "This connection is only in Grok.") };
        out.push(LinkRow {
            id: spec.id(), name: spec.name.clone(), kind, project: spec.project_path.clone(), program: !spec.config["url"].is_string(), place: mcp_entry::place(&spec), key: mcp_entry::needs_key(&spec),
            claude: kind == "project" && spec.source != "grok", on, conflicts: vec![], only_claude: true,
            cannot: here.iter().filter(|agent| kind == "project" || **agent != "grok").map(|agent| Cannot { agent: agent.to_string(), why: why.into() }).collect(),
        });
    }
    Ok((out, unreadable.into_iter().map(|(agent, why)| Cannot { agent, why }).collect()))
}

/// Whether anything changed. `place` is what the person saw when they agreed.
pub(super) fn give(support: &Path, home: &Path, agent: &str, source: &Source, place: &str, key: bool, replace: bool, op: &mut Op) -> Result<bool, String> {
    if agent == "grok" && source.grok { return Ok(false); }
    if place != mcp_entry::place(&source.spec) {
        return Err(tr!("Połączenie {name} zmieniło się w Claude. Odśwież listę i zobacz je jeszcze raz.", "The connection {name} has changed in Claude. Refresh the list and look at it again.").replace("{name}", &source.spec.name));
    }
    let before = op.links.len();
    mcp_entry::set(support, home, &source.spec, agent, &Ask { enabled: true, key, replace, gentle: false }, &mut op.links)?;
    Ok(op.links.len() > before)
}

pub(super) fn take(support: &Path, home: &Path, agent: &str, source: &Source, op: &mut Op) -> Result<(), String> {
    if agent == "grok" && source.grok { return Err(tr!("Grok sam czyta połączenia Claude. Wyłącz to w Grok.", "Grok reads the connections of Claude by itself. Turn it off in Grok.").into()); }
    mcp_entry::set(support, home, &source.spec, agent, &Ask { enabled: false, key: false, replace: false, gentle: false }, &mut op.links)
}
