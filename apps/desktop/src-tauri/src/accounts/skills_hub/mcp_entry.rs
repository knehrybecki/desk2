//! One MCP server in the settings of one agent. What Desk wrote there it may change and take away; an entry of
//! the person keeps its settings, and Desk only turns it on or off where the agent has a switch for that.
//! Values of keys never leave this file: errors and rows carry names and addresses only.
use super::*;
use toml_edit::{ArrayOfTables, DocumentMut, InlineTable, Item, Table};

const WRITTEN: &str = "hub-mcp.json";

/// settings file -> server -> mark of the entry as Desk left it.
type Written = BTreeMap<String, BTreeMap<String, String>>;

fn read_written(support: &Path) -> Result<Written, String> {
    let text = read_optional_text(&support.join(WRITTEN))?;
    if text.is_empty() { return Ok(Written::default()); }
    serde_json::from_str(&text).map_err(|_| "Nie można odczytać listy serwerów MCP dodanych przez Desk.".into())
}

fn write_written(support: &Path, written: &Written) -> Result<(), String> {
    write_atomic(&support.join(WRITTEN), &serde_json::to_vec_pretty(written).map_err(|e| e.to_string())?)
}

/// The same for an entry that is only turned off. It holds none of the values.
fn mark(entry: &Value) -> String {
    let mut entry = entry.clone();
    if let Some(fields) = entry.as_object_mut() { fields.remove("enabled"); fields.remove("disabled"); }
    format!("{:016x}", claude_import::fnv1a_64(entry.to_string().as_bytes()))
}

fn is_on(entry: &Value) -> bool {
    entry["enabled"].as_bool() != Some(false) && entry["disabled"].as_bool() != Some(true)
}

fn damaged() -> String {
    tr!("Plik ustawień agenta jest uszkodzony. Desk go nie ruszył, żeby niczego nie stracić.", "The settings file of the agent is damaged. Desk left it alone so that nothing is lost.").into()
}

fn section(agent: &str) -> &'static str {
    match agent { "codex" | "grok" | "mistral-vibe" => "mcp_servers", "opencode" => "mcp", _ => "mcpServers" }
}

fn in_toml(agent: &str) -> bool { matches!(agent, "codex" | "grok" | "mistral-vibe") }

pub(super) fn files(support: &Path, home: &Path, agent: &str) -> Result<Vec<PathBuf>, String> {
    Ok(match agent {
        "agy" => vec![home.join(".gemini/config/mcp_config.json")],
        "mistral-vibe" => vec![share::vibe_dir(home).join("config.toml")],
        "grok" => vec![grok::user_dir(home).join("config.toml")],
        _ => config_paths(support, home, agent)?,
    })
}

/// Whether the settings file can be read as what it should be.
pub(super) fn opens(path: &Path, agent: &str) -> bool { Settings::open(path, agent).is_ok() }

fn key(spec: &McpSpec, agent: &str) -> String {
    if in_toml(agent) { claude_import::codex_server_keys(std::slice::from_ref(spec)).remove(0) } else { spec.name.clone() }
}

/// A settings file of an agent, changed in one place at a time.
enum Settings { Toml(DocumentMut), Json(serde_json::Map<String, Value>) }

fn toml_value(value: &Value) -> Option<toml_edit::Value> {
    Some(match value {
        Value::Null => return None,
        Value::Bool(on) => (*on).into(),
        Value::Number(n) => n.as_i64().map(toml_edit::Value::from).or_else(|| n.as_f64().map(toml_edit::Value::from))?,
        Value::String(text) => text.as_str().into(),
        Value::Array(items) => toml_edit::Value::Array(items.iter().filter_map(toml_value).collect()),
        Value::Object(fields) => {
            let mut table = InlineTable::new();
            for (name, value) in fields { if let Some(value) = toml_value(value) { table.insert(name.as_str(), value); } }
            toml_edit::Value::InlineTable(table)
        }
    })
}

fn toml_table(entry: &Value) -> Table {
    let mut table = Table::new();
    for (name, value) in entry.as_object().into_iter().flatten() {
        if let Some(value) = toml_value(value) { table.insert(name, Item::Value(value)); }
    }
    table
}

impl Settings {
    fn open(path: &Path, agent: &str) -> Result<Self, String> {
        if in_toml(agent) {
            return read_optional_text(path)?.parse().map(Self::Toml).map_err(|_| damaged());
        }
        read_json_object(path).map(Self::Json).map_err(|_| damaged())
    }

    fn text(&self) -> Result<String, String> {
        match self {
            Self::Toml(root) => Ok(root.to_string()),
            Self::Json(root) => serde_json::to_string_pretty(root).map_err(|_| damaged()),
        }
    }

    fn position(rules: &ArrayOfTables, key: &str) -> Option<usize> {
        rules.iter().position(|table| table.get("name").and_then(Item::as_str) == Some(key))
    }

    fn get(&self, agent: &str, key: &str) -> Result<Option<Value>, String> {
        let root = match self {
            Self::Json(root) => return Ok(root.get(section(agent)).and_then(|servers| servers.get(key)).cloned()),
            Self::Toml(root) => toml::from_str::<toml::Value>(&root.to_string()).map_err(|_| damaged())?,
        };
        let root = serde_json::to_value(root).map_err(|_| damaged())?;
        Ok(match &root[section(agent)] {
            Value::Array(servers) => servers.iter().find(|server| server["name"] == key).cloned(),
            servers => servers.get(key).cloned(),
        })
    }

    /// The entry as it stands there, with the comments of a TOML file, to put it back later.
    fn piece(&self, agent: &str, key: &str) -> Option<String> {
        match self {
            Self::Json(root) => root.get(section(agent))?.get(key).map(Value::to_string),
            Self::Toml(root) => {
                let mut alone = DocumentMut::new();
                let servers = root.get(section(agent))?;
                if let Some(list) = servers.as_array_of_tables() {
                    let mut one = ArrayOfTables::new();
                    one.push(list.get(Self::position(list, key)?)?.clone());
                    alone.insert(section(agent), Item::ArrayOfTables(one));
                } else {
                    let mut one = Table::new();
                    one.set_implicit(true);
                    one.insert(key, servers.as_table_like()?.get(key)?.clone());
                    alone.insert(section(agent), Item::Table(one));
                }
                Some(alone.to_string())
            }
        }
    }

    fn put_item(&mut self, agent: &str, key: &str, item: Item) -> Result<(), String> {
        let Self::Toml(root) = self else { return Err(damaged()) };
        if agent == "mistral-vibe" {
            let Item::Table(table) = item else { return Err(damaged()) };
            let empty = root.get(section(agent)).is_none_or(|list| list.as_array().is_some_and(toml_edit::Array::is_empty));
            if empty { root.insert(section(agent), Item::ArrayOfTables(ArrayOfTables::new())); }
            let list = root.get_mut(section(agent)).and_then(Item::as_array_of_tables_mut).ok_or_else(damaged)?;
            let at = Self::position(list, key);
            if let Some(old) = at.and_then(|at| list.get_mut(at)) { *old = table; } else { list.push(table); }
            return Ok(());
        }
        let mut servers = Table::new();
        servers.set_implicit(true);
        root.entry(section(agent)).or_insert(Item::Table(servers)).as_table_like_mut().ok_or_else(damaged)?.insert(key, item);
        Ok(())
    }

    fn put(&mut self, agent: &str, key: &str, entry: &Value) -> Result<(), String> {
        if let Self::Json(root) = self {
            root.entry(section(agent)).or_insert_with(|| serde_json::json!({})).as_object_mut().ok_or_else(damaged)?.insert(key.into(), entry.clone());
            return Ok(());
        }
        self.put_item(agent, key, Item::Table(toml_table(entry)))
    }

    fn put_piece(&mut self, agent: &str, key: &str, piece: &str) -> Result<(), String> {
        if let Self::Json(_) = self { return self.put(agent, key, &serde_json::from_str(piece).map_err(|_| damaged())?); }
        let mut alone: DocumentMut = piece.parse().map_err(|_| damaged())?;
        let servers = alone.get_mut(section(agent)).ok_or_else(damaged)?;
        let item = match servers.as_array_of_tables() {
            Some(list) => list.get(0).cloned().map(Item::Table),
            None => servers.as_table_like_mut().and_then(|servers| servers.remove(key)),
        };
        self.put_item(agent, key, item.ok_or_else(damaged)?)
    }

    fn remove(&mut self, agent: &str, key: &str) {
        match self {
            Self::Json(root) => { if let Some(servers) = root.get_mut(section(agent)).and_then(Value::as_object_mut) { servers.remove(key); } }
            Self::Toml(root) => {
                let Some(servers) = root.get_mut(section(agent)) else { return };
                if let Some(list) = servers.as_array_of_tables_mut() {
                    if let Some(at) = Self::position(list, key) { list.remove(at); }
                } else if let Some(servers) = servers.as_table_like_mut() { servers.remove(key); }
            }
        }
    }

    /// Only the switch of an entry. Gemini has none in this file.
    fn switch(&mut self, agent: &str, key: &str, on: bool) -> Result<(), String> {
        let (field, value) = if matches!(agent, "agy" | "mistral-vibe") { ("disabled", !on) } else { ("enabled", on) };
        match self {
            Self::Json(_) if agent == "gemini" => return Err(tr!("Ten serwer dodano w Gemini poza Deskiem. Desk go nie zmienił. Przełącz go w ustawieniach agenta.", "This server was added to Gemini outside Desk. Desk left it alone. Switch it in the settings of the agent.").into()),
            Self::Json(root) => {
                let entry = root.get_mut(section(agent)).and_then(|servers| servers.get_mut(key)).and_then(Value::as_object_mut).ok_or_else(damaged)?;
                entry.remove("disabled"); entry.remove("enabled");
                entry.insert(field.into(), value.into());
            }
            Self::Toml(root) => {
                let servers = root.get_mut(section(agent)).ok_or_else(damaged)?;
                if let Some(list) = servers.as_array_of_tables_mut() {
                    let at = Self::position(list, key).ok_or_else(damaged)?;
                    list.get_mut(at).ok_or_else(damaged)?.insert(field, toml_edit::value(value));
                } else {
                    servers.as_table_like_mut().and_then(|servers| servers.get_mut(key)).and_then(Item::as_table_like_mut).ok_or_else(damaged)?.insert(field, toml_edit::value(value));
                }
            }
        }
        Ok(())
    }
}

/// Where the values of variables come from for an agent.
#[derive(Clone, Copy, PartialEq)]
enum Refs { Shell, OpenCode, None }

/// Stands where Desk itself wrote a reference, while the text around it is checked.
const OWN: char = '\u{0}';

/// Plain text for Claude that another agent would read as an order to put in a variable or a whole file. Handing it over
/// would send out something that nobody has seen or agreed to.
fn means_more(text: &str, agent: &str) -> bool {
    match agent {
        // OpenCode fills variables first and files after that, so what a variable brings can finish a brace that was open.
        "opencode" => text.contains("{env:") || text.contains("{file:") || text.contains('{') && text.contains(OWN),
        "gemini" => text.split('$').skip(1).any(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '_' | '{' | OWN))) || cfg!(windows) && text.matches('%').count() > 1,
        "grok" => text.contains("${") || text.contains("$\u{0}"),
        _ => false,
    }
}

fn refused() -> String {
    tr!("Ustawienia tego połączenia znaczyłyby u tego agenta coś innego niż w Claude.", "The settings of this connection would mean something else for this agent than for Claude.").into()
}

/// `${NAME}` as the agent writes it. An agent without such a way gets the value that Desk sees now. What comes out is
/// checked as a whole, because a default or a value can join with the text beside it.
fn fill(raw: &str, refs: Refs, agent: &str) -> Result<String, String> {
    let mut out = String::new();
    let mut checked = String::new();
    let mut rest = raw;
    while let Some(at) = rest.find("${") {
        let Some(end) = rest[at..].find('}') else { break };
        out.push_str(&rest[..at]);
        checked.push_str(&rest[..at]);
        let inner = &rest[at + 2..at + end];
        let (name, other) = inner.split_once(":-").map_or((inner, None), |(name, other)| (name, Some(other)));
        let is_name = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if refs != Refs::None && !is_name { return Err(refused()); }
        match (refs, other) {
            (Refs::Shell, None) => { out.push_str(&rest[at..=at + end]); checked.push(OWN); }
            (Refs::OpenCode, None) => { out.push_str(&format!("{{env:{name}}}")); checked.push(OWN); }
            _ => match std::env::var(name).ok().or_else(|| other.map(str::to_string)) {
                Some(value) => { out.push_str(&value); checked.push_str(&value); }
                None => return Err(tr!("Brakuje zmiennej {name}, z której Claude bierze klucz.", "The variable {name}, where Claude takes the key from, is missing.").replace("{name}", name)),
            },
        }
        rest = &rest[at + end + 1..];
    }
    out.push_str(rest);
    checked.push_str(rest);
    if raw.contains(OWN) || means_more(&checked, agent) { return Err(refused()); }
    Ok(out)
}

fn whole_ref(value: &str) -> Option<&str> {
    value.strip_prefix("${")?.strip_suffix('}').filter(|name| !name.is_empty() && !name.contains([':', '$', '{', '}']))
}

fn pairs(config: &Value, field: &str) -> Vec<(String, String)> {
    config[field].as_object().into_iter().flatten().filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_string()))).collect()
}

/// The entry with everything that the server needs, in the form of the agent.
fn wanted(support: Option<&Path>, spec: &McpSpec, agent: &str, key: &str, persist_proxy: bool) -> Result<Value, String> {
    let config = &spec.config;
    // Names go into the file too, and OpenCode fills the whole text of it.
    let names = pairs(config, if config["url"].is_string() { "headers" } else { "env" });
    if names.iter().map(|(name, _)| name.as_str()).chain([spec.name.as_str()]).any(|name| means_more(name, agent)) { return Err(refused()); }
    let kind = config["type"].as_str().unwrap_or("").to_ascii_lowercase();
    let refs = match agent { "opencode" => Refs::OpenCode, "grok" | "gemini" => Refs::Shell, _ => Refs::None };
    // Gemini fills variables only in headers and in the environment.
    let plain = if agent == "gemini" { Refs::None } else { refs };
    let mut entry = serde_json::Map::new();
    let filled = |field: &str| pairs(config, field).into_iter().map(|(name, value)| Ok((name, Value::from(fill(&value, refs, agent)?)))).collect::<Result<serde_json::Map<String, Value>, String>>();
    if let Some(url) = config["url"].as_str() {
        if kind == "ws" || kind == "sse" && !matches!(agent, "gemini" | "opencode") {
            return Err(tr!("Ten agent nie obsługuje takiego połączenia.", "This agent does not support such a connection.").into());
        }
        let field = match agent { "agy" => "serverUrl", "gemini" if kind != "sse" => "httpUrl", _ => "url" };
        entry.insert(field.into(), fill(url, plain, agent)?.into());
        if agent == "codex" {
            let (mut fixed, mut named) = (serde_json::Map::new(), serde_json::Map::new());
            for (name, value) in pairs(config, "headers") {
                if let Some(variable) = whole_ref(&value) { named.insert(name, variable.into()); }
                else if let Some(variable) = value.strip_prefix("Bearer ").and_then(whole_ref).filter(|_| name.eq_ignore_ascii_case("authorization")) { entry.insert("bearer_token_env_var".into(), variable.into()); }
                else { fixed.insert(name, fill(&value, Refs::None, agent)?.into()); }
            }
            if !fixed.is_empty() { entry.insert("http_headers".into(), fixed.into()); }
            if !named.is_empty() { entry.insert("env_http_headers".into(), named.into()); }
        } else {
            let headers = filled("headers")?;
            if !headers.is_empty() {
                if agent == "mistral-vibe" { entry.insert("auth".into(), serde_json::json!({"type": "static", "headers": headers})); }
                else { entry.insert("headers".into(), headers.into()); }
            }
        }
        match agent {
            "opencode" => { entry.insert("type".into(), "remote".into()); }
            "mistral-vibe" => { entry.insert("transport".into(), "streamable-http".into()); }
            _ => {}
        }
    } else {
        let mut command = fill(config["command"].as_str().ok_or_else(|| "Brak polecenia serwera MCP.".to_string())?, plain, agent)?;
        let mut args = config["args"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|arg| fill(arg, plain, agent)).collect::<Result<Vec<_>, _>>()?;
        let wrapped_lazy = if let Some(support) = support {
            let lazy_settings = crate::mcp_proxy::load_settings(support);
            if crate::mcp_proxy::should_wrap_stdio(&lazy_settings, &spec.name, &command, &args) {
                let mut env_map = std::collections::BTreeMap::new();
                for (k, v) in pairs(config, "env") {
                    if let Ok(filled_v) = fill(&v, Refs::None, agent) {
                        env_map.insert(k, filled_v);
                    }
                }
                let def = crate::mcp_proxy::ProxyServerDef {
                    id: crate::mcp_proxy::safe_id(&spec.name),
                    name: spec.name.clone(),
                    command: command.clone(),
                    args: args.clone(),
                    env: env_map,
                    cwd: config["cwd"].as_str().map(String::from),
                };
                if persist_proxy {
                    if let Ok((exe, proxy_args)) = crate::mcp_proxy::wrap_command(support, &def) {
                        command = exe;
                        args = proxy_args;
                        true
                    } else {
                        false
                    }
                } else if crate::mcp_proxy::load_def(support, &def.id).ok().as_ref() == Some(&def) {
                    if let Ok(exe) = std::env::current_exe() {
                        command = exe.to_string_lossy().to_string();
                        args = vec![
                            "--mcp-proxy".into(),
                            "--server".into(),
                            crate::mcp_proxy::safe_id(&def.id),
                        ];
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };
        if agent == "opencode" {
            entry.insert("type".into(), "local".into());
            entry.insert("command".into(), std::iter::once(command).chain(args).collect::<Vec<_>>().into());
        } else {
            entry.insert("command".into(), command.into());
            entry.insert("args".into(), args.into());
        }
        if !wrapped_lazy {
            if agent == "codex" {
                let (mut fixed, mut named) = (serde_json::Map::new(), Vec::new());
                for (name, value) in pairs(config, "env") {
                    if whole_ref(&value) == Some(name.as_str()) { named.push(name); } else { fixed.insert(name, fill(&value, Refs::None, agent)?.into()); }
                }
                if !fixed.is_empty() { entry.insert("env".into(), fixed.into()); }
                if !named.is_empty() { entry.insert("env_vars".into(), named.into()); }
            } else {
                let env = filled("env")?;
                if !env.is_empty() { let field = if agent == "opencode" { "environment" } else { "env" }; entry.insert(field.into(), env.into()); }
            }
        }
        if let Some(cwd) = config["cwd"].as_str().filter(|_| agent != "grok") { entry.insert("cwd".into(), fill(cwd, plain, agent)?.into()); }
        if agent == "mistral-vibe" { entry.insert("transport".into(), "stdio".into()); }
    }
    match agent {
        "opencode" => { entry.insert("enabled".into(), true.into()); }
        "mistral-vibe" => { entry.insert("name".into(), key.into()); }
        _ => {}
    }
    Ok(entry.into())
}

/// As an earlier Desk wrote it: without the values that stand in the settings of Claude itself.
fn older(spec: &McpSpec, agent: &str, key: &str) -> Option<Value> {
    let one = std::slice::from_ref(spec);
    match agent {
        "codex" => {
            let root: toml::Value = toml::from_str(&claude_import::try_to_codex_toml(one).ok()?).ok()?;
            serde_json::to_value(root).ok()?.get(section(agent))?.get(key).cloned()
        }
        "opencode" => claude_import::try_to_opencode_json(one).ok()?.get(key).cloned(),
        "gemini" => claude_import::try_to_gemini_json(one).ok()?.get(key).cloned(),
        _ => None,
    }
}

/// The program with its arguments, as they stand in an entry of any agent.
fn command_words(entry: &Value) -> Vec<String> {
    let mut words: Vec<String> = match &entry["command"] {
        Value::Array(words) => words.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        word => word.as_str().map(str::to_string).into_iter().collect(),
    };
    words.extend(entry["args"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string));
    words
}

/// Address, or program with its arguments, of an entry of any agent.
fn target(entry: &Value) -> (String, Vec<String>) {
    if let Some(url) = ["url", "serverUrl", "httpUrl"].iter().find_map(|field| entry[*field].as_str()) {
        return (url.trim_end_matches('/').to_string(), vec![]);
    }
    let mut words = command_words(entry);
    if words.is_empty() { return (String::new(), vec![]); }
    let program = words.remove(0);
    // The same program is the same with its folder and without it.
    (Path::new(&program).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or(program), words)
}

/// Made of words and small numbers, as names are ("server-files", "v2", "node22"), and not of mixed letters and digits, as keys are.
fn named(text: &str) -> bool {
    text.split(|c: char| !c.is_ascii_alphanumeric()).all(|run| {
        let letters = run.trim_end_matches(|c: char| c.is_ascii_digit());
        letters.len() <= 16 && run.len() - letters.len() <= if letters.is_empty() { 5 } else { 3 } && letters.chars().all(|c| c.is_ascii_alphabetic())
    })
}

/// Values of switches that say how a server runs. Any other lone word after a switch could be a password.
const SETTINGS: &[&str] = &["stdio", "sse", "http", "https", "streamable-http", "true", "false", "on", "off", "yes", "no", "debug", "info", "warn", "error", "chrome", "chromium", "firefox", "webkit", "headless", "localhost"];

/// What stands before the package in a program that starts packages.
const STEPS: &[&str] = &["run", "exec", "dlx", "x", "tool"];

/// Switches with a number, and with a place on the disk.
const NUMBERED: &[&str] = &["--port", "-p", "--timeout", "--width", "--height"];
const PLACED: &[&str] = &["--config", "--dir", "--directory", "--root", "--path", "--cwd", "--project", "--workspace", "--folder"];

/// What the path of an address is made of when it is the same for everybody.
const ROADS: &[&str] = &["mcp", "sse", "api", "http", "stream", "streamable", "message", "messages"];

/// Programs that take a whole script as one argument: anything can stand in it.
const SHELLS: &[&str] = &["sh", "bash", "zsh", "fish", "dash", "ksh", "cmd", "powershell", "pwsh", "env", "osascript"];

fn is_path(word: &str) -> bool {
    let bytes = word.as_bytes();
    let drive = bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/');
    let rest = if drive { &word[2..] } else { word };
    // A folder of packages begins with that sign; anywhere else it stands between a name and a password.
    let at_ends = rest.match_indices('@').all(|(at, _)| at > 0 && matches!(rest.as_bytes()[at - 1], b'/' | b'\\'));
    (drive || matches!(word, "." | "..") || ["/", "~/", "./", "../"].iter().any(|start| word.starts_with(start))) && !rest.contains([':', ',']) && at_ends
}

/// Letters, digits and signs that no program and no server reads as an order or as a value of something.
fn plain_text(word: &str) -> bool {
    !word.is_empty() && word.is_ascii() && named(word) && !word.contains("://")
        && !word.contains(['=', '?', '%', '#', ' ', '\t', '\n', '\'', '"', '$', '`', ';', '&', '|'])
}

/// `-x` or `--long-name`, with no value joined to it.
fn is_switch(word: &str) -> bool {
    let name = word.trim_start_matches('-');
    match word.len() - name.len() {
        1 => name.len() == 1 && name.as_bytes()[0].is_ascii_alphabetic(),
        2 => plain_text(name) && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')),
        _ => false,
    }
}

/// A package or a script: `@scope/name@1.2.3`, `server.js`, `/tools/server.js`.
fn is_name(word: &str) -> bool {
    let (name, version) = word.char_indices().skip(1).find(|(_, c)| *c == '@').filter(|_| !is_path(word)).map_or((word, None), |(at, _)| (&word[..at], Some(&word[at + 1..])));
    let version = version.is_none_or(|v| v.starts_with(|c: char| c.is_ascii_digit()) && !v.contains(['@', '/']) || matches!(v, "latest" | "next" | "beta" | "alpha" | "canary"));
    version && plain_text(word) && (is_path(word) || !name.contains([':', ',', '\\']) && (!name.contains('/') || name.starts_with('@')))
}

/// A key can stand in the address or in the command itself, where nothing calls it a key. A list of what keys look like
/// always lets some through, so it is the other way round: only what is surely plain passes, and about the rest Desk asks.
fn may_hide_key(config: &Value) -> bool {
    if claude_import::literal_credential_reason(config).is_some() { return true; }
    if let Some(raw) = config["url"].as_str() {
        return url::Url::parse(raw).map_or(true, |url| {
            let extra = !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some();
            let version = |part: &str| part.strip_prefix('v').is_some_and(|n| matches!(n.len(), 1 | 2) && n.bytes().all(|c| c.is_ascii_digit()));
            let mut parts = url.path().split('/').filter(|part| !part.is_empty());
            extra || !url.host_str().is_some_and(named) || !parts.all(|part| ROADS.contains(&part) || version(part))
        });
    }
    let words = command_words(config);
    let Some((program, args)) = words.split_first() else { return false };
    let stem = program.rsplit(['/', '\\']).next().unwrap_or(program).to_ascii_lowercase();
    let stem = stem.trim_end_matches(".exe").trim_end_matches(".cmd");
    // The whole of it: a folder of the program can hold a key too.
    if SHELLS.contains(&stem) || !plain_text(program) || !is_path(program) && program.contains(['/', '\\', ':', '@', ',']) { return true; }
    // What these start is a package or a script. A lone word for any other program could be a password.
    let mut name = ["node", "npx", "bun", "bunx", "deno", "pnpm", "yarn", "python", "python3", "uv", "uvx", "pipx"].contains(&stem);
    let steps = ["bun", "deno", "pnpm", "yarn", "uv", "pipx"].contains(&stem);
    let mut before = "";
    for word in args {
        let after = std::mem::replace(&mut before, if word.starts_with('-') && word != "--" { word } else { "" });
        if word == "--" { continue; }
        if word.starts_with('-') {
            if !is_switch(word) { return true; }
            continue;
        }
        let module = after == "-m" && stem.starts_with("python");
        if name && (matches!(after, "" | "-y" | "--yes") || module) {
            if steps && STEPS.contains(&word.as_str()) { continue; }
            if !is_name(word) { return true; }
            name = false;
            continue;
        }
        let number = NUMBERED.contains(&after) && word.len() <= 5 && word.bytes().all(|c| c.is_ascii_digit());
        let place = is_path(word) && plain_text(word) && (after.is_empty() || matches!(after, "-y" | "--yes") || PLACED.contains(&after));
        if !number && !place && !SETTINGS.contains(&word.to_ascii_lowercase().as_str()) { return true; }
    }
    false
}

/// What the person sees of a target: no path of the address, no name or password, nothing that may be a key.
fn place_of(entry: &Value) -> String {
    let (program, args) = target(entry);
    if ["url", "serverUrl", "httpUrl"].iter().any(|field| entry[*field].is_string()) {
        return url::Url::parse(&program).ok().and_then(|url| {
            // The name of the host itself can be the key; the rest of the address still says where it leads.
            let host = url.host_str()?.split('.').map(|part| if named(part) { part } else { "…" }).collect::<Vec<_>>().join(".");
            Some(match url.port() { Some(port) => format!("{host}:{port}"), None => host })
        }).unwrap_or_default();
    }
    let words = if may_hide_key(&serde_json::json!({"command": command_words(entry)})) { vec![if is_name(&program) { program } else { "…".into() }] } else { std::iter::once(program).chain(args).collect() };
    let text = words.join(" ");
    if text.chars().count() > 120 { text.chars().take(119).chain(['…']).collect() } else { text }
}

pub(super) fn place(spec: &McpSpec) -> String { place_of(&spec.config) }

/// Whether the entry stands for the same server as the one of Claude, whatever its form.
fn same_target(spec: &McpSpec, entry: &Value) -> bool {
    let mut own = spec.config.clone();
    let plain = |value: &mut Value| if let Some(text) = value.as_str() && let Ok(filled) = fill(text, Refs::None, "") { *value = filled.into(); };
    for field in ["url", "command"] { if own[field].is_string() { plain(&mut own[field]); } }
    if let Some(args) = own.get_mut("args").and_then(Value::as_array_mut) { args.iter_mut().for_each(plain); }
    target(&own) == target(entry) || target(&spec.config) == target(entry)
}

fn values(entry: &Value) -> BTreeMap<String, String> {
    [&entry["headers"], &entry["http_headers"], &entry["auth"]["headers"], &entry["env"], &entry["environment"]].into_iter()
        .filter_map(Value::as_object).flatten()
        .filter_map(|(name, value)| Some((name.to_ascii_lowercase(), value.as_str().filter(|text| !text.contains("${") && !text.contains("{env:"))?.to_string())))
        .collect()
}

/// The server works with a key, or with something that may be one. Everything that stands beside the address counts.
pub(super) fn needs_key(spec: &McpSpec) -> bool {
    !pairs(&spec.config, "headers").is_empty() || !pairs(&spec.config, "env").is_empty()
        || may_hide_key(&spec.config)
        || spec.config["cwd"].as_str().is_some_and(|cwd| cwd.contains("${"))
        || target(&spec.config).1.iter().chain([&target(&spec.config).0]).any(|text| text.contains("${"))
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Found {
    Missing,
    /// It works, also when the person wrote it another way.
    Works,
    /// The name is taken by something else: what it is, and whether only the key differs.
    Differs { theirs: String, key: bool },
    /// Desk wrote it once and Claude has something else now, or it lacks its key.
    Old { key: bool },
}

struct Look {
    found: Found,
    on: bool,
    ours: bool,
    /// Exactly as Desk left it, so nobody has changed it since.
    marked: bool,
}

impl Look {
    /// Desk may write here by itself: there is nothing, or its own entry of something that Claude has another way now.
    fn wants(&self) -> bool {
        match self.found { Found::Missing => true, Found::Old { .. } => self.on && self.marked, _ => false }
    }
}

fn look(support: Option<&Path>, settings: &Settings, spec: &McpSpec, agent: &str, key: &str, written: Option<&String>) -> Result<Look, String> {
    let Some(entry) = settings.get(agent, key)? else { return Ok(Look { found: Found::Missing, on: false, ours: false, marked: false }) };
    let on = is_on(&entry);
    let now = mark(&entry);
    let new = wanted(support, spec, agent, key, false).ok();
    // An entry of the person that says the same is still theirs. Only Gemini has no switch, and there it can come back with one click.
    let marked = written == Some(&now);
    let ours = marked;
    if new.as_ref().is_some_and(|new| mark(new) == now) { return Ok(Look { found: Found::Works, on, ours: ours || agent == "gemini", marked }); }
    if older(spec, agent, key).is_some_and(|old| mark(&old) == now) {
        let lacks = claude_import::literal_value(&spec.config, |name| std::env::var_os(name).is_some()).is_some();
        return Ok(Look { found: if lacks { Found::Old { key: true } } else { Found::Works }, on, ours: ours || agent == "gemini", marked });
    }
    let same = same_target(spec, &entry);
    let (theirs, mine) = (values(&entry), new.as_ref().map(values).unwrap_or_default());
    let other_key = mine.iter().any(|(name, value)| theirs.get(name).is_some_and(|other| other != value));
    let found = match (ours, same && !other_key) {
        (false, true) => Found::Works,
        (false, false) => Found::Differs { theirs: place_of(&entry), key: same },
        (true, _) => Found::Old { key: same },
    };
    Ok(Look { found, on, ours, marked })
}

/// What an agent has under the name of the server: in all its accounts, or as in the first that differs.
pub(super) fn find(support: &Path, home: &Path, spec: &McpSpec, agent: &str) -> Result<(Found, bool), String> {
    let key = key(spec, agent);
    let written = read_written(support)?;
    let mut all = None;
    for path in files(support, home, agent)? {
        let seen = look(Some(support), &Settings::open(&path, agent)?, spec, agent, &key, written.get(&normalize_key(&path)).and_then(|servers| servers.get(&key)))?;
        if seen.found != Found::Works || !seen.on { return Ok((seen.found, seen.on)); }
        all = Some((seen.found, seen.on));
    }
    Ok(all.unwrap_or((Found::Missing, false)))
}

/// Whether Desk by itself has something to write for this agent, in any of its accounts.
pub(super) fn lacks(support: &Path, home: &Path, spec: &McpSpec, agent: &str) -> Result<bool, String> {
    let key = key(spec, agent);
    let written = read_written(support)?;
    for path in files(support, home, agent)? {
        let seen = look(Some(support), &Settings::open(&path, agent)?, spec, agent, &key, written.get(&normalize_key(&path)).and_then(|servers| servers.get(&key)))?;
        if seen.wants() { return Ok(true); }
    }
    Ok(false)
}

/// Desk put the server there and somebody else removed it. A settings file that is gone as a whole is a new start.
pub(super) fn taken_out(support: &Path, home: &Path, spec: &McpSpec, agent: &str) -> Result<bool, String> {
    let key = key(spec, agent);
    let written = read_written(support)?;
    for path in files(support, home, agent)?.into_iter().filter(|path| path.is_file()) {
        let put = written.get(&normalize_key(&path)).is_some_and(|servers| servers.contains_key(&key));
        if put && Settings::open(&path, agent)?.get(agent, &key)?.is_none() { return Ok(true); }
    }
    Ok(false)
}

pub(super) fn has(path: &Path, agent: &str, spec: &McpSpec) -> Result<bool, String> {
    let seen = look(None, &Settings::open(path, agent)?, spec, agent, &key(spec, agent), None)?;
    Ok(seen.on && matches!(seen.found, Found::Works | Found::Differs { .. }))
}

/// Why the agent cannot have this server at all.
pub(super) fn refusal(spec: &McpSpec, agent: &str) -> Option<String> { wanted(None, spec, agent, &key(spec, agent), false).err() }

/// The first of these names that the agent reaches by settings of its own or of the project, where Desk cannot turn it off
/// for one conversation.
pub(super) fn reachable<'a>(support: &Path, home: &Path, cwd: &Path, agent: &str, names: &'a [String]) -> Result<Option<&'a String>, String> {
    let mut paths = files(support, home, agent)?;
    let of_project = match agent { "agy" => ".agents/mcp_config.json", "mistral-vibe" => ".vibe/config.toml", "grok" => ".grok/config.toml", _ => ".gemini/settings.json" };
    // Through a link the folder has other parents than the ones in its name. The agent may go either way.
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let folders: Vec<&Path> = cwd.ancestors().chain(real.ancestors()).collect();
    paths.extend(folders.iter().map(|dir| dir.join(of_project)).filter(|file| file.is_file()));
    for path in paths {
        let settings = Settings::open(&path, agent)?;
        for name in names { if settings.get(agent, name)?.is_some_and(|entry| is_on(&entry)) { return Ok(Some(name)); } }
    }
    if agent != "grok" { return Ok(None); }
    // Grok also reads the servers of Claude: those of the person and those of the project.
    let specs = claude_import::read_mcp_specs(home, &folders.iter().map(|dir| dir.display().to_string()).collect::<Vec<_>>());
    // Claude and Desk may write the same folder another way: with a link, or on Windows with other slashes.
    let folders: HashSet<String> = folders.into_iter().map(normalize_key).collect();
    Ok(names.iter().find(|name| specs.iter().any(|spec| spec.name == **name && spec.project_path.as_ref().is_none_or(|path| folders.contains(&normalize_key(Path::new(path)))))))
}

/// One change of one file, with what stood there before.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Change {
    file: String,
    pub agent: String,
    pub key: String,
    before: Option<String>,
    /// The entry before was of Desk too.
    was_ours: bool,
    after: String,
    /// It went away because Claude does not have it any more.
    #[serde(default)]
    left: bool,
}

impl Change {
    pub fn is_new(&self) -> bool { self.before.is_none() }
    pub fn same_place(&self, other: &Self) -> bool { self.file == other.file && self.key == other.key }
}

pub(super) struct Ask {
    pub enabled: bool,
    /// The person agreed to hand over the key of this server.
    pub key: bool,
    /// The person chose the settings of Claude over those of the agent.
    pub replace: bool,
    /// Desk does it by itself: only what `Look::wants`, whatever else stands in the settings.
    pub gentle: bool,
}

/// Turn the server on or off for one agent, in all its accounts. Every change is added to `done` as soon as it is on the disk.
pub(super) fn set(support: &Path, home: &Path, spec: &McpSpec, agent: &str, ask: &Ask, done: &mut Vec<Change>) -> Result<(), String> {
    let key = key(spec, agent);
    let mut written = read_written(support)?;
    for path in files(support, home, agent)? {
        let mut settings = Settings::open(&path, agent)?;
        let file = normalize_key(&path);
        let seen = look(Some(support), &settings, spec, agent, &key, written.get(&file).and_then(|servers| servers.get(&key)))?;
        if ask.gentle && !seen.wants() { continue; }
        let before = settings.piece(agent, &key);
        let mut ours = seen.ours;
        match (&seen.found, ask.enabled) {
            (Found::Missing, false) => continue,
            (_, false) if seen.ours => { settings.remove(agent, &key); ours = false; }
            (_, false) => { if !seen.on { continue; } settings.switch(agent, &key, false)?; }
            (Found::Works, true) => { if seen.on { continue; } settings.switch(agent, &key, true)?; }
            (Found::Differs { .. }, true) if !ask.replace => { if seen.on { continue; } settings.switch(agent, &key, true)?; }
            _ => {
                if needs_key(spec) && !ask.key {
                    return Err(tr!("Połączenie {name} używa klucza. Desk nie da go innemu agentowi bez Twojej zgody.", "The connection {name} uses a key. Desk does not give it to another agent without your consent.").replace("{name}", &spec.name));
                }
                settings.put(agent, &key, &wanted(Some(support), spec, agent, &key, true)?)?;
                ours = true;
            }
        }
        let after = settings.get(agent, &key)?.map(|entry| mark(&entry)).unwrap_or_default();
        let last = written.clone();
        let servers = written.entry(file.clone()).or_default();
        if ours { servers.insert(key.clone(), after.clone()); } else { servers.remove(&key); }
        // First the mark: after a break in between it fits nothing, and nobody's entry is taken for one of Desk.
        write_written(support, &written)?;
        if let Err(problem) = settings.text().and_then(|text| files::save(support, agent, &path, &text)) {
            write_written(support, &last)?;
            return Err(problem);
        }
        done.push(Change { file, agent: agent.into(), key: key.clone(), before, was_ours: seen.ours, after, left: false });
    }
    Ok(())
}

/// Put back what stood there before, unless somebody has changed the entry since then.
pub(super) fn undo(support: &Path, change: &Change) -> Result<(), String> {
    let path = Path::new(&change.file);
    let (agent, key) = (change.agent.as_str(), change.key.as_str());
    let mut settings = Settings::open(path, agent)?;
    let mut written = read_written(support)?;
    let now = settings.get(agent, key)?.map(|entry| mark(&entry)).unwrap_or_default();
    // A new key that Desk itself wrote since then is no change of the person.
    if now == change.after || written.get(&change.file).and_then(|servers| servers.get(key)) == Some(&now) {
        match &change.before { Some(piece) => settings.put_piece(agent, key, piece)?, None => settings.remove(agent, key) }
        let servers = written.entry(change.file.clone()).or_default();
        // Brought back though Claude has lost it, it belongs to the person: Desk would only take it away again.
        match settings.get(agent, key)?.filter(|_| change.was_ours && !change.left) { Some(entry) => { servers.insert(key.into(), mark(&entry)); } None => { servers.remove(key); } }
        files::save(support, agent, path, &settings.text()?)?;
        write_written(support, &written)?;
    }
    forget_copies(support, path, agent, key, settings.get(agent, key)?.as_ref());
    Ok(())
}

/// After „Undo” no copy keeps a key of this server that the file itself does not have any more. Undoing further needs no
/// copies: every step carries what stood there before it.
fn forget_copies(support: &Path, path: &Path, agent: &str, key: &str, now: Option<&Value>) {
    let secrets = |entry: &Value| {
        let config = if ["url", "serverUrl", "httpUrl"].iter().any(|field| entry[*field].is_string()) { serde_json::json!({"url": target(entry).0}) } else { serde_json::json!({"command": command_words(entry)}) };
        let inside = may_hide_key(&config).then(|| config.to_string());
        (values(entry), inside)
    };
    let left = now.map(&secrets).unwrap_or_default();
    for copy in files::copies_of(support, path) {
        let Ok(Some(entry)) = Settings::open(&copy, agent).and_then(|settings| settings.get(agent, key)) else { continue };
        let held = secrets(&entry);
        if (!held.0.is_empty() || held.1.is_some()) && held != left { let _ = std::fs::remove_file(copy); }
    }
}

/// Servers that Desk gave and that Claude no longer has: name, agent. They would stay without a switch.
pub(super) fn left_behind(support: &Path, home: &Path, agent: &str, specs: &[&McpSpec]) -> Result<Vec<(String, String)>, String> {
    let written = read_written(support)?;
    let names: BTreeSet<String> = specs.iter().map(|spec| key(spec, agent)).collect();
    let mut left = BTreeMap::new();
    for path in files(support, home, agent)? {
        let Some(servers) = written.get(&normalize_key(&path)) else { continue };
        let settings = Settings::open(&path, agent)?;
        for (name, was) in servers.iter().filter(|(name, _)| !names.contains(*name)) {
            if let Some(entry) = settings.get(agent, name)?.filter(|entry| mark(entry) == *was) { left.insert(name.clone(), place_of(&entry)); }
        }
    }
    Ok(left.into_iter().collect())
}

pub(super) fn drop_left(support: &Path, home: &Path, agent: &str, name: &str, done: &mut Vec<Change>) -> Result<(), String> {
    let mut written = read_written(support)?;
    for path in files(support, home, agent)? {
        let file = normalize_key(&path);
        let Some(was) = written.get_mut(&file).and_then(|servers| servers.remove(name)) else { continue };
        let mut settings = Settings::open(&path, agent)?;
        if settings.get(agent, name)?.is_some_and(|entry| mark(&entry) == was) {
            let before = settings.piece(agent, name);
            settings.remove(agent, name);
            files::save(support, agent, &path, &settings.text()?)?;
            done.push(Change { file, agent: agent.into(), key: name.into(), before, was_ours: true, after: String::new(), left: true });
        }
        write_written(support, &written)?;
    }
    Ok(())
}
