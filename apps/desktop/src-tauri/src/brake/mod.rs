//! The safety brake: agents work with full rights, and Desk asks the person before four things.
//!
//! These are sending to a foreign address, paying, publishing and deleting for good. Files on this computer outside the
//! project are no question: the agent is told to move them to the Trash.
//!
//! `check` is the one place with the rules. It knows only the text of a tool call and a few files (`target::Place`), so it
//! gives the same answer in the hook of an agent (`hook`) and in Desk. A command hidden in a script or in a program the
//! agent wrote is not seen here.

pub mod acp;
pub mod codex;
pub mod consent;
pub mod desk;
pub mod hook;
pub mod page;
mod rules;
pub mod shell;
pub mod target;

use serde::{Deserialize, Serialize};
use target::Place;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Send,
    Pay,
    Publish,
    Delete,
    #[serde(rename = "project_rule")]
    ProjectRule,
}

/// One thing the brake holds.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Hit {
    pub kind: Kind,
    /// In the language of the person: "a release on GitHub".
    pub what: String,
    /// Taken from the command, never from what the agent says about it.
    pub target: String,
    /// Everything the command touches, and only from the few rules that know all of it: a release of a version, a deleted
    /// branch or tag, files to an address, a branch to a foreign repository. A hit without this is covered by no consent in
    /// words, so deleting a repository, making one public, paying or deleting data always shows the card.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub named: Vec<Word>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_name: Option<String>,
}

/// One thing a command touches. Each kind has its own way to be the same thing as a word of a question.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Word {
    Repo(String),
    Version(String),
    Address(String),
    /// A file, a branch or a package: letter for letter.
    Exact(String),
}

impl Hit {
    /// "Publish a release on GitHub: me/app v1.2"
    pub fn line(&self) -> String {
        if self.target.is_empty() { self.what.clone() } else { format!("{}: {}", self.what, self.target) }
    }

    pub fn project_rule(rule: &crate::project_rules::ProjectRule, target: String) -> Self {
        Self {
            kind: Kind::ProjectRule,
            what: tr!(format!("Zakaz projektu: {}", rule.name), format!("Project rule: {}", rule.name)),
            target,
            named: Vec::new(),
            rule_id: Some(rule.id.clone()),
            rule_name: Some(rule.name.clone()),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Stop {
    /// The person decides.
    Ask(Vec<Hit>),
    /// The agent has another way, which this text tells it.
    Refuse(String),
}

/// Whether a tool call has to wait. `None` for everything the brake has nothing to say about.
pub fn check(tool: &str, input: &serde_json::Value, place: &Place) -> Option<Stop> {
    rules::check(tool, input, place)
}
