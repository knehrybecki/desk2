//! ACP receives the servers explicitly shared through Desk's MCP sync.
//! The CLI's own unmanaged servers remain under the CLI's settings.
use serde_json::{Map, Value, json};
use std::path::Path;

pub(crate) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn shared(support: &Path) -> Result<Map<String, Value>, String> {
    let config = crate::accounts::read_json_object(&support.join("opencode/opencode.json"))?;
    Ok(config
        .get("mcp")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter(|(name, spec)| valid_name(name) && spec["enabled"] == true)
        .map(|(name, spec)| (name.clone(), spec.clone()))
        .collect())
}

#[tauri::command]
pub(crate) fn chat_shared_mcp(
    lock: tauri::State<'_, crate::lock::Lock>,
) -> Result<Vec<String>, String> {
    crate::unlocked(&lock)?;
    Ok(shared(&crate::env::support_dir())?
        .into_iter()
        .map(|(name, _)| name)
        .collect())
}

fn env_fields(spec: &Value, env: &impl Fn(&str) -> Option<String>) -> Vec<Value> {
    spec.as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, value)| {
            // The sync file contains environment references. Only resolve whole references.
            let key = value.as_str()?.strip_prefix("{env:")?.strip_suffix('}')?;
            Some(json!({"name": name, "value": env(key)?}))
        })
        .collect()
}

fn acp_servers(
    servers: Map<String, Value>,
    disabled: &[String],
    caps: &Value,
    env: impl Fn(&str) -> Option<String>,
) -> Result<Vec<Value>, String> {
    servers
        .into_iter()
        .filter(|(name, _)| !disabled.contains(name))
        .map(|(name, spec)| {
            // Avoid overriding a provider-native server of the same name.
            let wire_name = format!("desk-shared-{name}");
            match spec["type"].as_str() {
                Some("local") => {
                    let command = spec["command"]
                        .as_array()
                        .and_then(|parts| parts.split_first())
                        .and_then(|(command, args)| Some((command.as_str()?, args)));
                    let (command, args) =
                        command.ok_or_else(|| format!("Brak polecenia serwera MCP {name}."))?;
                    Ok(json!({"name":wire_name,"command":command,"args":args,
                    "env":env_fields(&spec["environment"], &env)}))
                }
                Some("remote") if caps["http"] == true => {
                    let url = spec["url"]
                        .as_str()
                        .ok_or_else(|| format!("Brak adresu serwera MCP {name}."))?;
                    Ok(json!({"type":"http","name":wire_name,"url":url,
                    "headers":env_fields(&spec["headers"], &env)}))
                }
                _ => Err(format!(
                    "Ten agent nie obsługuje transportu serwera MCP {name}."
                )),
            }
        })
        .collect()
}

pub(super) fn for_session(cfg: &super::Config, init: &Value) -> Result<Vec<Value>, String> {
    acp_servers(
        shared(&crate::env::support_dir())?,
        &cfg.disabled_mcp,
        &init["agentCapabilities"]["mcpCapabilities"],
        |key| {
            cfg.env
                .iter()
                .rev()
                .find(|(k, _)| k == key)
                .map(|(_, val)| val.clone())
                .or_else(|| std::env::var(key).ok())
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acp_wire_list_contains_only_selected_connectors() {
        let servers = json!({
            "files": {"type":"local","command":["helper","--stdio"],"environment":{"AUTH":"{env:HELPER_AUTH}"}},
            "docs": {"type":"remote","url":"https://docs.example/mcp","headers":{"Authorization":"{env:DOCS_AUTH}"}}
        }).as_object().unwrap().clone();
        let env = |name: &str| (name == "HELPER_AUTH").then(|| "fixture".into());
        let files = acp_servers(servers.clone(), &["docs".into()], &json!({}), env).unwrap();
        assert_eq!(
            files,
            vec![json!({"name":"desk-shared-files","command":"helper",
            "args":["--stdio"],"env":[{"name":"AUTH","value":"fixture"}]})]
        );
        let docs = acp_servers(servers, &["files".into()], &json!({"http":true}), env).unwrap();
        assert_eq!(
            docs,
            vec![
                json!({"type":"http","name":"desk-shared-docs","url":"https://docs.example/mcp","headers":[]})
            ]
        );
    }
}
