//! Desk MCP tools, plus computer-control when that module is compiled in.

use super::engine::{ToolSpec, VoiceTools};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

pub struct DeskVoiceTools {
    app: AppHandle,
}

impl DeskVoiceTools {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

fn spec_from_mcp(tool: &Value) -> Option<ToolSpec> {
    Some(ToolSpec {
        name: tool.get("name")?.as_str()?.to_string(),
        description: tool
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        parameters: tool
            .get("inputSchema")
            .cloned()
            .unwrap_or_else(|| json!({"type": "object"})),
    })
}

pub fn computer_control_present() -> bool {
    cfg!(desk_computer)
}

impl VoiceTools for DeskVoiceTools {
    fn list(&self) -> Vec<ToolSpec> {
        #[allow(unused_mut)]
        let mut tools: Vec<ToolSpec> = crate::mcp::tool_definitions(false)
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(spec_from_mcp)
            .collect();
        #[cfg(desk_computer)]
        {
            if let Some(spec) = spec_from_mcp(&crate::computer::tool_definition())
                && !tools.iter().any(|t| t.name == spec.name)
            {
                tools.push(spec);
            }
        }
        tools
    }

    fn call(&self, name: &str, args: &Value) -> Result<Value, String> {
        #[cfg(desk_computer)]
        if name == "computer_control" {
            let action: crate::computer::Action =
                serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
            return crate::computer::run(&self.app, "voice", action, true, &|| {
                !self.app.state::<crate::lock::Lock>().is_locked()
            });
        }
        let mcp = self
            .app
            .try_state::<crate::mcp::AppMcp>()
            .ok_or_else(|| "Desk MCP is not running".to_string())?;
        mcp.0.call_from_voice(name, args)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::engine::{FakeTools, VoiceTools};

    #[test]
    fn fake_tools_round_trip_records_the_call() {
        let tools = FakeTools::default();
        let out = tools.call("list_projects", &json!({})).unwrap();
        assert_eq!(out["tool"], "list_projects");
        assert_eq!(tools.calls.lock().unwrap().len(), 1);
    }

    #[test]
    fn computer_control_presence_matches_compile_flag() {
        assert_eq!(computer_control_present(), cfg!(desk_computer));
    }
}
