//! WebSocket text frames, one JSON object each, tagged by `t`. The first frame
//! must be `auth`; everything else is refused until it succeeds.
use crate::tmux::SessionInfo;
use serde::{Deserialize, Serialize};

pub const VERSION: u32 = 1;

#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum ClientMsg {
    Auth { token: String },
    List,
    New { name: String, cwd: Option<String>, command: Option<String> },
    Attach { id: String },
    Detach { id: String },
    /// Literal text typed by the user.
    In { id: String, data: String },
    Key { id: String, key: String },
    Kill { id: String },
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum ServerMsg {
    Ready { version: u32 },
    Sessions { sessions: Vec<SessionInfo> },
    Created { id: String },
    Screen { id: String, text: String },
    Closed { id: String },
    Error { message: String },
}

pub fn encode(m: &ServerMsg) -> String {
    serde_json::to_string(m).unwrap_or_else(|_| "{\"t\":\"error\",\"message\":\"encode\"}".into())
}
