//! "Pokaż raz, Desk powtórzy": steps the person has shown once, kept by the names of what they pressed and never by the
//! place, and done again without an agent (docs/badania/pokaz-raz-desk-powtorzy.md).
//!
//! `target` finds a control again, `play` does one step after another, `store` keeps the recordings. None of them knows a
//! system: they work on `judge::View` and `play::Hands`, so their rules are tested without a screen.
pub(crate) mod play;
pub(crate) mod store;
pub(crate) mod target;

use serde::{Deserialize, Serialize};
use target::Target;

pub(crate) const VERSION: u32 = 1;
/// More than this is not one thing that somebody does by hand.
const MOST_STEPS: usize = 200;
const MOST_TEXT: usize = 2000;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Recording {
    pub version: u32,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keys: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
    pub steps: Vec<Step>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Step {
    /// What the person calls it. It changes nothing about what is done or asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(flatten)]
    pub act: Act,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "do", rename_all = "lowercase")]
pub(crate) enum Act {
    Open {
        app: String,
    },
    Press {
        target: Target,
        /// The state it had afterwards: a box that is ticked already is not pressed, or it would be cleared.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<i64>,
        /// Nothing was to be seen after it when it was recorded, so nothing is waited for.
        #[serde(default)]
        quiet: bool,
    },
    Type {
        target: Target,
        text: String,
        /// The person gives the text before each start; `text` is the last one.
        #[serde(default)]
        ask: bool,
        /// Something stood in the field when it was recorded, so it may be replaced.
        #[serde(default)]
        replace: bool,
    },
    /// A combination such as `cmd+c`. What is in the clipboard is never kept.
    Keys {
        /// The window and what had the keyboard in it: the same keys mean something else elsewhere.
        target: Target,
        combo: String,
        #[serde(default)]
        quiet: bool,
    },
    /// A password: only the person types it, and nothing about it is kept.
    Yourself {
        target: Target,
    },
}

impl Recording {
    /// Files can be edited by hand, and a step that makes no sense must not be found out half way.
    pub fn check(&self) -> Result<(), String> {
        let bad = |why: &str| Err(format!("Invalid recording: {why}"));
        if self.version != VERSION {
            return bad("version");
        }
        if !store::is_id(&self.id) {
            return bad("id");
        }
        if self.steps.is_empty() || self.steps.len() > MOST_STEPS {
            return bad("number of steps");
        }
        for step in &self.steps {
            match &step.act {
                Act::Open { app } if app.trim().is_empty() => return bad("application"),
                // A new line would press Return, a tab would go to another field: nobody would be asked about those.
                Act::Type { text, .. } if !typable(text) => return bad("text"),
                Act::Press { target, .. } | Act::Type { target, .. } | Act::Keys { target, .. } if target.secret => return bad("password"),
                Act::Yourself { target } if !target.secret => return bad("password"),
                // Which page it was nobody would know.
                Act::Press { target, .. } | Act::Type { target, .. } | Act::Yourself { target } if target.on_site() && !target.site.known() => return bad("page"),
                Act::Keys { target, .. } if !target.site.known() => return bad("page"),
                Act::Keys { combo, .. } => {
                    super::keys::parse_combo(combo)?;
                }
                _ => {}
            }
        }
        Ok(())
    }
}

pub(crate) fn typable(text: &str) -> bool {
    !text.contains(char::is_control) && text.chars().count() <= MOST_TEXT
}
